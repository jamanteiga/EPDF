// ePDF — solicitar firmas a terceros sin servidor
// 1) se añade un campo de firma por firmante; 2) se envía el PDF con su propio correo (o la hoja de compartir del iPad);
// 3) ePDF recuerda la solicitud (IndexedDB, sólo en este navegador) y, al abrir un PDF devuelto, marca quién ha firmado.
// SPDX-License-Identifier: AGPL-3.0-or-later
import { mu, forge, readFile, download, baseName, settings, pickFiles } from "../core/engine.js";
import { fzRectToPdf } from "../core/geom.js";
import * as ui from "../ui/dialogs.js";

const esc = ui.esc;
const DB = "epdf-requests", ST = "req";
function db() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ST, { keyPath: "id" });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction(ST, mode); const s = t.objectStore(ST); const out = fn(s); t.oncomplete = () => res(out?.result ?? out); t.onerror = () => rej(t.error); });
}
export const listRequests = async () => { try { return (await tx("readonly", s => s.getAll())) || []; } catch { return []; } };
const putRequest = (r) => tx("readwrite", s => s.put(r));
const delRequest = (id) => tx("readwrite", s => s.delete(id));

const fieldNameFor = (name, used) => {
  let b = "Firma_" + (name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "") || "Firmante");
  let n = b, k = 2; while (used.has(n)) n = b + "_" + k++; used.add(n); return n;
};
const fmt = (t) => t ? new Date(t).toLocaleString("es-ES", { dateStyle: "short", timeStyle: "short" }) : "";
function winAnsi(str) { // texto → literal PDF WinAnsi con escapes octales
  const map = { 0x20AC: 0x80, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2013: 0x96, 0x2014: 0x97 };
  let o = "";
  for (const ch of String(str)) {
    let c = ch.codePointAt(0); if (map[c]) c = map[c]; else if (c > 255) c = 63;
    o += c === 40 || c === 41 || c === 92 ? "\\" + String.fromCharCode(c) : c < 32 || c > 126 ? "\\" + c.toString(8).padStart(3, "0") : String.fromCharCode(c);
  }
  return o;
}

