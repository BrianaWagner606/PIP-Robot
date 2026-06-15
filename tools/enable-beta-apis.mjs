// Enable the "Beta APIs" (gametest) experiment in a Bedrock world's level.dat,
// so packs that depend on a -beta script module (like @minecraft/server-net) load.
//
//   node tools/enable-beta-apis.mjs "<path to level.dat>"
//
// Bedrock level.dat = 8-byte header (version + body length) then little-endian
// NBT. We insert one TAG_Byte "gametest"=1 into the existing "experiments"
// compound and fix the header length. A .bak-pip backup is written first.
import fs from "node:fs";

const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("level.dat not found:", file);
  process.exit(1);
}

const buf = fs.readFileSync(file);

if (buf.includes(Buffer.from("gametest"))) {
  console.log("Beta APIs (gametest) already enabled - no change.");
  process.exit(0);
}

// Safety: confirm this is the expected uncompressed Bedrock format.
const declared = buf.readInt32LE(4);
if (declared !== buf.length - 8) {
  console.error(`Unexpected level.dat layout (header says ${declared}, body is ${buf.length - 8}). Aborting - no changes made.`);
  process.exit(3);
}

// Find the "experiments" compound header: 0x0A (compound) 0x0B 0x00 (name len 11) "experiments"
const key = Buffer.from([0x0a, 0x0b, 0x00, ...Buffer.from("experiments")]);
const at = buf.indexOf(key);
if (at < 0) {
  console.error("Could not find the experiments compound. Aborting - no changes made.");
  process.exit(2);
}
const insertAt = at + key.length; // first child slot inside the compound

// TAG_Byte (0x01), name length 8 (LE 08 00), "gametest", value 1
const tag = Buffer.from([0x01, 0x08, 0x00, ...Buffer.from("gametest"), 0x01]);

const out = Buffer.concat([buf.subarray(0, insertAt), tag, buf.subarray(insertAt)]);
out.writeInt32LE(out.readInt32LE(4) + tag.length, 4); // grow the header's body length

// Best-effort: mark the world as having toggled experiments.
function setByteTag(b, name) {
  const k = Buffer.from([0x01, name.length & 0xff, (name.length >> 8) & 0xff, ...Buffer.from(name)]);
  const i = b.indexOf(k);
  if (i >= 0) { b[i + k.length] = 1; }
}
setByteTag(out, "saved_with_toggled_experiments");
setByteTag(out, "experiments_ever_used");

fs.copyFileSync(file, file + ".bak-pip");
fs.writeFileSync(file, out);
try { fs.writeFileSync(file + "_old", out); } catch { /* ignore */ }
console.log("Enabled Beta APIs (gametest) in:", file);
