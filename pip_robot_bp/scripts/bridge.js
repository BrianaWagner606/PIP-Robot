// ============================================================
//  PIP Bridge client  (DEDICATED-SERVER BUILD ONLY)
// ============================================================
// Connects PIP to the local browser editor (tools/bridge/server.js) using
// @minecraft/server-net — which only exists on a Bedrock Dedicated Server, so
// this file is NEVER loaded by the single-player build.
//
//   every ~1s:  GET  /api/pending   -> run new code (or stop) on PIP
//   on output:  POST /api/output    -> show it in the browser console
// ============================================================

import { system } from "@minecraft/server";
import { HttpRequest, HttpRequestMethod, HttpHeader, http } from "@minecraft/server-net";
import { runBridgeProgram, stopFromBridge, setBridgeOutput } from "./main.js";

const BASE = "http://127.0.0.1:8080"; // bridge runs on the same machine as the server
const POLL_TICKS = 20;                 // ~1 second between polls

async function postJson(path, obj) {
  try {
    const req = new HttpRequest(`${BASE}${path}`);
    req.method = HttpRequestMethod.Post;
    req.headers = [new HttpHeader("Content-Type", "application/json")];
    req.body = JSON.stringify(obj);
    await http.request(req);
  } catch {
    /* bridge offline — ignore */
  }
}

async function getJson(path) {
  try {
    const req = new HttpRequest(`${BASE}${path}`);
    req.method = HttpRequestMethod.Get;
    const res = await http.request(req);
    if (!res || res.status < 200 || res.status >= 300) {
      return null;
    }
    return JSON.parse(`${res.body || "{}"}`);
  } catch {
    return null;
  }
}

// Mirror PIP's run output to the browser console.
setBridgeOutput((kind, text) => { postJson("/api/output", { kind, text }); });

let busy = false;
system.runInterval(() => {
  if (busy) {
    return;
  }
  busy = true;
  getJson("/api/pending")
    .then((data) => {
      busy = false;
      if (!data) {
        return;
      }
      if (data.stop) {
        stopFromBridge();
        return;
      }
      if (data.code) {
        runBridgeProgram(`${data.code}`);
      }
    })
    .catch(() => { busy = false; });
}, POLL_TICKS);

system.runTimeout(() => {
  console.warn(`[PIP] Bridge client active — polling ${BASE} for code from the browser editor.`);
  postJson("/api/output", { kind: "info", text: "PIP connected to the game ✓" });
}, 40);
