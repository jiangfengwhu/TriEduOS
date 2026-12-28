import { getSubjectToolPlugin } from "./registry";
import type { SubjectToolId } from "./types";

export interface SubjectToolBlockPayload {
  toolId: SubjectToolId;
  title?: string;
  state: Record<string, unknown>;
}

export interface SubjectToolBlockMatch {
  block: SubjectToolBlockPayload;
  raw: string;
  start: number;
  end: number;
  index: number;
}

export type SubjectToolContentSegment =
  | { type: "text"; text: string }
  | { type: "tool"; match: SubjectToolBlockMatch };

const SUBJECT_TOOL_FENCE_RE = /```subject-tool[ \t]*\r?\n([\s\S]*?)```/g;

/**
 * 将学科教具块序列化为可嵌入活页教案与作业正文的 Markdown 围栏块。
 */
export function serializeSubjectToolBlock(payload: SubjectToolBlockPayload): string {
  const plugin = getSubjectToolPlugin(payload.toolId);
  const validatedState = plugin ? plugin.deserializeState(payload.state) : payload.state;
  const record: SubjectToolBlockPayload = {
    toolId: payload.toolId,
    ...(payload.title ? { title: payload.title } : {}),
    state: (validatedState ?? {}) as Record<string, unknown>,
  };
  return `\`\`\`subject-tool\n${JSON.stringify(record)}\n\`\`\``;
}

function parseBlockJson(rawJson: string): SubjectToolBlockPayload | null {
  const trimmed = rawJson.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.toolId !== "string" || !rec.toolId.trim()) return null;
    const toolId = rec.toolId.trim() as SubjectToolId;
    const plugin = getSubjectToolPlugin(toolId);
    const rawState = rec.state ?? rec.initialState ?? {};
    const state = (
      plugin ? plugin.deserializeState(rawState) : typeof rawState === "object" && rawState ? rawState : {}
    ) as Record<string, unknown>;
    return {
      toolId,
      title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : undefined,
      state,
    };
  } catch {
    return null;
  }
}

/**
 * 将活页正文拆分为普通文本段落与嵌入的学科教具块列表。
 */
export function parseSubjectToolBlocks(content: string): SubjectToolContentSegment[] {
  if (!content) return [];
  const segments: SubjectToolContentSegment[] = [];
  SUBJECT_TOOL_FENCE_RE.lastIndex = 0;

  let lastIndex = 0;
  let blockIdx = 0;
  let m: RegExpExecArray | null;

  while ((m = SUBJECT_TOOL_FENCE_RE.exec(content)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    const parsed = parseBlockJson(m[1] ?? "");

    if (!parsed) {
      continue;
    }

    if (start > lastIndex) {
      segments.push({ type: "text", text: content.slice(lastIndex, start) });
    }
    segments.push({
      type: "tool",
      match: {
        block: parsed,
        raw: m[0],
        start,
        end,
        index: blockIdx,
      },
    });
    blockIdx += 1;
    lastIndex = end;
  }

  if (lastIndex < content.length) {
    segments.push({ type: "text", text: content.slice(lastIndex) });
  }

  return segments;
}

/**
 * 提取正文中所有合法的学科教具嵌入块。
 */
export function extractSubjectToolBlocks(content: string): SubjectToolBlockMatch[] {
  const segments = parseSubjectToolBlocks(content);
  const matches: SubjectToolBlockMatch[] = [];
  for (const seg of segments) {
    if (seg.type === "tool") {
      matches.push(seg.match);
    }
  }
  return matches;
}

/**
 * 原位更新指定位置的学科教具块状态（保留其余教案/作业文本无损）。
 */
export function replaceSubjectToolBlockAt(
  content: string,
  match: SubjectToolBlockMatch,
  nextState: unknown,
): string {
  const nextFence = serializeSubjectToolBlock({
    toolId: match.block.toolId,
    title: match.block.title,
    state: (nextState ?? {}) as Record<string, unknown>,
  });
  return `${content.slice(0, match.start)}${nextFence}${content.slice(match.end)}`;
}

/**
 * 原位移除指定位置的学科教具块，并清理多余连续空行。
 */
export function removeSubjectToolBlockAt(
  content: string,
  match: SubjectToolBlockMatch,
): string {
  const before = content.slice(0, match.start).replace(/\n+$/, "");
  const after = content.slice(match.end).replace(/^\n+/, "");
  if (!before) return after;
  if (!after) return before;
  return `${before}\n\n${after}`;
}

/**
 * 剥离 `subject-tool` 原始 JSON 围栏，替换为简短中文提示（适用于朗读与摘要预览）。
 */
export function stripSubjectToolBlocksForSpeech(content: string): string {
  if (!content) return "";
  return content
    .replace(SUBJECT_TOOL_FENCE_RE, (_full, body: string) => {
      const parsed = parseBlockJson(body);
      if (!parsed) return "";
      const plugin = getSubjectToolPlugin(parsed.toolId);
      const label = parsed.title || plugin?.name || "学科互动教具";
      return `【互动教具：${label}】`;
    })
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
