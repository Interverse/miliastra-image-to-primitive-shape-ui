/* History (js/history.js): a finished job is saved in IndexedDB with its source,
 * settings and result, survives a reload, reopens as a finished job, keeps
 * later edits and can be deleted. Run: node tests/primeval/run-history.cjs */
"use strict";
const fs = require("fs"), path = require("path"), http = require("http"), assert = require("assert");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const root = path.resolve(__dirname, "../..");
const server = http.createServer((req, res) => {
  const file = path.resolve(root, "." + decodeURIComponent(new URL(req.url, "http://local").pathname));
  if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; }
  fs.readFile(file, (error, data) => {
    if (error) { res.writeHead(404).end(); return; }
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin"); res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    res.setHeader("Content-Type", ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".png": "image/png" })[path.extname(file)] || "application/octet-stream");
    res.end(data);
  });
});
const pass = (name) => console.log("PASS " + name);

(async () => {
  await new Promise((resolve) => server.listen(8357, "127.0.0.1", resolve));
  const launch = { headless: true };
  if (!fs.existsSync(chromium.executablePath())) launch.channel = "chrome";
  const browser = await chromium.launch(launch);
  try {
    const page = await browser.newPage(), errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("dialog", (dialog) => dialog.accept());
    const url = "http://127.0.0.1:8357/index.html";
    await page.goto(url);
    assert.equal(await page.locator("#viewUpload .guide-card .tips li").count(), 1, "workflow rules are one bullet");
    assert(await page.locator("#historyEmpty").isVisible() && !(await page.locator("#historyTotal").isVisible()));
    pass("empty History and one combined rule");

    // Pack/unpack keeps every buffer type and value (gzip is lossless).
    const roundtrip = await page.evaluate(async () => {
      const f = new Float32Array(20000).map((_, i) => i / 7), b = new Uint8Array(70000).map((_, i) => i * 31);
      const packed = await JobHistory.pack({ f, b: b.buffer, small: new Uint8Array([1, 2]), text: "x" });
      const out = await JobHistory.unpack(packed.result, packed.packed);
      return { packedKeys: Object.keys(packed.packed).sort(), f: out.f instanceof Float32Array && out.f.every((v, i) => v === f[i]),
        b: out.b instanceof ArrayBuffer && new Uint8Array(out.b).every((v, i) => v === b[i]), small: out.small[1] === 2, text: out.text === "x" };
    });
    assert.deepEqual(roundtrip, { packedKeys: ["b", "f"], f: true, b: true, small: true, text: true });
    pass("large buffers are stored compressed and restored exactly");

    await page.evaluate(() => { document.getElementById("advancedSettings").open = true; });
    await page.fill("#numPrimsManual", "24"); await page.locator("#numPrimsManual").dispatchEvent("input");
    await page.fill("#primevalResolution", "64"); await page.locator("#primevalResolution").dispatchEvent("input");
    await page.setInputFiles("#fileInput", path.join(root, "tests/primeval/fixtures/input.png"));
    await page.locator("#btnSubmit").click();
    await page.locator(".history-item").first().waitFor({ timeout: 120000 });
    const meta = await page.locator(".history-item").first().innerText();
    assert.match(meta, /input\.png/); assert.match(meta, /Primitives · Maximum Detail/); assert.match(meta, /\d+ shapes/);
    const stored = await page.evaluate(async () => {
      const [entry] = await JobHistory.list(), row = await JobHistory.load(entry.id);
      return { count: entry.count, bytes: entry.bytes, thumb: entry.thumb?.size > 0, file: row.file.name, fileSize: row.file.size,
        num: row.config.num_primitives, detail: row.config.primeval_resolution, method: row.config.fit_method,
        elements: row.result.elements.length, rgba: row.result.image_rgba?.byteLength, size: row.result.image_size };
    });
    assert.equal(stored.file, "input.png"); assert.equal(stored.fileSize, fs.statSync(path.join(root, "tests/primeval/fixtures/input.png")).size);
    assert.equal(stored.num, 24); assert.equal(stored.detail, 64); assert.equal(stored.method, "primeval");
    assert(stored.elements >= stored.count && stored.count > 0); assert(stored.thumb && stored.bytes > 0);
    assert.equal(stored.rgba, stored.size.width * stored.size.height * 4);
    pass(`finished job saved with source, settings and result (${stored.count} shapes, ${stored.bytes} bytes)`);

    await page.goto(url);
    assert.equal(await page.locator(".history-item").count(), 1);
    await page.locator(".history-open").first().click();
    await page.locator("#viewResult.active").waitFor({ timeout: 30000 });
    const total = Number(await page.locator("#statTotal").textContent());
    assert.equal(total, stored.count);
    assert.equal(await page.locator("#retryNumPrims").inputValue(), "24");
    pass("History survives a reload and reopens the result with its settings");

    // Edits, export name and origin update the saved entry.
    await page.fill("#exportFileName", "renamed");
    await page.fill("#originX", "12"); await page.locator("#originX").dispatchEvent("change");
    const box = await page.locator("#mainCanvas").boundingBox();
    let deleted = false;
    for (const [fx, fy] of [[0.5, 0.5], [0.4, 0.5], [0.6, 0.5], [0.5, 0.4], [0.5, 0.6]]) {
      await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
      if (await page.locator("#btnDeleteSel").isEnabled()) { await page.locator("#btnDeleteSel").click(); deleted = true; break; }
    }
    assert(deleted, "a shape could be selected and deleted");
    await page.waitForFunction((n) => document.querySelector(".history-item")?.innerText.includes(`${n} shapes`), total - 1, { timeout: 10000 });
    await page.goto(url);
    await page.locator(".history-open").first().click();
    await page.locator("#viewResult.active").waitFor({ timeout: 30000 });
    assert.equal(Number(await page.locator("#statTotal").textContent()), total - 1);
    assert.equal(await page.locator("#exportFileName").inputValue(), "renamed");
    assert.equal(Number(await page.locator("#originX").inputValue()), 12);
    pass("edits, export name and origin are kept");

    // Opening an entry that is already in the job list shows that job again.
    await page.locator("#btnBackToJobs").click();
    await page.locator(".history-open").first().click();
    await page.locator("#viewResult.active").waitFor();
    await page.locator("#btnBackToJobs").click();
    assert.equal(await page.locator(".job-card").count(), 1);
    pass("reopening does not duplicate the job");

    // Splat and GIF results are saved and reopen too (GIF keeps its frames).
    for (const [name, fixture, label] of [["Splat", "tests/primeval/fixtures/input.png", /Splat/], ["GIF", "tests/primeval/fixtures/animation/moving.gif", /·/]]) {
      await page.goto(url);
      const before = await page.locator(".history-item").count();
      await page.evaluate(() => { document.getElementById("advancedSettings").open = true; });
      await page.setInputFiles("#fileInput", path.join(root, fixture));
      await page.locator('#presetCards .preset-card:has(input[value="splat"])').click(); await page.waitForFunction(() => document.getElementById("fitMethod").value === "splat");
      await page.fill("#numPrimsManual", "30"); await page.locator("#numPrimsManual").dispatchEvent("input");
      await page.fill("#splatIterations", "60"); await page.locator("#splatIterations").dispatchEvent("input");
      await page.fill("#splatResolution", "64"); await page.locator("#splatResolution").dispatchEvent("input");
      await page.locator("#btnSubmit").click();
      await page.waitForFunction((n) => document.querySelectorAll(".history-item").length > n, before, { timeout: 180000 });
      assert.match(await page.locator(".history-item").first().innerText(), label);
      await page.goto(url);
      await page.locator(".history-open").first().click();
      await page.locator("#viewResult.active").waitFor({ timeout: 30000 });
      assert(Number(await page.locator("#statTotal").textContent()) > 0);
      if (name === "GIF") assert(await page.evaluate(async () => { const [entry] = await JobHistory.list(); return entry.animated && Boolean((await JobHistory.load(entry.id)).result.animation); }));
      pass(`${name} result saved and reopened`);
    }

    await page.goto(url);
    await page.locator("#btnHistoryClear").click();
    await page.waitForFunction(() => !document.querySelector(".history-item") && !document.getElementById("historyEmpty").hidden);
    assert.equal(await page.evaluate(async () => (await JobHistory.list()).length), 0);
    await page.goto(url);
    assert.equal(await page.locator(".history-item").count(), 0);
    pass("Clear all deletes saved results");

    assert.deepEqual(errors, []);
    pass("no page errors");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
