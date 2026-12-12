// ePDF — asistente IA (Claude) con la clave de API del propio usuario
// El texto del documento se envía directamente desde el navegador a api.anthropic.com (no pasa por ningún servidor de ePDF).
// La clave se guarda sólo en este navegador. Respuestas con citas de página [p. N] que llevan a la página.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { muJob, settings, download } from "../core/engine.js";
import { xlsx, XLSX_MIME } from "../core/xlsx.js";
import { icon } from "../ui/icons.js";
import * as ui from "../ui/dialogs.js";

const esc = ui.esc;
const API = "https://api.anthropic.com/v1/messages";
export const MODELS = [["claude-sonnet-5-5", "Claude Sonnet 5.5 (equilibrado)"], ["claude-haiku-5-5", "Claude Haiku 5.5 (rápido y económico)"], ["claude-opus-5-5", "Claude Opus 5.5 (máxima calidad)"]];
const MAX_CHARS = 600000; // ~150 000 tokens

const QUICK = [
  ["sum", "Resumir", "file-text", "Haz un resumen ejecutivo del documento: objeto, puntos principales, cifras y plazos importantes y conclusiones. Cita las páginas."],
  ["keys", "Puntos clave", "list", "Enumera los puntos clave, obligaciones, riesgos y fechas o plazos del documento, cada uno con su página."],
  ["data", "Extraer datos", "table", "Extrae los datos estructurados más útiles del documento (importes, cantidades, potencias, caudales, superficies, fechas, nombres, referencias…) en una tabla Markdown con las columnas: Dato | Valor | Unidad | Página."],
  ["check", "Revisar", "scan-search", "Revisa el documento como un técnico experto: incoherencias entre apartados, cifras que no cuadran, omisiones y erratas. Cita las páginas."],
];

/** Texto por páginas (caché por versión del documento) */
async function docText(d) {
  if (d._aiText && d._aiText.bytes === d.bytes) return d._aiText.pages;
  const pages = await muJob("text", [(await d.currentBytes()).slice()]);
  d._aiText = { bytes: d.bytes, pages };
  return pages;
}
const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
/** Selección de páginas cuando el documento no cabe: las más relevantes para la pregunta + las primeras */
function selectPages(pages, question) {
  const total = pages.reduce((a, p) => a + p.length, 0);
  if (total <= MAX_CHARS) return { idx: pages.map((_, i) => i), partial: false };
  const words = [...new Set(norm(question).split(/[^a-z0-9ñ]+/).filter(w => w.length > 3))];
  const score = pages.map((p, i) => { const t = norm(p); let s = 0; for (const w of words) { let k = t.indexOf(w); while (k >= 0) { s++; k = t.indexOf(w, k + w.length); } } return [s + (i < 3 ? 0.5 : 0), i]; });
  score.sort((a, b) => b[0] - a[0]);
  const idx = []; let n = 0;
  for (const [, i] of score) { if (n + pages[i].length > MAX_CHARS) continue; idx.push(i); n += pages[i].length; }
  return { idx: idx.sort((a, b) => a - b), partial: true };
}
function buildDoc(d, pages, idx) {
  return `<documento nombre="${d.name}" paginas="${pages.length}">\n` + idx.map(i => `<pagina n="${i + 1}">\n${pages[i].trim()}\n</pagina>`).join("\n") + "\n</documento>";
}
const SYSTEM = `Eres el asistente de ePDF, un editor de PDF. Respondes en español de España, con precisión técnica y de forma concisa.
Trabajas sólo con el texto del documento que se te proporciona entre etiquetas <pagina n="…">. Cuando afirmes algo del documento, cita la página así: [p. N] (o [pp. N-M]).
Si la información no está en el documento, dilo claramente; no inventes datos. Usa Markdown sencillo (títulos con ##, listas, **negrita**, tablas).`;

