// ePDF — cifrado con certificados (Adobe.PubSec, adbe.pkcs7.s5, AES-256 / AESV3)
// Sólo los destinatarios cuyo certificado se elija pueden abrir el documento, con su clave privada (.p12/.pfx o DNIe vía AutoFirma no admitido).
// La clave del documento = SHA-256(semilla de 20 bytes + cada sobre PKCS#7 de destinatarios). ISO 32000-2 §7.6.5
// SPDX-License-Identifier: AGPL-3.0-or-later

const F = () => globalThis.forge;
const latin = (u8) => new TextDecoder("latin1").decode(u8);
const u8ToBin = (u8) => { let s = ""; const CH = 0x8000; for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH)); return s; };
const binToU8 = (s) => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; };

/** Permisos (bits de ISO 32000 tabla 22; bit 2 = todos los permisos, incluido cambiar la seguridad) */
export const PERMS = {
  all: 0xFFFFFFFF >>> 0,
  edit: (0xFFFFF0C0 | 4 | 8 | 16 | 32 | 256 | 512 | 1024 | 2048) >>> 0,
  forms: (0xFFFFF0C0 | 4 | 32 | 256 | 512 | 2048) >>> 0,
  read: (0xFFFFF0C0 | 4 | 512 | 2048) >>> 0,
};
export const PERM_LABEL = { all: "Control total", edit: "Modificar, copiar e imprimir", forms: "Rellenar, comentar e imprimir", read: "Sólo leer e imprimir" };
export function permsText(p) {
  if (p == null) return "";
  const has = (b) => (p & b) !== 0;
  if ((p >>> 0) === PERMS.all) return "control total";
  const out = []; if (has(4)) out.push("imprimir"); if (has(8)) out.push("modificar"); if (has(16)) out.push("copiar"); if (has(32)) out.push("comentar"); if (has(256)) out.push("rellenar formularios");
  return out.join(", ") || "sólo leer";
}

/** ¿El PDF está cifrado con certificados? */
export function isPubSec(bytes) {
  const s = latin(bytes.length > 4e6 ? bytes.subarray(bytes.length - 2e6) : bytes);
  return /\/Filter\s*\/Adobe\.PubSec/.test(s) || (bytes.length > 4e6 && /\/Filter\s*\/Adobe\.PubSec/.test(latin(bytes)));
}

// ---------- AES-CBC con WebCrypto ----------
async function aesEnc(key, data) {
  const iv = crypto.getRandomValues(new Uint8Array(16));
  const k = await crypto.subtle.importKey("raw", key, "AES-CBC", false, ["encrypt"]);
  const c = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv }, k, data));
  const out = new Uint8Array(16 + c.length); out.set(iv); out.set(c, 16); return out;
}
async function aesDec(key, data) {
  if (data.length < 32 || data.length % 16) return data.length < 16 ? new Uint8Array(0) : data; // vacío o no cifrado
  const k = await crypto.subtle.importKey("raw", key, "AES-CBC", false, ["decrypt"]);
  try { return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: data.subarray(0, 16) }, k, data.subarray(16))); }
  catch { return data; }
}
/** Clave por objeto para AESV2 (AES-128, PDF 1.6) */
function objKey(key, num, gen, aesv2) {
  if (!aesv2) return key;
  const s = u8ToBin(key) + String.fromCharCode(num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255) + "sAlT";
  return binToU8(F().md.md5.create().update(s).digest().getBytes().slice(0, Math.min(key.length + 5, 16)));
}

