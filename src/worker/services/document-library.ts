import type {
  AnnotationColor,
  AuthUser,
  CreateDocumentAnnotationRequest,
  DocumentAnnotationRect,
  DocumentChunkItem,
  DocumentOutlineItem,
  DocumentParseStatus,
  DocumentSourceType,
  PreparsedChunkInput,
  RegisterParseDocumentRequest,
  TextbookAnnotationItem,
  TextbookDocumentDetailResponse,
  TextbookDocumentItem,
} from "../../shared/types";
import { AuthService } from "../auth/service";
import { R2StorageService } from "../storage/r2";
import { buildSummaryFromChunks, parseDocumentBytes } from "./document-parser";
import { WorkbenchError } from "./teacher-workbench";

interface DocumentRow {
  id: string;
  school_id: string;
  uploader_user_id: string;
  class_id: string | null;
  textbook_id: string | null;
  chapter_id: string | null;
  r2_key: string;
  filename: string;
  mime_type: string;
  file_size: number;
  source_type: DocumentSourceType;
  parse_status: DocumentParseStatus;
  page_count: number;
  is_scanned: number;
  scanned_pages_json: string;
  outline_json: string;
  summary_text: string;
  word_count: number;
  parse_error: string | null;
  created_at: string;
  updated_at: string;
}

interface ChunkRow {
  id: string;
  document_id: string;
  chunk_index: number;
  page_number: number;
  chapter_id: string | null;
  heading: string;
  content: string;
  notes_text: string;
  is_ocr: number;
  created_at: string;
}

