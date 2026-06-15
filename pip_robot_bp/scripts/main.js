// ============================================================
//  PIP — Programmable Python Robot  ·  Behavior Pack entry
// ============================================================
// Drives PIP from the Python interpreter (interpreter.js). The interpreter is a
// generator that yields each robot call; this file performs it against the live
// world and paces movement so you can watch it. Sensors (pip.scan/blocked) read
// the real world mid-run.
//
// Program PIP:
//   /scriptevent pip:code   - write Python (optionally name it to save)
//   /scriptevent pip:menu   - run / edit / delete saved programs
//   /scriptevent pip:run    - look at the bottom of a colored-block column
//   lime=forward yellow=turn red=mine lt-blue=up blue=down orange=place
// Debug: pip:spawn  pip:forward  pip:turn  pip:mine  pip:come  pip:stop  pip:help
// ============================================================

import { system, world } from "@minecraft/server";
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import { createProgram } from "./interpreter.js";

const PIP_TYPE = "pip:robot";

// Remembers each player's last typed program (this session) to prefill the editor.
const lastCodeByPlayer = new Map();
const SAMPLE_CODE = "for i in range(4): pip.forward(); pip.turn()";

// Saved programs persist on the player as a JSON map { name: code }.
const DP_PROGRAMS = "pip:programs";
const MAX_PROGRAMS = 30;
const MAX_CODE_LEN = 1000;

function getPrograms(player) {
  try {
    const raw = player.getDynamicProperty(DP_PROGRAMS);
    const obj = raw ? JSON.parse(`${raw}`) : {};
    return obj && typeof obj === "object" ? obj : {};
  } catch {
    return {};
  }
}

function saveProgram(player, name, code) {
  const programs = getPrograms(player);
  if (!(name in programs) && Object.keys(programs).length >= MAX_PROGRAMS) {
    return false;
  }
  programs[name] = `${code}`.slice(0, MAX_CODE_LEN);
  try {
    player.setDynamicProperty(DP_PROGRAMS, JSON.stringify(programs));
    return true;
  } catch {
    return false;
  }
}

function deleteProgram(player, name) {
  const programs = getPrograms(player);
  delete programs[name];
  try {
    player.setDynamicProperty(DP_PROGRAMS, JSON.stringify(programs));
  } catch {
    /* ignore */
  }
}

// PIP's name acts as a little status screen: idle / running / error.
function setPipStatus(pip, status) {
  if (!pip) {
    return;
  }
  const tag = status === "run" ? "§bPIP §a▶ running"
    : status === "error" ? "§bPIP §c⚠ error"
    : "§bPIP";
  try {
    pip.nameTag = tag;
  } catch {
    /* ignore */
  }
}

// 0 = south (+Z), 1 = west (-X), 2 = north (-Z), 3 = east (+X)
const HEADINGS = [
  { dx: 0, dz: 1, yaw: 0 },
  { dx: -1, dz: 0, yaw: 90 },
  { dx: 0, dz: -1, yaw: 180 },
  { dx: 1, dz: 0, yaw: 270 }
];

// Which block means which instruction, and the Python it represents.
const BLOCK_ACTIONS = {
  "minecraft:lime_concrete": { action: "forward", py: "pip.forward()" },
  "minecraft:yellow_concrete": { action: "turn", py: "pip.turn()" },
  "minecraft:red_concrete": { action: "mine", py: "pip.mine()" },
  "minecraft:light_blue_concrete": { action: "up", py: "pip.up()" },
  "minecraft:blue_concrete": { action: "down", py: "pip.down()" },
  "minecraft:orange_concrete": { action: "place", py: "pip.place()" }
};

const MAX_PROGRAM = 100;
const TICKS_PER_ACTION = 6; // ~0.3s per step, so you can watch it run

// ---- One running program at a time: the live interpreter stepper ----
let program = null;
let programPip = null;
let programPlayer = null;
let pendingInput;
let moveCooldown = 0;
let bridgeOutput = null; // set by the server build's bridge.js to mirror output

const TICKS_PER_MOVE = 6;            // pace visible movement (~0.3s/step)
const MAX_REQUESTS_PER_TICK = 64;    // resolve sensors fast, but cap per tick

// What the Python code is allowed to call on `pip`. Sensors return values.
const PIP_METHODS = new Set([
  "forward", "turn", "right", "left", "mine", "up", "down", "place",
  "scan", "scan_down", "scan_up", "blocked", "mob_near",
  "go_to_player", "follow", "collect", "pickup",
  "defend", "attack", "fight"
]);
const MOVEMENTS = new Set([
  "forward", "turn", "right", "left", "mine", "up", "down", "place",
  "go_to_player", "follow", "collect", "pickup",
  "defend", "attack", "fight"
]);

function isUsable(entity) {
  if (!entity) {
    return false;
  }
  if (typeof entity.isValid === "function") {
    return entity.isValid();
  }
  if (typeof entity.isValid === "boolean") {
    return entity.isValid;
  }
  return true;
}

function delayTicks(ticks) {
  return new Promise((resolve) => system.runTimeout(resolve, ticks));
}

// Showing a form right after a chat command often bounces with "UserBusy"
// (the command UI is still closing). Retry for a few seconds until it opens.
async function showForm(player, form, maxTries = 40) {
  for (let i = 0; i < maxTries; i += 1) {
    if (!isUsable(player)) {
      return null;
    }
    const response = await form.show(player);
    if (response.canceled && response.cancelationReason === "UserBusy") {
      await delayTicks(10);
      continue;
    }
    return response;
  }
  return null;
}

function say(player, message) {
  if (player) {
    player.sendMessage(`§b[PIP]§r ${message}`);
  }
}

// ---- Robot API (the same calls the interpreter will drive in Phase 3) ----
function getNearestPip(fromEntity) {
  const list = fromEntity.dimension.getEntities({
    type: PIP_TYPE,
    location: fromEntity.location,
    closest: 1,
    maxDistance: 64
  });
  return list[0] ?? null;
}