// ---------- recorrido de cadenas ----------
async function mapStrings(doc, obj, fn, skipKeys = []) {
  if (obj.isIndirect()) return; // los objetos indirectos se tratan por separado
  if (obj.isDictionary()) {
    const entries = []; obj.forEach((v, k) => entries.push([k, v]));
    const isSig = (() => { try { const t = obj.get("Type"); return !t.isNull() && /^(Sig|DocTimeStamp)$/.test(t.asName()); } catch { return false; } })();
    for (const [k, v] of entries) {
      if (v.isIndirect()) continue;
      if (v.isString()) { if (isSig && k === "Contents") continue; if (skipKeys.includes(k)) continue; obj.put(k, doc.newByteString(await fn(v.asByteString()))); }
      else if (v.isArray() || v.isDictionary()) await mapStrings(doc, v, fn);
    }
  } else if (obj.isArray()) {
    for (let i = 0; i < obj.length; i++) {
      const v = obj.get(i); if (v.isIndirect()) continue;
      if (v.isString()) obj.put(i, doc.newByteString(await fn(v.asByteString())));
      else if (v.isArray() || v.isDictionary()) await mapStrings(doc, v, fn);
    }
  }
}
const typeOf = (o) => { try { const t = o.get("Type"); return t.isNull() ? "" : t.asName(); } catch { return ""; } };
const isIdentityCrypt = (o) => { try { const f = o.get("Filter"); const a = f.isArray() ? f.get(0) : f; return !a.isNull() && a.asName() === "Crypt"; } catch { return false; } };

/**
 * Cifra para una lista de destinatarios.
 * recipients: [{ cert: forge cert, perms: número }]
 */
export async function encryptForCerts(mupdf, bytes, recipients) {
  const forge = F();
  if (!recipients.length) throw new Error("No hay destinatarios.");
  // copia limpia sin flujos de objetos y sin cifrado previo
  let doc = mupdf.Document.openDocument(bytes, "application/pdf").asPDF();
  if (doc.needsPassword()) throw new Error("Quite antes la contraseña del documento.");
  const clean = doc.saveToBuffer("garbage=compact,encrypt=none").asUint8Array().slice(); doc.destroy?.();
  doc = mupdf.Document.openDocument(clean, "application/pdf").asPDF();

  // sobres PKCS#7: uno por grupo de permisos (la semilla es común)
  const seed = forge.random.getBytesSync(20);
  const groups = new Map(); for (const r of recipients) { const p = r.perms >>> 0; if (!groups.has(p)) groups.set(p, []); groups.get(p).push(r.cert); }
  const envelopes = [];
  for (const [perms, certs] of groups) {
    const p7 = forge.pkcs7.createEnvelopedData();
    for (const c of certs) p7.addRecipient(c);
    p7.content = forge.util.createBuffer(seed + String.fromCharCode((perms >>> 24) & 255, (perms >>> 16) & 255, (perms >>> 8) & 255, perms & 255));
    p7.encrypt(undefined, forge.pki.oids["aes256-CBC"]);
    // forge escribe encryptedContent en forma construida; CMS/Acrobat esperan [0] IMPLICIT OCTET STRING primitivo
    const A = forge.asn1, ci = p7.toAsn1(), ed = ci.value[1].value[0], eci = ed.value[ed.value.length - 1];
    const ec = eci.value[2];
    if (ec && ec.constructed) { const flat = (n) => n.constructed ? n.value.map(flat).join("") : n.value; eci.value[2] = A.create(A.Class.CONTEXT_SPECIFIC, 0, false, flat(ec)); }
    envelopes.push(A.toDer(ci).getBytes());
  }
  const key = binToU8(forge.md.sha256.create().update(seed + envelopes.join("")).digest().getBytes());

  // cifrar cadenas y flujos de todos los objetos
  const n = doc.countObjects();
  for (let num = 1; num < n; num++) {
    const ref = doc.newIndirect(num); const o = ref.resolve();
    if (o.isNull()) continue;
    if (ref.isStream()) {
      const t = typeOf(o);
      if (t !== "XRef" && !isIdentityCrypt(o)) ref.writeRawStream(await aesEnc(key, ref.readRawStream().asUint8Array()));
      await mapStrings(doc, o, (s) => aesEnc(key, s));
    } else if (o.isString()) { ref.writeObject(doc.newByteString(await aesEnc(key, o.asByteString()))); }
    else if (o.isDictionary() || o.isArray()) await mapStrings(doc, o, (s) => aesEnc(key, s));
  }

  // Se guarda y se añade a mano una actualización con el diccionario /Encrypt (sus cadenas no se cifran)
  const tr = doc.getTrailer();
  const refNum = (k) => { const o = tr.get(k); return o.isIndirect() ? o.asIndirect() : 0; };
  const rootNum = refNum("Root"), infoNum = refNum("Info");
  let ids = []; const idO = tr.get("ID"); if (idO.isArray()) idO.forEach(x => ids.push(x.asByteString()));
  if (ids.length !== 2) { const r = binToU8(forge.random.getBytesSync(16)); ids = [r, r]; }
  const base = doc.saveToBuffer("").asUint8Array().slice(); const size = doc.countObjects(); doc.destroy?.();
  const bt = latin(base.subarray(Math.max(0, base.length - 1024)));
  const prev = +(/startxref\s+(\d+)\s*%%EOF\s*$/.exec(bt) || [])[1];
  if (!prev) throw new Error("No se pudo localizar la tabla xref.");
  const hex = (u) => "<" + Array.from(typeof u === "string" ? binToU8(u) : u, b => b.toString(16).padStart(2, "0")).join("") + ">";
  const encObj = `${size} 0 obj\n<</Filter/Adobe.PubSec/SubFilter/adbe.pkcs7.s5/V 5/Length 256/EncryptMetadata true` +
    `/CF<</DefaultCryptFilter<</CFM/AESV3/AuthEvent/DocOpen/Length 256/EncryptMetadata true/Recipients[${envelopes.map(hex).join("")}]>>>>` +
    `/StmF/DefaultCryptFilter/StrF/DefaultCryptFilter>>\nendobj\n`;
  const head = base[base.length - 1] === 10 ? "" : "\n";
  const off = base.length + head.length;
  const xrefOff = off + encObj.length;
  const tail = head + encObj + `xref\n0 1\n0000000000 65535 f \n${size} 1\n${String(off).padStart(10, "0")} 00000 n \n` +
    `trailer\n<</Size ${size + 1}/Root ${rootNum} 0 R${infoNum ? `/Info ${infoNum} 0 R` : ""}/ID[${hex(ids[0])}${hex(ids[1])}]/Encrypt ${size} 0 R/Prev ${prev}>>\nstartxref\n${xrefOff}\n%%EOF\n`;
  const out = new Uint8Array(base.length + tail.length); out.set(base); out.set(binToU8(tail), base.length);
  return { bytes: out, recipients: recipients.length };
}

