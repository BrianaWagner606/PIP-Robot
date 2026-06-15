// Generates PIP's 64x64 entity texture (pip.png) to match pip.geo.json's box UVs.
// Pure Node (zlib only) — no image libraries. Run: node tools/gen-texture.mjs
import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "..", "pip_robot_rp", "textures", "entity", "pip.png");

const W = 64, H = 64;
const px = Buffer.alloc(W * H * 4); // transparent by default (alpha 0)

const PINK = [255, 150, 200, 255];
const PINK_HI = [255, 184, 218, 255];
const PINK_LO = [226, 120, 170, 255];
const VISOR = [28, 32, 40, 255];
const EYE = [95, 230, 220, 255];
const EYE_HI = [225, 255, 252, 255];
const WHEEL = [38, 42, 49, 255];
const HUB = [150, 158, 166, 255];
const CORAL = [255, 127, 107, 255];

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
rect(10, 0, 10, 10, PINK_HI);  // top face, lighter
rect(0, 10, 40, 8, PINK);      // side row
rect(20, 10, 10, 8, PINK_LO);  // back face, a touch darker for depth

// ---- Visor cube uv [0,20], size 8x4x1 -> footprint 18 wide x 5 tall ----
rect(0, 20, 18, 5, VISOR);
// front face = [1,21] size 8x4 -> two cute eyes
rect(2, 22, 2, 2, EYE);
rect(5, 22, 2, 2, EYE);
set(2, 22, EYE_HI);
set(5, 22, EYE_HI);

// ---- Antenna cube uv [20,20], size 1x3x1 -> footprint 4 wide x 4 tall ----
rect(20, 20, 4, 4, CORAL);

// ---- Wheel cube uv [0,28], size 3x3x3 -> footprint 12 wide x 6 tall ----
rect(0, 28, 12, 6, WHEEL);
set(4, 31, HUB); set(5, 31, HUB);  // little hub on the front face of the wheel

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
  raw[y * (W * 4 + 1)] = 0; // filter: none
  px.copy(raw, y * (W * 4 + 1) + 1, y * W * 4, (y + 1) * W * 4);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 6; // 8-bit, RGBA
const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const png = Buffer.concat([
  sig,
  chunk("IHDR", ihdr),
  chunk("IDAT", zlib.deflateSync(raw)),
  chunk("IEND", Buffer.alloc(0))
]);
fs.writeFileSync(OUT, png);
console.log("Wrote", OUT, `(${png.length} bytes)`);
