# PIP Browser Code Editor (Pro mode)

A real code editor in your web browser — syntax highlighting, scrolling, full
multi-line — that runs Python on PIP in the game.

Minecraft blocks single-player add-ons from any networking, so the editor talks
to PIP through a **Bedrock Dedicated Server (BDS)**. You play on that server and
keep a small local "bridge" program running.

```
 your browser            bridge (Node)              Minecraft BDS
 ┌──────────────┐  POST   ┌──────────────┐  GET    ┌──────────────┐
 │ code editor  │ ──────► │  mailbox     │ ◄────── │ PIP add-on   │
 │ (localhost)  │ ◄────── │  /api/...    │ ──────► │ server-net   │
 └──────────────┘  output └──────────────┘  result └──────────────┘
```

## Easiest: one-click launcher

Double-click **`start-pip.bat`** in the project root. It refreshes PIP on your
server, switches the server to the PIP world, starts the editor bridge, opens
the browser, and runs the server — then switches the world **back** when you
type `stop`, so your Study Quiz world is untouched. First run asks once for your
server folder and remembers it.

The manual steps below explain what that launcher does under the hood.

## One-time setup

1. **Build the server packs**
   ```powershell
   powershell -File tools\build-server.ps1
   ```
   This creates `dist\bds-packs\` with `behavior_packs\pip_robot_bp` and
   `resource_packs\pip_robot_rp` (the server build, with the bridge).

2. **Copy those two folders into your BDS**
   - `dist\bds-packs\behavior_packs\pip_robot_bp`  →  `<BDS>\behavior_packs\`
   - `dist\bds-packs\resource_packs\pip_robot_rp`  →  `<BDS>\resource_packs\`

3. **Allow networking for scripts** — open `<BDS>\config\default\permissions.json`
   and make sure it lists `@minecraft/server-net`:
   ```json
   { "allowed_modules": ["@minecraft/server", "@minecraft/server-ui", "@minecraft/server-net"] }
   ```

4. **Enable the packs on a world.** Easiest: use a **new** world so it doesn't mix
   with anything else. In that world folder add/merge these files:

   `worlds\<level-name>\world_behavior_packs.json`
   ```json
   [ { "pack_id": "5d9c1b33-1d2a-44df-b735-346deeb1262a", "version": [0, 6, 5] } ]
   ```
   `worlds\<level-name>\world_resource_packs.json`
   ```json
   [ { "pack_id": "e60cbe34-a81b-4e16-ac20-02c0838589c1", "version": [0, 6, 5] } ]
   ```

## Each time you want to code

1. **Start the bridge** — double-click `tools\bridge\start-bridge.bat`
   (or run `node tools\bridge\server.js`). Leave the window open.
2. **Open the editor** in your browser: <http://localhost:8080>
3. **Start the BDS** and join the world. The editor's dot turns green
   ("PIP connected") once the server is up.
4. In game: `/scriptevent pip:spawn`
5. In the browser: write Python, click **▶ Run on PIP** (or Ctrl/Cmd+Enter).
   Output and errors stream back into the editor's console panel.
   **■ Stop** ends a running job (e.g. a `while True:` follower).

## Notes
- The bridge binds to `127.0.0.1:8080` (same machine only — nothing is exposed
  to the internet). Change the port with `set PIP_BRIDGE_PORT=8090` before
  launching if 8080 is taken (and update `BASE` in `scripts/bridge.js` to match).
- The editor loads CodeMirror from a CDN; offline, it falls back to a plain
  (still working) text area.
- Single-player play is unaffected — it uses the normal `PIP-Robot.mcaddon`,
  which never loads the bridge or server-net.
