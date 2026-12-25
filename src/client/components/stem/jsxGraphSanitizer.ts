/**
 * Runtime schema validation & sanitization for JSXGraph geometry canvas configs.
 * Prevents stored XSS (via HTML/text elements, attrs.name HTML injection, event handlers,
 * JessieCode string parents) and prototype pollution before any board.create() call.
 */
import type { JsxGraphCanvasConfig, JsxGraphElementSpec } from "./stemWorkbenchUtils";

export const MAX_JSXGRAPH_ELEMENTS = 64;
export const MAX_JSXGRAPH_PARENTS = 16;
export const MAX_JSXGRAPH_LABEL_LENGTH = 64;
export const MAX_JSXGRAPH_TITLE_LENGTH = 160;

export const ALLOWED_JSXGRAPH_PRESETS = new Set<NonNullable<JsxGraphCanvasConfig["preset"]>>([
  "triangle-circumcircle",
  "circle-tangent",
  "parabola-focus",
]);

export const ALLOWED_JSXGRAPH_ELEMENT_TYPES = new Set<JsxGraphElementSpec["type"]>([
  "point",
  "line",
  "segment",
  "circle",
  "polygon",
  "angle",
  "midpoint",
  "perpendicular",
  "glider",
  "parabola",
  "circumcircle",
]);

export const FORBIDDEN_PROTOTYPE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const SAFE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const SAFE_COLOR_PATTERN =
  /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|[a-zA-Z]{3,24}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/;
const DANGEROUS_STRING_PATTERN = /<|>|javascript:|vbscript:|data:|&#/i;
const EVENT_HANDLER_KEY_PATTERN = /^on[a-z]/i;

const ALLOWED_ATTR_KEYS = new Set([
  "name",
  "color",
  "strokeColor",
  "fillColor",
  "strokeWidth",
  "fillOpacity",
  "strokeOpacity",
  "opacity",
  "dash",
  "fixed",
  "visible",
  "size",
  "radius",
  "withLabel",
  "straightFirst",
  "straightLast",
  "highlight",
  "borders",
]);

const ALLOWED_BORDER_ATTR_KEYS = new Set([
  "color",
  "strokeColor",
  "strokeWidth",
  "strokeOpacity",
  "dash",
  "visible",
]);

export type JsxGraphValidationResult =
  | { ok: true; config: JsxGraphCanvasConfig }
  | { ok: false; error: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function containsForbiddenPrototypeKey(value: unknown, depth = 0): boolean {
  if (depth > 12 || typeof value !== "object" || value === null) {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => containsForbiddenPrototypeKey(item, depth + 1));
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      return true;
    }
    if (containsForbiddenPrototypeKey((value as Record<string, unknown>)[key], depth + 1)) {
      return true;
    }
  }
  return false;
}

function isFiniteInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function sanitizeSafeColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !SAFE_COLOR_PATTERN.test(trimmed)) return null;
  return trimmed;
}

function sanitizeSafeLabel(value: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof value !== "string") {
    return { ok: false, error: "属性 name 必须为字符串" };
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_JSXGRAPH_LABEL_LENGTH) {
    return { ok: false, error: `属性 name 超过最大长度限制（${MAX_JSXGRAPH_LABEL_LENGTH}）` };
  }
  if (DANGEROUS_STRING_PATTERN.test(trimmed)) {
    return { ok: false, error: "属性 name 包含不允许的 HTML 或脚本字符" };
  }
  return { ok: true, value: trimmed };
}

