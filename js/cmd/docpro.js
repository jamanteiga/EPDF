// ePDF — herramientas de documento: tamaño de página, enlaces, numeración Bates,
// etiquetas de página y archivos adjuntos.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { mu, pdflib, pickFiles, readFile, parsePageRanges, download, zip, baseName, hexToRgb01, settings } from "../core/engine.js";
import { appendContent } from "./annot.js";
import { icon } from "../ui/icons.js";
import * as ui from "../ui/dialogs.js";

const needDoc = (app) => { if (!app.active) { ui.toast("Abra un documento primero"); return null; } return app.active; };
const MM = 72 / 25.4;
export const SIZES = { A0: [841, 1189], A1: [594, 841], A2: [420, 594], A3: [297, 420], A4: [210, 297], A5: [148, 210], Carta: [215.9, 279.4], Legal: [215.9, 355.6], Tabloide: [279.4, 431.8] };

// =====================================================================
// 7. CAMBIAR EL TAMAÑO DE PÁGINA (escala el contenido y las anotaciones)
// =====================================================================
function boxOf(po) { const mb = po.getInheritable("MediaBox"); const b = [0, 1, 2, 3].map(k => mb.get(k).asNumber()); return [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])]; }
function tx(arr, f) { if (!arr || arr.isNull() || !arr.isArray()) return null; const out = []; for (let k = 0; k < arr.length; k += 2) { const [x, y] = f(arr.get(k).asNumber(), arr.get(k + 1).asNumber()); out.push(x, y); } return out; }
/** Redimensiona páginas de un documento MuPDF. target: [ancho, alto] en pt (visual), fit: escalar contenido */
export function resizePages(doc, pages, target, { fit = true, orient = "auto" } = {}) {
  for (const i of pages) {
    const po = doc.findPage(i); const b = boxOf(po);
    const rot = ((po.getInheritable("Rotate").isNull() ? 0 : po.getInheritable("Rotate").asNumber()) % 360 + 360) % 360;
    const w = b[2] - b[0], h = b[3] - b[1];
    let [TW, TH] = target;
    const vland = rot % 180 ? h > w : w > h; // orientación visual actual
    if (orient === "auto" ? vland !== TW > TH : (orient === "land") !== TW > TH) [TW, TH] = [TH, TW];
    if (rot % 180) [TW, TH] = [TH, TW]; // a espacio sin girar
    const s = fit ? Math.min(TW / w, TH / h) : 1;
    const ox = (TW - w * s) / 2, oy = (TH - h * s) / 2;
    const f = (x, y) => [(x - b[0]) * s + ox, (y - b[1]) * s + oy];
    appendContent(doc, po, `q ${s.toFixed(6)} 0 0 ${s.toFixed(6)} ${(ox - b[0] * s).toFixed(4)} ${(oy - b[1] * s).toFixed(4)} cm\n`, true);
    const c = po.get("Contents"); const arr = c.resolve(); arr.push(doc.addStream("\nQ\n", {}));
    po.put("MediaBox", [0, 0, TW, TH]); for (const k of ["CropBox", "TrimBox", "BleedBox", "ArtBox"]) if (!po.get(k).isNull()) po.delete(k);
    const an = po.get("Annots");
    if (an && an.isArray()) an.forEach((ref) => {
      const a = ref.resolve(); if (!a.isDictionary()) return;
      const r = tx(a.get("Rect"), f); if (r) a.put("Rect", [Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])]);
      for (const k of ["QuadPoints", "Vertices", "L", "CL"]) { const v = tx(a.get(k), f); if (v) a.put(k, v); }
      const ink = a.get("InkList"); if (ink && ink.isArray()) { const out = doc.newArray(); ink.forEach(st => out.push(tx(st, f))); a.put("InkList", out); }
      const bs = a.get("BS"); if (fit && bs && bs.isDictionary() && !bs.get("W").isNull()) bs.put("W", bs.get("W").asNumber() * s);
    });
  }
}
export async function pageSize(app) {
  const d = needDoc(app); if (!d) return;
  const r = await ui.form("Tamaño de página", [
    { name: "size", label: "Nuevo tamaño", type: "select", value: settings.data.lastSize || "A4", options: [...Object.keys(SIZES).map(k => [k, `${k} (${SIZES[k][0]} × ${SIZES[k][1]} mm)`]), ["same", "Igual que la página nº…"], ["custom", "Personalizado (mm)"]] },
    { name: "ref", label: "Página de referencia", type: "number", value: 1, min: 1, max: d.numPages, show: v => v.size === "same" },
    { name: "w", label: "Ancho (mm)", type: "number", value: 210, min: 10, show: v => v.size === "custom" },
    { name: "h", label: "Alto (mm)", type: "number", value: 297, min: 10, show: v => v.size === "custom" },
    { name: "orient", label: "Orientación", type: "select", value: "auto", options: [["auto", "Como cada página"], ["port", "Vertical"], ["land", "Horizontal"]] },
    { name: "fit", label: "Contenido", type: "select", value: "fit", options: [["fit", "Escalar para ajustar (planos A1 → A3, etc.)"], ["none", "Mantener a escala real (centrar, añadir o recortar márgenes)"]] },
    { name: "range", label: `Páginas (1-${d.numPages})`, value: "1-" },
  ], { okText: "Aplicar", intro: "<small>Escala el contenido, los comentarios y los campos. En planos, la escala nominal cambia en la misma proporción (A1 → A3 = ×0,5): ajuste <b>Medir › Escala</b> después.</small>" });
  if (!r) return;
  settings.data.lastSize = r.size; settings.save();
  let target;
  if (r.size === "custom") target = [r.w * MM, r.h * MM];
  else if (r.size === "same") { const doc = await d.muDoc(); const b = boxOf(doc.findPage(Math.max(0, r.ref - 1))); target = [b[2] - b[0], b[3] - b[1]]; }
  else target = SIZES[r.size].map(v => v * MM);
  const pages = parsePageRanges(r.range, d.numPages); if (!pages.length) return ui.toast("Intervalo no válido", "err");
  await d.withMu("Tamaño de página", (doc) => resizePages(doc, pages, target, { fit: r.fit === "fit", orient: r.orient }));
  ui.toast(`${pages.length} página(s) a ${r.size === "custom" ? `${r.w}×${r.h} mm` : r.size === "same" ? "tamaño de la página " + r.ref : r.size}`, "ok");
}

