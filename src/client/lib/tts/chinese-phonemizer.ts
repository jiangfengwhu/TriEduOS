/**
 * Browser-side Chinese Pinyin phonemizer for Piper `zh_CN-xiao_ya-medium`.
 *
 * Strictly follows `OHF-Voice/piper1-gpl` (`src/piper_tts/phonemize_chinese.py`)
 * and `zh_CN-xiao_ya-medium.onnx.json` (`phoneme_type: "pinyin"`, IDs 0..72):
 * - Zero initial uses "Ø" (ID 3)
 * - ü-family normalizes to v / ve / van / vn (IDs 58..61)
 * - Neutral tone normalizes to "5" (ID 68)
 * - Grouped PAD insertion: BOS (1) without trailing PAD; PAD (0) inserted only
 *   after `GROUP_END_PHONEMES` (tones 1-5 and pause punctuation/space); EOS (2) at end.
 */

export const PAD_PHONEME = "_";
export const BOS_PHONEME = "^";
export const EOS_PHONEME = "$";
export const ZERO_INITIAL_PHONEME = "Ø";

export const PAD_ID = 0;
export const BOS_ID = 1;
export const EOS_ID = 2;

// Must stay sorted longest to shortest so zh/ch/sh match before z/c/s.
export const PINYIN_INITIALS: readonly string[] = [
  "zh",
  "ch",
  "sh",
  "b",
  "p",
  "m",
  "f",
  "d",
  "t",
  "n",
  "l",
  "g",
  "k",
  "h",
  "j",
  "q",
  "x",
  "r",
  "z",
  "c",
  "s",
  "y",
  "w",
] as const;

export const PHONEME_TO_ID: Readonly<Record<string, readonly number[]>> = {
  _: [0],
  "^": [1],
  $: [2],
  // Initials (24)
  Ø: [3],
  b: [4],
  p: [5],
  m: [6],
  f: [7],
  d: [8],
  t: [9],
  n: [10],
  l: [11],
  g: [12],
  k: [13],
  h: [14],
  j: [15],
  q: [16],
  x: [17],
  zh: [18],
  ch: [19],
  sh: [20],
  r: [21],
  z: [22],
  c: [23],
  s: [24],
  y: [25],
  w: [26],
  // Finals (37)
  a: [27],
  o: [28],
  e: [29],
  ai: [30],
  ei: [31],
  ao: [32],
  ou: [33],
  an: [34],
  en: [35],
  ang: [36],
  eng: [37],
  ong: [38],
  i: [39],
  ia: [40],
  ie: [41],
  iao: [42],
  iu: [43],
  ian: [44],
  in: [45],
  iang: [46],
  ing: [47],
  iong: [48],
  u: [49],
  ua: [50],
  uo: [51],
  uai: [52],
  ui: [53],
  uan: [54],
  un: [55],
  uang: [56],
  ueng: [57],
  v: [58],
  ve: [59],
  van: [60],
  vn: [61],
  er: [62],
  ue: [63],
  // Tones (5)
  "1": [64],
  "2": [65],
  "3": [66],
  "4": [67],
  "5": [68],
  // Long pauses
  "。": [69],
  ".": [69],
  "？": [70],
  "?": [70],
  "！": [71],
  "!": [71],
  // Short pauses
  "—": [72],
  "…": [72],
  "、": [72],
  "，": [72],
  ",": [72],
  "：": [72],
  ":": [72],
  "；": [72],
  ";": [72],
  " ": [72],
};

export const GROUP_END_PHONEMES: ReadonlySet<string> = new Set([
  // Tones
  "1",
  "2",
  "3",
  "4",
  "5",
  // Full-width long pauses
  "。",
  "？",
  "！",
  // Half-width long pauses
  ".",
  "?",
  "!",
  // Full-width short pauses
  "—",
  "…",
  "、",
  "，",
  "：",
  "；",
  // Half-width short pauses
  ",",
  ":",
  ";",
  // Space
  " ",
]);

const ZH_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"] as const;
const ZH_SMALL_UNITS = ["", "十", "百", "千"] as const;
const ZH_BIG_UNITS = ["", "万", "亿", "兆"] as const;

function readFourDigitSection(section: number, isHighestSection: boolean): string {
  if (section === 0) return "";
  let result = "";
  let zeroPending = false;

  for (let pos = 3; pos >= 0; pos -= 1) {
    const divisor = 10 ** pos;
    const digit = Math.floor(section / divisor) % 10;
    if (digit === 0) {
      if (result.length > 0) {
        zeroPending = true;
      }
      continue;
    }
    if (zeroPending) {
      result += "零";
      zeroPending = false;
    }
    // 10..19 at highest section reads as "十..." instead of "一十..."
    if (digit === 1 && pos === 1 && result.length === 0 && isHighestSection) {
      result += ZH_SMALL_UNITS[pos];
    } else {
      result += ZH_DIGITS[digit] + ZH_SMALL_UNITS[pos];
    }
  }
  return result;
}

