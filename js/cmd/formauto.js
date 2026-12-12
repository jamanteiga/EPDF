// ePDF — formularios automáticos: detección de campos en un PDF plano y recopilación de respuestas.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { mu, pdflib, pickFiles, readFile, download, baseName } from "../core/engine.js";
import { fzRectToPdfLib } from "../core/geom.js";
import { xlsx, XLSX_MIME } from "../core/xlsx.js";
import * as ui from "../ui/dialogs.js";

// =====================================================================
// 14. DETECCIÓN AUTOMÁTICA DE CAMPOS
// =====================================================================
/** Segmentos horizontales y rectángulos dibujados en la página (espacio fz) */
function vectorShapes(m, page) {
  const segs = [], rects = [];
  const tf = (ctm, x, y) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
  const collect = (path, ctm, filled) => {
    const pts = []; const subs = []; let cur = null;
    path.walk({
      moveTo(x, y) { cur = [tf(ctm, x, y)]; subs.push(cur); },
      lineTo(x, y) { cur?.push(tf(ctm, x, y)); },
      curveTo() { cur = null; },
      closePath() { if (cur && cur.length) cur.push(cur[0]); },
    });
    for (const s of subs) {
      if (!s || s.length < 2) continue;
      const xs = s.map(p => p[0]), ys = s.map(p => p[1]);
      const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
      const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      if (s.length <= 3 && h < 1.2 && w > 0) segs.push(box);                         // línea
      else if (s.length >= 4 && s.length <= 6) { if (filled && h < 1.6 && w > 20) segs.push(box); else rects.push(box); } // rectángulo
    }
  };
  const dev = new m.Device({
    fillPath(path, evenOdd, ctm) { collect(path, ctm, true); },
    strokePath(path, stroke, ctm) { collect(path, ctm, false); },
  });
  try { page.run(dev, m.Matrix.identity); } finally { try { dev.close(); } catch {} }
  return { segs, rects };
}
function textInfo(page) {
  const chars = [];
  page.toStructuredText("preserve-whitespace").walk({ onChar(c, origin, font, size, q) { chars.push({ c, x0: Math.min(q[0], q[4]), y0: Math.min(q[1], q[3]), x1: Math.max(q[2], q[6]), y1: Math.max(q[5], q[7]), size }); } });
  return chars;
}
const overlaps = (a, b, pad = 0) => a[0] < b[2] + pad && a[2] > b[0] - pad && a[1] < b[3] + pad && a[3] > b[1] - pad;
const clean = (s) => s.replace(/[_.…:·•\s]+$/g, "").replace(/^[\s·•\-–\d.)]+/, "").replace(/\s+/g, " ").trim();
/** Texto de etiqueta: a la izquierda en la misma línea, o justo encima */
function labelFor(chars, r, right = false) {
  const cy = (r[1] + r[3]) / 2;
  if (right) { // casillas: el texto suele ir a la derecha
    const rt = chars.filter(ch => ch.c.trim() && ch.x0 >= r[2] - 1 && ch.x0 < r[2] + 220 && Math.abs((ch.y0 + ch.y1) / 2 - cy) < 7).sort((a, b) => a.x0 - b.x0);
    let line = "", prev = null; for (const ch of rt) { if (prev && ch.x0 - prev.x1 > ch.size * 1.8) break; if (/[☐□❑❒▢]/.test(ch.c)) break; line += (prev && ch.x0 - prev.x1 > ch.size * 0.2 ? " " : "") + ch.c; prev = ch; }
    if (clean(line)) return clean(line).slice(0, 40);
  }
  const left = chars.filter(ch => ch.c.trim() && ch.x1 <= r[0] + 1 && ch.x1 > r[0] - 260 && Math.abs((ch.y0 + ch.y1) / 2 - cy) < Math.max(6, (r[3] - r[1]) * 0.6) && !/[_.]/.test(ch.c));
  let t = "";
  if (left.length) { left.sort((a, b) => a.x0 - b.x0); let line = ""; let prev = null; for (const ch of left) { if (prev && ch.x0 - prev.x1 > ch.size * 1.8) line = ""; line += (prev && ch.x0 - prev.x1 > ch.size * 0.2 ? " " : "") + ch.c; prev = ch; } t = clean(line); }
  if (!t) { const above = chars.filter(ch => ch.c.trim() && ch.y1 <= r[1] + 1 && ch.y1 > r[1] - 16 && ch.x0 >= r[0] - 4 && ch.x1 <= r[2] + 4); above.sort((a, b) => a.x0 - b.x0); t = clean(above.map(c => c.c).join("")); }
  return t.slice(0, 40);
}
export async function detectFields(m, doc, pageIndex, existing = []) {
  const page = doc.loadPage(pageIndex); const chars = textInfo(page); const { segs, rects } = vectorShapes(m, page);
  const out = [];
  const taken = (r) => existing.some(e => e.page === pageIndex && overlaps(e.rect, r, 1)) || out.some(o => overlaps(o.rect, r, 1));
  const hasText = (r) => chars.some(ch => ch.c.trim() && !/[_.…]/.test(ch.c) && overlaps([ch.x0, ch.y0, ch.x1, ch.y1], r, -1));
  // casillas: cuadrados pequeños y caracteres ☐ □
  for (const r of rects) { const w = r[2] - r[0], h = r[3] - r[1]; if (w >= 6 && w <= 22 && Math.abs(w - h) < 2.5 && !taken(r) && !hasText(r)) out.push({ type: "check", rect: [r[0] + 0.5, r[1] + 0.5, r[2] - 0.5, r[3] - 0.5] }); }
  for (const ch of chars) if (/[☐□❑❒▢]/.test(ch.c)) { const r = [ch.x0, ch.y0, ch.x1, ch.y1]; if (!taken(r)) out.push({ type: "check", rect: r }); }
  // líneas de escritura (subrayado dibujado)
  const lines = segs.filter(s => s[2] - s[0] >= 36).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  for (const s of lines) { const h = 13; const r = [s[0] + 1, s[1] - h - 1, s[2] - 1, s[1] - 0.5]; if (!taken(r) && !hasText(r)) out.push({ type: "text", rect: r }); }
  // líneas hechas con guiones bajos o puntos
  let run = null; const flush = () => { if (run && run.n >= 5 && run.x1 - run.x0 >= 30) { const h = Math.max(11, (run.y1 - run.y0) * 1.1); const r = [run.x0, run.y1 - h, run.x1, run.y1 + 1]; if (!taken(r)) out.push({ type: "text", rect: r }); } run = null; };
  for (const ch of chars) {
    if (ch.c === "_" || ch.c === "." || ch.c === "…") { if (run && Math.abs(ch.y1 - run.y1) < 2 && ch.x0 - run.x1 < 3 && run.c === ch.c) { run.x1 = ch.x1; run.n++; } else { flush(); run = { c: ch.c, x0: ch.x0, x1: ch.x1, y0: ch.y0, y1: ch.y1, n: 1 }; } }
    else flush();
  }
  flush();
  // recuadros vacíos (celdas de tabla, cajas para escribir)
  for (const r of rects) { const w = r[2] - r[0], h = r[3] - r[1]; if (h >= 12 && h <= 60 && w >= 40 && !hasText(r) && !taken(r)) out.push({ type: "text", rect: [r[0] + 1.5, r[1] + 1.5, r[2] - 1.5, r[3] - 1.5], multiline: h > 30 }); }
  for (const f of out) { f.page = pageIndex; f.label = labelFor(chars, f.rect, f.type === "check"); }
  return out.sort((a, b) => a.rect[1] - b.rect[1] || a.rect[0] - b.rect[0]);
}
const fieldName = (label, type, used) => { let b = (label || (type === "check" ? "Casilla" : "Campo")).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\w]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 30) || "Campo"; let n = b, k = 2; while (used.has(n)) n = b + "_" + k++; used.add(n); return n; };