function sanitizeBordersAttr(
  rawBorders: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!isPlainObject(rawBorders)) {
    return { ok: false, error: "属性 borders 必须为普通对象" };
  }
  const sanitized: Record<string, unknown> = {};
  for (const key of Object.keys(rawBorders)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      return { ok: false, error: `检测到非法原型属性键：${key}` };
    }
    const val = rawBorders[key];
    if (EVENT_HANDLER_KEY_PATTERN.test(key) || typeof val === "function") {
      return { ok: false, error: `禁止在 borders 中使用事件或函数属性：${key}` };
    }
    if (typeof val === "string" && DANGEROUS_STRING_PATTERN.test(val)) {
      return { ok: false, error: `borders.${key} 包含不允许的 HTML 或脚本内容` };
    }
    if (!ALLOWED_BORDER_ATTR_KEYS.has(key)) {
      continue;
    }
    if (key === "color" || key === "strokeColor") {
      const color = sanitizeSafeColor(val);
      if (color) sanitized[key] = color;
    } else if (key === "strokeWidth") {
      if (isFiniteInRange(val, 0, 20)) sanitized[key] = val;
    } else if (key === "strokeOpacity") {
      if (isFiniteInRange(val, 0, 1)) sanitized[key] = val;
    } else if (key === "dash") {
      if (isFiniteInRange(val, 0, 6)) sanitized[key] = Math.trunc(val);
    } else if (key === "visible") {
      if (typeof val === "boolean") sanitized[key] = val;
    }
  }
  return { ok: true, value: sanitized };
}

function sanitizeElementAttrs(
  rawAttrs: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (rawAttrs === undefined) {
    return { ok: true, value: {} };
  }
  if (!isPlainObject(rawAttrs)) {
    return { ok: false, error: "元素 attrs 必须为普通对象" };
  }

  const sanitized: Record<string, unknown> = {};
  for (const key of Object.keys(rawAttrs)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      return { ok: false, error: `检测到非法原型属性键：${key}` };
    }
    const val = rawAttrs[key];
    if (EVENT_HANDLER_KEY_PATTERN.test(key) || typeof val === "function") {
      return { ok: false, error: `禁止在 attrs 中使用事件处理器或函数属性：${key}` };
    }
    if (typeof val === "string" && DANGEROUS_STRING_PATTERN.test(val)) {
      return { ok: false, error: `属性 ${key} 包含不允许的 HTML 或脚本内容` };
    }
    if (isPlainObject(val) && key !== "borders") {
      // Inspect nested objects for dangerous HTML/event handlers before ignoring
      for (const nestedKey of Object.keys(val)) {
        const nestedVal = val[nestedKey];
        if (
          FORBIDDEN_PROTOTYPE_KEYS.has(nestedKey) ||
          EVENT_HANDLER_KEY_PATTERN.test(nestedKey) ||
          typeof nestedVal === "function" ||
          (typeof nestedVal === "string" && DANGEROUS_STRING_PATTERN.test(nestedVal))
        ) {
          return { ok: false, error: `嵌套属性 ${key}.${nestedKey} 包含不安全内容` };
        }
      }
      continue;
    }
    if (!ALLOWED_ATTR_KEYS.has(key)) {
      continue;
    }

    if (key === "name") {
      const labelRes = sanitizeSafeLabel(val);
      if (!labelRes.ok) return labelRes;
      sanitized.name = labelRes.value;
    } else if (key === "color" || key === "strokeColor" || key === "fillColor") {
      const color = sanitizeSafeColor(val);
      if (color) sanitized[key] = color;
    } else if (key === "strokeWidth" || key === "size") {
      if (isFiniteInRange(val, 0, 20)) sanitized[key] = val;
    } else if (key === "radius") {
      if (isFiniteInRange(val, 0, 100)) sanitized[key] = val;
    } else if (key === "fillOpacity" || key === "strokeOpacity" || key === "opacity") {
      if (isFiniteInRange(val, 0, 1)) sanitized[key] = val;
    } else if (key === "dash") {
      if (isFiniteInRange(val, 0, 6)) sanitized[key] = Math.trunc(val);
    } else if (
      key === "fixed" ||
      key === "visible" ||
      key === "withLabel" ||
      key === "straightFirst" ||
      key === "straightLast" ||
      key === "highlight"
    ) {
      if (typeof val === "boolean") sanitized[key] = val;
    } else if (key === "borders") {
      const borderRes = sanitizeBordersAttr(val);
      if (!borderRes.ok) return borderRes;
      sanitized.borders = borderRes.value;
    }
  }

  return { ok: true, value: sanitized };
}

