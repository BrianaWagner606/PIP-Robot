// ============================================================
//  PIP Bridge — local web IDE <-> Minecraft (dedicated server)
// ============================================================
// A tiny dependency-free Node server. It serves a real code editor in your
// browser and acts as a mailbox between that editor and PIP running on a
// Bedrock Dedicated Server:
//
//   browser  --POST /api/submit-->  [bridge]  <--GET /api/pending--  PIP (game)
//   browser  <--GET /api/output--   [bridge]  <--POST /api/output--  PIP (game)
//
// The game can only make OUTBOUND http calls (via @minecraft/server-net), so it
// polls this bridge for new code and posts results back. Same machine only —
// bind to localhost. Run:  node tools/bridge/server.js   (then open the URL)
// ============================================================

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PIP_BRIDGE_PORT || 8080);
const HOST = "127.0.0.1";
const INDEX = path.join(HERE, "index.html");

// ---- shared mailbox state ----
let pendingCode = null;       // code waiting for the game to pick up
let stopRequested = false;    // browser asked to stop the running program
let lastPoll = 0;             // last time the game polled (ms) -> "connected"
const outLog = [];            // { seq, text, kind }
let seq = 0;
const MAX_LOG = 500;

function pushOut(text, kind = "log") {
  seq += 1;
  outLog.push({ seq, text: `${text}`, kind });
  if (outLog.length > MAX_LOG) {
    outLog.splice(0, outLog.length - MAX_LOG);
  }
}

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 200000) {
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const route = url.pathname;

  // --- editor page ---
  if (req.method === "GET" && (route === "/" || route === "/index.html")) {
    fs.readFile(INDEX, (err, buf) => {
      if (err) {
        res.writeHead(500);
        res.end("index.html missing");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(buf);
    });
    return;
  }

  // --- browser -> bridge: queue code for the game ---
  if (req.method === "POST" && route === "/api/submit") {
    const body = await readJson(req);
    const code = `${body.code ?? ""}`;
    if (!code.trim()) {
      send(res, 400, { ok: false, error: "empty" });
      return;
    }
    pendingCode = code;
    stopRequested = false;
    const lines = code.split("\n").length;
    pushOut(`> sent ${lines} line${lines === 1 ? "" : "s"} to PIP`, "sent");
    send(res, 200, { ok: true });
    return;
  }

  // --- browser -> bridge: stop the running program ---
  if (req.method === "POST" && route === "/api/stop") {
    stopRequested = true;
    pendingCode = null;
    pushOut("> stop requested", "sent");
    send(res, 200, { ok: true });
    return;
  }

  // --- game -> bridge: pick up pending code / stop flag ---
  if (req.method === "GET" && route === "/api/pending") {
    lastPoll = Date.now();
    const code = pendingCode;
    const stop = stopRequested;
    pendingCode = null;
    stopRequested = false;
    send(res, 200, { code: code ?? null, stop });
    return;
  }

  // --- game -> bridge: post output back to the browser ---
  if (req.method === "POST" && route === "/api/output") {
    const body = await readJson(req);
    pushOut(body.text ?? "", body.kind ?? "log");
    send(res, 200, { ok: true });
    return;
  }

  // --- browser -> bridge: fetch new output lines ---
  if (req.method === "GET" && route === "/api/output") {
    const since = Number(url.searchParams.get("since") || 0);
    const lines = outLog.filter((l) => l.seq > since);
    send(res, 200, { lines, last: seq });
    return;
  }

  // --- browser -> bridge: is the game connected? ---
  if (req.method === "GET" && route === "/api/status") {
    send(res, 200, {
      connected: Date.now() - lastPoll < 5000,
      pending: pendingCode != null
    });
    return;
  }

  res.writeHead(404);
  res.end("not found");
});

server.listen(PORT, HOST, () => {
  pushOut("Bridge ready. Waiting for PIP to connect…", "info");
  console.log("\n  PIP Bridge running");
  console.log(`  Open the editor:  http://localhost:${PORT}\n`);
  console.log("  Leave this window open while you code. Ctrl+C to stop.\n");
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`\n  Port ${PORT} is already in use.`);
    console.error(`  Close the other program, or run:  PIP_BRIDGE_PORT=8090 node tools/bridge/server.js\n`);
  } else {
    console.error("Bridge error:", err);
  }
  process.exit(1);
});
