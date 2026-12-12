// ePDF — pruebas de humo de las funciones principales
import { test, expect } from "@playwright/test";
const FX = new URL("./fixtures/", import.meta.url).pathname;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { delete window.showSaveFilePicker; delete window.showOpenFilePicker; localStorage.setItem("epdf.settings", JSON.stringify({ lang: "es", theme: "light" })); });
  page.on("dialog", (d) => d.dismiss());
  await page.goto("/index.html");
  await expect(page.locator("#start .bigbtn").first()).toBeVisible();
});

async function open(page, file) {
  const fc = page.waitForEvent("filechooser");
  await page.evaluate(() => { window.epdf.cmd("open"); });
  await (await fc).setFiles(FX + file);
  await expect(page.locator(".dtab.on")).toContainText(file.replace(".pdf", ""));
  await page.waitForTimeout(800);
}
const cmd = (page, c) => page.evaluate((c) => { window.epdf.cmd(c); }, c);
async function modal(page, values = {}) {
  const m = page.locator(".modal").last(); await expect(m).toBeVisible();
  for (const [k, v] of Object.entries(values)) {
    const el = m.locator(`[name="${k}"]`); const tag = await el.evaluate(e => e.tagName + ":" + (e.type || ""));
    if (tag.startsWith("SELECT")) await el.selectOption(String(v)); else if (tag.includes("checkbox")) await el.setChecked(!!v); else if (tag.includes("file")) await el.setInputFiles(v); else await el.fill(String(v));
  }
  await m.locator(".modal-f .primary").click(); await page.waitForTimeout(500);
}
async function dragFz(page, i, a, b) {
  await page.evaluate(([i, y]) => window.epdf.active.viewer.goTo(i, y), [i, a[1]]); await page.waitForTimeout(400);
  const pt = (x, y) => page.evaluate(([i, x, y]) => { const v = window.epdf.active.viewer, p = v.pages[i]; const l = v.fzToLocal(p, x, y); const r = p.div.getBoundingClientRect(); return [r.left + l[0], r.top + l[1]]; }, [i, x, y]);
  const p1 = await pt(...a), p2 = await pt(...b);
  await page.mouse.move(...p1); await page.mouse.down(); await page.mouse.move(...p2, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(1000);
}
const annots = (page) => page.evaluate(async () => { const d = await window.epdf.active.muDoc(); const o = []; for (let i = 0; i < d.countPages(); i++) for (const a of d.loadPage(i).getAnnotations()) o.push(a.getType()); return o; });

test("abre un PDF y muestra sus páginas", async ({ page }) => {
  await open(page, "form.pdf");
  await expect(page.locator(".st-of")).toHaveText("/ 4");
  await expect(page.locator(".page").first()).toBeVisible();
});

test("resaltar, rectángulo y deshacer", async ({ page }) => {
  await open(page, "form.pdf");
  await cmd(page, "tool:highlight"); await dragFz(page, 0, [62, 108], [300, 110]);
  await cmd(page, "tool:rect"); await dragFz(page, 0, [100, 300], [200, 380]);
  expect(await annots(page)).toEqual(["Highlight", "Square"]);
  await cmd(page, "undo"); await page.waitForTimeout(800);
  expect(await annots(page)).toEqual(["Highlight"]);
});

test("organizar páginas", async ({ page }) => {
  await open(page, "form.pdf");
  await cmd(page, "insert"); await modal(page, { src: "blank", count: 2, where: "end" });
  await expect.poll(() => page.evaluate(() => window.epdf.active.numPages)).toBe(6);
  await cmd(page, "delete"); await modal(page, { range: "5-6" });
  await expect.poll(() => page.evaluate(() => window.epdf.active.numPages)).toBe(4);
});

test("rellenar formulario", async ({ page }) => {
  await open(page, "form.pdf");
  await page.locator(".annotationLayer input[type=text]").first().fill("José");
  await cmd(page, "fApply"); await page.waitForTimeout(1200);
  const v = await page.evaluate(async () => { const d = await window.epdf.active.muDoc(); return d.loadPage(0).getWidgets().find(w => w.getName() === "Nombre").getValue(); });
  expect(v).toBe("José");
});

test("firma digital con .p12 y validación", async ({ page }) => {
  await open(page, "form.pdf");
  await cmd(page, "sign"); await modal(page, { method: "p12", file: FX + "test.p12", pass: "1234", place: "invisible" });
  await expect(page.locator(".modal").last()).toContainText("Documento firmado");
  await page.locator(".modal").last().locator(".modal-f .btn:not(.primary)").click();
  await expect(page.locator("#banner")).toContainText("válidas");
});

test("reducir tamaño en segundo plano", async ({ page }) => {
  await open(page, "photo.pdf");
  const before = await page.evaluate(() => window.epdf.active.bytes.length);
  await cmd(page, "optimize"); await modal(page, { level: "media", dest: "apply" });
  await expect(page.locator(".modal").last()).toContainText("Reducir tamaño", { timeout: 30000 });
  const after = await page.evaluate(() => window.epdf.active.bytes.length);
  expect(after).toBeLessThan(before * 0.5);
});

test("comparar planos", async ({ page }) => {
  await open(page, "plano_A.pdf"); await open(page, "plano_B.pdf");
  await cmd(page, "compareVisual"); await modal(page, { a: "0", b: "1" });
  await expect(page.locator(".modal").last()).toContainText("zona(s)", { timeout: 30000 });
  await expect(page.locator(".dtab.on")).toContainText("Comparación");
});

// ---------- v1.3 ----------
test("capas: ocultar y guardar visibilidad", async ({ page }) => {
  await open(page, "capas.pdf");
  await cmd(page, "pLayers");
  await expect(page.locator(".lyr")).toHaveCount(2);
  await page.locator(".lyr input").nth(1).uncheck();
  await page.locator('.sb-act [data-a="save"]').click(); await page.waitForTimeout(1200);
  const off = await page.evaluate(async () => { const d = await window.epdf.active.muDoc(); return d.getTrailer().get("Root").get("OCProperties").get("D").get("OFF").length; });
  expect(off).toBe(1);
});

test("contar símbolos y exportar mediciones a Excel", async ({ page }) => {
  await open(page, "plano_A.pdf");
  await cmd(page, "countCat"); await modal(page, { name: "Difusor" });
  for (const y of [100, 140, 180]) { await dragFz(page, 0, [120, y], [120, y]); }
  const n = await page.evaluate(async () => { const d = await window.epdf.active.muDoc(); return d.loadPage(0).getAnnotations().filter(a => !a.getObject().get("EPDFCount").isNull()).length; });
  expect(n).toBe(3);
  const dl = page.waitForEvent("download"); await cmd(page, "measExport");
  expect((await dl).suggestedFilename()).toMatch(/\.xlsx$/);
});

test("censura con patrón propio", async ({ page }) => {
  await open(page, "datos.pdf");
  await cmd(page, "redactSearch");
  await modal(page, { p_dni: false, p_email: false, p_phone: false, p_iban: false, cname: "Expediente", cpat: "EXP-####/####" });
  await expect(page.locator(".modal-b")).toContainText("EXP-2025/0345");
  await page.locator(".modal-f .primary").click(); await page.waitForTimeout(800);
  const red = await page.evaluate(async () => { const d = await window.epdf.active.muDoc(); return d.loadPage(0).getAnnotations().filter(a => a.getType() === "Redact").length; });
  expect(red).toBe(2);
});

test("zona a tabla", async ({ page }) => {
  await open(page, "datos.pdf");
  await cmd(page, "ocrZone"); await dragFz(page, 0, [50, 240], [500, 350]);
  await expect(page.locator(".modal").last()).toContainText("5 fila(s) × 4 columna(s)");
});

test("comentario con respuesta y estado", async ({ page }) => {
  await open(page, "form.pdf");
  await cmd(page, "tool:rect"); await dragFz(page, 0, [150, 650], [250, 700]);
  await cmd(page, "pComments");
  const c = page.locator("#sidebar .cmt").first();
  await c.locator('[data-a="state"]').selectOption("Accepted");
  await expect(page.locator("#sidebar .cst").first()).toHaveText("Aceptado");
});

test("convertir a PDF/A-2b", async ({ page }) => {
  await open(page, "form.pdf");
  await cmd(page, "pdfa"); await modal(page, {});
  await expect(page.locator(".modal").last()).toContainText("convertido a PDF/A-2b");
  const ok = await page.evaluate(async () => { const d = await window.epdf.active.muDoc(); const r = d.getTrailer().get("Root"); return !r.get("OutputIntents").isNull() && !r.get("Metadata").isNull(); });
  expect(ok).toBe(true);
});

test("Ctrl+clic selecciona un párrafo y permite copiarlo y resaltarlo", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page, "parrafos.pdf");
  await page.evaluate(([i, y]) => window.epdf.active.viewer.goTo(i, y), [0, 100]); await page.waitForTimeout(500);
  const pt = await page.evaluate(async () => {
    const d = await window.epdf.active.muDoc(); const js = JSON.parse(d.loadPage(0).toStructuredText().asJSON());
    const b = js.blocks.filter(x => x.type === "text")[1].bbox; const v = window.epdf.active.viewer, p = v.pages[0];
    const l = v.fzToLocal(p, b.x + b.w / 2, b.y + b.h / 2); const r = p.div.getBoundingClientRect(); return [r.left + l[0], r.top + l[1]];
  });
  await page.keyboard.down("Control"); await page.mouse.click(pt[0], pt[1]); await page.keyboard.up("Control");
  await expect(page.locator(".parabar")).toBeVisible();
  const txt = await page.evaluate(() => window.epdf.tools.para.text);
  expect(txt).toMatch(/^La potencia frigorífica total.*zonas ocupadas\.$/);
  await page.locator('.parabar [data-a="copy"]').click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(txt);
  await page.locator('.parabar [data-a="highlight"]').click(); await page.waitForTimeout(800);
  const types = await page.evaluate(async () => { const d = await window.epdf.active.muDoc(); return d.loadPage(0).getAnnotations().map(a => a.getType()); });
  expect(types).toEqual(["Highlight"]);
});