function getHeading(pip) {
  const h = pip.getDynamicProperty("pip:heading");
  return typeof h === "number" ? h : 0;
}

function setHeading(pip, heading) {
  const h = ((heading % 4) + 4) % 4;
  pip.setDynamicProperty("pip:heading", h);
  try {
    pip.setRotation({ x: 0, y: HEADINGS[h].yaw });
  } catch {
    /* ignore */
  }
}

function pipCell(pip) {
  const loc = pip.location;
  return { x: Math.floor(loc.x), y: Math.floor(loc.y), z: Math.floor(loc.z) };
}

function isAirBlock(block) {
  return Boolean(block && block.isAir);
}

// Find a standing spot near yStart at column (x,z): feet+head clear, solid below.
// Checks the same level first, then a small step up/down. Returns Y or null.
function safeGroundY(dim, x, yStart, z) {
  for (const dy of [0, 1, -1, 2, -2, 3, -3]) {
    const y = Math.floor(yStart) + dy;
    const feet = dim.getBlock({ x, y, z });
    const head = dim.getBlock({ x, y: y + 1, z });
    const below = dim.getBlock({ x, y: y - 1, z });
    if (isAirBlock(feet) && isAirBlock(head) && below && !below.isAir) {
      return y;
    }
  }
  return null;
}

function stepForward(pip) {
  const h = HEADINGS[getHeading(pip)];
  const c = pipCell(pip);
  const tx = c.x + h.dx;
  const tz = c.z + h.dz;
  const dim = pip.dimension;
  let y = safeGroundY(dim, tx, c.y, tz);
  if (y === null) {
    // No footing within a step: walk into open air if clear (physics drops it);
    // otherwise it's a wall taller than a step - don't move, so PIP never
    // buries itself inside a block (which is what was getting it killed).
    const feet = dim.getBlock({ x: tx, y: c.y, z: tz });
    const head = dim.getBlock({ x: tx, y: c.y + 1, z: tz });
    if (isAirBlock(feet) && isAirBlock(head)) {
      y = c.y;
    } else {
      return; // blocked
    }
  }
  pip.teleport({ x: tx + 0.5, y, z: tz + 0.5 }, { dimension: dim });
}

function moveVertical(pip, dy) {
  pip.teleport({ x: pip.location.x, y: pip.location.y + dy, z: pip.location.z }, { dimension: pip.dimension });
}

function blockAhead(pip) {
  const h = HEADINGS[getHeading(pip)];
  const c = pipCell(pip);
  return pip.dimension.getBlock({ x: c.x + h.dx, y: c.y, z: c.z + h.dz });
}

function mineForward(pip) {
  const b = blockAhead(pip);
  if (b && !b.isAir) {
    b.setType("minecraft:air");
  }
}

function placeForward(pip) {
  const b = blockAhead(pip);
  if (b && b.isAir) {
    b.setType("minecraft:cobblestone");
  }
}

// ---- Jobs: follow the nearest player, fetch nearby dropped items ----
function nearestPlayerTo(entity) {
  let here = [];
  try {
    here = entity.dimension.getPlayers({ location: entity.location, closest: 1, maxDistance: 64 });
  } catch {
    /* ignore */
  }
  return here[0] ?? world.getAllPlayers()[0] ?? null;
}

function faceTo(pip, tx, tz) {
  const dx = tx - pip.location.x;
  const dz = tz - pip.location.z;
  const yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
  try {
    pip.setRotation({ x: 0, y: yaw });
  } catch {
    /* ignore */
  }
}

// One step toward the player. Teleports a short hop so it never gets stuck on
// terrain; snaps closer if you get far away. Looped by a recipe to "follow".
function stepTowardPlayer(pip) {
  const player = nearestPlayerTo(pip);
  if (!player) {
    return;
  }
  const p = pip.location;
  const t = player.location;
  const dx = t.x - p.x;
  const dz = t.z - p.z;
  const dist = Math.hypot(dx, dz);
  faceTo(pip, t.x, t.z);
  if (dist <= 2) {
    if (Math.abs(t.y - p.y) > 1) {
      pip.teleport({ x: p.x, y: t.y, z: p.z }, { dimension: player.dimension });
    }
    return; // close enough
  }
  if (dist > 12) {
    pip.teleport({ x: t.x, y: t.y, z: t.z }, { dimension: player.dimension });
    return;
  }
  const stepLen = Math.min(1.5, dist - 1.5);
  const nx = p.x + (dx / dist) * stepLen;
  const nz = p.z + (dz / dist) * stepLen;
  // Settle onto the ground near the player's height so PIP doesn't teleport
  // into a hillside (which got it stuck/suffocating before).
  const gy = safeGroundY(player.dimension, Math.floor(nx), t.y, Math.floor(nz));
  pip.teleport(
    { x: nx, y: gy !== null ? gy : t.y, z: nz },
    { dimension: player.dimension }
  );
}

// Sweep up nearby dropped items and send them to the player (auto-pickup).
function collectItemsToPlayer(pip) {
  const player = nearestPlayerTo(pip);
  if (!player) {
    return;
  }
  let items = [];
  try {
    items = pip.dimension.getEntities({ type: "minecraft:item", location: pip.location, maxDistance: 12 });
  } catch {
    return;
  }
  let n = 0;
  for (const it of items) {
    try {
      it.teleport(player.location, { dimension: player.dimension });
      n += 1;
    } catch {
      /* ignore */
    }
    if (n >= 24) {
      break;
    }
  }
}

function dist3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

