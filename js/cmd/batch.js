// ePDF — acciones por lotes: aplica una secuencia de pasos a muchos PDF (archivos o una carpeta).
// En Chrome/Edge se puede elegir una carpeta y guardar el resultado en una subcarpeta;
// en el resto de navegadores se devuelve un ZIP.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { mu, pdflib, pdfjsLib, PDFJS_OPTS, muJob, readFile, download, zip, settings, forge, hexToRgb01, baseName } from "../core/engine.js";
import * as ui from "../ui/dialogs.js";

const V = (p) => new URL("../../vendor/" + p, import.meta.url).href;
export const STEPS = [
  ["ocr", "Reconocer texto (OCR) en páginas escaneadas"],
  ["optimize", "Reducir tamaño"],
  ["watermark", "Marca de agua"],
  ["bates", "Numeración Bates (seguida entre archivos)"],
  ["meta", "Eliminar metadatos y datos ocultos"],
  ["pdfa", "Convertir a PDF/A-2b"],
  ["password", "Proteger con contraseña"],
  ["sign", "Firmar con certificado .p12"],
  ["dts", "Sello de tiempo del documento (TSA)"],
];

// ---------- pasos sobre bytes ----------
async function stepOcr(bytes, o, ctx) {
  const m = await mu(); const pdf = await pdfjsLib.getDocument({ ...PDFJS_OPTS, data: bytes.slice() }).promise;
  const todo = []; for (let i = 0; i < pdf.numPages; i++) { const tc = await (await pdf.getPage(i + 1)).getTextContent(); if (!tc.items.some(it => it.str?.trim())) todo.push(i); }
  if (!todo.length) { await pdf.destroy(); return { bytes, note: "ya tenía texto" }; }
  if (!ctx.worker) { const T = await import("../../vendor/tesseract/tesseract.esm.min.js"); const cw = T.createWorker || T.default?.createWorker; ctx.worker = await cw(o.lang || "spa", 1, { workerPath: V("tesseract/worker.min.js"), corePath: V("tesseract/core/"), langPath: V("tesseract/lang"), gzip: true, workerBlobURL: false }); }
  const { writeInvisible } = await import("./convert.js");
  const results = [];
  for (const i of todo) {
    ctx.progress?.(`OCR página ${i + 1}…`);
    const page = await pdf.getPage(i + 1); const k = 300 / 72; const vp = page.getViewport({ scale: k });
    const c = document.createElement("canvas"); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height); const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: x, canvas: c, viewport: vp }).promise;
    const { data } = await ctx.worker.recognize(c, {}, { blocks: true, text: false });
    const words = []; for (const bl of data.blocks || []) for (const pa of bl.paragraphs || []) for (const ln of pa.lines || []) for (const w of ln.words || []) if (w.confidence >= 20) words.push({ text: w.text, x0: w.bbox.x0 / k, y0: w.bbox.y0 / k, x1: w.bbox.x1 / k, y1: w.bbox.y1 / k });
    results.push({ i, words }); c.width = 0;
  }
  await pdf.destroy();
  const doc = m.Document.openDocument(bytes, "application/pdf").asPDF(); for (const r of results) writeInvisible(doc, r.i, r.words);
  const out = doc.saveToBuffer("garbage,compress").asUint8Array().slice(); doc.destroy?.();
  return { bytes: out, note: `OCR en ${todo.length} pág.` };
}
async function stepOptimize(bytes, o) {
  const P = { alta: [200, 85], media: [150, 75], baja: [100, 60] }[o.level || "media"];
  const r = await muJob("optimize", [bytes.slice(), { dpi: P[0], quality: P[1], subset: true, strip: { thumbs: true, piece: true } }]);
  const pct = Math.round((1 - r.bytes.length / bytes.length) * 100);
  return pct >= 1 ? { bytes: r.bytes, note: `−${pct} %` } : { bytes, note: "ya estaba optimizado" };
}
async function stepWatermark(bytes, o) {
  const PL = await pdflib(); const pdf = await PL.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const f = await pdf.embedFont(PL.StandardFonts.HelveticaBold); const [r, g, b] = hexToRgb01(o.color || "#c62828");
  for (const page of pdf.getPages()) {
    const { width: W, height: H } = page.getSize(); const size = Math.min(W, H) / Math.max(6, o.text.length * 0.62);
    const w = f.widthOfTextAtSize(o.text, size); const a = Math.atan2(H, W);
    page.drawText(o.text, { x: W / 2 - Math.cos(a) * w / 2 + Math.sin(a) * size / 3, y: H / 2 - Math.sin(a) * w / 2 - Math.cos(a) * size / 3, size, font: f, color: PL.rgb(r, g, b), opacity: o.opacity ?? 0.18, rotate: PL.radians(a) });
  }
  return { bytes: await pdf.save({ useObjectStreams: true }), note: "" };
}
async function stepBates(bytes, o, ctx) {
  const { stampText, batesText } = await import("./docpro.js");
  const m = await mu(); const doc = m.Document.openDocument(bytes, "application/pdf"); const n = doc.countPages(); doc.destroy?.();
  const start = ctx.bates; ctx.bates += n;
  return { bytes: await stampText(bytes, [...Array(n).keys()], (i, k) => batesText(o, start + k), { pos: o.pos || "br", size: o.size || 9, box: true }), note: `${batesText(o, start)}…${batesText(o, start + n - 1)}` };
}
async function stepMeta(bytes) {
  const r = await muJob("optimize", [bytes.slice(), { images: false, strip: { meta: true, thumbs: true, piece: true, js: true } }]);
  return { bytes: r.bytes, note: "" };
}
async function stepPdfa(bytes, o) {
  const m = await mu(); const { makePdfA, quickCheck } = await import("./pdfa.js");
  const doc = m.Document.openDocument(bytes, "application/pdf").asPDF(); const rep = await makePdfA(m, doc, {});
  let out = doc.saveToBuffer("garbage,compress").asUint8Array().slice(); doc.destroy?.();
  const d2 = m.Document.openDocument(out, "application/pdf").asPDF(); const ms = d2.getTrailer().get("Root").get("Metadata"); let again = false;
  if (!ms.isNull() && !ms.resolve().get("Filter").isNull()) { ms.writeRawStream(rep.xmp); ms.resolve().delete("Filter"); ms.resolve().delete("DecodeParms"); again = true; }
  const tr = d2.getTrailer(); if (tr.get("ID").isNull()) { const id = crypto.getRandomValues(new Uint8Array(16)); const arr = d2.newArray(); arr.push(d2.newByteString(id)); arr.push(d2.newByteString(id)); tr.put("ID", arr); again = true; }
  if (again) out = d2.saveToBuffer("").asUint8Array().slice();
  const issues = quickCheck(m, out);
  return { bytes: out, note: issues.length ? "avisos: " + issues.join(", ") : rep.cmyk ? "aviso: color CMYK" : "" };
}
async function stepPassword(bytes, o) {
  const m = await mu(); const doc = m.Document.openDocument(bytes, "application/pdf").asPDF();
  const esc = (s) => String(s).replace(/,/g, ""); const perms = (0xFFFFF0C0 | 4 | 2048 | (o.copy ? 16 : 0)) | 0;
  const out = doc.saveToBuffer(`encrypt=aes-256,user-password=${esc(o.user || "")},owner-password=${esc(o.owner)},permissions=${perms},garbage`).asUint8Array().slice(); doc.destroy?.();
  return { bytes: out, note: o.user ? "contraseña de apertura" : "permisos" };
}
async function stepSign(bytes, o, ctx) {
  const P = await import("../sign/pades.js"); const m = await mu(); await forge();
  return { bytes: await P.signWithP12(m, bytes, ctx.cert, { pageIndex: 0, rect: null, reason: o.reason || "", location: o.location || "", signerName: ctx.cert.info.cn, timestamp: !!o.ts, tsaUrl: settings.data.tsaUrl }), note: "firmado" + (o.ts ? " + sello de tiempo" : "") };
}
async function stepDts(bytes) {
  const P = await import("../sign/pades.js"); const L = await import("../sign/ltv.js"); const m = await mu(); await forge();
  const r = await P.timestampDocument(m, bytes, settings.data.tsaUrl || L.DEFAULT_TSA);
  return { bytes: r.bytes, note: "sellado " + (r.ts.genTime ? new Date(r.ts.genTime).toLocaleString("es-ES") : "") };
}
const RUN = { dts: stepDts, ocr: stepOcr, optimize: stepOptimize, watermark: stepWatermark, bates: stepBates, meta: stepMeta, pdfa: stepPdfa, password: stepPassword, sign: stepSign };

