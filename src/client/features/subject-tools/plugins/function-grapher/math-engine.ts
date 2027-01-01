/**
 * 安全递归下降数学表达式解析、微积分数值求解与科学计算引擎：
 * - 严禁使用 eval / new Function，纯 AST 解析求值；
 * - 支持四则、幂运算、阶乘 (!)、括号、隐式乘法、自由参数提取；
 * - 支持零点（求根）、局部极值（极大/极小值）、多函数交点、一阶导数与复合辛普森定积分；
 * - 支持科学计算器角度/弧度制切换、反三角函数、对数指数、阶乘与排列组合。
 */

type Token =
  | { type: "number"; value: number }
  | { type: "ident"; value: string }
  | { type: "op"; value: "+" | "-" | "*" | "/" | "^" }
  | { type: "bang" }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" };

type ExprNode =
  | { kind: "number"; value: number }
  | { kind: "var"; name: string }
  | { kind: "unary"; op: "+" | "-"; arg: ExprNode }
  | { kind: "factorial"; arg: ExprNode }
  | { kind: "binary"; op: "+" | "-" | "*" | "/" | "^"; left: ExprNode; right: ExprNode }
  | { kind: "call"; fn: string; args: ExprNode[] }
  | { kind: "sum"; indexVar: string; start: ExprNode; end: ExprNode; body: ExprNode };

export function factorial(n: number): number {
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n) || n > 170) return NaN;
  let acc = 1;
  for (let i = 2; i <= n; i += 1) acc *= i;
  return acc;
}

export function combinations(n: number, r: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(r) || n < 0 || r < 0 || r > n) return NaN;
  const k = Math.min(r, n - r);
  let res = 1;
  for (let i = 1; i <= k; i += 1) {
    res = (res * (n - k + i)) / i;
  }
  return Math.round(res);
}

export function permutations(n: number, r: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(r) || n < 0 || r < 0 || r > n) return NaN;
  let res = 1;
  for (let i = 0; i < r; i += 1) {
    res *= n - i;
  }
  return res;
}

const KNOWN_FUNCTIONS = new Set([
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "sinh",
  "cosh",
  "tanh",
  "sqrt",
  "abs",
  "ln",
  "log",
  "exp",
  "floor",
  "ceil",
  "round",
  "min",
  "max",
  "ncr",
  "npr",
  "fact",
  "sum",
]);

const KNOWN_FUNCTIONS_BY_LENGTH = Array.from(KNOWN_FUNCTIONS).sort(
  (a, b) => b.length - a.length,
);

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[n];
}

function findClosestKnownFunction(ident: string): string | null {
  let best: string | null = null;
  let bestDist = Infinity;
  for (const fn of KNOWN_FUNCTIONS) {
    const dist = levenshteinDistance(ident, fn);
    if (dist < bestDist) {
      bestDist = dist;
      best = fn;
    }
  }
  const maxAllowed = ident.length <= 3 ? 1 : 2;
  return best && bestDist <= maxAllowed ? best : null;
}

const KNOWN_CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
};

const MAX_EXPRESSION_LENGTH = 260;
const MAX_PARSE_DEPTH = 48;