test("Guardar como y Guardar una copia eligen dónde guardar", async ({ page }) => {
  await page.addInitScript(() => {
    window._written = [];
    window.showSaveFilePicker = async (o) => ({ name: o.suggestedName.replace(/\.pdf$/, "") + "_x.pdf", createWritable: async () => ({ write: async (b) => window._written.push([o.suggestedName, b.length]), close: async () => {} }) });
  });
  await page.goto("/index.html");
  await open(page, "form.pdf");
  await page.locator('#topact [data-c="saveMenu"]').click();
  await expect(page.locator(".savemenu")).toContainText("Guardar una copia");
  await page.locator('.savemenu [data-c="saveCopy"]').click();
  await expect.poll(() => page.evaluate(() => window._written.length)).toBe(1);
  expect(await page.evaluate(() => window._written[0][0])).toBe("form (copia).pdf");
  await expect(page.locator(".dtab.on")).toContainText("form.pdf");          // la copia no cambia el documento abierto
  await page.locator('#topact [data-c="saveMenu"]').click(); await page.locator('.savemenu [data-c="saveAs"]').click();
  await expect(page.locator(".dtab.on")).toContainText("form_x.pdf");        // Guardar como sí lo renombra
  await page.locator('#topact [data-c="save"]').click();                     // Guardar: escribe en el mismo archivo
  await expect.poll(() => page.evaluate(() => window._written.length)).toBe(3);
});

