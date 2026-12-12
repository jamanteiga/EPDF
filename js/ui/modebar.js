// ePDF — barra de modos (selector de tarea + barra contextual de herramientas)
// SPDX-License-Identifier: AGPL-3.0-or-later
import { icon } from "./icons.js";
import { settings } from "../core/engine.js";
import { toast } from "./dialogs.js";

const B = (id, label, ic, extra = {}) => ({ id, label, icon: ic, ...extra });
const T = (tool, label, ic) => ({ id: "tool:" + tool, tool, label, icon: ic });
const SEP = { sep: true };
const NAV = [T("hand", "Mano", "hand"), T("select", "Seleccionar", "text-cursor"), T("para", "Párrafo", "pilcrow")];

export const MODES = [
  { id: "leer", label: "Leer", icon: "file-text", items: [
    ...NAV, SEP, B("find", "Buscar", "search"), B("fitWidth", "Ancho", "move-horizontal"), B("fitPage", "Página", "maximize"), B("viewR", "Girar vista", "rotate-cw-square"),
    SEP, B("copyText", "Copiar", "copy"), B("snapshot", "Captura", "camera"), B("readPage", "Leer voz", "volume-2"), B("readStop", "Parar voz", "volume-x"), B("ai", "Asistente IA", "sparkles"),
    SEP, B("dark", "Oscuro", "moon"), B("grid", "Cuadrícula", "grid-3x3"), B("fullscreen", "Pantalla", "fullscreen")] },
  { id: "anotar", label: "Anotar", icon: "highlighter", items: [
    ...NAV, T("annsel", "Elegir", "mouse-pointer-click"), SEP,
    T("highlight", "Resaltar", "highlighter"), T("underline", "Subrayar", "underline"), T("strikeout", "Tachar", "strikethrough"), T("ink", "Lápiz", "pencil"),
    T("rect", "Rectángulo", "square"), T("ellipse", "Elipse", "circle"), T("arrow", "Flecha", "move-up-right"), T("line", "Línea", "minus"),
    T("note", "Nota", "sticky-note"), T("typewriter", "Texto", "keyboard"), T("textbox", "Cuadro", "square-dashed-text"), B("stamp", "Sello", "stamp"), B("revStamp", "Sello rev.", "badge-check"),
    T("eraser", "Borrar", "eraser"), B("penOnly", "Solo lápiz", "pen-tool"), SEP,
    { type: "color", key: "color", label: "Color" }, { type: "color", key: "hlColor", label: "Resalte" }, { type: "select", key: "fontSize", label: "Letra", options: [8, 9, 10, 11, 12, 14, 16, 18, 24, 36] },
    SEP, B("pComments", "Lista", "list"), B("summary", "Informe", "sheet"), B("delComments", "Quitar todo", "trash-2")] },
  { id: "medir", label: "Medir", icon: "ruler", items: [
    ...NAV, T("annsel", "Elegir", "mouse-pointer-click"), SEP, B("scale", "Escala 1:N", "scaling"), T("calib", "Calibrar", "ruler-dimension-line"),
    SEP, T("distance", "Distancia", "ruler"), T("perimeter", "Perímetro", "spline"), T("area", "Área", "pentagon"), T("angle", "Ángulo", "triangle-right"),
    SEP, T("count", "Contar", "hash"), B("countCat", "Categoría", "tag"), B("countReport", "Recuento", "list-ordered"),
    SEP, { type: "color", key: "color", label: "Color" }, B("pComments", "Medidas", "list"), B("measExport", "A Excel", "sheet"),
    SEP, B("pLayers", "Capas", "layers"), B("overlay", "Superponer", "blend")] },
  { id: "editar", label: "Editar", icon: "text-select", items: [
    ...NAV, T("annsel", "Elegir", "mouse-pointer-click"), SEP, B("copy", "Copiar", "copy"), B("cut", "Cortar", "scissors"), B("paste", "Pegar", "clipboard-paste"),
    SEP, T("edittext", "Editar línea", "text-select"), T("editpara", "Editar párrafo", "pilcrow"), T("addtext", "Añadir texto", "type"), T("editimg", "Mover imagen", "image"), B("addImage", "Añadir imagen", "image-plus"),
    SEP, B("watermark", "Marca agua", "droplet"), B("background", "Fondo", "paint-bucket"), B("headerFooter", "Encabezado", "panel-top"), B("bates", "Numerar", "list-ordered"), B("batesPro", "Bates", "hash"),
    SEP, T("link", "Enlace", "link"), B("autoLinks", "Enlaces auto", "wand-sparkles"), B("pLinks", "Enlaces", "list"), B("attachAdd", "Adjuntar", "paperclip"),
    SEP, B("flatten", "Aplanar", "layers"), B("props", "Propiedades", "info")] },
  { id: "paginas", label: "Páginas", icon: "layout-grid", items: [
    B("pThumbs", "Miniaturas", "layout-grid"), SEP, B("insert", "Insertar", "file-plus"), B("delete", "Eliminar", "file-x"), B("extract", "Extraer", "file-output"),
    B("pgCopy", "Copiar pág.", "copy"), B("pgCut", "Cortar pág.", "scissors"), B("pgPaste", "Pegar pág.", "clipboard-paste"), SEP,
    B("move", "Mover", "arrow-down-up"), B("duplicate", "Duplicar", "copy-plus"), B("rotL", "Girar izq.", "rotate-ccw"), B("rotR", "Girar der.", "rotate-cw"), B("crop", "Recortar", "crop"),
    SEP, B("combine", "Combinar", "combine"), B("split", "Dividir", "split"), B("replace", "Reemplazar", "replace"), B("reverse", "Invertir", "arrow-up-down"),
    B("pageSize", "Tamaño", "scaling"), B("pageLabels", "Etiquetas", "tag"),
    SEP, B("bmAdd", "Marcador", "bookmark-plus"), B("bmHeadings", "Índice auto", "heading")] },
  { id: "formulario", label: "Formulario", icon: "text-cursor-input", items: [
    ...NAV, SEP, B("fDetect", "Detectar campos", "scan-search"), B("f:text", "Texto", "text-cursor-input"), B("f:check", "Casilla", "square-check"), B("f:radio", "Opción", "circle-dot"), B("f:combo", "Desplegable", "chevron-down-square"),
    B("f:list", "Lista", "list"), B("f:date", "Fecha", "calendar"), B("f:button", "Botón", "rectangle-horizontal"), B("f:signature", "Campo firma", "signature"),
    SEP, B("fAlign", "Alinear", "align-start-vertical"), B("fTabs", "Orden tab.", "arrow-right-to-line"),
    SEP, B("fHighlight", "Resaltar", "highlighter"), B("fApply", "Aplicar", "check"), B("fImport", "Importar", "file-input"), B("fCollect", "Recopilar", "sheet"), B("fExport", "Exportar", "file-output"), B("fReset", "Vaciar", "rotate-ccw"), B("flatten", "Aplanar", "layers")] },
  { id: "firmar", label: "Firmar", icon: "file-signature", items: [
    B("sign", "Firmar", "file-signature"), B("signBatch", "Por lotes", "files"), B("certify", "Certificar", "badge-check"), B("validate", "Validar", "shield-check"), B("ltv", "LTV", "history"), B("docTimestamp", "Sello tiempo", "clock"), B("handSign", "Manuscrita", "pen-tool"), B("sigRequest", "Pedir firmas", "send"), B("sigRequests", "Solicitudes", "list-todo"), B("identity", "Certificado", "id-card"),
    SEP, B("password", "Contraseña", "lock"), B("certEncrypt", "Cifrar cert.", "key-round"), B("secInfo", "Seguridad", "shield"),
    SEP, T("redact", "Censurar", "square-dashed"), B("redactSearch", "Buscar datos", "scan-search"), B("redactApply", "Aplicar", "eraser"), B("sanitize", "Depurar", "brush-cleaning")] },
  { id: "convertir", label: "Convertir", icon: "scan-text", items: [
    B("batch", "Lotes", "list-checks"), B("library", "Biblioteca", "library"), SEP, B("ocr", "OCR", "scan-text"), B("ocrZone", "Zona a tabla", "table"), B("scan", "Escanear", "scan-line"), B("fromImages", "Desde fotos", "images"), B("enhanceScan", "Mejorar escaneo", "sparkles"), B("blank", "En blanco", "file"),
    SEP, B("toImages", "A imágenes", "file-image"), B("toText", "A texto", "file-type"), B("optimize", "Reducir", "package"), B("pdfa", "A PDF/A", "archive"),
    B("toWord", "A Word", "file-text", { soon: true }), B("toExcel", "A Excel", "sheet", { soon: true }),
    SEP, B("overlay", "Superponer", "blend"), B("compareVisual", "Comparar planos", "layers-2"), B("compare", "Comparar texto", "git-compare"), B("wordCount", "Palabras", "whole-word"), B("a11y", "Accesible", "accessibility"), B("autoTag", "Etiquetar", "tags")] },
];

