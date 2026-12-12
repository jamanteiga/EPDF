// ePDF — accesibilidad: etiquetado automático (PDF etiquetado / base para PDF/UA).
// Marca el contenido de cada página (texto → P/H1/H2, imágenes → Figure con texto alternativo,
// trazos decorativos → Artifact), crea el árbol de estructura, el idioma y el título.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { settings } from "../core/engine.js";
import * as ui from "../ui/dialogs.js";

const u8ToBin = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return s; };
const binToU8 = (s) => { const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i) & 255; return u; };

// ---------- analizador de flujos de contenido ----------
const WS = new Set([0, 9, 10, 12, 13, 32]), DELIM = new Set("()<>[]{}/%".split("").map(c => c.charCodeAt(0)));
/** Devuelve las operaciones [{op, operands:[texto], start, end}] respetando cadenas, diccionarios e imágenes en línea */
export function parseOps(s) {
  const ops = []; let i = 0, n = s.length, opStart = -1, operands = [];
  const isWS = (c) => WS.has(c);
  while (i < n) {
    const c = s.charCodeAt(i);
    if (isWS(c)) { i++; continue; }
    if (c === 37) { while (i < n && s.charCodeAt(i) !== 10 && s.charCodeAt(i) !== 13) i++; continue; } // %
    const tokStart = i; if (opStart < 0) opStart = i;
    if (c === 40) { // (cadena)
      let depth = 0; for (; i < n; i++) { const d = s.charCodeAt(i); if (d === 92) { i++; continue; } if (d === 40) depth++; else if (d === 41) { depth--; if (!depth) { i++; break; } } }
      operands.push(s.slice(tokStart, i)); continue;
    }
    if (c === 60 && s.charCodeAt(i + 1) === 60) { // << dict >>
      let depth = 0; for (; i < n; i++) { const d = s.charCodeAt(i); if (d === 40) { let dd = 0; for (; i < n; i++) { const e = s.charCodeAt(i); if (e === 92) { i++; continue; } if (e === 40) dd++; else if (e === 41 && !--dd) break; } continue; } if (d === 60 && s.charCodeAt(i + 1) === 60) { depth++; i++; continue; } if (d === 62 && s.charCodeAt(i + 1) === 62) { depth--; i++; if (!depth) { i++; break; } } }
      operands.push(s.slice(tokStart, i)); continue;
    }
    if (c === 60) { const e = s.indexOf(">", i); i = e < 0 ? n : e + 1; operands.push(s.slice(tokStart, i)); continue; } // <hex>
    if (c === 91) { // [ array ]
      let depth = 0; for (; i < n; i++) { const d = s.charCodeAt(i); if (d === 40) { let dd = 0; for (; i < n; i++) { const e = s.charCodeAt(i); if (e === 92) { i++; continue; } if (e === 40) dd++; else if (e === 41 && !--dd) break; } continue; } if (d === 91) depth++; else if (d === 93 && !--depth) { i++; break; } }
      operands.push(s.slice(tokStart, i)); continue;
    }
    if (c === 47) { i++; while (i < n && !isWS(s.charCodeAt(i)) && !DELIM.has(s.charCodeAt(i))) i++; operands.push(s.slice(tokStart, i)); continue; } // /Nombre
    // número u operador
    while (i < n && !isWS(s.charCodeAt(i)) && !DELIM.has(s.charCodeAt(i))) i++;
    const t = s.slice(tokStart, i);
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t) || t === "true" || t === "false" || t === "null") { operands.push(t); continue; }
    if (t === "BI") { // imagen en línea: hasta EI
      const id = s.indexOf("ID", i); let j = id + 3; const m = /\sEI(?=[\s]|$)/g; m.lastIndex = j; const r = m.exec(s); i = r ? r.index + 3 : n;
      ops.push({ op: "BI", operands: [], start: opStart, end: i }); opStart = -1; operands = []; continue;
    }
    ops.push({ op: t, operands, start: opStart, end: i }); opStart = -1; operands = [];
  }
  return ops;
}
const PATH_CONS = new Set(["m", "l", "c", "v", "y", "h", "re"]), PAINT = new Set(["S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "n"]);
const num = (t) => parseFloat(t) || 0;

/** Analiza una página: bloques de texto (con tamaño y posición), imágenes y trazos */
function analyse(ops, xobjKind) {
  const items = []; let tf = 0, ctmS = [1], tm = [1, 0, 0, 1, 0, 0], tl = [0, 0], inBT = null, pathStart = -1;
  for (let k = 0; k < ops.length; k++) {
    const o = ops[k], a = o.operands;
    switch (o.op) {
      case "q": ctmS.push(ctmS.at(-1)); break;
      case "Q": if (ctmS.length > 1) ctmS.pop(); break;
      case "cm": ctmS[ctmS.length - 1] *= Math.sqrt(Math.abs(num(a[0]) * num(a[3]) - num(a[1]) * num(a[2]))) || 1; break;
      case "BT": inBT = { kind: "text", from: k, size: 0, y: null, text: false }; tm = [1, 0, 0, 1, 0, 0]; tl = [0, 0]; break;
      case "Tf": tf = num(a[1]); break;
      case "Tm": tm = a.map(num); tl = [tm[4], tm[5]]; if (inBT && inBT.y == null) inBT.y = tm[5] * ctmS.at(-1); break;
      case "Td": case "TD": tl = [tl[0] + num(a[0]), tl[1] + num(a[1])]; if (inBT && inBT.y == null) inBT.y = tl[1] * ctmS.at(-1); break;
      case "Tj": case "TJ": case "'": case '"': if (inBT) { inBT.text = true; const sc = Math.sqrt(Math.abs(tm[0] * tm[3] - tm[1] * tm[2])) || 1; inBT.size = Math.max(inBT.size, Math.abs(tf * sc * ctmS.at(-1))); if (inBT.y == null) inBT.y = tm[5] * ctmS.at(-1); } break;
      case "ET": if (inBT) { inBT.to = k; items.push(inBT); inBT = null; } break;
      case "Do": { const kind = xobjKind(a[0]?.slice(1)); items.push({ kind: kind === "Image" ? "figure" : kind === "FormText" ? "div" : "artifact", from: k, to: k, name: a[0] }); break; }
      case "BI": items.push({ kind: "artifact", from: k, to: k }); break;
      case "sh": items.push({ kind: "artifact", from: k, to: k }); break;
      default:
        if (!inBT && PATH_CONS.has(o.op) && pathStart < 0) pathStart = k;
        if (!inBT && PAINT.has(o.op) && pathStart >= 0) { items.push({ kind: "artifact", from: pathStart, to: k }); pathStart = -1; }
        if (!inBT && PAINT.has(o.op) && pathStart < 0 && o.op !== "n") { /* pintura sin trazo previo */ }
    }
  }
  return items;
}

/** Etiqueta el documento MuPDF. Devuelve el informe. */
export function autoTag(doc, { lang = "es-ES", title = "", sortByPosition = false } = {}) {
  const root = doc.getTrailer().get("Root");
  if (!root.get("StructTreeRoot").isNull()) throw new Error("El documento ya está etiquetado.");
  const stRoot = doc.addObject({ Type: "StructTreeRoot" }); root.put("StructTreeRoot", stRoot);
  const docElem = doc.addObject({ Type: "StructElem", S: "Document" }); docElem.put("P", stRoot);
  const kids = doc.newArray(); docElem.put("K", kids); stRoot.put("K", docElem);
  const nums = doc.newArray(); const rep = { pages: 0, skipped: 0, P: 0, H1: 0, H2: 0, Figure: 0, Artifact: 0, figures: [] };
  // tamaño de letra habitual del documento (para detectar títulos)
  const pagesData = [];
  for (let i = 0; i < doc.countPages(); i++) {
    const po = doc.findPage(i); const c = po.get("Contents"); if (!c || c.isNull()) { pagesData.push(null); continue; }
    const parts = c.resolve().isArray() ? Array.from({ length: c.resolve().length }, (_, k) => c.resolve().get(k)) : [c];
    const src = parts.map(p => { try { return u8ToBin(p.readStream().asUint8Array()); } catch { return ""; } }).join("\n");
    if (/\/MCID\b/.test(src)) { rep.skipped++; pagesData.push(null); continue; }
    const res = po.getInheritable("Resources"); const xo = res && !res.isNull() ? res.get("XObject") : null;
    const xobjKind = (name) => { try { const x = xo.get(name); const st = x.get("Subtype").asName(); if (st === "Image") return "Image"; if (st === "Form") { const t = u8ToBin(x.readStream().asUint8Array()); return /\bBT\b/.test(t) ? "FormText" : "Form"; } } catch {} return ""; };
    const ops = parseOps(src); const items = analyse(ops, xobjKind);
    pagesData.push({ po, src, ops, items });
  }
  const sizes = pagesData.flatMap(p => p ? p.items.filter(x => x.kind === "text" && x.size).map(x => x.size) : []).sort((a, b) => a - b);
  const body = sizes[Math.floor(sizes.length / 2)] || 11;
  let structParents = 0;
  pagesData.forEach((pd, i) => {
    if (!pd) return;
    const { po, src, ops, items } = pd; const parentArr = doc.newArray();
    let out = "", pos = 0, mcid = 0, lastElem = null, lastKind = "", lastY = null, lastSize = 0;
    const elems = [];
    for (const it of items) {
      const a = ops[it.from], b = ops[it.to];
      out += src.slice(pos, a.start);
      if (it.kind === "artifact") { out += "/Artifact BMC\n" + src.slice(a.start, b.end) + "\nEMC\n"; pos = b.end; rep.Artifact++; continue; }
      let S = it.kind === "figure" ? "Figure" : it.kind === "div" ? "Div" : it.size >= body * 1.6 ? "H1" : it.size >= body * 1.25 ? "H2" : "P";
      if (it.kind === "text" && !it.text) { out += "/Artifact BMC\n" + src.slice(a.start, b.end) + "\nEMC\n"; pos = b.end; continue; }
      out += `/${S} <</MCID ${mcid}>> BDC\n` + src.slice(a.start, b.end) + "\nEMC\n"; pos = b.end;
      // las líneas seguidas del mismo párrafo se agrupan en un solo elemento
      const same = lastElem && S === lastKind && (S === "P" || S === "H1" || S === "H2") && it.y != null && lastY != null && lastY - it.y > 0 && lastY - it.y < Math.max(it.size, lastSize) * 1.5;
      let el;
      if (same) { el = lastElem; el.ks.push(mcid); }
      else { el = { S, ks: [mcid], ref: doc.addObject({ Type: "StructElem", S }) }; elems.push(el); if (S === "Figure") rep.figures.push({ page: i, el, name: it.name }); rep[S] = (rep[S] || 0) + 1; }
      parentArr.push(el.ref); lastElem = el; lastKind = S; lastY = it.y; lastSize = it.size || lastSize; mcid++;
    }
    out += src.slice(pos);
    po.put("Contents", doc.addStream(binToU8(out), {}));
    for (const el of elems) { el.ref.put("P", docElem); el.ref.put("Pg", po); if (el.ks.length === 1) el.ref.put("K", el.ks[0]); else { const ka = doc.newArray(); el.ks.forEach(k => ka.push(k)); el.ref.put("K", ka); } kids.push(el.ref); }
    po.put("StructParents", structParents); po.put("Tabs", doc.newName("S"));
    nums.push(structParents); nums.push(parentArr); structParents++; rep.pages++;
  });
  const pt = doc.addObject({}); pt.put("Nums", nums); stRoot.put("ParentTree", pt); stRoot.put("ParentTreeNextKey", structParents);
  root.put("MarkInfo", doc.addObject({ Marked: true }).resolve()); root.put("Lang", doc.newString(lang));
  let vp = root.get("ViewerPreferences"); if (!vp || vp.isNull()) { vp = doc.newDictionary(); root.put("ViewerPreferences", vp); } vp.put("DisplayDocTitle", true);
  if (title) { let info = doc.getTrailer().get("Info"); if (!info || info.isNull()) { info = doc.addObject(doc.newDictionary()); doc.getTrailer().put("Info", info); } info.put("Title", doc.newString(title)); }
  return rep;
}

export async function tagDocument(app) {
  const d = app.active; if (!d) return ui.toast("Abra un documento primero");
  const mdoc = await d.muDoc(); const root = mdoc.getTrailer().get("Root");
  if (!root.get("StructTreeRoot").isNull()) return ui.alert("Etiquetar para accesibilidad", "El documento <b>ya está etiquetado</b>. Para revisarlo use <b>Convertir › Accesible</b>.");
  const info = mdoc.getTrailer().get("Info"); let t = ""; try { t = info.get("Title").asString(); } catch {}
  const hasText = mdoc.loadPage(0).toStructuredText().asText().trim().length > 0;
  const r = await ui.form("Etiquetar para accesibilidad", [
    { name: "title", label: "Título del documento", value: t || d.name.replace(/\.pdf$/i, "") },
    { name: "lang", label: "Idioma", type: "select", value: mdoc.getLanguage?.() || (settings.data.lang === "gl" ? "gl-ES" : "es-ES"), options: [["es-ES", "Español"], ["gl-ES", "Gallego"], ["ca-ES", "Catalán"], ["eu-ES", "Euskera"], ["en-GB", "Inglés"], ["pt-PT", "Portugués"], ["fr-FR", "Francés"]] },
  ], { okText: "Etiquetar", intro: `<small>Crea la estructura que usan los lectores de pantalla: párrafos, títulos (por tamaño de letra) e imágenes con texto alternativo; líneas y fondos se marcan como decorativos.${hasText ? "" : "<br><b>La primera página no tiene texto: aplique antes OCR.</b>"}</small>` });
  if (!r) return;
  let rep = null;
  await d.withMu("Etiquetar para accesibilidad", (doc) => { rep = autoTag(doc, { lang: r.lang, title: r.title }); });
  if (!rep) return;
  // texto alternativo de las imágenes
  if (rep.figures.length) {
    const mdoc2 = await d.muDoc(); const thumbs = [];
    for (const f of rep.figures.slice(0, 40)) {
      let src = ""; try { const list = []; mdoc2.loadPage(f.page).toStructuredText("preserve-images").walk({ onImageBlock(b, t, img) { list.push(img); } }); const img = list[thumbs.filter(x => x.page === f.page).length]; if (img) { const px = img.toPixmap(); src = "data:image/png;base64," + btoa(String.fromCharCode(...px.asPNG())); } } catch {}
      thumbs.push({ page: f.page, src });
    }
    const box = document.createElement("div"); box.className = "alts";
    box.innerHTML = `<p class="sm">Describa brevemente cada imagen (lo leerá el lector de pantalla). Marque <b>Decorativa</b> si no aporta información.</p>` + thumbs.map((t, k) => `<div class="altrow">${t.src ? `<img src="${t.src}" alt="">` : `<div class="noimg">p. ${t.page + 1}</div>`}<div><small>Imagen ${k + 1} · página ${t.page + 1}</small><input data-k="${k}" placeholder="Ej.: Esquema de la instalación de climatización"><label class="sm"><input type="checkbox" data-dec="${k}"> Decorativa</label></div></div>`).join("");
    const ok = await ui.modal("Texto alternativo de las imágenes", box, [{ text: "Omitir", value: false }, { text: "Guardar", value: true, primary: true }], { wide: true });
    if (ok) {
      const vals = thumbs.map((_, k) => ({ alt: box.querySelector(`input[data-k="${k}"]`).value.trim(), dec: box.querySelector(`input[data-dec="${k}"]`).checked }));
      await d.withMu("Texto alternativo", (doc) => {
        const kids = doc.getTrailer().get("Root").get("StructTreeRoot").get("K").get("K"); let k = 0;
        kids.forEach((el) => { if (el.get("S").asName() !== "Figure") return; const v = vals[k++]; if (!v) return; if (v.dec) { el.put("S", doc.newName("Artifact")); } else el.put("Alt", doc.newString(v.alt || "Imagen")); });
      }, { silent: true });
    } else await d.withMu("Texto alternativo", (doc) => { const kids = doc.getTrailer().get("Root").get("StructTreeRoot").get("K").get("K"); kids.forEach(el => { if (el.get("S").asName() === "Figure" && el.get("Alt").isNull()) el.put("Alt", doc.newString("Imagen")); }); }, { silent: true });
  }
  ui.alert("Etiquetar para accesibilidad", `<p><b>Documento etiquetado.</b></p><ul><li>${rep.pages} página(s) etiquetada(s)${rep.skipped ? ` · ${rep.skipped} ya tenían marcas propias y se han dejado igual` : ""}</li><li>${rep.P || 0} párrafo(s), ${rep.H1 || 0} título(s) de nivel 1 y ${rep.H2 || 0} de nivel 2</li><li>${rep.Figure || 0} imagen(es) con texto alternativo</li><li>${rep.Artifact} elemento(s) decorativo(s)</li><li>Idioma, título visible y orden de tabulación según la estructura</li></ul><p class="sm">Revise el resultado con <b>Convertir › Accesible</b>. Para certificar PDF/UA conviene una comprobación con PAC (gratuito).</p>`);
}
