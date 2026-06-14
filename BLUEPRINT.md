# Programmable Python Robot — Bedrock Add-On Blueprint

**One-line concept:** A Bedrock add-on that gives the player a cute, customizable robot ("PIP") they program in Python-style code *in-game*, learning programming as they teach the robot to mine, build, farm, and explore.

**The honest headline:** Bedrock add-ons script **only in JavaScript/TypeScript**, inside Mojang's sandboxed Script API. You **cannot embed a real CPython interpreter in the game** the way the Java version could with GraalPy. So "teach real Python" on Bedrock is solved one of two ways (below), and the realistic, shippable answer is a hybrid. Everything else — the robot, the learning progression, the scope — carries over.

---

## 1. The robot — design direction

"A little like WALL-E but unique." Borrow the archetype (small, boxy, expressive, treaded, binocular-ish), make it original.

**Name:** `PIP` (Python's installer + "small"). Alternatives: BYTE, SPROCKET, PY-LO.

**Original design spec:**
- Rounded-cube body on chunky **tank treads** (later: swappable **hover-disc** base as an upgrade).
- A single wide **visor screen** with expressive pixel eyes/emotes (happy, confused, error X_X, thinking …). Cheap to animate via texture/UV swaps.
- A **chest screen** showing run status (▶ running / ⏸ idle / ⚠ error) — unique and genuinely useful.
- One retractable **arm with swappable tool-heads** (pickaxe, hand, scanner, planter) that changes with the action.
- Antenna + accent lights that pulse while executing. Teal body, coral accents, recolorable.
- **Customization** as progression reward: paint, decals, tool-heads, base type, eye styles.

**Bedrock model pipeline:** model + texture + animate in **Blockbench** → export **geometry JSON** + **animations** + **render/animation controllers** → wire into the **resource pack** entity files; spawn/behavior defined in the **behavior pack** entity JSON; logic driven by `@minecraft/server` scripts.

---

## 2. The core question on Bedrock: how do you "run Python"?

The Script API runs JS/TS only, sandboxed by Minecraft. Real Python therefore comes from one of these:

### Option A — Bundle a Python-subset interpreter written in TypeScript ✅ *recommended core*
Write a small Python interpreter in TS (lexer → parser → AST → evaluator) that runs **inside** `@minecraft/server`. It reads the player's Python text and maps it to robot API calls.
- **Pros:** works **everywhere Bedrock add-ons work** — single-player, Realms, mobile, console; no internet, no server. Safe by construction (the only things "Python" can do are the robot methods you expose). Teaches the transferable core of Python: variables, `for`/`while`, `if/else`, functions, lists, expressions.
- **Cons:** it's a **subset**, not full CPython — no stdlib, no `pip`, no imports. Writing the interpreter is the single hardest sub-task. (But it's *also* a standout portfolio artifact: "I built a Python interpreter in TypeScript.")
- **Note on shortcuts:** pure-JS Python engines exist (Skulpt, Brython, Filbert), but they assume browser globals and are large; porting them into Bedrock's restricted module sandbox is impractical. A focused, purpose-built subset interpreter is the reliable path. Use them as *reference reading*, not dependencies.

### Option B — Real CPython via an external bridge on Bedrock Dedicated Server (BDS)
Run a **BDS** server. Use `@minecraft/server-net` (BDS-only) to POST the player's Python to an **external sandbox service you host** (e.g., FastAPI/Flask running CPython under strict limits — subprocess/container, time/memory caps, no filesystem/network). The service returns a list of robot commands; the add-on plays them out.
- **Pros:** **real CPython**, real language semantics, optional real libraries. Sandboxing happens on *your* server where you fully control it. **This is the exact pattern the Study Quiz add-on already uses for its LLM calls** — same `@minecraft/server-net` plumbing.
- **Cons:** requires running BDS **and** hosting the Python executor. **Does not work in vanilla single-player or on Realms** (server-net is BDS-only). So it's a "hosted experience," ideal for a portfolio demo or classroom, not a download-and-play file.

### ✅ Recommended: the hybrid
Build **Option A** first so the add-on is genuinely shippable and self-contained, then add **Option B** as an optional **"Real Python (Pro) mode"** that activates on a BDS. Same front-end (editor + robot, identical robot API), swappable execution backend.

---

## 3. Where does the player type the code? (Bedrock's hardest UX problem)

`@minecraft/server-ui` only offers simple pop-up forms (Action/Modal/Message) — **no real multiline code editor.** Options, roughly easiest → richest:

1. **ModalFormData text field** — a single text box treated as a script. Functional for short programs; cramped. Good enough for an MVP.
2. **Block-based "physical" editor (recommended & very Bedrock-native):** place special **instruction blocks/signs** in the world representing commands (`move`, `turn`, `loop ×N start/end`, `if block ahead`). The add-on reads the sequence and executes it — *and shows the equivalent Python* on PIP's chest screen or in chat. This solves the no-editor problem **and** doubles as a beginner block-mode, teaching the structure of Python visually.
3. **Book/chat-driven input** — paste or type lines; clunky but workable.
4. **External companion web editor (BDS + net only):** player writes Python in a browser; it's sent to the server. Pairs with Option B's Pro mode.
5. **JSON-UI custom screens (resource pack):** powerful but hacky and can't cleanly bind free text to scripts — *not* recommended for a first project.