function integerStringToChinese(intStr: string): string {
  const cleaned = intStr.replace(/^0+/, "");
  if (!cleaned) return "零";
  if (cleaned.length > 16) {
    // Very long numeric strings (e.g., IDs) read digit-by-digit
    return cleaned
      .split("")
      .map((ch) => ZH_DIGITS[Number(ch)] ?? ch)
      .join("");
  }

  const num = Number(cleaned);
  if (!Number.isSafeInteger(num)) {
    return cleaned
      .split("")
      .map((ch) => ZH_DIGITS[Number(ch)] ?? ch)
      .join("");
  }
  if (num === 0) return "零";

  const sections: number[] = [];
  let remaining = num;
  while (remaining > 0) {
    sections.push(remaining % 10000);
    remaining = Math.floor(remaining / 10000);
  }

  let output = "";
  let needZero = false;
  for (let i = sections.length - 1; i >= 0; i -= 1) {
    const sec = sections[i];
    const isHighest = i === sections.length - 1;
    if (sec === 0) {
      if (output.length > 0) {
        needZero = true;
      }
      continue;
    }
    if (needZero || (!isHighest && sec < 1000 && output.length > 0)) {
      output += "零";
      needZero = false;
    }
    output += readFourDigitSection(sec, isHighest) + (ZH_BIG_UNITS[i] ?? "");
  }
  return output;
}

/**
 * Convert an ASCII numeric string (integer, negative, or decimal) into Chinese words.
 * Examples: "123" -> "一百二十三", "-5" -> "负五", "12.5" -> "十二点五", "0" -> "零".
 */
export function numberToChinese(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const isNegative = trimmed.startsWith("-") || trimmed.startsWith("−");
  const unsigned = isNegative ? trimmed.slice(1) : trimmed;
  const [intPart, fracPart] = unsigned.split(".");

  const intWords = integerStringToChinese(intPart ?? "0");
  let result = isNegative ? `负${intWords}` : intWords;

  if (fracPart !== undefined && fracPart.length > 0) {
    const fracWords = fracPart
      .split("")
      .map((d) => ZH_DIGITS[Number(d)] ?? "")
      .join("");
    result += `点${fracWords}`;
  }
  return result;
}

const TEMP_PATTERN = /(?<sign>[-−])?(?<num>\d+(?:\.\d+)?)\s*(?:°\s*C|℃)/g;
const PERCENT_PATTERN =
  /(?<num>-?\d+(?:\.\d+)?|[零〇一二三四五六七八九十百千万亿两点]+)\s*(?:%|％)/g;
const HYPHEN_PATTERN = /(?<=[0-9A-Za-z%％℃])-(?=-?\d)/g;
const GROUPED_NUMBER_PATTERN = /(?<![\d.,])\d{1,3}(?:,\d{3})+(?!,?\d)/g;

/**
 * Normalize numbers, temperatures, percentages, thousands separators, and numeric ranges
 * into Chinese spoken words, matching `OHF-Voice/piper1-gpl` `_numbers_to_words`.
 */
export function normalizeChineseNumbers(input: string): string {
  let text = input;

  // Normalize fullwidth decimal point between digits
  text = text.replace(/(?<=\d)．(?=\d)/g, ".");
  // Strip thousands separators inside numbers: 1,250 -> 1250
  text = text.replace(GROUPED_NUMBER_PATTERN, (match) => match.replace(/,/g, ""));
  // Hyphen between numbers or after Latin letter becomes dash (short pause): 3-5天 -> 3—5天
  text = text.replace(HYPHEN_PATTERN, "—");

  // 1) Temperatures: -7°C -> 零下七度, 7.5℃ -> 七点五度
  text = text.replace(TEMP_PATTERN, (_match, _s, _n, _offset, _str, groups) => {
    const sign = groups?.sign as string | undefined;
    const numStr = (groups?.num as string | undefined) ?? "";
    const numWords = numberToChinese(numStr);
    return sign ? `零下${numWords}度` : `${numWords}度`;
  });

  // Normalize Unicode minus before digits
  text = text.replace(/(?<!\d)−(?=\d)/g, "-");

  // 2) Percentages: 98.76% -> 百分之九十八点七六, 九十八点七六% -> 百分之九十八点七六
  text = text.replace(PERCENT_PATTERN, (_match, _n, _offset, _str, groups) => {
    const numStr = (groups?.num as string | undefined) ?? "";
    const numWords = /^-?\d+(?:\.\d+)?$/.test(numStr) ? numberToChinese(numStr) : numStr;
    return `百分之${numWords}`;
  });

  // 3) Remaining standalone numbers
  text = text.replace(/-?\d+(?:\.\d+)?/g, (match) => numberToChinese(match));

  return text;
}

