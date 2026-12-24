import type {
  AuthUser,
  ChapterProgressStatus,
  ClassTextbookBindingItem,
  CurriculumRegionItem,
  K12Stage,
  SchoolSystem,
  StudentChapterProgressItem,
  TextbookCatalogFacets,
  TextbookChapterNode,
  TextbookContextSummary,
  TextbookDetailResponse,
  TextbookProgressResponse,
  TextbookSummary,
  UpdateChapterProgressRequest,
  UpsertClassTextbookBindingRequest,
} from "../../shared/types";
import { AuthService } from "../auth/service";
import { WorkbenchError } from "./teacher-workbench";

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface TextbookSearchFilters {
  region?: string;
  stage?: string;
  schoolSystem?: string;
  grade?: number;
  semester?: string;
  subject?: string;
  publisher?: string;
  q?: string;
}

export class TextbookCurriculumService {
  private readonly db?: D1Database;
  private readonly authService: AuthService;

  constructor(db?: D1Database) {
    this.db = db;
    this.authService = new AuthService(db);
  }

  private requireDb(): D1Database {
    if (!this.db) {
      throw new WorkbenchError(503, "DB_UNAVAILABLE", "Database binding is not available");
    }
    return this.db;
  }

  async listRegions(): Promise<CurriculumRegionItem[]> {
    const db = this.requireDb();
    const rows = await db
      .prepare(
        `SELECT r.code, r.name_zh, r.name_en, r.default_school_system,
                r.stage_note_zh, r.stage_note_en, r.description_zh, r.description_en,
                COUNT(DISTINCT t.id) AS textbook_count,
                COUNT(DISTINCT t.subject_code) AS subject_count
         FROM curriculum_regions r
         LEFT JOIN textbooks t ON t.region_code = r.code
         GROUP BY r.code
         ORDER BY r.sort_order ASC, r.code ASC`,
      )
      .all<RegionRow>();

    return (rows.results ?? []).map((r) => ({
      code: r.code,
      nameZh: r.name_zh,
      nameEn: r.name_en,
      defaultSchoolSystem: r.default_school_system,
      stageNoteZh: r.stage_note_zh,
      stageNoteEn: r.stage_note_en,
      descriptionZh: r.description_zh,
      descriptionEn: r.description_en,
      textbookCount: Number(r.textbook_count) || 0,
      subjectCount: Number(r.subject_count) || 0,
    }));
  }

  async listTextbooks(filters: TextbookSearchFilters = {}): Promise<TextbookSummary[]> {
    const db = this.requireDb();
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters.region?.trim()) {
      clauses.push("t.region_code = ?");
      params.push(filters.region.trim().toLowerCase());
    }
    if (filters.stage && ["elementary", "middle", "high"].includes(filters.stage)) {
      clauses.push("t.stage = ?");
      params.push(filters.stage);
    }
    if (filters.schoolSystem && ["6-3", "5-4", "unified"].includes(filters.schoolSystem)) {
      clauses.push("t.school_system = ?");
      params.push(filters.schoolSystem);
    }
    if (filters.grade && Number.isFinite(filters.grade) && filters.grade >= 1 && filters.grade <= 12) {
      clauses.push("t.grade_level = ?");
      params.push(Math.floor(filters.grade));
    }
    if (filters.semester?.trim()) {
      const semLike = `%${filters.semester.trim()}%`;
      clauses.push("(t.semester LIKE ? OR t.semester_en LIKE ?)");
      params.push(semLike, semLike);
    }
    if (filters.subject?.trim()) {
      const rawSub = filters.subject.trim();
      const lowerSub = rawSub.toLowerCase();
      const canonicalCode = lowerSub === "morality_law" ? "morality_politics" : lowerSub;
      const subLike = `%${rawSub}%`;
      clauses.push("(t.subject_code = ? OR t.subject_zh LIKE ? OR t.subject_en LIKE ?)");
      params.push(canonicalCode, subLike, subLike);
    }
    if (filters.publisher?.trim()) {
      const pubLike = `%${filters.publisher.trim()}%`;
      clauses.push("(t.publisher LIKE ? OR t.edition_name LIKE ?)");
      params.push(pubLike, pubLike);
    }
    if (filters.q?.trim()) {
      const qLike = `%${filters.q.trim()}%`;
      clauses.push(
        `(t.title_zh LIKE ? OR t.title_en LIKE ? OR t.edition_name LIKE ? OR t.publisher LIKE ? OR t.subject_zh LIKE ? OR t.subject_en LIKE ? OR t.curriculum_standard_zh LIKE ? OR EXISTS (
           SELECT 1 FROM textbook_chapters ch
           WHERE ch.textbook_id = t.id
             AND (ch.title_zh LIKE ? OR ch.title_en LIKE ? OR ch.key_points_json LIKE ?)
         ))`,
      );
      params.push(qLike, qLike, qLike, qLike, qLike, qLike, qLike, qLike, qLike, qLike);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = await db
      .prepare(
        `SELECT t.*, r.name_zh AS region_name_zh, r.name_en AS region_name_en,
                (SELECT COUNT(*) FROM textbook_chapters ch WHERE ch.textbook_id = t.id) AS chapter_count
         FROM textbooks t
         JOIN curriculum_regions r ON r.code = t.region_code
         ${whereSql}
         ORDER BY r.sort_order ASC, t.grade_level ASC, t.subject_code ASC, t.id ASC`,
      )
      .bind(...params)
      .all<TextbookRow>();

    return (rows.results ?? []).map(mapTextbookRow);
  }