/** Destinatarios del documento cifrado (sin descifrar): [{issuer, serial}] */
function envelopesOf(encDict) {
  const f = encDict.get("Filter"); if (f.isNull() || f.asName() !== "Adobe.PubSec") throw new Error("No es un cifrado con certificados.");
  const v = encDict.get("V").isNull() ? 0 : encDict.get("V").asNumber();
  let recips = null, cfm = "", encMeta = true;
  const em = (d) => { const x = d.get("EncryptMetadata"); if (!x.isNull()) encMeta = x.asBoolean(); };
  em(encDict);
  if (v >= 4) {
    const stmf = encDict.get("StmF").isNull() ? "Identity" : encDict.get("StmF").asName();
    const cf = encDict.get("CF").get(stmf);
    if (cf.isNull()) throw new Error("Filtro de cifrado no encontrado.");
    cfm = cf.get("CFM").isNull() ? "" : cf.get("CFM").asName();
    recips = cf.get("Recipients"); em(cf);
  } else recips = encDict.get("Recipients");
  if (!["AESV3", "AESV2"].includes(cfm)) throw new Error(`Cifrado ${cfm || "RC4"} no admitido (sólo AES-128 y AES-256).`);
  const list = [];
  if (recips.isArray()) recips.forEach(r => list.push(u8ToBin(r.asByteString()))); else list.push(u8ToBin(recips.asByteString()));
  return { list, cfm, v, encMeta };
}

/** ¿Para quién está cifrado? (nombres de los emisores y números de serie) */
export function recipientsInfo(mupdf, bytes) {
  const forge = F(); const { doc, enc } = openRenamed(mupdf, bytes); const out = [];
  try {
    const { list } = envelopesOf(enc);
    for (const e of list) { try { const msg = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(e)); for (const r of msg.recipients) out.push({ serial: r.serialNumber, issuer: r.issuer.map(a => a.value).join(", ") }); } catch {} }
  } finally { doc.destroy?.(); }
  return out;
}

