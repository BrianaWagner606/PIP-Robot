// Generates PIP's 64x64 entity texture (pip.png) to match pip.geo.json's box UVs.
// Soft pastel pink robot with a kawaii face. Pure Node (zlib only).
// Run: node tools/gen-texture.mjs
import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "..", "pip_robot_rp", "textures", "entity", "pip.png");

const W = 64, H = 64;
const px = Buffer.alloc(W * H * 4); // transparent by default

// ---- soft pastel palette ----
const PINK     = [255, 200, 224, 255]; // body base  #ffc8e0
const PINK_HI  = [255, 222, 238, 255]; // top, lighter
const PINK_LO  = [242, 182, 210, 255]; // depth / underside
const CREAM    = [255, 244, 249, 255]; // face screen #fff4f9
const PLUM     = [92, 70, 96, 255];    // eyes + smile, soft dark  #5c4660
const WHITE    = [255, 255, 255, 255]; // eye sparkle
const BLUSH    = [255, 158, 196, 255]; // rosy cheeks #ff9ec4
const WHEEL    = [206, 190, 224, 255]; // soft lavender #cebee0
const WHEEL_HI = [231, 222, 244, 255]; // wheel hub
const STEM     = [255, 184, 214, 255]; // antenna stem
const MINT     = [180, 240, 214, 255]; // antenna bobble #b4f0d6
const MINT_HI  = [224, 252, 242, 255];

function set(x, y, c) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = c[3];
}
function rect(x, y, w, h, c) {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) set(xx, yy, c);
}

// ---- Body cube uv [0,0], size 10x8x10 -> footprint 40 wide x 18 tall ----
rect(0, 0, 40, 18, PINK);
rect(10, 0, 10, 10, PINK_HI); // top face, lighter
rect(20, 0, 10, 10, PINK_LO); // bottom face, darker
rect(30, 10, 10, 8, PINK_LO); // back face, a touch darker for depth

// ---- Face screen cube uv [0,20], size 8x5x1 -> footprint 18 wide x 6 tall ----
rect(0, 20, 18, 6, CREAM);
// front face occupies texX 1..8, texY 21..25 -> draw a kawaii face there:
//   eyes
rect(2, 22, 2, 2, PLUM);
rect(6, 22, 2, 2, PLUM);
set(2, 22, WHITE); // sparkle
set(6, 22, WHITE);
//   rosy cheeks
set(1, 24, BLUSH);
set(8, 24, BLUSH);
//   little smile :)
set(3, 24, PLUM); set(6, 24, PLUM);
set(4, 25, PLUM); set(5, 25, PLUM);

// ---- Antenna stem cube uv [20,20], size 1x2x1 -> footprint 4 wide x 3 tall ----
rect(20, 20, 4, 3, STEM);

// ---- Antenna bobble cube uv [28,20], size 2x2x2 -> footprint 8 wide x 4 tall ----
rect(28, 20, 8, 4, MINT);
set(29, 21, MINT_HI);
set(33, 21, MINT_HI);

// ---- Wheel cube uv [0,28], size 3x3x3 -> footprint 12 wide x 6 tall ----
rect(0, 28, 12, 6, WHEEL);
set(4, 31, WHEEL_HI); set(5, 31, WHEEL_HI); // soft hub on the wheel face

// ---- encode PNG (8-bit RGBA) ----
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
const raw = Buffer.alloc((W * 4 + 1) * H);
for (let y = 0; y < H; y++) {
  raw[y * (W * 4 + 1)] = 0;
  px.copy(raw, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 6;
const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const png = Buffer.concat([
  sig,
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw)),
  chunk("IEND", Buffer.alloc(0))
]);
fs.writeFileSync(OUT, png);
console.log("Wrote", OUT, `(${png.length} bytes)`);
