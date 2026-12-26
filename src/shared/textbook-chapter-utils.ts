import type { TextbookChapterNode } from "./types";

export function flattenTextbookChapters(
  chapters?: TextbookChapterNode[] | null,
): TextbookChapterNode[] {
  if (!chapters || chapters.length === 0) return [];
  const out: TextbookChapterNode[] = [];
  const walk = (nodes: TextbookChapterNode[]) => {
    for (const node of nodes) {
      out.push(node);
      if (node.children && node.children.length > 0) {
        walk(node.children);
      }
    }
  };
  walk(chapters);
  return out;
}

export function resolveChapterForPage(
  chapters: TextbookChapterNode[] | null | undefined,
  pageNumber: number,
): TextbookChapterNode | null {
  if (!chapters || chapters.length === 0 || pageNumber <= 0) return null;
  const flat = flattenTextbookChapters(chapters);

  // 1. Prefer section whose [startPage, endPage] contains pageNumber
  for (const ch of flat) {
    if (
      ch.nodeType === "section" &&
      typeof ch.startPage === "number" &&
      ch.startPage > 0 &&
      pageNumber >= ch.startPage &&
      (typeof ch.endPage !== "number" || ch.endPage <= 0 || pageNumber <= ch.endPage)
    ) {
      return ch;
    }
  }
  // 2. Otherwise match unit whose [startPage, endPage] contains pageNumber
  for (const ch of flat) {
    if (
      typeof ch.startPage === "number" &&
      ch.startPage > 0 &&
      pageNumber >= ch.startPage &&
      (typeof ch.endPage !== "number" || ch.endPage <= 0 || pageNumber <= ch.endPage)
    ) {
      return ch;
    }
  }
  // 3. Fallback: latest chapter with startPage <= pageNumber (preferring section on ties)
  let best: TextbookChapterNode | null = null;
  for (const ch of flat) {
    if (typeof ch.startPage !== "number" || ch.startPage <= 0 || ch.startPage > pageNumber) {
      continue;
    }
    if (
      !best ||
      ch.startPage > (best.startPage ?? 0) ||
      (ch.startPage === best.startPage && ch.nodeType === "section" && best.nodeType !== "section")
    ) {
      best = ch;
    }
  }
  return best;
}