function openRenamed(mupdf, bytes) {
  // MuPDF no conoce Adobe.PubSec: se renombra /Encrypt del trailer (misma longitud) y se descifra a mano
  const s = latin(bytes); const b = bytes.slice();
  const re = /\/Encrypt(?=[\s<\d])/g; let m, hits = 0;
  while ((m = re.exec(s))) { b[m.index + 7] = 0x78; hits++; } // "/Encrypt" → "/Encrypx"
  if (!hits) throw new Error("El documento no está cifrado.");
  const doc = mupdf.Document.openDocument(b, "application/pdf").asPDF();
  const enc = doc.getTrailer().get("Encrypx").resolve();
  return { doc, enc, text: s };
}

/** Descifra con el certificado y la clave privada del usuario (p12 = {cert, key}) */
export async function decryptWithCert(mupdf, bytes, p12) {
  const forge = F();
  const { doc, enc, text } = openRenamed(mupdf, bytes);
  try {
    const { list, cfm, encMeta } = envelopesOf(enc);
    let seed = null, perms = null;
    for (const e of list) {
      try {
        const msg = forge.pkcs7.messageFromAsn1(forge.asn1.fromDer(e));
        const ri = msg.findRecipient(p12.cert); if (!ri) continue;
        msg.decrypt(ri, p12.key);
        const c = msg.content.getBytes(); seed = c.slice(0, 20);
        if (c.length >= 24) perms = ((c.charCodeAt(20) << 24) | (c.charCodeAt(21) << 16) | (c.charCodeAt(22) << 8) | c.charCodeAt(23)) >>> 0;
        break;
      } catch { /* no es para este certificado */ }
    }
    if (!seed) throw Object.assign(new Error("Este certificado no es destinatario del documento."), { code: "NOT_RECIPIENT" });
    const aesv2 = cfm === "AESV2";
    let key = forge.md[aesv2 ? "sha1" : "sha256"].create().update(seed + list.join("") + (encMeta ? "" : "\xff\xff\xff\xff")).digest().getBytes();
    key = binToU8(key.slice(0, aesv2 ? 16 : 32));
    const encNum = doc.getTrailer().get("Encrypx").isIndirect() ? doc.getTrailer().get("Encrypx").asIndirect() : -1;

    // objetos de primer nivel (los de flujos de objetos no llevan cadenas cifradas por separado)
    const top = new Map(); const re = /(\d+)\s+(\d+)\s+obj\b/g; let m;
    while ((m = re.exec(text))) top.set(+m[1], +m[2]);
    const objstm = [...text.matchAll(/(\d+)\s+(\d+)\s+obj\s*<<[^]*?\/Type\s*\/ObjStm/g)].map(x => +x[1]);
    const decStream = async (num) => {
      const ref = doc.newIndirect(num); const o = ref.resolve();
      if (!ref.isStream() || typeOf(o) === "XRef" || isIdentityCrypt(o) || (!encMeta && typeOf(o) === "Metadata")) return;
      ref.writeRawStream(await aesDec(objKey(key, num, top.get(num) || 0, aesv2), ref.readRawStream().asUint8Array()));
    };
    for (const num of objstm) await decStream(num);
    for (const [num, gen] of top) {
      if (num === encNum || objstm.includes(num)) continue;
      const k = objKey(key, num, gen, aesv2);
      let o; try { o = doc.newIndirect(num).resolve(); } catch { continue; }
      if (o.isNull()) continue;
      if (doc.newIndirect(num).isStream()) await decStream(num);
      if (o.isString()) doc.newIndirect(num).writeObject(doc.newByteString(await aesDec(k, o.asByteString())));
      else if (o.isDictionary() || o.isArray()) await mapStrings(doc, o, (s) => aesDec(k, s));
    }
    doc.getTrailer().delete("Encrypx");
    const out = doc.saveToBuffer("garbage=compact").asUint8Array().slice();
    return { bytes: out, perms };
  } finally { doc.destroy?.(); }
}