**Recommendation:** ship **block-based editor (#2)** as the primary in-game experience, with **ModalForm text (#1)** as a "type raw Python" path for advanced users, and the **web editor (#4)** reserved for Pro mode.

---

## 4. Recommended tech stack (Bedrock)

| Layer | Choice | Notes |
|---|---|---|
| Format | **Behavior Pack + Resource Pack** (`.mcaddon`) | The two halves of every add-on. |
| Target | Current Bedrock (~1.26.x) | Match the Script API version you depend on. |
| Scripting | **TypeScript**, compiled to JS (JS-first is fine to start) | Type-safe; ships as JS in the behavior pack. |
| Core module | `@minecraft/server` (stable 2.x) | World/entity/block/player interaction. |
| UI module | `@minecraft/server-ui` | Pop-up forms (limited — see §3). |
| Pro-mode modules | `@minecraft/server-net` + `@minecraft/server-admin` | **BDS only**, must be enabled; for Option B. |
| Build pipeline | **Regolith** or **bridge.** + **esbuild/tsc** (optional) | Standard Bedrock add-on toolchains. |
| Robot model | **Blockbench** | Geometry, textures, animations for PIP. |
| Persistence | **Dynamic properties** | Save scripts/robot state on the entity/world. |
| Python execution | **TS subset interpreter** (A) and/or **CPython sandbox service** (B) | Hybrid recommended. |
| Distribution | **`.mcaddon`** via MCPEDL / itch.io / your site | |
| Versioning | **Git + GitHub** | public repo is part of the value. |

---

## 5. Architecture flow

```
Player builds a program (block-editor sequence  OR  raw Python text)
        │
        ▼
[Parser]
   ├── Option A: TS subset interpreter (in-game, client-safe)
   └── Option B: POST text → BDS → @minecraft/server-net → CPython sandbox service
        │
        ▼
Program calls pip.forward(), pip.mine(), pip.scan() ...
        │
        ▼
Robot API turns each call into a QUEUED action
        │
        ▼
[PIP entity] runs one action per tick (system.runInterval), updates visor/animation
        │
        ▼
Sensor calls (scan/inspect) return block/entity data back into the program
```

Cooperative, tick-based execution is essential: a player's `while True:` must **never** block the script engine. Interpret in small time-sliced steps; cap total steps/time; the robot performs queued actions across ticks via `system.runInterval`.

---

## 6. Safety & sandboxing

- **Option A:** safe by construction — the interpreter only exposes the robot methods; no access to `@minecraft/server` internals, files, or net. Still cap steps/time to prevent runaway loops freezing the engine.
- **Option B:** the real risk lives on the server. Sandbox CPython hard: separate process/container, CPU+memory+wall-clock limits, no filesystem, no outbound network, no dangerous builtins, kill on timeout. Treat all incoming code as hostile.
- Either way: validate/limit program length and execution budget; surface errors to PIP's visor + chat instead of crashing.

---

## 7. The learning design (the actual product)

Each new concept unlocks a new robot capability:

1. **One command** → `pip.forward()` moves the robot. (Calls/statements.)
2. **Sequences** → ordered commands. (Flow.)
3. **Variables** → `steps = 5`. (Names/values.)
4. **Loops** → `for i in range(10): pip.forward()`. (Iteration — instantly visual.)
5. **Conditionals + sensors** → `if pip.scan() == "stone": pip.mine()`. (Booleans/branching/return values.)
6. **Functions** → `def dig_tunnel(n): ...`. (Abstraction/reuse.)
7. **Lists / data** → blueprints, patterns.
8. **Stretch** → simple state machines for autonomous behavior.

**Delivery:**
- A **lesson/quest item or form** with goal + hint + a checker that inspects the world or robot state to auto-grade ("carve a 5×5 room," "farm this field," "build this tower").
- The **block-based editor** makes early lessons tactile, then graduates learners to typing the equivalent Python.
- Optional (Pro mode): auto-generate challenges/hints with the Claude API via the same `@minecraft/server-net` path the Study Quiz add-on uses.

---

## 8. Scope (MoSCoW)

**Must (MVP / v0.1):** PIP entity that spawns/renders/moves on the grid; robot API (move, turn, up/down, mine, place, scan); **block-based editor** to compose a program; the **TS subset interpreter** running it safely; scripts persist via dynamic properties.

**Should (v0.x):** raw-Python ModalForm input; richer interpreter (functions, lists); errors on visor + chat; energy/fuel pacing; 5–8 auto-graded lessons; basic customization.

**Could (v1+):** **Pro mode** (BDS + CPython bridge + web editor); sensors (mobs, inventory, light); multiple robots; Claude-generated challenges; deep cosmetics.

**Won't (v1):** full CPython/pip in single-player (impossible on-device — that's Pro mode only); Marketplace release; JSON-UI custom editor.

