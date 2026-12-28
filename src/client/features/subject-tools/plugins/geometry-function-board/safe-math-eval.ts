/**
 * 安全递归下降数学表达式解析与求值器：
 * - 严禁使用 eval / new Function，彻底杜绝不可信输入代码注入；
 * - 支持四则运算、幂运算 (^)、一元正负号、括号、隐式乘法（如 2x、a(x-1)^2）、
 *   常量（pi, e）、参数变量及常见初高中数学函数（sin, cos, tan, abs, sqrt, ln, log, exp, floor, ceil, min, max）。
 */

type Token =
  | { type: "number"; value: number }
  | { type: "ident"; value: string }
  | { type: "op"; value: "+" | "-" | "*" | "/" | "^" }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" };

type ExprNode =
  | { kind: "number"; value: number }
  | { kind: "var"; name: string }
  | { kind: "unary"; op: "+" | "-"; arg: ExprNode }
  | { kind: "binary"; op: "+" | "-" | "*" | "/" | "^"; left: ExprNode; right: ExprNode }
  | { kind: "call"; fn: string; args: ExprNode[] };

const SAFE_FUNCTIONS: Record<string, (...args: number[]) => number> = {
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
  abs: (x) => Math.abs(x),
  sqrt: (x) => (x < 0 ? NaN : Math.sqrt(x)),
  ln: (x) => (x <= 0 ? NaN : Math.log(x)),
  log: (x) => (x <= 0 ? NaN : Math.log10(x)),
  exp: (x) => Math.exp(x),
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  min: (...args) => (args.length > 0 ? Math.min(...args) : NaN),
  max: (...args) => (args.length > 0 ? Math.max(...args) : NaN),
};

const SAFE_CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
};

const MAX_EXPRESSION_LENGTH = 160;
const MAX_PARSE_DEPTH = 48;

function tokenize(input: string): { ok: true; tokens: Token[] } | { ok: false; error: string } {
  const cleaned = input
    .trim()
    .replace(/^y\s*=\s*/i, "")
    .replace(/^f\s*\(\s*x\s*\)\s*=\s*/i, "")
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
      if (lower in SAFE_FUNCTIONS || lower in SAFE_CONSTANTS || ident.length === 1) {
        rawTokens.push({ type: "ident", value: lower });
      } else {
        // 支持如 "ax" / "kx" 拆分为单字母隐式乘法
        for (const letter of ident) {
          rawTokens.push({ type: "ident", value: letter.toLowerCase() });
        }
      }
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "^") {
      rawTokens.push({ type: "op", value: ch });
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

  // 插入隐式乘号：如 2x -> 2 * x，(x+1)(x-1) -> (x+1) * (x-1)，2sin(x) -> 2 * sin(x)
  const tokens: Token[] = [];
  for (let idx = 0; idx < rawTokens.length; idx += 1) {
    const curr = rawTokens[idx];
    const prev = tokens[tokens.length - 1];
    if (prev) {
      const prevIsValue =
        prev.type === "number" ||
        prev.type === "rparen" ||
        (prev.type === "ident" && !(prev.value in SAFE_FUNCTIONS));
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

class SafeMathParser {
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
      const base = this.parsePrimary();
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
      if (tok.value in SAFE_FUNCTIONS) {
        if (this.peek()?.type !== "lparen") {
          throw new Error(`函数 ${tok.value} 后缺少括号`);
        }
        this.consume(); // '('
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
        this.consume(); // ')'
        if (args.length === 0) {
          throw new Error(`函数 ${tok.value} 至少需要 1 个参数`);
        }
        return { kind: "call", fn: tok.value, args };
      }
      if (tok.value in SAFE_CONSTANTS) {
        return { kind: "number", value: SAFE_CONSTANTS[tok.value] };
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

function evaluateAst(node: ExprNode, vars: Record<string, number>): number {
  switch (node.kind) {
    case "number":
      return node.value;
    case "var": {
      const v = vars[node.name];
      return typeof v === "number" && Number.isFinite(v) ? v : NaN;
    }
    case "unary": {
      const val = evaluateAst(node.arg, vars);
      return node.op === "-" ? -val : val;
    }
    case "binary": {
      const l = evaluateAst(node.left, vars);
      const r = evaluateAst(node.right, vars);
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
      const fn = SAFE_FUNCTIONS[node.fn];
      if (!fn) return NaN;
      const evaluatedArgs = node.args.map((arg) => evaluateAst(arg, vars));
      if (evaluatedArgs.some((v) => !Number.isFinite(v))) return NaN;
      return fn(...evaluatedArgs);
    }
  }
}

export type CompiledSafeMathResult =
  | {
      ok: true;
      evaluate: (vars: Record<string, number>) => number;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * 将数学表达式编译为安全的无副作用求值函数。
 */
export function compileSafeMathExpression(expression: string): CompiledSafeMathResult {
  const tokenized = tokenize(expression);
  if (!tokenized.ok) return tokenized;
  try {
    const ast = new SafeMathParser(tokenized.tokens).parse();
    return {
      ok: true,
      evaluate: (vars) => {
        const res = evaluateAst(ast, vars);
        return Number.isFinite(res) ? res : NaN;
      },
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "表达式解析失败",
    };
  }
}
