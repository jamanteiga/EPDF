// ePDF — Biblioteca: índice de búsqueda en muchos PDF sin abrirlos.
// El texto se guarda en el propio dispositivo (IndexedDB). En Chrome/Edge se recuerdan las carpetas
// y se pueden reindexar; en Safari/iPad se guardan los archivos añadidos para poder abrirlos.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { muJob, readFile, pickFiles } from "../core/engine.js";
import { icon } from "../ui/icons.js";
import * as ui from "../ui/dialogs.js";

// ---------- almacén ----------
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => { const r = indexedDB.open("epdf-index", 1); r.onupgradeneeded = () => { const d = r.result; d.createObjectStore("docs", { keyPath: "id" }); d.createObjectStore("dirs", { keyPath: "name" }); }; r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  return dbp;
}
async function tx(store, mode, fn) { const d = await db(); return new Promise((res, rej) => { const t = d.transaction(store, mode); const s = t.objectStore(store); let out; Promise.resolve(fn(s)).then(v => out = v); t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error("Sin espacio en el dispositivo")); }); }
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
export const allDocs = () => tx("docs", "readonly", s => req(s.getAll()));
const allDirs = () => tx("dirs", "readonly", s => req(s.getAll()));
const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// ---------- indexar ----------
async function indexOne(entry, getBytes, keepBlob, onPage) {
  const prev = await tx("docs", "readonly", s => req(s.get(entry.id)));
  if (prev && prev.size === entry.size && prev.mtime === entry.mtime && !prev.error) return "igual";
  try {
    const bytes = new Uint8Array(await getBytes());
    const pages = await muJob("text", [bytes.slice()], onPage);
    const rec = { ...entry, pages: pages.map(t => t.replace(/\s+/g, " ").trim()), npages: pages.length, indexedAt: Date.now(), scanned: pages.every(t => !t.trim()) };
    if (keepBlob) rec.blob = new Blob([bytes], { type: "application/pdf" });
    await tx("docs", "readwrite", s => s.put(rec));
    return prev ? "actualizado" : "nuevo";
  } catch (e) {
    await tx("docs", "readwrite", s => s.put({ ...entry, pages: [], npages: 0, error: e.message || String(e), indexedAt: Date.now() }));
    return "error: " + (e.message || e);
  }
}
async function walk(dir, prefix = "") {
  const out = [];
  for await (const [name, h] of dir.entries()) {
    if (h.kind === "file" && /\.pdf$/i.test(name)) out.push({ path: prefix + name, handle: h });
    else if (h.kind === "directory" && !name.startsWith(".") && !/^ePDF_resultado/.test(name)) out.push(...await walk(h, prefix + name + "/"));
  }
  return out;
}
async function indexDir(dirRec, b) {
  const files = await walk(dirRec.handle); let n = 0; const stats = { nuevo: 0, actualizado: 0, igual: 0, error: 0 };
  const ids = new Set();
  for (const f of files) {
    n++; const file = await f.handle.getFile(); const id = dirRec.name + "/" + f.path; ids.add(id);
    b.set(`${f.path} (${n}/${files.length})`, n / files.length);
    const r = await indexOne({ id, name: file.name, path: f.path, dir: dirRec.name, size: file.size, mtime: file.lastModified }, () => file.arrayBuffer(), false);
    stats[r.startsWith("error") ? "error" : r]++;
  }
  // quitar del índice lo que ya no está en la carpeta
  const gone = (await allDocs()).filter(d => d.dir === dirRec.name && !ids.has(d.id));
  if (gone.length) await tx("docs", "readwrite", s => gone.forEach(d => s.delete(d.id)));
  return { ...stats, borrado: gone.length, total: files.length };
}

// ---------- buscar ----------
export async function search(q, limit = 300) {
  const docs = await allDocs(); const qn = norm(q.trim()); if (!qn) return [];
  const phrases = [...qn.matchAll(/"([^"]+)"|(\S+)/g)].map(m => m[1] || m[2]);
  const hits = [];
  for (const d of docs) (d.pages || []).forEach((t, i) => {
    const tn = norm(t); if (!phrases.every(p => tn.includes(p))) return;
    const pos = tn.indexOf(phrases[0]); let score = 0; for (const p of phrases) score += tn.split(p).length - 1;
    const s0 = Math.max(0, pos - 70), snip = t.slice(s0, pos + phrases[0].length + 110);
    hits.push({ doc: d, page: i, score, snip: (s0 ? "…" : "") + snip, pos: pos - s0 + (s0 ? 1 : 0), len: phrases[0].length });
  });
  return hits.sort((a, b) => b.score - a.score || a.doc.name.localeCompare(b.doc.name) || a.page - b.page).slice(0, limit);
}

