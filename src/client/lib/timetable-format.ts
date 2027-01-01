export interface NormalizedTimetablePeriod {
  key: string;
  label: string;
  periodNumber: number | null;
}

function isEnglishLocale(locale?: string | null): boolean {
  return (locale ?? "").trim().toLowerCase().startsWith("en");
}

/**
 * 规范化课表节次标签：
 * - 解析 `第N节`、`PN`、`Period N`（含 `第1节 / P1` 等双语格式）为统一键 `period:N`；
 * - 按当前语言返回纯中文 `第N节`（默认）或英文 `PN`；
 * - 非序号自定义节次（如 `早读`、`晚自习`）按去空格原文保留为独立键。
 */
export function normalizeTimetablePeriod(
  rawLabel: string,
  locale?: string | null,
): NormalizedTimetablePeriod {
  const trimmed = rawLabel.trim();
  if (!trimmed) {
    return { key: "", label: "", periodNumber: null };
  }

  const useEn = isEnglishLocale(locale);

  const zhMatch = trimmed.match(/第\s*(\d+)\s*节/);
  if (zhMatch) {
    const num = Number(zhMatch[1]);
    if (Number.isInteger(num) && num > 0) {
      return {
        key: `period:${num}`,
        label: useEn ? `P${num}` : `第${num}节`,
        periodNumber: num,
      };
    }
  }

  const enMatch = trimmed.match(/(?:^|[\s/()·-])(?:period\s*|p)(\d+)(?:$|[\s/()·-])/i);
  if (enMatch) {
    const num = Number(enMatch[1]);
    if (Number.isInteger(num) && num > 0) {
      return {
        key: `period:${num}`,
        label: useEn ? `P${num}` : `第${num}节`,
        periodNumber: num,
      };
    }
  }

  return {
    key: `custom:${trimmed}`,
    label: trimmed,
    periodNumber: null,
  };
}

/**
 * 便捷方法：按当前语言格式化课表节次展示文本。
 */
export function formatTimetablePeriod(rawLabel: string, locale?: string | null): string {
  return normalizeTimetablePeriod(rawLabel, locale).label;
}

const HAS_CJK_RE = /[\u4e00-\u9fff]/;
const HAS_LATIN_RE = /[A-Za-z]/;

/**
 * 规范化课表学科名称：
 * - 将双语混排字符串（如 `数学 / Mathematics` 或 `Mathematics / 数学`）按当前语言归一化为单语展示；
 * - 无斜杠或非中英双语自定义文本（如 `数学测验`、`历史/道法`）原样保留。
 */
export function formatTimetableSubject(rawSubject: string, locale?: string | null): string {
  const trimmed = rawSubject.trim();
  if (!trimmed) return "";

  if (!trimmed.includes("/")) {
    return trimmed;
  }

  const parts = trimmed
    .split(/\s*\/\s*/)
    .map((part) => part.trim())
    .filter(Boolean);

  if (parts.length !== 2) {
    return trimmed;
  }

  const [first, second] = parts;
  const firstIsZh = HAS_CJK_RE.test(first);
  const secondIsZh = HAS_CJK_RE.test(second);
  const firstIsEnOnly = !firstIsZh && HAS_LATIN_RE.test(first);
  const secondIsEnOnly = !secondIsZh && HAS_LATIN_RE.test(second);

  if (firstIsZh && secondIsEnOnly) {
    return isEnglishLocale(locale) ? second : first;
  }
  if (secondIsZh && firstIsEnOnly) {
    return isEnglishLocale(locale) ? first : second;
  }

  return trimmed;
}