/**
 * Validates and sanitizes an untrusted JSXGraph canvas configuration object.
 * Returns a clean whitelisted copy on success or an error description on failure.
 */
export function validateAndSanitizeJsxGraphConfig(raw: unknown): JsxGraphValidationResult {
  if (!isPlainObject(raw)) {
    return { ok: false, error: "几何画布配置必须为 JSON 对象" };
  }

  if (containsForbiddenPrototypeKey(raw)) {
    return { ok: false, error: "几何画布配置包含非法的原型污染键" };
  }

  const cleanConfig: JsxGraphCanvasConfig = {};

  if (raw.title !== undefined) {
    if (typeof raw.title !== "string") {
      return { ok: false, error: "画布 title 必须为字符串" };
    }
    const trimmedTitle = raw.title.trim();
    if (trimmedTitle.length > MAX_JSXGRAPH_TITLE_LENGTH) {
      return { ok: false, error: `画布 title 超过最大长度限制（${MAX_JSXGRAPH_TITLE_LENGTH}）` };
    }
    if (DANGEROUS_STRING_PATTERN.test(trimmedTitle)) {
      return { ok: false, error: "画布 title 包含不允许的 HTML 或脚本字符" };
    }
    if (trimmedTitle) {
      cleanConfig.title = trimmedTitle;
    }
  }

  if (raw.preset !== undefined) {
    if (
      typeof raw.preset !== "string" ||
      !ALLOWED_JSXGRAPH_PRESETS.has(raw.preset as NonNullable<JsxGraphCanvasConfig["preset"]>)
    ) {
      return { ok: false, error: `不支持的几何画布预设：${String(raw.preset)}` };
    }
    cleanConfig.preset = raw.preset as NonNullable<JsxGraphCanvasConfig["preset"]>;
  }

  if (raw.presetPoints !== undefined) {
    if (!isPlainObject(raw.presetPoints)) {
      return { ok: false, error: "presetPoints 必须为普通对象" };
    }
    const keys = Object.keys(raw.presetPoints);
    if (keys.length > 16) {
      return { ok: false, error: "presetPoints 顶点数量超过安全上限（最多 16 个）" };
    }
    const cleanPresetPoints: Record<string, [number, number]> = {};
    for (const key of keys) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        return { ok: false, error: `presetPoints 包含非法原型键：${key}` };
      }
      const labelRes = sanitizeSafeLabel(key);
      if (!labelRes.ok || !labelRes.value) {
        return { ok: false, error: `presetPoints 顶点名称非法：${key}` };
      }
      const coords = raw.presetPoints[key];
      if (
        !Array.isArray(coords) ||
        coords.length !== 2 ||
        !isFiniteInRange(coords[0], -10000, 10000) ||
        !isFiniteInRange(coords[1], -10000, 10000)
      ) {
        return { ok: false, error: `presetPoints["${key}"] 必须为 2 个有效有限数值坐标` };
      }
      cleanPresetPoints[labelRes.value] = [coords[0], coords[1]];
    }
    if (Object.keys(cleanPresetPoints).length > 0) {
      cleanConfig.presetPoints = cleanPresetPoints;
    }
  }

  if (raw.boundingbox !== undefined) {
    if (
      !Array.isArray(raw.boundingbox) ||
      raw.boundingbox.length !== 4 ||
      !raw.boundingbox.every((n) => isFiniteInRange(n, -10000, 10000))
    ) {
      return { ok: false, error: "boundingbox 必须为 4 个有效有限数值组成的数组" };
    }
    const [x1, y1, x2, y2] = raw.boundingbox as [number, number, number, number];
    if (x1 === x2 || y1 === y2) {
      return { ok: false, error: "boundingbox 坐标范围无效" };
    }
    cleanConfig.boundingbox = [x1, y1, x2, y2];
  }

  if (raw.axis !== undefined) {
    if (typeof raw.axis !== "boolean") {
      return { ok: false, error: "axis 必须为布尔值" };
    }
    cleanConfig.axis = raw.axis;
  }

  if (raw.grid !== undefined) {
    if (typeof raw.grid !== "boolean") {
      return { ok: false, error: "grid 必须为布尔值" };
    }
    cleanConfig.grid = raw.grid;
  }

  if (raw.height !== undefined) {
    if (!isFiniteInRange(raw.height, 120, 1000)) {
      return { ok: false, error: "height 必须为有效数值（120-1000）" };
    }
    cleanConfig.height = raw.height;
  }

  if (raw.elements !== undefined) {
    if (!Array.isArray(raw.elements)) {
      return { ok: false, error: "elements 必须为数组" };
    }
    if (raw.elements.length > MAX_JSXGRAPH_ELEMENTS) {
      return {
        ok: false,
        error: `几何元素数量超过安全上限（最多 ${MAX_JSXGRAPH_ELEMENTS} 个）`,
      };
    }

    const declaredIds = new Set<string>();
    const cleanElements: JsxGraphElementSpec[] = [];

    for (let i = 0; i < raw.elements.length; i += 1) {
      const el = raw.elements[i];
      if (!isPlainObject(el)) {
        return { ok: false, error: `第 ${i + 1} 个几何元素必须为对象` };
      }

      if (
        typeof el.type !== "string" ||
        !ALLOWED_JSXGRAPH_ELEMENT_TYPES.has(el.type as JsxGraphElementSpec["type"])
      ) {
        return {
          ok: false,
          error: `不支持的几何图元类型：${String(el.type)}`,
        };
      }

      let cleanId: string | undefined;
      if (el.id !== undefined) {
        if (
          typeof el.id !== "string" ||
          !SAFE_ID_PATTERN.test(el.id) ||
          FORBIDDEN_PROTOTYPE_KEYS.has(el.id)
        ) {
          return { ok: false, error: `第 ${i + 1} 个几何元素的 id 格式非法` };
        }
        cleanId = el.id;
      }

      if (
        !Array.isArray(el.parents) ||
        el.parents.length === 0 ||
        el.parents.length > MAX_JSXGRAPH_PARENTS
      ) {
        return { ok: false, error: `第 ${i + 1} 个几何元素的 parents 参数无效` };
      }

      const cleanParents: Array<number | string> = [];
      for (const parent of el.parents) {
        if (typeof parent === "number") {
          if (!Number.isFinite(parent) || Math.abs(parent) > 10000) {
            return { ok: false, error: `第 ${i + 1} 个几何元素包含非法数值坐标` };
          }
          cleanParents.push(parent);
        } else if (typeof parent === "string") {
          if (!SAFE_ID_PATTERN.test(parent) || !declaredIds.has(parent)) {
            return {
              ok: false,
              error: `第 ${i + 1} 个几何元素引用了未声明或非法的父元素标识：${parent}`,
            };
          }
          cleanParents.push(parent);
        } else {
          return {
            ok: false,
            error: `第 ${i + 1} 个几何元素的 parents 仅允许有限数值或已声明的元素 id`,
          };
        }
      }

      const attrsResult = sanitizeElementAttrs(el.attrs);
      if (!attrsResult.ok) {
        return { ok: false, error: `第 ${i + 1} 个几何元素校验失败：${attrsResult.error}` };
      }

      if (cleanId) {
        declaredIds.add(cleanId);
      }

      cleanElements.push({
        type: el.type as JsxGraphElementSpec["type"],
        ...(cleanId ? { id: cleanId } : {}),
        parents: cleanParents,
        attrs: attrsResult.value,
      });
    }

    cleanConfig.elements = cleanElements;
  }

  return { ok: true, config: cleanConfig };
}

/**
 * Forces JSXGraph internal SVG text rendering and disables HTML/MathJax/KaTeX parsing
 * on element creation attributes.
 */
export function buildSafeJsxGraphElementAttrs(
  sanitizedAttrs?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...(sanitizedAttrs ?? {}),
    display: "internal",
    parse: false,
    useMathJax: false,
    useKatex: false,
    label: {
      display: "internal",
      parse: false,
      useMathJax: false,
      useKatex: false,
    },
  };
}
