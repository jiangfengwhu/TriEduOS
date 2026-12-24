import type { DocumentOutlineItem, PreparsedChunkInput } from "../../shared/types";

export interface BrowserPreparseResult {
  chunks: PreparsedChunkInput[];
  outline: DocumentOutlineItem[];
  summaryText: string;
  pageCount: number;
}

const MAX_BROWSER_ZIP_BYTES = 30 * 1024 * 1024;
const MAX_BROWSER_ZIP_ENTRIES = 500;

function collectXmlText(node: unknown, targetKeys: Set<string>, out: string[]): void {
  if (node == null) return;
  if (typeof node === "string" || typeof node === "number") {
    const s = String(node).trim();
    if (s) out.push(s);
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectXmlText(item, targetKeys, out);
    return;
  }
  if (typeof node === "object") {
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (targetKeys.has(k) || (typeof v === "object" && v !== null)) {
        collectXmlText(v, targetKeys, out);
      }
    }
  }
}

/**
 * Lazily loads mwilliamson/mammoth.js (BSD-2-Clause) in the browser to convert
 * .docx courseware/textbooks into structured heading + paragraph chunks before upload.
 */
export async function preparseDocxInBrowser(file: File): Promise<BrowserPreparseResult> {
  const mammoth = await import("mammoth");
  const arrayBuffer = await file.arrayBuffer();
  const [htmlRes, rawRes] = await Promise.all([
    mammoth.convertToHtml({ arrayBuffer }),
    mammoth.extractRawText({ arrayBuffer }),
  ]);

  const html = htmlRes.value || "";
  const chunks: PreparsedChunkInput[] = [];
  const outline: DocumentOutlineItem[] = [];

  if (typeof DOMParser !== "undefined" && html.trim()) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    let currentHeading = file.name.replace(/\.docx$/i, "");
    let currentLines: string[] = [];
    let sectionIdx = 1;

    const flush = () => {
      const content = currentLines.join("\n").trim();
      if (!content) return;
      outline.push({ title: currentHeading.slice(0, 120), pageNumber: sectionIdx, level: 0 });
      chunks.push({ pageNumber: sectionIdx, heading: currentHeading.slice(0, 120), content });
      sectionIdx += 1;
      currentLines = [];
    };

    for (const el of Array.from(doc.body.children)) {
      const tag = el.tagName.toLowerCase();
      const text = (el.textContent || "").trim();
      if (!text) continue;
      if (/^h[1-4]$/.test(tag)) {
        if (currentLines.length > 0) flush();
        currentHeading = text;
      } else {
        currentLines.push(text);
        if (currentLines.join("\n").length > 1500) {
          flush();
        }
      }
    }
    flush();
  }

  if (chunks.length === 0) {
    const raw = (rawRes.value || "").trim();
    if (raw) {
      chunks.push({
        pageNumber: 1,
        heading: file.name.replace(/\.docx$/i, ""),
        content: raw,
      });
      outline.push({ title: file.name.replace(/\.docx$/i, ""), pageNumber: 1, level: 0 });
    }
  }

  const summaryText = chunks
    .map((c) => `${c.heading} ${c.content}`)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 280);

  return {
    chunks,
    outline,
    summaryText,
    pageCount: Math.max(1, chunks.length),
  };
}

/**
 * Lazily loads fflate + fast-xml-parser in the browser to extract PPTX slide
 * text and teacher speaker notes prior to upload.
 */
export async function preparsePptxInBrowser(file: File): Promise<BrowserPreparseResult> {
  const [{ unzipSync }, { XMLParser }] = await Promise.all([
    import("fflate"),
    import("fast-xml-parser"),
  ]);

  const bytes = new Uint8Array(await file.arrayBuffer());
  let entries = 0;
  let totalBytes = 0;
  const archive = unzipSync(bytes, {
    filter(entry) {
      entries += 1;
      if (entries > MAX_BROWSER_ZIP_ENTRIES) {
        throw new Error("PPTX archive exceeds safety entry limit");
      }
      totalBytes += entry.originalSize;
      if (totalBytes > MAX_BROWSER_ZIP_BYTES) {
        throw new Error("PPTX archive exceeds safety uncompressed size limit");
      }
      return (
        /^ppt\/slides\/slide\d+\.xml$/i.test(entry.name) ||
        /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(entry.name)
      );
    },
  });

  const decoder = new TextDecoder("utf-8", { fatal: false });
  const parser = new XMLParser({ ignoreAttributes: true, trimValues: true, parseTagValue: false });

  const notesBySlide = new Map<number, string>();
  for (const name of Object.keys(archive)) {
    const match = name.match(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/i);
    if (!match) continue;
    const texts: string[] = [];
    collectXmlText(parser.parse(decoder.decode(archive[name])), new Set(["a:t", "t"]), texts);
    const cleaned = texts.join(" ").replace(/\s+/g, " ").trim();
    if (cleaned) notesBySlide.set(Number(match[1]), cleaned);
  }

  const slideFiles = Object.keys(archive)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .map((name) => ({ name, num: Number(name.match(/slide(\d+)\.xml$/i)?.[1] ?? 0) }))
    .sort((a, b) => a.num - b.num);

  const chunks: PreparsedChunkInput[] = [];
  const outline: DocumentOutlineItem[] = [];

  for (const slide of slideFiles.slice(0, 50)) {
    const texts: string[] = [];
    collectXmlText(parser.parse(decoder.decode(archive[slide.name])), new Set(["a:t", "t"]), texts);
    const content = texts.join("\n").trim();
    const notesText = notesBySlide.get(slide.num) ?? "";
    const heading = texts[0]?.slice(0, 80) || `幻灯片 ${slide.num}`;
    outline.push({ title: heading, pageNumber: slide.num, level: 0 });
    if (content || notesText) {
      chunks.push({ pageNumber: slide.num, heading, content, notesText });
    }
  }

  const summaryText = chunks
    .map((c) => `${c.heading} ${c.content} ${c.notesText ?? ""}`)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 280);

  return {
    chunks,
    outline,
    summaryText,
    pageCount: Math.max(1, slideFiles.length),
  };
}

/**
 * Runs optional browser-side pre-parsing for .docx and .pptx files.
 * Returns null for PDFs (parsed on Workers edge via unpdf) or unsupported formats.
 */
export async function maybePreparseFileInBrowser(file: File): Promise<BrowserPreparseResult | null> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".docx")) {
    return preparseDocxInBrowser(file);
  }
  if (lower.endsWith(".pptx")) {
    return preparsePptxInBrowser(file);
  }
  return null;
}

/**
 * Lazily loads pdfjs-dist to render a scanned PDF page into a compressed JPEG
 * data URL in the browser, ready to send to the Vision LLM OCR endpoint.
 */
export async function renderPdfPageToImageDataUrl(
  pdfUrl: string,
  pageNumber: number,
  scale = 1.5,
): Promise<string> {
  const pdfjs = await import("pdfjs-dist");
  if (!pdfjs.GlobalWorkerOptions.workerSrc) {
    pdfjs.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url,
    ).toString();
  }

  const loadingTask = pdfjs.getDocument({
    url: pdfUrl,
    withCredentials: true,
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
  });

  const pdf = await loadingTask.promise;
  try {
    const safePage = Math.min(pdf.numPages, Math.max(1, pageNumber));
    const page = await pdf.getPage(safePage);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.min(2048, Math.ceil(viewport.width));
    canvas.height = Math.min(2048, Math.ceil(viewport.height));
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context unavailable");
    }
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    await loadingTask.destroy();
  }
}
