import { XMLParser } from "fast-xml-parser";
import { unzipSync } from "fflate";
import { extractOutline, extractText, getDocumentProxy, inspectPages } from "unpdf";
import type { DocumentOutlineItem, PreparsedChunkInput } from "../../shared/types";

export const MAX_PDF_PARSE_PAGES = 50;
export const MAX_ZIP_UNCOMPRESSED_BYTES = 30 * 1024 * 1024; // 30 MB ZIP bomb guardrail
export const MAX_ZIP_ENTRIES = 500;
export const MAX_PDF_IMAGE_PIXELS = 16_777_216; // 16 MP safety cap

export interface ParsedDocumentOutput {
  pageCount: number;
  isScanned: boolean;
  scannedPages: number[];
  outline: DocumentOutlineItem[];
  chunks: PreparsedChunkInput[];
  summaryText: string;
  wordCount: number;
  warning?: string;
}

const xmlParser = new XMLParser({
  ignoreAttributes: true,
  trimValues: true,
  parseTagValue: false,
});

function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  // Count CJK characters individually + Latin/numeric words
  const cjkCount = (cleaned.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const nonCjk = cleaned.replace(/[\u4e00-\u9fff]/g, " ").trim();
  const latinWords = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
  return cjkCount + latinWords;
}

export function buildSummaryFromChunks(chunks: PreparsedChunkInput[], maxLen = 280): string {
  const combined = chunks
    .map((c) => [c.heading, c.content, c.notesText].filter(Boolean).join(" "))
    .join("\n")
    .replace(/\s+/g, " ")
    .trim();
  if (combined.length <= maxLen) return combined;
  return `${combined.slice(0, maxLen).trim()}…`;
}

function collectXmlText(node: unknown, targetKeys: Set<string>, out: string[]): void {
  if (node == null) return;
  if (typeof node === "string" || typeof node === "number") {
    const s = String(node).trim();
    if (s) out.push(s);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectXmlText(item, targetKeys, out);
    }
    return;
  }
  if (typeof node === "object") {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (targetKeys.has(key)) {
        collectXmlText(value, targetKeys, out);
      } else if (typeof value === "object" && value !== null) {
        collectXmlText(value, targetKeys, out);
      }
    }
  }
}

function safeUnzipArchive(bytes: Uint8Array, filenameFilter: (name: string) => boolean): Record<string, Uint8Array> {
  let entryCount = 0;
  let totalUncompressed = 0;

  return unzipSync(bytes, {
    filter(file) {
      entryCount += 1;
      if (entryCount > MAX_ZIP_ENTRIES) {
        throw new Error(`Archive exceeds maximum entry limit (${MAX_ZIP_ENTRIES})`);
      }
      totalUncompressed += file.originalSize;
      if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new Error(
          `Archive uncompressed size exceeds safety limit (${Math.round(MAX_ZIP_UNCOMPRESSED_BYTES / (1024 * 1024))} MB)`,
        );
      }
      return filenameFilter(file.name);
    },
  });
}

function flattenOutline(
  items: Array<{ title: string; targetPageNumber: number | null; items?: unknown[] }>,
  level = 0,
  out: DocumentOutlineItem[] = [],
): DocumentOutlineItem[] {
  for (const item of items) {
    if (out.length >= 200) break;
    const title = (item.title || "").trim();
    if (title) {
      out.push({
        title: title.slice(0, 160),
        pageNumber: item.targetPageNumber && item.targetPageNumber > 0 ? item.targetPageNumber : 1,
        level,
      });
    }
    if (Array.isArray(item.items) && item.items.length > 0) {
      flattenOutline(
        item.items as Array<{ title: string; targetPageNumber: number | null; items?: unknown[] }>,
        level + 1,
        out,
      );
    }
  }
  return out;
}

