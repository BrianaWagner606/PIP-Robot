// ============================================================
//  PIP — Dedicated-server entry point
// ============================================================
// Used only by the server build (manifest.server.json). Loads the full game
// (main.js) and then the browser-editor bridge (bridge.js, which needs
// @minecraft/server-net). The single-player build uses main.js directly and
// never touches this file or server-net.
// ============================================================

import "./main.js";
import "./bridge.js";
