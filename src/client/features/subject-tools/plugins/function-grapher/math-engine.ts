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
  | { kind: "call"; fn: string; args: ExprNode[] };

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

const MAX_EXPRESSION_LENGTH = 180;
const MAX_PARSE_DEPTH = 48;

function tokenize(input: string): { ok: true; tokens: Token[] } | { ok: false; error: string } {
  const cleaned = input
    .trim()
    .replace(/^y\s*=\s*/i, "")
    .replace(/^r\s*=\s*/i, "")
    .replace(/^[a-z]\s*\(\s*[xtθ]\s*\)\s*=\s*/i, "")
    .replace(/π/g, " pi ")
    .replace(/θ/g, " theta ")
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

export function compileGraphExpression(expression: string): CompiledGraphExpression {
  const tokenized = tokenize(expression);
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

/**
 * 从表达式列表中提取自由参数名称（如 a, b, c, k），排除自变量（x, t, theta）与常量。
 */
export function extractFreeParameters(
  expressions: readonly string[],
  boundVars: readonly string[] = ["x", "t", "theta", "ans"],
): string[] {
  const bound = new Set(boundVars.map((v) => v.toLowerCase()));
  const found = new Set<string>();
  for (const expr of expressions) {
    const compiled = compileGraphExpression(expr);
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
