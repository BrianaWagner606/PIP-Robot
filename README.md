# 🤖 Programmable Python Robot (PIP)

A Minecraft **Bedrock** add-on where you program a cute robot named **PIP** in
Python-style code — *in the game* — learning to code by teaching PIP to mine,
build, farm, and explore.

> **Status:** Phase 0 — the add-on loads and runs. PIP can say hello. The robot,
> editor, and Python interpreter come next (see [BLUEPRINT.md](BLUEPRINT.md)).

---

## What's here

```
pip_robot_bp/    Behavior pack (game logic / scripts)
pip_robot_rp/    Resource pack (PIP's model + textures — coming in Phase 1)
BLUEPRINT.md     The full design + phased build plan
```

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
