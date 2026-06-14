// ============================================================
//  A tiny Python-subset interpreter (lexer -> parser -> evaluator)
// ============================================================
// Pure JavaScript, NO Minecraft imports - so it can be unit-tested in Node and
// reused anywhere. The evaluator is a GENERATOR-based stepper: every robot call
// (pip.forward(), pip.scan(), ...) is YIELDED to the host, which performs it
// against the live world and feeds the result back. This lets sensors read the
// real world mid-run, and lets the host pace execution so nothing ever blocks
// the game engine.
//
//   const prog = createProgram(src, { pipMethods, print, limits });
//   let input;
//   for (;;) {
//     const r = prog.next(input);          // run until the next robot call
//     if (r.error) ...; if (r.done) break;
//     input = host.perform(r.request);     // {name, args} -> return value (sensors)
//   }
//
// runPython(src, api, limits) is a convenience that drives it to completion
// synchronously (used by the tests and the block editor).
// ============================================================

// ---------- Tokens ----------
const KEYWORDS = new Set([
  "if", "elif", "else", "for", "while", "def", "return",
  "in", "and", "or", "not", "True", "False", "None",
  "pass", "break", "continue"
]);

function tokenize(src) {
  const tokens = [];
  const indent = [0];
  let i = 0;
  let line = 1;
  let atLineStart = true;
  let paren = 0;
  const n = src.length;
  const push = (type, value) => tokens.push({ type, value, line });

  while (i < n) {
    if (atLineStart && paren === 0) {
      let col = 0;
      let j = i;
      while (j < n && (src[j] === " " || src[j] === "\t")) {
        col += src[j] === "\t" ? 4 : 1;
        j += 1;
      }
      if (j >= n || src[j] === "\n" || src[j] === "#") {
        if (j < n && src[j] === "#") {
          while (j < n && src[j] !== "\n") j += 1;
        }
        if (j < n && src[j] === "\n") { line += 1; j += 1; }
        i = j;
        continue;
      }
      i = j;
      atLineStart = false;
      const top = indent[indent.length - 1];
      if (col > top) { indent.push(col); push("INDENT"); }
      else if (col < top) {
        while (indent.length > 1 && indent[indent.length - 1] > col) { indent.pop(); push("DEDENT"); }
      }
      continue;
    }

    const c = src[i];
    if (c === "\n") {
      if (paren === 0) { push("NEWLINE"); atLineStart = true; }
      line += 1; i += 1; continue;
    }
    if (c === " " || c === "\t" || c === "\r") { i += 1; continue; }
    if (c === "#") { while (i < n && src[i] !== "\n") i += 1; continue; }

    if (c >= "0" && c <= "9") {
      let s = "";
      while (i < n && ((src[i] >= "0" && src[i] <= "9") || src[i] === ".")) { s += src[i]; i += 1; }
      push("NUMBER", parseFloat(s));
      continue;
    }

    if (c === '"' || c === "'") {
      const quote = c;
      i += 1;
      let s = "";
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\" && i + 1 < n) {
          const nx = src[i + 1];
          s += nx === "n" ? "\n" : nx === "t" ? "\t" : nx;
          i += 2;
        } else { s += src[i]; i += 1; }
      }
      if (i >= n) throw new PyError("Unterminated string", line);
      i += 1;
      push("STRING", s);
      continue;
    }

    if (/[A-Za-z_]/.test(c)) {
      let s = "";
      while (i < n && /[A-Za-z0-9_]/.test(src[i])) { s += src[i]; i += 1; }
      push(KEYWORDS.has(s) ? "KEYWORD" : "NAME", s);
      continue;
    }

    const two = src.substr(i, 2);
    if (["==", "!=", "<=", ">=", "//", "**", "+=", "-=", "*=", "/="].includes(two)) {
      push("OP", two); i += 2; continue;
    }
    if ("+-*/%()[]{}:,.<>=;".includes(c)) {
      if (c === "(" || c === "[" || c === "{") paren += 1;
      if (c === ")" || c === "]" || c === "}") paren = Math.max(0, paren - 1);
      push("OP", c); i += 1; continue;
    }

    throw new PyError(`Unexpected character '${c}'`, line);
  }

  if (!atLineStart) push("NEWLINE");
  while (indent.length > 1) { indent.pop(); push("DEDENT"); }
  push("EOF");
  return tokens;
}