// =====================================================================
// 9. ENLACES
// =====================================================================
export function linkUri(doc, t) {
  if (t.kind === "page") return doc.formatLinkURI({ type: "FitH", chapter: 0, page: Math.max(0, t.page - 1), x: 0, y: 0, width: 0, height: 0, zoom: 0 });
  if (t.kind === "mail") return "mailto:" + t.value.trim();
  if (t.kind === "file") return "file:" + t.value.trim();
  let u = t.value.trim(); if (!/^[a-z][\w+.-]*:/i.test(u)) u = "https://" + u; return u;
}
export function describeUri(doc, uri) {
  if (!uri) return { kind: "url", value: "", label: "—" };
  if (uri.startsWith("#") || /^[^:]*#page=/.test(uri)) { try { const loc = doc.resolveLink(uri); const p = doc.pageNumberFromLocation ? doc.pageNumberFromLocation(loc) : loc?.page ?? loc; return { kind: "page", page: (typeof p === "number" ? p : 0) + 1, label: `Página ${(typeof p === "number" ? p : 0) + 1}` }; } catch { return { kind: "page", page: 1, label: uri }; } }
  if (/^mailto:/i.test(uri)) return { kind: "mail", value: uri.slice(7), label: "✉ " + uri.slice(7) };
  if (/^file:/i.test(uri)) return { kind: "file", value: uri.replace(/^file:(\/\/)?/i, ""), label: "📄 " + uri.replace(/^file:(\/\/)?/i, "") };
  return { kind: "url", value: uri, label: "🌐 " + uri };
}
async function askTarget(d, cur = null) {
  const r = await ui.form(cur ? "Editar enlace" : "Nuevo enlace", [
    { name: "kind", label: "Destino", type: "select", value: cur?.kind || "page", options: [["page", "Página de este documento"], ["url", "Página web"], ["mail", "Correo electrónico"], ["file", "Otro archivo (ruta relativa)"]] },
    { name: "page", label: `Página (1-${d.numPages})`, type: "number", value: cur?.page || (d.viewer?.current || 0) + 1, min: 1, max: d.numPages, show: v => v.kind === "page" },
    { name: "value", label: "Dirección", value: cur?.value || "", placeholder: "www.ejemplo.es · nombre@dominio.es · Anexo_1.pdf", show: v => v.kind !== "page" },
  ], { okText: cur ? "Guardar" : "Crear enlace" });
  if (!r || (r.kind !== "page" && !r.value.trim())) return null;
  return r;
}
export async function createLinkAt(app, pageIndex, rect) {
  const d = app.active; const t = await askTarget(d); if (!t) return;
  await d.withMu("Crear enlace", (doc) => { doc.loadPage(pageIndex).createLink(rect, linkUri(doc, t)); });
  ui.toast("Enlace creado", "ok"); app.sidebar?.refresh("links");
}
export function listLinks(doc) {
  const out = [];
  for (let i = 0; i < doc.countPages(); i++) doc.loadPage(i).getLinks().forEach((l, k) => { out.push({ page: i, index: k, rect: l.getBounds(), uri: l.getURI(), ...describeUri(doc, l.getURI()) }); });
  return out;
}
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>()"']+[^\s<>()"'.,;:!?]/gi, MAIL_RE = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;
/** Convierte en enlaces las direcciones web y de correo escritas en el texto */
export async function autoLinks(app) {
  const d = needDoc(app); if (!d) return;
  let n = 0;
  await d.withMu("Crear enlaces automáticos", (doc) => {
    for (let i = 0; i < doc.countPages(); i++) {
      const page = doc.loadPage(i); const text = page.toStructuredText().asText();
      const have = new Set(page.getLinks().map(l => l.getURI()));
      const found = new Set([...text.matchAll(URL_RE)].map(m => m[0]).concat([...text.matchAll(MAIL_RE)].map(m => m[0])));
      for (const t of found) {
        const uri = t.includes("@") && !/^https?:|^www\./i.test(t) ? "mailto:" + t : (/^www\./i.test(t) ? "https://" + t : t);
        if (have.has(uri)) continue;
        for (const q of page.search(t)) { const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]]; page.createLink([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], uri); n++; }
        have.add(uri);
      }
    }
    if (!n) return false;
  });
  ui.toast(n ? `${n} enlace(s) creados a partir de direcciones web y correos` : "No se encontraron direcciones sin enlace", n ? "ok" : "info");
  app.sidebar?.refresh("links");
}
export async function fillLinks(sb, d, c, act) {
  act.innerHTML = `<button title="Dibujar un enlace" data-a="new">${icon("link")}</button><button title="Detectar direcciones web y correos" data-a="auto">${icon("wand-sparkles")}</button>`;
  act.querySelector('[data-a="new"]').onclick = () => sb.app.cmd("tool:link");
  act.querySelector('[data-a="auto"]').onclick = () => autoLinks(sb.app);
  const doc = await d.muDoc(); const list = listLinks(doc);
  if (!list.length) { c.innerHTML = `<div class="empty">Sin enlaces.<br><small>Pulse ${icon("link")} y dibuje un recuadro, o ${icon("wand-sparkles")} para enlazar las direcciones web y correos del texto.</small></div>`; return; }
  let last = -1;
  for (const l of list) {
    if (l.page !== last) { const h = document.createElement("div"); h.className = "cpage"; h.textContent = "Página " + (l.page + 1); c.appendChild(h); last = l.page; }
    const e = document.createElement("div"); e.className = "lnk";
    e.innerHTML = `<span class="lt" title="${ui.esc(l.uri || "")}">${ui.esc(l.label)}</span><button class="mini" data-a="ed" title="Editar">${icon("pencil")}</button><button class="mini" data-a="del" title="Eliminar">✕</button>`;
    e.querySelector(".lt").onclick = () => d.viewer.goTo(l.page, l.rect[1]);
    e.querySelector('[data-a="ed"]').onclick = async () => { const t = await askTarget(d, l); if (!t) return; await d.withMu("Editar enlace", (m) => { m.loadPage(l.page).getLinks()[l.index].setURI(linkUri(m, t)); }); sb.refresh(); };
    e.querySelector('[data-a="del"]').onclick = async () => { await d.withMu("Eliminar enlace", (m) => { const p = m.loadPage(l.page); p.deleteLink(p.getLinks()[l.index]); }); sb.refresh(); };
    c.appendChild(e);
  }
}

