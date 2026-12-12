// ePDF — personalización: atajos de teclado propios y barra de Favoritos
// SPDX-License-Identifier: AGPL-3.0-or-later
import { settings } from "../core/engine.js";
import { icon } from "./icons.js";
import * as ui from "./dialogs.js";
import { MODES, BACKSTAGE } from "./modebar.js";

const esc = ui.esc;

/** Atajos fijos de ePDF (para avisar de conflictos) */
export const BUILTIN = {
  "Ctrl+O": "Abrir", "Ctrl+S": "Guardar", "Ctrl+Shift+S": "Guardar como", "Ctrl+P": "Imprimir", "Ctrl+F": "Buscar", "Ctrl+W": "Cerrar",
  "Ctrl+Z": "Deshacer", "Ctrl+Shift+Z": "Rehacer", "Ctrl+Y": "Rehacer", "Ctrl+C": "Copiar", "Ctrl+X": "Cortar", "Ctrl+V": "Pegar",
  "Ctrl+B": "Marcador", "Ctrl+0": "Ajustar página", "Ctrl+-": "Alejar", "Ctrl++": "Acercar", "H": "Mano", "V": "Selección",
};

/** Todas las órdenes disponibles en la interfaz: [{id, label, icon, group}] */
export function allCommands() {
  const out = [], seen = new Set();
  for (const m of MODES) for (const it of m.items) {
    if (!it.id || it.soon || seen.has(it.id)) continue;
    seen.add(it.id); out.push({ id: it.id, label: it.label, icon: it.icon, group: m.label });
  }
  for (const it of BACKSTAGE) {
    if (!it.id || it.id.startsWith("bs:") || seen.has(it.id)) continue;
    seen.add(it.id); out.push({ id: it.id, label: it.label.replace(/…$/, ""), icon: "file", group: "Archivo" });
  }
  return out;
}
export const commandById = (id) => allCommands().find(c => c.id === id);

/** Combinación normalizada de una pulsación: «Ctrl+Shift+K», «Alt+3», «F7»… (⌘ cuenta como Ctrl) */
export function comboOf(e) {
  let k = e.key;
  if (!k || ["Control", "Shift", "Alt", "Meta", "OS", "Dead", "Unidentified"].includes(k)) return "";
  if (e.code?.startsWith("Key")) k = e.code.slice(3);          // independiente de la distribución y de Alt
  else if (e.code?.startsWith("Digit")) k = e.code.slice(5);
  else if (k === " ") k = "Espacio";
  else if (k.length === 1) k = k.toUpperCase();
  const p = [];
  if (e.ctrlKey || e.metaKey) p.push("Ctrl");
  if (e.altKey) p.push("Alt");
  if (e.shiftKey && !(k.length === 1 && !/[A-Z0-9]/.test(k))) p.push("Shift");
  p.push(k);
  return p.join("+");
}
const pretty = (c) => /Mac|iPad|iPhone/.test(navigator.platform || navigator.userAgent) ? c.replace("Ctrl", "⌘").replace("Alt", "⌥").replace("Shift", "⇧") : c;
export const prettyCombo = pretty;

/** ¿Se puede usar esta combinación? (sin modificador sólo teclas de función) */
const usable = (c) => /^(Ctrl|Alt)\+/.test(c) || /^(Shift\+)?F\d{1,2}$/.test(c);

/** Si la pulsación corresponde a un atajo del usuario devuelve la orden */
export function userCommandFor(e, typing) {
  const keys = settings.data.keys; if (!keys) return null;
  const c = comboOf(e); if (!c) return null;
  const id = keys[c]; if (!id) return null;
  if (typing && !/^(Ctrl|Alt)\+|^F\d/.test(c)) return null;
  return id;
}

export const favorites = () => (settings.data.favs || []).filter(id => commandById(id));
export function toggleFavorite(id) {
  const f = settings.data.favs || [];
  const i = f.indexOf(id);
  if (i >= 0) f.splice(i, 1); else f.push(id);
  settings.data.favs = f; settings.save();
  return i < 0;
}