function tokenize(
  input: string,
  stripAssignmentPrefix = true,
): { ok: true; tokens: Token[] } | { ok: false; error: string } {
  let cleaned = input.trim();
  if (stripAssignmentPrefix) {
    cleaned = cleaned
      .replace(/^y\s*=\s*/i, "")
      .replace(/^r\s*=\s*/i, "")
      .replace(/^[a-z]\s*\(\s*[xtθ]\s*\)\s*=\s*/i, "");
  }
  cleaned = cleaned
    .replace(/π/g, " pi ")
    .replace(/θ/g, " theta ")
    .replace(/√\s*\(/g, "sqrt(")
    .replace(/√\s*([a-zA-Z0-9.]+)/g, "sqrt($1)")
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/−/g, "-")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3");

  if (!cleaned) {
    return { ok: false, error: "表达式不能为空" };
  }
  if (cleaned.length > MAX_EXPRESSION_LENGTH) {
    return { ok: false, error: `表达式长度不能超过 ${MAX_EXPRESSION_LENGTH} 个字符` };
  }

  const rawTokens: Token[] = [];
  let i = 0;
  while (i < cleaned.length) {
    const ch = cleaned[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = "";
      let dots = 0;
      while (i < cleaned.length && /[0-9.]/.test(cleaned[i])) {
        if (cleaned[i] === ".") dots += 1;
        numStr += cleaned[i];
        i += 1;
      }
      if (dots > 1 || numStr === ".") {
        return { ok: false, error: `无效数字格式「${numStr}」` };
      }
      const val = Number(numStr);
      if (!Number.isFinite(val)) {
        return { ok: false, error: `数值超出范围「${numStr}」` };
      }
      rawTokens.push({ type: "number", value: val });
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      let ident = "";
      while (i < cleaned.length && /[a-zA-Z]/.test(cleaned[i])) {
        ident += cleaned[i];
        i += 1;
      }
      const lower = ident.toLowerCase();
      if (
        KNOWN_FUNCTIONS.has(lower) ||
        lower in KNOWN_CONSTANTS ||
        lower === "theta" ||
        lower === "ans" ||
        ident.length === 1
      ) {
        rawTokens.push({ type: "ident", value: lower });
      } else {
        // 检查后续非空白字符是否为左括号（表明用户意图调用函数，如 sinn(x)）
        let lookahead = i;
        while (lookahead < cleaned.length && /\s/.test(cleaned[lookahead])) {
          lookahead += 1;
        }
        const followedByParen = cleaned[lookahead] === "(";
        if (followedByParen) {
          const suggestion = findClosestKnownFunction(lower);
          return {
            ok: false,
            error: suggestion
              ? `未知函数「${ident}」，请检查拼写（是否想输入 ${suggestion}(x)？）`
              : `未知函数「${ident}」，请检查函数名拼写`,
          };
        }

        // 检查是否漏写函数括号（如 sinx、cosx、lnx、sqrtx）
        const matchedPrefixFn = KNOWN_FUNCTIONS_BY_LENGTH.find(
          (fn) => lower.startsWith(fn) && lower.length > fn.length,
        );
        if (matchedPrefixFn) {
          const rest = ident.slice(matchedPrefixFn.length);
          return {
            ok: false,
            error: `函数「${matchedPrefixFn}」后缺少括号，请写作 ${matchedPrefixFn}(${rest})`,
          };
        }

        // 仅允许合法的双字母参数隐式乘法（如 ax、kx、bx、xy、ex）
        if (ident.length === 2) {
          for (const letter of ident) {
            rawTokens.push({ type: "ident", value: letter.toLowerCase() });
          }
        } else {
          const suggestion = findClosestKnownFunction(lower);
          return {
            ok: false,
            error: suggestion
              ? `无法识别「${ident}」，你是否想输入函数 ${suggestion}(x)？`
              : `无法识别标识符「${ident}」，若需多变量相乘请使用乘号（如 ${ident.split("").join("*")}）`,
          };
        }
      }
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^") {
      rawTokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }
    if (ch === "!") {
      rawTokens.push({ type: "bang" });
      i += 1;
      continue;
    }
    if (ch === "(") {
      rawTokens.push({ type: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      rawTokens.push({ type: "rparen" });
      i += 1;
      continue;
    }
    if (ch === ",") {
      rawTokens.push({ type: "comma" });
      i += 1;
      continue;
    }
    return { ok: false, error: `不支持的字符「${ch}」` };
  }

  // 插入隐式乘号：2x -> 2*x，2sin(x) -> 2*sin(x)，(x+1)(x-1) -> (x+1)*(x-1)
  const tokens: Token[] = [];
  for (let idx = 0; idx < rawTokens.length; idx += 1) {
    const curr = rawTokens[idx];
    const prev = tokens[tokens.length - 1];
    if (prev) {
      const prevIsValue =
        prev.type === "number" ||
        prev.type === "rparen" ||
        prev.type === "bang" ||
        (prev.type === "ident" && !KNOWN_FUNCTIONS.has(prev.value));
      const currStartsValue =
        curr.type === "number" || curr.type === "ident" || curr.type === "lparen";
      if (prevIsValue && currStartsValue) {
        tokens.push({ type: "op", value: "*" });
      }
    }
    tokens.push(curr);
  }

  return { ok: true, tokens };
}

class ExpressionParser {
  private pos = 0;
  private depth = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): ExprNode {
    const node = this.parseAddSub();
    if (this.pos < this.tokens.length) {
      throw new Error("表达式存在多余字符，请检查括号与运算符");
    }
    return node;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private consume(): Token {
    const tok = this.tokens[this.pos];
    this.pos += 1;
    return tok;
  }

  private enter(): void {
    this.depth += 1;
    if (this.depth > MAX_PARSE_DEPTH) {
      throw new Error("表达式嵌套层数过深");
    }
  }

  private leave(): void {
    this.depth -= 1;
  }

  private parseAddSub(): ExprNode {
    this.enter();
    try {
      let left = this.parseMulDiv();
      while (true) {
        const tok = this.peek();
        if (tok?.type === "op" && (tok.value === "+" || tok.value === "-")) {
          this.consume();
          const right = this.parseMulDiv();
          left = { kind: "binary", op: tok.value, left, right };
        } else {
          break;
        }
      }
      return left;
    } finally {
      this.leave();
    }
  }

  private parseMulDiv(): ExprNode {
    this.enter();
    try {
      let left = this.parseUnary();
      while (true) {
        const tok = this.peek();
        if (tok?.type === "op" && (tok.value === "*" || tok.value === "/")) {
          this.consume();
          const right = this.parseUnary();
          left = { kind: "binary", op: tok.value, left, right };
        } else {
          break;
        }
      }
      return left;
    } finally {
      this.leave();
    }
  }

  private parseUnary(): ExprNode {
    this.enter();
    try {
      const tok = this.peek();
      if (tok?.type === "op" && (tok.value === "+" || tok.value === "-")) {
        this.consume();
        return { kind: "unary", op: tok.value, arg: this.parseUnary() };
      }
      return this.parsePower();
    } finally {
      this.leave();
    }
  }

  private parsePower(): ExprNode {
    this.enter();
    try {
      const base = this.parsePostfix();
      const tok = this.peek();
      if (tok?.type === "op" && tok.value === "^") {
        this.consume();
        const exponent = this.parseUnary();
        return { kind: "binary", op: "^", left: base, right: exponent };
      }
      return base;
    } finally {
      this.leave();
    }
  }

  private parsePostfix(): ExprNode {
    let node = this.parsePrimary();
    while (this.peek()?.type === "bang") {
      this.consume();
      node = { kind: "factorial", arg: node };
    }
    return node;
  }

  private parsePrimary(): ExprNode {
    const tok = this.peek();
    if (!tok) {
      throw new Error("表达式不完整");
    }
    if (tok.type === "number") {
      this.consume();
      return { kind: "number", value: tok.value };
    }
    if (tok.type === "ident") {
      this.consume();
      if (KNOWN_FUNCTIONS.has(tok.value)) {
        if (this.peek()?.type !== "lparen") {
          throw new Error(`函数 ${tok.value} 后缺少括号`);
        }
        this.consume();
        const args: ExprNode[] = [];
        if (this.peek()?.type !== "rparen") {
          args.push(this.parseAddSub());
          while (this.peek()?.type === "comma") {
            this.consume();
            args.push(this.parseAddSub());
          }
        }
        if (this.peek()?.type !== "rparen") {
          throw new Error(`函数 ${tok.value} 缺少右括号`);
        }
        this.consume();
        if (args.length === 0) {
          throw new Error(`函数 ${tok.value} 至少需要 1 个参数`);
        }
        if (tok.value === "sum") {
          if (args.length !== 4 || args[0].kind !== "var") {
            throw new Error("求和函数格式应为 sum(k, 起始值, 结束值, 表达式)");
          }
          return {
            kind: "sum",
            indexVar: args[0].name,
            start: args[1],
            end: args[2],
            body: args[3],
          };
        }
        return { kind: "call", fn: tok.value, args };
      }
      if (tok.value in KNOWN_CONSTANTS) {
        return { kind: "number", value: KNOWN_CONSTANTS[tok.value] };
      }
      return { kind: "var", name: tok.value };
    }
    if (tok.type === "lparen") {
      this.consume();
      const inner = this.parseAddSub();
      if (this.peek()?.type !== "rparen") {
        throw new Error("括号未闭合");
      }
      this.consume();
      return inner;
    }
    throw new Error("无法解析表达式语法");
  }
}

function collectAstVars(node: ExprNode, out: Set<string>): void {
  switch (node.kind) {
    case "var":
      out.add(node.name);
      return;
    case "unary":
    case "factorial":
      collectAstVars(node.arg, out);
      return;
    case "binary":
      collectAstVars(node.left, out);
      collectAstVars(node.right, out);
      return;
    case "call":
      for (const a of node.args) collectAstVars(a, out);
      return;
    case "sum": {
      collectAstVars(node.start, out);
      collectAstVars(node.end, out);
      const bodyVars = new Set<string>();
      collectAstVars(node.body, bodyVars);
      bodyVars.delete(node.indexVar);
      for (const v of bodyVars) out.add(v);
      return;
    }
    case "number":
      return;
  }
}

function evaluateAst(
  node: ExprNode,
  vars: Record<string, number>,
  angleMode: "rad" | "deg" = "rad",
): number {
  const toRad = (v: number) => (angleMode === "deg" ? (v * Math.PI) / 180 : v);
  const fromRad = (v: number) => (angleMode === "deg" ? (v * 180) / Math.PI : v);

  switch (node.kind) {
    case "number":
      return node.value;
    case "var": {
      const v = vars[node.name];
      return typeof v === "number" && Number.isFinite(v) ? v : NaN;
    }
    case "unary": {
      const val = evaluateAst(node.arg, vars, angleMode);
      return node.op === "-" ? -val : val;
    }
    case "factorial": {
      const val = evaluateAst(node.arg, vars, angleMode);
      return factorial(val);
    }
    case "binary": {
      const l = evaluateAst(node.left, vars, angleMode);
      const r = evaluateAst(node.right, vars, angleMode);
      if (!Number.isFinite(l) || !Number.isFinite(r)) return NaN;
      switch (node.op) {
        case "+":
          return l + r;
        case "-":
          return l - r;
        case "*":
          return l * r;
        case "/":
          return Math.abs(r) < 1e-12 ? NaN : l / r;
        case "^":
          return Math.pow(l, r);
        default:
          return NaN;
      }
    }
    case "sum": {
      const startVal = evaluateAst(node.start, vars, angleMode);
      const endVal = evaluateAst(node.end, vars, angleMode);
      if (!Number.isFinite(startVal) || !Number.isFinite(endVal)) return NaN;
      const lo = Math.ceil(startVal);
      const hi = Math.floor(endVal);
      if (hi < lo) return 0;
      if (hi - lo > 500) return NaN;
      let total = 0;
      for (let k = lo; k <= hi; k += 1) {
        const term = evaluateAst(node.body, { ...vars, [node.indexVar]: k }, angleMode);
        if (!Number.isFinite(term)) return NaN;
        total += term;
      }
      return total;
    }
    case "call": {
      const args = node.args.map((a) => evaluateAst(a, vars, angleMode));
      if (args.some((v) => !Number.isFinite(v))) return NaN;
      const x = args[0];
      switch (node.fn) {
        case "sin":
          return Math.sin(toRad(x));
        case "cos":
          return Math.cos(toRad(x));
        case "tan": {
          const rad = toRad(x);
          const c = Math.cos(rad);
          return Math.abs(c) < 1e-12 ? NaN : Math.sin(rad) / c;
        }
        case "asin":
          return x < -1 || x > 1 ? NaN : fromRad(Math.asin(x));
        case "acos":
          return x < -1 || x > 1 ? NaN : fromRad(Math.acos(x));
        case "atan":
          return fromRad(Math.atan(x));
        case "sinh":
          return Math.sinh(x);
        case "cosh":
          return Math.cosh(x);
        case "tanh":
          return Math.tanh(x);
        case "sqrt":
          return x < 0 ? NaN : Math.sqrt(x);
        case "abs":
          return Math.abs(x);
        case "ln":
          return x <= 0 ? NaN : Math.log(x);
        case "log":
          return x <= 0 ? NaN : Math.log10(x);
        case "exp":
          return Math.exp(x);
        case "floor":
          return Math.floor(x);
        case "ceil":
          return Math.ceil(x);
        case "round":
          return Math.round(x);
        case "min":
          return Math.min(...args);
        case "max":
          return Math.max(...args);
        case "fact":
          return factorial(x);
        case "ncr":
          return args.length >= 2 ? combinations(args[0], args[1]) : NaN;
        case "npr":
          return args.length >= 2 ? permutations(args[0], args[1]) : NaN;
        default:
          return NaN;
      }
    }
  }
}

export type CompiledGraphExpression =
  | {
      ok: true;
      variables: string[];
      evaluate: (vars: Record<string, number>, angleMode?: "rad" | "deg") => number;
    }
  | {
      ok: false;
      error: string;
    };

function compileRawGraphExpression(expression: string): CompiledGraphExpression {
  const tokenized = tokenize(expression, false);
  if (!tokenized.ok) return tokenized;
  try {
    const parser = new ExpressionParser(tokenized.tokens);
    const ast = parser.parse();
    const varsSet = new Set<string>();
    collectAstVars(ast, varsSet);
    return {
      ok: true,
      variables: Array.from(varsSet),
      evaluate: (vars, angleMode = "rad") => {
        const res = evaluateAst(ast, vars, angleMode);
        return Number.isFinite(res) ? res : NaN;
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "表达式语法错误",
    };
  }
}

export function compileGraphExpression(expression: string): CompiledGraphExpression {
  const tokenized = tokenize(expression, true);
  if (!tokenized.ok) return tokenized;
  try {
    const parser = new ExpressionParser(tokenized.tokens);
    const ast = parser.parse();
    const varsSet = new Set<string>();
    collectAstVars(ast, varsSet);
    return {
      ok: true,
      variables: Array.from(varsSet),
      evaluate: (vars, angleMode = "rad") => {
        const res = evaluateAst(ast, vars, angleMode);
        return Number.isFinite(res) ? res : NaN;
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "表达式语法错误",
    };
  }
}

/* ==========================================================================
 * 隐函数、不等式与分段函数解析器
 * ========================================================================== */

export type InequalityOperator = "<" | "<=" | ">" | ">=";

export type CompiledRelationExpression =
  | {
      ok: true;
      kind: "explicit";
      variables: string[];
      evaluate: (vars: Record<string, number>, angleMode?: "rad" | "deg") => number;
    }
  | {
      ok: true;
      kind: "piecewise";
      variables: string[];
      evaluate: (vars: Record<string, number>, angleMode?: "rad" | "deg") => number;
    }
  | {
      ok: true;
      kind: "implicit";
      variables: string[];
      /** F(x, y) - G(x, y) = 0 */
      evaluateDiff: (vars: Record<string, number>, angleMode?: "rad" | "deg") => number;
    }
  | {
      ok: true;
      kind: "inequality";
      operator: InequalityOperator;
      isStrict: boolean;
      variables: string[];
      /** F(x, y) - G(x, y) */
      evaluateDiff: (vars: Record<string, number>, angleMode?: "rad" | "deg") => number;
      satisfies: (vars: Record<string, number>, angleMode?: "rad" | "deg") => boolean;
    }
  | {
      ok: false;
      error: string;
    };

function splitTopLevel(input: string, sep: string): string[] {
  const parts: string[] = [];
  let depthParen = 0;
  let depthBrace = 0;
  let start = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === "(") depthParen += 1;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (ch === "{") depthBrace += 1;
    else if (ch === "}") depthBrace = Math.max(0, depthBrace - 1);
    else if (depthParen === 0 && depthBrace === 0 && input.slice(i, i + sep.length) === sep) {
      parts.push(input.slice(start, i));
      start = i + sep.length;
      i += sep.length - 1;
    }
  }
  parts.push(input.slice(start));
  return parts;
}

function findTopLevelRelationOp(
  input: string,
): { op: InequalityOperator | "="; index: number; length: number } | null {
  let depthParen = 0;
  let depthBrace = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === "(") {
      depthParen += 1;
      continue;
    }
    if (ch === ")") {
      depthParen = Math.max(0, depthParen - 1);
      continue;
    }
    if (ch === "{") {
      depthBrace += 1;
      continue;
    }
    if (ch === "}") {
      depthBrace = Math.max(0, depthBrace - 1);
      continue;
    }
    if (depthParen > 0 || depthBrace > 0) continue;

    const two = input.slice(i, i + 2);
    if (two === "<=" || two === ">=") {
      return { op: two, index: i, length: 2 };
    }
    if (ch === "≤") return { op: "<=", index: i, length: 1 };
    if (ch === "≥") return { op: ">=", index: i, length: 1 };
    if (ch === "<" || ch === ">" || ch === "=") {
      return { op: ch, index: i, length: 1 };
    }
  }
  return null;
}

