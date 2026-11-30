/* Automatic Splat choice for stills (js/auto-method.js): transparent,
 * mostly flat-colour art prefers Splat; photos, textures and opaque art do not.
 * Run: node tests/primeval/run-auto-method.cjs */
"use strict";
const assert = require("assert"), path = require("path");
require(path.join(require("../runtime-root.cjs"), "js/auto-method.js"));
const { measure, prefersSplat } = globalThis.AutoMethod;

const W = 64, H = 64;
function image(pixel) {
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rgba.set(pixel(x, y), (y * W + x) * 4);
  return rgba;
}
let seed = 1;
const noise = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) % 256;
const inCircle = (x, y) => (x - 32) ** 2 + (y - 32) ** 2 < 24 ** 2;
const cases = [
  ["transparent flat logo", image((x, y) => inCircle(x, y) ? (x < 32 ? [220, 40, 40, 255] : [40, 40, 220, 255]) : [0, 0, 0, 0]), true],
  ["opaque flat art", image((x) => x < 32 ? [220, 40, 40, 255] : [40, 40, 220, 255]), false],
  ["opaque noisy photo", image(() => [noise(), noise(), noise(), 255]), false],
  ["transparent textured cut-out", image((x, y) => inCircle(x, y) ? [noise(), noise(), noise(), 255] : [0, 0, 0, 0]), false],
  ["opaque smooth gradient", image((x, y) => [x * 4, y * 4, 128, 255]), false],
  ["nearly opaque flat art", image((x, y) => x === 0 && y < 8 ? [0, 0, 0, 0] : [200, 200, 30, 255]), false],
];
for (const [name, rgba, expected] of cases) {
  const m = measure(rgba, W, H);
  assert.strictEqual(prefersSplat(m), expected, `${name}: ${JSON.stringify(m)}`);
  console.log(`PASS ${name}: transparent ${m.transparent.toFixed(2)}, flat ${m.flat.toFixed(2)} -> ${expected ? "Splat" : "Primitives"}`);
}
