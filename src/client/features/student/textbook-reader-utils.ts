import type {
  AgentFocusedEntity,
  AnnotationColor,
  DocumentChunkItem,
  TextbookAnnotationItem,
  TextbookChapterNode,
  TextbookSummary,
  UserRole,
} from "@shared/types";
import type { AssistantContextPatch } from "@/features/agent/GlobalAssistantContext";
import type { LightweightDocumentDetailResponse } from "@/lib/textbook-chunks-api";

export type TextbookReaderViewMode = "pdf" | "text";

const BUILTIN_TEXTBOOK_KEY_RE = /^builtin-textbooks\/[a-zA-Z0-9._-]+\.pdf$/i;

/**
 * 与后端 storage.IsBuiltinTextbookKey 对齐：识别系统内置教材 PDF 对象键。
 * 内置教材受后端防篡改保护（POST /documents/:id/ocr-page 始终返回 403），前端不得暴露 OCR 补识入口。
 */
export function isBuiltinTextbookR2Key(r2Key?: string | null): boolean {
  const trimmed = (r2Key ?? "").trim();
  if (!trimmed) return false;
  return BUILTIN_TEXTBOOK_KEY_RE.test(trimmed) || trimmed.startsWith("builtin-textbooks/");
}

/**
 * 根据是否存在实体 PDF 决定默认阅读视图模式：
 * 含 PDF 默认进入「PDF 原页」，无 PDF 自动停留在「文本精读」。
 */
export function resolveDefaultTextbookReaderMode(hasPdf: boolean): TextbookReaderViewMode {
  return hasPdf ? "pdf" : "text";
}

/**
 * 解析当前教材站内原版 PDF 流地址。
 */
export function resolveTextbookPdfUrl(
  book: Pick<TextbookSummary, "id" | "hasPdf"> | null,
  docDetail: LightweightDocumentDetailResponse | null,
): string | null {
  if (!book) return null;
  const directUrl = docDetail?.pdfUrl?.trim() || docDetail?.document?.pdfUrl?.trim();
  if (directUrl) return directUrl;
  const hasDocOrPdf = shouldOpenTextbookPdfReader(
    book.hasPdf,
    docDetail?.document?.id ? true : undefined,
  );
  if (!hasDocOrPdf) return null;
  return `/api/textbooks/${encodeURIComponent(book.id)}/pdf`;
}

export interface HighlightedTextSegment {
  text: string;
  annotationId?: string;
  color?: AnnotationColor;
}

/**
 * 严格按 hasPdf 门控内置教材 PDF 阅读器初始化调用：
 * 仅当明确存在实体 PDF（book.hasPdf === true 或详情接口返回 hasPdf === true）时才返回 true，
 * 避免对无附件 PDF 的预置教材发起 POST /api/textbooks/:id/open-reader 触发 404。
 */
export function shouldOpenTextbookPdfReader(
  bookHasPdf?: boolean,
  detailHasPdf?: boolean,
): boolean {
  if (typeof detailHasPdf === "boolean") {
    return detailHasPdf === true;
  }
  return bookHasPdf === true;
}

/**
 * 将教材正文按当前页批注的 highlightText 切分为安全的纯文本与高亮分段数组。
 * 全程基于纯字符串索引切分，严禁拼接 HTML，配合 React <mark> 节点渲染以杜绝 XSS。
 */
export function buildHighlightedTextSegments(
  text: string,
  annotations: ReadonlyArray<Pick<TextbookAnnotationItem, "id" | "highlightText" | "color">>,
): HighlightedTextSegment[] {
  if (!text) return [];
  if (!annotations.length) return [{ text }];

  const candidates = annotations
    .map((ann) => ({
      id: ann.id,
      needle: (ann.highlightText ?? "").trim(),
      color: ann.color,
    }))
    .filter((item) => item.needle.length > 0)
    .sort((a, b) => b.needle.length - a.needle.length);

  if (candidates.length === 0) {
    return [{ text }];
  }

  interface MatchRange {
    start: number;
    end: number;
    annotationId: string;
    color: AnnotationColor;
  }

  const occupied: MatchRange[] = [];

  const overlaps = (start: number, end: number): boolean =>
    occupied.some((range) => start < range.end && end > range.start);

  for (const item of candidates) {
    let searchFrom = 0;
    while (searchFrom < text.length) {
      const idx = text.indexOf(item.needle, searchFrom);
      if (idx === -1) break;
      const end = idx + item.needle.length;
      if (!overlaps(idx, end)) {
        occupied.push({
          start: idx,
          end,
          annotationId: item.id,
          color: item.color,
        });
      }
      searchFrom = idx + item.needle.length;
    }
  }

  if (occupied.length === 0) {
    return [{ text }];
  }

  occupied.sort((a, b) => a.start - b.start);

  const segments: HighlightedTextSegment[] = [];
  let cursor = 0;
  for (const range of occupied) {
    if (range.start > cursor) {
      segments.push({ text: text.slice(cursor, range.start) });
    }
    segments.push({
      text: text.slice(range.start, range.end),
      annotationId: range.annotationId,
      color: range.color,
    });
    cursor = range.end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor) });
  }

  return segments;
}

