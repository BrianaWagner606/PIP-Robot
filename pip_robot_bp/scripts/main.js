// ============================================================
//  PIP — Programmable Python Robot  ·  Behavior Pack entry
// ============================================================
// Phase 2: build a program out of colored blocks, and PIP runs it
// one action per tick (a real action queue). It also prints the
// equivalent Python - the bridge to the real interpreter (Phase 3).
//
// Build a program: stack colored concrete in a column, bottom = first step:
//   lime   = forward      yellow = turn        red    = mine
//   lt blue= up           blue   = down        orange = place
// Then LOOK at the bottom block and run:  /scriptevent pip:run
//
// Also (debug):  pip:spawn  pip:forward  pip:turn  pip:mine  pip:come  pip:help
// ============================================================

import { system, world } from "@minecraft/server";
import { ActionFormData, ModalFormData } from "@minecraft/server-ui";
import { runPython } from "./interpreter.js";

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

// ---- A single running program (MVP: one at a time) ----
const queue = [];
let activePip = null;
let activePlayer = null;
let tickCounter = 0;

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
  queue.length = 0;
  for (const step of steps) {
    queue.push(step.action);
  }
  activePip = pip;
  activePlayer = player;
  tickCounter = 0;
  setPipStatus(pip, "run");

  say(player, `Running your program (${steps.length} steps):`);
  player.sendMessage("§8--- equivalent Python ---");
  player.sendMessage("§7" + steps.map((s) => s.py).join("\n§7"));
}

// ---- Run real Python: interpret -> action list -> play through the queue ----
function runPythonProgram(player, pip, source) {
  const actionList = [];
  const api = {
    pip: {
      forward: () => actionList.push("forward"),
      turn: () => actionList.push("turn"),
      right: () => actionList.push("turn"),
      left: () => actionList.push("left"),
      mine: () => actionList.push("mine"),
      up: () => actionList.push("up"),
      down: () => actionList.push("down"),
      place: () => actionList.push("place")
    },
    print: (text) => player.sendMessage(`§7${text}`)
  };

  const result = runPython(source, api, { maxSteps: 50000, maxActions: 500 });
  if (!result.ok) {
    setPipStatus(pip, "error");
    say(player, `§cOops: ${result.error}`);
    return;
  }
  if (actionList.length === 0) {
    say(player, "Ran your code - but it didn't move me. Try pip.forward()!");
    return;
  }

  queue.length = 0;
  for (const a of actionList) {
    queue.push(a);
  }
  activePip = pip;
  activePlayer = player;
  tickCounter = 0;
  setPipStatus(pip, "run");
  say(player, `§aRunning your Python (${actionList.length} steps)...`);
}

async function showCodeForm(player, pip, prefillCode, prefillName) {
  const code0 = prefillCode ?? lastCodeByPlayer.get(player.id) ?? SAMPLE_CODE;
  const form = new ModalFormData()
    .title("PIP — write Python")
    .textField(
      "Code: pip.forward() turn() left() mine() up() down() place()\nUse for / if / while / def. Separate steps with ; or new lines.",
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
    if (queue.length === 0) {
      return;
    }
    tickCounter += 1;
    if (tickCounter < TICKS_PER_ACTION) {
      return;
    }
    tickCounter = 0;

    if (!isUsable(activePip)) {
      queue.length = 0;
      say(activePlayer, "Lost track of PIP - program stopped.");
      return;
    }

    const action = queue.shift();
    try {
      performAction(activePip, action);
    } catch {
      /* keep going; a single failed step shouldn't crash the run */
    }

    if (queue.length === 0) {
      setPipStatus(activePip, "idle");
      say(activePlayer, "§aProgram finished!");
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
      queue.length = 0;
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
    console.warn("[PIP] Loaded. Phase 4 ready - save programs with /scriptevent pip:code, manage them with pip:menu.");
  }, 20);
}

setup();
