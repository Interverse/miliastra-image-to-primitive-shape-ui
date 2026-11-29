/* Splat port versus native mw_splat 0354838 (recorded by
 * scripts/splat-native-parity.cjs --write in native-reference.json).
 *
 * - The initializer (ChaCha12 blue noise, mean-shift background, f32 uv
 *   round trip) must equal native bit for bit.
 * - Early steps must agree to float rounding.
 * - Longer runs may drift where a gradient is pure rounding noise (a colour
 *   that already matches exactly): Adam turns its sign into a full step, and
 *   redistribution then picks other splats. The WebGPU port drifts from
 *   native the same way (tests/splat/gpu_native.html), so those cases only
 *   check that quality matches. The transparent fixture has no such ties and
 *   must track native through 300 + 300 steps.
 * Run: node tests/splat/parity/run_parity.js */
"use strict";
const assert = require("assert");
const path = require("path");
const Core = require(path.join(__dirname, "../../../js/splat-core.js"));
const { FIXTURES } = require("./fixtures.cjs");
const { runPort, compare } = require("./cases.cjs");
const reference = require("./native-reference.json");

// Per case: the largest allowed difference, or only a loss ratio for drifting runs.
const EXPECT = {
  "opaque/60/0/1+0": { pos: 1e-4, color: 1e-4, size: 1e-5, rot: 1e-4, loss: 1e-5 },
  "opaque/60/0/10+0": { far: 0, loss: 0.02 },
  // The final main step moves splats, with no refine step to fit them.
  // Check pre-move parity separately and bound any post-move quality regression.
  "opaque/60/0/51+0": { trainingRatio: 1.25, maxLossRatio: 1.25 },
  "opaque/60/0/300+300": { lossRatio: 1.5 },
  "alpha/60/3/1+0": { pos: 1e-5, color: 1e-5, size: 1e-5, rot: 1e-5, loss: 1e-5 },
  "alpha/60/3/10+0": { pos: 1e-4, color: 1e-4, size: 1e-5, rot: 1e-4, loss: 1e-5 },
  "alpha/60/3/300+300": { pos: 0.5, far: 0, loss: 0.05 },
  "halves/37/1/1+0": { pos: 1e-5, color: 1e-5, size: 1e-5, rot: 1e-5, loss: 1e-5 },
  "halves/37/1/150+150": { lossRatio: 1.5 },
};

(async () => {
  let passed = 0, failed = 0;
  const check = (ok, text) => { console.log(`${ok ? "ok  " : "FAIL"} ${text}`); if (ok) passed++; else failed++; };
  assert.strictEqual(reference.upstream, "0354838");

  // Native init is bit-identical.
  for (const [key, nat] of Object.entries(reference.inits)) {
    const [fixture, n, seed] = key.split("/"), fx = FIXTURES[fixture];
    const init = Core.initialize(Core.premultiply(fx.rgba()), fx.width, fx.height, +n, +seed);
    const d = compare(nat.splats, Core.paramsToIr(init.params, +n, fx.width, fx.height), fx);
    const bg = nat.background.every((v, i) => Math.fround(v) === init.background[i]);
    check(d.exact === d.values && bg, `init ${key}: ${d.exact}/${d.values} values and background identical to native`);
  }

  for (const c of reference.cases) {
    const key = `${c.fixture}/${c.n}/${c.seed}/${c.iters}+${c.refine}`, e = EXPECT[key];
    if (!e) { check(false, `no expectation for ${key}`); continue; }
    const fx = FIXTURES[c.fixture], port = await runPort(Core, fx, c), d = compare(c.splats, port.ir, fx);
    const lossRel = Math.abs(port.loss - c.loss) / c.loss, ratio = Math.max(port.loss / c.loss, c.loss / port.loss);
    const fails = [];
    for (const k of ["pos", "color", "size", "rot"]) if (e[k] !== undefined && !(d[k] <= e[k])) fails.push(`${k} ${d[k].toExponential(2)} > ${e[k]}`);
    if (e.far !== undefined && d.far > e.far) fails.push(`${d.far} splats > 0.5 px apart`);
    if (e.loss !== undefined && !(lossRel <= e.loss)) fails.push(`loss differs by ${(lossRel * 100).toFixed(3)}%`);
    if (e.lossRatio !== undefined && !(ratio <= e.lossRatio)) fails.push(`loss ratio ${ratio.toFixed(3)} > ${e.lossRatio}`);
    if (e.trainingRatio) {
      const trainingRatio = Math.max(port.trainingLoss / c.trainingLoss, c.trainingLoss / port.trainingLoss);
      if (!(trainingRatio <= e.trainingRatio)) fails.push("pre-update training loss ratio " + trainingRatio);
    }
    if (e.maxLossRatio && !(port.loss <= c.loss * e.maxLossRatio)) fails.push("final loss exceeds native quality bound");
    check(!fails.length, `${key}: max |Δpos| ${d.pos.toExponential(1)} px, |Δcolour| ${d.color.toExponential(1)}, ${d.far} > 0.5 px,`
      + ` loss ${port.loss.toExponential(4)} vs native ${c.loss.toExponential(4)}${fails.length ? " — " + fails.join("; ") : ""}`);
  }
  console.log(`${passed}/${passed + failed} native parity checks passed`);
  if (failed) process.exit(1);
})().catch((error) => { console.error(error); process.exit(1); });