/** Llamada a la API con streaming */
async function ask(messages, { onText, signal }) {
  const key = (settings.data.aiKey || "").trim();
  if (!key) throw Object.assign(new Error("Falta la clave de API"), { code: "NOKEY" });
  const r = await fetch(API, {
    method: "POST", signal,
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
    body: JSON.stringify({ model: settings.data.aiModel || MODELS[0][0], max_tokens: 4096, system: SYSTEM, messages, stream: true }),
  });
  if (!r.ok) {
    let msg = `Error ${r.status}`; try { const j = await r.json(); msg = j.error?.message || msg; } catch {}
    if (r.status === 401) msg = "La clave de API no es válida (401).";
    if (r.status === 429) msg = "Límite de uso alcanzado (429). Espere un momento.";
    if (r.status === 529 || r.status === 503) msg = "El servicio está saturado. Inténtelo en un momento.";
    throw new Error(msg);
  }
  const rd = r.body.getReader(); const dec = new TextDecoder(); let buf = "", out = "", usage = {};
  for (;;) {
    const { done, value } = await rd.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let k; while ((k = buf.indexOf("\n\n")) >= 0) {
      const ev = buf.slice(0, k); buf = buf.slice(k + 2);
      const data = ev.split("\n").filter(l => l.startsWith("data:")).map(l => l.slice(5).trim()).join("");
      if (!data) continue; let j; try { j = JSON.parse(data); } catch { continue; }
      if (j.type === "content_block_delta" && j.delta?.type === "text_delta") { out += j.delta.text; onText?.(out); }
      else if (j.type === "message_start") usage = { ...j.message?.usage };
      else if (j.type === "message_delta" && j.usage) usage = { ...usage, ...j.usage };
      else if (j.type === "error") throw new Error(j.error?.message || "Error del servicio");
    }
  }
  return { text: out, usage };
}

// ---------- Markdown mínimo con citas de página ----------
function inline(s) {
  return esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<i>$2</i>").replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[(p|pp|pág|págs|página|páginas)\.?\s*(\d+)(?:\s*[-–]\s*(\d+))?\]/gi, (_, _p, a, b) => `<a class="aicite" data-p="${a}">p. ${a}${b ? "–" + b : ""}</a>`);
}
export function md(text) {
  const lines = text.replace(/\r/g, "").split("\n"); let html = "", i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || "")) {
      const row = (x) => x.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim());
      const head = row(l); i += 2; const body = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) body.push(row(lines[i++]));
      html += `<table class="aitab"><tr>${head.map(h => `<th>${inline(h)}</th>`).join("")}</tr>${body.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</table>`;
      continue;
    }
    if (/^#{1,4}\s/.test(l)) { html += `<h4>${inline(l.replace(/^#+\s*/, ""))}</h4>`; i++; continue; }
    if (/^\s*([-*•]|\d+[.)])\s+/.test(l)) {
      const ol = /^\s*\d/.test(l); html += ol ? "<ol>" : "<ul>";
      while (i < lines.length && /^\s*([-*•]|\d+[.)])\s+/.test(lines[i])) html += `<li>${inline(lines[i++].replace(/^\s*([-*•]|\d+[.)])\s+/, ""))}</li>`;
      html += ol ? "</ol>" : "</ul>"; continue;
    }
    if (!l.trim()) { i++; continue; }
    let p = l; i++; while (i < lines.length && lines[i].trim() && !/^(#|\s*([-*•]|\d+[.)])\s|\s*\|)/.test(lines[i])) p += " " + lines[i++];
    html += `<p>${inline(p)}</p>`;
  }
  return html;
}
/** Tablas Markdown → filas para Excel */
export function tablesOf(text) {
  const out = []; const lines = text.replace(/\r/g, "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\|.*\|\s*$/.test(lines[i]) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || "")) {
      const row = (x) => x.trim().replace(/^\||\|$/g, "").split("|").map(c => c.trim().replace(/\*\*/g, ""));
      const rows = [row(lines[i])]; i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(row(lines[i++]));
      out.push(rows.map(r => r.map(c => /^-?\d{1,3}(\.\d{3})*(,\d+)?$|^-?\d+(,\d+)?$/.test(c) ? Number(c.replace(/\./g, "").replace(",", ".")) : c)));
    }
  }
  return out;
}