export async function parsePdfBytes(
  bytes: Uint8Array,
  options?: { cMapUrl?: string; maxPages?: number },
): Promise<ParsedDocumentOutput> {
  const maxPages = Math.min(MAX_PDF_PARSE_PAGES, Math.max(1, options?.maxPages ?? MAX_PDF_PARSE_PAGES));
  const pdf = await getDocumentProxy(bytes, {
    ...(options?.cMapUrl ? { cMapUrl: options.cMapUrl, cMapPacked: true } : {}),
    maxImageSize: MAX_PDF_IMAGE_PIXELS,
    disableFontFace: true,
    useSystemFonts: false,
  });

  try {
    const totalPages = pdf.numPages || 0;
    const pagesToParse = Math.min(totalPages, maxPages);
    const pageNumbers = Array.from({ length: pagesToParse }, (_, i) => i + 1);

    const [textResult, inspectResult, rawOutline] = await Promise.all([
      pagesToParse > 0
        ? extractText(pdf, { mergePages: false, pages: pageNumbers })
        : Promise.resolve({ totalPages: 0, text: [] as string[] }),
      pagesToParse > 0
        ? inspectPages(pdf, { pages: pageNumbers }).catch(() => ({
            totalPages,
            pages: [] as Array<{
              textLength: number;
              invisibleTextLength: number;
              imageCount: number;
              imageCoverage: number;
            }>,
          }))
        : Promise.resolve({ totalPages: 0, pages: [] }),
      extractOutline(pdf).catch(() => []),
    ]);

    const outline = flattenOutline(rawOutline ?? []);
    const pageTexts = Array.isArray(textResult.text) ? textResult.text : [String(textResult.text ?? "")];
    const scannedPages: number[] = [];
    const chunks: PreparsedChunkInput[] = [];
    let totalWords = 0;

    for (let i = 0; i < pagesToParse; i++) {
      const pageNum = i + 1;
      const content = (pageTexts[i] ?? "").replace(/\s+\n/g, "\n").trim();
      const inspection = inspectResult.pages[i];
      const visibleTextLen = inspection
        ? Math.max(0, inspection.textLength - inspection.invisibleTextLength)
        : content.replace(/\s+/g, "").length;
      const looksScanned =
        (inspection &&
          visibleTextLen < 25 &&
          (inspection.imageCount > 0 || inspection.imageCoverage >= 0.25)) ||
        (!inspection && content.length === 0);

      if (looksScanned) {
        scannedPages.push(pageNum);
      }

      if (content) {
        totalWords += countWords(content);
        const outlineMatch = outline.find((o) => o.pageNumber === pageNum);
        chunks.push({
          pageNumber: pageNum,
          heading: outlineMatch ? outlineMatch.title : `第 ${pageNum} 页`,
          content,
        });
      }
    }

    const isScanned =
      pagesToParse > 0 &&
      scannedPages.length > 0 &&
      (chunks.length === 0 || scannedPages.length >= Math.ceil(pagesToParse * 0.5));

    const warning =
      totalPages > maxPages
        ? `PDF 共 ${totalPages} 页，边缘端已按安全上限解析前 ${maxPages} 页。`
        : undefined;

    return {
      pageCount: totalPages,
      isScanned,
      scannedPages,
      outline,
      chunks,
      summaryText: buildSummaryFromChunks(chunks),
      wordCount: totalWords,
      warning,
    };
  } finally {
    try {
      await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.();
    } catch {
      // Ignore cleanup errors on already-closed proxy
    }
  }
}

export function parsePptxBytes(bytes: Uint8Array): ParsedDocumentOutput {
  const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
  const archive = safeUnzipArchive(
    bytes,
    (name) =>
      /^ppt\/slides\/slide\d+\.xml$/i.test(name) ||
      /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(name),
  );

  const slideEntries = Object.keys(archive)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .map((name) => ({
      name,
      num: Number(name.match(/slide(\d+)\.xml$/i)?.[1] ?? 0),
    }))
    .sort((a, b) => a.num - b.num);

  const notesBySlide = new Map<number, string>();
  for (const name of Object.keys(archive)) {
    const match = name.match(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/i);
    if (!match) continue;
    const num = Number(match[1]);
    const xml = decoder.decode(archive[name]);
    const parsed = xmlParser.parse(xml);
    const texts: string[] = [];
    collectXmlText(parsed, new Set(["a:t", "t"]), texts);
    const cleaned = texts.join(" ").replace(/\s+/g, " ").trim();
    if (cleaned) notesBySlide.set(num, cleaned);
  }

  const chunks: PreparsedChunkInput[] = [];
  const outline: DocumentOutlineItem[] = [];
  let totalWords = 0;

  for (const slide of slideEntries.slice(0, MAX_PDF_PARSE_PAGES)) {
    const xml = decoder.decode(archive[slide.name]);
    const parsed = xmlParser.parse(xml);
    const texts: string[] = [];
    collectXmlText(parsed, new Set(["a:t", "t"]), texts);
    const slideText = texts.join("\n").trim();
    const notesText = notesBySlide.get(slide.num) ?? "";
    const heading = texts[0]?.slice(0, 80) || `幻灯片 ${slide.num}`;

    outline.push({
      title: heading,
      pageNumber: slide.num,
      level: 0,
    });

    if (slideText || notesText) {
      totalWords += countWords(`${slideText} ${notesText}`);
      chunks.push({
        pageNumber: slide.num,
        heading,
        content: slideText,
        notesText,
      });
    }
  }

  return {
    pageCount: slideEntries.length,
    isScanned: false,
    scannedPages: [],
    outline,
    chunks,
    summaryText: buildSummaryFromChunks(chunks),
    wordCount: totalWords,
  };
}