/** Añade los campos de firma (MuPDF). places: [{page, rectFz}] */
async function addSigFields(d, signers, places, reqId) {
  await d.withMu("Campos para firmar", (doc) => {
    const root = doc.getTrailer().get("Root");
    let acro = root.get("AcroForm"); if (!acro || acro.isNull()) { acro = doc.addObject({ Fields: [] }); root.put("AcroForm", acro); }
    let fl = acro.get("Fields"); if (!fl || fl.isNull()) { acro.put("Fields", doc.newArray()); fl = acro.get("Fields"); }
    const font = doc.addObject({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica", Encoding: "WinAnsiEncoding" });
    signers.forEach((s, i) => {
      const { page, rectFz } = places[i];
      const po = doc.findPage(page); const pr = fzRectToPdf(po, rectFz);
      const w = pr[2] - pr[0], h = pr[3] - pr[1];
      const fs = Math.max(6, Math.min(10, h / 4));
      const ap = doc.addStream(
        `q 0.94 0.96 1 rg 0 0 ${w.toFixed(2)} ${h.toFixed(2)} re f Q q 0.2 0.4 0.8 RG 0.8 w [3 2] 0 d 0.5 0.5 ${(w - 1).toFixed(2)} ${(h - 1).toFixed(2)} re S Q\n` +
        `BT /Helv ${fs} Tf 0.2 0.3 0.55 rg 4 ${(h - fs - 3).toFixed(2)} Td (${winAnsi((signers.length > 1 && s.order ? s.order + ". " : "") + "Firma de:")}) Tj 0 ${-(fs * 1.3).toFixed(2)} Td (${winAnsi(s.name)}) Tj ET`,
        { Type: "XObject", Subtype: "Form", BBox: [0, 0, w, h], Resources: { Font: { Helv: font } } });
      const wd = doc.addObject({ Type: "Annot", Subtype: "Widget", FT: "Sig", Rect: pr, F: 4 });
      wd.put("T", doc.newString(s.field)); wd.put("TU", doc.newString(`Firma de ${s.name}${s.email ? " <" + s.email + ">" : ""}`));
      wd.put("P", po);
      const apd = doc.newDictionary(); apd.put("N", ap); wd.put("AP", apd);
      let an = po.get("Annots"); if (!an || an.isNull()) { po.put("Annots", doc.newArray()); an = po.get("Annots"); }
      an.push(wd); fl.push(wd);
    });
    // identificador de la solicitud (para reconocer el PDF cuando vuelva)
    let info = doc.getTrailer().get("Info");
    if (!info || info.isNull()) { info = doc.addObject(doc.newDictionary()); doc.getTrailer().put("Info", info); }
    info.put("EPDF_Solicitud", doc.newString(reqId));
  });
}

/** Coloca n recuadros de firma al pie de una página (coordenadas fitz) */
function autoPlaces(pageBounds, n, page) {
  const [x0, y0, x1, y1] = pageBounds; const W = x1 - x0, M = 36;
  const cols = Math.min(n, 3), gap = 14, bw = Math.min(180, (W - 2 * M - gap * (cols - 1)) / cols), bh = 54;
  const rows = Math.ceil(n / cols);
  return Array.from({ length: n }, (_, i) => {
    const c = i % cols, r = Math.floor(i / cols);
    const x = x1 - M - (cols - c) * bw - (cols - c - 1) * gap;
    const y = y1 - M - (rows - r) * bh - (rows - r - 1) * gap;
    return { page, rectFz: [x, y, x + bw, y + bh] };
  });
}

/** Mensaje de correo para un firmante */
function mailFor(req, s, fileName) {
  const next = req.mode === "chain" ? req.signers.find(x => x.order === s.order + 1) : null;
  const subject = `Solicitud de firma: ${req.title}`;
  const body = [
    `Hola${s.name ? " " + s.name : ""}:`, "",
    req.message || "Le envío el documento adjunto para que lo firme digitalmente.", "",
    `Documento: ${fileName}`, `Campo de firma: «${s.field}»${req.due ? `\nFecha límite: ${new Date(req.due).toLocaleDateString("es-ES")}` : ""}`, "",
    "Cómo firmar: abra el PDF con ePDF (Firmar › Firmar, elija el campo), AutoFirma o Adobe Acrobat/Reader y firme con su certificado digital en el recuadro con su nombre.",
    next ? `Después de firmar, envíe el PDF firmado a ${next.name}${next.email ? " <" + next.email + ">" : ""}, que firma a continuación.` : "Después de firmar, devuélvame el PDF firmado respondiendo a este correo.",
    "", "Gracias.", req.from ? req.from : "",
  ].join("\n");
  return { subject, body };
}
const mailto = (to, m) => `mailto:${encodeURIComponent(to || "")}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`;

/** Paso de envío: compartir (con el archivo) o abrir el correo */
async function sendDialog(app, req, bytes, fileName) {
  const targets = req.mode === "chain" ? req.signers.filter(s => !s.signedAt).slice(0, 1) : req.signers.filter(s => !s.signedAt);
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [new File([bytes], fileName, { type: "application/pdf" })] }));
  const body = document.createElement("div");
  body.innerHTML = `<p class="hint">ePDF no envía correos por sí mismo (no tiene servidor): ${canShare ? "<b>Compartir</b> abre la hoja del sistema con el PDF ya adjunto; " : ""}<b>Correo</b> prepara el mensaje en su programa de correo y <b>usted adjunta el PDF</b> que se acaba de guardar (${esc(fileName)}).</p>
    ${req.mode === "chain" ? `<p class="hint">Firma en cadena: se envía al primer firmante pendiente; cada uno lo reenvía al siguiente.</p>` : ""}
    <table class="kv sreq">${targets.map((s, i) => `<tr><td><b>${esc(s.name)}</b><br><small>${esc(s.email || "sin correo")}</small></td><td>
      ${canShare ? `<button class="btn sm" data-a="share" data-i="${i}">Compartir</button>` : ""}
      <button class="btn sm" data-a="mail" data-i="${i}">Correo</button> <button class="btn sm" data-a="copy" data-i="${i}">Copiar texto</button></td></tr>`).join("")}</table>
    <p><button class="btn sm" data-a="dl">Descargar otra vez el PDF</button></p>`;
  body.querySelectorAll("button").forEach(b => b.onclick = async () => {
    const s = targets[+b.dataset.i]; const m = s && mailFor(req, s, fileName);
    try {
      if (b.dataset.a === "share") await navigator.share({ files: [new File([bytes], fileName, { type: "application/pdf" })], title: m.subject, text: m.body });
      if (b.dataset.a === "mail") { location.href = mailto(s.email, m); ui.toast("Adjunte " + fileName + " al correo", "info", 6000); }
      if (b.dataset.a === "copy") { await navigator.clipboard.writeText(`Para: ${s.email || ""}\nAsunto: ${m.subject}\n\n${m.body}`); ui.toast("Texto copiado", "ok"); }
      if (b.dataset.a === "dl") download(bytes, fileName);
      if (s) { s.sentAt = Date.now(); await putRequest(req); }
    } catch (e) { if (e.name !== "AbortError") ui.toast(e.message, "err"); }
  });
  await ui.modal("Enviar para firmar", body, [{ text: "Hecho", value: true, primary: true }], { wide: true });
}