function compareOp(lhs: number, op: InequalityOperator | "=", rhs: number): boolean {
  if (!Number.isFinite(lhs) || !Number.isFinite(rhs)) return false;
  switch (op) {
    case "<":
      return lhs < rhs;
    case "<=":
      return lhs <= rhs;
    case ">":
      return lhs > rhs;
    case ">=":
      return lhs >= rhs;
    case "=":
      return Math.abs(lhs - rhs) < 1e-6;
  }
}

interface CompiledCondition {
  variables: string[];
  test: (vars: Record<string, number>, angleMode?: "rad" | "deg") => boolean;
}

function compilePiecewiseCondition(rawCond: string): { ok: true; cond: CompiledCondition } | { ok: false; error: string } {
  const normalized = rawCond
    .trim()
    .replace(/≤/g, "<=")
    .replace(/≥/g, ">=")
    .replace(/\band\b/gi, "&&");
  if (!normalized) {
    return { ok: false, error: "分段条件不能为空" };
  }
  const clauses = normalized.split("&&").map((c) => c.trim()).filter(Boolean);
  const compiledClauses: Array<(vars: Record<string, number>, angleMode?: "rad" | "deg") => boolean> = [];
  const allVars = new Set<string>();

  for (const clause of clauses) {
    // 支持链式不等式，如 -2 <= x < 2
    const ops: Array<{ op: InequalityOperator | "="; index: number; len: number }> = [];
    let depth = 0;
    for (let i = 0; i < clause.length; i += 1) {
      const ch = clause[i];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth = Math.max(0, depth - 1);
      else if (depth === 0) {
        const two = clause.slice(i, i + 2);
        if (two === "<=" || two === ">=") {
          ops.push({ op: two, index: i, len: 2 });
          i += 1;
        } else if (ch === "<" || ch === ">" || ch === "=") {
          ops.push({ op: ch, index: i, len: 1 });
        }
      }
    }
    if (ops.length === 0) {
      return { ok: false, error: `分段条件「${clause}」缺少比较符号（<, <=, >, >=, =）` };
    }
    const exprStrings: string[] = [];
    let cursor = 0;
    for (const item of ops) {
      exprStrings.push(clause.slice(cursor, item.index).trim());
      cursor = item.index + item.len;
    }
    exprStrings.push(clause.slice(cursor).trim());

    const compiledExprs: Array<Extract<CompiledGraphExpression, { ok: true }>> = [];
    for (const es of exprStrings) {
      const res = compileRawGraphExpression(es);
      if (!res.ok) return { ok: false, error: `分段条件错误：${res.error}` };
      compiledExprs.push(res);
      for (const v of res.variables) allVars.add(v);
    }

    compiledClauses.push((vars, angleMode) => {
      for (let i = 0; i < ops.length; i += 1) {
        const lv = compiledExprs[i].evaluate(vars, angleMode);
        const rv = compiledExprs[i + 1].evaluate(vars, angleMode);
        if (!compareOp(lv, ops[i].op, rv)) return false;
      }
      return true;
    });
  }

  return {
    ok: true,
    cond: {
      variables: Array.from(allVars),
      test: (vars, angleMode) => compiledClauses.every((fn) => fn(vars, angleMode)),
    },
  };
}