/**
 * Clean Markdown, LaTeX, and quote noise before phonemization so educational content
 * reads naturally aloud.
 */
export function cleanTextForTts(raw: string): string {
  let text = raw.replace(/\r\n?/g, "\n");

  // Remove fenced code blocks (keep brief spoken pause)
  text = text.replace(/```[\s\S]*?```/g, " ");

  // Simplify common LaTeX expressions inside $...$ / $$...$$
  text = text.replace(/\$\$([\s\S]*?)\$\$/g, "$1");
  text = text.replace(/\$([^$\n]+?)\$/g, "$1");
  text = text
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "$2分之$1")
    .replace(/\\sqrt\{([^{}]+)\}/g, "根号$1")
    .replace(/\\times/g, "乘以")
    .replace(/\\div/g, "除以")
    .replace(/\\pm/g, "正负")
    .replace(/\\le(?:q)?/g, "小于等于")
    .replace(/\\ge(?:q)?/g, "大于等于")
    .replace(/\\neq/g, "不等于")
    .replace(/\\approx/g, "约等于")
    .replace(/\\pi/g, "派")
    .replace(/\\[a-zA-Z]+/g, " ")
    .replace(/[{}]/g, "");

  // Markdown images & links -> readable label
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

  // Markdown headings, blockquotes, list markers, emphasis, inline code
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "");
  text = text.replace(/^\s*>\s?/gm, "");
  text = text.replace(/^\s*[-*+]\s+/gm, "");
  text = text.replace(/[`*_~]+/g, "");

  // Strip quotes (matching phonemize_chinese.py) and collapse whitespace
  text = text.replace(/[“”"「」『』]/g, "");
  text = text.replace(/[ \t]+/g, " ");
  text = text.replace(/\n{2,}/g, "。\n");

  return text.trim();
}

/**
 * Normalize a numbered pinyin syllable:
 * - Converts `u:` and `ü` -> `v`
 * - Converts neutral tone `0` (used by pinyin-pro) or omitted tone -> `5`
 * - Maps rare syllabic nasal `ng`/`hm`/`m` -> `en` so it maps cleanly to PHONEME_TO_ID
 */
export function normalizePinyinSyllable(rawSyl: string): string {
  const lower = rawSyl.trim().toLowerCase();
  if (!lower) return "";

  const match = lower.match(/^([a-züv:]+?)([0-5])?$/);
  if (!match) return lower;

  let base = match[1].replace(/u:/g, "v").replace(/ü/g, "v");
  const rawTone = match[2];
  const tone = !rawTone || rawTone === "0" ? "5" : rawTone;

  // Handle rare interjection syllables (e.g., 嗯 -> ng4 / n4)
  if (base === "ng" || base === "n" || base === "m" || base === "hm" || base === "hng") {
    base = "en";
  }

  return `${base}${tone}`;
}

/**
 * Split a normalized pinyin syllable into `[initial, final, tone]`.
 * Zero-initial syllables return `["Ø", final, tone]`.
 * Returns `null` if the token is not a valid numbered pinyin syllable.
 */
export function splitInitialFinalTone(
  rawSyl: string,
): [initial: string, final: string, tone: string] | null {
  const syl = normalizePinyinSyllable(rawSyl);
  const match = syl.match(/^([a-zv]+?)([1-5])$/);
  if (!match) return null;

  const base = match[1];
  const tone = match[2];

  let initial = "";
  for (const cand of PINYIN_INITIALS) {
    if (base.startsWith(cand)) {
      initial = cand;
      break;
    }
  }

  let final = initial ? base.slice(initial.length) : base;
  if (!final) {
    return null;
  }

  // Handle pinyin-pro / non-standard spelling aliases if any appear
  if (final === "iou") final = "iu";
  else if (final === "uei") final = "ui";
  else if (final === "uen") final = "un";
  else if (final === "v" && (initial === "j" || initial === "q" || initial === "x" || initial === "y")) {
    final = "u";
  }

  return [initial || ZERO_INITIAL_PHONEME, final, tone];
}

export type PinyinArrayConverter = (sentence: string) => string[];

const HAN_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/**
 * Check whether text should be synthesized by the Chinese Piper `xiaoya` model.
 * Pure English or non-Chinese text (no CJK characters) returns `false` so callers
 * can route directly to browser `window.speechSynthesis`.
 */
export function shouldUsePiperForText(text: string): boolean {
  return HAN_CHAR_RE.test(text);
}

/**
 * Split text into speakable sentences for low-latency streaming synthesis.
 */
export function splitIntoSentences(text: string, maxClauseChars = 120): string[] {
  const cleaned = cleanTextForTts(text);
  if (!cleaned) return [];

  const rawSentences: string[] = [];
  const lines = cleaned.split(/\n+/).map((line) => line.trim()).filter(Boolean);

  for (const line of lines) {
    // Split on sentence-ending punctuation, but never split on a decimal point between digits (e.g., 12.5)
    const parts = line
      .split(/(?<=[。！？!?]|(?<!\d)\.(?!\d))\s*/)
      .map((part) => part.trim())
      .filter(Boolean);
    for (const trimmed of parts) {
      if (trimmed.length <= maxClauseChars) {
        rawSentences.push(trimmed);
        continue;
      }

      // Break overly long sentences at short-pause punctuation
      const subParts = trimmed.match(/[^，,；;：:]+[，,；;：:]*/g) ?? [trimmed];
      let buffer = "";
      for (const sub of subParts) {
        if (buffer.length > 0 && buffer.length + sub.length > maxClauseChars) {
          rawSentences.push(buffer.trim());
          buffer = sub;
        } else {
          buffer += sub;
        }
      }
      if (buffer.trim()) {
        rawSentences.push(buffer.trim());
      }
    }
  }

  return rawSentences;
}

/**
 * Convert a single normalized Chinese sentence into Piper pinyin phoneme tokens.
 */
export function phonemizeChineseSentence(
  sentence: string,
  pinyinConverter: PinyinArrayConverter,
): string[] {
  const normalized = normalizeChineseNumbers(sentence.replace(/[“”"]/g, ""));
  if (!normalized.trim()) return [];

  const tokens = pinyinConverter(normalized);
  const phonemes: string[] = [];

  for (const rawToken of tokens) {
    if (!rawToken) continue;

    // Check if this token is a pinyin syllable (letters + tone digit 0-5)
    if (/^[a-zA-ZüÜv:]+[0-5]$/.test(rawToken)) {
      const split = splitInitialFinalTone(rawToken);
      if (split) {
        const [ini, fin, tone] = split;
        if (ini in PHONEME_TO_ID && fin in PHONEME_TO_ID && tone in PHONEME_TO_ID) {
          phonemes.push(ini, fin, tone);
          continue;
        }
      }
    }

    // Otherwise process character by character (punctuation, spaces, or lowercase Latin letters)
    for (const ch of rawToken) {
      const lower = ch.toLowerCase();
      if (lower in PHONEME_TO_ID) {
        phonemes.push(lower);
      }
    }
  }

  return phonemes;
}

/**
 * Phonemize a multi-sentence Chinese string into per-sentence phoneme lists.
 */
export function phonemizeChineseText(
  text: string,
  pinyinConverter: PinyinArrayConverter,
): string[][] {
  const sentences = splitIntoSentences(text);
  const result: string[][] = [];
  for (const sentence of sentences) {
    const phonemes = phonemizeChineseSentence(sentence, pinyinConverter);
    if (phonemes.length > 0) {
      result.push(phonemes);
    }
  }
  return result;
}

/**
 * Map Chinese pinyin phonemes to Piper ONNX input IDs with grouped PAD insertion:
 * - Begins with BOS (1), NO PAD after BOS
 * - Inserts PAD (0) ONLY after `GROUP_END_PHONEMES` (tones 1-5 and pause punctuation/space)
 * - Ends with EOS (2)
 */
export function phonemesToIds(
  phonemes: readonly string[],
  idMap: Readonly<Record<string, readonly number[]>> = PHONEME_TO_ID,
): number[] {
  const ids: number[] = [];
  const bosIds = idMap[BOS_PHONEME] ?? [BOS_ID];
  const padIds = idMap[PAD_PHONEME] ?? [PAD_ID];
  const eosIds = idMap[EOS_PHONEME] ?? [EOS_ID];

  ids.push(...bosIds);

  for (const phoneme of phonemes) {
    const mapped = idMap[phoneme];
    if (!mapped) {
      continue;
    }
    ids.push(...mapped);
    if (GROUP_END_PHONEMES.has(phoneme)) {
      ids.push(...padIds);
    }
  }

  ids.push(...eosIds);
  return ids;
}
