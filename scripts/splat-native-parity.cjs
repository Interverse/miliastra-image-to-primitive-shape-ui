/* Native mw_splat versus the site's Splat port.
 *
 * Needs upstream's release binaries: point MW_SPLAT_BIN at its
 * target/release folder (default reference/splat/upstream-0354838/target/release,
 * built with `cargo build --release --bins`).
 *
 *   node scripts/splat-native-parity.cjs [--write]
 *     Runs the cases in tests/splat/parity/cases.cjs: native `init` and
 *     `learn --reuse` with fixed seeds, then the CPU port from the same start,
 *     and prints the differences. --write stores the native results in
 *     tests/splat/parity/native-reference.json (used by run_parity.js and
 *     tests/splat/gpu_native.html).
 *
 *   node scripts/splat-native-parity.cjs --stats image.png splats main refine seeds [--cpu] [--gpu]
 *     Quality over several seeds (e.g. 0,1,2,3): native, and optionally the
 *     CPU port and the WebGPU port (Playwright Chrome). Every result is scored
 *     with the same CPU loss on its exported splats. */
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http"), { execFileSync } = require("child_process");
const root = path.resolve(__dirname, "..");
const Core = require(path.join(root, "js/splat-core.js"));
const { FIXTURES, png } = require(path.join(root, "tests/splat/parity/fixtures.cjs"));
const { CASES, runPort, scoreIr, compare } = require(path.join(root, "tests/splat/parity/cases.cjs"));
const { buildResult } = require("../js/worker-splat.js");
const { jsonPayload } = require("../js/splat-export.js");
const bin = process.env.MW_SPLAT_BIN || path.join(root, "reference/splat/upstream-0354838/target/release");
const exe = (name) => path.join(bin, name + (process.platform === "win32" ? ".exe" : ""));

/* Native init + learn in `dir`, which holds in.png. */
function native(dir, n, seed, iters, refine) {
  const init = path.join(dir, `init-${n}-${seed}.json`);
  if (!fs.existsSync(init)) {
    execFileSync(exe("init"), ["--input", "in.png", "--n", String(n), "--seed", String(seed)], { cwd: dir });
    fs.renameSync(path.join(dir, "out/splats.json"), init);
  }
  const out = path.join(dir, `learn-${n}-${seed}-${iters}-${refine}`);
  const started = Date.now();
  const log = execFileSync(exe("learn"), ["-i", "in.png", "-R", init, "-I", String(iters), "--refine", String(refine), "-r", "50", "-e", String(seed), "-o", out],
    { cwd: dir, env: { ...process.env, RUST_LOG: "info", NO_COLOR: "1" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const losses = [...String(log).matchAll(/loss: ([0-9.eE+-]+)/g)].map((m) => Number(m[1]));
  return { init: JSON.parse(fs.readFileSync(init, "utf8")), result: JSON.parse(fs.readFileSync(path.join(out, "splats.json"), "utf8")), trainingLoss: losses.at(-1), seconds: (Date.now() - started) / 1000 };
}

async function cases(write) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "splat-parity-"));
  const reference = { upstream: "0354838", note: "native mw_splat init + learn --reuse; f32 values as serde_json wrote them", inits: {}, cases: [] };
  for (const c of CASES) {
    const fx = FIXTURES[c.fixture], dir = path.join(work, c.fixture);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "in.png"), png(fx.rgba(), fx.width, fx.height));
    const nat = native(dir, c.n, c.seed, c.iters, c.refine), port = await runPort(Core, fx, c);
    const loss = scoreIr(Core, Core.premultiply(fx.rgba()), fx.width, fx.height, nat.result);
    const initDiff = compare(nat.init.splats, Core.paramsToIr(port.init.params, c.n, fx.width, fx.height), fx);
    const runDiff = compare(nat.result.splats, port.ir, fx);
    console.log(`${c.fixture} n=${c.n} seed=${c.seed} ${c.iters}+${c.refine}: init exact ${initDiff.exact}/${initDiff.values}`
      + ` | max |Δpos| ${runDiff.pos.toExponential(1)} px, |Δcolour| ${runDiff.color.toExponential(1)}, rel Δsize ${runDiff.size.toExponential(1)},`
      + ` |Δrot| ${runDiff.rot.toExponential(1)}, >0.5 px ${runDiff.far}/${c.n} | loss native ${loss.toExponential(4)} CPU port ${port.loss.toExponential(4)}`);
    reference.inits[`${c.fixture}/${c.n}/${c.seed}`] = { background: nat.init.background, splats: nat.init.splats };
    reference.cases.push({ ...c, loss, trainingLoss: nat.trainingLoss, splats: nat.result.splats });
  }
  if (write) {
    const file = path.join(root, "tests/splat/parity/native-reference.json");
    fs.writeFileSync(file, JSON.stringify(reference) + "\n");
    console.log("wrote", path.relative(root, file));
  }
}