/**
 * 解析分段函数语法：{x < 0: -x, x >= 0: x^2}（可选带默认分支与 y= 前缀）。
 */
export function compilePiecewiseExpression(raw: string): CompiledRelationExpression {
  const cleaned = raw
    .trim()
    .replace(/^y\s*=\s*/i, "")
    .replace(/^[a-z]\s*\(\s*x\s*\)\s*=\s*/i, "")
    .trim();
  if (!cleaned.startsWith("{") || !cleaned.endsWith("}")) {
    return { ok: false, error: "分段函数需使用大括号，如 {x < 0: -x, x >= 0: x^2}" };
  }
  const inner = cleaned.slice(1, -1).trim();
  if (!inner) {
    return { ok: false, error: "分段函数内容不能为空" };
  }
  const branchStrings = splitTopLevel(inner, ",").map((s) => s.trim()).filter(Boolean);
  if (branchStrings.length === 0) {
    return { ok: false, error: "分段函数至少需要一个分支" };
  }

  const branches: Array<{
    cond: CompiledCondition | null;
    expr: Extract<CompiledGraphExpression, { ok: true }>;
  }> = [];
  const allVars = new Set<string>();

  for (const branchStr of branchStrings) {
    const colonParts = splitTopLevel(branchStr, ":");
    if (colonParts.length === 1) {
      const compiledExpr = compileRawGraphExpression(colonParts[0]);
      if (!compiledExpr.ok) return compiledExpr;
      for (const v of compiledExpr.variables) allVars.add(v);
      branches.push({ cond: null, expr: compiledExpr });
    } else if (colonParts.length === 2) {
      const compiledCond = compilePiecewiseCondition(colonParts[0]);
      if (!compiledCond.ok) return compiledCond;
      const compiledExpr = compileRawGraphExpression(colonParts[1]);
      if (!compiledExpr.ok) return compiledExpr;
      for (const v of compiledCond.cond.variables) allVars.add(v);
      for (const v of compiledExpr.variables) allVars.add(v);
      branches.push({ cond: compiledCond.cond, expr: compiledExpr });
    } else {
      return { ok: false, error: `分段分支「${branchStr}」格式错误，应为 条件: 表达式` };
    }
  }

  return {
    ok: true,
    kind: "piecewise",
    variables: Array.from(allVars),
    evaluate: (vars, angleMode = "rad") => {
      for (const br of branches) {
        if (!br.cond || br.cond.test(vars, angleMode)) {
          return br.expr.evaluate(vars, angleMode);
        }
      }
      return NaN;
    },
  };
}

