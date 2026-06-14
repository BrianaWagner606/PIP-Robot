// ============================================================
//  A tiny Python-subset interpreter (lexer -> parser -> evaluator)
// ============================================================
// Pure JavaScript, NO Minecraft imports - so it can be unit-tested in Node and
// reused anywhere. The host passes in an `api` object (e.g. the robot methods)
// and resource limits; the interpreter calls api.* and never blocks forever.
//
// Supports: numbers, strings, booleans, None, lists; variables; + - * / // %;
// comparisons; and/or/not; if/elif/else; for ... in range()/list; while;
// def/return; break/continue/pass; calls; attribute calls (pip.forward());
// builtins range/len/print/int/str/abs/min/max.
//
// runPython(source, api, limits) -> { ok: true } | { ok: false, error: "..." }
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
      // measure indentation
      let col = 0;
      let j = i;
      while (j < n && (src[j] === " " || src[j] === "\t")) {
        col += src[j] === "\t" ? 4 : 1;
        j += 1;
      }
      // blank line or comment-only line: skip without affecting indentation
      if (j >= n || src[j] === "\n" || src[j] === "#") {
        if (j < n && src[j] === "#") {
          while (j < n && src[j] !== "\n") j += 1;
        }
        if (j < n && src[j] === "\n") {
          line += 1;
          j += 1;
        }
        i = j;
        continue;
      }
      i = j;
      atLineStart = false;
      const top = indent[indent.length - 1];
      if (col > top) {
        indent.push(col);
        push("INDENT");
      } else if (col < top) {
        while (indent.length > 1 && indent[indent.length - 1] > col) {
          indent.pop();
          push("DEDENT");
        }
      }
      continue;
    }

    const c = src[i];

    if (c === "\n") {
      if (paren === 0) {
        push("NEWLINE");
        atLineStart = true;
      }
      line += 1;
      i += 1;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r") {
      i += 1;
      continue;
    }
    if (c === "#") {
      while (i < n && src[i] !== "\n") i += 1;
      continue;
    }

    // number
    if (c >= "0" && c <= "9") {
      let s = "";
      while (i < n && ((src[i] >= "0" && src[i] <= "9") || src[i] === ".")) {
        s += src[i];
        i += 1;
      }
      push("NUMBER", parseFloat(s));
      continue;
    }

    // string
    if (c === '"' || c === "'") {
      const quote = c;
      i += 1;
      let s = "";
      while (i < n && src[i] !== quote) {
        if (src[i] === "\\" && i + 1 < n) {
          const nx = src[i + 1];
          s += nx === "n" ? "\n" : nx === "t" ? "\t" : nx;
          i += 2;
        } else {
          s += src[i];
          i += 1;
        }
      }
      if (i >= n) throw new PyError(`Unterminated string`, line);
      i += 1;
      push("STRING", s);
      continue;
    }

    // identifier / keyword
    if (/[A-Za-z_]/.test(c)) {
      let s = "";
      while (i < n && /[A-Za-z0-9_]/.test(src[i])) {
        s += src[i];
        i += 1;
      }
      if (KEYWORDS.has(s)) push("KEYWORD", s);
      else push("NAME", s);
      continue;
    }

    // operators / punctuation
    const three = src.substr(i, 3);
    const two = src.substr(i, 2);
    if (["**=", "//="].includes(three)) { push("OP", three); i += 3; continue; }
    if (["==", "!=", "<=", ">=", "//", "**", "+=", "-=", "*=", "/="].includes(two)) {
      push("OP", two); i += 2; continue;
    }
    if ("+-*/%()[]{}:,.<>=;".includes(c)) {
      if (c === "(" || c === "[" || c === "{") paren += 1;
      if (c === ")" || c === "]" || c === "}") paren = Math.max(0, paren - 1);
      push("OP", c);
      i += 1;
      continue;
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
  const expectOp = (v) => {
    if (!atOp(v)) throw new PyError(`Expected '${v}'`, peek().line);
    return next();
  };
  const skipNewlines = () => { while (peek().type === "NEWLINE") next(); };

  function parseProgram() {
    const body = [];
    skipNewlines();
    while (peek().type !== "EOF") {
      body.push(parseStatement());
      skipNewlines();
    }
    return { type: "Program", body };
  }

  function parseSuite() {
    // either INDENT block, or inline simple statements on the same line
    expectOp(":");
    if (peek().type === "NEWLINE") {
      skipNewlines();
      if (peek().type !== "INDENT") throw new PyError("Expected an indented block", peek().line);
      next(); // INDENT
      const body = [];
      while (peek().type !== "DEDENT" && peek().type !== "EOF") {
        body.push(parseStatement());
        skipNewlines();
      }
      if (peek().type === "DEDENT") next();
      return body;
    }
    // inline suite: simple statements separated by ';'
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
      return { type: "Return", value };
    }
    if (atKw("pass")) { next(); return { type: "Pass" }; }
    if (atKw("break")) { next(); return { type: "Break" }; }
    if (atKw("continue")) { next(); return { type: "Continue" }; }

    const expr = parseExpr();
    // assignment?
    if (peek().type === "OP" && ["=", "+=", "-=", "*=", "/="].includes(peek().value)) {
      const op = next().value;
      const value = parseExpr();
      return { type: "Assign", target: expr, op, value, line: t.line };
    }
    return { type: "ExprStmt", expr, line: t.line };
  }

  function parseIf() {
    next(); // if
    const test = parseExpr();
    const body = parseSuite();
    let orelse = [];
    skipNewlines();
    if (atKw("elif")) {
      orelse = [parseIf()];
    } else if (atKw("else")) {
      next();
      orelse = parseSuite();
    }
    return { type: "If", test, body, orelse };
  }

  function parseFor() {
    next(); // for
    if (peek().type !== "NAME") throw new PyError("Expected a loop variable name", peek().line);
    const name = next().value;
    if (!atKw("in")) throw new PyError("Expected 'in'", peek().line);
    next();
    const iter = parseExpr();
    const body = parseSuite();
    return { type: "For", name, iter, body };
  }

  function parseWhile() {
    next(); // while
    const test = parseExpr();
    const body = parseSuite();
    return { type: "While", test, body };
  }

  function parseDef() {
    next(); // def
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
    return { type: "Def", name, params, body };
  }

  // expressions (precedence climbing)
  function parseExpr() { return parseOr(); }
  function parseOr() {
    let left = parseAnd();
    while (atKw("or")) { next(); left = { type: "Logical", op: "or", left, right: parseAnd() }; }
    return left;
  }
  function parseAnd() {
    let left = parseNot();
    while (atKw("and")) { next(); left = { type: "Logical", op: "and", left, right: parseNot() }; }
    return left;
  }
  function parseNot() {
    if (atKw("not")) { next(); return { type: "Unary", op: "not", operand: parseNot() }; }
    return parseComparison();
  }
  function parseComparison() {
    let left = parseArith();
    while (peek().type === "OP" && ["==", "!=", "<", ">", "<=", ">="].includes(peek().value)) {
      const op = next().value;
      left = { type: "Compare", op, left, right: parseArith() };
    }
    return left;
  }
  function parseArith() {
    let left = parseTerm();
    while (peek().type === "OP" && ["+", "-"].includes(peek().value)) {
      const op = next().value;
      left = { type: "Binary", op, left, right: parseTerm() };
    }
    return left;
  }
  function parseTerm() {
    let left = parseUnary();
    while (peek().type === "OP" && ["*", "/", "//", "%"].includes(peek().value)) {
      const op = next().value;
      left = { type: "Binary", op, left, right: parseUnary() };
    }
    return left;
  }
  function parseUnary() {
    if (atOp("-")) { next(); return { type: "Unary", op: "-", operand: parseUnary() }; }
    if (atOp("+")) { next(); return parseUnary(); }
    return parsePostfix();
  }
  function parsePostfix() {
    let node = parseAtom();
    for (;;) {
      if (atOp("(")) {
        next();
        const args = [];
        while (!atOp(")")) {
          args.push(parseExpr());
          if (atOp(",")) next();
        }
        expectOp(")");
        node = { type: "Call", callee: node, args };
      } else if (atOp(".")) {
        next();
        if (peek().type !== "NAME") throw new PyError("Expected attribute name", peek().line);
        node = { type: "Attribute", object: node, name: next().value };
      } else if (atOp("[")) {
        next();
        const index = parseExpr();
        expectOp("]");
        node = { type: "Index", object: node, index };
      } else {
        break;
      }
    }
    return node;
  }
  function parseAtom() {
    const t = peek();
    if (t.type === "NUMBER") { next(); return { type: "Num", value: t.value }; }
    if (t.type === "STRING") { next(); return { type: "Str", value: t.value }; }
    if (t.type === "NAME") { next(); return { type: "Name", name: t.value }; }
    if (atKw("True")) { next(); return { type: "Bool", value: true }; }
    if (atKw("False")) { next(); return { type: "Bool", value: false }; }
    if (atKw("None")) { next(); return { type: "NoneLit" }; }
    if (atOp("(")) { next(); const e = parseExpr(); expectOp(")"); return e; }
    if (atOp("[")) {
      next();
      const elements = [];
      while (!atOp("]")) {
        elements.push(parseExpr());
        if (atOp(",")) next();
      }
      expectOp("]");
      return { type: "List", elements };
    }
    throw new PyError(`Unexpected ${t.type === "OP" || t.type === "KEYWORD" ? `'${t.value}'` : t.type}`, t.line);
  }

  return parseProgram();
}