// Hop a short step toward a world location, settling on safe ground.
function hopToward(pip, t, dim) {
  const p = pip.location;
  const dx = t.x - p.x;
  const dz = t.z - p.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.05) {
    return;
  }
  const stepLen = Math.min(1.5, d);
  const nx = p.x + (dx / d) * stepLen;
  const nz = p.z + (dz / d) * stepLen;
  const gy = safeGroundY(dim, Math.floor(nx), t.y, Math.floor(nz));
  pip.teleport({ x: nx, y: gy !== null ? gy : t.y, z: nz }, { dimension: dim });
}

// Sensor: is a hostile mob within range? (lets programs decide when to fight)
function mobNear(pip, range = 12) {
  try {
    const mobs = pip.dimension.getEntities({ location: pip.location, maxDistance: range, families: ["monster"] });
    return mobs.some((m) => m && m.id !== pip.id);
  } catch {
    return false;
  }
}

// Chase and hit the nearest hostile mob. Looped by a recipe to "guard" you.
function defendAgainstMobs(pip) {
  let mobs = [];
  try {
    mobs = pip.dimension.getEntities({ location: pip.location, maxDistance: 14, families: ["monster"] });
  } catch {
    return;
  }
  let target = null;
  let best = Infinity;
  for (const m of mobs) {
    if (!m || m.id === pip.id) {
      continue;
    }
    const d = dist3(pip.location, m.location);
    if (d < best) {
      best = d;
      target = m;
    }
  }
  if (!target) {
    return;
  }
  faceTo(pip, target.location.x, target.location.z);
  if (best > 2.2) {
    hopToward(pip, target.location, pip.dimension); // close in
    return;
  }
  try {
    target.applyDamage(8, { cause: "entityAttack", damagingEntity: pip });
  } catch {
    /* ignore */
  }
  try {
    pip.dimension.playSound("game.player.attack.strong", pip.location);
  } catch {
    /* ignore */
  }
}

function performAction(pip, action) {
  switch (action) {
    case "forward": stepForward(pip); break;
    case "turn": setHeading(pip, getHeading(pip) + 1); break;
    case "left": setHeading(pip, getHeading(pip) - 1); break;
    case "mine": mineForward(pip); break;
    case "up": moveVertical(pip, 1); break;
    case "down": moveVertical(pip, -1); break;
    case "place": placeForward(pip); break;
    default: break;
  }
}

// ---- Sensors: read the live world and return a value to the program ----
function shortId(block) {
  if (!block) return "air";
  return `${block.typeId}`.replace(/^minecraft:/, "");
}

function performPipRequest(pip, name, args) {
  switch (name) {
    case "forward": case "turn": case "right": case "left":
    case "mine": case "up": case "down": case "place":
      performAction(pip, name === "right" ? "turn" : name);
      return undefined;
    case "scan": return shortId(blockAhead(pip));
    case "scan_down": {
      const c = pipCell(pip);
      return shortId(pip.dimension.getBlock({ x: c.x, y: c.y - 1, z: c.z }));
    }
    case "scan_up": {
      const c = pipCell(pip);
      return shortId(pip.dimension.getBlock({ x: c.x, y: c.y + 1, z: c.z }));
    }
    case "blocked": {
      const b = blockAhead(pip);
      return Boolean(b && !b.isAir);
    }
    case "mob_near":
      return mobNear(pip);
    case "go_to_player": case "follow":
      stepTowardPlayer(pip);
      return undefined;
    case "collect": case "pickup":
      collectItemsToPlayer(pip);
      return undefined;
    case "defend": case "attack": case "fight":
      defendAgainstMobs(pip);
      return undefined;
    default:
      return undefined;
  }
}

// ---- Read a program: a column of instruction blocks, bottom -> top ----
function readProgram(bottomBlock) {
  const dim = bottomBlock.dimension;
  const base = bottomBlock.location;
  const steps = [];
  for (let i = 0; i < MAX_PROGRAM; i += 1) {
    const block = dim.getBlock({ x: base.x, y: base.y + i, z: base.z });
    if (!block) {
      break;
    }
    const entry = BLOCK_ACTIONS[block.typeId];
    if (!entry) {
      break; // first non-instruction block (or air) ends the program
    }
    steps.push(entry);
  }
  return steps;
}

function startProgram(player, pip, steps) {
  // Turn the placed blocks into Python and run it through the same interpreter.
  say(player, `Running your blocks (${steps.length} steps):`);
  player.sendMessage("§8--- equivalent Python ---");
  player.sendMessage("§7" + steps.map((s) => s.py).join("\n§7"));
  runPythonProgram(player, pip, steps.map((s) => s.py).join("\n"));
}

// ---- Run real Python LIVE: the interpreter steps against the real world ----
function runPythonProgram(player, pip, source, opts = {}) {
  // "Jobs" (follow, pick-up) loop forever until pip:stop, so they need a huge
  // step budget. Movement is paced per tick, so this never freezes the game.
  const limits = opts.forever
    ? { maxSteps: 50000000, maxActions: 50000000 }
    : { maxSteps: 50000, maxActions: 2000 };
  program = createProgram(source, {
    limits,
    print: (text) => { player.sendMessage(`§7${text}`); emit("log", text); },
    pipMethods: PIP_METHODS
  });
  programPip = pip;
  programPlayer = player;
  pendingInput = undefined;
  moveCooldown = 0;
  setPipStatus(pip, "run");
  say(player, opts.forever
    ? "§aOn the job! Stop me anytime with §f/scriptevent pip:stop§a."
    : "§aRunning your code...");
}

// ---- Browser-IDE bridge hooks (only used by the server build's bridge.js) ----
function emit(kind, text) {
  if (bridgeOutput) {
    try { bridgeOutput(kind, `${text}`); } catch { /* ignore */ }
  }
}
export function setBridgeOutput(fn) {
  bridgeOutput = typeof fn === "function" ? fn : null;
}
export function runBridgeProgram(source) {
  const player = world.getAllPlayers()[0];
  if (!player) {
    emit("error", "No player in the world.");
    return;
  }
  const pip = getNearestPip(player);
  if (!pip) {
    emit("error", "No PIP found — spawn one in-game with /scriptevent pip:spawn.");
    return;
  }
  const src = `${source}`;
  emit("log", "Running your code on PIP…");
  runPythonProgram(player, pip, src, { forever: /while True:/.test(src) });
}
export function stopFromBridge() {
  program = null;
  if (programPip) {
    setPipStatus(programPip, "idle");
  }
  emit("done", "Stopped.");
}