/**
 * 统一解析显式函数、分段函数、隐函数 F(x,y)=G(x,y) 与不等式 F(x,y) < / <= / > / >= G(x,y)。
 */
export function compileRelationExpression(expression: string): CompiledRelationExpression {
  const trimmed = expression.trim();
  if (!trimmed) return { ok: false, error: "表达式不能为空" };

  // 1. 检测分段函数 { ... }
  const withoutAssign = trimmed
    .replace(/^y\s*=\s*/i, "")
    .replace(/^[a-z]\s*\(\s*x\s*\)\s*=\s*/i, "")
    .trim();
  if (withoutAssign.startsWith("{") && withoutAssign.endsWith("}")) {
    return compilePiecewiseExpression(trimmed);
  }

  // 2. 检测顶层关系运算符（<=, >=, <, >, =）
  const rel = findTopLevelRelationOp(trimmed);
  if (rel) {
    const lhsRaw = trimmed.slice(0, rel.index).trim();
    const rhsRaw = trimmed.slice(rel.index + rel.length).trim();
    if (!lhsRaw || !rhsRaw) {
      return { ok: false, error: `关系符号「${rel.op}」两侧均需填写表达式` };
    }

    // 若为标准显式函数 y = f(x) 或 f(x) = expr（且右侧不含 y），归类为 explicit
    if (
      rel.op === "=" &&
      (/^y$/i.test(lhsRaw) || /^[a-z]\s*\(\s*x\s*\)$/i.test(lhsRaw))
    ) {
      const compiledRhs = compileRawGraphExpression(rhsRaw);
      if (!compiledRhs.ok) return compiledRhs;
      if (!compiledRhs.variables.includes("y")) {
        return {
          ok: true,
          kind: "explicit",
          variables: compiledRhs.variables,
          evaluate: compiledRhs.evaluate,
        };
      }
    }

    const lhs = compileRawGraphExpression(lhsRaw);
    if (!lhs.ok) return { ok: false, error: `左侧表达式错误：${lhs.error}` };
    const rhs = compileRawGraphExpression(rhsRaw);
    if (!rhs.ok) return { ok: false, error: `右侧表达式错误：${rhs.error}` };

    const vars = Array.from(new Set([...lhs.variables, ...rhs.variables]));
    const evaluateDiff = (varsMap: Record<string, number>, angleMode: "rad" | "deg" = "rad") => {
      const l = lhs.evaluate(varsMap, angleMode);
      const r = rhs.evaluate(varsMap, angleMode);
      if (!Number.isFinite(l) || !Number.isFinite(r)) return NaN;
      return l - r;
    };

    if (rel.op === "=") {
      return {
        ok: true,
        kind: "implicit",
        variables: vars,
        evaluateDiff,
      };
    }

    const op = rel.op;
    const isStrict = op === "<" || op === ">";
    const satisfies = (varsMap: Record<string, number>, angleMode: "rad" | "deg" = "rad") => {
      const d = evaluateDiff(varsMap, angleMode);
      if (!Number.isFinite(d)) return false;
      if (op === "<") return d < 0;
      if (op === "<=") return d <= 0;
      if (op === ">") return d > 0;
      return d >= 0;
    };
    return {
      ok: true,
      kind: "inequality",
      operator: op,
      isStrict,
      variables: vars,
      evaluateDiff,
      satisfies,
    };
  }

  // 3. 默认显式函数
  const explicit = compileGraphExpression(trimmed);
  if (!explicit.ok) return explicit;
  return {
    ok: true,
    kind: "explicit",
    variables: explicit.variables,
    evaluate: explicit.evaluate,
  };
}

/**
 * 从表达式列表中提取自由参数名称（如 a, b, c, k），排除自变量（x, y, t, theta）与常量。
 */
export function extractFreeParameters(
  expressions: readonly string[],
  boundVars: readonly string[] = ["x", "y", "t", "theta", "ans"],
): string[] {
  const bound = new Set(boundVars.map((v) => v.toLowerCase()));
  const found = new Set<string>();
  for (const expr of expressions) {
    const compiled = compileRelationExpression(expr);
    if (!compiled.ok) continue;
    for (const v of compiled.variables) {
      if (!bound.has(v) && /^[a-z]$/.test(v)) {
        found.add(v);
      }
    }
  }
  return Array.from(found).sort();
}