  async getTextbookFacets(
    filters: Pick<TextbookSearchFilters, "region" | "stage" | "q"> = {},
  ): Promise<TextbookCatalogFacets> {
    const db = this.requireDb();
    const clauses: string[] = [];
    const params: unknown[] = [];

    if (filters.region?.trim()) {
      clauses.push("t.region_code = ?");
      params.push(filters.region.trim().toLowerCase());
    }
    if (filters.stage && ["elementary", "middle", "high"].includes(filters.stage)) {
      clauses.push("t.stage = ?");
      params.push(filters.stage);
    }
    if (filters.q?.trim()) {
      const qLike = `%${filters.q.trim()}%`;
      clauses.push(
        `(t.title_zh LIKE ? OR t.title_en LIKE ? OR t.edition_name LIKE ? OR t.publisher LIKE ? OR t.subject_zh LIKE ? OR t.subject_en LIKE ? OR t.curriculum_standard_zh LIKE ?)`,
      );
      params.push(qLike, qLike, qLike, qLike, qLike, qLike, qLike);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = await db
      .prepare(
        `SELECT t.subject_code, t.grade_level, t.school_system
         FROM textbooks t
         ${whereSql}`,
      )
      .bind(...params)
      .all<{ subject_code: string; grade_level: number; school_system: string }>();

    const bySubject: Record<string, number> = {};
    const byGrade: Record<string, number> = {};
    const bySchoolSystem: Record<string, number> = {};

    for (const r of rows.results ?? []) {
      bySubject[r.subject_code] = (bySubject[r.subject_code] ?? 0) + 1;
      const gKey = String(r.grade_level);
      byGrade[gKey] = (byGrade[gKey] ?? 0) + 1;
      bySchoolSystem[r.school_system] = (bySchoolSystem[r.school_system] ?? 0) + 1;
    }

    return { bySubject, byGrade, bySchoolSystem };
  }

  async getTextbookDetail(textbookId: string): Promise<TextbookDetailResponse> {
    const db = this.requireDb();
    const row = await db
      .prepare(
        `SELECT t.*, r.name_zh AS region_name_zh, r.name_en AS region_name_en,
                (SELECT COUNT(*) FROM textbook_chapters ch WHERE ch.textbook_id = t.id) AS chapter_count
         FROM textbooks t
         JOIN curriculum_regions r ON r.code = t.region_code
         WHERE t.id = ?
         LIMIT 1`,
      )
      .bind(textbookId)
      .first<TextbookRow>();

    if (!row) {
      throw new WorkbenchError(404, "NOT_FOUND", "Textbook not found");
    }

    const chapterRows = await db
      .prepare(
        `SELECT * FROM textbook_chapters
         WHERE textbook_id = ?
         ORDER BY CASE WHEN parent_id IS NULL THEN 0 ELSE 1 END, sort_order ASC, id ASC`,
      )
      .bind(textbookId)
      .all<ChapterRow>();

    const chapters = buildChapterTree(chapterRows.results ?? []);
    return {
      textbook: mapTextbookRow(row),
      chapters,
    };
  }

  async getTextbookChapterContext(
    textbookId?: string | null,
    chapterId?: string | null,
  ): Promise<TextbookContextSummary | null> {
    if (!textbookId && !chapterId) return null;
    const db = this.requireDb();

    let resolvedTextbookId = textbookId?.trim() || null;
    let chapterRow: ChapterRow | null = null;

    if (chapterId?.trim()) {
      chapterRow = await db
        .prepare("SELECT * FROM textbook_chapters WHERE id = ? LIMIT 1")
        .bind(chapterId.trim())
        .first<ChapterRow>();
      if (chapterRow && !resolvedTextbookId) {
        resolvedTextbookId = chapterRow.textbook_id;
      }
    }

    if (!resolvedTextbookId) return null;

    const tbRow = await db
      .prepare(
        `SELECT t.*, r.name_zh AS region_name_zh, r.name_en AS region_name_en,
                (SELECT COUNT(*) FROM textbook_chapters ch WHERE ch.textbook_id = t.id) AS chapter_count
         FROM textbooks t
         JOIN curriculum_regions r ON r.code = t.region_code
         WHERE t.id = ?
         LIMIT 1`,
      )
      .bind(resolvedTextbookId)
      .first<TextbookRow>();

    if (!tbRow) return null;

    return {
      textbookId: tbRow.id,
      regionCode: tbRow.region_code,
      regionNameZh: tbRow.region_name_zh,
      regionNameEn: tbRow.region_name_en,
      schoolSystem: tbRow.school_system,
      stage: tbRow.stage,
      gradeLevel: tbRow.grade_level,
      semester: tbRow.semester,
      subjectCode: tbRow.subject_code,
      subjectZh: tbRow.subject_zh,
      subjectEn: tbRow.subject_en,
      titleZh: tbRow.title_zh,
      titleEn: tbRow.title_en,
      editionName: tbRow.edition_name,
      publisher: tbRow.publisher,
      revisionYear: tbRow.revision_year,
      curriculumStandardZh: tbRow.curriculum_standard_zh,
      curriculumStandardEn: tbRow.curriculum_standard_en,
      ...(chapterRow
        ? {
            chapterId: chapterRow.id,
            chapterCode: chapterRow.code,
            chapterTitleZh: chapterRow.title_zh,
            chapterTitleEn: chapterRow.title_en,
            learningObjectives: chapterRow.learning_objectives,
            keyPoints: safeParseJson<string[]>(chapterRow.key_points_json, []),
            chapterCurriculumStandard: chapterRow.curriculum_standard,
          }
        : {}),
    };
  }

  async listBindings(
    user: AuthUser,
    opts?: { classId?: string; studentId?: string },
  ): Promise<ClassTextbookBindingItem[]> {
    const db = this.requireDb();
    let allowedClassIds: string[] = [];

    if (user.role === "admin") {
      if (opts?.classId) {
        const cls = await db
          .prepare("SELECT id FROM grades_classes WHERE id = ? AND school_id = ? LIMIT 1")
          .bind(opts.classId, user.schoolId)
          .first<{ id: string }>();
        if (!cls) {
          throw new WorkbenchError(404, "CLASS_NOT_FOUND", "Class not found");
        }
        allowedClassIds = [cls.id];
      } else {
        const rows = await db
          .prepare("SELECT id FROM grades_classes WHERE school_id = ?")
          .bind(user.schoolId)
          .all<{ id: string }>();
        allowedClassIds = (rows.results ?? []).map((r) => r.id);
      }
    } else if (user.role === "teacher") {
      if (opts?.classId) {
        const owns = await this.authService.isTeacherOfClass(user, opts.classId);
        if (!owns) {
          throw new WorkbenchError(403, "FORBIDDEN", "You do not manage this class");
        }
        allowedClassIds = [opts.classId];
      } else {
        const classes = await this.authService.listClassesForUser(user);
        allowedClassIds = classes.map((c) => c.id);
      }
    } else if (user.role === "student") {
      const enrolledRows = await db
        .prepare("SELECT class_id FROM class_enrollments WHERE student_user_id = ?")
        .bind(user.id)
        .all<{ class_id: string }>();
      const enrolledIds = (enrolledRows.results ?? []).map((r) => r.class_id);
      if (opts?.classId) {
        if (!enrolledIds.includes(opts.classId)) {
          throw new WorkbenchError(403, "FORBIDDEN", "You are not enrolled in this class");
        }
        allowedClassIds = [opts.classId];
      } else {
        allowedClassIds = enrolledIds;
      }
    } else if (user.role === "parent") {
      let targetStudentIds: string[] = [];
      if (opts?.studentId) {
        const linked = await this.authService.isParentLinkedToStudent(user.id, opts.studentId);
        if (!linked) {
          throw new WorkbenchError(403, "FORBIDDEN", "You are not linked to this student");
        }
        targetStudentIds = [opts.studentId];
      } else {
        const linkedRows = await db
          .prepare("SELECT student_user_id FROM parent_student_links WHERE parent_user_id = ?")
          .bind(user.id)
          .all<{ student_user_id: string }>();
        targetStudentIds = (linkedRows.results ?? []).map((r) => r.student_user_id);
      }

      if (targetStudentIds.length === 0) return [];
      const studentPlaceholders = targetStudentIds.map(() => "?").join(", ");
      const enrolledRows = await db
        .prepare(
          `SELECT DISTINCT class_id FROM class_enrollments WHERE student_user_id IN (${studentPlaceholders})`,
        )
        .bind(...targetStudentIds)
        .all<{ class_id: string }>();
      const childClassIds = (enrolledRows.results ?? []).map((r) => r.class_id);

      if (opts?.classId) {
        if (!childClassIds.includes(opts.classId)) {
          throw new WorkbenchError(
            403,
            "FORBIDDEN",
            "You are not authorized to view textbooks for this class",
          );
        }
        allowedClassIds = [opts.classId];
      } else {
        allowedClassIds = childClassIds;
      }
    }

    if (allowedClassIds.length === 0) return [];
    const placeholders = allowedClassIds.map(() => "?").join(", ");
    const rows = await db
      .prepare(
        `SELECT ct.id AS binding_id, ct.class_id, ct.subject_code AS binding_subject_code,
                ct.subject_zh AS binding_subject_zh, ct.textbook_id, ct.note AS binding_note,
                ct.updated_at AS binding_updated_at,
                gc.class_name, gc.class_name_en, gc.grade_level AS class_grade_level, gc.stage AS class_stage,
                t.*, r.name_zh AS region_name_zh, r.name_en AS region_name_en,
                (SELECT COUNT(*) FROM textbook_chapters ch WHERE ch.textbook_id = t.id) AS chapter_count
         FROM class_textbooks ct
         JOIN grades_classes gc ON gc.id = ct.class_id
         JOIN textbooks t ON t.id = ct.textbook_id
         JOIN curriculum_regions r ON r.code = t.region_code
         WHERE ct.class_id IN (${placeholders})
         ORDER BY gc.grade_level ASC, ct.subject_code ASC, ct.updated_at DESC`,
      )
      .bind(...allowedClassIds)
      .all<ClassBindingRow>();

    return (rows.results ?? []).map(mapClassBindingRow);
  }

  async upsertBinding(
    user: AuthUser,
    input: UpsertClassTextbookBindingRequest,
  ): Promise<ClassTextbookBindingItem> {
    if (user.role !== "teacher" && user.role !== "admin") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only teachers can bind textbooks to classes");
    }

    const classId = input.classId?.trim();
    const textbookId = input.textbookId?.trim();
    if (!classId || !textbookId) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "classId and textbookId are required");
    }

    const owns = await this.authService.isTeacherOfClass(user, classId);
    if (!owns) {
      throw new WorkbenchError(403, "FORBIDDEN", "You do not manage this class");
    }

    const db = this.requireDb();
    const tb = await db
      .prepare("SELECT id, subject_code, subject_zh FROM textbooks WHERE id = ? LIMIT 1")
      .bind(textbookId)
      .first<{ id: string; subject_code: string; subject_zh: string }>();

    if (!tb) {
      throw new WorkbenchError(404, "NOT_FOUND", "Textbook not found");
    }

    const subjectCode = input.subjectCode?.trim().toLowerCase() || tb.subject_code;
    const id = `ctb_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    await db
      .prepare(
        `INSERT INTO class_textbooks (
          id, school_id, class_id, subject_code, subject_zh, textbook_id, bound_by_user_id, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(class_id, subject_code) DO UPDATE SET
          subject_zh = excluded.subject_zh,
          textbook_id = excluded.textbook_id,
          bound_by_user_id = excluded.bound_by_user_id,
          note = excluded.note,
          updated_at = excluded.updated_at`,
      )
      .bind(
        id,
        user.schoolId,
        classId,
        subjectCode,
        tb.subject_zh,
        tb.id,
        user.id,
        input.note?.trim() ?? "",
        now,
        now,
      )
      .run();

    const row = await db
      .prepare(
        `SELECT ct.id AS binding_id, ct.class_id, ct.subject_code AS binding_subject_code,
                ct.subject_zh AS binding_subject_zh, ct.textbook_id, ct.note AS binding_note,
                ct.updated_at AS binding_updated_at,
                gc.class_name, gc.class_name_en, gc.grade_level AS class_grade_level, gc.stage AS class_stage,
                t.*, r.name_zh AS region_name_zh, r.name_en AS region_name_en,
                (SELECT COUNT(*) FROM textbook_chapters ch WHERE ch.textbook_id = t.id) AS chapter_count
         FROM class_textbooks ct
         JOIN grades_classes gc ON gc.id = ct.class_id
         JOIN textbooks t ON t.id = ct.textbook_id
         JOIN curriculum_regions r ON r.code = t.region_code
         WHERE ct.class_id = ? AND ct.subject_code = ?
         LIMIT 1`,
      )
      .bind(classId, subjectCode)
      .first<ClassBindingRow>();

    if (!row) {
      throw new WorkbenchError(500, "INTERNAL_ERROR", "Failed to save textbook binding");
    }
    return mapClassBindingRow(row);
  }

  async deleteBinding(user: AuthUser, bindingId: string): Promise<void> {
    if (user.role !== "teacher" && user.role !== "admin") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only teachers can unbind class textbooks");
    }

    const db = this.requireDb();
    const existing = await db
      .prepare("SELECT id, class_id FROM class_textbooks WHERE id = ? LIMIT 1")
      .bind(bindingId)
      .first<{ id: string; class_id: string }>();

    if (!existing) {
      throw new WorkbenchError(404, "NOT_FOUND", "Class textbook binding not found");
    }

    const owns = await this.authService.isTeacherOfClass(user, existing.class_id);
    if (!owns) {
      throw new WorkbenchError(403, "FORBIDDEN", "You do not manage this class");
    }

    await db.prepare("DELETE FROM class_textbooks WHERE id = ?").bind(bindingId).run();
  }

  // ==================== Student Textbook Progress, Bookmarks & Badge Aggregation ====================

  async getStudentTextbookProgress(
    student: AuthUser,
    textbookId: string,
  ): Promise<TextbookProgressResponse> {
    if (student.role !== "student") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only students can view textbook chapter progress");
    }
    const db = this.requireDb();
    const book = await db
      .prepare("SELECT id FROM textbooks WHERE id = ? LIMIT 1")
      .bind(textbookId)
      .first<{ id: string }>();
    if (!book) {
      throw new WorkbenchError(404, "NOT_FOUND", "Textbook not found");
    }

    const chapterRows = await db
      .prepare("SELECT id FROM textbook_chapters WHERE textbook_id = ?")
      .bind(textbookId)
      .all<{ id: string }>();
    const allChapterIds = (chapterRows.results ?? []).map((r) => r.id);

    // Single aggregated query for progress & bookmarks
    const progressRows = await db
      .prepare(
        `SELECT chapter_id, status, is_bookmarked, updated_at
         FROM student_chapter_progress
         WHERE student_user_id = ? AND textbook_id = ? AND school_id = ?`,
      )
      .bind(student.id, textbookId, student.schoolId)
      .all<{
        chapter_id: string;
        status: ChapterProgressStatus;
        is_bookmarked: number;
        updated_at: string;
      }>();

    // Single grouped query for per-chapter student mistake counts (no N+1)
    const mistakeCountRows = await db
      .prepare(
        `SELECT chapter_id, COUNT(*) AS cnt
         FROM student_mistakes
         WHERE student_user_id = ? AND school_id = ? AND textbook_id = ? AND chapter_id IS NOT NULL
         GROUP BY chapter_id`,
      )
      .bind(student.id, student.schoolId, textbookId)
      .all<{ chapter_id: string; cnt: number }>();

    // Single grouped query for per-chapter published assignment counts in student's enrolled classes
    const nowIso = new Date().toISOString();
    const assignmentCountRows = await db
      .prepare(
        `SELECT a.chapter_id, COUNT(*) AS cnt
         FROM assignments a
         JOIN class_enrollments ce ON ce.class_id = a.class_id AND ce.student_user_id = ?
         WHERE a.textbook_id = ? AND a.chapter_id IS NOT NULL
           AND a.status != 'draft'
           AND (a.publish_at IS NULL OR a.publish_at <= ?)
         GROUP BY a.chapter_id`,
      )
      .bind(student.id, textbookId, nowIso)
      .all<{ chapter_id: string; cnt: number }>();

    const progressMap = new Map(
      (progressRows.results ?? []).map((r) => [r.chapter_id, r]),
    );
    const mistakeMap = new Map(
      (mistakeCountRows.results ?? []).map((r) => [r.chapter_id, Number(r.cnt) || 0]),
    );
    const assignmentMap = new Map(
      (assignmentCountRows.results ?? []).map((r) => [r.chapter_id, Number(r.cnt) || 0]),
    );

    const chapters: Record<string, StudentChapterProgressItem> = {};
    let masteredCount = 0;
    let inProgressCount = 0;
    let bookmarkedCount = 0;

    for (const chId of allChapterIds) {
      const p = progressMap.get(chId);
      const status: ChapterProgressStatus = p?.status ?? "not_started";
      const isBookmarked = Boolean(p?.is_bookmarked);
      if (status === "mastered") masteredCount += 1;
      if (status === "in_progress") inProgressCount += 1;
      if (isBookmarked) bookmarkedCount += 1;

      chapters[chId] = {
        chapterId: chId,
        status,
        isBookmarked,
        mistakeCount: mistakeMap.get(chId) ?? 0,
        assignmentCount: assignmentMap.get(chId) ?? 0,
        updatedAt: p?.updated_at ?? null,
      };
    }

    const totalChapters = allChapterIds.length;
    const completionPercent =
      totalChapters > 0 ? Math.round((masteredCount / totalChapters) * 100) : 0;

    return {
      textbookId,
      chapters,
      summary: {
        totalChapters,
        masteredCount,
        inProgressCount,
        bookmarkedCount,
        completionPercent,
      },
    };
  }

  async upsertStudentChapterProgress(
    student: AuthUser,
    textbookId: string,
    chapterId: string,
    input: UpdateChapterProgressRequest,
  ): Promise<StudentChapterProgressItem> {
    if (student.role !== "student") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only students can update textbook chapter progress");
    }
    const db = this.requireDb();
    const chapter = await db
      .prepare("SELECT id, textbook_id FROM textbook_chapters WHERE id = ? AND textbook_id = ? LIMIT 1")
      .bind(chapterId, textbookId)
      .first<{ id: string; textbook_id: string }>();

    if (!chapter) {
      throw new WorkbenchError(404, "NOT_FOUND", "Textbook chapter not found");
    }

    const existing = await db
      .prepare(
        `SELECT id, status, is_bookmarked
         FROM student_chapter_progress
         WHERE student_user_id = ? AND chapter_id = ?
         LIMIT 1`,
      )
      .bind(student.id, chapterId)
      .first<{ id: string; status: ChapterProgressStatus; is_bookmarked: number }>();

    const validStatuses: readonly ChapterProgressStatus[] = [
      "not_started",
      "in_progress",
      "mastered",
    ];
    const nextStatus: ChapterProgressStatus =
      input.status && validStatuses.includes(input.status)
        ? input.status
        : existing?.status ?? "not_started";
    const nextBookmarked =
      input.isBookmarked !== undefined
        ? input.isBookmarked
          ? 1
          : 0
        : (existing?.is_bookmarked ?? 0);

    const now = new Date().toISOString();
    const id = existing?.id ?? `scp_${crypto.randomUUID().slice(0, 10)}`;

    await db
      .prepare(
        `INSERT INTO student_chapter_progress (
          id, school_id, student_user_id, textbook_id, chapter_id, status, is_bookmarked, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(student_user_id, chapter_id) DO UPDATE SET
          status = excluded.status,
          is_bookmarked = excluded.is_bookmarked,
          updated_at = excluded.updated_at`,
      )
      .bind(id, student.schoolId, student.id, textbookId, chapterId, nextStatus, nextBookmarked, now)
      .run();

    const progress = await this.getStudentTextbookProgress(student, textbookId);
    return progress.chapters[chapterId] ?? {
      chapterId,
      status: nextStatus,
      isBookmarked: Boolean(nextBookmarked),
      mistakeCount: 0,
      assignmentCount: 0,
      updatedAt: now,
    };
  }
}

interface RegionRow {
  code: string;
  name_zh: string;
  name_en: string;
  default_school_system: string;
  stage_note_zh: string;
  stage_note_en: string;
  description_zh: string;
  description_en: string;
  textbook_count: number;
  subject_count: number;
}

interface TextbookRow {
  id: string;
  region_code: string;
  region_name_zh: string;
  region_name_en: string;
  stage: K12Stage;
  school_system: SchoolSystem;
  grade_level: number;
  semester: string;
  semester_en: string;
  subject_code: string;
  subject_zh: string;
  subject_en: string;
  title_zh: string;
  title_en: string;
  edition_name: string;
  publisher: string;
  revision_year: number;
  curriculum_standard_zh: string;
  curriculum_standard_en: string;
  chapter_count: number;
}

interface ChapterRow {
  id: string;
  textbook_id: string;
  parent_id: string | null;
  sort_order: number;
  node_type: "unit" | "section";
  code: string;
  title_zh: string;
  title_en: string;
  learning_objectives: string;
  key_points_json: string;
  curriculum_standard: string;
}

interface ClassBindingRow extends TextbookRow {
  binding_id: string;
  class_id: string;
  binding_subject_code: string;
  binding_subject_zh: string;
  textbook_id: string;
  binding_note: string;
  binding_updated_at: string;
  class_name: string;
  class_name_en: string;
  class_grade_level: number;
  class_stage: K12Stage;
}

function mapTextbookRow(row: TextbookRow): TextbookSummary {
  return {
    id: row.id,
    regionCode: row.region_code,
    regionNameZh: row.region_name_zh,
    regionNameEn: row.region_name_en,
    stage: row.stage,
    schoolSystem: row.school_system,
    gradeLevel: row.grade_level,
    semester: row.semester,
    semesterEn: row.semester_en,
    subjectCode: row.subject_code,
    subjectZh: row.subject_zh,
    subjectEn: row.subject_en,
    titleZh: row.title_zh,
    titleEn: row.title_en,
    editionName: row.edition_name,
    publisher: row.publisher,
    revisionYear: row.revision_year,
    curriculumStandardZh: row.curriculum_standard_zh,
    curriculumStandardEn: row.curriculum_standard_en,
    chapterCount: Number(row.chapter_count) || 0,
  };
}

function buildChapterTree(rows: ChapterRow[]): TextbookChapterNode[] {
  const map = new Map<string, TextbookChapterNode>();
  const roots: TextbookChapterNode[] = [];

  for (const r of rows) {
    map.set(r.id, {
      id: r.id,
      textbookId: r.textbook_id,
      parentId: r.parent_id ?? null,
      sortOrder: r.sort_order,
      nodeType: r.node_type,
      code: r.code,
      titleZh: r.title_zh,
      titleEn: r.title_en,
      learningObjectives: r.learning_objectives,
      keyPoints: safeParseJson<string[]>(r.key_points_json, []),
      curriculumStandard: r.curriculum_standard,
      children: [],
    });
  }

  for (const node of map.values()) {
    if (node.parentId && map.has(node.parentId)) {
      map.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  return roots;
}

function mapClassBindingRow(row: ClassBindingRow): ClassTextbookBindingItem {
  return {
    id: row.binding_id,
    classId: row.class_id,
    className: row.class_name,
    classNameEn: row.class_name_en,
    gradeLevel: row.class_grade_level,
    stage: row.class_stage,
    subjectCode: row.binding_subject_code,
    subjectZh: row.binding_subject_zh,
    textbookId: row.textbook_id,
    note: row.binding_note,
    updatedAt: row.binding_updated_at,
    textbook: mapTextbookRow(row),
  };
}
