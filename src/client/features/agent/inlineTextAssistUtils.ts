export const MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH = 300;
const SELECTION_CONTEXT_WINDOW = 60;
const MAX_LCS_CELLS = 240_000;

export interface TextSelectionSnapshot {
  start: number;
  end: number;
  selectedText: string;
  originalFullValue: string;
  beforeContext: string;
  afterContext: string;
  isSelection: boolean;
}

export interface AppliedSelectionReplacement {
  nextValue: string;
  nextSelectionStart: number;
  nextSelectionEnd: number;
}

export type InlineDiffSegmentType = "equal" | "delete" | "insert";

export interface InlineDiffSegment {
  type: InlineDiffSegmentType;
  text: string;
}

export interface InlineDiffStats {
  addedChars: number;
  removedChars: number;
}

/**
 * 捕获目标 Textarea 当前选区快照；若无非空选区则自动退化为整框模式。
 */
export function captureSelectionSnapshot(
  fullValue: string,
  el: Pick<HTMLTextAreaElement, "selectionStart" | "selectionEnd"> | null | undefined,
): TextSelectionSnapshot {
  const len = fullValue.length;
  if (el && typeof el.selectionStart === "number" && typeof el.selectionEnd === "number") {
    const rawStart = Math.max(0, Math.min(len, el.selectionStart));
    const rawEnd = Math.max(0, Math.min(len, el.selectionEnd));
    const start = Math.min(rawStart, rawEnd);
    const end = Math.max(rawStart, rawEnd);
    const selectedText = fullValue.slice(start, end);
    if (end > start && selectedText.trim().length > 0) {
      return {
        start,
        end,
        selectedText,
        originalFullValue: fullValue,
        beforeContext: fullValue.slice(Math.max(0, start - SELECTION_CONTEXT_WINDOW), start),
        afterContext: fullValue.slice(end, Math.min(len, end + SELECTION_CONTEXT_WINDOW)),
        isSelection: true,
      };
    }
  }
  return {
    start: 0,
    end: len,
    selectedText: fullValue,
    originalFullValue: fullValue,
    beforeContext: "",
    afterContext: "",
    isSelection: false,
  };
}

/**
 * 将改写稿按选区快照安全拼接回原文，并返回采纳后的光标/选区范围。
 */
export function applySelectionReplacement(
  snapshot: TextSelectionSnapshot,
  replacement: string,
): AppliedSelectionReplacement {
  if (snapshot.isSelection) {
    const prefix = snapshot.originalFullValue.slice(0, snapshot.start);
    const suffix = snapshot.originalFullValue.slice(snapshot.end);
    const nextValue = `${prefix}${replacement}${suffix}`;
    return {
      nextValue,
      nextSelectionStart: snapshot.start,
      nextSelectionEnd: snapshot.start + replacement.length,
    };
  }
  return {
    nextValue: replacement,
    nextSelectionStart: 0,
    nextSelectionEnd: replacement.length,
  };
}

/**
 * 为局部选区改写构造紧凑上下文提示（控制在服务端 200 字符上限内）。
 */
export function buildSelectionContextHint(
  baseHint: string | undefined,
  actionLabel: string,
  snapshot: TextSelectionSnapshot,
): string {
  const parts: string[] = [];
  const trimmedBase = baseHint?.trim();
  if (trimmedBase) parts.push(trimmedBase);
  const trimmedLabel = actionLabel.trim();
  if (trimmedLabel) parts.push(trimmedLabel);

  if (snapshot.isSelection) {
    parts.push("仅改写选中片段并直接输出替换文本");
    const before = snapshot.beforeContext.replace(/\s+/g, " ").trim().slice(-24);
    const after = snapshot.afterContext.replace(/\s+/g, " ").trim().slice(0, 24);
    if (before || after) {
      parts.push(`上下文:${before ? `…${before}` : ""}[选区]${after ? `${after}…` : ""}`);
    }
  }

  return parts.join(" · ").slice(0, 195);
}

/**
 * 校验并规范化自定义自然语言指令。
 */
export function validateCustomInstructionInput(raw: string): {
  valid: boolean;
  trimmed: string;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, trimmed: "", error: "请输入自定义改写指令" };
  }
  const runeLen = Array.from(trimmed).length;
  if (runeLen > MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH) {
    return {
      valid: false,
      trimmed,
      error: `自定义指令不能超过 ${MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH} 字（当前 ${runeLen} 字）`,
    };
  }
  return { valid: true, trimmed };
}

