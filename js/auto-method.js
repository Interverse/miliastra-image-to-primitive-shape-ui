/* Automatic Splat choice for still images. On 80 held-out images fitted at
 * equal counts, Splat had clearly lower error than Primitives only on
 * transparent, mostly flat-colour images (logos, clip-art). Opaque photos were
 * close, and detailed photos favoured Primitives, so they stay on Primitives.
 * See docs/development/presets.md and reference/splat-auto-choice/. */
(function (root) {
  "use strict";
  // Measured on the image scaled to at most SIZE px on the long side.
  const SIZE = 256, TRANSPARENT = 0.05, FLAT = 0.6, FLAT_STEP = 4;

  /* transparent: share of pixels with alpha below 128.
   * flat: share of solid pixels whose right and lower neighbours differ by at
   * most FLAT_STEP in every channel (flat colour rather than shading/texture). */
  function measure(rgba, width, height) {
    const n = width * height;
    let solid = 0, pairs = 0, flat = 0;
    for (let i = 0; i < n; i++) if (rgba[i * 4 + 3] >= 128) solid++;
    for (let y = 0; y + 1 < height; y++) for (let x = 0; x + 1 < width; x++) {
      const i = y * width + x, r = i + 1, d = i + width;
      if (rgba[i * 4 + 3] < 128 || rgba[r * 4 + 3] < 128 || rgba[d * 4 + 3] < 128) continue;
      pairs++;
      let step = 0;
      for (let c = 0; c < 3; c++) step = Math.max(step, Math.abs(rgba[i * 4 + c] - rgba[r * 4 + c]), Math.abs(rgba[i * 4 + c] - rgba[d * 4 + c]));
      if (step <= FLAT_STEP) flat++;
    }
    return { transparent: n ? 1 - solid / n : 0, flat: pairs ? flat / pairs : 0 };
  }

  const prefersSplat = (m) => m.transparent >= TRANSPARENT && m.flat >= FLAT;

  async function measureFile(file) {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, SIZE / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale)), h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0, w, h);
      return measure(ctx.getImageData(0, 0, w, h).data, w, h);
    } finally { bitmap.close?.(); }
  }

  root.AutoMethod = { SIZE, TRANSPARENT, FLAT, measure, prefersSplat, measureFile };
})(typeof self !== "undefined" ? self : globalThis);