async function showCodeForm(player, pip, prefillCode, prefillName) {
  const code0 = prefillCode ?? lastCodeByPlayer.get(player.id) ?? SAMPLE_CODE;
  // The form's text box can't be resized (Bedrock limit), so keep its label short
  // and put the full cheat-sheet in chat where it's readable and scrolls.
  player.sendMessage("§b[PIP]§r §7Moves: §fpip.forward() turn() left() mine() up() down() place()");
  player.sendMessage("§7Sensors: §fpip.scan() pip.blocked() pip.scan_down()§7   Logic: §ffor i in range(n):  if …:  while …:  def name():");
  player.sendMessage("§7Type in the box (scroll inside it for long code); separate steps with §f;§7 or new lines. Examples: §a/scriptevent pip:recipes");
  const form = new ModalFormData()
    .title("PIP — write Python")
    .textField(
      "Your code",
      "for i in range(4): pip.forward(); pip.turn()",
      { defaultValue: code0 }
    )
    .textField("Save as (optional)", "name, e.g. spiral", { defaultValue: prefillName ?? "" });

  const response = await showForm(player, form);
  if (!response || response.canceled) {
    return;
  }
  const code = `${response.formValues?.[0] ?? ""}`.trim();
  const name = `${response.formValues?.[1] ?? ""}`.trim();
  if (!code) {
    return;
  }
  lastCodeByPlayer.set(player.id, code);
  if (name) {
    say(player, saveProgram(player, name, code) ? `Saved as §f${name}§r.` : "§cToo many saved programs - delete one first.");
  }
  runPythonProgram(player, pip, code);
}

// Manage saved programs: write new ones, or run/edit/delete saved ones.
async function openProgramsMenu(player, pip) {
  const programs = getPrograms(player);
  const names = Object.keys(programs);
  const form = new ActionFormData()
    .title("PIP — programs")
    .body(names.length ? "Pick a saved program, or write a new one." : "No saved programs yet - write your first one!");
  form.button("✍ New / write code");
  for (const name of names) {
    form.button(`▶ ${name}`);
  }
  form.button("Close");

  const res = await showForm(player, form);
  if (!res || res.canceled) {
    return;
  }
  if (res.selection === 0) {
    await showCodeForm(player, pip);
    return;
  }
  const idx = res.selection - 1;
  if (idx >= 0 && idx < names.length) {
    await openProgramActions(player, pip, names[idx]);
  }
}

async function openProgramActions(player, pip, name) {
  const code = getPrograms(player)[name];
  if (code === undefined) {
    await openProgramsMenu(player, pip);
    return;
  }
  const form = new ActionFormData()
    .title(name)
    .body(`§7${code.slice(0, 240)}`)
    .button("▶ Run")
    .button("✎ Edit")
    .button("🗑 Delete")
    .button("Back");

  const res = await showForm(player, form);
  if (!res || res.canceled) {
    return;
  }
  if (res.selection === 0) {
    runPythonProgram(player, pip, code);
  } else if (res.selection === 1) {
    await showCodeForm(player, pip, code, name);
  } else if (res.selection === 2) {
    deleteProgram(player, name);
    say(player, `Deleted §f${name}§r.`);
    await openProgramsMenu(player, pip);
  } else {
    await openProgramsMenu(player, pip);
  }
}

// ============================================================
//  Recipes: ready-made "jobs" that teach the Python behind them
// ============================================================
// Each recipe shows real PIP Python. "forever: true" jobs loop until pip:stop.
const RECIPES = [
  {
    id: "follow", title: "🐾 Follow me", forever: true,
    desc: "PIP trails you wherever you go.",
    code: "while True:\n  pip.go_to_player()"
  },
  {
    id: "fetch", title: "🧲 Pick up items", forever: true,
    desc: "PIP gathers nearby dropped items and brings them to you.",
    code: "while True:\n  pip.collect()"
  },
  {
    id: "helper", title: "🤖 Helper (follow + pick up)", forever: true,
    desc: "PIP follows you AND grabs dropped items along the way.",
    code: "while True:\n  pip.go_to_player()\n  pip.collect()"
  },
  {
    id: "guard", title: "🗡 Fight nearby mobs", forever: true,
    desc: "PIP hunts down and attacks hostile mobs near you.",
    code: "while True:\n  pip.defend()"
  },
  {
    id: "bodyguard", title: "🛡 Bodyguard (follow + fight)", forever: true,
    desc: "PIP follows you, and switches to fighting whenever a hostile mob is near.",
    code: "while True:\n  if pip.mob_near():\n    pip.defend()\n  else:\n    pip.go_to_player()"
  },
  {
    id: "square", title: "⬛ Walk a square", forever: false,
    desc: "A classic loop: walk a 4x4 square and end facing where you started.",
    code: "for i in range(4):\n  pip.forward()\n  pip.forward()\n  pip.turn()"
  },
  {
    id: "tunnel", title: "⛏ Dig a tunnel", forever: false,
    desc: "Mine forward 8 blocks, clearing anything in the way (uses a sensor).",
    code: "for i in range(8):\n  if pip.blocked():\n    pip.mine()\n  pip.forward()"
  }
];

async function openRecipesMenu(player, pip) {
  const form = new ActionFormData()
    .title("PIP — Recipes (jobs)")
    .body("Pick a job. I'll show you the Python behind it, then you can run it or open it in the editor to learn/tweak it.\n§7Jobs marked ∞ run until §f/scriptevent pip:stop§7.");
  for (const r of RECIPES) {
    form.button(`${r.title}${r.forever ? "  §7∞" : ""}`);
  }
  const res = await showForm(player, form);
  if (!res || res.canceled) {
    return;
  }
  await openRecipeDetail(player, pip, res.selection);
}