// ---------- Evaluator ----------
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
  const span = r.stop - r.start;
  if (r.step === 0) return 0;
  return Math.max(0, Math.ceil(span / r.step));
}

function pyStr(v) {
  if (v === NONE || v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (Array.isArray(v)) return "[" + v.map(pyStr).join(", ") + "]";
  if (v && v.__range__) return `range(${v.start}, ${v.stop}, ${v.step})`;
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(v);
  return String(v);
}

function pyEquals(a, b) {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => pyEquals(x, b[i]));
  }
  return a === b;
}

class Scope {
  constructor(parent) { this.vars = new Map(); this.parent = parent; }
  get(name) {
    let s = this;
    while (s) { if (s.vars.has(name)) return s.vars.get(name); s = s.parent; }
    return undefined;
  }
  has(name) {
    let s = this;
    while (s) { if (s.vars.has(name)) return true; s = s.parent; }
    return false;
  }
  set(name, value) { this.vars.set(name, value); }
}

function runPython(source, api = {}, limits = {}) {
  const maxSteps = limits.maxSteps ?? 50000;
  const maxActions = limits.maxActions ?? 1000;
  let steps = 0;
  let actions = 0;

  const tick = (line) => {
    steps += 1;
    if (steps > maxSteps) throw new PyError("Program ran too long (possible infinite loop)", line);
  };

  // Builtins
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
    print: (args) => { if (api.print) api.print(args.map(pyStr).join(" ")); return NONE; },
    int: (args) => Math.trunc(num(args[0])),
    str: (args) => pyStr(args[0]),
    abs: (args) => Math.abs(num(args[0])),
    min: (args) => Math.min(...args.map(num)),
    max: (args) => Math.max(...args.map(num))
  };

  function num(v) {
    if (typeof v === "number") return v;
    if (v === true) return 1;
    if (v === false) return 0;
    throw new PyError(`Expected a number, got ${pyStr(v)}`);
  }

  const global = new Scope(null);
  // Expose the host's robot object (e.g. `pip`) as a built-in object of methods.
  if (api.pip) global.set("pip", { __obj__: "pip", methods: api.pip });

  function execBlock(stmts, scope) {
    for (const s of stmts) {
      const r = execStmt(s, scope);
      if (r) return r; // a control-flow signal bubbling up
    }
    return null;
  }

  function execStmt(node, scope) {
    tick(node.line);
    switch (node.type) {
      case "Block": return execBlock(node.body, scope);
      case "Pass": return null;
      case "Break": return BREAK;
      case "Continue": return CONTINUE;
      case "Return": return new ReturnValue(node.value ? evalNode(node.value, scope) : NONE);
      case "ExprStmt": evalNode(node.expr, scope); return null;
      case "Assign": return execAssign(node, scope);
      case "If":
        if (truthy(evalNode(node.test, scope))) return execBlock(node.body, scope);
        return execBlock(node.orelse, scope);
      case "While": {
        while (truthy(evalNode(node.test, scope))) {
          tick(node.line);
          const r = execBlock(node.body, scope);
          if (r === BREAK) break;
          if (r === CONTINUE) continue;
          if (r) return r;
        }
        return null;
      }
      case "For": {
        const iter = evalNode(node.iter, scope);
        const runBody = (val) => {
          scope.set(node.name, val);
          return execBlock(node.body, scope);
        };
        if (iter && iter.__range__) {
          const { start, stop, step } = iter;
          for (let v = start; step > 0 ? v < stop : v > stop; v += step) {
            tick(node.line);
            const r = runBody(v);
            if (r === BREAK) break;
            if (r === CONTINUE) continue;
            if (r) return r;
          }
        } else if (Array.isArray(iter) || typeof iter === "string") {
          for (const v of iter) {
            tick(node.line);
            const r = runBody(v);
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

  function execAssign(node, scope) {
    let value = evalNode(node.value, scope);
    if (node.op !== "=") {
      const cur = evalNode(node.target, scope);
      const bop = node.op[0];
      value = applyBinary(bop, cur, value);
    }
    if (node.target.type === "Name") {
      scope.set(node.target.name, value);
    } else if (node.target.type === "Index") {
      const obj = evalNode(node.target.object, scope);
      const idx = evalNode(node.target.index, scope);
      if (!Array.isArray(obj)) throw new PyError("Can only assign into a list by index", node.line);
      obj[normIndex(idx, obj.length)] = value;
    } else {
      throw new PyError("Invalid assignment target", node.line);
    }
    return null;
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

  function evalNode(node, scope) {
    tick(node.line);
    switch (node.type) {
      case "Num": return node.value;
      case "Str": return node.value;
      case "Bool": return node.value;
      case "NoneLit": return NONE;
      case "List": return node.elements.map((e) => evalNode(e, scope));
      case "Name": {
        if (scope.has(node.name)) return scope.get(node.name);
        if (builtins[node.name]) return { __builtin__: node.name };
        throw new PyError(`'${node.name}' is not defined`, node.line);
      }
      case "Unary":
        if (node.op === "not") return !truthy(evalNode(node.operand, scope));
        return -num(evalNode(node.operand, scope));
      case "Logical": {
        const l = evalNode(node.left, scope);
        if (node.op === "and") return truthy(l) ? evalNode(node.right, scope) : l;
        return truthy(l) ? l : evalNode(node.right, scope);
      }
      case "Binary": return applyBinary(node.op, evalNode(node.left, scope), evalNode(node.right, scope));
      case "Compare": {
        const l = evalNode(node.left, scope);
        const r = evalNode(node.right, scope);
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
        const obj = evalNode(node.object, scope);
        const idx = evalNode(node.index, scope);
        if (typeof obj === "string") return obj[normIndex(idx, obj.length)];
        if (Array.isArray(obj)) return obj[normIndex(idx, obj.length)];
        throw new PyError("Can only index a list or string", node.line);
      }
      case "Attribute": {
        const obj = evalNode(node.object, scope);
        if (obj && obj.__obj__ === "pip") {
          const m = obj.methods[node.name];
          if (!m) throw new PyError(`pip has no method '${node.name}'`, node.line);
          return { __method__: true, fn: m, name: node.name };
        }
        if (Array.isArray(obj) && node.name === "append") {
          return { __method__: true, fn: (args) => { obj.push(args[0]); return NONE; }, name: "append" };
        }
        throw new PyError(`Cannot read attribute '${node.name}'`, node.line);
      }
      case "Call": return evalCall(node, scope);
      default:
        throw new PyError(`Cannot evaluate '${node.type}'`, node.line);
    }
  }

  function evalCall(node, scope) {
    const callee = evalNode(node.callee, scope);
    const args = node.args.map((a) => evalNode(a, scope));

    if (callee && callee.__method__) {
      // robot action or list method
      if (node.callee.type === "Attribute" && node.callee.object.type === "Name" && node.callee.object.name === "pip") {
        actions += 1;
        if (actions > maxActions) throw new PyError("Too many robot actions (program too big)", node.line);
      }
      return callee.fn(args) ?? NONE;
    }
    if (callee && callee.__builtin__) {
      return builtins[callee.__builtin__](args);
    }
    if (callee && callee.__fn__) {
      if (args.length !== callee.params.length) {
        throw new PyError(`${callee.name}() expected ${callee.params.length} argument(s), got ${args.length}`, node.line);
      }
      const frame = new Scope(callee.closure);
      callee.params.forEach((p, i) => frame.set(p, args[i]));
      const r = execBlock(callee.body, frame);
      if (r instanceof ReturnValue) return r.value;
      return NONE;
    }
    throw new PyError("That value is not callable", node.line);
  }

  try {
    const tokens = tokenize(source);
    const ast = parse(tokens);
    execBlock(ast.body, global);
    return { ok: true, steps, actions };
  } catch (e) {
    if (e instanceof PyError) return { ok: false, error: e.message };
    return { ok: false, error: `${e && e.message ? e.message : e}` };
  }
}

export { runPython };
