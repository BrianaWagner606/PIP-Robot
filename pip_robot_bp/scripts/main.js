// ============================================================
//  PIP — Programmable Python Robot  ·  Behavior Pack entry
// ============================================================
// Phase 1: PIP is a real entity you can spawn, move, turn, and
// dig with, driven by debug commands. No "Python" yet - this just
// proves the robot acts. The block editor + interpreter come next.
//
// Debug commands (run in chat):
//   /scriptevent pip:spawn     - spawn PIP in front of you
//   /scriptevent pip:forward   - step PIP one block the way it faces
//   /scriptevent pip:turn      - turn PIP 90 degrees
//   /scriptevent pip:mine      - PIP breaks the block in front of it
//   /scriptevent pip:come      - teleport PIP to you
// ============================================================

import { system, world } from "@minecraft/server";

const PIP_TYPE = "pip:robot";

// Four grid headings: which way is "forward" and the matching yaw.
//   0 = south (+Z), 1 = west (-X), 2 = north (-Z), 3 = east (+X)
const HEADINGS = [
  { dx: 0, dz: 1, yaw: 0 },
  { dx: -1, dz: 0, yaw: 90 },
  { dx: 0, dz: -1, yaw: 180 },
  { dx: 1, dz: 0, yaw: 270 }
];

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
    /* setRotation may not be available on some builds */
  }
}

// PIP's current block cell (floored x/z, kept at its own y).
function pipCell(pip) {
  const loc = pip.location;
  return { x: Math.floor(loc.x), y: Math.floor(loc.y), z: Math.floor(loc.z) };
}

function stepForward(pip) {
  const h = HEADINGS[getHeading(pip)];
  const cell = pipCell(pip);
  pip.teleport(
    { x: cell.x + 0.5 + h.dx, y: pip.location.y, z: cell.z + 0.5 + h.dz },
    { dimension: pip.dimension, keepVelocity: false }
  );
}

function mineForward(pip) {
  const h = HEADINGS[getHeading(pip)];
  const cell = pipCell(pip);
  const target = { x: cell.x + h.dx, y: cell.y, z: cell.z + h.dz };
  const block = pip.dimension.getBlock(target);
  if (block && !block.isAir) {
    block.setType("minecraft:air");
    return true;
  }
  return false;
}

function say(player, message) {
  if (player) {
    player.sendMessage(`§b[PIP]§r ${message}`);
  }
}

function setup() {
  world.afterEvents.playerSpawn.subscribe((event) => {
    if (!event.initialSpawn) {
      return;
    }
    say(event.player, "Hi! Spawn me with §a/scriptevent pip:spawn§r, then try pip:forward, pip:turn, pip:mine.");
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

    if (id === "pip:spawn") {
      const cell = pipCell(player);
      const front = { x: cell.x + 0.5, y: player.location.y, z: cell.z + 1.5 };
      try {
        const pip = player.dimension.spawnEntity(PIP_TYPE, front);
        setHeading(pip, 0);
        say(player, "Spawned! I'm ready for commands.");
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

    if (id === "pip:forward") {
      stepForward(pip);
    } else if (id === "pip:turn") {
      setHeading(pip, getHeading(pip) + 1);
      say(player, "Turned.");
    } else if (id === "pip:mine") {
      say(player, mineForward(pip) ? "Mined the block ahead." : "Nothing to mine ahead.");
    } else if (id === "pip:come") {
      pip.teleport(player.location, { dimension: player.dimension });
      say(player, "Coming to you!");
    }
  });

  system.runTimeout(() => {
    console.warn("[PIP] Loaded. Phase 1 ready - spawn with /scriptevent pip:spawn.");
  }, 20);
}

setup();