export async function autoDetect(app) {
  const d = app.active; if (!d) return ui.toast("Abra un documento primero");
  const m = await mu(); const doc = await d.muDoc();
  const existing = []; for (let i = 0; i < doc.countPages(); i++) for (const w of doc.loadPage(i).getWidgets()) existing.push({ page: i, rect: w.getBounds() });
  const found = await ui.run("Buscando campos…", async (b) => { const all = []; for (let i = 0; i < doc.countPages(); i++) { b.set(`Página ${i + 1} de ${doc.countPages()}…`, i / doc.countPages()); all.push(...await detectFields(m, doc, i, existing)); } return all; });
  if (!found) return;
  if (!found.length) return ui.alert("Detectar campos", "No se han encontrado líneas, recuadros ni casillas donde escribir.<br><small>Si es un documento escaneado, aplique antes <b>Convertir › OCR</b>: se detectan los guiones y puntos de relleno del texto.</small>");
  const used = new Set(existing.map((_, k) => "")); try { const fo = await d.pdf.getFieldObjects(); if (fo) for (const k of (fo instanceof Map ? fo.keys() : Object.keys(fo))) used.add(k); } catch {}
  found.forEach(f => f.name = fieldName(f.label, f.type, used));
  const box = document.createElement("div"); box.className = "fdet";
  box.innerHTML = `<p class="sm">Se han encontrado <b>${found.length}</b> posibles campos. Desmarque los que no quiera y corrija los nombres (serán las columnas al recopilar respuestas).</p>
    <table class="kv"><tr><th></th><th>Pág.</th><th>Tipo</th><th>Nombre</th></tr>${found.map((f, k) => `<tr><td><input type="checkbox" data-k="${k}" checked></td><td>${f.page + 1}</td><td>${f.type === "check" ? "Casilla" : "Texto"}</td><td><input data-n="${k}" value="${ui.esc(f.name)}"></td></tr>`).join("")}</table>`;
  window._detected = found; // pruebas
  const ok = await ui.modal("Detectar campos de formulario", box, [{ text: "Cancelar", value: false }, { text: "Crear campos", value: true, primary: true }], { wide: true });
  if (!ok) return;
  const chosen = found.filter((f, k) => box.querySelector(`input[data-k="${k}"]`).checked).map((f, k0) => ({ ...f, name: box.querySelector(`input[data-n="${found.indexOf(f)}"]`).value.trim() || f.name }));
  if (!chosen.length) return;
  await d.modify("Detectar campos", async (bytes) => {
    const PL = await pdflib(); const pdf = await PL.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const form = pdf.getForm(); const font = await pdf.embedFont(PL.StandardFonts.Helvetica); const names = new Set();
    for (const f of chosen) {
      let name = f.name, k = 2; while (names.has(name)) name = f.name + "_" + k++; names.add(name);
      const page = pdf.getPage(f.page); const [x0, y0, x1, y1] = fzRectToPdfLib(page, f.rect);
      const o = { x: x0, y: y0, width: x1 - x0, height: y1 - y0, borderWidth: 0, backgroundColor: PL.rgb(0.93, 0.95, 1) };
      try {
        if (f.type === "check") { const c = form.createCheckBox(name); c.addToPage(page, { ...o, borderColor: PL.rgb(0.45, 0.55, 0.7), borderWidth: 0.6 }); }
        else { const t = form.createTextField(name); if (f.multiline) t.enableMultiline(); t.addToPage(page, { ...o, font }); t.setFontSize(0); }
      } catch (e) { console.warn("campo", name, e); }
    }
    return pdf.save({ useObjectStreams: true });
  });
  ui.toast(`${chosen.length} campo(s) creados. Revíselos en el modo Formulario.`, "ok", 5000);
}