// ---------- Errors / signals ----------
class PyError extends Error {
  constructor(message, line) {
    super(line ? `${message} (line ${line})` : message);
    this.line = line;
  }
}
const BREAK = { signal: "break" };
const CONTINUE = { signal: "continue" };
class ReturnValue { constructor(value) { this.value = value; } }
const NONE = Symbol("None");

// ---------- Parser ----------
function parse(tokens) {
  let pos = 0;
  const peek = (k = 0) => tokens[pos + k];
  const next = () => tokens[pos++];
  const atOp = (v) => peek().type === "OP" && peek().value === v;
  const atKw = (v) => peek().type === "KEYWORD" && peek().value === v;
  const expectOp = (v) => { if (!atOp(v)) throw new PyError(`Expected '${v}'`, peek().line); return next(); };
  const skipNewlines = () => { while (peek().type === "NEWLINE") next(); };

  function parseProgram() {
    const body = [];
    skipNewlines();
    while (peek().type !== "EOF") { body.push(parseStatement()); skipNewlines(); }
    return { type: "Program", body };
  }

  function parseSuite() {
    expectOp(":");
    if (peek().type === "NEWLINE") {
      skipNewlines();
      if (peek().type !== "INDENT") throw new PyError("Expected an indented block", peek().line);
      next();
      const body = [];
      while (peek().type !== "DEDENT" && peek().type !== "EOF") { body.push(parseStatement()); skipNewlines(); }
      if (peek().type === "DEDENT") next();
      return body;
    }
    return parseSimpleLine();
  }

  function parseSimpleLine() {
    const stmts = [parseSimpleStatement()];
    while (atOp(";")) {
      next();
      if (peek().type === "NEWLINE" || peek().type === "EOF") break;
      stmts.push(parseSimpleStatement());
    }
    if (peek().type === "NEWLINE") next();
    return stmts;
  }

  function parseStatement() {
    const t = peek();
    if (t.type === "KEYWORD") {
      if (t.value === "if") return parseIf();
      if (t.value === "for") return parseFor();
      if (t.value === "while") return parseWhile();
      if (t.value === "def") return parseDef();
    }
    const stmts = parseSimpleLine();
    return stmts.length === 1 ? stmts[0] : { type: "Block", body: stmts };
  }

  function parseSimpleStatement() {
    const t = peek();
    if (atKw("return")) {
      next();
      let value = null;
      if (peek().type !== "NEWLINE" && !atOp(";") && peek().type !== "EOF") value = parseExpr();
      return { type: "Return", value, line: t.line };
    }
    if (atKw("pass")) { next(); return { type: "Pass", line: t.line }; }
    if (atKw("break")) { next(); return { type: "Break", line: t.line }; }
    if (atKw("continue")) { next(); return { type: "Continue", line: t.line }; }
    const expr = parseExpr();
    if (peek().type === "OP" && ["=", "+=", "-=", "*=", "/="].includes(peek().value)) {
      const op = next().value;
      const value = parseExpr();
      return { type: "Assign", target: expr, op, value, line: t.line };
    }
    return { type: "ExprStmt", expr, line: t.line };
  }

  function parseIf() {
    const line = next().line; // if
    const test = parseExpr();
    const body = parseSuite();
    let orelse = [];
    skipNewlines();
    if (atKw("elif")) orelse = [parseIf()];
    else if (atKw("else")) { next(); orelse = parseSuite(); }
    return { type: "If", test, body, orelse, line };
  }

  function parseFor() {
    const line = next().line; // for
    if (peek().type !== "NAME") throw new PyError("Expected a loop variable name", peek().line);
    const name = next().value;
    if (!atKw("in")) throw new PyError("Expected 'in'", peek().line);
    next();
    const iter = parseExpr();
    const body = parseSuite();
    return { type: "For", name, iter, body, line };
  }

  function parseWhile() {
    const line = next().line; // while
    const test = parseExpr();
    const body = parseSuite();
    return { type: "While", test, body, line };
  }

  function parseDef() {
    const line = next().line; // def
    if (peek().type !== "NAME") throw new PyError("Expected a function name", peek().line);
    const name = next().value;
    expectOp("(");
    const params = [];
    while (!atOp(")")) {
      if (peek().type !== "NAME") throw new PyError("Expected a parameter name", peek().line);
      params.push(next().value);
      if (atOp(",")) next();
    }
    expectOp(")");
    const body = parseSuite();
    return { type: "Def", name, params, body, line };
  }

  function parseExpr() { return parseOr(); }
  function parseOr() {
    let left = parseAnd();
    while (atKw("or")) { const line = next().line; left = { type: "Logical", op: "or", left, right: parseAnd(), line }; }
    return left;
  }
  function parseAnd() {
    let left = parseNot();
    while (atKw("and")) { const line = next().line; left = { type: "Logical", op: "and", left, right: parseNot(), line }; }
    return left;
  }
  function parseNot() {
    if (atKw("not")) { const line = next().line; return { type: "Unary", op: "not", operand: parseNot(), line }; }
    return parseComparison();
  }
  function parseComparison() {
    let left = parseArith();
    while (peek().type === "OP" && ["==", "!=", "<", ">", "<=", ">="].includes(peek().value)) {
      const t = next(); left = { type: "Compare", op: t.value, left, right: parseArith(), line: t.line };
    }
    return left;
  }
  function parseArith() {
    let left = parseTerm();
    while (peek().type === "OP" && ["+", "-"].includes(peek().value)) {
      const t = next(); left = { type: "Binary", op: t.value, left, right: parseTerm(), line: t.line };
    }
    return left;
  }
  function parseTerm() {
    let left = parseUnary();
    while (peek().type === "OP" && ["*", "/", "//", "%"].includes(peek().value)) {
      const t = next(); left = { type: "Binary", op: t.value, left, right: parseUnary(), line: t.line };
    }
    return left;
  }
  function parseUnary() {
    if (atOp("-")) { const line = next().line; return { type: "Unary", op: "-", operand: parseUnary(), line }; }
    if (atOp("+")) { next(); return parseUnary(); }
    return parsePostfix();
  }
  function parsePostfix() {
    let node = parseAtom();
    for (;;) {
      if (atOp("(")) {
        const line = next().line;
        const args = [];
        while (!atOp(")")) { args.push(parseExpr()); if (atOp(",")) next(); }
        expectOp(")");
        node = { type: "Call", callee: node, args, line };
      } else if (atOp(".")) {
        const line = next().line;
        if (peek().type !== "NAME") throw new PyError("Expected attribute name", peek().line);
        node = { type: "Attribute", object: node, name: next().value, line };
      } else if (atOp("[")) {
        const line = next().line;
        const index = parseExpr();
        expectOp("]");
        node = { type: "Index", object: node, index, line };
      } else break;
    }
    return node;
  }
  function parseAtom() {
    const t = peek();
    if (t.type === "NUMBER") { next(); return { type: "Num", value: t.value, line: t.line }; }
    if (t.type === "STRING") { next(); return { type: "Str", value: t.value, line: t.line }; }
    if (t.type === "NAME") { next(); return { type: "Name", name: t.value, line: t.line }; }
    if (atKw("True")) { next(); return { type: "Bool", value: true, line: t.line }; }
    if (atKw("False")) { next(); return { type: "Bool", value: false, line: t.line }; }
    if (atKw("None")) { next(); return { type: "NoneLit", line: t.line }; }
    if (atOp("(")) { next(); const e = parseExpr(); expectOp(")"); return e; }
    if (atOp("[")) {
      const line = next().line;
      const elements = [];
      while (!atOp("]")) { elements.push(parseExpr()); if (atOp(",")) next(); }
      expectOp("]");
      return { type: "List", elements, line };
    }
    throw new PyError(`Unexpected ${t.type === "OP" || t.type === "KEYWORD" ? `'${t.value}'` : t.type}`, t.line);
  }

  return parseProgram();
}