/* ==========================================================================
 * Marching Squares 隐函数等值线与不等式可行域着色算法
 * ========================================================================== */

export interface MarchingSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface ViewportBounds {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

function interpZero(v1: number, v2: number): number {
  const denom = v2 - v1;
  if (Math.abs(denom) < 1e-12) return 0.5;
  return Math.max(0, Math.min(1, -v1 / denom));
}

/**
 * 使用 Marching Squares 算法求解 F(x, y) = 0 在视口内的全部等值线段。
 */
export function computeMarchingSquaresSegments(
  evalDiff: (x: number, y: number) => number,
  viewport: ViewportBounds,
  nx = 64,
  ny = 44,
): MarchingSegment[] {
  const dx = (viewport.xMax - viewport.xMin) / nx;
  const dy = (viewport.yMax - viewport.yMin) / ny;
  if (dx <= 0 || dy <= 0) return [];

  const grid: number[][] = Array.from({ length: ny + 1 }, (_, j) => {
    const y = viewport.yMin + j * dy;
    return Array.from({ length: nx + 1 }, (_, i) => {
      const x = viewport.xMin + i * dx;
      return evalDiff(x, y);
    });
  });

  const segments: MarchingSegment[] = [];

  for (let j = 0; j < ny; j += 1) {
    const y0 = viewport.yMin + j * dy;
    const y1 = y0 + dy;
    for (let i = 0; i < nx; i += 1) {
      const x0 = viewport.xMin + i * dx;
      const x1 = x0 + dx;

      // 四角顺序：v0=左下, v1=右下, v2=右上, v3=左上
      const v0 = grid[j][i];
      const v1 = grid[j][i + 1];
      const v2 = grid[j + 1][i + 1];
      const v3 = grid[j + 1][i];
      if (
        !Number.isFinite(v0) ||
        !Number.isFinite(v1) ||
        !Number.isFinite(v2) ||
        !Number.isFinite(v3)
      ) {
        continue;
      }

      const idx =
        (v0 >= 0 ? 1 : 0) |
        (v1 >= 0 ? 2 : 0) |
        (v2 >= 0 ? 4 : 0) |
        (v3 >= 0 ? 8 : 0);

      if (idx === 0 || idx === 15) continue;

      // 四条边的交点：0=底边(v0-v1), 1=右边(v1-v2), 2=顶边(v3-v2), 3=左边(v0-v3)
      const edgePt = (edge: number): { x: number; y: number } => {
        if (edge === 0) return { x: x0 + interpZero(v0, v1) * dx, y: y0 };
        if (edge === 1) return { x: x1, y: y0 + interpZero(v1, v2) * dy };
        if (edge === 2) return { x: x0 + interpZero(v3, v2) * dx, y: y1 };
        return { x: x0, y: y0 + interpZero(v0, v3) * dy };
      };

      const pushPair = (eA: number, eB: number) => {
        const pA = edgePt(eA);
        const pB = edgePt(eB);
        segments.push({ x1: pA.x, y1: pA.y, x2: pB.x, y2: pB.y });
      };

      switch (idx) {
        case 1:
        case 14:
          pushPair(0, 3);
          break;
        case 2:
        case 13:
          pushPair(0, 1);
          break;
        case 3:
        case 12:
          pushPair(1, 3);
          break;
        case 4:
        case 11:
          pushPair(1, 2);
          break;
        case 6:
        case 9:
          pushPair(0, 2);
          break;
        case 7:
        case 8:
          pushPair(2, 3);
          break;
        case 5: {
          const center = evalDiff((x0 + x1) / 2, (y0 + y1) / 2);
          if (Number.isFinite(center) && center >= 0) {
            pushPair(0, 1);
            pushPair(2, 3);
          } else {
            pushPair(0, 3);
            pushPair(1, 2);
          }
          break;
        }
        case 10: {
          const center = evalDiff((x0 + x1) / 2, (y0 + y1) / 2);
          if (Number.isFinite(center) && center >= 0) {
            pushPair(0, 3);
            pushPair(1, 2);
          } else {
            pushPair(0, 1);
            pushPair(2, 3);
          }
          break;
        }
      }
    }
  }

  return segments;
}

/**
 * 计算不等式可行域多边形网格（每个满足条件的网格单元返回数学坐标多边形顶点列表），
 * 在边界单元格上通过线性插值精确贴合等值线。
 */
export function computeInequalityFillPolygons(
  evalDiff: (x: number, y: number) => number,
  operator: InequalityOperator,
  viewport: ViewportBounds,
  nx = 52,
  ny = 36,
): Array<Array<{ x: number; y: number }>> {
  const dx = (viewport.xMax - viewport.xMin) / nx;
  const dy = (viewport.yMax - viewport.yMin) / ny;
  if (dx <= 0 || dy <= 0) return [];

  // 归一化符号：正值表示满足不等式
  const sign = operator === ">" || operator === ">=" ? 1 : -1;
  const grid: number[][] = Array.from({ length: ny + 1 }, (_, j) => {
    const y = viewport.yMin + j * dy;
    return Array.from({ length: nx + 1 }, (_, i) => {
      const x = viewport.xMin + i * dx;
      const v = evalDiff(x, y);
      return Number.isFinite(v) ? sign * v : NaN;
    });
  });

  const polygons: Array<Array<{ x: number; y: number }>> = [];

  for (let j = 0; j < ny; j += 1) {
    const y0 = viewport.yMin + j * dy;
    const y1 = y0 + dy;
    for (let i = 0; i < nx; i += 1) {
      const x0 = viewport.xMin + i * dx;
      const x1 = x0 + dx;
      const corners = [
        { x: x0, y: y0, v: grid[j][i] },
        { x: x1, y: y0, v: grid[j][i + 1] },
        { x: x1, y: y1, v: grid[j + 1][i + 1] },
        { x: x0, y: y1, v: grid[j + 1][i] },
      ];
      if (corners.some((c) => !Number.isFinite(c.v))) continue;

      const insideCount = corners.filter((c) => c.v >= 0).length;
      if (insideCount === 0) continue;
      if (insideCount === 4) {
        polygons.push([
          { x: x0, y: y0 },
          { x: x1, y: y0 },
          { x: x1, y: y1 },
          { x: x0, y: y1 },
        ]);
        continue;
      }

      // Sutherland-Hodgman 思想沿单元格四边裁剪出 v >= 0 区域多边形
      const poly: Array<{ x: number; y: number }> = [];
      for (let k = 0; k < 4; k += 1) {
        const curr = corners[k];
        const next = corners[(k + 1) % 4];
        const currIn = curr.v >= 0;
        const nextIn = next.v >= 0;
        if (currIn) {
          poly.push({ x: curr.x, y: curr.y });
        }
        if (currIn !== nextIn) {
          const t = interpZero(curr.v, next.v);
          poly.push({
            x: curr.x + t * (next.x - curr.x),
            y: curr.y + t * (next.y - curr.y),
          });
        }
      }
      if (poly.length >= 3) {
        polygons.push(poly);
      }
    }
  }

  return polygons;
}

/* ==========================================================================
 * 动态切线与法线求解
 * ========================================================================== */

export interface TangentNormalInfo {
  x0: number;
  y0: number;
  slope: number;
  tangentEquation: string;
  normalSlope: number | null;
  normalEquation: string;
  evaluateTangent: (x: number) => number;
  evaluateNormal: ((x: number) => number) | null;
}

function fmtSigned(v: number): string {
  const clean = Math.abs(v) < 1e-6 ? 0 : v;
  const str = Number(clean.toFixed(3)).toString();
  return clean >= 0 ? `+ ${str}` : `- ${Number(Math.abs(clean).toFixed(3)).toString()}`;
}

export function computeTangentAndNormal(
  fn: (x: number) => number,
  x0: number,
): TangentNormalInfo | null {
  if (!Number.isFinite(x0)) return null;
  const y0 = fn(x0);
  const slope = numericalDerivative(fn, x0);
  if (!Number.isFinite(y0) || !Number.isFinite(slope)) return null;

  const cleanSlope = Math.abs(slope) < 1e-6 ? 0 : slope;
  const intercept = y0 - cleanSlope * x0;
  const tangentEquation =
    cleanSlope === 0
      ? `y = ${Number(y0.toFixed(3))}`
      : `y = ${Number(cleanSlope.toFixed(3))}x ${fmtSigned(intercept)}`;

  let normalSlope: number | null = null;
  let normalEquation: string;
  let evaluateNormal: ((x: number) => number) | null = null;

  if (Math.abs(cleanSlope) < 1e-5) {
    normalEquation = `x = ${Number(x0.toFixed(3))}`;
  } else {
    normalSlope = -1 / cleanSlope;
    const nIntercept = y0 - normalSlope * x0;
    normalEquation = `y = ${Number(normalSlope.toFixed(3))}x ${fmtSigned(nIntercept)}`;
    evaluateNormal = (x: number) => y0 + normalSlope! * (x - x0);
  }

  return {
    x0,
    y0,
    slope: cleanSlope,
    tangentEquation,
    normalSlope,
    normalEquation,
    evaluateTangent: (x: number) => y0 + cleanSlope * (x - x0),
    evaluateNormal,
  };
}

/* ==========================================================================
 * 微积分与关键特征点数值求解
 * ========================================================================== */

export function numericalDerivative(
  fn: (x: number) => number,
  x: number,
  h = 1e-5,
): number {
  const fPlus = fn(x + h);
  const fMinus = fn(x - h);
  if (!Number.isFinite(fPlus) || !Number.isFinite(fMinus)) return NaN;
  return (fPlus - fMinus) / (2 * h);
}

/**
 * 复合辛普森法（Composite Simpson's Rule）数值定积分。
 */
export function numericalIntegral(
  fn: (x: number) => number,
  x1: number,
  x2: number,
  subIntervals = 200,
): number {
  if (!Number.isFinite(x1) || !Number.isFinite(x2)) return NaN;
  if (Math.abs(x2 - x1) < 1e-12) return 0;
  const n = subIntervals % 2 === 0 ? subIntervals : subIntervals + 1;
  const h = (x2 - x1) / n;
  const fa = fn(x1);
  const fb = fn(x2);
  if (!Number.isFinite(fa) || !Number.isFinite(fb)) return NaN;
  let sum = fa + fb;
  for (let i = 1; i < n; i += 1) {
    const xi = x1 + i * h;
    const yi = fn(xi);
    if (!Number.isFinite(yi)) return NaN;
    sum += (i % 2 === 0 ? 2 : 4) * yi;
  }
  return (sum * h) / 3;
}

export interface FeaturePoint {
  id: string;
  kind: "root" | "max" | "min" | "intersection";
  x: number;
  y: number;
  label: string;
  curveId: string;
  otherCurveId?: string;
}

function dedupePoints(points: Array<{ x: number; y: number }>, tol = 1e-3): Array<{ x: number; y: number }> {
  const out: Array<{ x: number; y: number }> = [];
  for (const pt of points) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    if (!out.some((existing) => Math.hypot(existing.x - pt.x, existing.y - pt.y) < tol)) {
      out.push(pt);
    }
  }
  return out;
}