/** Firmar › Solicitar firmas */
export async function requestSignatures(app) {
  const d = app.active; if (!d) return;
  const m = await mu(); const mdoc = await d.muDoc();
  const n = mdoc.countPages();
  const rows = (k) => [
    { name: "n" + k, label: `Firmante ${k + 1}: nombre`, value: "" },
    { name: "e" + k, label: `Firmante ${k + 1}: correo electrónico`, type: "email", value: "" },
  ];
  const r = await ui.form("Solicitar firmas", [
    { name: "html", type: "html", html: `<div class="msg"><small>Se añade un <b>campo de firma</b> por firmante, se guarda el PDF y se prepara el correo para cada uno. ePDF anota la solicitud en este navegador y, cuando abra el PDF devuelto, marcará quién ha firmado. <b>No hay servidor</b>: el envío lo hace usted con su correo.</small></div>` },
    ...rows(0), ...rows(1), ...rows(2), ...rows(3),
    { name: "mode", label: "Orden", type: "select", value: settings.data.sreqMode || "chain", options: [["chain", "En cadena: uno tras otro sobre el mismo PDF (recomendado)"], ["parallel", "A la vez: cada uno me devuelve su copia firmada"]] },
    { name: "place", label: "Recuadros de firma", type: "select", value: "auto", options: [["auto", "Al pie de la última página"], ["autoFirst", "Al pie de la primera página"], ["draw", "Dibujarlos yo, uno por firmante"]] },
    { name: "msg", label: "Mensaje", type: "textarea", value: settings.data.sreqMsg || "Le envío el documento adjunto para que lo firme digitalmente." },
    { name: "due", label: "Fecha límite (opcional)", type: "date", value: "" },
    { name: "from", label: "Firma del correo (su nombre)", value: settings.data.author || "" },
  ], { okText: "Continuar", wide: true });
  if (!r) return;
  const signers = []; const used = new Set();
  for (let k = 0; k < 4; k++) { const name = (r["n" + k] || "").trim(), email = (r["e" + k] || "").trim(); if (name || email) signers.push({ name: name || email, email, order: signers.length + 1 }); }
  if (!signers.length) return ui.alert("Solicitar firmas", "Indique al menos un firmante.");
  const bad = signers.find(s => s.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.email)); if (bad) return ui.alert("Solicitar firmas", `Revise el correo de ${esc(bad.name)}.`);
  // nombres de campo únicos frente a los existentes
  try { const acro = mdoc.getTrailer().get("Root").get("AcroForm"); const fl = acro?.get?.("Fields"); if (fl && fl.isArray()) fl.forEach(f => { const t = f.get("T"); if (!t.isNull()) used.add(t.asString()); }); } catch {}
  signers.forEach(s => s.field = fieldNameFor(s.name, used));
  Object.assign(settings.data, { sreqMode: r.mode, sreqMsg: r.msg }); if (r.from && !settings.data.author) settings.data.author = r.from; settings.save();

  // ubicación de los recuadros
  let places;
  if (r.place === "draw") {
    places = [];
    for (const s of signers) {
      const p = await new Promise((res) => app.tools.set("sigrect", { hint: `dibuje el recuadro de firma de ${s.name} (Esc cancela)`, onRect: (pg, rect) => res({ page: pg.i, rectFz: rect }), onCancel: () => res(null) }));
      if (!p) return ui.toast("Solicitud cancelada");
      places.push(p);
    }
    app.tools.set("hand");
  } else {
    const pi = r.place === "autoFirst" ? 0 : n - 1;
    places = autoPlaces(mdoc.loadPage(pi).getBounds(), signers.length, pi);
  }
  const id = "SR-" + Date.now().toString(36).toUpperCase();
  const req = { id, title: baseName(d.name), docName: d.name, created: Date.now(), mode: r.mode, message: r.msg, due: r.due || "", from: r.from || "", signers, returns: [] };
  await addSigFields(d, signers, places, id);
  const fileName = baseName(d.name) + "_para_firmar.pdf";
  const bytes = await app.outputBytes(d);
  await putRequest(req);
  download(bytes, fileName);
  d.markSaved?.();
  window._sreq = req;
  await sendDialog(app, req, bytes, fileName);
  ui.toast("Solicitud guardada: Firmar › Solicitudes para ver su estado", "ok", 5000);
}