/** Diálogo «Personalizar»: Favoritos y Atajos */
export async function customize(app, tab = "fav") {
  const cmds = allCommands();
  let favs = favorites();
  const keys = { ...(settings.data.keys || {}) };
  const byCmd = () => { const m = {}; for (const [c, id] of Object.entries(keys)) (m[id] ||= []).push(c); return m; };

  const body = document.createElement("div"); body.className = "cust";
  body.innerHTML = `
    <div class="tabs"><button data-t="fav">★ Favoritos</button><button data-t="keys">Atajos de teclado</button></div>
    <div class="custf" data-p="fav">
      <p class="hint">Elija las órdenes que quiere tener a mano en el modo <b>★ Favoritos</b> de la barra. También puede hacer clic derecho sobre cualquier botón de la barra para añadirlo o quitarlo.</p>
      <div class="cgrid"><div><input type="search" class="cfind" placeholder="Filtrar órdenes…"><div class="clist"></div></div>
      <div><b>En la barra (en este orden)</b><ol class="csel"></ol></div></div>
    </div>
    <div class="custf" data-p="keys">
      <p class="hint">Pulse <b>Asignar</b> y después la combinación (con Ctrl/⌘ o Alt, o una tecla F1–F12). Supr quita el atajo. Los atajos propios tienen preferencia sobre los de ePDF. El navegador no deja usar algunas combinaciones (Ctrl+T, Ctrl+N, Ctrl+Tab…).</p>
      <input type="search" class="kfind" placeholder="Filtrar órdenes…"><div class="klist"></div>
    </div>`;

  const showTab = (t) => {
    body.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("on", b.dataset.t === t));
    body.querySelectorAll(".custf").forEach(p => p.hidden = p.dataset.p !== t);
  };
  body.querySelectorAll(".tabs button").forEach(b => b.onclick = () => showTab(b.dataset.t));

  // ---- Favoritos
  const clist = body.querySelector(".clist"), csel = body.querySelector(".csel"), cfind = body.querySelector(".cfind");
  const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const drawList = () => {
    const q = norm(cfind.value || ""); let html = "", grp = "";
    for (const c of cmds) {
      if (q && !norm(c.label + " " + c.group).includes(q)) continue;
      if (c.group !== grp) { grp = c.group; html += `<div class="cgrp">${esc(grp)}</div>`; }
      html += `<label class="crow">${icon(c.icon)}<input type="checkbox" data-id="${esc(c.id)}" ${favs.includes(c.id) ? "checked" : ""}><span>${esc(c.label)}</span></label>`;
    }
    clist.innerHTML = html || `<p class="hint">Sin resultados</p>`;
    clist.querySelectorAll("input").forEach(i => i.onchange = () => {
      if (i.checked) { if (!favs.includes(i.dataset.id)) favs.push(i.dataset.id); } else favs = favs.filter(x => x !== i.dataset.id);
      drawSel();
    });
  };
  const drawSel = () => {
    csel.innerHTML = favs.length ? favs.map((id, i) => { const c = commandById(id); return `<li>${icon(c.icon)}<span>${esc(c.label)}</span><button data-a="up" data-i="${i}" title="Subir">▲</button><button data-a="dn" data-i="${i}" title="Bajar">▼</button><button data-a="rm" data-i="${i}" title="Quitar">✕</button></li>`; }).join("")
      : `<p class="hint">Todavía no hay favoritos.</p>`;
    csel.querySelectorAll("button").forEach(b => b.onclick = () => {
      const i = +b.dataset.i;
      if (b.dataset.a === "rm") favs.splice(i, 1);
      if (b.dataset.a === "up" && i > 0) [favs[i - 1], favs[i]] = [favs[i], favs[i - 1]];
      if (b.dataset.a === "dn" && i < favs.length - 1) [favs[i + 1], favs[i]] = [favs[i], favs[i + 1]];
      drawSel(); drawList();
    });
  };
  cfind.oninput = drawList;

  // ---- Atajos
  const klist = body.querySelector(".klist"), kfind = body.querySelector(".kfind");
  let capturing = null;
  const drawKeys = () => {
    const q = norm(kfind.value || ""); const m = byCmd(); let html = "<table class='ktab'>", grp = "";
    for (const c of cmds) {
      if (q && !norm(c.label + " " + c.group + " " + (m[c.id] || []).join(" ")).includes(q)) continue;
      if (c.group !== grp) { grp = c.group; html += `<tr><th colspan="3">${esc(grp)}</th></tr>`; }
      const ks = (m[c.id] || []).map(k => `<kbd data-k="${esc(k)}" title="Quitar">${esc(pretty(k))} ✕</kbd>`).join(" ");
      html += `<tr><td>${icon(c.icon)} ${esc(c.label)}</td><td class="kk">${ks}</td><td><button class="btn sm" data-id="${esc(c.id)}">${capturing === c.id ? "Pulse…" : "Asignar"}</button></td></tr>`;
    }
    klist.innerHTML = html + "</table>";
    klist.querySelectorAll("button[data-id]").forEach(b => b.onclick = () => { capturing = b.dataset.id; drawKeys(); });
    klist.querySelectorAll("kbd[data-k]").forEach(k => k.onclick = () => { delete keys[k.dataset.k]; drawKeys(); });
  };
  kfind.oninput = drawKeys;
  const onKey = (e) => {
    if (!capturing) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); capturing = null; drawKeys(); return; }
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); e.stopPropagation(); for (const [c, id] of Object.entries(keys)) if (id === capturing) delete keys[c]; capturing = null; drawKeys(); return; }
    const c = comboOf(e); if (!c) return;
    e.preventDefault(); e.stopPropagation();
    if (!usable(c)) { ui.toast("Use Ctrl/⌘ o Alt con la tecla, o una tecla F1–F12", "warn"); return; }
    const prev = keys[c];
    if (prev && prev !== capturing) ui.toast(`${pretty(c)} estaba asignado a «${commandById(prev)?.label || prev}»; ahora es para «${commandById(capturing).label}»`, "warn", 5000);
    else if (BUILTIN[c]) ui.toast(`${pretty(c)} sustituye a «${BUILTIN[c]}» de ePDF`, "warn", 5000);
    keys[c] = capturing; capturing = null; drawKeys();
  };
  document.addEventListener("keydown", onKey, true);

  drawList(); drawSel(); drawKeys(); showTab(tab);
  const r = await ui.modal("Personalizar", body, [
    { text: "Restablecer", value: "reset", danger: true }, { text: "Cancelar", value: null }, { text: "Guardar", value: "ok", primary: true },
  ], { wide: true });
  document.removeEventListener("keydown", onKey, true);
  if (r === "reset") {
    if (!(await ui.confirm("Restablecer", "¿Quitar todos los favoritos y atajos propios?", "Quitar", true))) return;
    settings.data.favs = []; settings.data.keys = {};
  } else if (r === "ok") { settings.data.favs = favs; settings.data.keys = keys; }
  else return;
  settings.save();
  app.ribbon?.refreshFav?.();
  ui.toast(r === "ok" ? "Personalización guardada" : "Personalización restablecida", "ok");
}

/** Filas de los atajos propios para la ayuda de teclado */
export function userShortcutRows() {
  const keys = settings.data.keys || {};
  return Object.entries(keys).map(([c, id]) => `<tr><td>${esc(pretty(c))}</td><td>${esc(commandById(id)?.label || id)} <i>(propio)</i></td></tr>`).join("");
}