function bisectRoot(fn: (x: number) => number, a: number, b: number, iterations = 36): number {
  let lo = a;
  let hi = b;
  let flo = fn(lo);
  for (let i = 0; i < iterations; i += 1) {
    const mid = (lo + hi) / 2;
    const fmid = fn(mid);
    if (!Number.isFinite(fmid)) return NaN;
    if (Math.abs(fmid) < 1e-10) return mid;
    if ((flo < 0 && fmid < 0) || (flo > 0 && fmid > 0)) {
      lo = mid;
      flo = fmid;
    } else {
      hi = mid;
    }
  }
  return (lo + hi) / 2;
}

/**
 * 在 [xMin, xMax] 区间内数值求解函数零点（含穿越零点与相切零点）。
 */
export function findFunctionRoots(
  fn: (x: number) => number,
  xMin: number,
  xMax: number,
  steps = 360,
): Array<{ x: number; y: number }> {
  if (xMax <= xMin) return [];
  const dx = (xMax - xMin) / steps;
  const raw: Array<{ x: number; y: number }> = [];

  let prevX = xMin;
  let prevY = fn(prevX);

  for (let i = 1; i <= steps; i += 1) {
    const currX = xMin + i * dx;
    const currY = fn(currX);

    if (Number.isFinite(prevY) && Number.isFinite(currY)) {
      if (Math.abs(prevY) < 1e-6) {
        raw.push({ x: prevX, y: 0 });
      } else if (prevY * currY < 0 && Math.abs(currY - prevY) < 1e4) {
        const rootX = bisectRoot(fn, prevX, currX);
        if (Number.isFinite(rootX) && Math.abs(fn(rootX)) < 1e-2) {
          raw.push({ x: rootX, y: 0 });
        }
      } else if (i >= 2) {
        // 检测相切零点（如 y = x^2 在 x=0）
        const prev2X = xMin + (i - 2) * dx;
        const prev2Y = fn(prev2X);
        if (
          Number.isFinite(prev2Y) &&
          Math.abs(prevY) < 0.08 &&
          ((prevY <= prev2Y && prevY <= currY) || (prevY >= prev2Y && prevY >= currY))
        ) {
          const minX = goldenSectionExtremum(fn, prev2X, currX, prevY <= prev2Y ? "min" : "max");
          if (Number.isFinite(minX) && Math.abs(fn(minX)) < 1e-3) {
            raw.push({ x: minX, y: 0 });
          }
        }
      }
    }
    prevX = currX;
    prevY = currY;
  }

  return dedupePoints(raw, Math.max(1e-3, (xMax - xMin) * 0.01));
}