/** Al abrir un PDF: si pertenece a una solicitud, actualiza el estado */
export async function onOpened(app, d) {
  try {
    const reqs = await listRequests(); if (!reqs.length) return null;
    const m = await mu(); const doc = await d.muDoc();
    let rid = ""; try { const i = doc.getTrailer().get("Info"); const v = i.get("EPDF_Solicitud"); if (!v.isNull()) rid = v.asString(); } catch {}
    const req = reqs.find(x => x.id === rid); if (!req) return null;
    return await updateFrom(app, req, await d.currentBytes(), d.name);
  } catch (e) { console.warn("solicitudes", e); return null; }
}
async function updateFrom(app, req, bytes, name, quiet = false) {
  await forge(); const m = await mu(); const P = await import("../sign/pades.js");
  const res = await P.verifySignatures(m, bytes);
  const newly = [];
  for (const s of req.signers) {
    const v = res.find(x => x.name === s.field || x.name.endsWith("." + s.field));
    if (!v) continue;
    const ok = v.ok;
    if (!s.signedAt || s.valid !== ok) {
      if (!s.signedAt) newly.push(s.name);
      s.signedAt = s.signedAt || Date.now(); s.signedBy = v.signer?.cn || v.signerName || ""; s.valid = ok;
      s.sigDate = v.signingTime ? +new Date(v.signingTime) : s.sigDate || null;
    }
  }
  req.returns.push({ at: Date.now(), name, sigs: res.length });
  await putRequest(req);
  const done = req.signers.filter(s => s.signedAt).length;
  if (!quiet) ui.toast(`Solicitud «${req.title}»: ${done}/${req.signers.length} firmas${newly.length ? " · nuevas: " + newly.join(", ") : ""}${done === req.signers.length ? " · ✔ completa" : ""}`, done === req.signers.length ? "ok" : "info", 7000);
  return { req, newly, done };
}