export const BACKSTAGE = [
  { id: "bs:open", label: "Abrir" }, { sep: 1 },
  { id: "save", label: "Guardar" }, { id: "saveAs", label: "Guardar como…" }, { id: "saveCopy", label: "Guardar una copia…" }, { id: "optimize", label: "Guardar copia reducida" }, { sep: 1 },
  { id: "blank", label: "Nuevo documento" }, { sep: 1 },
  { id: "library", label: "Biblioteca (buscar en muchos PDF)" }, { id: "batch", label: "Acciones por lotes" }, { sep: 1 },
  { id: "print", label: "Imprimir" }, { id: "bs:export", label: "Exportar" }, { id: "share", label: "Compartir" }, { sep: 1 },
  { id: "props", label: "Propiedades del documento" }, { id: "rename", label: "Cambiar nombre" }, { sep: 1 },
  { id: "revert", label: "Revertir" }, { id: "close", label: "Cerrar" }, { id: "closeAll", label: "Cerrar todo" }, { sep: 1 },
  { id: "prefs", label: "Preferencias" }, { id: "aiConfig", label: "Asistente IA (clave de API)" }, { id: "help", label: "Ayuda" }, { id: "shortcuts", label: "Atajos de teclado" }, { id: "customize", label: "Personalizar atajos y favoritos" }, { id: "about", label: "Acerca de" },
];

