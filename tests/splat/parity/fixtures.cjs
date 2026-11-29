/* Small synthetic images for the native/web Splat parity check, and a
 * minimal RGBA PNG encoder so native mw_splat reads exactly the same bytes.
 * Heights are not multiples of 16 on purpose: upstream's tiles, gradient
 * blocks and redistribution cells start at the bottom row. Loads in Node
 * and in the browser (window.SplatFixtures, without png). */
(function (root, factory) {
  if (typeof module !== "undefined") module.exports = factory(require("zlib"));
  else root.SplatFixtures = factory(null);
})(typeof self !== "undefined" ? self : this, function (zlib) {
"use strict";

function image(width, height, fn) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgba.set(fn(x, y), (y * width + x) * 4);
  return rgba;
}

const FIXTURES = {
  // Opaque: diagonal gradient, a disc and a tilted bar.
  opaque: { width: 40, height: 29, rgba: () => image(40, 29, (x, y) => {
    if ((x - 13) ** 2 + (y - 12) ** 2 < 49) return [230, 60, 40, 255];
    const u = (x - 28) * 0.8 + (y - 18) * 0.6, v = -(x - 28) * 0.6 + (y - 18) * 0.8;
    if (Math.abs(u) < 9 && Math.abs(v) < 2.5) return [250, 230, 60, 255];
    return [20 + x * 3, 60 + y * 4, 170, 255];
  }) },
  // Transparent: a soft-edged shape with partial alpha.
  alpha: { width: 33, height: 37, rgba: () => image(33, 37, (x, y) => {
    const d = Math.hypot(x - 15, y - 19);
    return [40 + x * 6, 200 - y * 4, 90, Math.max(0, Math.min(255, Math.round((13 - d) * 60)))];
  }) },
  // Two equal colour halves: the background clusters tie.
  halves: { width: 24, height: 18, rgba: () => image(24, 18, (x) => (x < 12 ? [200, 40, 40, 255] : [40, 40, 200, 255])) },
};

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0); out.write(type, 4, "ascii"); Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function png(rgba, width, height) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

return { FIXTURES, png };
});
