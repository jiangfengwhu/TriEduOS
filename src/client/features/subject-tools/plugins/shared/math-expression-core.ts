/**
 * 学科工具插件共享的安全数学表达式解析求值与坐标刻度内核：
 * - 严禁使用 eval / new Function，纯 AST 解析求值；
 * - 支持四则、幂运算、阶乘 (!)、括号、隐式乘法、自由参数提取、Unicode 符号规范化与拼写纠错；
 * - 默认采用弧度制 (angleMode = "rad") 与 1e-12 除零/正切极点防护；
 * - 提供统一的坐标轴刻度步长计算 computeNiceStep。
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

export function compileRawGraphExpression(expression: string): CompiledGraphExpression {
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

/**
 * 计算坐标轴网格的友好刻度步长（1 / 2 / 5 × 10^k）。
 */
export function computeNiceStep(span: number): number {
  const rough = span / 8;
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(rough, 1e-6))));
  const norm = rough / pow;
  if (norm < 1.5) return pow;
  if (norm < 3.5) return 2 * pow;
  if (norm < 7.5) return 5 * pow;
  return 10 * pow;
}