// =====================================================================
// 10. NUMERACIÓN BATES Y ETIQUETAS DE PÁGINA
// =====================================================================
const POS = [["br", "Abajo derecha"], ["bc", "Abajo centro"], ["bl", "Abajo izquierda"], ["tr", "Arriba derecha"], ["tc", "Arriba centro"], ["tl", "Arriba izquierda"]];
/** Estampa texto en páginas (pdf-lib), respetando el giro de cada página. painter(i, k) → texto */
export async function stampText(bytes, pages, textFor, { pos = "br", size = 10, color = "#000000", margin = 10, bold = false, box = false } = {}) {
  const PL = await pdflib(); const pdf = await PL.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const f = await pdf.embedFont(bold ? PL.StandardFonts.HelveticaBold : PL.StandardFonts.Helvetica); const [cr, cg, cb] = hexToRgb01(color);
  const all = pdf.getPages(); const mg = margin * MM;
  pages.forEach((i, k) => {
    const page = all[i]; if (!page) return; const rot = ((page.getRotation().angle % 360) + 360) % 360; const c = page.getCropBox();
    const vw = rot % 180 ? c.height : c.width, vh = rot % 180 ? c.width : c.height;
    const P = (x, y) => rot === 90 ? { x: c.x + c.width - y, y: c.y + x } : rot === 180 ? { x: c.x + c.width - x, y: c.y + c.height - y } : rot === 270 ? { x: c.x + y, y: c.y + c.height - x } : { x: c.x + x, y: c.y + y };
    const t = textFor(i, k); if (!t) return; const w = f.widthOfTextAtSize(t, size);
    const x = pos[1] === "l" ? mg : pos[1] === "c" ? (vw - w) / 2 : vw - mg - w, y = pos[0] === "t" ? vh - mg - size * 0.8 : mg;
    if (box) { const pb = P(x - 3, y - 3); page.drawRectangle({ x: pb.x, y: pb.y, width: w + 6, height: size + 4, color: PL.rgb(1, 1, 1), opacity: 0.85, rotate: PL.degrees(rot) }); }
    const pt = P(x, y); page.drawText(t, { x: pt.x, y: pt.y, size, font: f, color: PL.rgb(cr, cg, cb), rotate: PL.degrees(rot) });
  });
  return pdf.save({ useObjectStreams: true });
}
export const batesText = (o, n) => (o.prefix || "") + String(n).padStart(o.digits || 6, "0") + (o.suffix || "");
export async function batesNumbering(app) {
  const d = needDoc(app); if (!d) return;
  const p = settings.data.bates || {};
  const multi = app.docs.length > 1;
  const r = await ui.form("Numeración Bates", [
    { name: "prefix", label: "Prefijo", value: p.prefix ?? "EXP-", placeholder: "Ej.: EXP-2026-" },
    { name: "start", label: "Primer número", type: "number", value: p.next ?? 1, min: 0 },
    { name: "digits", label: "Dígitos", type: "number", value: p.digits ?? 6, min: 1, max: 12 },
    { name: "suffix", label: "Sufijo", value: p.suffix ?? "" },
    { name: "pos", label: "Posición", type: "select", value: p.pos || "br", options: POS },
    { name: "size", label: "Tamaño (pt)", type: "number", value: p.size ?? 9, min: 4, max: 36 },
    { name: "color", label: "Color", type: "color", value: p.color || "#000000" },
    { name: "box", label: "Fondo blanco detrás del número (legible sobre planos)", type: "checkbox", value: p.box ?? true },
    ...(multi ? [{ name: "all", label: `Numerar seguidos todos los documentos abiertos (${app.docs.length}), en el orden de las pestañas`, type: "checkbox", value: false }] : []),
    { name: "range", label: "Páginas", value: "1-", show: v => !v.all },
  ], { okText: "Numerar", intro: `<small>Ejemplo: <b>${ui.esc(batesText({ prefix: p.prefix ?? "EXP-", digits: p.digits ?? 6 }, p.next ?? 1))}</b>. El siguiente número se recuerda para continuar en otros documentos.</small>` });
  if (!r) return;
  const docs = r.all ? app.docs : [d]; let n = r.start;
  for (const doc of docs) {
    const pages = r.all ? [...Array(doc.numPages).keys()] : parsePageRanges(r.range, doc.numPages);
    const base = n;
    const ok = await doc.modify("Numeración Bates", (bytes) => stampText(bytes, pages, (i, k) => batesText(r, base + k), { pos: r.pos, size: r.size, color: r.color, box: r.box }));
    if (ok) n += pages.length;
  }
  settings.data.bates = { prefix: r.prefix, digits: r.digits, suffix: r.suffix, pos: r.pos, size: r.size, color: r.color, box: r.box, next: n }; settings.save();
  ui.toast(`Numerado ${batesText(r, r.start)} … ${batesText(r, n - 1)}`, "ok", 5000);
}
const STYLE = [["D", "1, 2, 3…"], ["r", "i, ii, iii…"], ["R", "I, II, III…"], ["a", "a, b, c…"], ["A", "A, B, C…"], ["", "Sin número (solo prefijo)"]];
export async function pageLabels(app) {
  const d = needDoc(app); if (!d) return;
  const labels = await d.pdf.getPageLabels().catch(() => null);
  const cur = (d.viewer?.current || 0) + 1;
  const r = await ui.form("Etiquetas de página", [
    { name: "html", type: "html", html: `<small>Las etiquetas son el número que muestra el visor (portada, i, ii… y después 1, 2, 3…), sin cambiar el contenido de la página.${labels ? `<br>Actuales: ${labels.slice(0, 12).map((l, k) => `<b>${k + 1}</b>→${ui.esc(l)}`).join(" · ")}${labels.length > 12 ? " …" : ""}` : ""}</small>` },
    { name: "from", label: "Desde la página", type: "number", value: cur, min: 1, max: d.numPages },
    { name: "style", label: "Estilo", type: "select", value: "D", options: STYLE },
    { name: "prefix", label: "Prefijo (opcional)", value: "", placeholder: "Ej.: Anexo A-" },
    { name: "start", label: "Empezar en", type: "number", value: 1, min: 1 },
    { name: "remove", label: "Quitar todas las etiquetas", type: "checkbox", value: false },
  ], { okText: "Aplicar" });
  if (!r) return;
  await d.withMu("Etiquetas de página", (doc) => {
    if (r.remove) { const root = doc.getTrailer().get("Root"); if (!root.get("PageLabels").isNull()) root.delete("PageLabels"); else return false; return; }
    doc.setPageLabels(r.from - 1, r.style || "D", r.prefix, r.start);
    if (r.style === "") { /* sin número: MuPDF necesita un estilo; se deja solo el prefijo */ const pl = doc.getTrailer().get("Root").get("PageLabels").get("Nums"); for (let k = 0; k < pl.length; k += 2) if (pl.get(k).asNumber() === r.from - 1) pl.get(k + 1).delete("S"); }
  });
  ui.toast("Etiquetas de página aplicadas", "ok");
}

