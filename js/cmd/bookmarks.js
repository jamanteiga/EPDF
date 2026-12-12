// ePDF — marcadores (índice del documento) con niveles: añadir, anidar, mover, renombrar y eliminar.
// Se trabaja sobre una copia del árbol y se reescribe el /Outlines completo en una sola operación
// (una sola entrada en Deshacer).
// SPDX-License-Identifier: AGPL-3.0-or-later
import * as ui from "../ui/dialogs.js";

// ---------- árbol ----------
export function readTree(doc) {
  const conv = (list) => (list || []).map(o => ({ title: o.title || "", uri: o.uri || null, page: typeof o.page === "number" ? o.page : (o.page?.page ?? null), open: o.open !== false, kids: conv(o.down) }));
  try { return conv(doc.loadOutline()); } catch { return []; }
}
export function writeTree(doc, tree) {
  const it = doc.outlineIterator(); let n = 0; while (it.item() && n++ < 100000) it.delete();
  const link = (p) => doc.formatLinkURI({ type: "FitH", chapter: 0, page: p, x: 0, y: 0, width: 0, height: 0, zoom: 0 });
  const w = (items) => { for (const b of items) { it.insert({ title: b.title, uri: b.uri || link(b.page ?? 0), open: b.open !== false }); if (b.kids?.length) { it.prev(); it.down(); w(b.kids); it.up(); it.next(); } } };
  w(tree);
}
const at = (tree, path) => path.reduce((node, k, i) => i === 0 ? tree[k] : node.kids[k], null);
const siblings = (tree, path) => path.length === 1 ? tree : at(tree, path.slice(0, -1)).kids;
export function flat(tree, out = [], path = [], lvl = 0) { tree.forEach((b, k) => { out.push({ b, path: [...path, k], lvl }); flat(b.kids, out, [...path, k], lvl + 1); }); return out; }
/** Inserta respetando el orden de páginas entre hermanos */
function insertSorted(list, node) { let k = list.findIndex(x => (x.page ?? 1e9) > (node.page ?? 0)); if (k < 0) k = list.length; list.splice(k, 0, node); }

/** Título propuesto: la línea de letra más grande de la parte alta de la página */
async function suggestTitle(d, i) {
  try {
    const js = JSON.parse((await d.muDoc()).loadPage(i).toStructuredText().asJSON()); let best = null;
    for (const b of js.blocks) if (b.type === "text") for (const l of b.lines) { const t = l.text.trim(); if (t.length < 3 || t.length > 90 || /^\d+$/.test(t)) continue; const s = l.font.size * (l.font.weight === "bold" ? 1.15 : 1) - l.bbox.y / 2000; if (!best || s > best.s) best = { t, s }; }
    return best?.t || `Página ${i + 1}`;
  } catch { return `Página ${i + 1}`; }
}

async function edit(app, label, fn) {
  const d = app.active; if (!d) return;
  let changed = false;
  await d.withMu(label, (doc) => { const tree = readTree(doc); if (fn(tree) === false) return false; writeTree(doc, tree); changed = true; });
  if (changed) app.sidebar?.open("bookmarks");
  return changed;
}

// ---------- acciones ----------
/** Añadir marcador (Ctrl+B): página actual por defecto; puede colocarse dentro de otro marcador */
export async function addBookmark(app, parentPath = null) {
  const d = app.active; if (!d) return ui.toast("Abra un documento primero");
  const i = d.viewer?.current || 0;
  const tree = readTree(await d.muDoc()); const all = flat(tree);
  // por defecto: dentro del marcador elegido, o al nivel principal
  const opts = [["", "Nivel principal (marcador principal)"], ...all.map(x => [x.path.join("."), `${"   ".repeat(x.lvl + 1)}↳ dentro de «${x.b.title.slice(0, 50)}»${x.b.page != null ? ` (p. ${x.b.page + 1})` : ""}`])];
  const r = await ui.form("Nuevo marcador", [
    { name: "title", label: "Título", value: await suggestTitle(d, i) },
    { name: "page", label: `Página (1–${d.numPages})`, type: "number", value: i + 1, min: 1, max: d.numPages },
    { name: "parent", label: "Ubicación", type: "select", value: parentPath ? parentPath.join(".") : "", options: opts },
  ], { okText: "Añadir", intro: `<small>Atajo: <b>Ctrl+B</b> (⌘B en Mac). Para crear un índice con niveles, elija «dentro de…» un marcador principal.</small>` });
  if (!r || !r.title.trim()) return;
  const page = Math.min(d.numPages, Math.max(1, +r.page || i + 1)) - 1;
  const node = { title: r.title.trim(), uri: null, page, open: true, kids: [] };
  await edit(app, "Añadir marcador", (t) => { if (r.parent === "") insertSorted(t, node); else { const p = at(t, r.parent.split(".").map(Number)); p.open = true; insertSorted(p.kids, node); } });
}
export async function renameBookmark(app, path) {
  const d = app.active; const b = at(readTree(await d.muDoc()), path); if (!b) return;
  const r = await ui.form("Editar marcador", [
    { name: "title", label: "Título", value: b.title },
    { name: "page", label: `Página de destino (1–${d.numPages})`, type: "number", value: (b.page ?? 0) + 1, min: 1, max: d.numPages },
  ], { okText: "Guardar" });
  if (!r || !r.title.trim()) return;
  const np = Math.min(d.numPages, Math.max(1, +r.page || 1)) - 1;
  await edit(app, "Editar marcador", (t) => { const x = at(t, path); x.title = r.title.trim(); if (np !== x.page) { x.page = np; x.uri = null; } });
}
export async function deleteBookmark(app, path) {
  await edit(app, "Eliminar marcador", (t) => { siblings(t, path).splice(path.at(-1), 1); });
}
/** Meter dentro del marcador anterior (bajar un nivel) */
export async function indentBookmark(app, path) {
  if (path.at(-1) === 0) return ui.toast("Necesita un marcador anterior en el mismo nivel para meterlo dentro");
  await edit(app, "Bajar nivel", (t) => { const sib = siblings(t, path); const [n] = sib.splice(path.at(-1), 1); const prev = sib[path.at(-1) - 1]; prev.open = true; prev.kids.push(n); });
}
/** Sacar al nivel superior (subir un nivel), justo después de su padre */
export async function outdentBookmark(app, path) {
  if (path.length === 1) return ui.toast("Ya es un marcador principal");
  await edit(app, "Subir nivel", (t) => { const sib = siblings(t, path); const [n] = sib.splice(path.at(-1), 1); const pp = path.slice(0, -1); siblings(t, pp).splice(pp.at(-1) + 1, 0, n); });
}
export async function moveBookmark(app, path, dir) {
  await edit(app, dir < 0 ? "Subir marcador" : "Bajar marcador", (t) => { const sib = siblings(t, path), k = path.at(-1), j = k + dir; if (j < 0 || j >= sib.length) return false; [sib[k], sib[j]] = [sib[j], sib[k]]; });
}
export async function sortBookmarks(app) {
  await edit(app, "Ordenar marcadores", (t) => { const s = (l) => { l.sort((a, b) => (a.page ?? 1e9) - (b.page ?? 1e9)); l.forEach(x => s(x.kids)); }; s(t); });
}