// ---------- configuración ----------
export async function configure(app) {
  const r = await ui.form("Asistente IA — configuración", [
    { name: "html", type: "html", html: `<div class="msg"><small>El asistente usa <b>Claude</b> (Anthropic) con <b>su propia clave de API</b> (console.anthropic.com › API keys). Se cobra según su uso en su cuenta de Anthropic.<br><br><b>Privacidad:</b> al usarlo, el <b>texto</b> del documento abierto se envía directamente desde este navegador a api.anthropic.com; ePDF no lo guarda ni lo ve. No lo use con documentos que no puedan salir de su equipo. La clave se guarda sólo en este navegador.</small></div>` },
    { name: "key", label: "Clave de API (sk-ant-…)", type: "password", value: settings.data.aiKey || "", autocomplete: "off" },
    { name: "model", label: "Modelo", type: "select", value: settings.data.aiModel || MODELS[0][0], options: MODELS },
  ], { okText: "Guardar" });
  if (!r) return false;
  settings.data.aiKey = r.key.trim(); settings.data.aiModel = r.model; settings.save();
  ui.toast(r.key ? "Asistente configurado" : "Clave eliminada", "ok");
  app.sidebar?.refresh("ai");
  return true;
}

// ---------- panel lateral ----------
export async function fillPanel(sb, d, c, act) {
  const app = sb.app;
  act.innerHTML = `<button title="Nueva conversación" data-a="new">${icon("rotate-ccw")}</button><button title="Configuración" data-a="cfg">${icon("settings")}</button>`;
  act.querySelector('[data-a="cfg"]').onclick = () => configure(app);
  act.querySelector('[data-a="new"]').onclick = () => { d._aiChat = []; sb.refresh("ai"); };
  if (!settings.data.aiKey) {
    c.innerHTML = `<div class="empty">${icon("sparkles")}<br>Resuma, pregunte y extraiga datos del documento con IA (Claude).<br><small>Necesita su propia clave de API de Anthropic. El texto del documento se envía a Anthropic al usarlo.</small><br><br><button class="btn primary" data-a="setup">Configurar</button></div>`;
    c.querySelector('[data-a="setup"]').onclick = () => configure(app);
    return;
  }
  const chat = d._aiChat ||= [];
  c.innerHTML = `<div class="ai">
    <div class="aiq">${QUICK.map(([id, l, ic]) => `<button class="btn sm" data-q="${id}">${icon(ic)} ${l}</button>`).join("")}</div>
    <div class="aimsgs"></div>
    <form class="aiin"><textarea rows="2" placeholder="Pregunte sobre el documento…"></textarea><button class="btn primary" type="submit" title="Enviar">${icon("send")}</button></form>
    <div class="ainote">${esc((MODELS.find(m => m[0] === settings.data.aiModel) || MODELS[0])[1])} · el texto se envía a Anthropic</div></div>`;
  const box = c.querySelector(".aimsgs"), ta = c.querySelector("textarea"), form = c.querySelector("form");
  const bindCites = (el) => el.querySelectorAll(".aicite").forEach(a => a.onclick = () => { const p = +a.dataset.p - 1; if (p >= 0 && p < d.numPages) d.viewer.goTo(p); });
  const render = () => {
    box.innerHTML = chat.length ? "" : `<div class="hint">Pulse un botón o escriba una pregunta. Las citas [p. N] llevan a la página.</div>`;
    chat.forEach((m, i) => {
      const e = document.createElement("div"); e.className = "aimsg " + m.role;
      e.innerHTML = m.role === "user" ? esc(m.label || m.text) : md(m.text) + (m.err ? `<p class="err">${esc(m.err)}</p>` : "") +
        (m.done ? `<div class="aiact"><button class="mini" data-a="copy" title="Copiar">${icon("copy")}</button>${tablesOf(m.text).length ? `<button class="mini" data-a="xlsx" title="Tablas a Excel">${icon("sheet")}</button>` : ""}<button class="mini" data-a="note" title="Añadir como nota en la página actual">${icon("sticky-note")}</button>${m.partial ? `<small>Documento largo: se usaron las páginas más relevantes</small>` : ""}</div>` : "");
      bindCites(e);
      e.querySelector('[data-a="copy"]')?.addEventListener("click", async () => { await navigator.clipboard.writeText(m.text); ui.toast("Copiado", "ok"); });
      e.querySelector('[data-a="xlsx"]')?.addEventListener("click", () => { const t = tablesOf(m.text); download(xlsx(t.map((rows, k) => ({ name: "Datos" + (t.length > 1 ? k + 1 : ""), rows }))), `IA_${d.name.replace(/\.pdf$/i, "")}.xlsx`, XLSX_MIME); });
      e.querySelector('[data-a="note"]')?.addEventListener("click", async () => {
        const pi = d.viewer.current || 0;
        await d.withMu("Nota IA", (doc) => { const p = doc.loadPage(pi); const an = p.createAnnotation("Text"); an.setRect([20, 20, 40, 40]); an.setContents(m.text.slice(0, 20000)); an.setAuthor("Asistente IA"); an.setColor([0.55, 0.36, 0.96]); an.update(); });
        ui.toast("Nota añadida en la página " + (pi + 1), "ok");
      });
      box.appendChild(e);
      if (i === chat.length - 1) m._el = e;
    });
    box.scrollTop = box.scrollHeight;
  };
  render();

  const send = async (text, label) => {
    if (d._aiBusy) return;
    let pages;
    try { pages = await docText(d); } catch (e) { return ui.toast(e.message, "err"); }
    const chars = pages.reduce((a, p) => a + p.trim().length, 0);
    if (chars < 40 * Math.max(1, pages.length) * 0.2 && chars < 200) {
      if (!(await ui.confirm("Asistente IA", "El documento apenas tiene texto (¿escaneado?). Pase antes <b>Convertir › OCR</b> para que la IA pueda leerlo. ¿Preguntar igualmente?", "Preguntar"))) return;
    }
    const { idx, partial } = selectPages(pages, text + " " + chat.filter(m => m.role === "user").map(m => m.text).join(" "));
    const docBlock = buildDoc(d, pages, idx);
    // historial: el documento va en el primer mensaje con caché (las preguntas siguientes salen más baratas)
    const pairs = [];
    for (let i = 0; i < chat.length - 1; i++) { const u = chat[i], a = chat[i + 1]; if (u.role === "user" && a.role === "assistant" && a.done && !a.err && a.text) pairs.push([u, a]); }
    const docMsg = (q) => ({ role: "user", content: [{ type: "text", text: docBlock, cache_control: { type: "ephemeral" } }, { type: "text", text: q }] });
    const msgs = [];
    if (pairs.length) { msgs.push(docMsg(pairs[0][0].text), { role: "assistant", content: pairs[0][1].text }); for (const [u, a] of pairs.slice(1)) msgs.push({ role: "user", content: u.text }, { role: "assistant", content: a.text }); msgs.push({ role: "user", content: text }); }
    else msgs.push(docMsg(text));
    const um = { role: "user", text, label, done: true }; chat.push(um);
    const am = { role: "assistant", text: "", partial }; chat.push(am);
    render();
    const ctl = new AbortController(); d._aiBusy = ctl;
    const stop = document.createElement("button"); stop.className = "btn sm"; stop.textContent = "Detener"; stop.onclick = () => ctl.abort();
    am._el?.appendChild(stop); am._el.classList.add("busy");
    try {
      const r = await ask(msgs, { signal: ctl.signal, onText: (t) => { am.text = t; if (am._el?.isConnected) { am._el.innerHTML = md(t); bindCites(am._el); box.scrollTop = box.scrollHeight; } } });
      am.text = r.text; am.usage = r.usage;
    } catch (e) {
      if (e.code === "NOKEY") { chat.splice(-2); return configure(app); }
      am.err = e.name === "AbortError" ? "Detenido." : (e instanceof TypeError ? "No se pudo conectar con api.anthropic.com (¿sin conexión o bloqueado por la red?)." : e.message);
      if (!am.text) { chat.splice(chat.indexOf(um), 1); }
    } finally { am.done = true; d._aiBusy = null; window._aiLast = am; if (sb.panel === "ai" && sb.app.active === d) render(); }
  };
  c.querySelectorAll("[data-q]").forEach(b => b.onclick = () => { const q = QUICK.find(x => x[0] === b.dataset.q); send(q[3], q[1]); });
  form.onsubmit = (e) => { e.preventDefault(); const t = ta.value.trim(); if (!t) return; ta.value = ""; send(t); };
  ta.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); } };
}
