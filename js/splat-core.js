/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * You can obtain one at https://mozilla.org/MPL/2.0/ (also LICENSES/mw_splat-MPL-2.0.txt).
 * Based on mw_splat by Golden_Water, commit 0354838. */
/*
 * splat-core.js — Splat fitting and rendering.
 *
 * Browser port of mw_splat by Golden_Water
 * (https://github.com/BillGoldenWater/mw_splat, MPL-2.0; see
 * LICENSES/MPL-2.0.txt). The kernel, initializer, loss, Adam update and
 * redistribution follow the upstream WGSL/Rust code. The GPU tile binning is
 * replaced by a per-splat bounding box walk, which gives the same result.
 *
 * Each splat is a soft rectangle: a solid core with a ramp around it. The ramp
 * is capped at 64 units of a 900-unit-tall canvas, which matches how the game
 * stretches image 106057 with fixed-size soft corners. Like upstream, the
 * kernel is sampled two texels (of 256) off centre, as the game's texture is,
 * and is zero outside the rectangle.
 *
 * Internal coordinates are image pixels with y pointing down. Exported JSON
 * uses the upstream layout (uv, y up, radians counter-clockwise).
 */
"use strict";

const SplatCore = (() => {
  const REF_HEIGHT = 900, RAMP_CAP = 64;
  const ASSET = 106057, BACKGROUND_ASSET = 100001;
  const STRIDE = 11; // x, y, w, h, rot, r, g, b, a, sx, sy (colour premultiplied)
  const LOGIT_EPS = 1e-4, LN_SIZE_MAX = Math.log(20000);
  const BETA1 = 0.5, BETA2 = 0.95, ADAM_EPS = 1e-8;
  // Upstream defaults, tuned for 2,000 steps redistributing every 50.
  const LR = { position: 0.15, size: 0.005, rotation: 0.01, color: 0.24, alpha: 0.24, scale: 0.03 };
  // Fitting: a main phase with redistribution, then a refine phase of the
  // same length whose learning rate is cosine-annealed down to 0.1.
  const REDISTRIBUTE_EVERY = 50, REFINE_LR = 0.1;
  // Texture offset in kernel units, in the y-down local frame (upstream:
  // vec2(1/256, -1/256) twice, with y up).
  const TEXEL = 2 / 256;
  const INVERSE_CDF_SIZE = 1 << 14, BINS = 512;
  const LOSS_WEIGHT_GAMMA = 1.4;

  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
  const rampCap = (height) => Math.fround(Math.fround(RAMP_CAP * height) / REF_HEIGHT); // f32, as upstream

  const f32 = Math.fround;
  const seed64 = (seed) => BigInt.asUintN(64, BigInt(Math.trunc(Number(seed) || 0)));

  /* ── random numbers: upstream's rand 0.10 StdRng (ChaCha12), seeded by
   * rand_core's seed_from_u64 (PCG32 key expansion). range(n) and f32()
   * follow rand's u32 range sampler and its 24-bit float conversion, so the
   * blue-noise start matches native mw_splat bit for bit. `key` (eight u32
   * words) bypasses seeding for the test vector. ── */
  function stdRng(seed, key) {
    const input = new Uint32Array(16), x = new Uint32Array(16), out = new Uint32Array(16);
    input.set([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
    if (key) input.set(key, 4);
    else {
      let state = seed64(seed);
      for (let i = 0; i < 8; i++) {
        state = BigInt.asUintN(64, state * 0x5851f42d4c957f2dn + 0xa17654e46fbe17f3n);
        const xs = Number(BigInt.asUintN(32, ((state >> 18n) ^ state) >> 27n)), rot = Number(state >> 59n);
        input[4 + i] = (xs >>> rot) | (xs << ((32 - rot) & 31));
      }
    }
    const rotl = (v, s) => (v << s) | (v >>> (32 - s));
    function quarter(a, b, c, d) {
      x[a] += x[b]; x[d] = rotl(x[d] ^ x[a], 16);
      x[c] += x[d]; x[b] = rotl(x[b] ^ x[c], 12);
      x[a] += x[b]; x[d] = rotl(x[d] ^ x[a], 8);
      x[c] += x[d]; x[b] = rotl(x[b] ^ x[c], 7);
    }
    let index = 16;
    function next() {
      if (index >= 16) {
        x.set(input);
        for (let r = 0; r < 6; r++) {
          quarter(0, 4, 8, 12); quarter(1, 5, 9, 13); quarter(2, 6, 10, 14); quarter(3, 7, 11, 15);
          quarter(0, 5, 10, 15); quarter(1, 6, 11, 12); quarter(2, 7, 8, 13); quarter(3, 4, 9, 14);
        }
        for (let i = 0; i < 16; i++) out[i] = x[i] + input[i];
        if (++input[12] === 0) input[13]++;
        index = 0;
      }
      return out[index++];
    }
    // High and low 32 bits of a 32 × 32-bit product.
    function wmul(a, b) {
      const al = a & 0xffff, ah = a >>> 16, bl = b & 0xffff, bh = b >>> 16;
      const ll = al * bl, lh = al * bh, hl = ah * bl, mid = (ll >>> 16) + (lh & 0xffff) + (hl & 0xffff);
      return [ah * bh + (lh >>> 16) + (hl >>> 16) + Math.floor(mid / 65536), (((mid & 0xffff) << 16) | (ll & 0xffff)) >>> 0];
    }
    return {
      next,
      f32: () => (next() >>> 8) / 16777216,
      range(n) { // random_range(0..n) for n ≤ 2^32
        let [hi, lo] = wmul(next(), n);
        if (lo > ((-n) >>> 0)) { if (lo + wmul(next(), n)[0] > 0xffffffff) hi++; }
        return hi;
      },
    };
  }
  function hash(a, b) {
    let h = (Math.imul(a >>> 0, 747796405) ^ Math.imul((b + 1) >>> 0, 2891336453)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 2246822519) >>> 0;
    h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0;
    return ((h ^ (h >>> 16)) & 0xffffff) / 16777216;
  }

  /* ── per-splat cache ──
   * 0 sin, 1 cos, 2 coreX, 3 coreY, 4 1/rampX, 5 1/rampY, 6 half extent X,
   * 7 half extent Y, 8 x0, 9 x1, 10 y0, 11 y1 (pixel bounding box). */
  const CACHE = 12;
  function fillCache(p, n, width, height, cap, cache) {
    for (let i = 0; i < n; i++) {
      const k = i * STRIDE, o = i * CACHE;
      const s = Math.sin(p[k + 4]), c = Math.cos(p[k + 4]);
      const halfX = p[k + 2] * 0.5, halfY = p[k + 3] * 0.5, sx = p[k + 9], sy = p[k + 10];
      const rampX = Math.min(halfX, cap) * sx, rampY = Math.min(halfY, cap) * sy;
      const hx = halfX * sx, hy = halfY * sy;
      cache[o] = s; cache[o + 1] = c;
      cache[o + 2] = hx - rampX; cache[o + 3] = hy - rampY;
      cache[o + 4] = 1 / Math.max(rampX, 1e-6); cache[o + 5] = 1 / Math.max(rampY, 1e-6);
      cache[o + 6] = hx; cache[o + 7] = hy;
      const ax = Math.abs(c) * hx + Math.abs(s) * hy, ay = Math.abs(s) * hx + Math.abs(c) * hy;
      const x0 = Math.max(0, Math.floor(p[k] - ax)), x1 = Math.min(width, Math.ceil(p[k] + ax));
      const y0 = Math.max(0, Math.floor(p[k + 1] - ay)), y1 = Math.min(height, Math.ceil(p[k + 1] + ay));
      const valid = x0 < x1 && y0 < y1; // false for NaN as well
      cache[o + 8] = valid ? x0 : 0; cache[o + 9] = valid ? x1 : 0;
      cache[o + 10] = valid ? y0 : 0; cache[o + 11] = valid ? y1 : 0;
    }
  }

  /* Pixel columns [SPAN[0], SPAN[1]) whose centres on row offset `dy` fall
   * inside the rotated rectangle. Outside it the kernel is zero, so skipping
   * them changes nothing; it only avoids empty bounding-box corners. */
  const SPAN = new Float64Array(2);
  function rowSpan(cx, dy, c, s, hx, hy, x0, x1) {
    let lo = -Infinity, hi = Infinity;
    if (Math.abs(c) > 1e-9) {
      const a = (-hx - s * dy) / c, b = (hx - s * dy) / c;
      lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
    } else if (Math.abs(s * dy) > hx) { SPAN[0] = SPAN[1] = 0; return; }
    if (Math.abs(s) > 1e-9) {
      const a = (c * dy - hy) / s, b = (c * dy + hy) / s;
      lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
    } else if (Math.abs(c * dy) > hy) { SPAN[0] = SPAN[1] = 0; return; }
    SPAN[0] = Math.max(x0, Math.ceil(cx + lo - 0.5 - 1e-7));
    SPAN[1] = Math.min(x1, Math.floor(cx + hi - 0.5 + 1e-7) + 1);
  }

  /* Composites splats in order over the background for rows [y0, y1).
   * Writes premultiplied RGBA and log transmittance into band-local arrays.
   * `ty` is the texture offset along local y: TEXEL in the site frame (y
   * down), -TEXEL in upstream's frame (y up). */
  function forwardRows(p, n, cache, width, y0, y1, background, pixels, trans, ty) {
    const M = (y1 - y0) * width;
    const br = background[0], bg = background[1], bb = background[2], ba = background[3];
    for (let q = 0; q < M; q++) { const o = q * 4; pixels[o] = br; pixels[o + 1] = bg; pixels[o + 2] = bb; pixels[o + 3] = ba; trans[q] = 0; }
    for (let i = 0; i < n; i++) {
      const o = i * CACHE, x0 = cache[o + 8], x1 = cache[o + 9];
      const ya = Math.max(cache[o + 10], y0), yb = Math.min(cache[o + 11], y1);
      if (x0 >= x1 || ya >= yb) continue;
      const k = i * STRIDE, cx = p[k], cy = p[k + 1], s = cache[o], c = cache[o + 1];
      const coreX = cache[o + 2], coreY = cache[o + 3], irx = cache[o + 4], iry = cache[o + 5];
      const hx = cache[o + 6], hy = cache[o + 7];
      const cr = p[k + 5], cg = p[k + 6], cb = p[k + 7], ca = p[k + 8];
      for (let y = ya; y < yb; y++) {
        const dy = y + 0.5 - cy;
        rowSpan(cx, dy, c, s, hx, hy, x0, x1);
        const xa = SPAN[0], xb = SPAN[1], row = (y - y0) * width;
        for (let x = xa; x < xb; x++) {
          const dx = x + 0.5 - cx, u = c * dx + s * dy, v = c * dy - s * dx;
          if (Math.abs(u) > hx || Math.abs(v) > hy) continue;
          const ex = Math.abs(u) - coreX, ey = Math.abs(v) - coreY;
          const qx = (ex > 0 ? (u < 0 ? -ex : ex) * irx : 0) - TEXEL, qy = (ey > 0 ? (v < 0 ? -ey : ey) * iry : 0) - ty;
          const d2 = qx * qx + qy * qy;
          if (d2 >= 1) continue;
          const t = 1 - Math.sqrt(d2), kern = t * (0.5 + t * (1.5 - t));
          const inv = 1 - kern * ca, q = row + x, at = q * 4;
          pixels[at] = pixels[at] * inv + cr * kern;
          pixels[at + 1] = pixels[at + 1] * inv + cg * kern;
          pixels[at + 2] = pixels[at + 2] * inv + cb * kern;
          pixels[at + 3] = pixels[at + 3] * inv + ca * kern;
          trans[q] += Math.log(Math.max(inv, 1e-30));
        }
      }
    }
  }

  /* Composites splats in order over the background. Returns premultiplied
   * RGBA and transmittance, both row-major with y down (for the site frame). */
  function render(p, n, width, height, background, cap, out, ty = TEXEL) {
    const N = width * height;
    const pixels = out && out.pixels && out.pixels.length === N * 4 ? out.pixels : new Float64Array(N * 4);
    const trans = out && out.trans && out.trans.length === N ? out.trans : new Float64Array(N);
    const cache = out && out.cache && out.cache.length >= n * CACHE ? out.cache : new Float64Array(Math.max(1, n) * CACHE);
    fillCache(p, n, width, height, cap, cache);
    forwardRows(p, n, cache, width, 0, height, background, pixels, trans, ty);
    for (let q = 0; q < N; q++) trans[q] = Math.exp(trans[q]);
    return { pixels, trans, cache };
  }

  /* Premultiplied float RGBA → straight 8-bit RGBA. */
  function toRGBA8(pixels, width, height) {
    const out = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < out.length; i += 4) {
      const a = pixels[i + 3];
      out[i] = a > 1e-8 ? pixels[i] / a * 255 : 0;
      out[i + 1] = a > 1e-8 ? pixels[i + 1] / a * 255 : 0;
      out[i + 2] = a > 1e-8 ? pixels[i + 2] / a * 255 : 0;
      out[i + 3] = a * 255;
    }
    return out;
  }

  /* 8-bit straight RGBA → premultiplied float RGBA, rounded like upstream's
   * f32 image load (v / 255, then rgb × a). */
  function premultiply(rgba) {
    const out = new Float64Array(rgba.length);
    for (let i = 0; i < rgba.length; i += 4) {
      const a = f32(rgba[i + 3] / 255);
      out[i] = f32(f32(rgba[i] / 255) * a); out[i + 1] = f32(f32(rgba[i + 1] / 255) * a); out[i + 2] = f32(f32(rgba[i + 2] / 255) * a); out[i + 3] = a;
    }
    return out;
  }

  /* Upstream fits in its GPU frame: rows bottom to top (y up), rotation
   * counter-clockwise. Both fitters work in that frame, so tiles, gradient
   * blocks and redistribution cells line up with native mw_splat; params and
   * images outside the fitters stay y down. Both conversions are their own
   * inverse and exact. */
  function flipRows(src, width, height, channels) {
    const out = new Float64Array(src.length), row = width * channels;
    for (let y = 0; y < height; y++) out.set(src.subarray((height - 1 - y) * row, (height - y) * row), y * row);
    return out;
  }
  function flipParams(src, n, height, out) {
    for (let i = 0; i < n; i++) {
      const k = i * STRIDE;
      for (let j = 0; j < STRIDE; j++) out[k + j] = src[k + j];
      out[k + 1] = height - src[k + 1]; out[k + 4] = -src[k + 4];
    }
    return out;
  }

  /* Box-filter downsample of premultiplied float RGBA. */
  function downsample(src, width, height, fw, fh) {
    if (fw === width && fh === height) return src.slice();
    const out = new Float64Array(fw * fh * 4), sx = width / fw, sy = height / fh;
    for (let y = 0; y < fh; y++) {
      const ya = y * sy, yb = (y + 1) * sy;
      for (let x = 0; x < fw; x++) {
        const xa = x * sx, xb = (x + 1) * sx;
        let r = 0, g = 0, b = 0, a = 0, wsum = 0;
        for (let yy = Math.floor(ya); yy < Math.min(height, Math.ceil(yb)); yy++) {
          const wy = Math.min(yb, yy + 1) - Math.max(ya, yy);
          if (wy <= 0) continue;
          for (let xx = Math.floor(xa); xx < Math.min(width, Math.ceil(xb)); xx++) {
            const wx = Math.min(xb, xx + 1) - Math.max(xa, xx);
            if (wx <= 0) continue;
            const w = wx * wy, i = (yy * width + xx) * 4;
            r += src[i] * w; g += src[i + 1] * w; b += src[i + 2] * w; a += src[i + 3] * w; wsum += w;
          }
        }
        const o = (y * fw + x) * 4, inv = wsum > 0 ? 1 / wsum : 0;
        out[o] = r * inv; out[o + 1] = g * inv; out[o + 2] = b * inv; out[o + 3] = wsum > 0 ? a / wsum : 0;
      }
    }
    return out;
  }

  /* ── initialization (upstream init.rs) ──
   * Mirrors upstream's f32 arithmetic (Math.fround) and its f64 sums, so the
   * starting splats equal native mw_splat's for the same image and seed. */
  const MS_BANDWIDTH = f32(0.1), MS_EPS = f32(0.01), MS_MAX_ITERS = 64, MS_MAX_SAMPLES = 4096;
  const FEATHER = 0.5, CANDIDATES = 24, NO_GEN_ALPHA = f32(0.01);

  function cellOf(c, inv, g) {
    const f = (v) => clamp(Math.floor(f32(v * inv)), 0, g - 1);
    return [f(c[0]), f(c[1]), f(c[2])];
  }
  const dist2 = (a, b) => {
    const d0 = f32(a[0] - b[0]), d1 = f32(a[1] - b[1]), d2 = f32(a[2] - b[2]);
    return f32(f32(f32(d0 * d0) + f32(d1 * d1)) + f32(d2 * d2));
  };

  // petgraph's UnionFind (union by rank, path halving), whose roots decide
  // which of two equally large colour clusters becomes the background.
  function unionFind(n) {
    const parent = Array.from({ length: n }, (_, i) => i), rank = new Uint8Array(n);
    const findMut = (x) => {
      let up = parent[x];
      while (up !== x) { const grand = parent[up]; parent[x] = grand; x = up; up = grand; }
      return x;
    };
    return {
      find(x) { while (parent[x] !== x) x = parent[x]; return x; },
      union(x, y) {
        if (x === y) return;
        const a = findMut(x), b = findMut(y);
        if (a === b) return;
        if (rank[a] < rank[b]) parent[a] = b;
        else if (rank[a] > rank[b]) parent[b] = a;
        else { parent[b] = a; rank[a]++; }
      },
    };
  }

  function meanShiftBackground(img, width, height) {
    const stride = Math.max(1, Math.ceil(f32(Math.sqrt(f32(f32(width * height) / MS_MAX_SAMPLES)))));
    const samples = [];
    for (let y = 0; y < height; y += stride) for (let x = 0; x < width; x += stride) {
      const i = (y * width + x) * 4; samples.push([img[i], img[i + 1], img[i + 2]]);
    }
    const inv = f32(1 / MS_BANDWIDTH), g = Math.max(1, Math.ceil(inv)) + 1;
    const grid = Array.from({ length: g * g * g }, () => []);
    samples.forEach((c, i) => { const [a, b, d] = cellOf(c, inv, g); grid[(a * g + b) * g + d].push(i); });
    const h2 = f32(MS_BANDWIDTH * MS_BANDWIDTH), eps2 = f32(MS_EPS * MS_EPS);
    const modes = samples.map((start) => {
      let x = start;
      for (let it = 0; it < MS_MAX_ITERS; it++) {
        let sx = 0, sy = 0, sz = 0, count = 0;
        const [a, b, d] = cellOf(x, inv, g);
        for (let da = Math.max(0, a - 1); da <= Math.min(g - 1, a + 1); da++)
          for (let db = Math.max(0, b - 1); db <= Math.min(g - 1, b + 1); db++)
            for (let dc = Math.max(0, d - 1); dc <= Math.min(g - 1, d + 1); dc++)
              for (const j of grid[(da * g + db) * g + dc]) {
                const q = samples[j];
                if (dist2(x, q) <= h2) { sx += q[0]; sy += q[1]; sz += q[2]; count++; }
              }
        if (!count) break;
        const m = [f32(sx / count), f32(sy / count), f32(sz / count)];
        if (dist2(x, m) <= eps2) return m;
        x = m;
      }
      return x;
    });
    // Merge nearby modes and average the samples of the largest cluster
    // (the last one of equal size, as Rust's max_by_key picks).
    const n = modes.length, merge = f32(MS_BANDWIDTH * 0.5), minv = f32(1 / Math.max(merge, f32(1e-4)));
    const mg = Math.max(1, Math.ceil(minv)) + 1, r2 = f32(merge * merge);
    const mgrid = Array.from({ length: mg * mg * mg }, () => []);
    modes.forEach((m, i) => { const [a, b, d] = cellOf(m, minv, mg); mgrid[(a * mg + b) * mg + d].push(i); });
    const dsu = unionFind(n);
    modes.forEach((m, i) => {
      const [a, b, d] = cellOf(m, minv, mg);
      for (let da = Math.max(0, a - 1); da <= Math.min(mg - 1, a + 1); da++)
        for (let db = Math.max(0, b - 1); db <= Math.min(mg - 1, b + 1); db++)
          for (let dc = Math.max(0, d - 1); dc <= Math.min(mg - 1, d + 1); dc++)
            for (const j of mgrid[(da * mg + db) * mg + dc]) if (j > i && dist2(m, modes[j]) <= r2) dsu.union(i, j);
    });
    const roots = modes.map((_, i) => dsu.find(i)), size = new Uint32Array(n);
    for (const r of roots) size[r]++;
    let root = 0;
    for (let r = 0; r < n; r++) if (size[r] >= size[root]) root = r;
    const acc = [0, 0, 0]; let count = 0;
    for (let i = 0; i < n; i++) if (roots[i] === root) { acc[0] += samples[i][0]; acc[1] += samples[i][1]; acc[2] += samples[i][2]; count++; }
    const scale = 1 / Math.max(1, count);
    return acc.map((v) => f32(v * scale));
  }

  function backgroundColor(img, width, height) {
    for (let i = 3; i < img.length; i += 4) if (img[i] < 1) return [0, 0, 0, 0];
    const [r, g, b] = meanShiftBackground(img, width, height);
    return [r, g, b, 1];
  }

  function blueNoise(img, width, height, n, random) {
    const allowed = [];
    for (let q = 0; q < width * height; q++) if (img[q * 4 + 3] >= NO_GEN_ALPHA) allowed.push(q);
    if (!allowed.length) for (let q = 0; q < width * height; q++) allowed.push(q);
    const cell = f32(Math.max(f32(Math.sqrt(f32(f32(width * height) / Math.max(1, n)))), 1) * 0.5);
    const gw = Math.ceil(f32(width / cell)) + 1, gh = Math.ceil(f32(height / cell)) + 1;
    const grid = Array.from({ length: gw * gh }, () => []);
    const points = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      let bx = 0, by = 0, bestDist = -1;
      for (let c = 0; c < CANDIDATES; c++) {
        const idx = allowed[random.range(allowed.length)];
        const px = f32(idx % width + random.f32()), py = f32(Math.floor(idx / width) + random.f32());
        const cx = Math.floor(f32(px / cell)), cy = Math.floor(f32(py / cell));
        let dist = Infinity;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const gx = cx + dx, gy = cy + dy;
          if (gx < 0 || gy < 0 || gx >= gw || gy >= gh) continue;
          for (const q of grid[gx + gy * gw]) {
            const ex = f32(q[0] - px), ey = f32(q[1] - py);
            dist = Math.min(dist, f32(f32(ex * ex) + f32(ey * ey)));
          }
        }
        if (dist > bestDist) { bestDist = dist; bx = px; by = py; }
      }
      grid[Math.floor(f32(bx / cell)) + Math.floor(f32(by / cell)) * gw].push([bx, by]);
      points[i * 2] = bx; points[i * 2 + 1] = by;
    }
    return points;
  }

  function featherMean(img, width, height, cx, cy, hs) {
    const ramp = Math.max(f32(f32(2 * FEATHER) * hs), f32(1e-9)), rad = Math.ceil(hs);
    const ix = Math.round(cx), iy = Math.round(cy);
    const x0 = Math.max(0, ix - rad), x1 = Math.min(width, ix + rad + 1);
    const y0 = Math.max(0, iy - rad), y1 = Math.min(height, iy + rad + 1);
    const ss = (t) => { t = clamp(t, 0, 1); return f32(f32(t * t) * f32(3 - f32(2 * t))); };
    const tent = (d) => ss(f32(f32(hs - Math.abs(d)) / ramp));
    const acc = [0, 0, 0, 0]; let wsum = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const w = f32(tent(f32(f32(x + 0.5) - cx)) * tent(f32(f32(y + 0.5) - cy)));
      if (w <= 0) continue;
      const i = (y * width + x) * 4;
      acc[0] += w * img[i]; acc[1] += w * img[i + 1]; acc[2] += w * img[i + 2]; acc[3] += w * img[i + 3]; wsum += w;
    }
    const scale = 1 / wsum;
    return wsum <= 1e-12 ? [0, 0, 0, 0] : acc.map((v) => f32(v * scale));
  }

  /* Upstream init(): blue-noise centres, feathered mean colours and a
   * mean-shift background. Positions and sizes take the same f32 round trip
   * through uv space as upstream's splats.json and Learner::new. Returns
   * y-down params (STRIDE values per splat). `fixedScale` keeps scale 1 for
   * animation frames, which allows sizes below the ramp minimum. */
  function initialize(img, width, height, n, seed, fixedScale = false) {
    const size = f32(Math.max(f32(Math.sqrt(f32(f32(width * height) / Math.max(1, n)))), 1));
    const rawSize = fixedScale ? size : Math.max(size, f32(f32(2 * RAMP_CAP * height) / REF_HEIGHT));
    const scale = f32(size / rawSize), hs = f32(size * 0.5);
    const background = backgroundColor(img, width, height);
    const points = blueNoise(img, width, height, n, stdRng(seed));
    const w = f32(f32(rawSize / width) * width), h = f32(f32(rawSize / height) * height);
    const p = new Float64Array(n * STRIDE);
    for (let i = 0; i < n; i++) {
      const x = points[i * 2], y = points[i * 2 + 1], c = featherMean(img, width, height, x, y, hs), k = i * STRIDE;
      p[k] = f32(f32(x / width) * width); p[k + 1] = height - f32(f32(f32(height - y) / height) * height);
      p[k + 2] = w; p[k + 3] = h; p[k + 4] = 0;
      p[k + 5] = c[0]; p[k + 6] = c[1]; p[k + 7] = c[2]; p[k + 8] = c[3]; p[k + 9] = scale; p[k + 10] = scale;
    }
    return { params: p, background };
  }

  /* y-down params → upstream splats.json splats, rounded to f32 like
   * Learner::read_splats (pos / dims, y up, rotation counter-clockwise). */
  function paramsToIr(p, n, width, height) {
    const splats = [];
    for (let i = 0; i < n; i++) {
      const k = i * STRIDE;
      splats.push({
        pos: [f32(f32(p[k]) / width), f32(f32(height - p[k + 1]) / height)], size: [f32(f32(p[k + 2]) / width), f32(f32(p[k + 3]) / height)],
        rot: f32(-p[k + 4]), color: [f32(p[k + 5]), f32(p[k + 6]), f32(p[k + 7]), f32(p[k + 8])], scale: [f32(p[k + 9]), f32(p[k + 10])],
      });
    }
    return splats;
  }

  /* ── training (upstream learn.rs and shaders) ── */

  /* Upstream scheduler::default redistribution step for `iter` of `iters`
   * (f32, as the native scheduler computes it): cell size, move count,
   * moved splat size and the iteration-derived seed. */
  function redistribution(width, height, count, iter, iters, seed) {
    const spacing = f32(Math.sqrt(f32(f32(width * height) / Math.max(1, count)))), progress = f32(iter / iters);
    const cellSize = Math.floor(Math.max(f32(spacing * f32(2 ** f32(1 - f32(3 * progress)))), 1));
    const cells = Math.ceil(width / cellSize) * Math.ceil(height / cellSize);
    const moveCount = Math.floor(Math.max(f32(f32(0.25 * f32(2 ** f32(-3 * progress))) * f32(cells)), 1));
    const u64 = x => BigInt.asUintN(64, x);
    let x = seed64(seed) ^ u64(BigInt(iter) * 0x9e3779b97f4a7c15n);
    x = u64((x ^ (x >> 30n)) * 0xbf58476d1ce4e5b9n);
    x = u64((x ^ (x >> 27n)) * 0x94d049bb133111ebn);
    return [cellSize, moveCount, f32(spacing * f32(0.9)), Number(BigInt.asUintN(32, x ^ (x >> 31n)))];
  }

  function normalCdf(x) {
    const z = Math.abs(x) * Math.SQRT1_2, t = 1 / (1 + 0.3275911 * z);
    const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    return 0.5 * (1 + Math.sign(x) * (1 - poly * Math.exp(-z * z)));
  }
  const normalPdf = x => 0.3989422804 * Math.exp(-0.5 * x * x);
  function tailSlope(s, sigma) {
    if (sigma > 6) return normalPdf((s - 0.5) / sigma) / sigma;
    const a = -s / sigma, b = (1 - s) / sigma;
    const mass = normalCdf(b) - normalCdf(a), pa = normalPdf(a), pb = normalPdf(b);
    return (0.5 + 3 * s * (1 - s)) * mass + 3 * (1 - 2 * s) * sigma * (pa - pb)
      - 3 * sigma * sigma * (mass - b * pb + a * pa);
  }

  // Match the GPU binning pass: intersect the rectangle with a tile row.
  function tileColumns(xs, ys, y, width) {
    const top = Math.floor(y / 16) * 16, bottom = top + 16;
    let left = Infinity, right = -Infinity;
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      if (ys[i] >= top && ys[i] <= bottom) {
        left = Math.min(left, xs[i]); right = Math.max(right, xs[i]);
      }
      for (let edge = top; edge <= bottom; edge += 16) {
        if (edge <= Math.min(ys[i], ys[j]) || edge >= Math.max(ys[i], ys[j])) continue;
        const x = xs[i] + (xs[j] - xs[i]) * (edge - ys[i]) / (ys[j] - ys[i]);
        left = Math.min(left, x); right = Math.max(right, x);
      }
    }
    return [Math.max(0, Math.floor(left / 16) * 16), Math.min(width, Math.ceil(right / 16) * 16)];
  }

  /* Upstream's fixed-point gradient: each 2 × 2 pixel block adds
   * i32(round(sum × scale)) per parameter, scale = 2^28 × canvas area over
   * the splat's extent (learn.wesl grad_scales). Like WGSL, rounding is half
   * to even and the conversion saturates. Each block sum is rounded to f32
   * before scaling, as on the GPU; tracking native depends on it. */
  const GRAD_SCALE = 268435456;
  function gradFactors(p, k, area, out) {
    const ex = f32(p[k + 2] * p[k + 9]), ey = f32(p[k + 3] * p[k + 10]), a = f32(GRAD_SCALE * area);
    const lx = f32(a / Math.max(ex, f32(1e-6))), ly = f32(a / Math.max(ey, f32(1e-6))), quad = f32(a / Math.max(f32(ex * ey), f32(1e-6)));
    const wh = f32(p[k + 2] * p[k + 3]);
    out[0] = lx; out[1] = ly; out[2] = lx; out[3] = ly; out[4] = quad; out[5] = quad; out[6] = quad; out[7] = quad; out[8] = quad;
    out[9] = f32(a / Math.max(f32(wh * p[k + 10]), f32(1e-6))); out[10] = f32(a / Math.max(f32(wh * p[k + 9]), f32(1e-6)));
    return out;
  }
  function fixedPoint(v) {
    const r = (v + 6755399441055744) - 6755399441055744; // 1.5 × 2^52: rounds half to even
    return r > 2147483647 ? 2147483647 : r < -2147483648 ? -2147483648 : r === r ? r : 0;
  }

  // Native stores signed integer gradients in eight copies selected by tile.
  // Combine bands while they are still integers, then reduce copies in f32.
  const GRAD_COPIES = 8;
  function decodeGradients(p, area, copies, out) {
    const factors = new Float64Array(STRIDE);
    for (let k = 0; k < p.length; k += STRIDE) {
      gradFactors(p, k, area, factors);
      for (let j = 0; j < STRIDE; j++) {
        let sum = 0;
        for (let copy = 0; copy < GRAD_COPIES; copy++) {
          sum = f32(sum + f32(copies[k * GRAD_COPIES + copy * STRIDE + j]));
        }
        out[k + j] = f32(sum / factors[j]);
      }
    }
    return out;
  }

  /* One horizontal band of rows. pass() renders the band, measures its loss
   * and returns gradients for every splat from the pixels in the band. Bands
   * add their integer gradient copies before decoding. Bands that
   * start on even rows keep upstream's 2 × 2 gradient blocks whole. `target`
   * and `weights` cover the whole image. The band works in upstream's frame
   * (y up, texture offset -TEXEL along local y) unless `ty` says otherwise;
   * `quantize: false` skips the fixed-point rounding (tests only). */
  function createBand(target, width, height, weights, background, ty = -TEXEL, quantize = true) {
    let pixels = new Float64Array(0), trans = pixels, adjoint = pixels, comp = pixels, before = pixels;
    let cache = new Float64Array(0), grad = new Float64Array(0);
    const norm = 1 / (width * height * 6), area = width * height;
    let localCopies = new Int32Array(0);
    const tilesWide = Math.ceil(width / 16);
    const factor = new Float64Array(STRIDE);
    const SPANS = new Float64Array(4);

    function ensure(rows, n) {
      const M = rows * width;
      if (trans.length < M) {
        pixels = new Float64Array(M * 4); trans = new Float64Array(M); adjoint = new Float64Array(M * 4);
        comp = new Float64Array(M * 4); before = new Float64Array(M);
      }
      if (cache.length < n * CACHE) cache = new Float64Array(n * CACHE);
      if (grad.length !== n * STRIDE) grad = new Float64Array(n * STRIDE); else grad.fill(0);
    }

    function pass(p, n, cap, y0, y1, out, bandCopies) {
      ensure(y1 - y0, n);
      fillCache(p, n, width, height, cap, cache);
      forwardRows(p, n, cache, width, y0, y1, background, pixels, trans, ty);
      // Loss and its derivative per pixel (black and white backdrop terms).
      let loss = 0;
      const M = (y1 - y0) * width, base = y0 * width;
      for (let q = 0; q < M; q++) {
        const o = q * 4, t = (base + q) * 4, w = weights ? weights[base + q] : 1;
        const br = pixels[o] - target[t], bgg = pixels[o + 1] - target[t + 1], bb = pixels[o + 2] - target[t + 2];
        const da = target[t + 3] - pixels[o + 3];
        const wr = br + da, wg = bgg + da, wb = bb + da;
        loss += (br * br + bgg * bgg + bb * bb + wr * wr + wg * wg + wb * wb) * norm * w;
        const f = 2 * norm * w;
        adjoint[o] = (br + wr) * f; adjoint[o + 1] = (bgg + wg) * f; adjoint[o + 2] = (bb + wb) * f;
        adjoint[o + 3] = -f * (wr + wg + wb);
        comp[o] = background[0]; comp[o + 1] = background[1]; comp[o + 2] = background[2]; comp[o + 3] = background[3];
        before[q] = 0;
      }
      // Replay the composite in order and collect each splat's gradient.
      let copies = bandCopies;
      if (quantize) {
        if (!copies && localCopies.length !== p.length * GRAD_COPIES) localCopies = new Int32Array(p.length * GRAD_COPIES);
        copies = copies || localCopies;
        copies.fill(0);
      }
      const g = grad;
      for (let i = 0; i < n; i++) {
        const o = i * CACHE, x0 = cache[o + 8], x1 = cache[o + 9];
        const ya = Math.max(Math.floor(cache[o + 10] / 16) * 16, y0);
        const yb = Math.min(Math.ceil(cache[o + 11] / 16) * 16, y1);
        if (x0 >= x1 || ya >= yb) continue;
        const k = i * STRIDE, cx = p[k], cy = p[k + 1], s = cache[o], c = cache[o + 1];
        const coreX = cache[o + 2], coreY = cache[o + 3], irx = cache[o + 4], iry = cache[o + 5];
        const hx = cache[o + 6], hy = cache[o + 7];
        const halfX = p[k + 2] * 0.5, halfY = p[k + 3] * 0.5, sx = p[k + 9], sy = p[k + 10];
        const rampLenX = Math.min(halfX, cap), rampLenY = Math.min(halfY, cap);
        const limX = halfX < cap ? 1 : 0, limY = halfY < cap ? 1 : 0;
        const cr = p[k + 5], cg = p[k + 6], cb = p[k + 7], ca = p[k + 8];
        const ux = c * hx, uy = s * hx, vx = -s * hy, vy = c * hy;
        const xs = [cx - ux - vx, cx + ux - vx, cx + ux + vx, cx - ux + vx];
        const ys = [cy - uy - vy, cy + uy - vy, cy + uy + vy, cy - uy + vy];
        // Bound the training band along any local direction before scanning.
        const reach = TEXEL + 0.125 * Math.max(coreX * irx, coreY * iry, 1e-6 * irx, 1e-6 * iry);
        const reachX = hx + reach / irx, reachY = hy + reach / iry;
        if (quantize) gradFactors(p, k, area, factor);
        const F0 = quantize ? factor[0] : 1, F1 = quantize ? factor[1] : 1, F4 = quantize ? factor[4] : 1;
        const F9 = quantize ? factor[9] : 1, F10 = quantize ? factor[10] : 1;
        let t0 = 0, t1 = 0, t2 = 0, t3 = 0, t4 = 0, t5 = 0, t6 = 0, t7 = 0, t8 = 0, t9 = 0, t10 = 0;
        let xa = 0, xb = 0;
        // Upstream walks 2 × 2 blocks, pixels (x, y), (x+1, y), (x, y+1), (x+1, y+1),
        // and adds each block's sums as scaled integers.
        for (let by = ya - (ya & 1); by < yb; by += 2) {
          if (by <= ya || by % 16 === 0) [xa, xb] = tileColumns(xs, ys, Math.max(by, ya), width);
          for (let r = 0; r < 2; r++) {
            const y = by + r;
            if (y < ya || y >= yb) { SPANS[r * 2] = SPANS[r * 2 + 1] = 0; continue; }
            rowSpan(cx, y + 0.5 - cy, c, s, reachX, reachY, xa, xb);
            SPANS[r * 2] = SPAN[0]; SPANS[r * 2 + 1] = SPAN[1];
          }
          const a0s = SPANS[0], a0e = SPANS[1], a1s = SPANS[2], a1e = SPANS[3];
          const lo = Math.min(a0s < a0e ? a0s : Infinity, a1s < a1e ? a1s : Infinity);
          const hi = Math.max(a0s < a0e ? a0e : -Infinity, a1s < a1e ? a1e : -Infinity);
          if (!(lo < hi)) continue;
          for (let bx = lo - (lo & 1); bx < hi; bx += 2) {
            let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, b7 = 0, b8 = 0, b9 = 0, b10 = 0, any = false;
            for (let px = 0; px < 4; px++) {
              const x = bx + (px & 1), y = by + (px >> 1);
              if (px < 2 ? x < a0s || x >= a0e : x < a1s || x >= a1e) continue;
              const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
              const u = c * dx + s * dy, v = c * dy - s * dx;
              const ex0 = Math.abs(u) - coreX, ey0 = Math.abs(v) - coreY;
              const ex = ex0 > 0 ? ex0 : 0, ey = ey0 > 0 ? ey0 : 0;
              const su = u > 0 ? 1 : u < 0 ? -1 : 0, sv = v > 0 ? 1 : v < 0 ? -1 : 0;
              const qx = su * ex * irx - TEXEL, qy = sv * ey * iry - ty, d2 = qx * qx + qy * qy;
              const dist = Math.sqrt(d2), t = Math.max(0, 1 - dist);
              const inside = Math.abs(u) <= hx && Math.abs(v) <= hy;
              const kern = inside ? t * (0.5 + t * (1.5 - t)) : 0;
              let slope = 0;
              if ((ex > 0 || ey > 0) && dist > 1e-6) {
                if (dist < 1) slope = 0.5 + 3 * t * (1 - t);
                else {
                  const wx = qx * qx / d2, wy = qy * qy / d2;
                  const sigma = (0.125 / 3) * Math.max(wx * irx + wy * iry, 1e-6)
                    / Math.max(wx / Math.max(coreX, 1e-6) + wy / Math.max(coreY, 1e-6), 1e-6);
                  if (dist < 1 + 3 * sigma) slope = tailSlope(dist, sigma);
                }
              }
              if (!kern && !slope) continue;
              any = true;
              const q = (y - y0) * width + x, at = q * 4, inv = 1 - kern * ca;
              const logThrough = before[q] + Math.log(Math.max(inv, 1e-30));
              const after = Math.exp(trans[q] - logThrough);
              const a0 = adjoint[at] * after, a1 = adjoint[at + 1] * after, a2 = adjoint[at + 2] * after, a3 = adjoint[at + 3] * after;
              const c0 = comp[at], c1 = comp[at + 1], c2 = comp[at + 2], c3 = comp[at + 3];
              const dCov = a3 * (1 - c3) - (c0 * a0 + c1 * a1 + c2 * a2);
              b5 += a0 * kern; b6 += a1 * kern; b7 += a2 * kern; b8 += dCov * kern;
              if (slope) {
                // Kernel derivative per local axis; zero on an axis inside its core.
                const dKernel = a0 * cr + a1 * cg + a2 * cb + dCov * ca, sd = slope / dist;
                const dux = ex > 0 ? -sd * qx * irx : 0, duy = ey > 0 ? -sd * qy * iry : 0;
                const dHalfX = -su * dux, dHalfY = -sv * duy;
                const dRampX = su * dux * (1 - ex * irx), dRampY = sv * duy * (1 - ey * iry);
                b0 -= (c * dux - s * duy) * dKernel;
                b1 -= (s * dux + c * duy) * dKernel;
                b4 += (dux * v - duy * u) * dKernel;
                b2 += 0.5 * sx * (dHalfX + dRampX * limX) * dKernel;
                b3 += 0.5 * sy * (dHalfY + dRampY * limY) * dKernel;
                b9 += (dHalfX * halfX + dRampX * rampLenX) * dKernel;
                b10 += (dHalfY * halfY + dRampY * rampLenY) * dKernel;
              }
              comp[at] = c0 * inv + cr * kern;
              comp[at + 1] = c1 * inv + cg * kern;
              comp[at + 2] = c2 * inv + cb * kern;
              comp[at + 3] = c3 * inv + ca * kern;
              before[q] = logThrough;
            }
            if (!any) continue;
            if (quantize) {
              const tile = (by >>> 4) * tilesWide + (bx >>> 4);
              const base = k * GRAD_COPIES + (tile % GRAD_COPIES) * STRIDE;
              copies[base + 5] += fixedPoint(f32(f32(b5) * F4));
              copies[base + 6] += fixedPoint(f32(f32(b6) * F4));
              copies[base + 7] += fixedPoint(f32(f32(b7) * F4));
              copies[base + 8] += fixedPoint(f32(f32(b8) * F4));
              if (b0 || b1 || b2 || b3 || b4 || b9 || b10) {
                copies[base + 0] += fixedPoint(f32(f32(b0) * F0));
                copies[base + 1] += fixedPoint(f32(f32(b1) * F1));
                copies[base + 2] += fixedPoint(f32(f32(b2) * F0));
                copies[base + 3] += fixedPoint(f32(f32(b3) * F1));
                copies[base + 4] += fixedPoint(f32(f32(b4) * F4));
                copies[base + 9] += fixedPoint(f32(f32(b9) * F9));
                copies[base + 10] += fixedPoint(f32(f32(b10) * F10));
              }
            } else {
              t0 += b0; t1 += b1; t2 += b2; t3 += b3; t4 += b4; t5 += b5; t6 += b6; t7 += b7; t8 += b8; t9 += b9; t10 += b10;
            }
          }
        }
        if (!quantize) g.set([t0, t1, t2, t3, t4, t5, t6, t7, t8, t9, t10], k);
      }
      if (bandCopies) return { loss };
      if (quantize) decodeGradients(p, area, copies, g);
      if (out) for (let j = 0; j < g.length; j++) out[j] += g[j];
      return { loss, grad: out || g };
    }

    return {
      pass,
      passCopies(p, n, cap, y0, y1, copies) { return pass(p, n, cap, y0, y1, null, copies); },
      get grad() { return grad; },
    };
  }

  /* Row ranges for `parts` bands with roughly equal work, estimated from each
   * splat's bounding box area. Boundaries fall on even rows so upstream's
   * 2 × 2 gradient blocks are never split. */
  function balanceRows(p, n, width, height, cap, parts) {
    const cost = new Float64Array(height + 1);
    for (let i = 0; i < n; i++) {
      const k = i * STRIDE, s = Math.abs(Math.sin(p[k + 4])), c = Math.abs(Math.cos(p[k + 4]));
      const hx = p[k + 2] * p[k + 9] * 0.5, hy = p[k + 3] * p[k + 10] * 0.5;
      const ax = c * hx + s * hy, ay = s * hx + c * hy;
      const y0 = Math.max(0, Math.floor(p[k + 1] - ay)), y1 = Math.min(height, Math.ceil(p[k + 1] + ay));
      const w = Math.min(width, Math.max(0, Math.min(width, p[k] + ax) - Math.max(0, p[k] - ax)) + 1);
      if (!(y0 < y1) || !(w > 0)) continue;
      cost[y0] += w; cost[y1] -= w;
    }
    const rows = new Float64Array(height);
    let run = 0, total = 0;
    for (let y = 0; y < height; y++) { run += cost[y]; rows[y] = run + width * 0.25; total += rows[y]; }
    const bounds = [0];
    let acc = 0, next = total / parts;
    for (let y = 0; y < height && bounds.length < parts; y++) {
      acc += rows[y];
      if (acc >= next) { bounds.push(Math.min(height, (y + 2) & ~1)); next = total * bounds.length / parts; }
    }
    while (bounds.length < parts) bounds.push(height);
    bounds.push(height);
    const out = [];
    for (let i = 0; i < parts; i++) out.push([bounds[i], Math.max(bounds[i], bounds[i + 1])]);
    return out;
  }

  /* CPU fitter. `target`, `params` and render() use the site frame (y down);
   * internally everything runs in upstream's frame (see flipRows), so `params`
   * is a copy refreshed after every step. `frameTarget` and gradient hooks
   * (band helpers) use the internal frame. */
  function createFitter(target, width, height, params, background, options = {}) {
    const n = params.length / STRIDE, N = width * height, cap = rampCap(height);
    const host = params, lr = { ...LR, ...(options.lr || {}) };
    const tgt = flipRows(target, width, height, 4);
    const weights = options.weights ? flipRows(options.weights, width, height, 1) : null; // already shaped
    const p = flipParams(params, n, height, new Float64Array(params.length));
    const sync = () => flipParams(p, n, height, host);
    const m1 = new Float64Array(n * STRIDE), m2 = new Float64Array(n * STRIDE);
    const raw = new Float64Array(STRIDE), rg = new Float64Array(STRIDE);
    const scratch = {};
    const band = createBand(tgt, width, height, weights, background);
    let lastLoss = NaN;

    function forward() { return render(p, n, width, height, background, cap, scratch, -TEXEL).pixels; }
    function localGradient() { return band.pass(p, n, cap, 0, height); }

    const logit = (x) => { const v = clamp(x, LOGIT_EPS, 1 - LOGIT_EPS); return Math.log(v / (1 - v)); };
    const sigmoid = (x) => 1 / (1 + Math.exp(-x));
    const rates = [lr.position, lr.position, lr.size, lr.size, lr.rotation, lr.color, lr.color, lr.color, lr.alpha, lr.scale, lr.scale];
    const sizeFloor = lr.scale === 0 ? LOGIT_EPS : 2 * cap;
    const minRaw = [0.5, 0.5, Math.log(sizeFloor), Math.log(sizeFloor), -Infinity, -10, -10, -10, -10, -10, -10];
    const maxRaw = [width - 0.5, height - 0.5, LN_SIZE_MAX, LN_SIZE_MAX, Infinity, 10, 10, 10, 10, 10, 10];
    // Internal frame gradient (y and rotation mirrored).
    function adam(grad, lrScale) {
      for (let i = 0; i < n; i++) {
        const k = i * STRIDE, a = p[k + 8];
        const r = a > LOGIT_EPS ? p[k + 5] / a : 0.5, g = a > LOGIT_EPS ? p[k + 6] / a : 0.5, b = a > LOGIT_EPS ? p[k + 7] / a : 0.5;
        rg[0] = grad[k]; rg[1] = grad[k + 1];
        rg[2] = grad[k + 2] * p[k + 2]; rg[3] = grad[k + 3] * p[k + 3];
        rg[4] = grad[k + 4];
        rg[5] = grad[k + 5] * a * r * (1 - r); rg[6] = grad[k + 6] * a * g * (1 - g); rg[7] = grad[k + 7] * a * b * (1 - b);
        rg[8] = (grad[k + 8] + grad[k + 5] * r + grad[k + 6] * g + grad[k + 7] * b) * a * (1 - a);
        rg[9] = grad[k + 9] * p[k + 9]; rg[10] = grad[k + 10] * p[k + 10];
        raw[0] = p[k]; raw[1] = p[k + 1];
        raw[2] = Math.log(Math.max(p[k + 2], LOGIT_EPS)); raw[3] = Math.log(Math.max(p[k + 3], LOGIT_EPS));
        raw[4] = p[k + 4];
        raw[5] = logit(r); raw[6] = logit(g); raw[7] = logit(b); raw[8] = logit(a);
        raw[9] = Math.log(Math.max(p[k + 9], LOGIT_EPS)); raw[10] = Math.log(Math.max(p[k + 10], LOGIT_EPS));
        for (let j = 0; j < STRIDE; j++) {
          const at = k + j, gj = rg[j];
          m1[at] = m1[at] * BETA1 + gj * (1 - BETA1);
          m2[at] = m2[at] * BETA2 + gj * gj * (1 - BETA2);
          raw[j] -= lrScale * rates[j] * m1[at] / (Math.sqrt(m2[at]) + ADAM_EPS);
          const bounded = clamp(raw[j], minRaw[j], maxRaw[j]);
          if (bounded !== raw[j]) {
            raw[j] = bounded;
            m1[at] = m2[at] = 0;
          }
        }
        const na = sigmoid(raw[8]);
        p[k] = raw[0]; p[k + 1] = raw[1]; p[k + 2] = Math.exp(raw[2]); p[k + 3] = Math.exp(raw[3]); p[k + 4] = raw[4];
        p[k + 5] = sigmoid(raw[5]) * na; p[k + 6] = sigmoid(raw[6]) * na; p[k + 7] = sigmoid(raw[7]) * na; p[k + 8] = na;
        p[k + 9] = Math.exp(raw[9]); p[k + 10] = Math.exp(raw[10]);
      }
    }

    function lossOf(pixels) {
      const norm = 1 / (N * 6);
      let loss = 0;
      for (let q = 0; q < N; q++) {
        const o = q * 4, w = weights ? weights[q] : 1;
        const br = pixels[o] - tgt[o], bgg = pixels[o + 1] - tgt[o + 1], bb = pixels[o + 2] - tgt[o + 2];
        const da = tgt[o + 3] - pixels[o + 3], wr = br + da, wg = bgg + da, wb = bb + da;
        loss += (br * br + bgg * bgg + bb * bb + wr * wr + wg * wg + wb * wb) * norm * w;
      }
      return loss;
    }

    /* Upstream redistribute_cells/select/move/sort, in the internal frame.
     * Cell sums and boundaries use f32 like the WGSL passes. */
    function redistribute(cellSize, moveCount, splatSize, seed) {
      const pixels = forward();
      const gw = Math.ceil(width / cellSize), gh = Math.ceil(height / cellSize), cells = gw * gh;
      const cellPeak = new Float64Array(cells), hot = new Int32Array(cells);
      for (let cy = 0; cy < gh; cy++) for (let cx = 0; cx < gw; cx++) {
        let peak = -1, hotIdx = 0;
        for (let y = cy * cellSize; y < Math.min(height, (cy + 1) * cellSize); y++)
          for (let x = cx * cellSize; x < Math.min(width, (cx + 1) * cellSize); x++) {
            const q = y * width + x, o = q * 4, w = weights ? weights[q] : 1;
            const br = pixels[o] - tgt[o], bgg = pixels[o + 1] - tgt[o + 1], bb = pixels[o + 2] - tgt[o + 2];
            const da = tgt[o + 3] - pixels[o + 3], wr = br + da, wg = bgg + da, wb = bb + da;
            const l = f32((br * br + bgg * bgg + bb * bb + wr * wr + wg * wg + wb * wb) / 6 * w);
            if (l > peak) { peak = l; hotIdx = q; }
          }
        cellPeak[cx + cy * gw] = peak; hot[cx + cy * gw] = hotIdx;
      }
      // Donor threshold from a loss histogram, then an inverse CDF for destinations.
      let total = 0, peak = 0;
      for (let i = 0; i < cells; i++) { total = f32(total + cellPeak[i]); peak = Math.max(peak, cellPeak[i]); }
      const binScale = peak > 0 ? f32((BINS - 1) / peak) : 0, hist = new Uint32Array(BINS);
      for (let i = 0; i < cells; i++) hist[Math.min(Math.floor(f32(cellPeak[i] * binScale)), BINS - 1)]++;
      let below = 0, bin = 0;
      while (bin + 1 < BINS) { if (below + hist[bin] > moveCount) break; below += hist[bin]; bin++; }
      const frac = clamp(f32(f32(moveCount - below) / Math.max(hist[bin], 1)), 0, 1);
      const lo = f32(bin / Math.max(binScale, f32(1e-20))), hi = f32((bin + 1) / Math.max(binScale, f32(1e-20)));
      const cdf = new Uint32Array(INVERSE_CDF_SIZE);
      let cum = 0, ci = 0;
      for (let slot = 0; slot < INVERSE_CDF_SIZE; slot++) {
        const goal = f32(f32(total * slot) / (INVERSE_CDF_SIZE - 1));
        while (ci + 1 < cells) { if (f32(cum + cellPeak[ci]) >= goal) break; cum = f32(cum + cellPeak[ci]); ci++; }
        cdf[slot] = ci;
      }
      let moved = 0;
      const isMoved = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const k = i * STRIDE, x = p[k], y = p[k + 1];
        let move = !(x >= 0 && y >= 0 && x < width && y < height); // NaN only: Adam clamps centres
        if (!move) {
          const sxp = Math.floor(clamp(x, 0.5, width - 0.5)), syp = Math.floor(clamp(y, 0.5, height - 0.5));
          const extent = Math.sqrt(p[k + 2] * p[k + 9] * p[k + 3] * p[k + 10]);
          const cover = smoothstep(0.5, 1.5, extent) * smoothstep(0, 0.01, p[k + 8]) * smoothstep(0, 0.05, tgt[(syp * width + sxp) * 4 + 3]);
          move = hash(i, 7) < 1 - cover;
        }
        if (!move) {
          const l = cellPeak[Math.floor(x / cellSize) + Math.floor(y / cellSize) * gw];
          move = l < lo || (l < hi && hash(i, seed) < frac);
        }
        if (!move) continue;
        const slot = Math.min(Math.floor(hash(i, 101) * (INVERSE_CDF_SIZE - 1)), INVERSE_CDF_SIZE - 1);
        const q = hot[cdf[slot]];
        const dx = clamp(f32(f32(q % width + 0.5) + f32((hash(i, 131) - 0.5) * cellSize)), 0.5, width - 0.5);
        const dy = clamp(f32(f32(Math.floor(q / width) + 0.5) + f32((hash(i, 137) - 0.5) * cellSize)), 0.5, height - 0.5);
        const size = Math.max(splatSize, sizeFloor);
        const d = (Math.floor(dy) * width + Math.floor(dx)) * 4;
        p[k] = dx; p[k + 1] = dy; p[k + 2] = size; p[k + 3] = size; p[k + 4] = 0;
        p[k + 5] = tgt[d]; p[k + 6] = tgt[d + 1]; p[k + 7] = tgt[d + 2]; p[k + 8] = tgt[d + 3];
        p[k + 9] = f32(splatSize / size); p[k + 10] = p[k + 9];
        m1.fill(0, k, k + STRIDE); m2.fill(0, k, k + STRIDE);
        isMoved[i] = 1; moved++;
      }
      // Moved splats go on top (drawn last) instead of possibly behind opaque
      // ones; both groups keep their order, and moments travel with them.
      if (moved && moved < n) {
        const order = [];
        for (let i = 0; i < n; i++) if (!isMoved[i]) order.push(i);
        for (let i = 0; i < n; i++) if (isMoved[i]) order.push(i);
        for (const a of [p, m1, m2]) {
          const copy = a.slice();
          order.forEach((from, to) => a.set(copy.subarray(from * STRIDE, from * STRIDE + STRIDE), to * STRIDE));
        }
      }
      sync();
      return moved;
    }

    /* Runs `iters` steps like upstream Learner::run. `gradient(p)` may return
     * a promise (threaded bands); `hooks.each(iter)` returning false stops;
     * `hooks.annealTo` cosine-anneals the learning rate down to that factor.
     * A redistribution due after the final step only happens with
     * `hooks.finalMove` (a later phase will fit the moved splats). */
    async function run(iters, lrScale, every, seed, hooks = {}) {
      const gradient = hooks.gradient || localGradient;
      for (let iter = 0; iter < iters; iter++) {
        let out = gradient(p);
        if (out && typeof out.then === "function") out = await out;
        lastLoss = out.loss;
        adam(out.grad, annealed(lrScale, hooks.annealTo, iter, iters));
        if (moveDue(iter, iters, every, hooks.finalMove)) redistribute(...redistribution(width, height, n, iter, iters, seed));
        else sync();
        if (hooks.each) {
          let keep = hooks.each(iter + 1);
          if (keep && typeof keep.then === "function") keep = await keep;
          if (keep === false) return false;
        }
      }
      return true;
    }

    function step(lrScale = 1) { const out = localGradient(); lastLoss = out.loss; adam(out.grad, lrScale); sync(); return lastLoss; }

    return {
      params: host, count: n, width, height, background, cap, frameTarget: tgt,
      step, run, redistribute, sync,
      adam(grad, lrScale) { adam(grad, lrScale); sync(); },
      render: () => flipRows(forward(), width, height, 4),
      loss: () => lossOf(forward()),
      // Site-frame gradient of one parameter.
      _gradient: (index) => localGradient().grad[index] * (index % STRIDE === 1 || index % STRIDE === 4 ? -1 : 1),
      get lastLoss() { return lastLoss; },
    };
  }

  /* Whether upstream's scheduler redistributes after step `iter`. */
  function moveDue(iter, iters, every, finalMove) {
    return every > 0 && iter > 0 && iter % every === 0 && (iter + 1 < iters || !!finalMove);
  }

  /* Learning rate at `iter` of `iters`, cosine-annealed to `annealTo` (f32,
   * as upstream's scheduler). */
  function annealed(lrScale, annealTo, iter, iters) {
    if (annealTo == null) return lrScale;
    const min = f32(annealTo), t = f32(iter / iters);
    const c = f32(0.5 * f32(1 + f32(Math.cos(f32(f32(Math.PI) * t)))));
    return f32(lrScale * f32(min + f32(f32(1 - min) * c)));
  }

  /* Upstream's default fit (learn binary): the main phase redistributing
   * every `every` steps, then a refine phase without redistribution and with
   * the learning rate annealed to REFINE_LR. `steps` is the total, split in
   * half. hooks.each sees the overall step number. */
  async function fit(fitter, steps, every, seed, hooks = {}) {
    const refine = Math.floor(steps / 2), phases = [[steps - refine, every, null], [refine, 0, REFINE_LR]];
    let done = 0;
    for (const [iters, phaseEvery, annealTo] of phases) {
      if (!iters) continue;
      const offset = done;
      const each = hooks.each && ((iter) => hooks.each(offset + iter));
      const finalMove = done === 0 && refine > 0;
      if (await fitter.run(iters, 1, phaseEvery, seed, { ...hooks, annealTo, each, finalMove }) === false) return false;
      done += iters;
    }
    return true;
  }

  /* Upstream loss weights: grey value raised to 1.4. */
  function shapeWeights(values) {
    const out = new Float64Array(values.length);
    for (let i = 0; i < values.length; i++) out[i] = Math.max(0, values[i]) ** LOSS_WEIGHT_GAMMA;
    return out;
  }

  /* ── conversion between fitted parameters, site elements and JSON ── */
  const hex2 = (v) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0");
  function packed(r, g, b, a) {
    const A = Math.min(255, Math.max(0, Math.round(a * 255)));
    return ((A * 16777216) + (Math.round(r * 255) << 16) + (Math.round(g * 255) << 8) + Math.round(b * 255)) >>> 0;
  }

  /* Fitted params (fit pixels) → site elements (image units, y negative down). */
  function toElements(p, n, fw, fh, width, height, unit, alphaScale = 1) {
    const ax = width / fw, ay = height / fh, out = [];
    for (let i = 0; i < n; i++) {
      const k = i * STRIDE, a = p[k + 8];
      const r = a > 1e-8 ? clamp(p[k + 5] / a, 0, 1) : 0, g = a > 1e-8 ? clamp(p[k + 6] / a, 0, 1) : 0, b = a > 1e-8 ? clamp(p[k + 7] / a, 0, 1) : 0;
      const alpha = clamp(a * alphaScale, 0, 1);
      out.push({
        id: i, type: "splat", shape: "splat", primitive_type: "splat", image_type: "Stretch", image_asset_ref: ASSET,
        center: { x: p[k] * ax * unit, y: -p[k + 1] * ay * unit },
        size: { width: p[k + 2] * ax * unit, height: p[k + 3] * ay * unit },
        scale: { x: p[k + 9], y: p[k + 10] },
        rotation: { x: 0, y: 0, z: -p[k + 4] * 180 / Math.PI },
        color: "#" + hex2(r) + hex2(g) + hex2(b), alpha, packed_color: packed(r, g, b, alpha),
      });
    }
    return out;
  }

  function backgroundElement(background, width, height, unit) {
    const a = background[3];
    if (!(a > 0)) return null;
    const r = clamp(background[0] / a, 0, 1), g = clamp(background[1] / a, 0, 1), b = clamp(background[2] / a, 0, 1);
    return {
      type: "rectangle", shape: "rect", primitive_type: "rect", image_asset_ref: BACKGROUND_ASSET, is_background: true,
      center: { x: width / 2 * unit, y: -height / 2 * unit }, size: { width: width * unit, height: height * unit },
      rotation: { x: 0, y: 0, z: 0 }, color: "#" + hex2(r) + hex2(g) + hex2(b), alpha: a, packed_color: packed(r, g, b, a),
    };
  }

  const isSplat = (el) => !!el && el.type === "splat";

  function colorOf(el) {
    const hex = String(el.color || "#000000").replace("#", "");
    const full = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex;
    const a = clamp(Number(el.alpha), 0, 1) || 0;
    return [parseInt(full.slice(0, 2), 16) / 255 * a, parseInt(full.slice(2, 4), 16) / 255 * a, parseInt(full.slice(4, 6), 16) / 255 * a, a];
  }

  /* Elements → render params in a target raster `factor` × image pixels. The
   * first background element (if any) becomes the background colour. */
  function fromElements(elements, ppu, factor = 1) {
    const splats = elements.filter(isSplat), p = new Float64Array(splats.length * STRIDE);
    const bgEl = elements.find((el) => el.is_background);
    splats.forEach((el, i) => {
      const k = i * STRIDE, c = colorOf(el), f = ppu * factor;
      p[k] = el.center.x * f; p[k + 1] = -el.center.y * f;
      p[k + 2] = el.size.width * f; p[k + 3] = el.size.height * f;
      p[k + 4] = -Number(el.rotation?.z ?? el.rotation ?? 0) * Math.PI / 180;
      p[k + 5] = c[0]; p[k + 6] = c[1]; p[k + 7] = c[2]; p[k + 8] = c[3];
      p[k + 9] = Number(el.scale?.x ?? 1); p[k + 10] = Number(el.scale?.y ?? 1);
    });
    return { params: p, count: splats.length, background: bgEl ? colorOf(bgEl) : [0, 0, 0, 0] };
  }

  function renderElements(elements, width, height, ppu, factor = 1) {
    const w = Math.max(1, Math.round(width * factor)), h = Math.max(1, Math.round(height * factor));
    const { params, count, background } = fromElements(elements, ppu, w / width);
    const { pixels } = render(params, count, w, h, background, rampCap(h));
    return { rgba: toRGBA8(pixels, w, h), width: w, height: h };
  }

  /* Upstream splats.json fields (uv, y up, radians CCW, premultiplied colour). */
  function toIr(elements, width, height, ppu) {
    const { params, count, background } = fromElements(elements, ppu, 1);
    const round = (v) => Math.round(v * 1e7) / 1e7;
    const splats = [];
    for (let i = 0; i < count; i++) {
      const k = i * STRIDE;
      splats.push({
        pos: [round(params[k] / width), round(1 - params[k + 1] / height)],
        size: [round(params[k + 2] / width), round(params[k + 3] / height)],
        rot: round(-params[k + 4]),
        color: [round(params[k + 5]), round(params[k + 6]), round(params[k + 7]), round(params[k + 8])],
        scale: [round(params[k + 9]), round(params[k + 10])],
      });
    }
    return { aspect_ratio: width / height, background: background.map(round), splats };
  }

  return {
    REF_HEIGHT, RAMP_CAP, ASSET, BACKGROUND_ASSET, STRIDE, LR, REDISTRIBUTE_EVERY, REFINE_LR, TEXEL,
    GRAD_COPIES, decodeGradients, stdRng, flipRows, flipParams, paramsToIr, moveDue, redistribution, rampCap, annealed, fit, render, toRGBA8, premultiply, downsample, initialize, createFitter, createBand, balanceRows, shapeWeights,
    toElements, backgroundElement, fromElements, renderElements, toIr, isSplat, colorOf, hash, profile: (t) => { const u = clamp(t, 0, 1); return u * (0.5 + u * (1.5 - u)); },
  };
})();

if (typeof module !== "undefined") module.exports = SplatCore;