const FAV = { id: "fav", label: "Favoritos", icon: "star", items: [] };
/** Botones del modo Favoritos (según settings.data.favs) */
function favItems() {
  const all = new Map();
  for (const m of MODES) for (const it of m.items) if (it.id && !all.has(it.id)) all.set(it.id, it);
  for (const it of BACKSTAGE) if (it.id && !all.has(it.id)) all.set(it.id, { id: it.id, label: it.label.replace(/…$/, ""), icon: "file" });
  const items = (settings.data.favs || []).map(id => all.get(id)).filter(Boolean);
  return [...items, ...(items.length ? [SEP] : []), B("customize", items.length ? "Personalizar" : "Elegir favoritos", "settings-2")];
}

export class Ribbon {
  constructor(app) {
    this.app = app;
    this.modesEl = document.getElementById("modes"); this.ctxEl = document.getElementById("ctxbar");
    let saved = "anotar"; try { saved = localStorage.getItem("epdf.mode") || saved; } catch {}
    this.modes = [FAV, ...MODES];
    this.current = this.modes.some(m => m.id === saved) ? saved : "anotar";
    for (const m of this.modes) {
      const b = document.createElement("button"); b.dataset.mode = m.id; b.innerHTML = `${icon(m.icon)}<span>${m.label}</span>`;
      b.onclick = () => {
        if (this.current === m.id) document.body.classList.toggle("ctx-hidden");
        else { document.body.classList.remove("ctx-hidden"); this.show(m.id); }
        this.app.relayout?.();
      };
      this.modesEl.appendChild(b);
    }
    this.show(this.current);
  }
  show(id) {
    this.current = id; try { localStorage.setItem("epdf.mode", id); } catch {}
    this.modesEl.querySelectorAll("button").forEach(b => b.classList.toggle("on", b.dataset.mode === id));
    const mode = this.modes.find(m => m.id === id); this.ctxEl.innerHTML = "";
    const items = id === "fav" ? favItems() : mode.items;
    for (const it of items) {
      if (it.sep) { const s = document.createElement("span"); s.className = "csep"; this.ctxEl.appendChild(s); continue; }
      if (it.type === "color" || it.type === "select") {
        const w = document.createElement("label"); w.className = "cprop";
        if (it.type === "color") w.innerHTML = `<input type="color" value="${settings.data[it.key]}"><span>${it.label}</span>`;
        else w.innerHTML = `<select>${it.options.map(o => `<option ${o == settings.data[it.key] ? "selected" : ""}>${o}</option>`).join("")}</select><span>${it.label}</span>`;
        const inp = w.querySelector("input,select");
        inp.onchange = () => { settings.data[it.key] = it.type === "select" ? +inp.value : inp.value; settings.save(); };
        this.ctxEl.appendChild(w); continue;
      }
      const b = document.createElement("button"); b.className = "cbtn" + (it.soon ? " soon" : ""); b.dataset.id = it.id;
      b.title = it.label + (it.soon ? " (requiere servidor — fase 2)" : ""); b.setAttribute("aria-label", it.label);
      b.innerHTML = `${icon(it.icon)}<span>${it.label}</span>`;
      b.onclick = () => this.app.cmd(it.id);
      // clic derecho (o pulsación larga con ratón): añadir/quitar de Favoritos
      if (it.id !== "customize") b.oncontextmenu = (e) => {
        e.preventDefault();
        const f = settings.data.favs || []; const i = f.indexOf(it.id);
        if (i >= 0) f.splice(i, 1); else f.push(it.id);
        settings.data.favs = f; settings.save();
        toast(i >= 0 ? `«${it.label}» quitado de Favoritos` : `«${it.label}» añadido a ★ Favoritos`);
        if (this.current === "fav") this.show("fav");
      };
      this.ctxEl.appendChild(b);
    }
    this.setActiveTool(this.app.tools?.tool || "hand");
    this.app.relayout?.();
  }
  refreshFav() { if (this.current === "fav") this.show("fav"); }
  setActiveTool(tool) { this.ctxEl.querySelectorAll(".cbtn").forEach(b => b.classList.toggle("on", b.dataset.id === "tool:" + tool || (b.dataset.id === "penOnly" && !!settings.data.penOnly))); }
}