function tokenizeForInlineDiff(text: string): string[] {
  if (!text) return [];
  return text.match(/[\u4e00-\u9fff]|[A-Za-z0-9_]+|\r?\n|\s+|[^\s]/g) ?? [];
}

function tokenizeLinesForInlineDiff(text: string): string[] {
  if (!text) return [];
  return text.match(/[^\n]*\n|[^\n]+/g) ?? [];
}

function mergeSegments(segments: InlineDiffSegment[]): InlineDiffSegment[] {
  const merged: InlineDiffSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.type === seg.type) {
      prev.text += seg.text;
    } else {
      merged.push({ type: seg.type, text: seg.text });
    }
  }
  return merged;
}

function computeTokenLCS(a: string[], b: string[]): InlineDiffSegment[] {
  const n = a.length;
  const m = b.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) return [{ type: "insert", text: b.join("") }];
  if (m === 0) return [{ type: "delete", text: a.join("") }];

  // Trim common prefix and suffix to shrink DP matrix
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    a[n - 1 - suffix] === b[m - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, n - suffix);
  const midB = b.slice(prefix, m - suffix);
  const segments: InlineDiffSegment[] = [];

  if (prefix > 0) {
    segments.push({ type: "equal", text: a.slice(0, prefix).join("") });
  }

  const ma = midA.length;
  const mb = midB.length;
  if (ma === 0 && mb > 0) {
    segments.push({ type: "insert", text: midB.join("") });
  } else if (mb === 0 && ma > 0) {
    segments.push({ type: "delete", text: midA.join("") });
  } else if (ma > 0 && mb > 0) {
    if (ma * mb > MAX_LCS_CELLS) {
      // Fallback for extremely large diffs: mark middle block as delete + insert
      segments.push({ type: "delete", text: midA.join("") });
      segments.push({ type: "insert", text: midB.join("") });
    } else {
      const cols = mb + 1;
      const dp = new Uint32Array((ma + 1) * cols);
      for (let i = ma - 1; i >= 0; i--) {
        const rowOffset = i * cols;
        const nextRowOffset = (i + 1) * cols;
        for (let j = mb - 1; j >= 0; j--) {
          if (midA[i] === midB[j]) {
            dp[rowOffset + j] = dp[nextRowOffset + j + 1] + 1;
          } else {
            const down = dp[nextRowOffset + j];
            const right = dp[rowOffset + j + 1];
            dp[rowOffset + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < ma && j < mb) {
        if (midA[i] === midB[j]) {
          segments.push({ type: "equal", text: midA[i] });
          i++;
          j++;
        } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
          segments.push({ type: "delete", text: midA[i] });
          i++;
        } else {
          segments.push({ type: "insert", text: midB[j] });
          j++;
        }
      }
      while (i < ma) {
        segments.push({ type: "delete", text: midA[i++] });
      }
      while (j < mb) {
        segments.push({ type: "insert", text: midB[j++] });
      }
    }
  }

  if (suffix > 0) {
    segments.push({ type: "equal", text: a.slice(n - suffix).join("") });
  }

  return mergeSegments(segments);
}

/**
 * 计算原文与改写稿的词级/字级差异（超大文本自动降级为行级差异，确保流畅渲染）。
 */
export function computeInlineTextDiff(original: string, rewritten: string): InlineDiffSegment[] {
  if (original === rewritten) {
    return original ? [{ type: "equal", text: original }] : [];
  }
  const tokensA = tokenizeForInlineDiff(original);
  const tokensB = tokenizeForInlineDiff(rewritten);
  if (tokensA.length * tokensB.length <= MAX_LCS_CELLS) {
    return computeTokenLCS(tokensA, tokensB);
  }
  const linesA = tokenizeLinesForInlineDiff(original);
  const linesB = tokenizeLinesForInlineDiff(rewritten);
  return computeTokenLCS(linesA, linesB);
}

/**
 * 统计差异增删字符数（用于审阅栏紧凑角标）。
 */
export function summarizeDiffStats(segments: readonly InlineDiffSegment[]): InlineDiffStats {
  let addedChars = 0;
  let removedChars = 0;
  for (const seg of segments) {
    if (seg.type === "insert") {
      addedChars += Array.from(seg.text).length;
    } else if (seg.type === "delete") {
      removedChars += Array.from(seg.text).length;
    }
  }
  return { addedChars, removedChars };
}