async function openRecipeDetail(player, pip, index) {
  const r = RECIPES[index];
  if (!r) {
    await openRecipesMenu(player, pip);
    return;
  }
  const form = new ActionFormData()
    .title(r.title)
    .body(`§f${r.desc}\n${r.forever ? "§7Runs until §f/scriptevent pip:stop§7.\n" : ""}\n§8─── Python ───\n§a${r.code}`)
    .button("§2▶ Run it")
    .button("✍ Open in editor")
    .button("§8Back");
  const res = await showForm(player, form);
  if (!res || res.canceled) {
    return;
  }
  if (res.selection === 0) {
    say(player, `Recipe: §f${r.title}`);
    player.sendMessage("§8─── Python ───\n§7" + r.code);
    lastCodeByPlayer.set(player.id, r.code);
    runPythonProgram(player, pip, r.code, { forever: r.forever });
  } else if (res.selection === 1) {
    await showCodeForm(player, pip, r.code, "");
  } else {
    await openRecipesMenu(player, pip);
  }
}

// ============================================================
//  Tap-to-build: assemble real Python by tapping (no typing)
// ============================================================
// A program is a list of { indent, text } lines. Loops/ifs raise the indent;
// "End block" lowers it. We generate real Python from it and run it as usual.
const builderByPlayer = new Map(); // player.id -> { lines, indent, history }

function newBuild() {
  return { lines: [], indent: 0, history: [] };
}
function getBuild(player) {
  let s = builderByPlayer.get(player.id);
  if (!s) {
    s = newBuild();
    builderByPlayer.set(player.id, s);
  }
  return s;
}
function buildAddAction(state, text) {
  state.lines.push({ indent: state.indent, text });
  state.history.push("line");
}
function buildAddHeader(state, text) {
  state.lines.push({ indent: state.indent, text });
  state.indent += 1;
  state.history.push("header");
}
function buildEndBlock(state) {
  if (state.indent > 0) {
    state.indent -= 1;
    state.history.push("dedent");
  }
}
function buildUndo(state) {
  const h = state.history.pop();
  if (h === "line") {
    state.lines.pop();
  } else if (h === "header") {
    state.lines.pop();
    state.indent = Math.max(0, state.indent - 1);
  } else if (h === "dedent") {
    state.indent += 1;
  }
}
// Real Python out of the line list. Empty blocks get a `pass` so it always parses.
function buildToCode(state) {
  const out = [];
  for (let i = 0; i < state.lines.length; i += 1) {
    out.push(state.lines[i]);
    if (state.lines[i].text.endsWith(":")) {
      const next = state.lines[i + 1];
      if (!next || next.indent <= state.lines[i].indent) {
        out.push({ indent: state.lines[i].indent + 1, text: "pass" });
      }
    }
  }
  return out.map((l) => "  ".repeat(l.indent) + l.text).join("\n");
}
function buildPreview(state) {
  if (!state.lines.length) {
    return "§7(empty — tap \"Add a step\" to begin)";
  }
  return state.lines
    .map((l, i) => `§8${String(i + 1).padStart(2, " ")}  §f${"  ".repeat(l.indent)}${l.text}`)
    .join("\n");
}

const STEP_ACTIONS = [
  { label: "Move forward", text: "pip.forward()" },
  { label: "Turn right", text: "pip.turn()" },
  { label: "Turn left", text: "pip.left()" },
  { label: "Mine ahead", text: "pip.mine()" },
  { label: "Go up", text: "pip.up()" },
  { label: "Go down", text: "pip.down()" },
  { label: "Place block", text: "pip.place()" },
  { label: "Step toward me (follow)", text: "pip.go_to_player()" },
  { label: "Collect nearby items", text: "pip.collect()" },
  { label: "Fight nearby mob", text: "pip.defend()" }
];
const REPEAT_CHOICES = ["2", "3", "4", "5", "6", "8", "10", "12", "16", "20"];

async function openBuilder(player, pip) {
  const state = getBuild(player);
  const where = state.indent > 0 ? `   §7(inside a block — indent ${state.indent})` : "";
  const form = new ActionFormData()
    .title("PIP — Build a program")
    .body(`§8─── your program ───\n${buildPreview(state)}\n§8──────────────────${where}`)
    .button("§2+ Add a step")
    .button("+ Add a loop / if")
    .button("End block (go back out)")
    .button("§2> RUN IT")
    .button("Save as program")
    .button("Undo last")
    .button("Clear all")
    .button("§8Close");
  const res = await showForm(player, form);
  if (!res || res.canceled) {
    return;
  }
  switch (res.selection) {
    case 0:
      await openAddStep(player, pip);
      break;
    case 1:
      await openAddBlock(player, pip);
      break;
    case 2:
      buildEndBlock(state);
      await openBuilder(player, pip);
      break;
    case 3: {
      const code = buildToCode(state);
      if (!code) {
        say(player, "Nothing to run yet — add some steps first.");
        await openBuilder(player, pip);
        return;
      }
      player.sendMessage("§8─── Python ───\n§7" + code);
      lastCodeByPlayer.set(player.id, code);
      runPythonProgram(player, pip, code, { forever: /while True:/.test(code) });
      break;
    }
    case 4:
      await saveBuild(player, pip);
      break;
    case 5:
      buildUndo(state);
      await openBuilder(player, pip);
      break;
    case 6:
      builderByPlayer.set(player.id, newBuild());
      await openBuilder(player, pip);
      break;
    default:
      break; // Close
  }
}