interface AnnotationRow {
  id: string;
  document_id: string;
  school_id: string;
  user_id: string;
  author_name?: string | null;
  page_number: number;
  highlight_text: string;
  note_content: string;
  color: AnnotationColor;
  rect_json: string | null;
  created_at: string;
  updated_at: string;
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  const cjkCount = (cleaned.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const nonCjk = cleaned.replace(/[\u4e00-\u9fff]/g, " ").trim();
  const latinWords = nonCjk ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
  return cjkCount + latinWords;
}

function mapDocumentRow(row: DocumentRow): TextbookDocumentItem {
  return {
    id: row.id,
    schoolId: row.school_id,
    uploaderUserId: row.uploader_user_id,
    classId: row.class_id ?? null,
    textbookId: row.textbook_id ?? null,
    chapterId: row.chapter_id ?? null,
    r2Key: row.r2_key,
    filename: row.filename,
    mimeType: row.mime_type,
    fileSize: Number(row.file_size) || 0,
    sourceType: row.source_type,
    parseStatus: row.parse_status,
    pageCount: Number(row.page_count) || 0,
    isScanned: Boolean(row.is_scanned),
    scannedPages: safeParseJson<number[]>(row.scanned_pages_json, []),
    outline: safeParseJson<DocumentOutlineItem[]>(row.outline_json, []),
    summaryText: row.summary_text || "",
    wordCount: Number(row.word_count) || 0,
    parseError: row.parse_error ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapChunkRow(row: ChunkRow): DocumentChunkItem {
  return {
    id: row.id,
    documentId: row.document_id,
    chunkIndex: Number(row.chunk_index) || 0,
    pageNumber: Number(row.page_number) || 1,
    chapterId: row.chapter_id ?? null,
    heading: row.heading || "",
    content: row.content || "",
    notesText: row.notes_text || "",
    isOcr: Boolean(row.is_ocr),
    createdAt: row.created_at,
  };
}

function mapAnnotationRow(row: AnnotationRow): TextbookAnnotationItem {
  return {
    id: row.id,
    documentId: row.document_id,
    schoolId: row.school_id,
    userId: row.user_id,
    authorName: row.author_name ?? undefined,
    pageNumber: Number(row.page_number) || 1,
    highlightText: row.highlight_text || "",
    noteContent: row.note_content || "",
    color: row.color || "yellow",
    rect: safeParseJson<DocumentAnnotationRect | null>(row.rect_json, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class DocumentLibraryService {
  private readonly db?: D1Database;
  private readonly storage: R2StorageService;
  private readonly authService: AuthService;

  constructor(db?: D1Database, bucket?: R2Bucket) {
    this.db = db;
    this.storage = new R2StorageService(bucket);
    this.authService = new AuthService(db);
  }

  private requireDb(): D1Database {
    if (!this.db) {
      throw new WorkbenchError(503, "DB_UNAVAILABLE", "Database binding is not available");
    }
    return this.db;
  }

  /**
   * Checks whether `user` is allowed to read a document (school + class/role isolation).
   */
  async canUserAccessDocument(user: AuthUser, doc: DocumentRow): Promise<boolean> {
    if (user.role === "admin") return true;
    if (doc.school_id !== user.schoolId) return false;
    if (doc.uploader_user_id === user.id) return true;

    // Courseware without class_id is restricted to teachers/admins in the same school
    if (doc.source_type === "courseware" && !doc.class_id) {
      return user.role === "teacher";
    }

    if (!doc.class_id) {
      // School-wide BYOD textbook document
      return true;
    }

    if (user.role === "teacher") {
      return this.authService.isTeacherOfClass(user, doc.class_id);
    }

    const db = this.requireDb();
    if (user.role === "student") {
      const enrolled = await db
        .prepare(
          `SELECT 1 FROM class_enrollments WHERE class_id = ? AND student_user_id = ? LIMIT 1`,
        )
        .bind(doc.class_id, user.id)
        .first();
      return Boolean(enrolled);
    }

    if (user.role === "parent") {
      const linked = await db
        .prepare(
          `SELECT 1
           FROM parent_student_links psl
           JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
           WHERE psl.parent_user_id = ? AND ce.class_id = ?
           LIMIT 1`,
        )
        .bind(user.id, doc.class_id)
        .first();
      return Boolean(linked);
    }

    return false;
  }

  async canUserAccessR2Key(user: AuthUser, r2Key: string): Promise<boolean> {
    if (user.role === "admin") return true;
    const expectedPrefix = `schools/${user.schoolId}/`;
    if (r2Key.startsWith("schools/") && !r2Key.startsWith(expectedPrefix)) {
      return false;
    }
    if (!this.db) {
      return true;
    }
    const doc = await this.db
      .prepare("SELECT * FROM textbook_documents WHERE r2_key = ? LIMIT 1")
      .bind(r2Key)
      .first<DocumentRow>();
    if (!doc) {
      // Unregistered textbook-doc: allow teachers/admins in same school
      return user.role === "teacher";
    }
    return this.canUserAccessDocument(user, doc);
  }

  async registerAndParseDocument(
    user: AuthUser,
    input: RegisterParseDocumentRequest,
    options?: { cMapUrl?: string },
  ): Promise<TextbookDocumentDetailResponse> {
    if (user.role !== "teacher" && user.role !== "admin") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only teachers or admins can upload and parse documents");
    }

    const db = this.requireDb();
    const r2Key = input.r2Key?.trim();
    const filename = input.filename?.trim();
    if (!r2Key || !filename) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "r2Key and filename are required");
    }

    const expectedPrefix = `schools/${user.schoolId}/`;
    if (r2Key.startsWith("schools/") && !r2Key.startsWith(expectedPrefix) && user.role !== "admin") {
      throw new WorkbenchError(403, "FORBIDDEN", "Cannot register a document belonging to another school");
    }

    if (input.classId && user.role !== "admin") {
      const owns = await this.authService.isTeacherOfClass(user, input.classId);
      if (!owns) {
        throw new WorkbenchError(403, "FORBIDDEN", "You do not teach this class");
      }
    }

    const sourceType: DocumentSourceType = input.sourceType === "textbook" ? "textbook" : "courseware";
    const mimeType = input.mimeType || "application/octet-stream";

    // Check if already registered by r2_key
    const existing = await db
      .prepare("SELECT * FROM textbook_documents WHERE r2_key = ? LIMIT 1")
      .bind(r2Key)
      .first<DocumentRow>();
    const docId = existing ? existing.id : `doc_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;

    let parseStatus: DocumentParseStatus = "pending";
    let pageCount = Math.max(0, Number(input.pageCount) || 0);
    let isScanned = false;
    let scannedPages: number[] = [];
    let outline: DocumentOutlineItem[] = input.preparsedOutline ?? [];
    let chunks: PreparsedChunkInput[] = [];
    let summaryText = input.preparsedSummary?.trim() || "";
    let wordCount = 0;
    let parseError: string | null = null;
    let fileSize = Math.max(0, Number(input.fileSize) || 0);

    if (Array.isArray(input.preparsedChunks) && input.preparsedChunks.length > 0) {
      // Browser-side pre-parsing (e.g., mammoth DOCX or fflate PPTX)
      chunks = input.preparsedChunks
        .map((c, idx) => ({
          pageNumber: c.pageNumber && c.pageNumber > 0 ? c.pageNumber : idx + 1,
          heading: (c.heading || "").trim().slice(0, 160),
          content: (c.content || "").trim(),
          notesText: (c.notesText || "").trim(),
        }))
        .filter((c) => c.content.length > 0 || c.notesText.length > 0);
      pageCount = Math.max(pageCount, chunks.length);
      wordCount = chunks.reduce((sum, c) => sum + countWords(`${c.content} ${c.notesText}`), 0);
      if (!summaryText) summaryText = buildSummaryFromChunks(chunks);
      if (outline.length === 0) {
        outline = chunks.slice(0, 100).map((c, i) => ({
          title: c.heading || `第 ${c.pageNumber ?? i + 1} 节`,
          pageNumber: c.pageNumber ?? i + 1,
          level: 0,
        }));
      }
      parseStatus = "ready";
    } else {
      // Edge fallback parsing in Cloudflare Workers
      const stored = await this.storage.get(r2Key);
      if (!stored) {
        parseStatus = "failed";
        parseError = "未在存储桶中找到原始文件，请重新上传。";
      } else {
        fileSize = fileSize || stored.body.byteLength;
        try {
          const parsed = await parseDocumentBytes(stored.body, filename, mimeType, options);
          pageCount = parsed.pageCount;
          isScanned = parsed.isScanned;
          scannedPages = parsed.scannedPages;
          outline = parsed.outline;
          chunks = parsed.chunks;
          summaryText = parsed.summaryText;
          wordCount = parsed.wordCount;
          parseError = parsed.warning ?? null;
          parseStatus = isScanned && wordCount < 30 ? "needs_ocr" : "ready";
        } catch (err) {
          parseStatus = "failed";
          parseError = err instanceof Error ? err.message : "文档解析失败";
        }
      }
    }

    const now = new Date().toISOString();
    if (existing) {
      await db
        .prepare(
          `UPDATE textbook_documents
           SET class_id = COALESCE(?, class_id),
               textbook_id = COALESCE(?, textbook_id),
               chapter_id = COALESCE(?, chapter_id),
               source_type = ?,
               file_size = ?,
               parse_status = ?,
               page_count = ?,
               is_scanned = ?,
               scanned_pages_json = ?,
               outline_json = ?,
               summary_text = ?,
               word_count = ?,
               parse_error = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .bind(
          input.classId ?? null,
          input.textbookId ?? null,
          input.chapterId ?? null,
          sourceType,
          fileSize,
          parseStatus,
          pageCount,
          isScanned ? 1 : 0,
          JSON.stringify(scannedPages),
          JSON.stringify(outline),
          summaryText,
          wordCount,
          parseError,
          now,
          docId,
        )
        .run();

      await db.prepare("DELETE FROM textbook_document_chunks WHERE document_id = ?").bind(docId).run();
    } else {
      await db
        .prepare(
          `INSERT INTO textbook_documents (
             id, school_id, uploader_user_id, class_id, textbook_id, chapter_id,
             r2_key, filename, mime_type, file_size, source_type, parse_status,
             page_count, is_scanned, scanned_pages_json, outline_json,
             summary_text, word_count, parse_error, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          docId,
          user.schoolId,
          user.id,
          input.classId ?? null,
          input.textbookId ?? null,
          input.chapterId ?? null,
          r2Key,
          filename,
          mimeType,
          fileSize,
          sourceType,
          parseStatus,
          pageCount,
          isScanned ? 1 : 0,
          JSON.stringify(scannedPages),
          JSON.stringify(outline),
          summaryText,
          wordCount,
          parseError,
          now,
          now,
        )
        .run();
    }

    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      const chunkId = `chk_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
      await db
        .prepare(
          `INSERT INTO textbook_document_chunks (
             id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        )
        .bind(
          chunkId,
          docId,
          i,
          c.pageNumber ?? i + 1,
          input.chapterId ?? null,
          c.heading ?? "",
          c.content ?? "",
          c.notesText ?? "",
          now,
        )
        .run();
    }

    return this.getDocumentDetail(user, docId);
  }

  async listDocuments(
    user: AuthUser,
    filters: {
      textbookId?: string;
      chapterId?: string;
      sourceType?: DocumentSourceType;
      r2Keys?: string[];
    } = {},
  ): Promise<TextbookDocumentItem[]> {
    const db = this.requireDb();
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (user.role !== "admin") {
      clauses.push("school_id = ?");
      params.push(user.schoolId);
    }
    if (filters.textbookId?.trim()) {
      clauses.push("textbook_id = ?");
      params.push(filters.textbookId.trim());
    }
    if (filters.chapterId?.trim()) {
      clauses.push("chapter_id = ?");
      params.push(filters.chapterId.trim());
    }
    if (filters.sourceType) {
      clauses.push("source_type = ?");
      params.push(filters.sourceType);
    }
    if (filters.r2Keys && filters.r2Keys.length > 0) {
      const placeholders = filters.r2Keys.map(() => "?").join(", ");
      clauses.push(`r2_key IN (${placeholders})`);
      params.push(...filters.r2Keys);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = await db
      .prepare(`SELECT * FROM textbook_documents ${whereSql} ORDER BY updated_at DESC LIMIT 100`)
      .bind(...params)
      .all<DocumentRow>();

    const accessible: TextbookDocumentItem[] = [];
    for (const row of rows.results ?? []) {
      if (await this.canUserAccessDocument(user, row)) {
        accessible.push(mapDocumentRow(row));
      }
    }
    return accessible;
  }

  async getDocumentDetail(user: AuthUser, documentId: string): Promise<TextbookDocumentDetailResponse> {
    const db = this.requireDb();
    const row = await db
      .prepare("SELECT * FROM textbook_documents WHERE id = ? LIMIT 1")
      .bind(documentId)
      .first<DocumentRow>();
    if (!row) {
      throw new WorkbenchError(404, "NOT_FOUND", "Document not found");
    }
    if (!(await this.canUserAccessDocument(user, row))) {
      throw new WorkbenchError(403, "FORBIDDEN", "Not authorized to access this document");
    }

    const [chunkRows, annotationRows] = await Promise.all([
      db
        .prepare(
          "SELECT * FROM textbook_document_chunks WHERE document_id = ? ORDER BY chunk_index ASC",
        )
        .bind(documentId)
        .all<ChunkRow>(),
      db
        .prepare(
          `SELECT a.*, u.display_name AS author_name
           FROM textbook_annotations a
           LEFT JOIN users u ON u.id = a.user_id
           WHERE a.document_id = ? AND (a.user_id = ? OR a.school_id = ?)
           ORDER BY a.page_number ASC, a.created_at DESC`,
        )
        .bind(documentId, user.id, user.schoolId)
        .all<AnnotationRow>(),
    ]);

    return {
      document: mapDocumentRow(row),
      chunks: (chunkRows.results ?? []).map(mapChunkRow),
      annotations: (annotationRows.results ?? []).map(mapAnnotationRow),
    };
  }

  async deleteDocument(user: AuthUser, documentId: string): Promise<void> {
    const db = this.requireDb();
    const row = await db
      .prepare("SELECT * FROM textbook_documents WHERE id = ? LIMIT 1")
      .bind(documentId)
      .first<DocumentRow>();
    if (!row) {
      throw new WorkbenchError(404, "NOT_FOUND", "Document not found");
    }
    if (user.role !== "admin" && row.uploader_user_id !== user.id) {
      throw new WorkbenchError(403, "FORBIDDEN", "Only the uploader or admin can delete this document");
    }

    await db.prepare("DELETE FROM textbook_documents WHERE id = ?").bind(documentId).run();
  }

  async saveOcrPageText(
    user: AuthUser,
    documentId: string,
    pageNumber: number,
    ocrText: string,
  ): Promise<TextbookDocumentDetailResponse> {
    if (user.role !== "teacher" && user.role !== "admin") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only teachers or admins can save OCR results");
    }
    const db = this.requireDb();
    const row = await db
      .prepare("SELECT * FROM textbook_documents WHERE id = ? LIMIT 1")
      .bind(documentId)
      .first<DocumentRow>();
    if (!row) {
      throw new WorkbenchError(404, "NOT_FOUND", "Document not found");
    }
    if (!(await this.canUserAccessDocument(user, row))) {
      throw new WorkbenchError(403, "FORBIDDEN", "Not authorized to update this document");
    }

    const cleanedText = ocrText.trim();
    if (!cleanedText) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "OCR text is empty");
    }

    const safePage = Math.max(1, Math.floor(pageNumber));
    const now = new Date().toISOString();

    const existingChunk = await db
      .prepare(
        "SELECT id FROM textbook_document_chunks WHERE document_id = ? AND page_number = ? LIMIT 1",
      )
      .bind(documentId, safePage)
      .first<{ id: string }>();

    if (existingChunk) {
      await db
        .prepare(
          "UPDATE textbook_document_chunks SET content = ?, is_ocr = 1 WHERE id = ?",
        )
        .bind(cleanedText, existingChunk.id)
        .run();
    } else {
      const chunkId = `chk_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
      await db
        .prepare(
          `INSERT INTO textbook_document_chunks (
             id, document_id, chunk_index, page_number, chapter_id, heading, content, notes_text, is_ocr, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, '', 1, ?)`,
        )
        .bind(
          chunkId,
          documentId,
          safePage - 1,
          safePage,
          row.chapter_id ?? null,
          `第 ${safePage} 页（OCR 识别）`,
          cleanedText,
          now,
        )
        .run();
    }

    const allChunks = await db
      .prepare("SELECT * FROM textbook_document_chunks WHERE document_id = ? ORDER BY page_number ASC")
      .bind(documentId)
      .all<ChunkRow>();

    const mappedChunks: PreparsedChunkInput[] = (allChunks.results ?? []).map((c) => ({
      pageNumber: c.page_number,
      heading: c.heading,
      content: c.content,
      notesText: c.notes_text,
    }));

    const totalWords = mappedChunks.reduce(
      (sum, c) => sum + countWords(`${c.content} ${c.notesText ?? ""}`),
      0,
    );
    const summaryText = buildSummaryFromChunks(mappedChunks);
    const prevScanned = safeParseJson<number[]>(row.scanned_pages_json, []);
    const remainingScanned = prevScanned.filter((p) => p !== safePage);
    const nextStatus: DocumentParseStatus =
      remainingScanned.length === 0 || totalWords >= 30 ? "ready" : "needs_ocr";

    await db
      .prepare(
        `UPDATE textbook_documents
         SET parse_status = ?,
             scanned_pages_json = ?,
             summary_text = ?,
             word_count = ?,
             parse_error = NULL,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        nextStatus,
        JSON.stringify(remainingScanned),
        summaryText,
        totalWords,
        now,
        documentId,
      )
      .run();

    return this.getDocumentDetail(user, documentId);
  }

  async createAnnotation(
    user: AuthUser,
    documentId: string,
    input: CreateDocumentAnnotationRequest,
  ): Promise<TextbookAnnotationItem> {
    const db = this.requireDb();
    const doc = await db
      .prepare("SELECT * FROM textbook_documents WHERE id = ? LIMIT 1")
      .bind(documentId)
      .first<DocumentRow>();
    if (!doc) {
      throw new WorkbenchError(404, "NOT_FOUND", "Document not found");
    }
    if (!(await this.canUserAccessDocument(user, doc))) {
      throw new WorkbenchError(403, "FORBIDDEN", "Not authorized to annotate this document");
    }

    const noteContent = input.noteContent?.trim() ?? "";
    const highlightText = input.highlightText?.trim() ?? "";
    if (!noteContent && !highlightText) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "noteContent or highlightText is required");
    }

    const validColors: AnnotationColor[] = ["yellow", "green", "blue", "pink"];
    const color: AnnotationColor = validColors.includes(input.color as AnnotationColor)
      ? (input.color as AnnotationColor)
      : "yellow";
    const pageNumber = Math.max(1, Math.floor(Number(input.pageNumber) || 1));
    const id = `ann_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const now = new Date().toISOString();

    await db
      .prepare(
        `INSERT INTO textbook_annotations (
           id, document_id, school_id, user_id, page_number, highlight_text, note_content, color, rect_json, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        documentId,
        user.schoolId,
        user.id,
        pageNumber,
        highlightText.slice(0, 600),
        noteContent.slice(0, 2000),
        color,
        input.rect ? JSON.stringify(input.rect) : null,
        now,
        now,
      )
      .run();

    return {
      id,
      documentId,
      schoolId: user.schoolId,
      userId: user.id,
      authorName: user.displayName,
      pageNumber,
      highlightText: highlightText.slice(0, 600),
      noteContent: noteContent.slice(0, 2000),
      color,
      rect: input.rect ?? null,
      createdAt: now,
      updatedAt: now,
    };
  }

  async deleteAnnotation(user: AuthUser, documentId: string, annotationId: string): Promise<void> {
    const db = this.requireDb();
    const row = await db
      .prepare("SELECT * FROM textbook_annotations WHERE id = ? AND document_id = ? LIMIT 1")
      .bind(annotationId, documentId)
      .first<AnnotationRow>();
    if (!row) {
      throw new WorkbenchError(404, "NOT_FOUND", "Annotation not found");
    }
    if (user.role !== "admin" && row.user_id !== user.id) {
      throw new WorkbenchError(403, "FORBIDDEN", "Only the author or admin can delete this annotation");
    }
    await db.prepare("DELETE FROM textbook_annotations WHERE id = ?").bind(annotationId).run();
  }

  /**
   * Builds a token-budgeted courseware/textbook context string for AI lesson prep and assignment generation.
   * Automatically backfills historical R2 keys on demand if not yet parsed in D1.
   */
  async buildCoursewareContextForAI(
    user: AuthUser,
    params: {
      attachmentKeys?: string[];
      textbookId?: string | null;
      chapterId?: string | null;
      maxChars?: number;
    },
  ): Promise<{ contextText: string; includedDocs: Array<{ id: string; filename: string; wordCount: number }> }> {
    if (!this.db) {
      return { contextText: "", includedDocs: [] };
    }

    const maxChars = Math.min(10000, Math.max(500, params.maxChars ?? 6000));
    const keys = Array.from(new Set((params.attachmentKeys ?? []).map((k) => k.trim()).filter(Boolean)));
    const docRows: DocumentRow[] = [];

    // 1. Resolve explicit attachmentKeys (with on-demand backfill for historical R2 objects)
    for (const key of keys) {
      let row = await this.db
        .prepare("SELECT * FROM textbook_documents WHERE r2_key = ? LIMIT 1")
        .bind(key)
        .first<DocumentRow>();

      if (!row && (user.role === "teacher" || user.role === "admin")) {
        const stored = await this.storage.get(key);
        if (stored) {
          try {
            const detail = await this.registerAndParseDocument(user, {
              r2Key: key,
              filename: stored.filename,
              mimeType: stored.contentType,
              fileSize: stored.body.byteLength,
              sourceType: "courseware",
              textbookId: params.textbookId ?? null,
              chapterId: params.chapterId ?? null,
            });
            row = await this.db
              .prepare("SELECT * FROM textbook_documents WHERE id = ? LIMIT 1")
              .bind(detail.document.id)
              .first<DocumentRow>();
          } catch {
            // Skip unparseable historical files gracefully
          }
        }
      }

      if (row && (await this.canUserAccessDocument(user, row))) {
        docRows.push(row);
      }
    }

    // 2. Also include BYOD textbook docs linked to the selected textbook/chapter
    if (params.textbookId || params.chapterId) {
      const tbRows = await this.db
        .prepare(
          `SELECT * FROM textbook_documents
           WHERE school_id = ?
             AND parse_status = 'ready'
             AND ((? IS NOT NULL AND chapter_id = ?) OR (? IS NOT NULL AND textbook_id = ?))
           ORDER BY updated_at DESC
           LIMIT 3`,
        )
        .bind(
          user.schoolId,
          params.chapterId ?? null,
          params.chapterId ?? null,
          params.textbookId ?? null,
          params.textbookId ?? null,
        )
        .all<DocumentRow>();

      for (const row of tbRows.results ?? []) {
        if (!docRows.some((d) => d.id === row.id) && (await this.canUserAccessDocument(user, row))) {
          docRows.push(row);
        }
      }
    }

    if (docRows.length === 0) {
      return { contextText: "", includedDocs: [] };
    }

    const parts: string[] = [];
    const includedDocs: Array<{ id: string; filename: string; wordCount: number }> = [];
    let usedChars = 0;

    for (const doc of docRows) {
      if (usedChars >= maxChars) break;
      const chunks = await this.db
        .prepare(
          "SELECT * FROM textbook_document_chunks WHERE document_id = ? ORDER BY chunk_index ASC LIMIT 40",
        )
        .bind(doc.id)
        .all<ChunkRow>();

      const docLines: string[] = [`[课件/讲义: ${doc.filename}]`];
      for (const ch of chunks.results ?? []) {
        const piece = [
          ch.heading ? `## ${ch.heading}` : "",
          ch.content,
          ch.notes_text ? `[教师讲稿备注] ${ch.notes_text}` : "",
        ]
          .filter(Boolean)
          .join("\n");
        if (!piece) continue;
        const remaining = maxChars - usedChars;
        if (remaining <= 80) break;
        const clipped = piece.length > remaining ? `${piece.slice(0, remaining)}…` : piece;
        docLines.push(clipped);
        usedChars += clipped.length;
      }

      if (docLines.length > 1) {
        parts.push(docLines.join("\n"));
        includedDocs.push({
          id: doc.id,
          filename: doc.filename,
          wordCount: Number(doc.word_count) || 0,
        });
      }
    }

    return {
      contextText: parts.join("\n\n---\n\n"),
      includedDocs,
    };
  }
}