// ---------- interfaz ----------
export async function openLibrary(app) {
  document.querySelector(".lib")?.remove();
  const el = document.createElement("div"); el.className = "ovcmp lib";
  el.innerHTML = `<div class="ovbar"><b style="margin:0 8px">${icon("library")} Biblioteca</b>
    <input type="search" class="libq" placeholder="Buscar en todos los PDF indexados… (use comillas para frases exactas)" style="flex:1;min-width:200px;height:36px;border:1px solid var(--line);border-radius:8px;padding:0 10px;font:inherit">
    ${window.showDirectoryPicker ? `<button data-a="dir">${icon("folder-plus")}<span>Añadir carpeta</span></button><button data-a="re">${icon("refresh-cw")}<span>Actualizar</span></button>` : ""}
    <button data-a="files">${icon("file-plus")}<span>Añadir archivos</span></button><button data-a="manage">${icon("settings")}<span>Índice</span></button><button data-a="close" title="Cerrar">${icon("x")}</button></div>
    <div class="libinfo ovmsg" style="display:block;background:var(--panel);color:var(--muted)"></div><div class="ovview libres"></div>`;
  document.body.appendChild(el);
  const info = el.querySelector(".libinfo"), res = el.querySelector(".libres"), q = el.querySelector(".libq");
  const refreshInfo = async () => { const docs = await allDocs(); const pages = docs.reduce((s, d) => s + (d.npages || 0), 0); const dirs = await allDirs(); info.innerHTML = `${docs.length} documento(s) · ${pages.toLocaleString("es-ES")} páginas indexadas${dirs.length ? ` · carpetas: ${dirs.map(d => ui.esc(d.name)).join(", ")}` : ""}${docs.some(d => d.scanned) ? ` · <span title="Sin texto: aplique OCR para poder buscar en ellos">${docs.filter(d => d.scanned).length} escaneado(s) sin texto</span>` : ""}`; };
  const close = () => { el.remove(); document.removeEventListener("keydown", onKey, true); };
  const onKey = (e) => { if (e.key === "Escape" && !document.querySelector(".modal-bg")) { e.stopPropagation(); close(); } };
  document.addEventListener("keydown", onKey, true);
  let timer = null;
  const run = async () => {
    const t = q.value.trim(); if (!t) { res.innerHTML = `<div class="empty">Escriba para buscar. Se busca sin distinguir mayúsculas ni tildes.</div>`; return; }
    const hits = await search(t); window._libHits = hits;
    if (!hits.length) { res.innerHTML = `<div class="empty">Sin resultados para «${ui.esc(t)}».</div>`; return; }
    const byDoc = new Map(); for (const h of hits) { if (!byDoc.has(h.doc.id)) byDoc.set(h.doc.id, []); byDoc.get(h.doc.id).push(h); }
    res.innerHTML = `<div class="sm" style="margin:0 0 8px">${hits.length}${hits.length >= 300 ? "+" : ""} página(s) en ${byDoc.size} documento(s)</div>` + [...byDoc.values()].map(list => `<div class="libdoc"><div class="sr-doc">${icon("file-text")} ${ui.esc(list[0].doc.path || list[0].doc.name)} <small>${list.length}</small></div>${list.map(h => `<button class="sr-hit" data-id="${ui.esc(h.doc.id)}" data-p="${h.page}" data-q="${ui.esc(h.snip.slice(h.pos, h.pos + h.len))}"><b>p. ${h.page + 1}</b> <span>${ui.esc(h.snip.slice(0, h.pos))}<mark>${ui.esc(h.snip.slice(h.pos, h.pos + h.len))}</mark>${ui.esc(h.snip.slice(h.pos + h.len))}…</span></button>`).join("")}</div>`).join("");
  };
  q.oninput = () => { clearTimeout(timer); timer = setTimeout(run, 250); };
  res.onclick = async (e) => {
    const b = e.target.closest(".sr-hit"); if (!b) return;
    const d = (await allDocs()).find(x => x.id === b.dataset.id); if (!d) return;
    let bytes = null;
    try {
      if (d.blob) bytes = await d.blob.arrayBuffer();
      else { const dir = (await allDirs()).find(x => x.name === d.dir); if (!dir) throw new Error("carpeta no disponible");
        if ((await dir.handle.queryPermission?.({ mode: "read" })) !== "granted" && (await dir.handle.requestPermission?.({ mode: "read" })) !== "granted") throw new Error("sin permiso de lectura");
        let h = dir.handle; const parts = d.path.split("/"); for (const p of parts.slice(0, -1)) h = await h.getDirectoryHandle(p); h = await h.getFileHandle(parts.at(-1)); bytes = await (await h.getFile()).arrayBuffer(); }
    } catch (err) { return ui.alert("Biblioteca", `No se pudo abrir «${ui.esc(d.name)}»: ${ui.esc(err.message)}. Pulse <b>Actualizar</b> o vuelva a añadir la carpeta.`); }
    close();
    const doc = await app.openBytes(bytes, d.name); const page = +b.dataset.p;
    setTimeout(() => { doc?.viewer?.goTo(page); const bar = document.getElementById("searchbar"); bar.querySelector("input[type=search]").value = b.dataset.q || q.value.replace(/"/g, ""); app.searchOpen = true; bar.classList.add("open"); app.runSearch?.(); }, 400);
  };
  el.querySelector(".ovbar").onclick = async (e) => {
    const a = e.target.closest("[data-a]")?.dataset.a; if (!a) return;
    if (a === "close") return close();
    if (a === "dir") {
      let h; try { h = await window.showDirectoryPicker({ id: "epdf-biblioteca", mode: "read" }); } catch { return; }
      const rec = { name: h.name, handle: h }; await tx("dirs", "readwrite", s => s.put(rec));
      const st = await ui.run(`Indexando «${h.name}»…`, (b) => indexDir(rec, b)); if (st) ui.toast(`${st.total} PDF · ${st.nuevo} nuevos · ${st.actualizado} actualizados${st.error ? ` · ${st.error} con error` : ""}`, "ok", 5000);
      await refreshInfo(); run();
    }
    if (a === "re") {
      const dirs = await allDirs(); if (!dirs.length) return ui.toast("No hay carpetas en la biblioteca");
      const st = await ui.run("Actualizando índice…", async (b) => { const tot = { nuevo: 0, actualizado: 0, borrado: 0, error: 0 }; for (const d of dirs) { if ((await d.handle.queryPermission?.({ mode: "read" })) !== "granted" && (await d.handle.requestPermission?.({ mode: "read" })) !== "granted") continue; const s = await indexDir(d, b); for (const k in tot) tot[k] += s[k] || 0; } return tot; });
      if (st) ui.toast(`${st.nuevo} nuevos · ${st.actualizado} actualizados · ${st.borrado} quitados`, "ok", 5000); await refreshInfo(); run();
    }
    if (a === "files") {
      const files = await pickFiles({ multiple: true }); if (!files.length) return;
      const st = await ui.run("Indexando…", async (b) => { const c = { nuevo: 0, actualizado: 0, igual: 0, error: 0 }; for (const [k, f] of files.entries()) { b.set(`${f.name} (${k + 1}/${files.length})`, k / files.length); const r = await indexOne({ id: "archivo/" + f.name + "/" + f.size, name: f.name, path: f.name, dir: null, size: f.size, mtime: f.lastModified }, () => readFile(f), true); c[r.startsWith("error") ? "error" : r]++; } return c; });
      if (st) ui.toast(`${st.nuevo + st.actualizado} archivo(s) indexado(s)${st.error ? ` · ${st.error} con error` : ""}`, "ok"); await refreshInfo(); run();
    }
    if (a === "manage") {
      const docs = await allDocs(); const dirs = await allDirs();
      const box = document.createElement("div");
      box.innerHTML = `<p class="sm">${docs.length} documento(s) en el índice. El índice se guarda solo en este dispositivo.</p>${dirs.map(d => `<label class="frow chk"><input type="checkbox" data-dir="${ui.esc(d.name)}"> Quitar la carpeta «${ui.esc(d.name)}»</label>`).join("")}<label class="frow chk"><input type="checkbox" data-all> Vaciar todo el índice</label>${docs.filter(d => d.error).length ? `<p class="sm err">Con error: ${docs.filter(d => d.error).map(d => ui.esc(d.path + " — " + d.error)).join("<br>")}</p>` : ""}`;
      if (!(await ui.modal("Índice de la biblioteca", box, [{ text: "Cerrar", value: false }, { text: "Aplicar", value: true, primary: true }]))) return;
      const all = box.querySelector("[data-all]").checked; const rm = [...box.querySelectorAll("[data-dir]:checked")].map(i => i.dataset.dir);
      await tx("docs", "readwrite", s => docs.forEach(d => { if (all || rm.includes(d.dir)) s.delete(d.id); }));
      await tx("dirs", "readwrite", s => dirs.forEach(d => { if (all || rm.includes(d.name)) s.delete(d.name); }));
      await refreshInfo(); run();
    }
  };
  await refreshInfo(); run(); q.focus();
}
