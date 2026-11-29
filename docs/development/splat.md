# Splat

Splat is a browser port of [mw_splat](https://github.com/BillGoldenWater/mw_splat)
(MPL-2.0, commit [0354838](https://github.com/BillGoldenWater/mw_splat/commit/035483844031c93c954ab3be42e30a80eca3d22e),
upstream main and tag `2026-11-21-01` as of 2026-11-29). It fits an image with soft-edged rectangles and
exports only JSON and a client Lua script. There is no GIA, CSS, SVG or PNG
output for this method.

## Files

| File | Purpose |
| --- | --- |
| `js/splat-core.js` | Kernel, initializer, loss, Adam, redistribution, element and JSON conversion |
| `js/splat-gpu.js` | WebGPU fitter: upstream's tiled GPU passes, used when available |
| `js/worker-splat.js` | Job worker: backend choice, downsampling, progress, previews, pause checkpoints, threads |
| `js/worker-splat-band.js` | Helper that computes loss and gradients for a band of rows |
| `js/splat-preview.js` | WebGL2 raster for the editor, with a CPU fallback |
| `js/splat-export.js` | Packed Lua script and JSON fields |
| `js/locales/splat.js` | Strings for all 15 languages |
| `tests/splat/run_tests.js` | Gradient, fitting, JSON and Lua checks (runs the Lua when `lua` or `texlua` exists) |
| `tests/splat/parity/` | CPU parity fixtures, cases, recorded native results and runner |
| `tests/splat/gpu_native.html` | CPU and WebGPU comparisons against the native results |
| `scripts/splat-native-parity.cjs` | Native reference recorder and multi-seed export benchmark |

## Model

Each splat has a position, size, rotation, premultiplied colour and an X/Y
scale. Its shape is a solid core with a soft ramp around it. The ramp is
`min(size / 2, 64 × height / 900) × scale`, which matches the game stretching
image 106057 with fixed-size soft corners on a 900-unit-tall canvas. Like the
game's texture, the kernel is sampled two texels (of 256) off centre: towards
+x and +y in the site's y-down frame (upstream: `vec2(1/256, -1/256)` twice,
y up). The core is therefore about 0.995 opaque, and the kernel is zero outside
the rectangle. Splats are drawn in order with normal "over" blending.

Both fitters work in upstream's GPU frame, with image rows bottom to top and
counter-clockwise rotation. Starting the 16-pixel tiles, 2 × 2 gradient blocks
and redistribution cells at the bottom matters for images whose height is not
a multiple of their size. The worker converts at the fitter boundary. Preview,
editor and export use the site's y-down coordinates.

The fitter follows upstream: blue-noise start, mean-shift background for opaque
images, the black/white backdrop loss, Adam without bias correction (β1 0.5,
β2 0.95) and the same learning rates. Fitting steps are split in half, as in
upstream's default 2,000 + 2,000: the main phase moves splats from low-loss to
high-loss areas every 50 steps, and the refine phase does not move splats and
cosine-anneals the learning rate down to 0.1×. Moved splats go on top of the
draw order (both groups keep their order) and restart with zero Adam moments.
A move due after the last main step happens when a refine phase follows.

Initialization reproduces rand 0.10 StdRng (ChaCha12 and seed_from_u64),
random_range, f32 sampling, petgraph union-find tie breaking for background
clusters, and the f32 round trip through UV coordinates in splats.json and
Learner::new. Premultiplication, redistribution step sizes, annealing and the
ramp cap follow upstream f32 arithmetic. Box-filter downsampling divides
weighted alpha by total weight, preserving fully opaque inputs.

The 0354838 fitter accumulates transmittance in log space and computes alpha
gradients from the full RGBA composite beneath each splat. Geometry receives
a gradient just outside the visible ramp within the splat's tiles. Adam clamps
centres to the canvas, enforces a minimum raw size of twice the ramp cap, and
clears both moments of each clamped parameter. Small splats start at the
desired visible extent using local scale. Redistribution starts after iteration
zero, weights cells by their peak pixel error and jitters destinations around
the hottest pixel. Both backends use the same iteration-derived seed.

With WebGPU, the tiled passes use scaled integer gradient atomics. Each tile
writes its loss into the tail of the gradient buffer. Loss weights share a
buffer with the reference image to keep the backward pass within eight storage
buffers. Browser uniforms carry dispatch parameters and a single workgroup
sorts redistributed splats. Bin overflow follows upstream: skipped passes,
a doubled bin buffer and replayed iterations. Buffers larger than the device
allows fail with `SPLAT_GPU_LIMIT`; other WebGPU failures fall back to the CPU.
`config.splat_backend` records `webgpu` or `cpu`.

Without WebGPU, each step walks the visible rows for rendering and the
intersecting tiles for training. Each 2 × 2 block scales its gradient by
2^28 × canvas area over the splat extent, rounds half to even and saturates
to i32. Tile index modulo eight selects a signed 32-bit accumulator. Each
accumulator wraps on overflow, including when workers contribute to the same
tile. Adam sums the eight copies in f32 and divides by the gradient scale.
The image is split at even row boundaries, one band per helper
worker. With cross-origin isolation the bands share memory; without it the
parameters and gradients are copied each step. Helpers start from a blob,
because some embedded browsers block nested workers loaded by URL. If helpers
cannot start, the job runs on one thread.

On the 64 × 64 test fixture, using the CPU fitter with 150 splats and 300 steps,
the median final loss over seeds 0–2 fell from 0.002047 at b4dd204 to 0.001334
at 0354838. All three seeds had lower loss on this fixture.

Historical benchmark (before 0354838), 2,000 splats and 3,000 steps on a 231 × 233 image (RTX-class GPU,
16-thread CPU): WebGPU about 6 s for the whole job, the CPU bands about 38 s,
upstream's native build about 7 s. One GPU step matches the CPU fitter to about
1e-5 and moves and reorders the same splats when redistributing
(`tests/splat/gpu_parity.html`).

Update to b4dd204 (texel offset, moves on top, new rates, refine phase), same
image, 2,000 splats, 3,000 steps, seeds 0–3 on WebGPU: final loss
4.57/4.31/4.29/4.38e-4 before and 4.01/4.15/4.27/4.31e-4 after, about 6.1 s
both. The native release also changed readback, environment setup, compact IR
files and the tuner. Its Lua converter writes alpha-0 colours as 0 and skips
rounding; the site already writes alpha-0 splats as black, and its packed
Lua keeps 0.1-unit precision.

Accuracy: the final loss varies between seeds and runs, in upstream too. In an earlier comparison
from identical starting splats over 8 seeds, the port's median was
1.6–2.5× upstream's (8c3951a) with redistribution, though single steps and one
redistribution matched; that comparison has not been repeated against 0354838.
Upstream's model change to image 106057 itself costs some quality at equal
counts. `tests/splat/quality.html` runs one job through the worker for manual
comparisons.

## Native parity

The native reference uses mw_splat 0354838 (Vulkan, NVIDIA Ampere). The CPU
and WebGPU ports independently initialize the same image and seed, then run
the native `learn --reuse` schedule with redistribution every 50 main steps.

The three initializers match native across all 1,727 f32 splat values and all
three backgrounds. On the one-step fixtures, both ports keep each centre
within 0.00001 px of native. A separate 16 × 16 regression exercises signed
gradient overflow. From y = 7.680, the CPU and native one-step results both
round to y = 7.345.

### Fitter parity

The same CPU renderer scores each final splat list after Adam and any
redistribution. The native fixture also records the training loss from before
the final update. On the flat blue area in the opaque fixture, small numerical
differences in near-zero gradients can lead Adam and redistribution to choose
different positions. The 51-step case ends immediately after redistribution.
Its CPU test checks pre-update agreement within a factor of 1.25 and caps final
loss at 1.25 times native, allowing lower loss when different splats move.
Other long-run cases retain their two-sided tolerances. Every CPU and WebGPU
centre on the transparent fixture stays within half a pixel of native after
600 steps.

| Case | Native final loss | CPU final loss | WebGPU final loss |
| --- | ---: | ---: | ---: |
| opaque 40 × 29, 60 splats, 1 step | 3.6020e-2 | 3.6020e-2 | 3.6020e-2 |
| opaque, 10 steps | 4.0965e-3 | 4.1251e-3 | 4.1133e-3 |
| opaque, 51 steps, final redistribution | 2.5738e-3 | 1.6075e-3 | 2.9158e-3 |
| opaque, 300 + 300 | 2.2267e-5 | 2.6073e-5 | 2.3617e-5 |
| alpha 33 × 37, 60 splats, 1 step | 1.5441e-2 | 1.5441e-2 | 1.5441e-2 |
| alpha, 10 steps | 2.6631e-4 | 2.6630e-4 | 2.6631e-4 |
| alpha, 300 + 300 | 6.9569e-6 | 6.6579e-6 | 6.6105e-6 |
| halves 24 × 18, 37 splats, 1 step | 5.5289e-2 | 5.5289e-2 | 5.5289e-2 |
| halves, 150 + 150 | 1.8243e-7 | 2.1724e-7 | 2.5062e-7 |

### Exported JSON benchmark

The 231 × 233 test photo uses 800 splats, 1,000 main steps, 1,000 refine
steps and seeds 0–5. Native results come from the saved `splats.json`.
For each browser fitter the benchmark calls the worker's `buildResult` and
the production `SplatExport.jsonPayload`, including RGB quantization and JSON
field rounding. The same CPU renderer decodes and scores each payload. With
six seeds the median is the mean of the third and fourth sorted losses.

| Fitter | Loss by seed 0–5 (×10⁻⁴) | Median loss |
| --- | --- | ---: |
| Native | 1.164, 1.239, 1.249, 1.162, 1.164, 1.250 | 1.202e-4 |
| WebGPU port | 1.178, 1.206, 1.192, 1.195, 1.156, 1.210 | 1.193e-4 |
| CPU port | 1.203, 1.175, 1.223, 1.188, 1.212, 1.225 | 1.208e-4 |
| Previous CPU port (`cb8c882`) | 1.188, 1.137, 1.213, 1.154, 1.236, 1.205 | 1.197e-4 |

Both current browser medians are within 1% of native on this photo. The previous
CPU row uses the same pixels, seeds, export pipeline and renderer. Medians use
full-precision scores before rounding for display.

Reproduce the comparison with the pinned native release binaries and the local
benchmark photo.

```sh
node scripts/splat-native-parity.cjs --stats reference/splat/upstream-source/input.png 800 1000 1000 0,1,2,3,4,5 --cpu --gpu
```

Run `node scripts/splat-native-parity.cjs --write` to regenerate the native
fixtures, `node tests/splat/parity/run_parity.js` to check CPU parity, and
`node tests/splat/run-browser.cjs` to check WebGPU parity and threaded CPU
fitting. Review regenerated measurements before accepting a reference update.

## Animations

GIF/video inputs default to Splat. Animation fits allow sizes below the still-image minimum and keep scale at 1 so each splat
fits the 8-field animation frame as kind 4; see `animation.md`. Frames warm
started from the previous frame run both phases without redistribution, so
splats keep their slots.

## Editor

The result canvas draws all splats once into a cached raster (WebGL2, one
instanced draw call) and redraws it only when the shapes change. Panning and
zooming copy that one image. The Border toggle strokes every outline as a
single path. Selection, hover, moving, resizing, layer steps, delete and undo
all work; the shape type of a splat cannot be changed.

## Output

- **JSON:** the usual site payload, plus `scale` and `is_background` on each
  element, plus upstream's `aspect_ratio`, `background` and `splats` (uv, y up,
  radians counter-clockwise, premultiplied colour). The file loads in mw_splat
  (`learn --reuse`) and in its `convert.nu` script, and can be pasted back into
  the site.
- **Lua:** same layout as the site's packed scripts. A transparent masked root
  holds a scaling canvas that is 900 units tall. The background (opaque images
  only) is image 100001. Each splat is image 106057 set to Stretch, with size,
  position, rotation, colour and local X/Y scale. Splats keep their fitted
  order. Positions and sizes use 0.1 units, rotation 0.1°, scale 0.001 and
  8-bit colour, packed with the site's Rice/LZ stream.

## Not covered

- In-game loading has not been checked with this exact script. The canvas and
  image settings follow mw_splat's own adapter.
- Focus detail is not offered for Splat. `createFitter` accepts per-pixel loss
  weights if it is added later.