async function openAddStep(player, pip) {
  const form = new ActionFormData()
    .title("Add a step")
    .body("Tap a step to add it to your program.");
  for (const a of STEP_ACTIONS) {
    form.button(a.label);
  }
  form.button("§8Back");
  const res = await showForm(player, form);
  if (!res || res.canceled) {
    await openBuilder(player, pip);
    return;
  }
  const a = STEP_ACTIONS[res.selection];
  if (a) {
    buildAddAction(getBuild(player), a.text);
  }
  await openBuilder(player, pip);
}

async function openAddBlock(player, pip) {
  const form = new ActionFormData()
    .title("Add a loop / if")
    .body("These start a block. The steps you add next go §oinside§r it (indented). Tap §fEnd block§r when you're done with the inside.")
    .button("Repeat N times")
    .button("Repeat forever")
    .button("If path is blocked")
    .button("If nothing below me")
    .button("If a mob is near")
    .button("§8Back");
  const res = await showForm(player, form);
  if (!res || res.canceled) {
    await openBuilder(player, pip);
    return;
  }
  const state = getBuild(player);
  if (res.selection === 0) {
    await openRepeatCount(player, pip);
    return;
  }
  if (res.selection === 1) {
    buildAddHeader(state, "while True:");
  } else if (res.selection === 2) {
    buildAddHeader(state, "if pip.blocked():");
  } else if (res.selection === 3) {
    buildAddHeader(state, "if pip.scan_down() == 'air':");
  } else if (res.selection === 4) {
    buildAddHeader(state, "if pip.mob_near():");
  }
  await openBuilder(player, pip);
}

async function openRepeatCount(player, pip) {
  const form = new ActionFormData()
    .title("Repeat how many times?")
    .body("Tap a number.");
  for (const n of REPEAT_CHOICES) {
    form.button(n);
  }
  form.button("§8Back");
  const res = await showForm(player, form);
  if (!res || res.canceled || res.selection >= REPEAT_CHOICES.length) {
    await openBuilder(player, pip);
    return;
  }
  buildAddHeader(getBuild(player), `for i in range(${REPEAT_CHOICES[res.selection]}):`);
  await openBuilder(player, pip);
}

async function saveBuild(player, pip) {
  const code = buildToCode(getBuild(player));
  if (!code) {
    say(player, "Nothing to save yet.");
    await openBuilder(player, pip);
    return;
  }
  const form = new ModalFormData()
    .title("Save program")
    .textField("Name this program", "e.g. patrol", { defaultValue: "" });
  const res = await showForm(player, form);
  if (!res || res.canceled) {
    await openBuilder(player, pip);
    return;
  }
  const name = `${res.formValues?.[0] ?? ""}`.trim();
  if (name) {
    say(player, saveProgram(player, name, code)
      ? `Saved as §f${name}§r — run it anytime from §a/scriptevent pip:menu§r.`
      : "§cToo many saved programs — delete one first.");
  }
  await openBuilder(player, pip);
}

// ---- Tick-based executor: one action every few ticks ----
function startExecutor() {
  system.runInterval(() => {
    if (!program) {
      return;
    }
    if (!isUsable(programPip)) {
      program = null;
      say(programPlayer, "Lost track of PIP - program stopped.");
      emit("error", "Lost track of PIP — program stopped.");
      return;
    }
    moveCooldown += 1;
    if (moveCooldown < TICKS_PER_MOVE) {
      return;
    }

    // Pump the interpreter: resolve sensors immediately, pace one movement.
    let count = 0;
    for (;;) {
      if (count >= MAX_REQUESTS_PER_TICK) {
        return; // resume next tick (prevents a sensor-only loop hogging a tick)
      }
      count += 1;

      let res;
      try {
        res = program.next(pendingInput);
      } catch (error) {
        program = null;
        setPipStatus(programPip, "error");
        say(programPlayer, `§cError: ${error}`);
        emit("error", `${error}`);
        return;
      }

      if (res.error) {
        const p = programPip;
        program = null;
        setPipStatus(p, "error");
        say(programPlayer, `§cError: ${res.error}`);
        emit("error", `${res.error}`);
        return;
      }
      if (res.done) {
        const p = programPip;
        program = null;
        setPipStatus(p, "idle");
        say(programPlayer, "§aProgram finished!");
        emit("done", "Program finished.");
        return;
      }

      pendingInput = performPipRequest(programPip, res.request.name, res.request.args);
      if (MOVEMENTS.has(res.request.name)) {
        moveCooldown = 0; // pace: one movement per interval
        return;
      }
      // sensor (or unknown): keep pumping this tick, no pacing
    }
  }, 1);
}

// ============================================================
//  Lessons: goal + hint + starter code, auto-graded against the world
// ============================================================
const DP_LESSONS_DONE = "pip:lessons_done";
const anchorByPlayer = new Map(); // player.id -> { lessonId, x, y, z, heading }