/**
 * 判断当前教材页是否支持触发单页 OCR 补识：
 * 1. 考试锁定态一律禁止；
 * 2. 内置教材（builtin-textbooks/*）受后端防篡改保护，一律禁止向前端暴露必败按钮；
 * 3. 仅教师/管理员，或个人上传文档的拥有者（uploaderUserId === currentUserId）允许触发；
 * 4. 需已关联解析文档 ID，且当前页位于 scannedPages 或正文分块缺失（且未处于分块加载态）。
 */
export function canTriggerTextbookPageOcr(params: {
  docDetail: LightweightDocumentDetailResponse | null;
  currentPage: number;
  activeChunk: DocumentChunkItem | null;
  chunkLoadingPage: number | null;
  userRole?: UserRole | null;
  currentUserId?: string | null;
  isExamLocked?: boolean;
}): boolean {
  const {
    docDetail,
    currentPage,
    activeChunk,
    chunkLoadingPage,
    userRole,
    currentUserId,
    isExamLocked = false,
  } = params;
  if (isExamLocked) return false;
  const doc = docDetail?.document;
  if (!doc?.id) return false;
  if (isBuiltinTextbookR2Key(doc.r2Key)) return false;

  const isAdmin = userRole === "admin";
  const isOwner = Boolean(
    currentUserId && doc.uploaderUserId && doc.uploaderUserId === currentUserId,
  );
  const isAuthorizedTeacher =
    userRole === "teacher" && (!currentUserId || !doc.uploaderUserId || isOwner);
  if (!isAdmin && !isAuthorizedTeacher && !isOwner) {
    return false;
  }

  const isScannedPage = Array.isArray(doc.scannedPages) && doc.scannedPages.includes(currentPage);
  if (isScannedPage) return true;
  if (chunkLoadingPage === currentPage) return false;
  return !activeChunk || !activeChunk.content?.trim();
}

/**
 * 构造学生端教材阅读器向全局个人助手注册的视图级上下文（scope="view"）。
 */
export function buildTextbookAssistantContext(params: {
  activeBook: TextbookSummary | null;
  activeChapter?: TextbookChapterNode;
  currentPage: number;
  totalPages: number;
  selectedExcerpt: string;
  shelfCount: number;
  subjectTab: string;
}): AssistantContextPatch {
  const {
    activeBook,
    activeChapter,
    currentPage,
    totalPages,
    selectedExcerpt,
    shelfCount,
    subjectTab,
  } = params;

  if (!activeBook) {
    return {
      sectionLabel: "电子教材书架",
      entities: [],
      contextSummary: `个人书架共 ${shelfCount} 本教材${
        subjectTab !== "all" ? `，当前筛选学科「${subjectTab}」` : ""
      }`,
    };
  }

  const entities: AgentFocusedEntity[] = [
    {
      type: "textbook",
      id: activeBook.id,
      label: activeBook.titleZh,
      sublabel:
        [activeBook.subjectZh, activeBook.publisher].filter(Boolean).join(" · ") || undefined,
    },
  ];

  if (activeChapter) {
    entities.push({
      type: "chapter",
      id: activeChapter.id,
      label: `${activeChapter.code ? `${activeChapter.code} ` : ""}${activeChapter.titleZh}`,
      sublabel: `第 ${currentPage} 页`,
    });
  }

  const excerpt = selectedExcerpt.trim();
  const summaryParts = [
    `教材《${activeBook.titleZh}》`,
    activeChapter ? `章节「${activeChapter.titleZh}」` : "",
    `第 ${currentPage}/${totalPages} 页`,
    excerpt ? `当前划词：「${excerpt.slice(0, 120)}${excerpt.length > 120 ? "…" : ""}」` : "",
  ].filter(Boolean);

  return {
    sectionLabel: `教材阅读 · ${activeBook.titleZh}`,
    entities,
    contextSummary: summaryParts.join(" · "),
  };
}