test("Guardar sin selector de carpeta descarga con el nombre indicado", async ({ page }) => {
  await open(page, "form.pdf");
  await cmd(page, "saveAs");
  const dl = page.waitForEvent("download");
  await modal(page, { name: "Informe final" });
  expect((await dl).suggestedFilename()).toBe("Informe final.pdf");
  await expect(page.locator(".dtab.on")).toContainText("Informe final.pdf");
});

test("Ctrl+B añade marcador de la página actual y se pueden anidar", async ({ page }) => {
  await open(page, "form.pdf");
  const tree = () => page.evaluate(async () => { const d = await window.epdf.active.muDoc(); const w = (l) => (l || []).map(o => o.title + (o.down ? "[" + w(o.down).join(",") + "]" : "")); return w(d.loadOutline()); });
  // Ctrl+B en la página 1 → marcador principal
  await page.evaluate(() => window.epdf.active.viewer.goTo(0)); await page.waitForTimeout(300);
  const prevented = await page.evaluate(() => { const e = new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true }); document.dispatchEvent(e); return e.defaultPrevented; });
  expect(prevented).toBe(true);                                         // el navegador no recibe Ctrl+B
  await expect(page.locator(".modal")).toContainText("Nuevo marcador");
  await expect(page.locator('.modal [name="page"]')).toHaveValue("1");
  await modal(page, { title: "Capítulo 1" });
  // página 2 → dentro de «Capítulo 1»
  await page.evaluate(() => window.epdf.active.viewer.goTo(1)); await page.waitForTimeout(400);
  await page.keyboard.press("Control+b");
  await expect(page.locator('.modal [name="page"]')).toHaveValue("2");
  await modal(page, { title: "1.1 Datos", parent: "0" });
  await page.keyboard.press("Control+b"); await modal(page, { title: "Anexo", page: 3 });
  expect(await tree()).toEqual(["Capítulo 1[1.1 Datos]", "Anexo"]);
  // panel: sacar «1.1 Datos» un nivel y volver a meterlo dentro
  await expect(page.locator("#sidebar .bt")).toHaveCount(3);
  await page.locator("#sidebar li li .bmm").first().click(); await page.locator('.bmmenu [data-a="out"]').click(); await page.waitForTimeout(600);
  expect(await tree()).toEqual(["Capítulo 1", "1.1 Datos", "Anexo"]);
  await cmd(page, "undo"); await page.waitForTimeout(600);
  expect(await tree()).toEqual(["Capítulo 1[1.1 Datos]", "Anexo"]);
});