function getLessonsDone(player) {
  try {
    const raw = player.getDynamicProperty(DP_LESSONS_DONE);
    const arr = raw ? JSON.parse(`${raw}`) : [];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}
function markLessonDone(player, id) {
  const set = getLessonsDone(player);
  set.add(id);
  try { player.setDynamicProperty(DP_LESSONS_DONE, JSON.stringify([...set])); } catch { /* ignore */ }
}

// ---- world/geometry helpers used by lesson setups and checkers ----
function headingVec(heading) { return HEADINGS[((heading % 4) + 4) % 4]; }
function fwdDist(anchor, cell) { const h = headingVec(anchor.heading); return (cell.x - anchor.x) * h.dx + (cell.z - anchor.z) * h.dz; }
function latDist(anchor, cell) { const h = headingVec(anchor.heading); return Math.abs((cell.x - anchor.x) * (-h.dz) + (cell.z - anchor.z) * h.dx); }
function cellAhead(anchor, i, dy = 0) { const h = headingVec(anchor.heading); return { x: anchor.x + h.dx * i, y: anchor.y + dy, z: anchor.z + h.dz * i }; }
function idAt(dim, pos) { const b = dim.getBlock(pos); return b ? `${b.typeId}`.replace(/^minecraft:/, "") : "air"; }
function setAt(dim, pos, type) { try { const b = dim.getBlock(pos); if (b) b.setType(type); } catch { /* unloaded */ } }

// Clear a flat 5-wide, 10-long platform in front of PIP so it can move/build.
function setupFlat(pip, anchor) {
  const dim = pip.dimension;
  const h = headingVec(anchor.heading);
  for (let f = 0; f <= 10; f += 1) {
    for (let s = -2; s <= 2; s += 1) {
      const x = anchor.x + h.dx * f + (-h.dz) * s;
      const z = anchor.z + h.dz * f + (h.dx) * s;
      setAt(dim, { x, y: anchor.y - 1, z }, "minecraft:smooth_stone");
      setAt(dim, { x, y: anchor.y, z }, "minecraft:air");
      setAt(dim, { x, y: anchor.y + 1, z }, "minecraft:air");
    }
  }
}
// Flat platform, then fill the path ahead with blocks to dig (pattern optional).
function setupWall(pip, anchor, length, pattern) {
  setupFlat(pip, anchor);
  const dim = pip.dimension;
  for (let i = 1; i <= length; i += 1) {
    const solid = pattern ? pattern(i) : true;
    setAt(dim, cellAhead(anchor, i), solid ? "minecraft:stone" : "minecraft:air");
  }
}

const ok = (msg) => ({ pass: true, msg });
const no = (msg) => ({ pass: false, msg });

const LESSONS = [
  {
    id: "move", title: "1. First moves", concept: "calling commands",
    goal: "Make PIP move forward 3 blocks.",
    hint: "Call pip.forward() three times.",
    starter: "pip.forward()\npip.forward()\npip.forward()",
    setup: setupFlat,
    check: (pip, a) => (fwdDist(a, pipCell(pip)) >= 3 && latDist(a, pipCell(pip)) <= 1) ? ok("You moved 3 forward!") : no("Get PIP 3 blocks forward from the start.")
  },
  {
    id: "loop", title: "2. Loops", concept: "for loops",
    goal: "Use a for loop to move forward 6 blocks.",
    hint: "for i in range(6):\\n    pip.forward()",
    starter: "for i in range(6):\n  pip.forward()",
    setup: setupFlat,
    check: (pip, a) => (fwdDist(a, pipCell(pip)) >= 6 && latDist(a, pipCell(pip)) <= 1) ? ok("Six blocks with a loop - tidy!") : no("Use a loop to go 6 forward.")
  },
  {
    id: "turn", title: "3. Turning", concept: "turn + sequencing",
    goal: "Walk an L-shape: 3 forward, turn, 3 more.",
    hint: "Move 3, then pip.turn(), then move 3 again.",
    starter: "for i in range(3): pip.forward()\npip.turn()\nfor i in range(3): pip.forward()",
    setup: setupFlat,
    check: (pip, a) => (fwdDist(a, pipCell(pip)) >= 3 && latDist(a, pipCell(pip)) >= 3) ? ok("Perfect L-shape!") : no("Go 3 forward, turn, then 3 more.")
  },
  {
    id: "tunnel", title: "4. Dig a tunnel", concept: "mine + loop",
    goal: "Dig a straight tunnel 5 blocks long.",
    hint: "Loop: pip.mine() then pip.forward().",
    starter: "for i in range(5):\n  pip.mine()\n  pip.forward()",
    setup: (pip, a) => setupWall(pip, a, 5),
    check: (pip, a) => {
      const dim = pip.dimension;
      for (let i = 1; i <= 5; i += 1) {
        if (idAt(dim, cellAhead(a, i)) !== "air") return no(`Block ${i} ahead isn't dug out yet.`);
      }
      return ok("Tunnel cleared!");
    }
  },
  {
    id: "smart", title: "5. Smart digging", concept: "if + sensors",
    goal: "Cross 6 blocks, mining ONLY where you're blocked.",
    hint: "for i in range(6):\\n    if pip.blocked(): pip.mine()\\n    pip.forward()",
    starter: "for i in range(6):\n  if pip.blocked():\n    pip.mine()\n  pip.forward()",
    setup: (pip, a) => setupWall(pip, a, 6, (i) => i % 2 === 1),
    check: (pip, a) => fwdDist(a, pipCell(pip)) >= 6 ? ok("You sensed and dug your way across!") : no("Reach 6 blocks ahead using pip.blocked().")
  }
];

async function openLessonsMenu(player, pip) {
  const done = getLessonsDone(player);
  const form = new ActionFormData()
    .title("PIP — lessons")
    .body(`Learn to code by teaching PIP. ${done.size}/${LESSONS.length} done.`);
  for (const lesson of LESSONS) {
    form.button(`${done.has(lesson.id) ? "§a✔ " : ""}§f${lesson.title}\n§7${lesson.concept}`);
  }
  form.button("Close");

  const res = await showForm(player, form);
  if (!res || res.canceled) {
    return;
  }
  if (res.selection >= 0 && res.selection < LESSONS.length) {
    await openLesson(player, pip, res.selection);
  }
}

async function openLesson(player, pip, index) {
  const lesson = LESSONS[index];
  const form = new ActionFormData()
    .title(lesson.title)
    .body(`§f${lesson.goal}\n\n§7Concept: §f${lesson.concept}\n§7Hint: §f${lesson.hint}`)
    .button("▶ Start (prep the area)")
    .button("✍ Write code")
    .button("✔ Check my work")
    .button("Back");

  const res = await showForm(player, form);
  if (!res || res.canceled) {
    return;
  }
  if (res.selection === 0) {
    const anchor = { lessonId: lesson.id, ...pipCell(pip), heading: getHeading(pip) };
    try { lesson.setup(pip, anchor); } catch { /* ignore */ }
    anchorByPlayer.set(player.id, anchor);
    say(player, `§eArea ready for "${lesson.title}". Write your code, run it, then Check.`);
    await openLesson(player, pip, index);
  } else if (res.selection === 1) {
    await showCodeForm(player, pip, lesson.starter, "");
  } else if (res.selection === 2) {
    const anchor = anchorByPlayer.get(player.id);
    if (!anchor || anchor.lessonId !== lesson.id) {
      say(player, "Press §eStart§r first so I know where the lesson begins.");
      await openLesson(player, pip, index);
      return;
    }
    let result;
    try { result = lesson.check(pip, anchor); } catch (e) { result = no(`check error: ${e}`); }
    if (result.pass) {
      markLessonDone(player, lesson.id);
      try { player.playSound("random.levelup"); } catch { /* ignore */ }
      say(player, `§a⭐ ${result.msg} Lesson complete!`);
    } else {
      say(player, `§eNot yet - ${result.msg}`);
      await openLesson(player, pip, index);
    }
  } else {
    await openLessonsMenu(player, pip);
  }
}

function helpText(player) {
  say(player, "§dBuild a program by tapping (no typing!): §a/scriptevent pip:build");
  say(player, "§dWant me to do a job? §a/scriptevent pip:recipes §7(follow you, pick up items…)");
  say(player, "§dNew to code? Guided lessons: §a/scriptevent pip:lessons");
  say(player, "More ways to program me:");
  player.sendMessage("§f1) Tap-to-build (easiest): §a/scriptevent pip:build");
  player.sendMessage("§f2) Type Python: §a/scriptevent pip:code §7(add a name to save it)");
  player.sendMessage("§f3) Saved programs: §a/scriptevent pip:menu §7(run / edit / delete)");
  player.sendMessage("§f4) Stack concrete, look at the bottom, §a/scriptevent pip:run");
  player.sendMessage("§a lime§7=forward §e yellow§7=turn §c red§7=mine §b lt-blue§7=up §9 blue§7=down §6 orange§7=place");
  player.sendMessage("§7Sensors: §fpip.scan()§7 (block ahead), §fpip.blocked()§7, §fpip.scan_down()§7 — e.g. §fif pip.blocked(): pip.mine()");
}

function setup() {
  world.afterEvents.playerSpawn.subscribe((event) => {
    if (!event.initialSpawn) {
      return;
    }
    say(event.player, "Spawn me: §a/scriptevent pip:spawn§r. Build code by tapping: §apip:build§r · Jobs: §apip:recipes§r · Lessons: §apip:lessons§r · Help: §apip:help");
  });

  system.afterEvents.scriptEventReceive.subscribe((event) => {
    const id = `${event.id ?? ""}`.toLowerCase();
    if (!id.startsWith("pip:")) {
      return;
    }
    const player = event.sourceEntity?.typeId === "minecraft:player"
      ? event.sourceEntity
      : world.getAllPlayers()[0];
    if (!player) {
      return;
    }

    if (id === "pip:help") {
      helpText(player);
      return;
    }

    if (id === "pip:spawn") {
      const c = pipCell(player);
      try {
        const pip = player.dimension.spawnEntity(PIP_TYPE, { x: c.x + 0.5, y: player.location.y, z: c.z + 1.5 });
        setHeading(pip, 0);
        say(player, "Spawned! Build code by tapping: §a/scriptevent pip:build§r · give me a job: §apip:recipes§r (try \"Follow me\").");
      } catch (error) {
        say(player, `Couldn't spawn me: ${error}`);
      }
      return;
    }

    const pip = getNearestPip(player);
    if (!pip) {
      say(player, "No PIP nearby - run §a/scriptevent pip:spawn§r first.");
      return;
    }

    if (id === "pip:build") {
      system.run(() => { openBuilder(player, pip).catch((err) => player.sendMessage(`§c[PIP] couldn't open the menu: ${err}`)); });
      return;
    }

    if (id === "pip:code") {
      system.run(() => { showCodeForm(player, pip).catch((err) => player.sendMessage(`§c[PIP] couldn't open the menu: ${err}`)); });
      return;
    }

    if (id === "pip:menu") {
      system.run(() => { openProgramsMenu(player, pip).catch((err) => player.sendMessage(`§c[PIP] couldn't open the menu: ${err}`)); });
      return;
    }

    if (id === "pip:lessons") {
      system.run(() => { openLessonsMenu(player, pip).catch((err) => player.sendMessage(`§c[PIP] couldn't open the menu: ${err}`)); });
      return;
    }

    if (id === "pip:recipes") {
      system.run(() => { openRecipesMenu(player, pip).catch((err) => player.sendMessage(`§c[PIP] couldn't open the menu: ${err}`)); });
      return;
    }

    if (id === "pip:run") {
      const hit = player.getBlockFromViewDirection({ maxDistance: 8 });
      const block = hit?.block;
      if (!block || !BLOCK_ACTIONS[block.typeId]) {
        say(player, "Look at the §obottom§r instruction block of your column, then run pip:run.");
        return;
      }
      const steps = readProgram(block);
      if (steps.length === 0) {
        say(player, "That column has no instructions.");
        return;
      }
      startProgram(player, pip, steps);
    } else if (id === "pip:stop") {
      program = null;
      setPipStatus(pip, "idle");
      say(player, "Stopped.");
    } else if (id === "pip:forward") {
      stepForward(pip);
    } else if (id === "pip:turn") {
      setHeading(pip, getHeading(pip) + 1);
      say(player, "Turned.");
    } else if (id === "pip:mine") {
      mineForward(pip);
      say(player, "Mined ahead.");
    } else if (id === "pip:come") {
      pip.teleport(player.location, { dimension: player.dimension });
      say(player, "Coming to you!");
    }
  });

  startExecutor();

  system.runTimeout(() => {
    console.warn("[PIP] Loaded. Phase 6 ready - guided lessons via /scriptevent pip:lessons.");
  }, 20);
}

setup();