function goldenSectionExtremum(
  fn: (x: number) => number,
  a: number,
  b: number,
  kind: "min" | "max",
  iterations = 32,
): number {
  const phi = (Math.sqrt(5) - 1) / 2;
  let lo = a;
  let hi = b;
  let c = hi - phi * (hi - lo);
  let d = lo + phi * (hi - lo);
  let fc = fn(c);
  let fd = fn(d);

  for (let i = 0; i < iterations; i += 1) {
    if (!Number.isFinite(fc) || !Number.isFinite(fd)) return NaN;
    const chooseLeft = kind === "min" ? fc < fd : fc > fd;
    if (chooseLeft) {
      hi = d;
      d = c;
      fd = fc;
      c = hi - phi * (hi - lo);
      fc = fn(c);
    } else {
      lo = c;
      c = d;
      fc = fd;
      d = lo + phi * (hi - lo);
      fd = fn(d);
    }
  }
  return (lo + hi) / 2;
}

/**
 * 在 [xMin, xMax] 区间内数值求解局部极大值与极小值。
 */
export function findLocalExtrema(
  fn: (x: number) => number,
  xMin: number,
  xMax: number,
  steps = 300,
): Array<{ x: number; y: number; kind: "max" | "min" }> {
  if (xMax <= xMin) return [];
  const dx = (xMax - xMin) / steps;
  const results: Array<{ x: number; y: number; kind: "max" | "min" }> = [];
  const tol = Math.max(1e-3, (xMax - xMin) * 0.015);

  let prevX = xMin;
  let prevD = numericalDerivative(fn, prevX);

  for (let i = 1; i <= steps; i += 1) {
    const currX = xMin + i * dx;
    const currD = numericalDerivative(fn, currX);
    if (Number.isFinite(prevD) && Number.isFinite(currD)) {
      if (Math.abs(currD) < 1e-6 && i < steps) {
        const nextX = xMin + (i + 1) * dx;
        const nextD = numericalDerivative(fn, nextX);
        if (Number.isFinite(nextD) && prevD * nextD < 0) {
          const kind: "max" | "min" = prevD > 0 ? "max" : "min";
          const ex = goldenSectionExtremum(fn, prevX, nextX, kind);
          const ey = fn(ex);
          if (
            Number.isFinite(ex) &&
            Number.isFinite(ey) &&
            Math.abs(ey) < 1e4 &&
            !results.some((p) => Math.abs(p.x - ex) < tol)
          ) {
            results.push({ x: ex, y: ey, kind });
          }
        }
      } else if (prevD * currD < 0) {
        const kind: "max" | "min" = prevD > 0 ? "max" : "min";
        const ex = goldenSectionExtremum(fn, prevX, currX, kind);
        const ey = fn(ex);
        if (
          Number.isFinite(ex) &&
          Number.isFinite(ey) &&
          Math.abs(ey) < 1e4 &&
          !results.some((p) => Math.abs(p.x - ex) < tol)
        ) {
          results.push({ x: ex, y: ey, kind });
        }
      }
    }
    prevX = currX;
    prevD = currD;
  }

  return results;
}

/**
 * 在 [xMin, xMax] 区间内数值求解两条曲线的交点。
 */
export function findCurveIntersections(
  fnA: (x: number) => number,
  fnB: (x: number) => number,
  xMin: number,
  xMax: number,
  steps = 320,
): Array<{ x: number; y: number }> {
  const diff = (x: number) => fnA(x) - fnB(x);
  const roots = findFunctionRoots(diff, xMin, xMax, steps);
  const pts: Array<{ x: number; y: number }> = [];
  for (const r of roots) {
    const yA = fnA(r.x);
    const yB = fnB(r.x);
    if (Number.isFinite(yA) && Number.isFinite(yB) && Math.abs(yA - yB) < 0.05) {
      pts.push({ x: r.x, y: (yA + yB) / 2 });
    }
  }
  return dedupePoints(pts, Math.max(1e-3, (xMax - xMin) * 0.01));
}

/* ==========================================================================
 * 科学计算器求值器
 * ========================================================================== */

export type SciCalcResult =
  | { ok: true; value: number; formatted: string }
  | { ok: false; error: string };

export function evaluateScientificExpression(
  expression: string,
  angleMode: "rad" | "deg" = "rad",
  lastAns = 0,
): SciCalcResult {
  const compiled = compileGraphExpression(expression);
  if (!compiled.ok) return compiled;

  const value = compiled.evaluate({ ans: lastAns }, angleMode);
  if (!Number.isFinite(value)) {
    return { ok: false, error: "计算结果未定义（请检查定义域或除数是否为 0）" };
  }
  const clean = Math.abs(value) < 1e-12 ? 0 : value;
  const formatted =
    Math.abs(clean) >= 1e10 || (Math.abs(clean) > 0 && Math.abs(clean) < 1e-6)
      ? clean.toExponential(6)
      : Number(clean.toPrecision(10)).toString();
  return { ok: true, value: clean, formatted };
}