// ---------- Value helpers ----------
function truthy(v) {
  if (v === NONE || v === null || v === undefined || v === false) return false;
  if (v === true) return true;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (v && v.__range__) return rangeLen(v) > 0;
  return true;
}
function rangeLen(r) {
  if (r.step === 0) return 0;
  return Math.max(0, Math.ceil((r.stop - r.start) / r.step));
}
function pyStr(v) {
  if (v === NONE || v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (Array.isArray(v)) return "[" + v.map(pyStr).join(", ") + "]";
  if (v && v.__range__) return `range(${v.start}, ${v.stop}, ${v.step})`;
  return String(v);
}
function pyEquals(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => pyEquals(x, b[i]));
  return a === b;
}

class Scope {
  constructor(parent) { this.vars = new Map(); this.parent = parent; }
  get(name) { let s = this; while (s) { if (s.vars.has(name)) return s.vars.get(name); s = s.parent; } return undefined; }
  has(name) { let s = this; while (s) { if (s.vars.has(name)) return true; s = s.parent; } return false; }
  set(name, value) { this.vars.set(name, value); }
}

// ---------- Evaluator (generator-based stepper) ----------
function createProgram(source, opts = {}) {
  const limits = opts.limits || {};
  const maxSteps = limits.maxSteps ?? 50000;
  const maxActions = limits.maxActions ?? 2000;
  const pipMethods = opts.pipMethods instanceof Set ? opts.pipMethods : new Set();
  const onPrint = opts.print;

  let steps = 0;
  let actions = 0;
  let gen = null;
  let finished = false;

  const tick = (line) => { steps += 1; if (steps > maxSteps) throw new PyError("Program ran too long (possible infinite loop)", line); };

  function num(v) {
    if (typeof v === "number") return v;
    if (v === true) return 1;
    if (v === false) return 0;
    throw new PyError(`Expected a number, got ${pyStr(v)}`);
  }
  function normIndex(i, len) {
    let idx = Math.trunc(num(i));
    if (idx < 0) idx += len;
    if (idx < 0 || idx >= len) throw new PyError("Index out of range");
    return idx;
  }
  function applyBinary(op, l, r) {
    switch (op) {
      case "+":
        if (typeof l === "string" || typeof r === "string") return pyStr(l) + pyStr(r);
        if (Array.isArray(l) && Array.isArray(r)) return l.concat(r);
        return num(l) + num(r);
      case "-": return num(l) - num(r);
      case "*":
        if (typeof l === "string" && typeof r === "number") return l.repeat(Math.max(0, Math.trunc(r)));
        return num(l) * num(r);
      case "/": { const d = num(r); if (d === 0) throw new PyError("Division by zero"); return num(l) / d; }
      case "//": { const d = num(r); if (d === 0) throw new PyError("Division by zero"); return Math.floor(num(l) / d); }
      case "%": { const d = num(r); if (d === 0) throw new PyError("Division by zero"); return ((num(l) % d) + d) % d; }
      default: throw new PyError(`Unknown operator '${op}'`);
    }
  }

  const builtins = {
    range: (args) => {
      const a = args.map((x) => Math.trunc(num(x)));
      let start = 0, stop = 0, step = 1;
      if (a.length === 1) stop = a[0];
      else if (a.length === 2) { start = a[0]; stop = a[1]; }
      else if (a.length >= 3) { start = a[0]; stop = a[1]; step = a[2]; }
      if (step === 0) throw new PyError("range() step cannot be zero");
      return { __range__: true, start, stop, step };
    },
    len: (args) => {
      const v = args[0];
      if (typeof v === "string" || Array.isArray(v)) return v.length;
      if (v && v.__range__) return rangeLen(v);
      throw new PyError("len() needs a string, list, or range");
    },
    print: (args) => { if (onPrint) onPrint(args.map(pyStr).join(" ")); return NONE; },
    int: (args) => Math.trunc(num(args[0])),
    str: (args) => pyStr(args[0]),
    abs: (args) => Math.abs(num(args[0])),
    min: (args) => Math.min(...args.map(num)),
    max: (args) => Math.max(...args.map(num))
  };

  const global = new Scope(null);
  global.set("pip", { __pip__: true });

  function* execBlock(stmts, scope) {
    for (const s of stmts) { const r = yield* execStmt(s, scope); if (r) return r; }
    return null;
  }

  function* execStmt(node, scope) {
    tick(node.line);
    switch (node.type) {
      case "Block": return yield* execBlock(node.body, scope);
      case "Pass": return null;
      case "Break": return BREAK;
      case "Continue": return CONTINUE;
      case "Return": return new ReturnValue(node.value ? yield* evalNode(node.value, scope) : NONE);
      case "ExprStmt": yield* evalNode(node.expr, scope); return null;
      case "Assign": return yield* execAssign(node, scope);
      case "If":
        if (truthy(yield* evalNode(node.test, scope))) return yield* execBlock(node.body, scope);
        return yield* execBlock(node.orelse, scope);
      case "While": {
        while (truthy(yield* evalNode(node.test, scope))) {
          tick(node.line);
          const r = yield* execBlock(node.body, scope);
          if (r === BREAK) break;
          if (r === CONTINUE) continue;
          if (r) return r;
        }
        return null;
      }
      case "For": {
        const iter = yield* evalNode(node.iter, scope);
        if (iter && iter.__range__) {
          const { start, stop, step } = iter;
          for (let v = start; step > 0 ? v < stop : v > stop; v += step) {
            tick(node.line);
            scope.set(node.name, v);
            const r = yield* execBlock(node.body, scope);
            if (r === BREAK) break;
            if (r === CONTINUE) continue;
            if (r) return r;
          }
        } else if (Array.isArray(iter) || typeof iter === "string") {
          for (const v of iter) {
            tick(node.line);
            scope.set(node.name, v);
            const r = yield* execBlock(node.body, scope);
            if (r === BREAK) break;
            if (r === CONTINUE) continue;
            if (r) return r;
          }
        } else {
          throw new PyError("Can only loop over range(), a list, or a string", node.line);
        }
        return null;
      }
      case "Def":
        scope.set(node.name, { __fn__: true, name: node.name, params: node.params, body: node.body, closure: scope });
        return null;
      default:
        throw new PyError(`Cannot run statement '${node.type}'`, node.line);
    }
  }

  function* execAssign(node, scope) {
    let value = yield* evalNode(node.value, scope);
    if (node.op !== "=") {
      const cur = yield* evalNode(node.target, scope);
      value = applyBinary(node.op[0], cur, value);
    }
    if (node.target.type === "Name") {
      scope.set(node.target.name, value);
    } else if (node.target.type === "Index") {
      const obj = yield* evalNode(node.target.object, scope);
      const idx = yield* evalNode(node.target.index, scope);
      if (!Array.isArray(obj)) throw new PyError("Can only assign into a list by index", node.line);
      obj[normIndex(idx, obj.length)] = value;
    } else {
      throw new PyError("Invalid assignment target", node.line);
    }
    return null;
  }

  function* evalNode(node, scope) {
    tick(node.line);
    switch (node.type) {
      case "Num": return node.value;
      case "Str": return node.value;
      case "Bool": return node.value;
      case "NoneLit": return NONE;
      case "List": { const arr = []; for (const e of node.elements) arr.push(yield* evalNode(e, scope)); return arr; }
      case "Name": {
        if (scope.has(node.name)) return scope.get(node.name);
        if (builtins[node.name]) return { __builtin__: node.name };
        throw new PyError(`'${node.name}' is not defined`, node.line);
      }
      case "Unary":
        if (node.op === "not") return !truthy(yield* evalNode(node.operand, scope));
        return -num(yield* evalNode(node.operand, scope));
      case "Logical": {
        const l = yield* evalNode(node.left, scope);
        if (node.op === "and") return truthy(l) ? (yield* evalNode(node.right, scope)) : l;
        return truthy(l) ? l : (yield* evalNode(node.right, scope));
      }
      case "Binary": return applyBinary(node.op, yield* evalNode(node.left, scope), yield* evalNode(node.right, scope));
      case "Compare": {
        const l = yield* evalNode(node.left, scope);
        const r = yield* evalNode(node.right, scope);
        switch (node.op) {
          case "==": return pyEquals(l, r);
          case "!=": return !pyEquals(l, r);
          case "<": return num(l) < num(r);
          case ">": return num(l) > num(r);
          case "<=": return num(l) <= num(r);
          case ">=": return num(l) >= num(r);
        }
        return false;
      }
      case "Index": {
        const obj = yield* evalNode(node.object, scope);
        const idx = yield* evalNode(node.index, scope);
        if (typeof obj === "string") return obj[normIndex(idx, obj.length)];
        if (Array.isArray(obj)) return obj[normIndex(idx, obj.length)];
        throw new PyError("Can only index a list or string", node.line);
      }
      case "Attribute": {
        const obj = yield* evalNode(node.object, scope);
        if (obj && obj.__pip__) {
          if (!pipMethods.has(node.name)) throw new PyError(`pip has no method '${node.name}'`, node.line);
          return { __pipmethod__: node.name };
        }
        if (Array.isArray(obj) && node.name === "append") return { __listappend__: obj };
        throw new PyError(`Cannot read attribute '${node.name}'`, node.line);
      }
      case "Call": return yield* evalCall(node, scope);
      default:
        throw new PyError(`Cannot evaluate '${node.type}'`, node.line);
    }
  }

  function* evalCall(node, scope) {
    const callee = yield* evalNode(node.callee, scope);
    const args = [];
    for (const a of node.args) args.push(yield* evalNode(a, scope));

    if (callee && callee.__pipmethod__) {
      actions += 1;
      if (actions > maxActions) throw new PyError("Too many robot actions (program too big)", node.line);
      const result = yield { name: callee.__pipmethod__, args }; // host performs it against the world
      return result === undefined || result === null ? NONE : result;
    }
    if (callee && callee.__listappend__) { callee.__listappend__.push(args[0]); return NONE; }
    if (callee && callee.__builtin__) return builtins[callee.__builtin__](args);
    if (callee && callee.__fn__) {
      if (args.length !== callee.params.length) {
        throw new PyError(`${callee.name}() expected ${callee.params.length} argument(s), got ${args.length}`, node.line);
      }
      const frame = new Scope(callee.closure);
      callee.params.forEach((p, idx) => frame.set(p, args[idx]));
      const r = yield* execBlock(callee.body, frame);
      if (r instanceof ReturnValue) return r.value;
      return NONE;
    }
    throw new PyError("That value is not callable", node.line);
  }

  return {
    // Run until the next robot call. Returns:
    //   { done:true } | { done:true, error } | { done:false, request:{name,args} }
    next(input) {
      if (finished) return { done: true };
      try {
        if (!gen) {
          const ast = parse(tokenize(source));
          gen = execBlock(ast.body, global);
        }
        const r = gen.next(input);
        if (r.done) { finished = true; return { done: true }; }
        return { done: false, request: r.value };
      } catch (e) {
        finished = true;
        return { done: true, error: e instanceof PyError ? e.message : `${e && e.message ? e.message : e}` };
      }
    }
  };
}

// Convenience: drive a program to completion synchronously. `api.pip[name](args)`
// is called for each robot request and its return value fed back (for sensors).
function runPython(source, api = {}, limits = {}) {
  const prog = createProgram(source, {
    limits,
    print: api.print,
    pipMethods: api.pip ? new Set(Object.keys(api.pip)) : new Set()
  });
  let input;
  for (;;) {
    const r = prog.next(input);
    if (r.error) return { ok: false, error: r.error };
    if (r.done) return { ok: true };
    const fn = api.pip && api.pip[r.request.name];
    input = fn ? fn(r.request.args) : undefined;
  }
}

export { runPython, createProgram };
