import { compileSafeMathExpression } from "../../lib/math-expression";

export type StemWorkbenchTab = "mafs" | "jsxgraph" | "matter";
export type StemLocale = "zh-CN" | "en";

export interface MafsCanvasConfig {
  title?: string;
  viewBox?: { x?: [number, number]; y?: [number, number] };
  functions?: Array<{
    expr: string;
    color?: string;
    label?: string;
  }>;
  parametric?: Array<{
    x: string;
    y: string;
    domain?: [number, number];
    color?: string;
  }>;
  movablePoint?: {
    initial?: [number, number];
    label?: string;
    showTangentOnFirst?: boolean;
  };
  vectors?: Array<{
    tail?: [number, number];
    tip: [number, number];
    color?: string;
  }>;
  height?: number;
}

export interface JsxGraphElementSpec {
  type:
    | "point"
    | "line"
    | "segment"
    | "circle"
    | "polygon"
    | "angle"
    | "midpoint"
    | "perpendicular"
    | "glider"
    | "parabola"
    | "circumcircle";
  id?: string;
  parents: Array<number | string>;
  attrs?: Record<string, unknown>;
}

export interface JsxGraphCanvasConfig {
  title?: string;
  preset?: "triangle-circumcircle" | "circle-tangent" | "parabola-focus";
  presetPoints?: Record<string, [number, number]>;
  boundingbox?: [number, number, number, number];
  axis?: boolean;
  grid?: boolean;
  height?: number;
  elements?: JsxGraphElementSpec[];
}

export interface MatterPhysicsConfig {
  title?: string;
  preset?: "inclined-plane" | "elastic-collision" | "pendulum";
  angleDeg?: number;
  friction?: number;
  gravity?: number;
  height?: number;
}

export interface StemSummarySnapshot {
  mafsPoint?: { x: number; y: number; firstY: number };
  geometryPoints?: Array<{ name: string; x: number; y: number }>;
  physicsTelemetry?: { speed: number; x: number; y: number };
}

export interface MafsExpressionValidationResult {
  valid: boolean;
  error?: string;
}

const ALLOWED_MATH_IDENTIFIERS = new Set([
  "x",
  "t",
  "a",
  "b",
  "c",
  "k",
  "pi",
  "e",
  "sin",
  "cos",
  "tan",
  "asin",
  "acos",
  "atan",
  "abs",
  "sqrt",
  "ln",
  "log",
  "exp",
  "floor",
  "ceil",
  "sinh",
  "cosh",
  "tanh",
]);

export function normalizeMathFormulaLocale(locale?: string): StemLocale {
  return locale === "en" ? "en" : "zh-CN";
}

/**
 * Validates a Mafs function expression against the safe whitelist compiler
 * (`compileSafeMathExpression`) without ever using eval() or new Function().
 */
export function validateMafsExpression(
  expression: string,
  locale: StemLocale = "zh-CN",
): MafsExpressionValidationResult {
  const isEn = locale === "en";
  const cleaned = expression
    .trim()
    .replace(/^y\s*=\s*/i, "")
    .replace(/^f\s*\(\s*x\s*\)\s*=\s*/i, "")
    .trim();

  if (!cleaned) {
    return {
      valid: false,
      error: isEn ? "Expression cannot be empty" : "函数表达式不能为空",
    };
  }

  // Reject any disallowed identifiers (e.g. window, process, eval, constructor, unknown symbols)
  const identifiers = cleaned.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) ?? [];
  for (const rawIdent of identifiers) {
    const ident = rawIdent.toLowerCase();
    if (!ALLOWED_MATH_IDENTIFIERS.has(ident)) {
      return {
        valid: false,
        error: isEn
          ? `Disallowed or unknown identifier: "${rawIdent}"`
          : `包含不支持或未授权的标识符：“${rawIdent}”`,
      };
    }
  }

  // Reject unbalanced parentheses
  let depth = 0;
  for (const ch of cleaned) {
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth < 0) {
        return {
          valid: false,
          error: isEn ? "Unbalanced parentheses" : "括号不匹配",
        };
      }
    }
  }
  if (depth !== 0) {
    return {
      valid: false,
      error: isEn ? "Unbalanced parentheses" : "括号不匹配",
    };
  }

  try {
    const compiled = compileSafeMathExpression(cleaned);
    // Probe a few sample points so expressions like "2 + * 3" fail fast while domain-limited
    // functions like sqrt(x - 1) or ln(x) still succeed.
    const samples = [0.5, 1, 2, 3.5, -1];
    let hasFinite = false;
    for (const x of samples) {
      const val = compiled({ x, t: x, a: 1, b: 1, c: 0, k: 1 });
      if (Number.isFinite(val)) {
        hasFinite = true;
        break;
      }
    }
    if (!hasFinite) {
      return {
        valid: false,
        error: isEn
          ? "Expression does not evaluate to a finite value"
          : "表达式无法计算为有效实数值，请检查语法",
      };
    }
    return { valid: true };
  } catch (err) {
    return {
      valid: false,
      error:
        err instanceof Error
          ? err.message
          : isEn
            ? "Invalid math expression"
            : "函数表达式语法无效",
    };
  }
}