/* The WebGPU port in Playwright Chrome, from the same start as native. */
async function gpuRuns(rgba, width, height, n, iters, refine, seeds) {
  const { chromium } = require("playwright");
  const server = http.createServer((req, res) => {
    const file = path.join(root, decodeURIComponent(new URL(req.url, "http://local").pathname));
    if (!file.startsWith(root + path.sep)) { res.writeHead(403); res.end(); return; }
    fs.readFile(file, (error, data) => {
      if (error) { res.writeHead(404); res.end(); return; }
      res.setHeader("Content-Type", file.endsWith(".js") || file.endsWith(".cjs") ? "text/javascript" : file.endsWith(".html") ? "text/html" : "application/json");
      res.end(data);
    });
  });
  await new Promise((resolve) => server.listen(8395, "127.0.0.1", resolve));
  const launch = { headless: true, args: ["--enable-unsafe-webgpu"] };
  if (process.env.CHROME_PATH) launch.executablePath = process.env.CHROME_PATH;
  else if (!fs.existsSync(chromium.executablePath())) launch.channel = "chrome";
  const browser = await chromium.launch(launch);
  try {
    const page = await browser.newPage();
    await page.goto("http://127.0.0.1:8395/tests/splat/gpu_native.html?idle");
    return await page.evaluate(async ({ rgba, width, height, n, iters, refine, seeds }) => {
      if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) return null;
      const target = SplatCore.premultiply(new Uint8ClampedArray(rgba)), out = [];
      for (const seed of seeds) {
        const started = performance.now(), init = SplatCore.initialize(target, width, height, n, seed);
        const f = await SplatGpu.createFitter(target, width, height, init.params.slice(), init.background, { core: SplatCore });
        await f.run(iters, 1, 50, seed, { finalMove: true });
        if (refine) await f.run(refine, 1, 0, seed, { annealTo: SplatCore.REFINE_LR });
        await f.sync();
        out.push({ params: Array.from(f.params), background: init.background, seconds: (performance.now() - started) / 1000 });
        f.destroy();
      }
      return out;
    }, { rgba: Array.from(rgba), width, height, n, iters, refine, seeds });
  } finally { await browser.close(); server.close(); }
}

async function stats(args) {
  const [file, n, iters, refine, seedList] = args;
  const seeds = seedList.split(",").map(Number);
  global.PNGDecode = require(path.join(root, "js/png-decode.js"));
  const image = await PNGDecode.decode(new Uint8Array(fs.readFileSync(file)));
  const { width, height, rgba } = image, target = Core.premultiply(rgba);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "splat-stats-"));
  fs.writeFileSync(path.join(dir, "in.png"), png(rgba, width, height)); // plain RGBA, no colour chunks
  const transparent = rgba.some((v, i) => i % 4 === 3 && v < 255);
  function scoreExport(params, background) {
    const result = buildResult(params, +n, background, width, height, width, height, {}, transparent);
    return scoreIr(Core, target, width, height, jsonPayload(result));
  }
  const rows = { native: [], cpu: [], webgpu: [] };
  for (const seed of seeds) {
    const nat = native(dir, +n, seed, +iters, +refine);
    rows.native.push([scoreIr(Core, target, width, height, nat.result), nat.seconds]);
    if (args.includes("--cpu")) {
      const started = Date.now();
      const port = await runPort(Core, { width, height, rgba: () => rgba }, { n: +n, seed, iters: +iters, refine: +refine });
      rows.cpu.push([scoreExport(port.params, port.init.background), (Date.now() - started) / 1000]);
    }
  }
  if (args.includes("--gpu")) {
    const runs = await gpuRuns(rgba, width, height, +n, +iters, +refine, seeds);
    if (!runs) console.log("WebGPU: no adapter");
    else for (const r of runs) rows.webgpu.push([scoreExport(r.params, r.background), r.seconds]);
  }
  console.log(`${path.basename(file)} ${width}×${height}, ${n} splats, ${iters}+${refine} steps, seeds ${seeds.join(",")}`);
  for (const [name, list] of Object.entries(rows)) {
    if (!list.length) continue;
    const losses = list.map((r) => r[0]), sorted = [...losses].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const median = (sorted[middle] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
    console.log(`  ${name.padEnd(7)} loss ${losses.map((v) => v.toExponential(3)).join(" ")}  median ${median.toExponential(3)}`
      + `  time/seed ${(list.reduce((s, r) => s + r[1], 0) / list.length).toFixed(1)} s`);
  }
}

(async () => {
  const args = process.argv.slice(2);
  if (args[0] === "--stats") await stats(args.slice(1));
  else await cases(args.includes("--write"));
})().catch((error) => { console.error(error); process.exit(1); });
