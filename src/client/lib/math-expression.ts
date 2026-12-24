/**
 * Safe recursive-descent math expression evaluator for Mafs interactive function plotting.
 * Supports +, -, *, /, ^, parentheses, variables (x, t, a, b, c, k), constants (pi, e),
 * and standard math functions (sin, cos, tan, abs, sqrt, ln, log, exp, floor, ceil).
 * Never uses eval() or new Function().
 */

type Token =
  | { type: "num"; value: number }
  | { type: "ident"; value: string }
  | { type: "op"; value: string }
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "comma" };

const FUNCTIONS: Record<string, (x: number) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  abs: Math.abs,
  sqrt: Math.sqrt,
  ln: Math.log,
  log: Math.log10,
  exp: Math.exp,
  floor: Math.floor,
  ceil: Math.ceil,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
};

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const s = input.replace(/\s+/g, "");

  while (i < s.length) {
    const ch = s[i];
    if (/[0-9.]/.test(ch)) {
      let numStr = "";
      while (i < s.length && /[0-9.]/.test(s[i])) {
        numStr += s[i++];
      }
      const val = Number(numStr);
      if (!Number.isFinite(val)) throw new Error(`Invalid number: ${numStr}`);
      tokens.push({ type: "num", value: val });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let ident = "";
      while (i < s.length && /[a-zA-Z0-9_]/.test(s[i])) {
        ident += s[i++];
      }
      tokens.push({ type: "ident", value: ident.toLowerCase() });
      continue;
    }
    if ("+-*/^".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i++;
      continue;
    }
    throw new Error(`Unexpected character in expression: ${ch}`);
  }

  // Insert implicit multiplication (e.g., 2x -> 2*x, 2(x+1) -> 2*(x+1), (x)(x+1) -> (x)*(x+1))
  const withImplicitMul: Token[] = [];
  for (let idx = 0; idx < tokens.length; idx++) {
    const curr = tokens[idx];
    const prev = withImplicitMul[withImplicitMul.length - 1];
    if (prev) {
      const prevEndsValue =
        prev.type === "num" ||
        prev.type === "rparen" ||
        (prev.type === "ident" && !(prev.value in FUNCTIONS));
      const currStartsValue = curr.type === "ident" || curr.type === "lparen";
      if (prevEndsValue && currStartsValue) {
        withImplicitMul.push({ type: "op", value: "*" });
      }
    }
    withImplicitMul.push(curr);
  }

  return withImplicitMul;
}

export function compileSafeMathExpression(
  expression: string,
): (vars: Record<string, number>) => number {
  const cleaned = expression.trim().replace(/^y\s*=\s*/i, "").replace(/^f\s*\(\s*x\s*\)\s*=\s*/i, "");
  const tokens = tokenize(cleaned);

  return (vars: Record<string, number>): number => {
    let pos = 0;

    const peek = () => tokens[pos];
    const consume = () => tokens[pos++];

    function parseExpr(): number {
      let left = parseTerm();
      while (peek()?.type === "op" && (peek() as { value: string }).value === "+" || (peek()?.type === "op" && (peek() as { value: string }).value === "-")) {
        const op = (consume() as { type: "op"; value: string }).value;
        const right = parseTerm();
        left = op === "+" ? left + right : left - right;
      }
      return left;
    }

    function parseTerm(): number {
      let left = parsePower();
      while (peek()?.type === "op" && ((peek() as { value: string }).value === "*" || (peek() as { value: string }).value === "/")) {
        const op = (consume() as { type: "op"; value: string }).value;
        const right = parsePower();
        left = op === "*" ? left * right : left / right;
      }
      return left;
    }

    function parsePower(): number {
      const base = parseUnary();
      if (peek()?.type === "op" && (peek() as { value: string }).value === "^") {
        consume();
        const exp = parsePower(); // right-associative
        return Math.pow(base, exp);
      }
      return base;
    }

    function parseUnary(): number {
      if (peek()?.type === "op" && (peek() as { value: string }).value === "-") {
        consume();
        return -parseUnary();
      }
      if (peek()?.type === "op" && (peek() as { value: string }).value === "+") {
        consume();
        return parseUnary();
      }
      return parsePrimary();
    }

    function parsePrimary(): number {
      const tok = peek();
      if (!tok) return Number.NaN;
      if (tok.type === "num") {
        consume();
        return tok.value;
      }
      if (tok.type === "ident") {
        consume();
        if (tok.value === "pi") return Math.PI;
        if (tok.value === "e") return Math.E;
        if (tok.value in FUNCTIONS && peek()?.type === "lparen") {
          consume(); // '('
          const arg = parseExpr();
          if (peek()?.type === "rparen") consume();
          return FUNCTIONS[tok.value](arg);
        }
        if (tok.value in vars) {
          return vars[tok.value];
        }
        return Number.NaN;
      }
      if (tok.type === "lparen") {
        consume();
        const val = parseExpr();
        if (peek()?.type === "rparen") consume();
        return val;
      }
      return Number.NaN;
    }

    try {
      return parseExpr();
    } catch {
      return Number.NaN;
    }
  };
}