export function parseDocxBytes(bytes: Uint8Array): ParsedDocumentOutput {
  const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
  const archive = safeUnzipArchive(bytes, (name) => name === "word/document.xml");
  const docEntry = archive["word/document.xml"];
  if (!docEntry) {
    throw new Error("Invalid DOCX archive: word/document.xml not found");
  }

  const xml = decoder.decode(docEntry);
  const parsed = xmlParser.parse(xml);
  const body = parsed?.["w:document"]?.["w:body"];
  const rawParagraphs = body?.["w:p"];
  const paragraphList = Array.isArray(rawParagraphs)
    ? rawParagraphs
    : rawParagraphs
      ? [rawParagraphs]
      : [];

  const paragraphs: string[] = [];
  for (const p of paragraphList) {
    const texts: string[] = [];
    collectXmlText(p, new Set(["w:t", "t"]), texts);
    const line = texts.join("").trim();
    if (line) paragraphs.push(line);
  }

  // Group into ~1500-char chunks for balanced AI retrieval
  const chunks: PreparsedChunkInput[] = [];
  const outline: DocumentOutlineItem[] = [];
  let buffer: string[] = [];
  let charCount = 0;
  let chunkIdx = 1;

  const flush = () => {
    if (buffer.length === 0) return;
    const heading = buffer[0].slice(0, 80);
    const content = buffer.join("\n");
    outline.push({ title: heading, pageNumber: chunkIdx, level: 0 });
    chunks.push({ pageNumber: chunkIdx, heading, content });
    chunkIdx += 1;
    buffer = [];
    charCount = 0;
  };

  for (const para of paragraphs) {
    if (charCount + para.length > 1500 && buffer.length > 0) {
      flush();
    }
    buffer.push(para);
    charCount += para.length;
  }
  flush();

  const totalWords = chunks.reduce((sum, c) => sum + countWords(c.content), 0);
  return {
    pageCount: Math.max(1, chunks.length),
    isScanned: false,
    scannedPages: [],
    outline,
    chunks,
    summaryText: buildSummaryFromChunks(chunks),
    wordCount: totalWords,
  };
}

export function parsePlainTextBytes(bytes: Uint8Array, filename: string): ParsedDocumentOutput {
  const text = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true }).decode(bytes).trim();
  const lines = text.split(/\r?\n/);
  const outline: DocumentOutlineItem[] = [];
  const chunks: PreparsedChunkInput[] = [];

  let currentHeading = filename;
  let currentLines: string[] = [];
  let sectionIdx = 1;

  const flush = () => {
    const content = currentLines.join("\n").trim();
    if (!content) return;
    outline.push({ title: currentHeading.slice(0, 100), pageNumber: sectionIdx, level: 0 });
    chunks.push({ pageNumber: sectionIdx, heading: currentHeading, content });
    sectionIdx += 1;
    currentLines = [];
  };

  for (const line of lines) {
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/);
    if (headingMatch && currentLines.length > 0) {
      flush();
      currentHeading = headingMatch[1].trim();
    } else if (headingMatch) {
      currentHeading = headingMatch[1].trim();
    } else {
      currentLines.push(line);
    }
  }
  flush();

  if (chunks.length === 0 && text) {
    chunks.push({ pageNumber: 1, heading: filename, content: text });
    outline.push({ title: filename, pageNumber: 1, level: 0 });
  }

  return {
    pageCount: Math.max(1, chunks.length),
    isScanned: false,
    scannedPages: [],
    outline,
    chunks,
    summaryText: buildSummaryFromChunks(chunks),
    wordCount: countWords(text),
  };
}

export async function parseDocumentBytes(
  bytes: Uint8Array,
  filename: string,
  mimeType: string,
  options?: { cMapUrl?: string },
): Promise<ParsedDocumentOutput> {
  const lowerName = filename.toLowerCase();
  const lowerMime = (mimeType || "").toLowerCase();

  if (lowerName.endsWith(".doc") && !lowerName.endsWith(".docx")) {
    throw new Error("暂不支持旧版二进制 .doc 格式，请在 Word/WPS 中另存为 .docx 后重新上传。");
  }
  if (lowerName.endsWith(".ppt") && !lowerName.endsWith(".pptx")) {
    throw new Error("暂不支持旧版二进制 .ppt 格式，请在 PowerPoint/WPS 中另存为 .pptx 后重新上传。");
  }

  if (lowerMime === "application/pdf" || lowerName.endsWith(".pdf")) {
    return parsePdfBytes(bytes, options);
  }
  if (
    lowerMime.includes("presentationml") ||
    lowerName.endsWith(".pptx")
  ) {
    return parsePptxBytes(bytes);
  }
  if (
    lowerMime.includes("wordprocessingml") ||
    lowerName.endsWith(".docx")
  ) {
    return parseDocxBytes(bytes);
  }
  if (
    lowerMime.startsWith("text/") ||
    lowerName.endsWith(".md") ||
    lowerName.endsWith(".txt")
  ) {
    return parsePlainTextBytes(bytes, filename);
  }

  throw new Error(`Unsupported document format for parsing: ${mimeType || filename}`);
}
