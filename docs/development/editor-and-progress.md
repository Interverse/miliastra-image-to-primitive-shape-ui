# Editing, Lua templates and live previews

Selecting a primitive shows a rotated bounding box, four free-scale corner handles,
a side handle for each local X/Y axis,
a rotation handle above the box and a move handle at its center. Body dragging
retains multi-selection movement. Transform gestures create one undo entry and
invalidate native PNG/SVG caches; undo can restore the original native export.
Middle-button dragging pans without selecting or moving objects. The shape
selector changes the selected primitive between ellipse, rectangle and triangle,
preserving its bounding size, center, rotation, color and opacity. Shape changes
update export asset references and Lua template fields. Existing property controls remain available. Background controls are not editable
with gizmos. Pinching cancels the active transform gesture and navigates the view.

Clicking again where the selected primitive is selects the next primitive below
it under the pointer, cycling back to the topmost, so covered primitives stay
selectable. Hover highlights the primitive a click would select. Pressing on any
selected primitive under the pointer drags it, even when others cover it.
Ctrl/Shift-click still toggles the topmost primitive. The canvas is positioned
out of flow and sized from its wrapper; otherwise narrow layouts grew it by the
wrapper padding on every render.

A floating pill under the selected primitive (above it near the canvas edge)
shows its layer (for example 3/40) with Up and Down buttons; Ctrl+] and Ctrl+[
do the same. A step moves each selected primitive past the next primitive that
overlaps it (`stepSelection` in `js/app.js`), so every step changes the picture;
primitives in between that do not touch it keep their order. A button is disabled
when no overlapping primitive is left in that direction. Overlap is tested on a
24x24 grid of points inside each shape. Each step is one undo entry.

The "Fitted result" and "Original" thumbnails under the canvas are a toggle that
switches the main canvas, keeping zoom and pan for comparison. The active view is
highlighted, and the canvas is outlined while the original is shown. The Original
view is screen-only: nothing is pickable, gizmos are hidden, and exports always
draw the fitted result. The "Fitted result" thumbnail shows the native render
until the shapes are edited, then a clean vector drawing of the current shapes (no
selection, origin, mask or underlay), refreshed 250 ms after each edit, drag or
undo; undoing back to the original shows the native render again.

The full selection-box edges are draggable, not just their midpoint dots.
Left/right resize only local X; top/bottom resize only local Y, anchored at the
opposite edge. `js/gizmo-resize.js` owns rotated-edge hit testing and anchored
resize math. The visual box has a minimum screen size for thin primitives;
their actual dimensions are not inflated. Gizmo drawing and hit testing use
the same CSS-pixel scale, including high-DPI screens.

The result canvas always draws the shapes as Canvas 2D vectors at the current
zoom and device pixel ratio, for every engine, so they stay sharp at any zoom and
edits show immediately. No native bitmap is resized for display; at fit scale the
vector view differs from the native PNG only in edge antialiasing (mean 0.6/255
on a 150-shape Turbo result). Gizmos remain a screen-only overlay.

Primeval exports still use the native WASM rasterizer. Edited PNG/SVG exports
render on demand through `worker-native-render.js`; `native-edit.js` retains
untouched native geometry and reconstructs edited asset geometry in the original
working coordinates. Undo restores the original cached PNG/SVG.

Lua export uses one required Image Control Template index for all shapes, including
background controls. Each instance calls SetImage with StaticReference: circle
100002, rectangle 100001, triangle 100003, or Gaussian 106057. Gaussian instances
use Basic image mode; solid shapes use Stretch. The index is remembered locally
and shared with batch ZIP export; no per-family prompts are needed.

The generation preview above the queue follows the highlighted job card. Click
any job card, or focus it and press Enter/Space, to switch it; action buttons keep
their original behavior. There is no preview dropdown.

Primeval/Turbo stream each committed shape into an SVG layer cache on the main
thread. Browser rendering is coalesced to animation frames, without delaying
fitting. Checkpoint snapshots reconcile earlier changes; refinement sends layer
replacements plus actual completed-work counters. The final preview uses final
fitted pixels. Gaussian, Legacy and Outline retain their
existing raster/contour progress previews.

The opaque RGB reference used internally for transparent inputs sends progress
counts but no drawing or background. Only alpha-aware states are previewed over
a checkerboard; original alpha is never reapplied to a fitted image. Initial
transparent reference work may therefore show no image until RGBA fitting starts.

Preview notifications are throttled independently of fitting effort; no requested
steps or shapes are skipped. Renderer/binding changes require rebuilding both
browser WASM variants. Native SVG serialization does not change RNG/search.

Browser checks cover transform edits/undo, per-family Lua routing, intermediate
preview arrival, native output parity and desktop/narrow layouts. Keep unit,
alpha, Turbo, hosting and project-subpath deployment checks when changing this.

The lower-effort optimization is labeled Draft (stored profile `fastest`). A local
400-triangle, 128px VoxEdit comparison took 2.61s for Draft and 5.44s for Turbo;
PSNR was 28.09 versus 29.08 dB. This is a single diagnostic run, not a universal
speed claim, but establishes a useful speed/quality tradeoff for keeping Draft.

## Whole-job progress bars

Each job card, the Generation preview bar and the overall bar show one
continuous 0-100% range per image, from start to finish (`js/job-progress.js`).
The phase name stays in the status text; the bar never restarts or goes back.

A job is a list of stages: decode, Focus detail (only when the automatic map is
not cached), worker start, Upscale (tile counts), fitting, then finishing
(native export and conversion after the last progress message). The fitting
stage is split into the segments the worker stream shows: a new segment starts
when the stream switches between search steps and refinement counters, when a
refinement total changes, or when a counter falls back. Primeval Turbo is
search plus three refinement passes; Maximum Detail transparent is reference
search, its refinement, foundation, refinement and recycling; Maximum Detail
Mixed is three candidate fits plus retyping. GIF/APNG/video jobs report frames
done out of the frame count. In temporal Primeval animations a keyframe's full
fit counts through the same search and refinement segments, a warm refine or
repair moves the frame to half, and a frame counts as complete only once it is
stored (before, a frame counted as done when its search ended, so the bar sat
near 100% while the last refinements ran).

Stage weights are expected milliseconds: fit work units (count x working
megapixels, or steps for Splat/Gaussian, frames for animations) times a
per-mode rate, and fixed-plus-per-megapixel times for the other stages. The
defaults and segment shares were measured on a 16-thread desktop (1080x540
source, Chrome): for example Turbo Mixed 2,000 at 1024 px took 242 s, 43%
search and 34%/3%/20% for the three refinement passes; Maximum Detail Triangle
500 at 512 px was 90% search. A segment's step fraction maps to time through
`ln(1+kx)/ln(1+k)`, because early Turbo steps are slower. After every completed
job the browser stores the measured rate, stage times, segment shares and
curves for that mode and shape family (localStorage
`job-progress-calibration-v1`), so later runs on the same machine track elapsed
time more closely. Paused, cancelled and failed runs are not learned from.

A stage with counters that runs more than 25% off its estimate (for example
Upscale, about 115 s per source megapixel on one thread) is re-weighted from its
own measured rate.

Between messages the bar advances at the measured rate of the current stage,
easing toward the next expected report (one frame, or 2% of the stage). Stages
without counters advance by expected time and slow down near their estimate.
Re-estimates (image size after decode, frame count) keep the bar where it is
and spread the rest over the remaining range. The displayed value glides to
the target over about 0.4 s and is held below 100% until the job is done. The
remaining time is shown after 3 s, from the pace so far, smoothed over a few
seconds. A failed job counts as finished in the overall bar; cancelled jobs are
left out. Progress display never changes fitting steps, counts or output.

`tests/primeval/run-job-progress.cjs` replays the measured streams for every
method and checks the bar never goes back, does not jump or stall, finishes at
100% and gets closer to elapsed time after calibration.