/** Firmar › Solicitudes: estado, recordatorios y comprobación de PDF devueltos */
export async function manageRequests(app) {
  const draw = async (body) => {
    const reqs = (await listRequests()).sort((a, b) => b.created - a.created);
    body.innerHTML = reqs.length ? reqs.map(r => {
      const done = r.signers.filter(s => s.signedAt).length;
      return `<div class="sreqc ${done === r.signers.length ? "done" : ""}"><div class="sreqh"><b>${esc(r.title)}</b> <small>${esc(r.id)} · ${fmt(r.created)} · ${r.mode === "chain" ? "en cadena" : "a la vez"}${r.due ? " · límite " + new Date(r.due).toLocaleDateString("es-ES") : ""}</small>
        <span class="sreqst">${done}/${r.signers.length}</span></div>
        <table class="kv">${r.signers.map((s, i) => `<tr><td>${s.order}. ${esc(s.name)}<br><small>${esc(s.email || "")}</small></td><td>${s.signedAt ? `<b class="${s.valid === false ? "err" : "good"}">${s.valid === false ? "✖ firma no válida" : "✔ firmado"}</b><br><small>${esc(s.signedBy || "")} ${s.sigDate ? fmt(s.sigDate) : ""}</small>` : `<span>pendiente</span>${s.sentAt ? `<br><small>enviado ${fmt(s.sentAt)}</small>` : ""}`}</td>
          <td>${s.signedAt ? "" : `<button class="btn sm" data-a="remind" data-id="${esc(r.id)}" data-i="${i}">Recordar</button>`}</td></tr>`).join("")}</table>
        <div class="sreqb"><button class="btn sm" data-a="check" data-id="${esc(r.id)}">Comprobar PDF devuelto…</button> <button class="btn sm" data-a="csv" data-id="${esc(r.id)}">Exportar</button> <button class="btn sm danger" data-a="del" data-id="${esc(r.id)}">Borrar</button></div></div>`;
    }).join("") : `<p class="hint">No hay solicitudes. Cree una en Firmar › Pedir firmas.</p>`;
    body.querySelectorAll("button[data-a]").forEach(b => b.onclick = async () => {
      const r = reqs.find(x => x.id === b.dataset.id);
      if (b.dataset.a === "remind") {
        const s = r.signers[+b.dataset.i]; const msg = mailFor(r, s, r.title + "_para_firmar.pdf");
        msg.subject = "Recordatorio: " + msg.subject; location.href = mailto(s.email, msg); s.sentAt = Date.now(); await putRequest(r);
      }
      if (b.dataset.a === "check") {
        const files = await pickFiles({ accept: ".pdf,application/pdf", multiple: true }); if (!files?.length) return;
        for (const f of files) {
          const bytes = new Uint8Array(await readFile(f)); const x = await updateFrom(app, r, bytes, f.name, true);
          ui.toast(`${f.name}: ${x.newly.length ? "nuevas firmas de " + x.newly.join(", ") : "sin firmas nuevas"}`, x.newly.length ? "ok" : "info", 5000);
        }
      }
      if (b.dataset.a === "csv") {
        const rows = [["Firmante", "Correo", "Orden", "Estado", "Firmado por", "Fecha firma", "Enviado"], ...r.signers.map(s => [s.name, s.email, s.order, s.signedAt ? (s.valid === false ? "firma no válida" : "firmado") : "pendiente", s.signedBy || "", s.sigDate ? fmt(s.sigDate) : "", s.sentAt ? fmt(s.sentAt) : ""])];
        download(new TextEncoder().encode("\ufeff" + rows.map(x => x.map(v => `"${String(v ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n")), `solicitud_${r.id}.csv`, "text/csv");
      }
      if (b.dataset.a === "del") { if (!(await ui.confirm("Borrar solicitud", `¿Borrar el seguimiento de «${esc(r.title)}»? (no afecta a los PDF)`, "Borrar", true))) return; await delRequest(r.id); }
      draw(body);
    });
  };
  const body = document.createElement("div"); body.className = "sreql";
  await draw(body);
  await ui.modal("Solicitudes de firma", body, [{ text: "Cerrar", value: true, primary: true }], { wide: true });
}
