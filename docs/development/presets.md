# Fitting presets

The upload panel shows three presets: Primitives (the Primeval engine;
`primeval` in code, settings and exported JSON), Splat and Pixel-perfect.
Every other fitting control (method, counts, steps, detail, shapes,
enhancements, scale, opacity, PNG mode, origin) is under the collapsed
**Advanced options** section. Gaussian and Legacy are reachable only from the
Method select there.

## Automatic choice

Once every queued input has been counted (`worker-pixel.js`) and measured
(`js/auto-method.js`):

1. Pixel-perfect if every input needs fewer than `PixelPerfect.THRESHOLD`
   controls (GIF/APNG: average per frame).
2. Splat if any input is a GIF/APNG/video.
3. Splat if every still is transparent flat-colour art: at least 5% of the
   pixels transparent and at least 60% of the solid pixels flat (right and
   lower neighbours within 4 levels per channel), measured at 256 px.
4. Primitives otherwise.

Rule 3 comes from fitting 80 held-out images (`reference/splat-auto-choice/`,
both methods at 1,000 shapes and Detail 512, scored by RMSE and SSIM over
black and white). The 62 opaque images were close (median 1.0% lower RMSE
for Splat, 1 of 62 at least 10% lower); Primitives did better as edges and
texture increased (correlation -0.56 with the edge share), so image
complexity does not favour Splat. The rule picks Splat for 14 of the 80
images, all transparent flat-colour art: median 16% lower RMSE and equal
SSIM, with Primitives better on 1 of the 14. Settings at preset values
(2,000 shapes, Detail 1024) were not compared. Splat results have no GIA
export.

The chosen card shows **Auto**. Choosing a preset card or a method by hand
keeps it until the queue is emptied (Start, or removing the last image);
choices made before the first upload are kept too.

## Preset values

`FIT_PRESETS` and `ANIMATION_DEFAULTS` in `js/app.js`. They match the page defaults, so an automatic
switch to a method not yet used in the session lands on the preset values.

| Preset | Values |
| --- | --- |
| Primitives | Maximum Detail (Turbo selectable on the card row), Detail 1024 (512 for GIF/video), Mixed, Focus detail on, Upscale off, no experimental options, 2,000 shapes (1,000 for GIF/video), scale 1, Opacity 100%, no custom background |
| Splat | 3,000 steps, Detail 1024 (512 for GIF/video), 2,000 splats (1,000 for GIF/video), scale 1 |
| Pixel-perfect | scale 1 |

Detail caps the longer side of the working image; smaller sources are not
upscaled. PNG mode follows the queue's transparency, as on upload. Clicking a preset
card, including the current one, applies all of its values. Shared values are
still remembered per method when switching methods (`METHOD_FIELDS`).
Advanced options shows **Custom** when the settings differ from the active
preset, or when the method is Gaussian or Legacy.

## Shape count

While Primitives is selected, a row below the preset cards picks
Optimization: Maximum Detail (default) or Turbo. It mirrors the Optimization
select under Advanced options; applying the preset again keeps the chosen
optimization, and it does not mark the settings Custom.

Below that, 100 / 200 / 400 / 1000 / 2000 set the shape count
(hidden for Pixel-perfect, which has no count). The chosen count replaces the
preset's count, so it is kept when the preset or method changes, including an
automatic change, and does not mark the settings Custom. Typing or dragging a
count under Advanced options clears it, and the presets' own counts apply again.
