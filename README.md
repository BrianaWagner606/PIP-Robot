# 🤖 Programmable Python Robot (PIP)

A Minecraft **Bedrock** add-on where you program a cute robot named **PIP** in
Python-style code — *in the game* — learning to code by teaching PIP to mine,
build, farm, and explore.

> **Status:** Phase 6 — a real little **learn-to-code game**. Program PIP in
> **real Python** that **reacts to the world** (a from-scratch lexer → parser →
> generator-based evaluator, 37 unit tests), save/load programs, and work through
> **5 auto-graded lessons** (calls → loops → turns → mining → sensors) that prep
> an area, give a goal + hint + starter code, and check your solution against the
> world. Up next: optional "Pro mode" (real CPython) + polish
> (see [BLUEPRINT.md](BLUEPRINT.md)).

---

## What's here

```
pip_robot_bp/    Behavior pack (game logic / scripts)
  scripts/interpreter.js   The Python-subset interpreter (pure JS, unit-tested)
  scripts/main.js          Robot entity, action queue, in-game commands
pip_robot_rp/    Resource pack (PIP's model + texture)
tools/           Build + interpreter test suite
BLUEPRINT.md     The full design + phased build plan
```

## Program PIP

Spawn PIP with `/scriptevent pip:spawn`, then either:
- **Type Python** — `/scriptevent pip:code` opens an editor. Example:
  ```python
  for i in range(4):
      pip.forward()
      pip.turn()
  ```
- **Stack blocks** — colored concrete as instructions, then `/scriptevent pip:run`.

The interpreter has its own tests: `npm test` (or `node tools/test-interpreter.js`).

## Try it (Phase 0)

This is a normal Bedrock add-on. To load it the simple way:

1. Copy `pip_robot_bp` and `pip_robot_rp` into your Bedrock world (or a Bedrock
   Dedicated Server's pack folders).
2. Enable both packs on the world.
3. Join — PIP greets you, and the server/content log shows `[PIP] Loaded.`

## The plan

PIP is built in phases (details in [BLUEPRINT.md](BLUEPRINT.md)):

1. **Entity** — PIP moves and digs on a debug command.
2. **Block editor** — place instruction blocks; PIP runs the sequence.
3. **Interpreter** — a small Python interpreter (lexer → parser → evaluator)
   written in JS/TS that turns real Python into PIP's actions.
4. **Lessons** — auto-graded coding challenges.

The headline portfolio piece: *a Python-subset interpreter running inside
Minecraft Bedrock's sandboxed Script API.*

---

Made with 🤖💚
