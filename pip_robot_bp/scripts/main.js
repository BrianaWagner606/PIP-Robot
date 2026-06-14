// ============================================================
//  PIP — Programmable Python Robot  ·  Behavior Pack entry
// ============================================================
// Phase 0: prove the add-on loads and a script runs in-world.
// Next phases (see BLUEPRINT.md):
//   1) PIP entity that moves/digs on a debug command
//   2) block-based editor + tick-based action queue
//   3) the TypeScript/JS Python-subset interpreter
// ============================================================

import { system, world } from "@minecraft/server";

function bootstrap() {
  // Greet players when they join, so it's obvious the add-on is active.
  world.afterEvents.playerSpawn.subscribe((event) => {
    if (!event.initialSpawn) {
      return;
    }
    event.player.sendMessage("§b[PIP]§r Hi! I'm PIP, your programmable robot. (Phase 0 — I can load and talk so far!)");
  });

  // A one-time heartbeat in the server/content log to confirm scripts run.
  system.runTimeout(() => {
    console.warn("[PIP] Loaded. Programmable Python Robot v0.1.0 is running.");
  }, 20);
}

bootstrap();
