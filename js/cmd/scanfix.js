// ePDF — mejora de escaneados y fotos de documentos: enderezar, recortar bordes y limpiar el fondo.
// Todo se hace en el navegador sobre un canvas.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { settings, parsePageRanges } from "../core/engine.js";
import * as ui from "../ui/dialogs.js";

function grayOf(c, maxW = 900) {
  const k = Math.min(1, maxW / c.width); const w = Math.max(1, Math.round(c.width * k)), h = Math.max(1, Math.round(c.height * k));
  const t = document.createElement("canvas"); t.width = w; t.height = h; const x = t.getContext("2d", { willReadFrequently: true });
  x.drawImage(c, 0, 0, w, h); const d = x.getImageData(0, 0, w, h).data; const g = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
  return { g, w, h, k };
}
function otsu(g) {
  const hist = new Array(256).fill(0); for (const v of g) hist[v]++;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, th = 128; const tot = g.length;
  for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = tot - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF; const v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; th = t; } }
  return th;
}
/** Ángulo de inclinación (grados) por varianza del perfil de proyección horizontal */
export function skewAngle(c) {
  const { g, w, h } = grayOf(c, 700); const th = otsu(g);
  const pts = []; for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 2) if (g[y * w + x] < th) pts.push(x - w / 2, y - h / 2);
  if (pts.length < 200) return 0;
  const score = (deg) => { const a = deg * Math.PI / 180, s = Math.sin(a), co = Math.cos(a); const bins = new Float64Array(h * 2 + 4); for (let i = 0; i < pts.length; i += 2) { const yy = Math.round(-pts[i] * s + pts[i + 1] * co + h); if (yy >= 0 && yy < bins.length) bins[yy]++; } let v = 0; for (const b of bins) v += b * b; return v; };
  let best = 0, bs = -1;
  for (let a = -10; a <= 10; a += 0.5) { const sc = score(a); if (sc > bs) { bs = sc; best = a; } }
  for (let a = best - 0.5; a <= best + 0.5; a += 0.1) { const sc = score(a); if (sc > bs) { bs = sc; best = a; } }
  return Math.abs(best) < 0.15 ? 0 : best;
}
function edgeColor(c) { const x = c.getContext("2d", { willReadFrequently: true }); const pts = [[2, 2], [c.width - 3, 2], [2, c.height - 3], [c.width - 3, c.height - 3]].map(([a, b]) => x.getImageData(a, b, 1, 1).data); const avg = (k) => Math.round(pts.reduce((s, p) => s + p[k], 0) / 4); return `rgb(${avg(0)},${avg(1)},${avg(2)})`; }
function rotate(c, deg, fill = "#fff") {
  if (!deg) return c; const a = -deg * Math.PI / 180, s = Math.abs(Math.sin(a)), co = Math.abs(Math.cos(a));
  const W = Math.round(c.width * co + c.height * s), H = Math.round(c.width * s + c.height * co);
  const o = document.createElement("canvas"); o.width = W; o.height = H; const x = o.getContext("2d");
  x.fillStyle = fill; x.fillRect(0, 0, W, H); x.translate(W / 2, H / 2); x.rotate(a); x.drawImage(c, -c.width / 2, -c.height / 2); return o;
}
/** Recorta bordes oscuros o irregulares (mesa, sombra) alrededor del papel */
export function cropBox(c, need = 0.55, rel = 0.78) {
  const { g, w, h, k } = grayOf(c, 600);
  const sorted = Float32Array.from(g).sort(); const paper = sorted[Math.floor(sorted.length * 0.85)]; const lim = paper * rel;
  const rowOk = (y) => { let n = 0; for (let x = 0; x < w; x++) if (g[y * w + x] >= lim) n++; return n / w > need; };
  const colOk = (x, y0, y1) => { let n = 0; for (let y = y0; y < y1; y++) if (g[y * w + x] >= lim) n++; return n / Math.max(1, y1 - y0) > need; };
  let top = 0, bot = h - 1; while (top < h / 3 && !rowOk(top)) top++; while (bot > h * 2 / 3 && !rowOk(bot)) bot--;
  let left = 0, right = w - 1; while (left < w / 3 && !colOk(left, top, bot)) left++; while (right > w * 2 / 3 && !colOk(right, top, bot)) right--;
  const m = 2; const r = [Math.max(0, left + m), Math.max(0, top + m), Math.min(w, right - m), Math.min(h, bot - m)].map(v => v / k);
  if (r[2] - r[0] < c.width * 0.5 || r[3] - r[1] < c.height * 0.5) return null;
  if (r[0] < 4 && r[1] < 4 && c.width - r[2] < 4 && c.height - r[3] < 4) return null;
  return r;
}
function crop(c, r) { if (!r) return c; const o = document.createElement("canvas"); o.width = Math.round(r[2] - r[0]); o.height = Math.round(r[3] - r[1]); o.getContext("2d").drawImage(c, -r[0], -r[1]); return o; }
/** Fondo blanco uniforme: divide por una estimación del fondo (quita sombras y papel amarillento) */
function clean(c, mode) {
  const W = c.width, H = c.height; const x = c.getContext("2d", { willReadFrequently: true }); const im = x.getImageData(0, 0, W, H); const d = im.data;
  // fondo: máximos locales a baja resolución, suavizados
  const S = 32, bw = Math.ceil(W / S), bh = Math.ceil(H / S); const bg = new Float32Array(bw * bh * 3);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const vals = [[], [], []];
    for (let y = by * S; y < Math.min(H, by * S + S); y += 4) for (let xx = bx * S; xx < Math.min(W, bx * S + S); xx += 4) { const j = (y * W + xx) * 4; vals[0].push(d[j]); vals[1].push(d[j + 1]); vals[2].push(d[j + 2]); }
    for (let ch = 0; ch < 3; ch++) { const v = vals[ch].sort((a, b) => a - b); bg[(by * bw + bx) * 3 + ch] = v[Math.floor(v.length * 0.9)] || 255; }
  }
  const blur = new Float32Array(bg.length);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) for (let ch = 0; ch < 3; ch++) { let s = 0, n = 0; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const yy = by + dy, xx = bx + dx; if (yy < 0 || xx < 0 || yy >= bh || xx >= bw) continue; s += bg[(yy * bw + xx) * 3 + ch]; n++; } blur[(by * bw + bx) * 3 + ch] = Math.max(60, s / n); }
  const bgAt = (xx, y, ch) => { const fx = Math.min(bw - 1.001, Math.max(0, xx / S - 0.5)), fy = Math.min(bh - 1.001, Math.max(0, y / S - 0.5)); const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0; const g = (a, b) => blur[(b * bw + a) * 3 + ch]; return (g(x0, y0) * (1 - tx) + g(x0 + 1, y0) * tx) * (1 - ty) + (g(x0, y0 + 1) * (1 - tx) + g(x0 + 1, y0 + 1) * tx) * ty; };
  for (let y = 0; y < H; y++) for (let xx = 0; xx < W; xx++) {
    const j = (y * W + xx) * 4; let r = d[j] / bgAt(xx, y, 0) * 255, g = d[j + 1] / bgAt(xx, y, 1) * 255, b = d[j + 2] / bgAt(xx, y, 2) * 255;
    // contraste: lleva el papel a blanco puro y oscurece la tinta
    const f = (v) => Math.max(0, Math.min(255, (v - 40) * 255 / 190));
    r = f(r); g = f(g); b = f(b);
    if (mode !== "color") { let L = 0.299 * r + 0.587 * g + 0.114 * b; if (mode === "bw") L = L > 165 ? 255 : 0; r = g = b = L; }
    d[j] = r; d[j + 1] = g; d[j + 2] = b;
  }
  x.putImageData(im, 0, 0); return c;
}
/** Proceso completo. opts: { deskew, crop, clean, mode: color|gray|bw } → { canvas, angle, cropped } */
export function enhance(src, opts = {}) {
  const o = { deskew: true, crop: true, clean: true, mode: "color", ...opts };
  let c = document.createElement("canvas"); c.width = src.width; c.height = src.height; c.getContext("2d").drawImage(src, 0, 0);
  let angle = 0, cropped = false;
  if (o.crop) { const r = cropBox(c, 0.5, 0.55); if (r) { c = crop(c, r); cropped = true; } }   // 1) quitar la mesa
  if (o.deskew) { angle = skewAngle(c); if (angle) c = rotate(c, angle, o.crop ? "#000" : "#fff"); } // 2) enderezar (relleno oscuro para recortarlo)
  if (o.crop) { const r = cropBox(c, 0.85, 0.6); if (r) { c = crop(c, r); cropped = true; } }   // 3) recorte fino: bordes ya rectos
  if (o.clean || o.mode !== "color") clean(c, o.mode);
  return { canvas: c, angle, cropped };
}
export async function enhanceFile(file, opts) {
  const bmp = await createImageBitmap(file); const c = document.createElement("canvas"); const k = Math.min(1, 3000 / Math.max(bmp.width, bmp.height));
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k); const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(bmp, 0, 0, c.width, c.height);
  const r = enhance(c, opts);
  const blob = await new Promise(res => r.canvas.toBlob(res, opts?.mode === "bw" ? "image/png" : "image/jpeg", 0.85));
  return new File([blob], file.name.replace(/\.\w+$/, "") + (opts?.mode === "bw" ? ".png" : ".jpg"), { type: blob.type });
}
export async function askOptions(title = "Mejorar escaneado", extra = []) {
  const p = settings.data.scanFix || {};
  const r = await ui.form(title, [
    { name: "on", label: "Mejorar automáticamente", type: "checkbox", value: p.on ?? true },
    { name: "deskew", label: "Enderezar (corrige hasta ±10°)", type: "checkbox", value: p.deskew ?? true, show: v => v.on },
    { name: "crop", label: "Recortar bordes (mesa, sombras)", type: "checkbox", value: p.crop ?? true, show: v => v.on },
    { name: "clean", label: "Limpiar el fondo (papel blanco, sin sombras)", type: "checkbox", value: p.clean ?? true, show: v => v.on },
    { name: "mode", label: "Color", type: "select", value: p.mode || "color", options: [["color", "Color"], ["gray", "Escala de grises"], ["bw", "Blanco y negro (texto, menos peso)"]], show: v => v.on },
    ...extra,
  ], { okText: "Aceptar" });
  if (!r) return null;
  settings.data.scanFix = { on: r.on, deskew: r.deskew, crop: r.crop, clean: r.clean, mode: r.mode }; settings.save();
  return r;
}