// ---------- 1.4 ----------
test("cambiar tamaño de página, Bates y etiquetas", async ({ page }) => {
  await open(page, "plano_A.pdf");
  await cmd(page, "pageSize"); await modal(page, { size: "A4" });
  const b = await page.evaluate(async () => { const d = await window.epdf.active.muDoc(); return d.loadPage(0).getBounds().map(Math.round); });
  expect(Math.max(b[2], b[3])).toBe(842);
  await cmd(page, "batesPro"); await modal(page, { prefix: "EXP-" });
  const t = await page.evaluate(async () => (await window.epdf.active.muDoc()).loadPage(0).toStructuredText().asText());
  expect(t).toMatch(/EXP-0*1/);
});

test("atajo de teclado propio y modo Favoritos", async ({ page }) => {
  await open(page, "form.pdf");
  await cmd(page, "customize");
  const m = page.locator(".modal").last();
  await m.locator(".cfind").fill("marca agua"); await m.locator(".clist input").first().check();
  await m.locator('.tabs button[data-t="keys"]').click(); await m.locator(".kfind").fill("marca agua"); await m.locator(".klist button[data-id]").first().click();
  await page.keyboard.press("Control+Shift+M"); await m.locator(".modal-f .primary").click();
  await page.locator('#modes button[data-mode="fav"]').click();
  await expect(page.locator("#ctxbar")).toContainText("Marca agua");
  await page.keyboard.press("Control+Shift+M");
  await expect(page.locator(".modal .modal-h").last()).toContainText("Marca de agua");
});

test("cifrar con certificado y volver a abrir con el .p12", async ({ page }) => {
  await open(page, "form.pdf");
  await cmd(page, "certEncrypt"); await modal(page, { selfFile: FX + "test.p12", selfPass: "1234" });
  await page.locator(".modal").last().locator(".modal-f .primary").click();
  const ok = await page.evaluate(async () => { const PS = await import("/js/sign/pubsec.js"); const o = await window.epdf.outputBytes(); window._enc = o; return PS.isPubSec(o); });
  expect(ok).toBe(true);
  await page.evaluate(() => { window.epdf.cert = null; window.epdf.openBytes(window._enc, "cifrado.pdf"); });
  await modal(page, { cfile: FX + "test.p12", pass: "1234" });
  await expect(page.locator(".dtab.on")).toContainText("cifrado");
  expect(await page.evaluate(() => window.epdf.active.numPages)).toBe(4);
});

test("pedir firmas: campos por firmante y seguimiento al volver firmado", async ({ page }) => {
  await open(page, "form.pdf");
  await cmd(page, "sigRequest");
  const dl = page.waitForEvent("download");
  await modal(page, { n0: "Ana Pérez", e0: "ana@example.com", n1: "Luis Gómez", e1: "luis@example.com" });
  await dl; await page.locator(".modal").last().locator(".modal-f .primary").click();
  await page.evaluate(async () => {
    const P = await import("/js/sign/pades.js"); const { mu, forge } = await import("/js/core/engine.js"); await forge(); const m = await mu();
    const p12 = P.loadP12(await (await fetch("/tests/fixtures/test.p12")).arrayBuffer(), "1234");
    const out = await P.signWithP12(m, await window.epdf.active.currentBytes(), p12, { existingField: "Firma_Ana_Perez", signerName: p12.info.cn, lines: ["Firmado"] });
    await window.epdf.openBytes(out, "devuelto.pdf");
  });
  await expect(page.locator("#toast")).toContainText("1/2 firmas");
});

test("asistente IA con respuesta simulada y citas de página", async ({ page }) => {
  const sse = (t) => [{ type: "message_start", message: { usage: {} } }, { type: "content_block_delta", delta: { type: "text_delta", text: t } }, { type: "message_stop" }].map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  let body = null;
  await page.route("https://api.anthropic.com/**", async (r) => { body = JSON.parse(r.request().postData()); await r.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "access-control-allow-origin": "*" }, body: sse("Potencia **125 kW** [p. 4].") }); });
  await open(page, "form.pdf");
  await page.evaluate(async () => { const { settings } = await import("/js/core/engine.js"); settings.data.aiKey = "sk-ant-x"; });
  await cmd(page, "ai");
  await page.locator('#sidebar [data-q="sum"]').click();
  await expect(page.locator("#sidebar .aicite")).toHaveText("p. 4");
  await page.locator("#sidebar .aicite").click();
  await expect.poll(() => page.evaluate(() => window.epdf.active.viewer.current)).toBe(3);
  expect(body.messages[0].content[0].cache_control.type).toBe("ephemeral");
});