// =====================================================================
// 15. RECOPILAR RESPUESTAS DE FORMULARIOS
// =====================================================================
function valuesOf(doc) {
  const out = {}; const order = [];
  for (let i = 0; i < doc.countPages(); i++) for (const w of doc.loadPage(i).getWidgets()) {
    const name = w.getName(); const t = w.getFieldType(); if (t === "signature" || (t === "button" && w.isPushButton?.())) continue;
    let v = w.getValue();
    if (!order.includes(name)) order.push(name);
    if (w.isRadioButton?.()) { if (v && v !== "Off") out[name] = v; else if (!(name in out)) out[name] = ""; continue; }
    if (w.isCheckbox?.()) v = v && v !== "Off" ? "Sí" : "No";
    out[name] = v ?? "";
  }
  return { out, order };
}
const asNum = (v) => { const t = String(v).trim().replace(/\s|€|%/g, ""); if (/^-?\d{1,3}(\.\d{3})*(,\d+)?$|^-?\d+(,\d+)?$/.test(t)) return parseFloat(t.replace(/\./g, "").replace(",", ".")); return v; };
export async function collectResponses(app) {
  const open = app.docs;
  const r = await ui.form("Recopilar respuestas", [
    { name: "html", type: "html", html: "<small>Une en una hoja Excel los datos de varios formularios rellenados: una fila por archivo y una columna por campo.</small>" },
    ...open.map((d, k) => ({ name: "doc" + k, label: d.name, type: "checkbox", value: true })),
    { name: "files", label: "Formularios rellenados (puede elegir muchos)", type: "file", accept: "application/pdf,.pdf", multiple: true },
  ], { okText: "Recopilar", wide: true });
  if (!r) return;
  const m = await mu();
  const rows = []; const cols = [];
  const add = (name, doc) => { const { out, order } = valuesOf(doc); for (const c of order) if (!cols.includes(c)) cols.push(c); rows.push({ name, out, n: order.length }); };
  const res = await ui.run("Leyendo formularios…", async (b) => {
    for (const [k, d] of open.entries()) if (r["doc" + k]) { await d.flushForms?.(true); add(d.name, await d.muDoc()); }
    const files = [...(r.files || [])];
    for (const [k, f] of files.entries()) { b.set(`${f.name} (${k + 1}/${files.length})`, k / files.length); try { const doc = m.Document.openDocument(new Uint8Array(await readFile(f)), "application/pdf").asPDF(); if (doc.needsPassword()) { rows.push({ name: f.name, out: {}, err: "protegido con contraseña" }); continue; } add(f.name, doc); doc.destroy?.(); } catch (e) { rows.push({ name: f.name, out: {}, err: e.message }); } }
    return true;
  });
  if (!res) return;
  const valid = rows.filter(x => !x.err && x.n);
  if (!valid.length) return ui.alert("Recopilar respuestas", "Ninguno de los archivos elegidos tiene campos de formulario.");
  const sheet = [["Archivo", ...cols], ...rows.map(x => [x.name, ...cols.map(c => x.err ? "" : asNum(x.out[c] ?? ""))])];
  const errs = rows.filter(x => x.err || !x.n);
  const sheets = [{ name: "Respuestas", rows: sheet }];
  if (errs.length) sheets.push({ name: "Incidencias", rows: [["Archivo", "Motivo"], ...errs.map(x => [x.name, x.err || "sin campos de formulario"])] });
  download(xlsx(sheets), `Respuestas_${new Date().toISOString().slice(0, 10)}.xlsx`, XLSX_MIME);
  window._responses = sheet; // pruebas
  ui.toast(`${valid.length} formulario(s) · ${cols.length} campo(s)${errs.length ? ` · ${errs.length} con incidencias` : ""}`, "ok", 5000);
}
