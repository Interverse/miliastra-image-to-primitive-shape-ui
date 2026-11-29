/* Native/web Splat parity cases, shared by scripts/splat-native-parity.cjs
 * (which records native mw_splat results), run_parity.js (CPU port) and
 * gpu_native.html (WebGPU port). `iters` is native learn's -I (main phase,
 * redistributing every 50 steps, including after its last step), `refine`
 * its --refine (annealed to 0.1, no redistribution). */
(function (root, factory) {
  if (typeof module !== "undefined") module.exports = factory();
  else root.SplatParity = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const CASES = [
    { fixture: "opaque", n: 60, seed: 0, iters: 1, refine: 0 },
    { fixture: "opaque", n: 60, seed: 0, iters: 10, refine: 0 },
    { fixture: "opaque", n: 60, seed: 0, iters: 51, refine: 0 },
    { fixture: "opaque", n: 60, seed: 0, iters: 300, refine: 300 },
    { fixture: "alpha", n: 60, seed: 3, iters: 1, refine: 0 },
    { fixture: "alpha", n: 60, seed: 3, iters: 10, refine: 0 },
    { fixture: "alpha", n: 60, seed: 3, iters: 300, refine: 300 },
    { fixture: "halves", n: 37, seed: 1, iters: 1, refine: 0 },
    { fixture: "halves", n: 37, seed: 1, iters: 150, refine: 150 },
  ];

  function scoreIr(Core, target, width, height, ir) {
    const p = new Float64Array(ir.splats.length * Core.STRIDE);
    ir.splats.forEach((s, i) => p.set([s.pos[0] * width, height - s.pos[1] * height,
      s.size[0] * width, s.size[1] * height, -s.rot, ...s.color, ...s.scale], i * Core.STRIDE));
    return Core.createFitter(target, width, height, p, ir.background).loss();
  }

  /* The port's equivalent of `learn --reuse init.json -I iters --refine r`.
   * `make` builds the fitter (SplatCore.createFitter or SplatGpu's). */
  async function runPort(Core, fx, c, make) {
    const target = Core.premultiply(fx.rgba()), init = Core.initialize(target, fx.width, fx.height, c.n, c.seed);
    const fitter = await (make || Core.createFitter)(target, fx.width, fx.height, init.params.slice(), init.background);
    await fitter.run(c.iters, 1, 50, c.seed, { finalMove: true });
    if (c.refine) await fitter.run(c.refine, 1, 0, c.seed, { annealTo: Core.REFINE_LR });
    const trainingLoss = fitter.lastLoss;
    if (fitter.sync) await fitter.sync();
    const params = fitter.params, ir = Core.paramsToIr(params, c.n, fx.width, fx.height);
    if (fitter.destroy) fitter.destroy();
    const loss = scoreIr(Core, target, fx.width, fx.height, { splats: ir, background: init.background });
    return { init, ir, params, loss, trainingLoss };
  }

  /* Largest differences between two splat lists in upstream's uv layout:
   * centre in pixels, size relative, colour, rotation; `far` counts splats
   * more than half a pixel apart; `exact` counts identical f32 values. */
  function compare(a, b, fx) {
    const f = Math.fround, out = { pos: 0, size: 0, color: 0, rot: 0, scale: 0, far: 0, exact: 0, values: 0 };
    a.forEach((s, i) => {
      const t = b[i];
      const dx = Math.abs(f(s.pos[0]) - t.pos[0]) * fx.width, dy = Math.abs(f(s.pos[1]) - t.pos[1]) * fx.height;
      out.pos = Math.max(out.pos, dx, dy);
      if (Math.max(dx, dy) > 0.5) out.far++;
      s.size.forEach((v, j) => { out.size = Math.max(out.size, Math.abs(f(v) - t.size[j]) / Math.abs(f(v))); });
      s.scale.forEach((v, j) => { out.scale = Math.max(out.scale, Math.abs(f(v) - t.scale[j]) / Math.abs(f(v))); });
      s.color.forEach((v, j) => { out.color = Math.max(out.color, Math.abs(f(v) - t.color[j])); });
      out.rot = Math.max(out.rot, Math.abs(f(s.rot) - t.rot));
      for (const key of ["pos", "size", "color", "scale"]) s[key].forEach((v, j) => { out.values++; if (f(v) === t[key][j]) out.exact++; });
      out.values++; if (f(s.rot) === t.rot) out.exact++;
    });
    return out;
  }

  return { CASES, runPort, scoreIr, compare };
});