/** Mejora páginas escaneadas del documento abierto (se convierten en imagen mejorada) */
export async function enhancePages(app) {
  const d = app.active; if (!d) return ui.toast("Abra un documento primero");
  const r = await askOptions("Mejorar escaneado", [
    { name: "range", label: `Páginas (1-${d.numPages})`, value: "1-" },
    { name: "dpi", label: "Resolución", type: "select", value: "200", options: [["150", "150 ppp"], ["200", "200 ppp (recomendada)"], ["300", "300 ppp (texto pequeño)"]] },
  ]);
  if (!r || !r.on) return;
  const pages = parsePageRanges(r.range, d.numPages); if (!pages.length) return;
  const mdoc = await d.muDoc();
  const withText = pages.filter(i => mdoc.loadPage(i).toStructuredText().asText().trim().length > 40);
  if (withText.length && !(await ui.confirm("Mejorar escaneado", `${withText.length} de las páginas elegidas tienen texto digital o una capa OCR. Al mejorarlas se convierten en imagen y ese texto se pierde (puede volver a aplicar OCR después).<br><br>¿Continuar?`, "Continuar"))) return;
  const imgs = []; const angles = [];
  const ok = await ui.run("Mejorando páginas…", async (b) => {
    for (const [n, i] of pages.entries()) {
      b.set(`Página ${i + 1}… (${n + 1}/${pages.length})`, n / pages.length);
      const pg = await d.pdf.getPage(i + 1); const v = pg.getViewport({ scale: +r.dpi / 72 });
      const c = document.createElement("canvas"); c.width = Math.ceil(v.width); c.height = Math.ceil(v.height); const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
      await pg.render({ canvasContext: x, canvas: c, viewport: v }).promise;
      const e = enhance(c, r); angles.push(e.angle);
      const blob = await new Promise(res => e.canvas.toBlob(res, r.mode === "bw" ? "image/png" : "image/jpeg", 0.85));
      imgs.push({ i, bytes: new Uint8Array(await blob.arrayBuffer()), w: e.canvas.width, h: e.canvas.height, vw: pg.getViewport({ scale: 1 }).width, vh: pg.getViewport({ scale: 1 }).height });
      c.width = 0; e.canvas.width = 0;
    }
    return true;
  });
  if (!ok) return;
  await d.withMu("Mejorar escaneado", (doc, m) => {
    for (const it of imgs) {
      const img = new m.Image(it.bytes); const ref = doc.addImage(img);
      const k = Math.min(it.vw / it.w, it.vh / it.h); const dw = it.w * k, dh = it.h * k, ox = (it.vw - dw) / 2, oy = (it.vh - dh) / 2;
      const res = doc.addObject({ XObject: { Im0: ref } });
      const po = doc.addPage([0, 0, it.vw, it.vh], 0, res, `q ${dw.toFixed(3)} 0 0 ${dh.toFixed(3)} ${ox.toFixed(3)} ${oy.toFixed(3)} cm /Im0 Do Q`);
      doc.insertPage(it.i, po); doc.deletePage(it.i + 1);
    }
  });
  const tilt = angles.filter(a => a).length;
  ui.toast(`${imgs.length} página(s) mejorada(s)${tilt ? ` · ${tilt} enderezada(s)` : ""}. Aplique OCR si necesita buscar o copiar texto.`, "ok", 6000);
}
