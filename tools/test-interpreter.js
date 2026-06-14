// Unit tests for the Python-subset interpreter. Run: node tools/test-interpreter.js
import { runPython } from "../pip_robot_bp/scripts/interpreter.js";

let pass = 0;
let fail = 0;

// Run a program with a fake robot that records actions as single letters.
function run(src) {
  const actions = [];
  const out = [];
  const api = {
    pip: {
      forward: () => actions.push("F"),
      turn: () => actions.push("R"),
      left: () => actions.push("L"),
      mine: () => actions.push("M"),
      up: () => actions.push("U"),
      down: () => actions.push("D"),
      place: () => actions.push("P")
    },
    print: (s) => out.push(s)
  };
  const res = runPython(src, api, { maxSteps: 200000, maxActions: 8000 });
  return { res, actions: actions.join(""), out };
}

function eq(name, src, want) {
  const got = run(src).actions;
  if (got === want) { pass += 1; console.log("ok   ", name); }
  else { fail += 1; console.log("FAIL ", name, "\n      got ", JSON.stringify(got), "want", JSON.stringify(want)); }
}
function out(name, src, want) {
  const got = run(src).out.join(",");
  if (got === want) { pass += 1; console.log("ok   ", name); }
  else { fail += 1; console.log("FAIL ", name, "\n      got ", JSON.stringify(got), "want", JSON.stringify(want)); }
}
function errs(name, src) {
  const r = run(src).res;
  if (!r.ok) { pass += 1; console.log("ok   ", name, "->", r.error); }
  else { fail += 1; console.log("FAIL ", name, "(expected an error)"); }
}
function oks(name, src) {
  const r = run(src).res;
  if (r.ok) { pass += 1; console.log("ok   ", name); }
  else { fail += 1; console.log("FAIL ", name, "->", r.error); }
}

eq("single call", "pip.forward()", "F");
eq("sequence", "pip.forward()\npip.mine()\npip.turn()", "FMR");
eq("inline semicolons", "pip.forward(); pip.turn()", "FR");
eq("for range(n)", "for i in range(3):\n  pip.forward()", "FFF");
eq("for inline suite", "for i in range(4): pip.forward(); pip.turn()", "FRFRFRFR");
eq("variable in range", "n = 2\nfor i in range(n):\n  pip.forward()", "FF");
eq("nested loops", "for i in range(2):\n  for j in range(2):\n    pip.forward()", "FFFF");
eq("range(start,stop)", "for i in range(1,4): pip.mine()", "MMM");
eq("range(start,stop,step)", "for i in range(0,6,2): pip.up()", "UUU");
eq("if true", "if 1 < 2:\n  pip.forward()\nelse:\n  pip.mine()", "F");
eq("if false", "if 5 < 2:\n  pip.forward()\nelse:\n  pip.mine()", "M");
eq("elif chain", "x=2\nif x==1: pip.forward()\nelif x==2: pip.turn()\nelse: pip.mine()", "R");
eq("while loop", "i=0\nwhile i<3:\n  pip.forward()\n  i = i + 1", "FFF");
eq("while + break", "i=0\nwhile True:\n  pip.forward()\n  i += 1\n  if i == 2: break", "FF");
eq("continue", "for i in range(3):\n  if i == 1: continue\n  pip.forward()", "FF");
eq("def + calls", "def go(): pip.forward()\ngo()\ngo()", "FF");
eq("def + return", "def two(): return 2\nfor i in range(two()): pip.mine()", "MM");
eq("def with param", "def line(n):\n  for i in range(n): pip.forward()\nline(3)", "FFF");
eq("recursion", "def f(n):\n  if n > 0:\n    pip.forward()\n    f(n - 1)\nf(3)", "FFF");
eq("list iteration", "for x in [1, 2, 3]: pip.up()", "UUU");
eq("arithmetic", "n = (2 + 3) * 2\nfor i in range(n): pip.forward()", "FFFFFFFFFF");
eq("modulo branch", "for i in range(4):\n  if i % 2 == 0: pip.forward()\n  else: pip.turn()", "FRFR");
eq("and/or", "if 1 and 0:\n  pip.forward()\nif 1 or 0:\n  pip.mine()", "M");
eq("not", "if not False: pip.up()", "U");

out("print number", "print(1 + 2)", "3");
out("print string", "print('a' + 'b')", "ab");
out("print bool", "print(2 > 1)", "True");

errs("infinite loop is capped", "while True:\n  pip.forward()");
errs("undefined name", "pip.move(speed)");
errs("syntax error (missing colon)", "for i in range(3) pip.forward()");
errs("unknown pip method", "pip.fly()");
errs("division by zero", "x = 1 / 0");

oks("comment + blank lines", "# a program\n\npip.forward()\n\n# done\npip.turn()");

// ---- sensors (live values fed back into the program) ----
function runSensors(src, sensors) {
  const actions = [];
  const api = {
    pip: {
      forward: () => actions.push("F"),
      turn: () => actions.push("R"),
      left: () => actions.push("L"),
      mine: () => actions.push("M"),
      up: () => actions.push("U"),
      down: () => actions.push("D"),
      place: () => actions.push("P"),
      ...sensors
    },
    print: () => {}
  };
  const res = runPython(src, api, { maxSteps: 200000, maxActions: 8000 });
  return { res, actions: actions.join("") };
}
function eqs(name, src, sensors, want) {
  const got = runSensors(src, sensors).actions;
  if (got === want) { pass += 1; console.log("ok   ", name); }
  else { fail += 1; console.log("FAIL ", name, "\n      got ", JSON.stringify(got), "want", JSON.stringify(want)); }
}

eqs("scan == triggers mine", "if pip.scan() == 'stone': pip.mine()", { scan: () => "stone" }, "M");
eqs("scan != takes else", "if pip.scan() == 'air':\n  pip.forward()\nelse:\n  pip.mine()", { scan: () => "stone" }, "M");
eqs("blocked? dig else step", "if pip.blocked():\n  pip.mine()\nelse:\n  pip.forward()", { blocked: () => false }, "F");
// dig forward while blocked: sensor returns true 3 times then false
eqs("while sensor loop", "while pip.blocked():\n  pip.mine()\n  pip.forward()",
  (() => { let n = 0; return { blocked: () => (n++ < 3) }; })(), "MFMFMF");

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