// =====================================================================
// 11. ARCHIVOS ADJUNTOS
// =====================================================================
export function listAttachments(doc) {
  const out = []; const efs = doc.getEmbeddedFiles();
  for (const [name, fs] of Object.entries(efs)) {
    let p = {}; try { p = doc.getFilespecParams(fs); } catch {}
    let size = 0; try { size = doc.getEmbeddedFileContents(fs)?.getLength?.() ?? 0; } catch {}
    out.push({ name, fs, where: "doc", mime: p.mimetype, date: p.modificationDate, size });
  }
  for (let i = 0; i < doc.countPages(); i++) doc.loadPage(i).getAnnotations().forEach((a, k) => {
    if (a.getType() !== "FileAttachment") return; const fs = a.getObject().get("FS"); if (!fs || fs.isNull()) return;
    let p = {}; try { p = doc.getFilespecParams(fs); } catch {}
    out.push({ name: p.filename || "adjunto", fs, where: "page", page: i, index: k, mime: p.mimetype, date: p.modificationDate });
  });
  return out;
}
const MIME = { pdf: "application/pdf", dwg: "image/vnd.dwg", dxf: "image/vnd.dxf", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xls: "application/vnd.ms-excel", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", doc: "application/msword", csv: "text/csv", txt: "text/plain", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", zip: "application/zip", ifc: "application/x-step", step: "application/step", stp: "application/step" };
export const mimeOf = (name) => MIME[(name.split(".").pop() || "").toLowerCase()] || "application/octet-stream";
export async function addAttachments(app, files = null) {
  const d = needDoc(app); if (!d) return;
  files = files || await pickFiles({ multiple: true }); if (!files.length) return;
  const items = await Promise.all(files.map(async f => ({ name: f.name, data: new Uint8Array(await readFile(f)), mod: new Date(f.lastModified || Date.now()) })));
  await d.withMu("Adjuntar archivos", (doc) => {
    const have = doc.getEmbeddedFiles();
    for (const it of items) {
      let name = it.name, k = 2; while (have[name]) name = it.name.replace(/(\.[^.]*)?$/, ` (${k++})$1`);
      const fs = doc.addEmbeddedFile(name, mimeOf(name), it.data, new Date(), it.mod); doc.insertEmbeddedFile(name, fs); have[name] = fs;
    }
  });
  ui.toast(`${items.length} archivo(s) adjuntado(s)`, "ok"); app.sidebar?.open("attach");
}
const fmtSize = (n) => n > 1048576 ? (n / 1048576).toFixed(1).replace(".", ",") + " MB" : n > 1024 ? Math.round(n / 1024) + " KB" : n ? n + " B" : "";
export async function fillAttachments(sb, d, c, act) {
  act.innerHTML = `<button title="Adjuntar archivos" data-a="add">${icon("paperclip")}</button><button title="Descargar todos (ZIP)" data-a="all">${icon("download")}</button>`;
  act.querySelector('[data-a="add"]').onclick = () => addAttachments(sb.app);
  const doc = await d.muDoc(); const list = listAttachments(doc);
  act.querySelector('[data-a="all"]').onclick = () => { if (!list.length) return; download(zip(list.map(a => ({ name: a.name, data: doc.getEmbeddedFileContents(a.fs).asUint8Array().slice() }))), baseName(d.name) + "_adjuntos.zip", "application/zip"); };
  if (!list.length) { c.innerHTML = `<div class="empty">Sin archivos adjuntos.<br><small>Pulse ${icon("paperclip")} para adjuntar hojas de cálculo, DWG, fotos u otros PDF al documento.</small></div>`; return; }
  for (const a of list) {
    const e = document.createElement("div"); e.className = "lnk att";
    e.innerHTML = `<span class="lt" title="Abrir">${icon(a.mime === "application/pdf" ? "file-text" : "file")} ${ui.esc(a.name)} <small>${fmtSize(a.size)}${a.where === "page" ? ` · p. ${a.page + 1}` : ""}</small></span><button class="mini" data-a="dl" title="Descargar">${icon("download")}</button>${a.where === "doc" ? `<button class="mini" data-a="del" title="Eliminar">✕</button>` : ""}`;
    const bytes = () => doc.getEmbeddedFileContents(a.fs).asUint8Array().slice();
    e.querySelector(".lt").onclick = () => { if (/\.pdf$/i.test(a.name) || a.mime === "application/pdf") sb.app.openBytes(bytes(), a.name); else download(bytes(), a.name, a.mime || mimeOf(a.name)); };
    e.querySelector('[data-a="dl"]').onclick = () => download(bytes(), a.name, a.mime || mimeOf(a.name));
    const del = e.querySelector('[data-a="del"]'); if (del) del.onclick = async () => { if (!(await ui.confirm("Eliminar adjunto", `¿Eliminar «${ui.esc(a.name)}» del documento?`, "Eliminar", true))) return; await d.withMu("Eliminar adjunto", (m) => { m.deleteEmbeddedFile(a.name); }); sb.refresh(); };
    c.appendChild(e);
  }
}
