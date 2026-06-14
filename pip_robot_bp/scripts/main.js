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

const TICKS_PER_MOVE = 6;            // pace visible movement (~0.3s/step)
const MAX_REQUESTS_PER_TICK = 64;    // resolve sensors fast, but cap per tick

// What the Python code is allowed to call on `pip`. Sensors return values.
const PIP_METHODS = new Set([
  "forward", "turn", "right", "left", "mine", "up", "down", "place",
  "scan", "scan_down", "scan_up", "blocked"
]);
const MOVEMENTS = new Set(["forward", "turn", "right", "left", "mine", "up", "down", "place"]);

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

function stepForward(pip) {
  const h = HEADINGS[getHeading(pip)];
  const c = pipCell(pip);
  pip.teleport({ x: c.x + 0.5 + h.dx, y: pip.location.y, z: c.z + 0.5 + h.dz }, { dimension: pip.dimension });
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
function runPythonProgram(player, pip, source) {
  program = createProgram(source, {
    limits: { maxSteps: 50000, maxActions: 2000 },
    print: (text) => player.sendMessage(`§7${text}`),
    pipMethods: PIP_METHODS
  });
  programPip = pip;
  programPlayer = player;
  pendingInput = undefined;
  moveCooldown = 0;
  setPipStatus(pip, "run");
  say(player, "§aRunning your code...");
}

async function showCodeForm(player, pip, prefillCode, prefillName) {
  const code0 = prefillCode ?? lastCodeByPlayer.get(player.id) ?? SAMPLE_CODE;
  const form = new ModalFormData()
    .title("PIP — write Python")
    .textField(
      "Moves: pip.forward/turn/left/mine/up/down/place. Sensors: pip.scan(), pip.blocked(), pip.scan_down().\nUse for / if / while / def. Separate steps with ; or new lines.",
      "type Python here",
      code0
    )
    .textField("Save as (optional name)", "e.g. spiral", prefillName ?? "");

  const response = await form.show(player);
  if (response.canceled) {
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

  const res = await form.show(player);
  if (res.canceled) {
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

  const res = await form.show(player);
  if (res.canceled) {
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

// ---- Tick-based executor: one action every few ticks ----
function startExecutor() {
  system.runInterval(() => {
    if (!program) {
      return;
    }
    if (!isUsable(programPip)) {
      program = null;
      say(programPlayer, "Lost track of PIP - program stopped.");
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
        return;
      }

      if (res.error) {
        const p = programPip;
        program = null;
        setPipStatus(p, "error");
        say(programPlayer, `§cError: ${res.error}`);
        return;
      }
      if (res.done) {
        const p = programPip;
        program = null;
        setPipStatus(p, "idle");
        say(programPlayer, "§aProgram finished!");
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

function helpText(player) {
  say(player, "Ways to program me:");
  player.sendMessage("§f1) Type Python: §a/scriptevent pip:code §7(add a name to save it)");
  player.sendMessage("§7   e.g. §ffor i in range(4): pip.forward(); pip.turn()");
  player.sendMessage("§f2) Saved programs: §a/scriptevent pip:menu §7(run / edit / delete)");
  player.sendMessage("§f3) Stack concrete, look at the bottom, §a/scriptevent pip:run");
  player.sendMessage("§a lime§7=forward §e yellow§7=turn §c red§7=mine §b lt-blue§7=up §9 blue§7=down §6 orange§7=place");
  player.sendMessage("§7Sensors: §fpip.scan()§7 (block ahead), §fpip.blocked()§7, §fpip.scan_down()§7 — e.g. §fif pip.blocked(): pip.mine()");
}

function setup() {
  world.afterEvents.playerSpawn.subscribe((event) => {
    if (!event.initialSpawn) {
      return;
    }
    say(event.player, "Spawn me: §a/scriptevent pip:spawn§r. Write code: §a/scriptevent pip:code§r. Saved programs: §a/scriptevent pip:menu§r. Help: §a/scriptevent pip:help");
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
        say(player, "Spawned! Stack some blocks and run pip:run, or try pip:forward.");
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

    if (id === "pip:code") {
      system.run(() => { showCodeForm(player, pip).catch(() => {}); });
      return;
    }

    if (id === "pip:menu") {
      system.run(() => { openProgramsMenu(player, pip).catch(() => {}); });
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
    console.warn("[PIP] Loaded. Phase 5 ready - sensors live (pip.scan/blocked). Code with /scriptevent pip:code.");
  }, 20);
}

setup();
