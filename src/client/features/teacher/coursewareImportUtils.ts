import type { DocumentOutlineItem, PreparsedChunkInput } from "@shared/types";
import type { BrowserPreparseResult } from "@/lib/client-doc-parser";

export type CoursewareFileFormat = "docx" | "pptx";

export const MAX_COURSEWARE_FILE_BYTES = 30 * 1024 * 1024; // 30 MiB

const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export interface CoursewareValidationSuccess {
  ok: true;
  format: CoursewareFileFormat;
  mimeType: string;
}

export interface CoursewareValidationFailure {
  ok: false;
  error: string;
}

export type CoursewareValidationResult =
  | CoursewareValidationSuccess
  | CoursewareValidationFailure;

export interface CoursewareOutlineDraftItem {
  id: string;
  pageNumber: number;
  heading: string;
  content: string;
  notesText: string;
  selected: boolean;
}

export interface CoursewareLessonDraft {
  topic: string;
  objectivesText: string;
  keyPointsText: string;
  bodyText: string;
  sectionCount: number;
  notesCount: number;
}

export function detectCoursewareFormat(
  file: Pick<File, "name" | "type">,
): CoursewareFileFormat | null {
  const name = (file.name || "").trim().toLowerCase();
  const mime = (file.type || "").trim().toLowerCase();
  if (name.endsWith(".docx") || mime === DOCX_MIME) {
    return "docx";
  }
  if (name.endsWith(".pptx") || mime === PPTX_MIME) {
    return "pptx";
  }
  return null;
}

export function validateCoursewareFile(
  file: Pick<File, "name" | "size" | "type">,
): CoursewareValidationResult {
  const name = (file.name || "").trim().toLowerCase();
  if (name.endsWith(".doc") || name.endsWith(".ppt")) {
    return {
      ok: false,
      error: "暂不支持旧版二进制 .doc / .ppt 格式，请先另存为 .docx 或 .pptx 后再导入。",
    };
  }
  const format = detectCoursewareFormat(file);
  if (!format) {
    return {
      ok: false,
      error: "仅支持 .docx（Word）与 .pptx（PowerPoint）课件文件，请重新选择。",
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      ok: false,
      error: "所选课件文件为空，请检查文件是否完整后重试。",
    };
  }
  if (file.size > MAX_COURSEWARE_FILE_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      error: `课件文件过大（${sizeMb} MB），当前单文件上限为 30 MB，请压缩图片或拆分后再导入。`,
    };
  }
  const defaultMime = format === "docx" ? DOCX_MIME : PPTX_MIME;
  return {
    ok: true,
    format,
    mimeType: file.type?.trim() || defaultMime,
  };
}

export function formatCoursewareParseError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const lower = raw.toLowerCase();
  if (lower.includes("safety entry limit")) {
    return "该 PPTX 压缩包条目数超过安全上限（500 个），请精简内嵌素材或拆分课件后再试。";
  }
  if (lower.includes("safety uncompressed size limit")) {
    return "该 PPTX 解压后体积超过安全上限（30 MB），请压缩高清图片或拆分课件后再试。";
  }
  if (
    lower.includes("invalid zip") ||
    lower.includes("corrupt") ||
    lower.includes("unexpected eof") ||
    lower.includes("end of central directory") ||
    lower.includes("can't find end of central directory")
  ) {
    return "课件文件可能已损坏、受密码保护或并非标准 DOCX/PPTX 格式，请重新导出后再试。";
  }
  if (raw.trim()) {
    return `课件解析失败：${raw.trim()}`;
  }
  return "课件解析失败，请确认文件未加密且包含可读文本内容。";
}

export function buildCoursewareOutlineDrafts(
  result: BrowserPreparseResult,
): CoursewareOutlineDraftItem[] {
  return result.chunks
    .map((chunk, idx) => {
      const pageNumber = Math.max(1, Number(chunk.pageNumber) || idx + 1);
      const fallbackHeading =
        result.outline[idx]?.title?.trim() || `第 ${pageNumber} 节`;
      const heading = (chunk.heading ?? "").trim() || fallbackHeading;
      const content = (chunk.content ?? "").trim();
      const notesText = (chunk.notesText ?? "").trim();
      return {
        id: `cw-sec-${pageNumber}-${idx}`,
        pageNumber,
        heading,
        content,
        notesText,
        selected: true,
      };
    })
    .filter((item) => item.content.length > 0 || item.notesText.length > 0);
}

export function buildPreparsedPayloadFromDrafts(
  drafts: CoursewareOutlineDraftItem[],
  fallbackSummary: string,
  totalPages: number,
): {
  preparsedChunks: PreparsedChunkInput[];
  outline: DocumentOutlineItem[];
  summaryText: string;
  pageCount: number;
} {
  const chosen = drafts.filter((item) => item.selected);
  const preparsedChunks: PreparsedChunkInput[] = chosen.map((item, idx) => {
    const heading = item.heading.trim() || `第 ${idx + 1} 节`;
    return {
      pageNumber: item.pageNumber,
      heading: heading.slice(0, 120),
      content: item.content,
      ...(item.notesText.trim() ? { notesText: item.notesText.trim() } : {}),
    };
  });
  const outline: DocumentOutlineItem[] = preparsedChunks.map((chunk, idx) => ({
    title: chunk.heading || `第 ${idx + 1} 节`,
    pageNumber: chunk.pageNumber ?? idx + 1,
    level: 0,
  }));
  const computedSummary = preparsedChunks
    .map((c) => `${c.heading ?? ""} ${c.content} ${c.notesText ?? ""}`)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 280);

  return {
    preparsedChunks,
    outline,
    summaryText: computedSummary || fallbackSummary.trim().slice(0, 280),
    pageCount: Math.max(1, totalPages || preparsedChunks.length),
  };
}

export function buildLessonPlanDraftFromCourseware(
  filename: string,
  selectedDrafts: CoursewareOutlineDraftItem[],
  summaryText: string,
): CoursewareLessonDraft {
  const cleanFileBase = filename.replace(/\.(docx|pptx)$/i, "").trim() || "导入课件教案";
  const firstHeading = selectedDrafts[0]?.heading?.trim();
  const topic = cleanFileBase || firstHeading || "导入课件教案";

  const headings = selectedDrafts
    .map((item) => item.heading.trim())
    .filter(Boolean);
  const uniqueHeadings = Array.from(new Set(headings));

  const objectivesText =
    uniqueHeadings.length > 0
      ? uniqueHeadings
          .slice(0, 5)
          .map((h, idx) => `${idx + 1}. 掌握「${h}」的核心概念与课堂要点`)
          .join("\n")
      : summaryText.trim()
        ? `1. 理解并梳理《${topic}》核心内容`
        : "";

  const keyPointsText = uniqueHeadings.slice(0, 6).join("、");

  let notesCount = 0;
  const blocks = selectedDrafts.map((item, idx) => {
    const title = item.heading.trim() || `第 ${idx + 1} 节`;
    const lines: string[] = [`【${idx + 1}. ${title}】`];
    if (item.content.trim()) {
      lines.push(item.content.trim());
    }
    if (item.notesText.trim()) {
      notesCount += 1;
      lines.push(`（演讲者备注）${item.notesText.trim()}`);
    }
    return lines.join("\n");
  });

  return {
    topic,
    objectivesText,
    keyPointsText,
    bodyText: blocks.join("\n\n"),
    sectionCount: selectedDrafts.length,
    notesCount,
  };
}