// ---------- origen y destino ----------
async function collectDir(dir, recursive, prefix = "") {
  const out = [];
  for await (const [name, h] of dir.entries()) {
    if (h.kind === "file" && /\.pdf$/i.test(name)) out.push({ name: prefix + name, handle: h, dir });
    else if (h.kind === "directory" && recursive && !/^ePDF_resultado/.test(name)) out.push(...await collectDir(h, true, prefix + name + "/"));
  }
  return out;
}
async function writeOut(root, path, data) {
  const parts = path.split("/"); let dir = root;
  for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
  const fh = await dir.getFileHandle(parts.at(-1), { create: true }); const w = await fh.createWritable(); await w.write(data); await w.close();
}

export async function runBatch(app) {
  const p = settings.data.batch || {}; const presets = settings.data.batchPresets || {};
  const canDir = !!window.showDirectoryPicker;
  const fields = [
    ...(Object.keys(presets).length ? [{ name: "preset", label: "Acción guardada", type: "select", value: "", options: [["", "— Nueva —"], ...Object.keys(presets).map(k => [k, k])] }] : []),
    { name: "src", label: "Archivos", type: "select", value: canDir ? (p.src || "dir") : "files", options: [...(canDir ? [["dir", "Una carpeta (se guarda el resultado en «ePDF_resultado» dentro de ella)"]] : []), ["files", "Elegir archivos (resultado en ZIP)"], ...(app.docs.length ? [["open", `Los documentos abiertos (${app.docs.length})`]] : [])] },
    { name: "sub", label: "Incluir subcarpetas", type: "checkbox", value: p.sub ?? true, show: v => v.src === "dir" },
    { name: "files", label: "PDF a procesar", type: "file", accept: "application/pdf,.pdf", multiple: true, show: v => v.src === "files" },
    { name: "h1", type: "html", html: "<h4>Pasos (en este orden)</h4>" },
    ...STEPS.map(([k, l]) => ({ name: "s_" + k, label: l, type: "checkbox", value: !!p["s_" + k] })),
    { name: "lang", label: "Idioma del OCR", type: "select", value: p.lang || "spa", options: [["spa", "Español"], ["glg", "Galego"], ["spa+glg", "Español + Galego"], ["eng", "English"]], show: v => v.s_ocr },
    { name: "level", label: "Calidad de imágenes", type: "select", value: p.level || "media", options: [["alta", "Alta (200 ppp)"], ["media", "Media (150 ppp)"], ["baja", "Baja (100 ppp)"]], show: v => v.s_optimize },
    { name: "wm", label: "Texto de la marca de agua", value: p.wm || "COPIA", show: v => v.s_watermark },
    { name: "prefix", label: "Prefijo Bates", value: p.prefix ?? "EXP-", show: v => v.s_bates },
    { name: "start", label: "Primer número", type: "number", value: p.start ?? 1, min: 0, show: v => v.s_bates },
    { name: "digits", label: "Dígitos", type: "number", value: p.digits ?? 6, min: 1, max: 12, show: v => v.s_bates },
    { name: "user", label: "Contraseña de apertura (opcional)", type: "password", value: "", show: v => v.s_password },
    { name: "owner", label: "Contraseña de permisos", type: "password", value: "", show: v => v.s_password },
    { name: "cfile", label: app.cert ? `Certificado: ${app.cert.info.cn} (o elija otro)` : "Certificado (.p12 / .pfx)", type: "file", accept: ".p12,.pfx", show: v => v.s_sign },
    { name: "cpass", label: "Contraseña del certificado", type: "password", value: "", show: v => v.s_sign },
    { name: "reason", label: "Motivo de la firma", value: settings.data.sigReason || "", show: v => v.s_sign },
    { name: "ts", label: "Sello de tiempo", type: "checkbox", value: !!settings.data.sigTs, show: v => v.s_sign },
    { name: "suffix", label: "Añadir al nombre de cada archivo", value: p.suffix ?? "", placeholder: "Ej.: _final (vacío = mismo nombre)" },
    { name: "save", label: "Guardar esta acción con el nombre", value: "", placeholder: "Ej.: Preparar para registro" },
  ];
  const r = await ui.form("Acciones por lotes", fields, { okText: "Ejecutar", wide: true, intro: "<small>Aplica los pasos elegidos a todos los PDF. Los originales no se modifican.</small>" });
  if (!r) return;
  if (r.preset && presets[r.preset]) Object.assign(r, presets[r.preset], { src: r.src, files: r.files, cfile: r.cfile, cpass: r.cpass, user: r.user || presets[r.preset].user, owner: r.owner || presets[r.preset].owner });
  const keep = { ...r }; delete keep.files; delete keep.cfile; delete keep.cpass; delete keep.user; delete keep.owner; delete keep.preset; delete keep.save;
  settings.data.batch = keep; if (r.save?.trim()) settings.data.batchPresets = { ...presets, [r.save.trim()]: keep }; settings.save();
  const steps = STEPS.map(s => s[0]).filter(k => r["s_" + k]);
  if (!steps.length) return ui.toast("Elija al menos un paso");
  if (steps.includes("password") && (steps.includes("sign") || steps.includes("dts"))) return ui.alert("Acciones por lotes", "No se puede firmar ni sellar un documento después de cifrarlo con contraseña. Quite uno de los pasos.");
  if (steps.includes("password") && !r.owner) return ui.alert("Acciones por lotes", "Indique la contraseña de permisos.");
  const ctx = { bates: +r.start || 1, cert: app.cert, worker: null };
  if (steps.includes("sign")) {
    if (r.cfile?.length) { try { await forge(); const P = await import("../sign/pades.js"); ctx.cert = app.cert = P.loadP12(await readFile(r.cfile[0]), r.cpass || ""); } catch (e) { return ui.alert("Certificado", "No se pudo abrir el certificado: contraseña incorrecta o formato no soportado."); } }
    if (!ctx.cert) return ui.alert("Certificado", "Elija el archivo .p12 / .pfx.");
  }
  // origen
  let items = [], root = null;
  try {
    if (r.src === "dir") { root = await window.showDirectoryPicker({ id: "epdf-lote", mode: "readwrite" }); items = await collectDir(root, r.sub); }
    else if (r.src === "open") items = app.docs.map(d => ({ name: d.name, doc: d }));
    else items = [...(r.files || [])].map(f => ({ name: f.name, file: f }));
  } catch (e) { if (e.name === "AbortError") return; throw e; }
  if (!items.length) return ui.alert("Acciones por lotes", "No hay archivos PDF que procesar.");
  const opts = { ocr: { lang: r.lang }, optimize: { level: r.level }, watermark: { text: r.wm || "COPIA" }, bates: { prefix: r.prefix, digits: r.digits }, meta: {}, pdfa: {}, password: { user: r.user, owner: r.owner }, sign: { reason: r.reason, ts: r.ts }, dts: {} };
  const report = []; const outs = []; const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
  const outDir = `ePDF_resultado_${stamp}`;
  const done = await ui.run("Procesando…", async (b) => {
    for (const [n, it] of items.entries()) {
      const notes = [];
      try {
        let bytes = it.doc ? await it.doc.currentBytes() : new Uint8Array(await readFile(it.handle ? await it.handle.getFile() : it.file));
        const m = await mu(); const chk = m.Document.openDocument(bytes, "application/pdf"); const locked = chk.needsPassword(); chk.destroy?.();
        if (locked) throw new Error("protegido con contraseña");
        for (const s of steps) {
          b.set(`${it.name} · ${STEPS.find(x => x[0] === s)[1]} (${n + 1}/${items.length})`, n / items.length);
          ctx.progress = (t) => b.set(`${it.name} · ${t} (${n + 1}/${items.length})`, n / items.length);
          const res = await RUN[s](bytes, opts[s], ctx); bytes = res.bytes; if (res.note) notes.push(res.note);
        }
        const name = r.suffix ? it.name.replace(/\.pdf$/i, "") + r.suffix + ".pdf" : it.name;
        if (root) await writeOut(root, `${outDir}/${name}`, bytes); else outs.push({ name, data: bytes });
        report.push([it.name, "✔ " + (notes.join(" · ") || "correcto")]);
      } catch (e) { report.push([it.name, "✖ " + (e.message || e)]); }
    }
    try { await ctx.worker?.terminate(); } catch {}
    return true;
  });
  if (!done) return;
  if (outs.length === 1) download(outs[0].data, outs[0].name);
  else if (outs.length > 1) download(zip(outs), `ePDF_lote_${stamp}.zip`, "application/zip");
  const ok = report.filter(x => x[1].startsWith("✔")).length;
  window._batchReport = report; // pruebas
  ui.alert("Acciones por lotes", `<p><b>${ok} de ${items.length}</b> archivo(s) procesados${root ? ` en la carpeta <b>${outDir}</b>` : outs.length ? " (descargados)" : ""}.</p><div class="ztab"><table>${report.map(([a, b]) => `<tr><td>${ui.esc(a)}</td><td>${ui.esc(b)}</td></tr>`).join("")}</table></div>`);
}