/**
 * Serializes a STEM canvas configuration into a standard Markdown fenced code block
 * compatible with `RichContentMarkdown.tsx` (`mafs` / `jsxgraph` / `matter`).
 */
export function serializeStemCanvasBlock(
  kind: StemWorkbenchTab,
  config: MafsCanvasConfig | JsxGraphCanvasConfig | MatterPhysicsConfig,
): string {
  const json = JSON.stringify(config, null, 2);
  return `\`\`\`${kind}\n${json}\n\`\`\``;
}

/**
 * Formats a concise localized Markdown parameter summary for insertion into written answers.
 */
export function formatStemParameterSummary(
  kind: StemWorkbenchTab,
  config: MafsCanvasConfig | JsxGraphCanvasConfig | MatterPhysicsConfig,
  locale: StemLocale = "zh-CN",
  snapshot?: StemSummarySnapshot,
): string {
  const isEn = locale === "en";

  if (kind === "mafs") {
    const cfg = config as MafsCanvasConfig;
    const fns = (cfg.functions ?? [])
      .map((f) => f.label?.trim() || `y = ${f.expr.trim()}`)
      .filter(Boolean);
    const xRange = cfg.viewBox?.x ?? [-5, 5];
    const yRange = cfg.viewBox?.y ?? [-3.5, 3.5];
    const lines = [
      isEn
        ? `**Function Lab Summary** (${cfg.title?.trim() || "Interactive Function Grapher"})`
        : `**函数画板参数摘要**（${cfg.title?.trim() || "交互式函数坐标系"}）`,
      isEn
        ? `- Functions: ${fns.length > 0 ? fns.map((f) => `\`${f}\``).join(", ") : "None"}`
        : `- 函数表达式：${fns.length > 0 ? fns.map((f) => `\`${f}\``).join("，") : "无"}`,
      isEn
        ? `- ViewBox: $x \\in [${xRange[0]}, ${xRange[1]}],\\; y \\in [${yRange[0]}, ${yRange[1]}]$`
        : `- 视口范围：$x \\in [${xRange[0]}, ${xRange[1]}],\\; y \\in [${yRange[0]}, ${yRange[1]}]$`,
    ];
    if (snapshot?.mafsPoint) {
      const { x, y, firstY } = snapshot.mafsPoint;
      const fxPart = Number.isFinite(firstY) ? `, $f(${x.toFixed(2)}) = ${firstY.toFixed(2)}$` : "";
      lines.push(
        isEn
          ? `- Control Point: $P(${x.toFixed(2)}, ${y.toFixed(2)})$${fxPart}`
          : `- 控制点采样：$P(${x.toFixed(2)}, ${y.toFixed(2)})$${fxPart}`,
      );
    }
    return lines.join("\n");
  }

  if (kind === "jsxgraph") {
    const cfg = config as JsxGraphCanvasConfig;
    const presetLabels: Record<string, { zh: string; en: string }> = {
      "triangle-circumcircle": { zh: "三角形外接圆与中线", en: "Triangle Circumcircle & Median" },
      "circle-tangent": { zh: "圆与动点切线", en: "Circle & Tangent Line" },
      "parabola-focus": { zh: "抛物线焦点与准线", en: "Parabola Focus & Directrix" },
    };
    const modeLabel =
      cfg.elements && cfg.elements.length > 0
        ? isEn
          ? `Custom Construction (${cfg.elements.length} elements)`
          : `自定义构图（共 ${cfg.elements.length} 个几何元素）`
        : isEn
          ? (presetLabels[cfg.preset ?? "triangle-circumcircle"]?.en ?? "Triangle Circumcircle")
          : (presetLabels[cfg.preset ?? "triangle-circumcircle"]?.zh ?? "三角形外接圆与中线");
    const box = cfg.boundingbox ?? [-5, 5, 5, -5];
    const lines = [
      isEn
        ? `**Geometry Lab Summary** (${cfg.title?.trim() || "Interactive Geometry Board"})`
        : `**几何画板参数摘要**（${cfg.title?.trim() || "动态平面几何画板"}）`,
      isEn ? `- Construction: ${modeLabel}` : `- 构图模式：${modeLabel}`,
      isEn
        ? `- Bounding Box: $[${box.join(", ")}]$, Axis: ${cfg.axis !== false ? "On" : "Off"}, Grid: ${cfg.grid !== false ? "On" : "Off"}`
        : `- 视野范围：$[${box.join(", ")}]$，坐标轴：${cfg.axis !== false ? "开启" : "关闭"}，网格：${cfg.grid !== false ? "开启" : "关闭"}`,
    ];
    if (snapshot?.geometryPoints && snapshot.geometryPoints.length > 0) {
      const pts = snapshot.geometryPoints
        .slice(0, 6)
        .map((p) => `${p.name}(${p.x.toFixed(2)}, ${p.y.toFixed(2)})`)
        .join(", ");
      lines.push(isEn ? `- Key Vertices: ${pts}` : `- 关键顶点坐标：${pts}`);
    }
    return lines.join("\n");
  }

  const cfg = config as MatterPhysicsConfig;
  const preset = cfg.preset ?? "inclined-plane";
  const presetName =
    preset === "elastic-collision"
      ? isEn
        ? "2D Elastic Collision"
        : "2D 弹性碰撞"
      : preset === "pendulum"
        ? isEn
          ? "Simple Pendulum"
          : "单摆简谐运动"
        : isEn
          ? "Inclined Plane"
          : "斜面滑块受力";
  const angleDeg = cfg.angleDeg ?? 25;
  const friction = cfg.friction ?? 0.08;
  const gravity = cfg.gravity ?? 1;
  const lines = [
    isEn
      ? `**Physics Lab Summary** (${cfg.title?.trim() || presetName})`
      : `**物理仿真参数摘要**（${cfg.title?.trim() || presetName}）`,
    isEn ? `- Scene: ${presetName}` : `- 实验场景：${presetName}`,
    isEn
      ? `- Parameters: $\\theta = ${angleDeg}^\\circ$, $\\mu = ${friction.toFixed(2)}$, $g = ${gravity.toFixed(2)}\\,g_0$`
      : `- 实验参数：$\\theta = ${angleDeg}^\\circ$，$\\mu = ${friction.toFixed(2)}$，$g = ${gravity.toFixed(2)}\\,g_0$`,
  ];
  if (snapshot?.physicsTelemetry) {
    lines.push(
      isEn
        ? `- Snapshot Telemetry: $v = ${snapshot.physicsTelemetry.speed.toFixed(2)}\\text{ m/s}$, pos $(${snapshot.physicsTelemetry.x}, ${snapshot.physicsTelemetry.y})$`
        : `- 实时观测快照：$v = ${snapshot.physicsTelemetry.speed.toFixed(2)}\\text{ m/s}$，位置 $(${snapshot.physicsTelemetry.x}, ${snapshot.physicsTelemetry.y})$`,
    );
  }
  return lines.join("\n");
}

export interface InsertTextAtCursorOptions {
  /** Ensures clean blank-line separation around multi-line Markdown blocks (e.g. fenced code). */
  block?: boolean;
  /** Adds a single space around inline formulas when directly adjacent to non-whitespace text. */
  padInlineSpace?: boolean;
}

export interface InsertTextAtCursorResult {
  nextValue: string;
  nextCursor: number;
}

/**
 * Inserts or replaces text at `[selectionStart, selectionEnd]` and returns the updated string
 * plus the exact cursor position immediately after the inserted content.
 */
export function insertTextAtCursor(
  source: string,
  insertion: string,
  selectionStart: number,
  selectionEnd: number,
  options: InsertTextAtCursorOptions = {},
): InsertTextAtCursorResult {
  const safeSource = typeof source === "string" ? source : "";
  const clampedStart = Math.max(0, Math.min(safeSource.length, Math.trunc(selectionStart)));
  const clampedEnd = Math.max(0, Math.min(safeSource.length, Math.trunc(selectionEnd)));
  const start = Math.min(clampedStart, clampedEnd);
  const end = Math.max(clampedStart, clampedEnd);

  const before = safeSource.slice(0, start);
  const after = safeSource.slice(end);

  let prefix = "";
  let suffix = "";

  if (options.block) {
    if (before.length > 0) {
      if (before.endsWith("\n\n")) {
        prefix = "";
      } else if (before.endsWith("\n")) {
        prefix = "\n";
      } else {
        prefix = "\n\n";
      }
    }
    if (after.length > 0) {
      if (after.startsWith("\n\n")) {
        suffix = "";
      } else if (after.startsWith("\n")) {
        suffix = "\n";
      } else {
        suffix = "\n\n";
      }
    } else if (before.length > 0) {
      suffix = "\n";
    }
  } else if (options.padInlineSpace) {
    if (before.length > 0 && !/\s$/.test(before)) {
      prefix = " ";
    }
    if (after.length > 0 && !/^\s/.test(after)) {
      suffix = " ";
    }
  }

  const nextValue = `${before}${prefix}${insertion}${suffix}${after}`;
  const nextCursor = before.length + prefix.length + insertion.length;
  return { nextValue, nextCursor };
}

export interface GradedReadOnlyDisplay {
  isEmpty: boolean;
  content: string;
  emptyLabel: string;
}

export function resolveGradedReadOnlyDisplay(
  answer: string | null | undefined,
  locale: StemLocale = "zh-CN",
): GradedReadOnlyDisplay {
  const normalized = typeof answer === "string" ? answer : "";
  const isEmpty = normalized.trim().length === 0;
  return {
    isEmpty,
    content: normalized,
    emptyLabel: locale === "en" ? "No response submitted" : "未作答",
  };
}

const INLINE_MATH_DELIM_PATTERN = /\$\$[\s\S]+?\$\$|\$[^$\n]+\$/;

/**
 * Wraps raw LaTeX emitted by MathLive short-answer inputs into `$...$` inline math
 * so `RichContentRenderer` (remark-math + rehype-katex) renders formulas consistently
 * across student and teacher views without double-wrapping already delimited input.
 */
export function wrapInlineLatexFormula(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (
    (trimmed.startsWith("$$") && trimmed.endsWith("$$") && trimmed.length > 4) ||
    (trimmed.startsWith("$") && trimmed.endsWith("$") && trimmed.length > 2) ||
    INLINE_MATH_DELIM_PATTERN.test(trimmed)
  ) {
    return trimmed;
  }
  return `$${trimmed}$`;
}

/**
 * Strips a single outer `$...$` or `$$...$$` delimiter pair when hydrating a stored
 * short-answer formula back into the visual MathLive editor or symbolic grader.
 */
export function unwrapInlineLatexFormula(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("$$") && trimmed.endsWith("$$") && trimmed.length > 4) {
    return trimmed.slice(2, -2).trim();
  }
  if (trimmed.startsWith("$") && trimmed.endsWith("$") && trimmed.length > 2) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}