---

## 9. Phased build plan

**Phase 0 — Setup (½–1 day):** scaffold behavior + resource pack; build; confirm a `world.sendMessage` script runs.

**Phase 1 — PIP entity, manually driven (3–6 days):** model PIP in Blockbench; define the entity (behavior + resource); grid movement + dig/place driven by a debug command — *no "Python" yet*. Prove the robot acts.

**Phase 2 — Block-based editor + action queue (4–7 days):** placeable instruction blocks/signs; read the sequence; queue actions; run them via `system.runInterval`. First real "program" runs.

**Phase 3 — The interpreter (the big one, 7–14 days):** build the TS Python-subset interpreter (lexer→parser→AST→evaluator) for variables, `for`/`while`, `if/else`, functions, lists. Wire its calls to the robot API. Add step/time caps.

**Phase 4 — Editor polish + persistence (3–6 days):** ModalForm "raw Python" path; save/load scripts via dynamic properties; errors to visor + chat.

**Phase 5 — Sensors & interaction (3–6 days):** `scan()/inspect()`, mob/inventory queries — enables `if`-driven behavior.

**Phase 6 — Learning layer (5–10 days):** lessons/quests, 5–8 auto-graded challenges with objective criteria, hints.

**Phase 7 — Pro mode (optional, later):** BDS + `@minecraft/server-net` → CPython sandbox service + web editor.

**Phase 8 — Polish & release:** customization, animations, sounds, balance; demo GIF/trailer; package `.mcaddon`; publish + tag a GitHub release.

Ship the MVP (Phases 0–4) as a standalone milestone before the learning layer.

---

## 10. Resources (curated, Bedrock)

**Official creator docs**
- Microsoft Learn — Minecraft Creator docs (Script API, entities, packs): `learn.microsoft.com/minecraft/creator`
- Script Module Versioning + Scripting V2 overview (Microsoft Learn)
- `@minecraft/server` type definitions on **npm**

**Community wikis**
- Bedrock Wiki / Bedrock-OSS: `wiki.bedrock.dev` and `github.com/Bedrock-OSS/bedrock-wiki`
- Script API reference mirrors (e.g., jaylydev scriptapi-docs)

**Tooling**
- **Blockbench** — model/animate PIP: `blockbench.net`
- **bridge.** — add-on IDE: `bridge-core.app`
- **Regolith** — build pipeline

**Python execution references**
- "Crafting Interpreters" (Nystrom) — the canonical guide for lexer→parser→evaluator; map it to a Python subset.
- Pure-JS Python engines to read for ideas (not bundle): Skulpt, Brython, Filbert.

**Inspiration**
- CC: Tweaked (Java) turtle API — mirror its `forward/dig/turnLeft` shape for `pip.*`: `tweaked.cc/module/turtle.html`
- Minecraft Education "Code Builder" + Agent: `education.minecraft.net`
- Al Sweigart, *Coding with Minecraft*.

---

## 11. Portfolio framing

- *"Wrote a Python-subset interpreter in TypeScript (lexer/parser/AST/evaluator) running inside Minecraft Bedrock's sandboxed Script API."*
- *"Designed an optional dedicated-server bridge to a sandboxed CPython service via `@minecraft/server-net`."*
- *"Built objective, auto-graded coding challenges."*
- Demo asset: a clip of dragging/typing a `for` loop and watching PIP dig a tunnel.

---

## 12. Risks & de-risking

| Risk | De-risk |
|---|---|
| Interpreter is a big build | Start with a *tiny* grammar (`pip.x()` + `for` + `if`); expand. Lean on "Crafting Interpreters." |
| No native code editor | Lead with the block-based editor; treat raw-text Python as secondary. |
| Player code freezing the engine | Time-slice interpretation + hard step/time caps from Phase 3. |
| Wanting "real pip/libraries" in single-player | Set expectations: that's Pro mode (BDS) only. |
| Script API version churn | Pin `@minecraft/server` version in the manifest; prefer stable track. |
| Scope creep | Ship Phases 0–4 as the MVP before lessons or Pro mode. |

---

## 13. Suggested first week

1. **Day 1:** Scaffold the add-on; confirm a script runs in-world.
2. **Days 2–4:** Model PIP in Blockbench; add the entity + renderer; make it move and dig via a debug command.
3. **Days 5–7:** Stand up the block-based editor + action queue so a placed sequence makes PIP move. Capture it on video.

---

### Java vs Bedrock — the one-paragraph difference
On **Java/Fabric**, you could embed **real Python (GraalPy) inside the game**, sandbox it, and ship one self-contained file. On **Bedrock**, the game scripts only in JS/TS, so real Python must come from a **TS subset interpreter you bundle** (works everywhere, "real-ish" Python) and/or a **CPython service behind a dedicated-server bridge** (real Python, hosted only). Bedrock wins on reach (mobile/console/Realms, easy `.mcaddon` install); Java wins on "real Python, offline, one file." The hybrid Bedrock plan above gets you most of the way to both.
