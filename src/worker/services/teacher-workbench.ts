import type { ApiErrorCode } from "../../shared/error-codes";
import {
  clusterStudentScores,
  computeScoreDistribution,
  computeStudentZScore,
} from "../../shared/stats-engine";
import {
  detectBatchTimetableConflicts,
  detectTimetableSlotConflicts,
} from "../../shared/timetable-engine";
import type {
  AIGradeSuggestion,
  AnnouncementItem,
  AnnouncementReceiptItem,
  AnnouncementReceiptsResponse,
  AssignmentItem,
  AssignmentQuestion,
  AssignmentRubricItem,
  AttendanceItem,
  AuthUser,
  BatchImportClassStudentsResponse,
  BulkAttendanceEntry,
  ClassAttendanceResponse,
  ClassStudentSummary,
  CloneAssignmentRequest,
  CreateAssignmentRequest,
  CreateLessonPlanRequest,
  CreateTimetableSlotRequest,
  DayOfWeek,
  GradebookAssignmentSummary,
  GradebookResponse,
  GradebookStudentRow,
  GradebookWeakPoint,
  K12Stage,
  LeaveRequest,
  LeaveRequestStatus,
  LeaveType,
  LessonPlanExercise,
  LessonPlanFlowStep,
  LessonPlanItem,
  QuizAnswerItem,
  RemindAnnouncementUnreadResponse,
  RemindMissingSubmissionsResponse,
  ReviewLeaveRequestInput,
  ReviewLeaveRequestResponse,
  RubricScoreItem,
  SubmissionItem,
  SubmissionStatus,
  TimetableBulkSaveRequest,
  TimetableBulkSaveResponse,
  TimetableSlot,
  UpdateAnnouncementRequest,
  UpdateAssignmentRequest,
  UpdateLessonPlanRequest,
  UpdateTimetableSlotRequest,
} from "../../shared/types";
import { AuthService, inferStageFromGrade } from "../auth/service";

export class WorkbenchError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const VALID_DAYS: readonly DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const VALID_ATTENDANCE_STATUSES = ["present", "late", "absent", "excused"] as const;
const VALID_ASSIGNMENT_STATUSES = ["draft", "published", "closed"] as const;
const VALID_ASSIGNMENT_TYPES = ["homework", "quiz"] as const;

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function dayOrder(day: DayOfWeek): number {
  const idx = VALID_DAYS.indexOf(day);
  return idx === -1 ? 99 : idx;
}

export class TeacherWorkbenchService {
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

  async ensureTeacherOwnsClass(user: AuthUser, classId: string): Promise<void> {
    const owns = await this.authService.isTeacherOfClass(user, classId);
    if (!owns) {
      throw new WorkbenchError(403, "FORBIDDEN", "You do not manage this class");
    }
  }

  async canReadClass(user: AuthUser, classId: string): Promise<boolean> {
    if (user.role === "admin") return true;
    if (user.role === "teacher") {
      return this.authService.isTeacherOfClass(user, classId);
    }
    if (!this.db) return false;

    if (user.role === "student") {
      const enrolled = await this.db
        .prepare("SELECT id FROM class_enrollments WHERE class_id = ? AND student_user_id = ? LIMIT 1")
        .bind(classId, user.id)
        .first<{ id: string }>();
      return Boolean(enrolled);
    }

    if (user.role === "parent") {
      const linked = await this.db
        .prepare(
          `SELECT ce.id
           FROM parent_student_links psl
           JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
           WHERE psl.parent_user_id = ? AND ce.class_id = ?
           LIMIT 1`,
        )
        .bind(user.id, classId)
        .first<{ id: string }>();
      return Boolean(linked);
    }

    return false;
  }

  // ==================== Lesson Plans ====================

  async listLessonPlans(user: AuthUser, classId?: string): Promise<LessonPlanItem[]> {
    if (classId) {
      await this.ensureTeacherOwnsClass(user, classId);
    }
    const db = this.requireDb();

    const selectSql = `SELECT lp.*, tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en, ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en
       FROM lesson_plans lp
       LEFT JOIN textbooks tb ON tb.id = lp.textbook_id
       LEFT JOIN textbook_chapters ch ON ch.id = lp.chapter_id`;

    const query =
      user.role === "admin"
        ? classId
          ? db
              .prepare(`${selectSql} WHERE lp.school_id = ? AND lp.class_id = ? ORDER BY lp.updated_at DESC`)
              .bind(user.schoolId, classId)
          : db
              .prepare(`${selectSql} WHERE lp.school_id = ? ORDER BY lp.updated_at DESC`)
              .bind(user.schoolId)
        : classId
          ? db
              .prepare(`${selectSql} WHERE lp.teacher_user_id = ? AND lp.class_id = ? ORDER BY lp.updated_at DESC`)
              .bind(user.id, classId)
          : db
              .prepare(`${selectSql} WHERE lp.teacher_user_id = ? ORDER BY lp.updated_at DESC`)
              .bind(user.id);

    const rows = await query.all<LessonPlanRow>();
    return (rows.results ?? []).map(mapLessonPlanRow);
  }

  async createLessonPlan(user: AuthUser, input: CreateLessonPlanRequest): Promise<LessonPlanItem> {
    if (input.classId) {
      await this.ensureTeacherOwnsClass(user, input.classId);
    }
    const subject = input.subject?.trim();
    const topic = input.topic?.trim();
    if (!subject || !topic) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "subject and topic are required");
    }

    const gradeLevel = Math.min(12, Math.max(1, Number(input.gradeLevel) || 8));
    const stage: K12Stage = input.stage || inferStageFromGrade(gradeLevel);
    const durationMinutes = Math.min(240, Math.max(10, Number(input.durationMinutes) || 45));
    const id = `lp_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    const db = this.requireDb();
    await db
      .prepare(
        `INSERT INTO lesson_plans (
          id, school_id, class_id, teacher_user_id, stage, grade_level, subject, topic,
          duration_minutes, objectives_json, key_points_json, difficult_points_json,
          teaching_flow_json, differentiated_exercises_json, attachment_keys_json,
          notes, ai_provider, ai_model, textbook_id, chapter_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        user.schoolId,
        input.classId ?? null,
        user.id,
        stage,
        gradeLevel,
        subject,
        topic,
        durationMinutes,
        JSON.stringify(input.objectives ?? []),
        JSON.stringify(input.keyPoints ?? []),
        JSON.stringify(input.difficultPoints ?? []),
        JSON.stringify(input.teachingFlow ?? []),
        JSON.stringify(input.differentiatedExercises ?? []),
        JSON.stringify(input.attachmentKeys ?? []),
        input.notes?.trim() ?? "",
        input.aiProvider ?? null,
        input.aiModel ?? null,
        input.textbookId ?? null,
        input.chapterId ?? null,
        now,
        now,
      )
      .run();

    const created = await db
      .prepare(
        `SELECT lp.*, tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en, ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en
         FROM lesson_plans lp
         LEFT JOIN textbooks tb ON tb.id = lp.textbook_id
         LEFT JOIN textbook_chapters ch ON ch.id = lp.chapter_id
         WHERE lp.id = ? LIMIT 1`,
      )
      .bind(id)
      .first<LessonPlanRow>();
    if (!created) {
      throw new WorkbenchError(500, "INTERNAL_ERROR", "Failed to create lesson plan");
    }
    return mapLessonPlanRow(created);
  }

  async updateLessonPlan(
    user: AuthUser,
    id: string,
    input: UpdateLessonPlanRequest,
  ): Promise<LessonPlanItem> {
    const db = this.requireDb();
    const existing = await db
      .prepare("SELECT * FROM lesson_plans WHERE id = ? LIMIT 1")
      .bind(id)
      .first<LessonPlanRow>();

    if (!existing) {
      throw new WorkbenchError(404, "NOT_FOUND", "Lesson plan not found");
    }
    if (user.role !== "admin" && existing.teacher_user_id !== user.id) {
      throw new WorkbenchError(403, "FORBIDDEN", "You do not own this lesson plan");
    }
    if (input.classId) {
      await this.ensureTeacherOwnsClass(user, input.classId);
    }

    const gradeLevel =
      input.gradeLevel !== undefined
        ? Math.min(12, Math.max(1, Number(input.gradeLevel) || existing.grade_level))
        : existing.grade_level;
    const stage: K12Stage = input.stage ?? existing.stage;
    const subject = input.subject !== undefined ? input.subject.trim() : existing.subject;
    const topic = input.topic !== undefined ? input.topic.trim() : existing.topic;
    if (!subject || !topic) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "subject and topic cannot be empty");
    }
    const durationMinutes =
      input.durationMinutes !== undefined
        ? Math.min(240, Math.max(10, Number(input.durationMinutes) || existing.duration_minutes))
        : existing.duration_minutes;
    const now = new Date().toISOString();

    await db
      .prepare(
        `UPDATE lesson_plans SET
          class_id = ?, stage = ?, grade_level = ?, subject = ?, topic = ?,
          duration_minutes = ?, objectives_json = ?, key_points_json = ?,
          difficult_points_json = ?, teaching_flow_json = ?,
          differentiated_exercises_json = ?, attachment_keys_json = ?,
          notes = ?, textbook_id = ?, chapter_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        input.classId !== undefined ? input.classId : existing.class_id,
        stage,
        gradeLevel,
        subject,
        topic,
        durationMinutes,
        input.objectives !== undefined ? JSON.stringify(input.objectives) : existing.objectives_json,
        input.keyPoints !== undefined ? JSON.stringify(input.keyPoints) : existing.key_points_json,
        input.difficultPoints !== undefined
          ? JSON.stringify(input.difficultPoints)
          : existing.difficult_points_json,
        input.teachingFlow !== undefined
          ? JSON.stringify(input.teachingFlow)
          : existing.teaching_flow_json,
        input.differentiatedExercises !== undefined
          ? JSON.stringify(input.differentiatedExercises)
          : existing.differentiated_exercises_json,
        input.attachmentKeys !== undefined
          ? JSON.stringify(input.attachmentKeys)
          : existing.attachment_keys_json,
        input.notes !== undefined ? input.notes.trim() : existing.notes,
        input.textbookId !== undefined ? input.textbookId : existing.textbook_id ?? null,
        input.chapterId !== undefined ? input.chapterId : existing.chapter_id ?? null,
        now,
        id,
      )
      .run();

    const updated = await db
      .prepare(
        `SELECT lp.*, tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en, ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en
         FROM lesson_plans lp
         LEFT JOIN textbooks tb ON tb.id = lp.textbook_id
         LEFT JOIN textbook_chapters ch ON ch.id = lp.chapter_id
         WHERE lp.id = ? LIMIT 1`,
      )
      .bind(id)
      .first<LessonPlanRow>();
    return mapLessonPlanRow(updated!);
  }

  async deleteLessonPlan(user: AuthUser, id: string): Promise<void> {
    const db = this.requireDb();
    const existing = await db
      .prepare("SELECT id, teacher_user_id FROM lesson_plans WHERE id = ? LIMIT 1")
      .bind(id)
      .first<{ id: string; teacher_user_id: string }>();

    if (!existing) {
      throw new WorkbenchError(404, "NOT_FOUND", "Lesson plan not found");
    }
    if (user.role !== "admin" && existing.teacher_user_id !== user.id) {
      throw new WorkbenchError(403, "FORBIDDEN", "You do not own this lesson plan");
    }

    await db.prepare("DELETE FROM lesson_plans WHERE id = ?").bind(id).run();
  }

  // ==================== Assignments & Quizzes ====================

  private async resolveOrCreateCourseForClass(
    user: AuthUser,
    classId: string,
    requestedCourseId?: string,
  ): Promise<string> {
    const db = this.requireDb();
    if (requestedCourseId) {
      const course = await db
        .prepare("SELECT id FROM subjects_courses WHERE id = ? AND class_id = ? LIMIT 1")
        .bind(requestedCourseId, classId)
        .first<{ id: string }>();
      if (course) return course.id;
    }

    const existing = await db
      .prepare("SELECT id FROM subjects_courses WHERE class_id = ? ORDER BY created_at ASC LIMIT 1")
      .bind(classId)
      .first<{ id: string }>();
    if (existing) return existing.id;

    const cls = await db
      .prepare("SELECT id, school_id, stage, grade_level, class_name, class_name_en, subject FROM grades_classes WHERE id = ? LIMIT 1")
      .bind(classId)
      .first<{
        id: string;
        school_id: string;
        stage: K12Stage;
        grade_level: number;
        class_name: string;
        class_name_en: string;
        subject: string | null;
      }>();

    if (!cls) {
      throw new WorkbenchError(404, "CLASS_NOT_FOUND", "Class not found");
    }

    const courseId = `crs_${crypto.randomUUID().slice(0, 8)}`;
    const subjectLabel = cls.subject?.trim() || "综合课程";
    const subjectLabelEn = cls.subject?.trim() || "General Course";
    await db
      .prepare(
        `INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage, schedule_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]')`,
      )
      .bind(
        courseId,
        cls.school_id,
        cls.id,
        user.id,
        `G${cls.grade_level}-${courseId.slice(4, 8).toUpperCase()}`,
        `${cls.class_name} · ${subjectLabel}`,
        `${cls.class_name_en} · ${subjectLabelEn}`,
        cls.stage,
      )
      .run();

    return courseId;
  }

  async listClassAssignments(user: AuthUser, classId: string): Promise<AssignmentItem[]> {
    const allowed = await this.canReadClass(user, classId);
    if (!allowed) {
      throw new WorkbenchError(403, "FORBIDDEN", "Not authorized to view assignments for this class");
    }

    const db = this.requireDb();
    const isTeacherOrAdmin = user.role === "teacher" || user.role === "admin";
    const nowIso = new Date().toISOString();
    const statusFilter = isTeacherOrAdmin
      ? ""
      : "AND a.status != 'draft' AND (a.publish_at IS NULL OR a.publish_at <= ?)";

    const enrolledCountRow = await db
      .prepare("SELECT COUNT(DISTINCT student_user_id) AS cnt FROM class_enrollments WHERE class_id = ?")
      .bind(classId)
      .first<{ cnt: number }>();
    const totalStudents = enrolledCountRow?.cnt ?? 0;

    const stmt = db.prepare(
      `SELECT a.id, a.course_id, a.class_id, a.title_zh, a.title_en, a.description_zh, a.description_en,
              a.assignment_type, a.attachment_key, a.questions_json, a.rubric_json,
              a.due_at, a.publish_at, a.time_limit_minutes, a.max_score, a.status,
              a.textbook_id, a.chapter_id, a.knowledge_points_json,
              tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en, ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en,
              sc.name_zh AS course_name_zh, sc.name_en AS course_name_en,
              (SELECT COUNT(*) FROM submissions sub WHERE sub.assignment_id = a.id AND sub.status IN ('submitted', 'graded', 'late')) AS submitted_count
       FROM assignments a
       JOIN subjects_courses sc ON sc.id = a.course_id
       LEFT JOIN textbooks tb ON tb.id = a.textbook_id
       LEFT JOIN textbook_chapters ch ON ch.id = a.chapter_id
       WHERE a.class_id = ? ${statusFilter}
       ORDER BY a.created_at DESC`,
    );
    const rows = isTeacherOrAdmin
      ? await stmt.bind(classId).all<AssignmentRow>()
      : await stmt.bind(classId, nowIso).all<AssignmentRow>();

    return (rows.results ?? []).map((row) => ({
      id: row.id,
      courseId: row.course_id,
      classId: row.class_id,
      courseNameZh: row.course_name_zh,
      courseNameEn: row.course_name_en,
      titleZh: row.title_zh,
      titleEn: row.title_en,
      descriptionZh: row.description_zh,
      descriptionEn: row.description_en,
      assignmentType: row.assignment_type || "homework",
      attachmentKey: row.attachment_key ?? null,
      questions: safeParseJson<AssignmentQuestion[]>(row.questions_json, []),
      rubric: safeParseJson<AssignmentRubricItem[]>(row.rubric_json, []),
      dueAt: row.due_at,
      publishAt: row.publish_at ?? null,
      isScheduled: Boolean(row.status === "published" && row.publish_at && row.publish_at > nowIso),
      timeLimitMinutes: row.time_limit_minutes ?? null,
      maxScore: row.max_score,
      status: row.status,
      submittedCount: row.submitted_count,
      totalStudents: Math.max(totalStudents, row.submitted_count),
      textbookId: row.textbook_id ?? null,
      chapterId: row.chapter_id ?? null,
      textbookTitle: row.textbook_title ?? null,
      textbookTitleEn: row.textbook_title_en ?? null,
      chapterTitle: row.chapter_title ?? null,
      chapterTitleEn: row.chapter_title_en ?? null,
      knowledgePoints: safeParseJson<string[]>(row.knowledge_points_json, []),
    }));
  }

  private normalizePublishAt(
    publishAt: string | null | undefined,
    dueAt: string,
  ): string | null {
    if (publishAt === undefined || publishAt === null || publishAt === "") {
      return null;
    }
    const parsedPub = Date.parse(publishAt);
    if (Number.isNaN(parsedPub)) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "publishAt must be a valid ISO-8601 timestamp");
    }
    const parsedDue = Date.parse(dueAt);
    if (!Number.isNaN(parsedDue) && parsedPub > parsedDue) {
      throw new WorkbenchError(
        400,
        "VALIDATION_ERROR",
        "publishAt cannot be later than dueAt",
      );
    }
    return new Date(parsedPub).toISOString();
  }

  async createAssignment(
    user: AuthUser,
    classId: string,
    input: CreateAssignmentRequest,
  ): Promise<AssignmentItem> {
    const createdList = await this.createAssignmentForClasses(user, classId, input);
    return createdList[0];
  }

  private async getAssignmentsByIds(
    db: D1Database,
    assignmentIds: string[],
    nowIso: string,
  ): Promise<AssignmentItem[]> {
    if (assignmentIds.length === 0) return [];
    const uniqueIds = [...new Set(assignmentIds)];
    const idPlaceholders = uniqueIds.map(() => "?").join(", ");

    const rowsRes = await db
      .prepare(
        `SELECT a.id, a.course_id, a.class_id, a.title_zh, a.title_en, a.description_zh, a.description_en,
                a.assignment_type, a.attachment_key, a.questions_json, a.rubric_json,
                a.due_at, a.publish_at, a.time_limit_minutes, a.max_score, a.status,
                a.textbook_id, a.chapter_id, a.knowledge_points_json,
                tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en, ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en,
                sc.name_zh AS course_name_zh, sc.name_en AS course_name_en
         FROM assignments a
         JOIN subjects_courses sc ON sc.id = a.course_id
         LEFT JOIN textbooks tb ON tb.id = a.textbook_id
         LEFT JOIN textbook_chapters ch ON ch.id = a.chapter_id
         WHERE a.id IN (${idPlaceholders})`,
      )
      .bind(...uniqueIds)
      .all<Omit<AssignmentRow, "submitted_count">>();

    const rows = rowsRes.results ?? [];
    const classIds = [...new Set(rows.map((r) => r.class_id))];
    const enrolledByClass = new Map<string, number>();
    if (classIds.length > 0) {
      const classPlaceholders = classIds.map(() => "?").join(", ");
      const enrRes = await db
        .prepare(
          `SELECT class_id, COUNT(DISTINCT student_user_id) AS cnt
           FROM class_enrollments
           WHERE class_id IN (${classPlaceholders})
           GROUP BY class_id`,
        )
        .bind(...classIds)
        .all<{ class_id: string; cnt: number }>();
      for (const r of enrRes.results ?? []) {
        enrolledByClass.set(r.class_id, Number(r.cnt) || 0);
      }
    }

    const byId = new Map<string, AssignmentItem>();
    for (const row of rows) {
      const totalStudents = enrolledByClass.get(row.class_id) ?? 0;
      byId.set(row.id, {
        id: row.id,
        courseId: row.course_id,
        classId: row.class_id,
        courseNameZh: row.course_name_zh,
        courseNameEn: row.course_name_en,
        titleZh: row.title_zh,
        titleEn: row.title_en,
        descriptionZh: row.description_zh,
        descriptionEn: row.description_en,
        assignmentType: row.assignment_type || "homework",
        attachmentKey: row.attachment_key ?? null,
        questions: safeParseJson<AssignmentQuestion[]>(row.questions_json, []),
        rubric: safeParseJson<AssignmentRubricItem[]>(row.rubric_json, []),
        dueAt: row.due_at,
        publishAt: row.publish_at ?? null,
        isScheduled: Boolean(row.status === "published" && row.publish_at && row.publish_at > nowIso),
        timeLimitMinutes: row.time_limit_minutes ?? null,
        maxScore: row.max_score,
        status: row.status,
        submittedCount: 0,
        totalStudents,
        textbookId: row.textbook_id ?? null,
        chapterId: row.chapter_id ?? null,
        textbookTitle: row.textbook_title ?? null,
        textbookTitleEn: row.textbook_title_en ?? null,
        chapterTitle: row.chapter_title ?? null,
        chapterTitleEn: row.chapter_title_en ?? null,
        knowledgePoints: safeParseJson<string[]>(row.knowledge_points_json, []),
      });
    }

    const ordered: AssignmentItem[] = [];
    for (const id of assignmentIds) {
      const item = byId.get(id);
      if (item) ordered.push(item);
    }
    return ordered;
  }

  async createAssignmentForClasses(
    user: AuthUser,
    primaryClassId: string,
    input: CreateAssignmentRequest,
  ): Promise<AssignmentItem[]> {
    const allClassIds = [
      primaryClassId,
      ...(Array.isArray(input.targetClassIds)
        ? input.targetClassIds.filter((cid) => cid && cid !== primaryClassId)
        : []),
    ];
    const uniqueClassIds = [...new Set(allClassIds)];
    for (const cid of uniqueClassIds) {
      await this.ensureTeacherOwnsClass(user, cid);
    }

    const rawTitleZh = input.titleZh?.trim() ?? "";
    const rawTitleEn = input.titleEn?.trim() ?? "";
    if (!rawTitleZh && !rawTitleEn) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "titleZh or titleEn is required");
    }
    const titleZh = rawTitleZh || rawTitleEn;
    const titleEn = rawTitleEn || rawTitleZh;
    const rawDescZh = input.descriptionZh?.trim() ?? "";
    const rawDescEn = input.descriptionEn?.trim() ?? "";
    const descriptionZh = rawDescZh || rawDescEn;
    const descriptionEn = rawDescEn || rawDescZh;
    const dueAt = input.dueAt?.trim();
    if (!dueAt) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "dueAt is required");
    }

    const publishAt = this.normalizePublishAt(input.publishAt, dueAt);
    const assignmentType = VALID_ASSIGNMENT_TYPES.includes(
      input.assignmentType as (typeof VALID_ASSIGNMENT_TYPES)[number],
    )
      ? input.assignmentType!
      : "homework";
    const status = VALID_ASSIGNMENT_STATUSES.includes(
      input.status as (typeof VALID_ASSIGNMENT_STATUSES)[number],
    )
      ? input.status!
      : "draft";
    const maxScore = Math.min(1000, Math.max(1, Number(input.maxScore) || 100));
    const timeLimitMinutes =
      input.timeLimitMinutes !== undefined && input.timeLimitMinutes !== null && Number(input.timeLimitMinutes) > 0
        ? Math.min(300, Math.max(1, Math.round(Number(input.timeLimitMinutes))))
        : null;

    const db = this.requireDb();
    const knowledgePoints = Array.isArray(input.knowledgePoints)
      ? input.knowledgePoints.map((k) => String(k).trim()).filter(Boolean)
      : [];
    const questionsJson = JSON.stringify(input.questions ?? []);
    const rubricJson = JSON.stringify(input.rubric ?? []);
    const knowledgePointsJson = JSON.stringify(knowledgePoints);

    const insertStmts: D1PreparedStatement[] = [];
    const insertedIds: string[] = [];

    for (const targetClassId of uniqueClassIds) {
      const courseId = await this.resolveOrCreateCourseForClass(
        user,
        targetClassId,
        targetClassId === primaryClassId ? input.courseId : undefined,
      );
      const id = `asg_${crypto.randomUUID().slice(0, 10)}`;
      insertedIds.push(id);

      insertStmts.push(
        db
          .prepare(
            `INSERT INTO assignments (
              id, course_id, class_id, teacher_user_id, title_zh, title_en,
              description_zh, description_en, attachment_key, due_at, publish_at, time_limit_minutes, max_score, status,
              assignment_type, questions_json, rubric_json, textbook_id, chapter_id, knowledge_points_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            courseId,
            targetClassId,
            user.id,
            titleZh,
            titleEn,
            descriptionZh,
            descriptionEn,
            input.attachmentKey ?? null,
            dueAt,
            publishAt,
            timeLimitMinutes,
            maxScore,
            status,
            assignmentType,
            questionsJson,
            rubricJson,
            input.textbookId ?? null,
            input.chapterId ?? null,
            knowledgePointsJson,
          ),
      );
    }

    await runD1BatchChunked(db, insertStmts, 50);

    const results = await this.getAssignmentsByIds(db, insertedIds, new Date().toISOString());
    if (results.length !== insertedIds.length) {
      throw new WorkbenchError(500, "INTERNAL_ERROR", "Failed to load created assignment");
    }
    return results;
  }

  async cloneAssignment(
    user: AuthUser,
    assignmentId: string,
    input: CloneAssignmentRequest,
  ): Promise<AssignmentItem[]> {
    const db = this.requireDb();
    const source = await db
      .prepare("SELECT * FROM assignments WHERE id = ? LIMIT 1")
      .bind(assignmentId)
      .first<{
        id: string;
        class_id: string;
        title_zh: string;
        title_en: string;
        description_zh: string;
        description_en: string;
        attachment_key: string | null;
        due_at: string;
        publish_at: string | null;
        max_score: number;
        status: "draft" | "published" | "closed";
        assignment_type: "homework" | "quiz";
        questions_json: string;
        rubric_json: string;
        textbook_id: string | null;
        chapter_id: string | null;
        knowledge_points_json: string;
      }>();

    if (!source) {
      throw new WorkbenchError(404, "NOT_FOUND", "Assignment not found");
    }
    await this.ensureTeacherOwnsClass(user, source.class_id);

    const targetClassIds = Array.isArray(input.targetClassIds)
      ? [...new Set(input.targetClassIds.map((c) => String(c).trim()).filter(Boolean))]
      : [];
    if (targetClassIds.length === 0) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "targetClassIds must be a non-empty array");
    }
    for (const cid of targetClassIds) {
      await this.ensureTeacherOwnsClass(user, cid);
    }

    const nextDueAt = input.dueAt?.trim() || source.due_at;
    const nextPublishAt =
      input.publishAt !== undefined
        ? this.normalizePublishAt(input.publishAt, nextDueAt)
        : source.publish_at;
    const nextStatus =
      input.status && VALID_ASSIGNMENT_STATUSES.includes(input.status)
        ? input.status
        : "draft";

    const insertStmts: D1PreparedStatement[] = [];
    const insertedIds: string[] = [];

    for (const cid of targetClassIds) {
      const courseId = await this.resolveOrCreateCourseForClass(user, cid);
      const id = `asg_${crypto.randomUUID().slice(0, 10)}`;
      insertedIds.push(id);
      insertStmts.push(
        db
          .prepare(
            `INSERT INTO assignments (
              id, course_id, class_id, teacher_user_id, title_zh, title_en,
              description_zh, description_en, attachment_key, due_at, publish_at, max_score, status,
              assignment_type, questions_json, rubric_json, textbook_id, chapter_id, knowledge_points_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            courseId,
            cid,
            user.id,
            source.title_zh,
            source.title_en,
            source.description_zh,
            source.description_en,
            source.attachment_key,
            nextDueAt,
            nextPublishAt ?? null,
            source.max_score,
            nextStatus,
            source.assignment_type || "homework",
            source.questions_json || "[]",
            source.rubric_json || "[]",
            source.textbook_id ?? null,
            source.chapter_id ?? null,
            source.knowledge_points_json || "[]",
          ),
      );
    }

    await runD1BatchChunked(db, insertStmts, 50);

    return this.getAssignmentsByIds(db, insertedIds, new Date().toISOString());
  }

  async remindMissingSubmissions(
    user: AuthUser,
    assignmentId: string,
    studentIds?: string[],
  ): Promise<RemindMissingSubmissionsResponse> {
    const { assignment, submissions } = await this.listSubmissionsForAssignment(user, assignmentId);
    const filterSet =
      Array.isArray(studentIds) && studentIds.length > 0 ? new Set(studentIds) : null;

    const missingSubs = submissions.filter(
      (s) => s.status === "pending" && (!filterSet || filterSet.has(s.studentUserId)),
    );

    if (missingSubs.length === 0) {
      return {
        assignmentId,
        remindedStudents: 0,
        notifiedParents: 0,
        skippedWithoutParent: 0,
        alreadyRemindedCount: 0,
      };
    }

    const db = this.requireDb();
    const missingIds = missingSubs.map((s) => s.studentUserId);
    const placeholders = missingIds.map(() => "?").join(", ");

    const linkRows = await db
      .prepare(
        `SELECT student_user_id, parent_user_id
         FROM parent_student_links
         WHERE student_user_id IN (${placeholders})`,
      )
      .bind(...missingIds)
      .all<{ student_user_id: string; parent_user_id: string }>();

    const parentsByStudent = new Map<string, string[]>();
    for (const row of linkRows.results ?? []) {
      const list = parentsByStudent.get(row.student_user_id) ?? [];
      if (!list.includes(row.parent_user_id)) list.push(row.parent_user_id);
      parentsByStudent.set(row.student_user_id, list);
    }

    const twelveHoursAgo = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
    const subjectTag = `[作业催交] ${assignment.titleZh}`;
    const recentRows = await db
      .prepare(
        `SELECT student_user_id, recipient_user_id
         FROM home_school_messages
         WHERE school_id = ? AND subject = ? AND created_at >= ?`,
      )
      .bind(user.schoolId, subjectTag, twelveHoursAgo)
      .all<{ student_user_id: string | null; recipient_user_id: string }>();

    const alreadyNotifiedPairs = new Set<string>();
    for (const r of recentRows.results ?? []) {
      if (r.student_user_id) {
        alreadyNotifiedPairs.add(`${r.student_user_id}:${r.recipient_user_id}`);
      }
    }

    let remindedStudents = 0;
    let notifiedParents = 0;
    let skippedWithoutParent = 0;
    let alreadyRemindedCount = 0;
    const now = new Date().toISOString();
    const batchStmts: D1PreparedStatement[] = [];

    for (const sub of missingSubs) {
      const parentIds = parentsByStudent.get(sub.studentUserId) ?? [];
      if (parentIds.length === 0) {
        skippedWithoutParent += 1;
        continue;
      }
      let sentForStudent = false;
      for (const parentId of parentIds) {
        const pairKey = `${sub.studentUserId}:${parentId}`;
        if (alreadyNotifiedPairs.has(pairKey)) {
          alreadyRemindedCount += 1;
          continue;
        }
        alreadyNotifiedPairs.add(pairKey);
        const msgId = `msg_${crypto.randomUUID().slice(0, 10)}`;
        const body = `您好，${sub.studentName} 同学尚未提交作业《${assignment.titleZh}》（截止时间：${assignment.dueAt.slice(0, 16).replace("T", " ")}），请协助提醒孩子尽快完成并提交。 / Friendly reminder: ${sub.studentNameEn} has not yet submitted "${assignment.titleEn}".`;
        batchStmts.push(
          db
            .prepare(
              `INSERT INTO home_school_messages
                 (id, school_id, class_id, sender_user_id, recipient_user_id, student_user_id, subject, body, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              msgId,
              user.schoolId,
              assignment.classId ?? null,
              user.id,
              parentId,
              sub.studentUserId,
              subjectTag,
              body,
              now,
            ),
        );
        notifiedParents += 1;
        sentForStudent = true;
      }
      if (sentForStudent) {
        remindedStudents += 1;
      }
    }

    if (batchStmts.length > 0) {
      await db.batch(batchStmts);
    }

    return {
      assignmentId,
      remindedStudents,
      notifiedParents,
      skippedWithoutParent,
      alreadyRemindedCount,
    };
  }

  async updateAssignment(
    user: AuthUser,
    assignmentId: string,
    input: UpdateAssignmentRequest,
  ): Promise<AssignmentItem> {
    const db = this.requireDb();
    const existing = await db
      .prepare("SELECT * FROM assignments WHERE id = ? LIMIT 1")
      .bind(assignmentId)
      .first<{
        id: string;
        course_id: string;
        class_id: string;
        teacher_user_id: string;
        title_zh: string;
        title_en: string;
        description_zh: string;
        description_en: string;
        attachment_key: string | null;
        due_at: string;
        publish_at: string | null;
        max_score: number;
        status: "draft" | "published" | "closed";
        assignment_type: "homework" | "quiz";
        questions_json: string;
        rubric_json: string;
        textbook_id: string | null;
        chapter_id: string | null;
        knowledge_points_json: string;
        time_limit_minutes: number | null;
      }>();

    if (!existing) {
      throw new WorkbenchError(404, "NOT_FOUND", "Assignment not found");
    }
    await this.ensureTeacherOwnsClass(user, existing.class_id);

    const nextTitleZh =
      input.titleZh !== undefined ? input.titleZh.trim() : existing.title_zh;
    const nextTitleEn =
      input.titleEn !== undefined ? input.titleEn.trim() : existing.title_en;
    if (!nextTitleZh && !nextTitleEn) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "titleZh or titleEn cannot be empty");
    }
    const finalTitleZh = nextTitleZh || nextTitleEn;
    const finalTitleEn = nextTitleEn || nextTitleZh;
    const nextDueAt = input.dueAt !== undefined ? input.dueAt.trim() : existing.due_at;
    const nextPublishAt =
      input.publishAt !== undefined
        ? this.normalizePublishAt(input.publishAt, nextDueAt)
        : existing.publish_at;
    const status =
      input.status && VALID_ASSIGNMENT_STATUSES.includes(input.status)
        ? input.status
        : existing.status;
    const assignmentType =
      input.assignmentType && VALID_ASSIGNMENT_TYPES.includes(input.assignmentType)
        ? input.assignmentType
        : existing.assignment_type || "homework";
    const maxScore =
      input.maxScore !== undefined
        ? Math.min(1000, Math.max(1, Number(input.maxScore) || existing.max_score))
        : existing.max_score;
    const nextTimeLimitMinutes =
      input.timeLimitMinutes !== undefined
        ? input.timeLimitMinutes !== null && Number(input.timeLimitMinutes) > 0
          ? Math.min(300, Math.max(1, Math.round(Number(input.timeLimitMinutes))))
          : null
        : existing.time_limit_minutes ?? null;

    await db
      .prepare(
        `UPDATE assignments SET
          title_zh = ?, title_en = ?, description_zh = ?, description_en = ?,
          attachment_key = ?, due_at = ?, publish_at = ?, time_limit_minutes = ?, max_score = ?, status = ?,
          assignment_type = ?, questions_json = ?, rubric_json = ?,
          textbook_id = ?, chapter_id = ?, knowledge_points_json = ?
         WHERE id = ?`,
      )
      .bind(
        finalTitleZh,
        finalTitleEn,
        input.descriptionZh !== undefined ? input.descriptionZh.trim() : existing.description_zh,
        input.descriptionEn !== undefined ? input.descriptionEn.trim() : existing.description_en,
        input.attachmentKey !== undefined ? input.attachmentKey : existing.attachment_key,
        nextDueAt,
        nextPublishAt ?? null,
        nextTimeLimitMinutes,
        maxScore,
        status,
        assignmentType,
        input.questions !== undefined ? JSON.stringify(input.questions) : existing.questions_json,
        input.rubric !== undefined ? JSON.stringify(input.rubric) : existing.rubric_json,
        input.textbookId !== undefined ? input.textbookId : existing.textbook_id ?? null,
        input.chapterId !== undefined ? input.chapterId : existing.chapter_id ?? null,
        input.knowledgePoints !== undefined
          ? JSON.stringify(input.knowledgePoints.map((k) => String(k).trim()).filter(Boolean))
          : existing.knowledge_points_json ?? "[]",
        assignmentId,
      )
      .run();

    const all = await this.listClassAssignments(user, existing.class_id);
    return all.find((a) => a.id === assignmentId)!;
  }

  async deleteAssignment(user: AuthUser, assignmentId: string): Promise<void> {
    const db = this.requireDb();
    const existing = await db
      .prepare("SELECT id, class_id FROM assignments WHERE id = ? LIMIT 1")
      .bind(assignmentId)
      .first<{ id: string; class_id: string }>();

    if (!existing) {
      throw new WorkbenchError(404, "NOT_FOUND", "Assignment not found");
    }
    await this.ensureTeacherOwnsClass(user, existing.class_id);
    await db.prepare("DELETE FROM assignments WHERE id = ?").bind(assignmentId).run();
  }

  // ==================== Submissions & AI-Assisted Grading ====================

  async listSubmissionsForAssignment(
    user: AuthUser,
    assignmentId: string,
  ): Promise<{ assignment: AssignmentItem; submissions: SubmissionItem[] }> {
    const db = this.requireDb();
    const asgRow = await db
      .prepare(
        `SELECT a.id, a.course_id, a.class_id, a.title_zh, a.title_en, a.description_zh, a.description_en,
                a.assignment_type, a.attachment_key, a.questions_json, a.rubric_json,
                a.due_at, a.max_score, a.status,
                sc.name_zh AS course_name_zh, sc.name_en AS course_name_en,
                (SELECT COUNT(*) FROM submissions sub WHERE sub.assignment_id = a.id AND sub.status IN ('submitted', 'graded', 'late')) AS submitted_count
         FROM assignments a
         JOIN subjects_courses sc ON sc.id = a.course_id
         WHERE a.id = ?
         LIMIT 1`,
      )
      .bind(assignmentId)
      .first<AssignmentRow>();

    if (!asgRow) {
      throw new WorkbenchError(404, "NOT_FOUND", "Assignment not found");
    }
    await this.ensureTeacherOwnsClass(user, asgRow.class_id);

    const students = await this.listClassStudents(user, asgRow.class_id);
    const subRows = await db
      .prepare(
        `SELECT s.id, s.assignment_id, s.student_user_id, s.content, s.answers_json, s.rubric_scores_json,
                s.attachment_key, s.score, s.feedback, s.status, s.submitted_at, s.graded_at,
                s.returned_at, s.return_reason, s.revision_count,
                s.ai_suggested_score, s.ai_feedback_json,
                u.display_name AS student_name, u.display_name_en AS student_name_en, u.email AS student_email
         FROM submissions s
         JOIN users u ON u.id = s.student_user_id
         WHERE s.assignment_id = ?
         ORDER BY s.submitted_at DESC, u.display_name ASC`,
      )
      .bind(assignmentId)
      .all<SubmissionRow>();

    const subMap = new Map<string, SubmissionItem>();
    for (const row of subRows.results ?? []) {
      subMap.set(row.student_user_id, mapSubmissionRow(row));
    }

    const submissions: SubmissionItem[] = [...subMap.values()];
    for (const st of students) {
      if (!subMap.has(st.studentId)) {
        submissions.push({
          id: `pending_${assignmentId}_${st.studentId}`,
          assignmentId,
          studentUserId: st.studentId,
          studentName: st.displayName,
          studentNameEn: st.displayNameEn,
          studentEmail: st.email,
          content: "",
          quizAnswers: [],
          rubricScores: [],
          attachmentKey: null,
          score: null,
          feedback: null,
          status: "pending",
          submittedAt: null,
          gradedAt: null,
          aiSuggestedScore: null,
          aiFeedback: null,
        });
      }
    }

    return {
      assignment: {
        id: asgRow.id,
        courseId: asgRow.course_id,
        classId: asgRow.class_id,
        courseNameZh: asgRow.course_name_zh,
        courseNameEn: asgRow.course_name_en,
        titleZh: asgRow.title_zh,
        titleEn: asgRow.title_en,
        descriptionZh: asgRow.description_zh,
        descriptionEn: asgRow.description_en,
        assignmentType: asgRow.assignment_type || "homework",
        attachmentKey: asgRow.attachment_key ?? null,
        questions: safeParseJson<AssignmentQuestion[]>(asgRow.questions_json, []),
        rubric: safeParseJson<AssignmentRubricItem[]>(asgRow.rubric_json, []),
        dueAt: asgRow.due_at,
        maxScore: asgRow.max_score,
        status: asgRow.status,
        submittedCount: asgRow.submitted_count,
        totalStudents: Math.max(students.length, asgRow.submitted_count),
      },
      submissions,
    };
  }

  async submitAssignment(
    student: AuthUser,
    assignmentId: string,
    input: { content: string; attachmentKey?: string | null },
  ): Promise<SubmissionItem> {
    if (student.role !== "student") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only students can submit assignments");
    }
    const content = input.content?.trim();
    if (!content) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "Submission content is required");
    }

    const db = this.requireDb();
    const asg = await db
      .prepare("SELECT id, class_id, status, due_at, publish_at FROM assignments WHERE id = ? LIMIT 1")
      .bind(assignmentId)
      .first<{ id: string; class_id: string; status: string; due_at: string; publish_at: string | null }>();

    if (!asg) {
      throw new WorkbenchError(404, "NOT_FOUND", "Assignment not found");
    }

    const enrolled = await db
      .prepare("SELECT id FROM class_enrollments WHERE class_id = ? AND student_user_id = ? LIMIT 1")
      .bind(asg.class_id, student.id)
      .first<{ id: string }>();
    if (!enrolled) {
      throw new WorkbenchError(403, "FORBIDDEN", "You are not enrolled in this class");
    }

    const now = new Date().toISOString();
    if (asg.status !== "published" || (asg.publish_at && asg.publish_at > now)) {
      throw new WorkbenchError(400, "ASSIGNMENT_NOT_OPEN", "Assignment is not open for submission");
    }

    const isLate = asg.due_at && now > asg.due_at;
    const status = isLate ? "late" : "submitted";
    const id = `sub_${crypto.randomUUID().slice(0, 10)}`;

    await db
      .prepare(
        `INSERT INTO submissions (id, assignment_id, student_user_id, content, attachment_key, status, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(assignment_id, student_user_id) DO UPDATE SET
           content = excluded.content,
           attachment_key = COALESCE(excluded.attachment_key, submissions.attachment_key),
           status = excluded.status,
           submitted_at = excluded.submitted_at`,
      )
      .bind(id, assignmentId, student.id, content, input.attachmentKey ?? null, status, now)
      .run();

    const row = await db
      .prepare(
        `SELECT s.id, s.assignment_id, s.student_user_id, s.content, s.attachment_key,
                s.score, s.feedback, s.status, s.submitted_at, s.graded_at,
                s.ai_suggested_score, s.ai_feedback_json,
                u.display_name AS student_name, u.display_name_en AS student_name_en, u.email AS student_email
         FROM submissions s
         JOIN users u ON u.id = s.student_user_id
         WHERE s.assignment_id = ? AND s.student_user_id = ?
         LIMIT 1`,
      )
      .bind(assignmentId, student.id)
      .first<SubmissionRow>();

    return mapSubmissionRow(row!);
  }

  async getSubmissionContextForTeacher(
    user: AuthUser,
    submissionId: string,
  ): Promise<{
    submission: SubmissionItem;
    classId: string;
    assignmentTitleZh: string;
    assignmentTitleEn: string;
    assignmentDescriptionZh: string;
    assignmentDescriptionEn: string;
    maxScore: number;
    rubric: AssignmentRubricItem[];
  }> {
    const db = this.requireDb();
    const row = await db
      .prepare(
        `SELECT s.id, s.assignment_id, s.student_user_id, s.content, s.answers_json, s.rubric_scores_json,
                s.attachment_key, s.score, s.feedback, s.status, s.submitted_at, s.graded_at,
                s.ai_suggested_score, s.ai_feedback_json,
                u.display_name AS student_name, u.display_name_en AS student_name_en, u.email AS student_email,
                a.class_id, a.title_zh, a.title_en, a.description_zh, a.description_en, a.max_score, a.rubric_json
         FROM submissions s
         JOIN users u ON u.id = s.student_user_id
         JOIN assignments a ON a.id = s.assignment_id
         WHERE s.id = ?
         LIMIT 1`,
      )
      .bind(submissionId)
      .first<
        SubmissionRow & {
          class_id: string;
          title_zh: string;
          title_en: string;
          description_zh: string;
          description_en: string;
          max_score: number;
          rubric_json: string;
        }
      >();

    if (!row) {
      throw new WorkbenchError(404, "NOT_FOUND", "Submission not found");
    }
    await this.ensureTeacherOwnsClass(user, row.class_id);

    return {
      submission: mapSubmissionRow(row),
      classId: row.class_id,
      assignmentTitleZh: row.title_zh,
      assignmentTitleEn: row.title_en,
      assignmentDescriptionZh: row.description_zh,
      assignmentDescriptionEn: row.description_en,
      maxScore: row.max_score,
      rubric: safeParseJson<AssignmentRubricItem[]>(row.rubric_json, []),
    };
  }

  async saveAIGradeSuggestion(
    submissionId: string,
    suggestion: AIGradeSuggestion,
  ): Promise<void> {
    const db = this.requireDb();
    await db
      .prepare(
        `UPDATE submissions
         SET ai_suggested_score = ?, ai_feedback_json = ?
         WHERE id = ?`,
      )
      .bind(suggestion.suggestedScore, JSON.stringify(suggestion), submissionId)
      .run();
  }

  async returnSubmission(
    user: AuthUser,
    submissionId: string,
    input: { reason?: string; feedback?: string },
  ): Promise<SubmissionItem> {
    await this.getSubmissionContextForTeacher(user, submissionId);
    const reason = (input.reason ?? input.feedback ?? "").trim();
    if (!reason) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "Return reason is required");
    }

    const db = this.requireDb();
    const now = new Date().toISOString();
    const nextFeedback = input.feedback !== undefined ? input.feedback.trim() : reason;

    await db
      .prepare(
        `UPDATE submissions
         SET status = 'returned', returned_at = ?, return_reason = ?, feedback = COALESCE(?, feedback)
         WHERE id = ?`,
      )
      .bind(now, reason, nextFeedback || null, submissionId)
      .run();

    const row = await db
      .prepare(
        `SELECT s.id, s.assignment_id, s.student_user_id, s.content, s.answers_json, s.rubric_scores_json,
                s.attachment_key, s.score, s.feedback, s.status, s.submitted_at, s.graded_at,
                s.returned_at, s.return_reason, s.revision_count,
                s.ai_suggested_score, s.ai_feedback_json,
                u.display_name AS student_name, u.display_name_en AS student_name_en, u.email AS student_email
         FROM submissions s
         JOIN users u ON u.id = s.student_user_id
         WHERE s.id = ? LIMIT 1`,
      )
      .bind(submissionId)
      .first<SubmissionRow>();

    return mapSubmissionRow(row!);
  }

  async gradeSubmission(
    user: AuthUser,
    submissionId: string,
    input: { score: number; feedback?: string; rubricScores?: RubricScoreItem[] },
  ): Promise<SubmissionItem> {
    const ctx = await this.getSubmissionContextForTeacher(user, submissionId);
    const score = Number(input.score);
    if (!Number.isFinite(score) || score < 0 || score > ctx.maxScore) {
      throw new WorkbenchError(
        400,
        "INVALID_SCORE",
        `Score must be a number between 0 and ${ctx.maxScore}`,
      );
    }

    let normalizedRubricScores: RubricScoreItem[] | null = null;
    if (Array.isArray(input.rubricScores)) {
      normalizedRubricScores = [];
      for (const item of input.rubricScores) {
        const criterion = String(item?.criterion ?? "").trim();
        const maxPoints = Number(item?.maxPoints);
        const itemScore = Number(item?.score);
        if (
          !criterion ||
          !Number.isFinite(maxPoints) ||
          maxPoints < 0 ||
          !Number.isFinite(itemScore) ||
          itemScore < 0 ||
          itemScore > maxPoints
        ) {
          throw new WorkbenchError(
            400,
            "INVALID_RUBRIC_SCORE",
            `Rubric score for "${criterion || "criterion"}" must be between 0 and ${maxPoints}`,
          );
        }
        normalizedRubricScores.push({ criterion, score: itemScore, maxPoints });
      }
    }

    const db = this.requireDb();
    const now = new Date().toISOString();
    const hasExplicitFeedback = input.feedback !== undefined;
    if (normalizedRubricScores !== null && hasExplicitFeedback) {
      await db
        .prepare(
          `UPDATE submissions
           SET score = ?, feedback = ?, rubric_scores_json = ?, status = 'graded', graded_at = ?
           WHERE id = ?`,
        )
        .bind(
          score,
          input.feedback!.trim(),
          JSON.stringify(normalizedRubricScores),
          now,
          submissionId,
        )
        .run();
    } else if (normalizedRubricScores !== null) {
      await db
        .prepare(
          `UPDATE submissions
           SET score = ?, rubric_scores_json = ?, status = 'graded', graded_at = ?
           WHERE id = ?`,
        )
        .bind(score, JSON.stringify(normalizedRubricScores), now, submissionId)
        .run();
    } else if (hasExplicitFeedback) {
      await db
        .prepare(
          `UPDATE submissions
           SET score = ?, feedback = ?, status = 'graded', graded_at = ?
           WHERE id = ?`,
        )
        .bind(score, input.feedback!.trim(), now, submissionId)
        .run();
    } else {
      await db
        .prepare(
          `UPDATE submissions
           SET score = ?, status = 'graded', graded_at = ?
           WHERE id = ?`,
        )
        .bind(score, now, submissionId)
        .run();
    }

    const updated = await this.getSubmissionContextForTeacher(user, submissionId);
    return updated.submission;
  }

  // ==================== Gradebook ====================

  async getClassGradebook(user: AuthUser, classId: string): Promise<GradebookResponse> {
    await this.ensureTeacherOwnsClass(user, classId);
    const db = this.requireDb();

    // Parallelize independent read queries after ownership verification; project JSON fields in SQLite
    const [cls, students, asgRows, subRows] = await Promise.all([
      db
        .prepare("SELECT id, class_name, class_name_en FROM grades_classes WHERE id = ? LIMIT 1")
        .bind(classId)
        .first<{ id: string; class_name: string; class_name_en: string }>(),
      this.queryClassStudents(classId),
      db
        .prepare(
          `SELECT id, title_zh, title_en, assignment_type, max_score, due_at, status
           FROM assignments
           WHERE class_id = ? AND status != 'draft'
           ORDER BY due_at ASC`,
        )
        .bind(classId)
        .all<{
          id: string;
          title_zh: string;
          title_en: string;
          assignment_type: "homework" | "quiz";
          max_score: number;
          due_at: string;
          status: "draft" | "published" | "closed";
        }>(),
      db
        .prepare(
          `SELECT s.id, s.assignment_id, s.student_user_id, s.score, s.status, s.feedback,
                  CASE
                    WHEN s.rubric_scores_json IS NOT NULL
                      AND json_valid(s.rubric_scores_json)
                      AND json_type(s.rubric_scores_json) = 'array'
                      AND json_array_length(s.rubric_scores_json) > 0
                    THEN 1 ELSE 0
                  END AS has_rubric_scores,
                  CASE
                    WHEN s.ai_feedback_json IS NOT NULL
                      AND json_valid(s.ai_feedback_json)
                    THEN json_extract(s.ai_feedback_json, '$.knowledgeGaps')
                    ELSE NULL
                  END AS ai_knowledge_gaps_json
           FROM submissions s
           JOIN assignments a ON a.id = s.assignment_id
           WHERE a.class_id = ? AND a.status != 'draft'`,
        )
        .bind(classId)
        .all<{
          id: string;
          assignment_id: string;
          student_user_id: string;
          score: number | null;
          status: "pending" | "submitted" | "graded" | "late";
          feedback: string | null;
          has_rubric_scores: number;
          ai_knowledge_gaps_json: string | null;
        }>(),
    ]);

    if (!cls) {
      throw new WorkbenchError(404, "CLASS_NOT_FOUND", "Class not found");
    }

    const assignmentsList = asgRows.results ?? [];

    const subByKey = new Map<
      string,
      {
        id: string;
        score: number | null;
        status: "pending" | "submitted" | "graded" | "late";
        feedback: string | null;
        hasRubricScores: boolean;
        knowledgeGaps: string[];
      }
    >();
    for (const s of subRows.results ?? []) {
      let knowledgeGaps: string[] = [];
      if (typeof s.ai_knowledge_gaps_json === "string" && s.ai_knowledge_gaps_json.length > 0) {
        const parsed = safeParseJson<unknown>(s.ai_knowledge_gaps_json, null);
        if (Array.isArray(parsed)) {
          knowledgeGaps = parsed.filter((g): g is string => typeof g === "string");
        }
      }
      subByKey.set(`${s.student_user_id}:${s.assignment_id}`, {
        id: s.id,
        score: s.score,
        status: s.status,
        feedback: s.feedback ?? null,
        hasRubricScores: Number(s.has_rubric_scores) === 1,
        knowledgeGaps,
      });
    }

    const studentCount = students.length;
    const assignmentSummaries: GradebookAssignmentSummary[] = [];
    const weakPoints: GradebookWeakPoint[] = [];

    for (const asg of assignmentsList) {
      let sumScore = 0;
      let gradedCount = 0;
      let submittedCount = 0;
      let belowThresholdCount = 0;
      const gapSet = new Set<string>();

      for (const st of students) {
        const sub = subByKey.get(`${st.studentId}:${asg.id}`);
        if (sub) {
          if (sub.status === "submitted" || sub.status === "graded" || sub.status === "late") {
            submittedCount += 1;
          }
          if (typeof sub.score === "number") {
            sumScore += sub.score;
            gradedCount += 1;
            const pct = asg.max_score > 0 ? (sub.score / asg.max_score) * 100 : 0;
            if (pct < 75) {
              belowThresholdCount += 1;
            }
          }
          if (sub.knowledgeGaps.length > 0) {
            for (const g of sub.knowledgeGaps) {
              gapSet.add(g);
            }
          }
        }
      }

      const avgScore = gradedCount > 0 ? Math.round((sumScore / gradedCount) * 10) / 10 : null;
      const avgPercent =
        avgScore !== null && asg.max_score > 0
          ? Math.round((avgScore / asg.max_score) * 1000) / 10
          : null;
      const completionRate =
        studentCount > 0 ? Math.round((submittedCount / studentCount) * 1000) / 10 : 0;

      assignmentSummaries.push({
        id: asg.id,
        titleZh: asg.title_zh,
        titleEn: asg.title_en,
        assignmentType: asg.assignment_type || "homework",
        maxScore: asg.max_score,
        dueAt: asg.due_at,
        status: asg.status,
        averageScore: avgScore,
        gradedCount,
        submittedCount,
        completionRate,
      });

      if ((avgPercent !== null && avgPercent < 80) || belowThresholdCount > 0 || gapSet.size > 0) {
        weakPoints.push({
          assignmentId: asg.id,
          titleZh: asg.title_zh,
          titleEn: asg.title_en,
          averagePercent: avgPercent ?? 0,
          belowThresholdCount,
          knowledgeGaps: [...gapSet].slice(0, 4),
        });
      }
    }

    const studentRows: GradebookStudentRow[] = students.map((st) => {
      const scores: GradebookStudentRow["scores"] = {};
      let pctSum = 0;
      let gradedCount = 0;
      let submittedCount = 0;

      for (const asg of assignmentsList) {
        const sub = subByKey.get(`${st.studentId}:${asg.id}`);
        if (sub) {
          scores[asg.id] = {
            submissionId: sub.id,
            score: sub.score,
            status: sub.status,
            feedback: sub.feedback,
            hasRubricScores: sub.hasRubricScores,
          };
          if (sub.status === "submitted" || sub.status === "graded" || sub.status === "late") {
            submittedCount += 1;
          }
          if (typeof sub.score === "number" && asg.max_score > 0) {
            pctSum += (sub.score / asg.max_score) * 100;
            gradedCount += 1;
          }
        } else {
          scores[asg.id] = { score: null, status: "pending" };
        }
      }

      const avgPercent = gradedCount > 0 ? Math.round((pctSum / gradedCount) * 10) / 10 : null;
      const completionRate =
        assignmentsList.length > 0
          ? Math.round((submittedCount / assignmentsList.length) * 1000) / 10
          : 0;
      const masteryLevel: GradebookStudentRow["masteryLevel"] =
        avgPercent === null
          ? "no-data"
          : avgPercent >= 90
            ? "excellent"
            : avgPercent >= 80
              ? "proficient"
              : avgPercent >= 65
                ? "developing"
                : "needs-support";

      return {
        studentId: st.studentId,
        displayName: st.displayName,
        displayNameEn: st.displayNameEn,
        scores,
        averageScore: avgPercent,
        completionRate,
        gradedCount,
        totalAssignments: assignmentsList.length,
        masteryLevel,
      };
    });

    const studentsWithAvg = studentRows.filter((s) => s.averageScore !== null);
    const avgScoresList = studentsWithAvg.map((s) => s.averageScore as number);
    const statistics = computeScoreDistribution(avgScoresList);
    const scoreClusters = clusterStudentScores(avgScoresList, 3);

    for (const row of studentRows) {
      if (row.averageScore !== null) {
        const zInfo = computeStudentZScore(row.averageScore, statistics);
        row.zScore = zInfo.zScore;
        row.isOutlier = zInfo.isOutlier;
      } else {
        row.zScore = null;
        row.isOutlier = false;
      }
    }

    const classAveragePercent =
      studentsWithAvg.length > 0
        ? Math.round(
            (studentsWithAvg.reduce((sum, s) => sum + (s.averageScore ?? 0), 0) /
              studentsWithAvg.length) *
              10,
          ) / 10
        : null;

    const totalPossible = studentCount * assignmentsList.length;
    const totalSubmitted = assignmentSummaries.reduce((sum, a) => sum + a.submittedCount, 0);
    const overallCompletionRate =
      totalPossible > 0 ? Math.round((totalSubmitted / totalPossible) * 1000) / 10 : 0;

    return {
      classId: cls.id,
      className: cls.class_name,
      classNameEn: cls.class_name_en,
      totalStudents: studentCount,
      totalAssignments: assignmentsList.length,
      classAveragePercent,
      overallCompletionRate,
      assignments: assignmentSummaries,
      students: studentRows,
      weakPoints: weakPoints.sort((a, b) => a.averagePercent - b.averagePercent),
      statistics,
      scoreClusters,
    };
  }

  // ==================== Roster & Attendance ====================

  private async queryClassStudents(classId: string): Promise<ClassStudentSummary[]> {
    const db = this.requireDb();
    const rows = await db
      .prepare(
        `SELECT u.id AS student_id, u.display_name, u.display_name_en, u.email, ce.created_at AS enrolled_at
         FROM class_enrollments ce
         JOIN users u ON u.id = ce.student_user_id
         WHERE ce.class_id = ?
         ORDER BY u.display_name ASC`,
      )
      .bind(classId)
      .all<{
        student_id: string;
        display_name: string;
        display_name_en: string;
        email: string;
        enrolled_at: string;
      }>();

    return (rows.results ?? []).map((row) => ({
      studentId: row.student_id,
      displayName: row.display_name,
      displayNameEn: row.display_name_en,
      email: row.email,
      enrolledAt: row.enrolled_at,
    }));
  }

  async listClassStudents(user: AuthUser, classId: string): Promise<ClassStudentSummary[]> {
    await this.ensureTeacherOwnsClass(user, classId);
    return this.queryClassStudents(classId);
  }

  async removeStudentFromClass(
    user: AuthUser,
    classId: string,
    studentId: string,
  ): Promise<{ removed: true; classId: string; studentId: string }> {
    await this.ensureTeacherOwnsClass(user, classId);
    const db = this.requireDb();

    const existing = await db
      .prepare(
        "SELECT id FROM class_enrollments WHERE class_id = ? AND student_user_id = ? LIMIT 1",
      )
      .bind(classId, studentId)
      .first<{ id: string }>();

    if (!existing) {
      throw new WorkbenchError(404, "STUDENT_NOT_IN_CLASS", "Student is not enrolled in this class");
    }

    // Delete only class_enrollments; historical submissions and attendance_records remain intact
    await db
      .prepare("DELETE FROM class_enrollments WHERE class_id = ? AND student_user_id = ?")
      .bind(classId, studentId)
      .run();

    // Update role_profiles.class_id if it pointed to this class
    const remaining = await db
      .prepare(
        "SELECT class_id FROM class_enrollments WHERE student_user_id = ? ORDER BY created_at DESC LIMIT 1",
      )
      .bind(studentId)
      .first<{ class_id: string }>();

    await db
      .prepare(
        "UPDATE role_profiles SET class_id = ? WHERE user_id = ? AND class_id = ?",
      )
      .bind(remaining?.class_id ?? null, studentId, classId)
      .run();

    try {
      await db
        .prepare(
          `INSERT INTO class_roster_audit_logs
             (id, school_id, class_id, actor_user_id, target_student_id, action, metadata_json)
           VALUES (?, ?, ?, ?, ?, 'student_removed', ?)`,
        )
        .bind(
          `cra_${crypto.randomUUID().slice(0, 10)}`,
          user.schoolId,
          classId,
          user.id,
          studentId,
          JSON.stringify({ fallbackClassId: remaining?.class_id ?? null }),
        )
        .run();
    } catch {
      // Ignore if audit table unavailable
    }

    return { removed: true, classId, studentId };
  }

  async batchImportClassStudents(
    user: AuthUser,
    classId: string,
    rawEmails: string[],
  ): Promise<BatchImportClassStudentsResponse> {
    await this.ensureTeacherOwnsClass(user, classId);

    if (!Array.isArray(rawEmails) || rawEmails.length === 0) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "emails must be a non-empty array");
    }
    if (rawEmails.length > 100) {
      throw new WorkbenchError(
        400,
        "VALIDATION_ERROR",
        "Batch import supports at most 100 emails per request",
      );
    }

    const normalizedEmails = [
      ...new Set(
        rawEmails
          .map((e) => String(e ?? "").trim().toLowerCase())
          .filter((e) => e.length > 0),
      ),
    ];
    if (normalizedEmails.length === 0) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "No valid emails provided");
    }

    const db = this.requireDb();
    const placeholders = normalizedEmails.map(() => "?").join(", ");
    const matchedRows = await db
      .prepare(
        `SELECT id, email, display_name, display_name_en
         FROM users
         WHERE school_id = ? AND role = 'student' AND LOWER(email) IN (${placeholders})`,
      )
      .bind(user.schoolId, ...normalizedEmails)
      .all<{ id: string; email: string; display_name: string; display_name_en: string }>();

    const userByEmail = new Map<
      string,
      { id: string; email: string; display_name: string; display_name_en: string }
    >();
    for (const row of matchedRows.results ?? []) {
      userByEmail.set(row.email.toLowerCase(), row);
    }

    const existingRows = await db
      .prepare("SELECT student_user_id FROM class_enrollments WHERE class_id = ?")
      .bind(classId)
      .all<{ student_user_id: string }>();
    const enrolledSet = new Set((existingRows.results ?? []).map((r) => r.student_user_id));

    const added: ClassStudentSummary[] = [];
    const alreadyEnrolled: string[] = [];
    const notFound: string[] = [];
    const now = new Date().toISOString();
    const batchStmts: D1PreparedStatement[] = [];

    for (const email of normalizedEmails) {
      const matched = userByEmail.get(email);
      if (!matched) {
        notFound.push(email);
        continue;
      }
      if (enrolledSet.has(matched.id)) {
        alreadyEnrolled.push(email);
        continue;
      }
      batchStmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO class_enrollments (id, class_id, student_user_id, enrolled_via_code)
             VALUES (?, ?, ?, 'CSV_IMPORT')`,
          )
          .bind(`enr_${crypto.randomUUID().slice(0, 10)}`, classId, matched.id),
      );
      batchStmts.push(
        db
          .prepare("UPDATE role_profiles SET class_id = COALESCE(class_id, ?) WHERE user_id = ?")
          .bind(classId, matched.id),
      );

      enrolledSet.add(matched.id);
      added.push({
        studentId: matched.id,
        displayName: matched.display_name,
        displayNameEn: matched.display_name_en,
        email: matched.email,
        enrolledAt: now,
      });
    }

    if (batchStmts.length > 0) {
      await runD1BatchChunked(db, batchStmts, 50);
    }

    try {
      await db
        .prepare(
          `INSERT INTO class_roster_audit_logs
             (id, school_id, class_id, actor_user_id, target_student_id, action, metadata_json)
           VALUES (?, ?, ?, ?, NULL, 'batch_imported', ?)`,
        )
        .bind(
          `cra_${crypto.randomUUID().slice(0, 10)}`,
          user.schoolId,
          classId,
          user.id,
          JSON.stringify({
            totalProcessed: normalizedEmails.length,
            addedCount: added.length,
            alreadyEnrolledCount: alreadyEnrolled.length,
            notFoundCount: notFound.length,
          }),
        )
        .run();
    } catch {
      // Ignore if audit table unavailable
    }

    return {
      added,
      alreadyEnrolled,
      notFound,
      totalProcessed: normalizedEmails.length,
    };
  }

  async getClassAttendance(
    user: AuthUser,
    classId: string,
    date?: string,
    options?: { fromDate?: string; toDate?: string; limit?: number; offset?: number },
  ): Promise<ClassAttendanceResponse> {
    await this.ensureTeacherOwnsClass(user, classId);
    const db = this.requireDb();
    const students = await this.queryClassStudents(classId);

    const conditions = ["ar.class_id = ?"];
    const params: Array<string | number> = [classId];

    if (date) {
      conditions.push("ar.record_date = ?");
      params.push(date);
    } else {
      if (options?.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(options.fromDate)) {
        conditions.push("ar.record_date >= ?");
        params.push(options.fromDate);
      }
      if (options?.toDate && /^\d{4}-\d{2}-\d{2}$/.test(options.toDate)) {
        conditions.push("ar.record_date <= ?");
        params.push(options.toDate);
      }
    }

    const limitVal =
      options?.limit && Number.isFinite(options.limit)
        ? Math.min(500, Math.max(1, Math.floor(options.limit)))
        : date
          ? 500
          : 200;
    const offsetVal =
      options?.offset && Number.isFinite(options.offset) && options.offset >= 0
        ? Math.floor(options.offset)
        : 0;

    const sql = `SELECT ar.id, ar.class_id, ar.student_user_id, ar.record_date, ar.status, ar.note_zh, ar.note_en,
                    u.display_name AS student_name, u.display_name_en AS student_name_en
             FROM attendance_records ar
             JOIN users u ON u.id = ar.student_user_id
             WHERE ${conditions.join(" AND ")}
             ORDER BY ar.record_date DESC, u.display_name ASC
             LIMIT ? OFFSET ?`;

    const rows = await db
      .prepare(sql)
      .bind(...params, limitVal, offsetVal)
      .all<{
        id: string;
        class_id: string;
        student_user_id: string;
        record_date: string;
        status: "present" | "late" | "absent" | "excused";
        note_zh: string;
        note_en: string;
        student_name: string;
        student_name_en: string;
      }>();

    const records: AttendanceItem[] = (rows.results ?? []).map((row) => ({
      id: row.id,
      classId: row.class_id,
      studentId: row.student_user_id,
      studentName: row.student_name,
      studentNameEn: row.student_name_en,
      recordDate: row.record_date,
      status: row.status,
      noteZh: row.note_zh,
      noteEn: row.note_en,
    }));

    return { classId, date, students, records };
  }

  async bulkUpsertAttendance(
    user: AuthUser,
    classId: string,
    recordDate: string,
    entries: BulkAttendanceEntry[],
    notifyGuardiansOnAnomaly = false,
  ): Promise<ClassAttendanceResponse> {
    await this.ensureTeacherOwnsClass(user, classId);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(recordDate)) {
      throw new WorkbenchError(400, "INVALID_DATE", "recordDate must be in YYYY-MM-DD format");
    }
    if (!Array.isArray(entries) || entries.length === 0) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "records must be a non-empty array");
    }

    const db = this.requireDb();
    const enrolledStudents = await this.queryClassStudents(classId);
    const enrolledById = new Map(enrolledStudents.map((s) => [s.studentId, s]));

    // Pre-validate all entries before writing to preserve all-or-nothing validation semantics
    for (const entry of entries) {
      if (!entry.studentUserId || !enrolledById.has(entry.studentUserId)) {
        throw new WorkbenchError(
          400,
          "STUDENT_NOT_IN_CLASS",
          `Student "${entry.studentUserId}" is not enrolled in this class`,
        );
      }
      if (!VALID_ATTENDANCE_STATUSES.includes(entry.status)) {
        throw new WorkbenchError(400, "INVALID_STATUS", `Invalid attendance status: ${entry.status}`);
      }
    }

    const upsertStmts: D1PreparedStatement[] = entries.map((entry) => {
      const id = `att_${crypto.randomUUID().slice(0, 10)}`;
      const noteZh = entry.noteZh?.trim() ?? "";
      const noteEn = entry.noteEn?.trim() || noteZh;
      return db
        .prepare(
          `INSERT INTO attendance_records (id, class_id, student_user_id, recorded_by, record_date, status, note_zh, note_en)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(class_id, student_user_id, record_date) DO UPDATE SET
             recorded_by = excluded.recorded_by,
             status = excluded.status,
             note_zh = excluded.note_zh,
             note_en = excluded.note_en`,
        )
        .bind(id, classId, entry.studentUserId, user.id, recordDate, entry.status, noteZh, noteEn);
    });

    await runD1BatchChunked(db, upsertStmts, 50);

    let notifiedParentsCount = 0;
    if (notifyGuardiansOnAnomaly) {
      const anomalyEntries = entries.filter(
        (e) => e.status === "absent" || e.status === "late",
      );
      if (anomalyEntries.length > 0) {
        const clsRow = await db
          .prepare("SELECT class_name, class_name_en FROM grades_classes WHERE id = ? LIMIT 1")
          .bind(classId)
          .first<{ class_name: string; class_name_en: string }>();
        const className = clsRow?.class_name ?? classId;
        const nowIso = new Date().toISOString();

        for (const anomaly of anomalyEntries) {
          const student = enrolledById.get(anomaly.studentUserId);
          const links = await db
            .prepare("SELECT parent_user_id FROM parent_student_links WHERE student_user_id = ?")
            .bind(anomaly.studentUserId)
            .all<{ parent_user_id: string }>();

          const statusLabelZh = anomaly.status === "absent" ? "缺勤" : "迟到";
          const statusLabelEn = anomaly.status === "absent" ? "Absent" : "Late";
          const noteSuffix = anomaly.noteZh?.trim() ? `（备注：${anomaly.noteZh.trim()}）` : "";

          for (const link of links.results ?? []) {
            const msgId = `msg_${crypto.randomUUID().slice(0, 12)}`;
            await db
              .prepare(
                `INSERT INTO home_school_messages (
                   id, school_id, class_id, sender_user_id, recipient_user_id,
                   student_user_id, subject, body, read_at, created_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
              )
              .bind(
                msgId,
                user.schoolId,
                classId,
                user.id,
                link.parent_user_id,
                anomaly.studentUserId,
                `考勤提醒 / Attendance Alert (${recordDate})`,
                `${student?.displayName ?? anomaly.studentUserId} 于 ${recordDate} 在 ${className} 考勤记录为「${statusLabelZh} / ${statusLabelEn}」${noteSuffix}。如有特殊情况请及时联系班主任。`,
                nowIso,
              )
              .run();
            notifiedParentsCount++;
          }
        }
      }
    }

    const res = await this.getClassAttendance(user, classId, recordDate);
    return {
      ...res,
      notifiedParentsCount,
    };
  }

  // ==================== Student Leave Requests (Teacher Review) ====================

  async listClassLeaveRequests(
    user: AuthUser,
    classId: string,
    statusFilter?: string,
  ): Promise<LeaveRequest[]> {
    await this.ensureTeacherOwnsClass(user, classId);
    const db = this.requireDb();

    const validStatuses: LeaveRequestStatus[] = ["pending", "approved", "rejected", "cancelled"];
    const status =
      statusFilter && validStatuses.includes(statusFilter as LeaveRequestStatus)
        ? (statusFilter as LeaveRequestStatus)
        : undefined;

    const sql = status
      ? `SELECT lr.*,
                gc.class_name, gc.class_name_en,
                s.display_name AS student_name, s.display_name_en AS student_name_en,
                p.display_name AS parent_name, p.display_name_en AS parent_name_en,
                rv.display_name AS reviewer_name, rv.display_name_en AS reviewer_name_en
         FROM leave_requests lr
         JOIN grades_classes gc ON gc.id = lr.class_id
         JOIN users s ON s.id = lr.student_id
         JOIN users p ON p.id = lr.parent_id
         LEFT JOIN users rv ON rv.id = lr.reviewer_id
         WHERE lr.class_id = ? AND lr.status = ?
         ORDER BY lr.created_at DESC
         LIMIT 100`
      : `SELECT lr.*,
                gc.class_name, gc.class_name_en,
                s.display_name AS student_name, s.display_name_en AS student_name_en,
                p.display_name AS parent_name, p.display_name_en AS parent_name_en,
                rv.display_name AS reviewer_name, rv.display_name_en AS reviewer_name_en
         FROM leave_requests lr
         JOIN grades_classes gc ON gc.id = lr.class_id
         JOIN users s ON s.id = lr.student_id
         JOIN users p ON p.id = lr.parent_id
         LEFT JOIN users rv ON rv.id = lr.reviewer_id
         WHERE lr.class_id = ?
         ORDER BY CASE WHEN lr.status = 'pending' THEN 0 ELSE 1 END, lr.created_at DESC
         LIMIT 100`;

    const rows = status
      ? await db.prepare(sql).bind(classId, status).all<TeacherLeaveRequestRow>()
      : await db.prepare(sql).bind(classId).all<TeacherLeaveRequestRow>();

    return (rows.results ?? []).map(mapTeacherLeaveRequestRow);
  }

  async reviewClassLeaveRequest(
    user: AuthUser,
    classId: string,
    requestId: string,
    input: ReviewLeaveRequestInput,
  ): Promise<ReviewLeaveRequestResponse> {
    await this.ensureTeacherOwnsClass(user, classId);
    if (input.decision !== "approved" && input.decision !== "rejected") {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "decision must be 'approved' or 'rejected'");
    }

    const db = this.requireDb();
    const existing = await db
      .prepare(
        `SELECT lr.*,
                gc.class_name, gc.class_name_en,
                s.display_name AS student_name, s.display_name_en AS student_name_en,
                p.display_name AS parent_name, p.display_name_en AS parent_name_en,
                rv.display_name AS reviewer_name, rv.display_name_en AS reviewer_name_en
         FROM leave_requests lr
         JOIN grades_classes gc ON gc.id = lr.class_id
         JOIN users s ON s.id = lr.student_id
         JOIN users p ON p.id = lr.parent_id
         LEFT JOIN users rv ON rv.id = lr.reviewer_id
         WHERE lr.id = ? AND lr.class_id = ?
         LIMIT 1`,
      )
      .bind(requestId, classId)
      .first<TeacherLeaveRequestRow>();

    if (!existing) {
      throw new WorkbenchError(404, "NOT_FOUND", "Leave request not found in this class");
    }
    if (existing.status !== "pending") {
      throw new WorkbenchError(
        409,
        "LEAVE_ALREADY_REVIEWED",
        `Leave request has already been processed (status: ${existing.status})`,
      );
    }

    const nowIso = new Date().toISOString();
    const reviewNote = input.reviewNote?.trim().slice(0, 500) ?? "";

    await db
      .prepare(
        `UPDATE leave_requests
         SET status = ?, reviewer_id = ?, review_note = ?, reviewed_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(input.decision, user.id, reviewNote, nowIso, nowIso, requestId)
      .run();

    let syncedAttendanceDays = 0;
    let overwrittenPresentDays = 0;

    if (input.decision === "approved") {
      const dates = enumerateIsoDateRange(existing.start_date, existing.end_date);
      const noteZh =
        existing.leave_type === "sick" ? "病假审批自动回写" : "事假审批自动回写";
      const noteEn =
        existing.leave_type === "sick"
          ? "Auto-synced from approved sick leave"
          : "Auto-synced from approved personal leave";

      const statements: D1PreparedStatement[] = [];
      for (const dateStr of dates) {
        const existingAtt = await db
          .prepare(
            "SELECT status FROM attendance_records WHERE class_id = ? AND student_user_id = ? AND record_date = ? LIMIT 1",
          )
          .bind(classId, existing.student_id, dateStr)
          .first<{ status: string }>();
        if (existingAtt?.status === "present") {
          overwrittenPresentDays++;
        }

        const attId = `att_${crypto.randomUUID().slice(0, 10)}`;
        statements.push(
          db
            .prepare(
              `INSERT INTO attendance_records (id, class_id, student_user_id, recorded_by, record_date, status, note_zh, note_en)
               VALUES (?, ?, ?, ?, ?, 'excused', ?, ?)
               ON CONFLICT(class_id, student_user_id, record_date) DO UPDATE SET
                 recorded_by = excluded.recorded_by,
                 status = 'excused',
                 note_zh = excluded.note_zh,
                 note_en = excluded.note_en`,
            )
            .bind(attId, classId, existing.student_id, user.id, dateStr, noteZh, noteEn),
        );
      }

      if (statements.length > 0) {
        await db.batch(statements);
        syncedAttendanceDays = statements.length;
      }
    }

    // Send home-school message to parent with review result
    const msgId = `msg_${crypto.randomUUID().slice(0, 12)}`;
    const decisionZh = input.decision === "approved" ? "已批准" : "已驳回";
    const decisionEn = input.decision === "approved" ? "Approved" : "Rejected";
    const noteLine = reviewNote ? ` 审批备注：${reviewNote}` : "";
    const syncLine =
      input.decision === "approved"
        ? ` 已自动同步 ${syncedAttendanceDays} 天考勤为「已请假」。`
        : "";

    await db
      .prepare(
        `INSERT INTO home_school_messages (
           id, school_id, class_id, sender_user_id, recipient_user_id,
           student_user_id, subject, body, read_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .bind(
        msgId,
        existing.school_id,
        classId,
        user.id,
        existing.parent_id,
        existing.student_id,
        `请假审批结果 / Leave Request ${decisionEn}`,
        `${existing.student_name}（${existing.start_date} 至 ${existing.end_date}）的请假申请${decisionZh}。${syncLine}${noteLine}`,
        nowIso,
      )
      .run();

    const updated: LeaveRequest = mapTeacherLeaveRequestRow({
      ...existing,
      status: input.decision,
      reviewer_id: user.id,
      reviewer_name: user.displayName,
      reviewer_name_en: user.displayNameEn,
      review_note: reviewNote,
      reviewed_at: nowIso,
      updated_at: nowIso,
    });

    return {
      leaveRequest: updated,
      syncedAttendanceDays,
      overwrittenPresentDays,
    };
  }

  // ==================== Timetable ====================

  async listClassTimetable(user: AuthUser, classId: string): Promise<TimetableSlot[]> {
    const allowed = await this.canReadClass(user, classId);
    if (!allowed) {
      throw new WorkbenchError(403, "FORBIDDEN", "Not authorized to view this class timetable");
    }

    const db = this.requireDb();
    const rows = await db
      .prepare("SELECT * FROM class_timetable_slots WHERE class_id = ? ORDER BY start_time ASC")
      .bind(classId)
      .all<TimetableSlotRow>();

    return (rows.results ?? [])
      .map(mapTimetableRow)
      .sort((a, b) => {
        const d = dayOrder(a.dayOfWeek) - dayOrder(b.dayOfWeek);
        return d !== 0 ? d : a.startTime.localeCompare(b.startTime);
      });
  }

  async listSchoolTimetable(
    user: AuthUser,
    filters?: { classId?: string; teacherUserId?: string; room?: string },
  ): Promise<TimetableSlot[]> {
    if (user.role !== "teacher" && user.role !== "admin") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only teachers and admins can view school timetable");
    }
    const db = this.requireDb();
    const conditions = ["ts.school_id = ?"];
    const params: string[] = [user.schoolId];

    if (filters?.classId?.trim()) {
      conditions.push("ts.class_id = ?");
      params.push(filters.classId.trim());
    }
    if (filters?.teacherUserId?.trim()) {
      conditions.push("ts.teacher_user_id = ?");
      params.push(filters.teacherUserId.trim());
    }
    if (filters?.room?.trim()) {
      conditions.push("LOWER(ts.room) = LOWER(?)");
      params.push(filters.room.trim());
    }

    const rows = await db
      .prepare(
        `SELECT ts.*, gc.class_name, gc.class_name_en,
                u.display_name AS teacher_name, u.display_name_en AS teacher_name_en
         FROM class_timetable_slots ts
         LEFT JOIN grades_classes gc ON gc.id = ts.class_id
         LEFT JOIN users u ON u.id = ts.teacher_user_id
         WHERE ${conditions.join(" AND ")}
         ORDER BY ts.start_time ASC`,
      )
      .bind(...params)
      .all<TimetableSlotRow>();

    return (rows.results ?? [])
      .map(mapTimetableRow)
      .sort((a, b) => {
        const d = dayOrder(a.dayOfWeek) - dayOrder(b.dayOfWeek);
        return d !== 0 ? d : a.startTime.localeCompare(b.startTime);
      });
  }

  private async getSchoolDayTimetableSlots(
    schoolId: string,
    dayOfWeek: DayOfWeek,
  ): Promise<TimetableSlot[]> {
    const db = this.requireDb();
    const rows = await db
      .prepare(
        `SELECT ts.*, gc.class_name, gc.class_name_en,
                u.display_name AS teacher_name, u.display_name_en AS teacher_name_en
         FROM class_timetable_slots ts
         LEFT JOIN grades_classes gc ON gc.id = ts.class_id
         LEFT JOIN users u ON u.id = ts.teacher_user_id
         WHERE ts.school_id = ? AND ts.day_of_week = ?`,
      )
      .bind(schoolId, dayOfWeek)
      .all<TimetableSlotRow>();
    return (rows.results ?? []).map(mapTimetableRow);
  }

  async createTimetableSlot(
    user: AuthUser,
    classId: string,
    input: CreateTimetableSlotRequest,
  ): Promise<TimetableSlot> {
    await this.ensureTeacherOwnsClass(user, classId);

    if (!VALID_DAYS.includes(input.dayOfWeek)) {
      throw new WorkbenchError(400, "INVALID_DAY", "dayOfWeek must be Mon..Sun");
    }
    const startTime = input.startTime?.trim();
    const endTime = input.endTime?.trim();
    const subject = input.subject?.trim();
    if (!startTime || !endTime || !subject) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "startTime, endTime, and subject are required");
    }
    if (startTime >= endTime) {
      throw new WorkbenchError(
        400,
        "INVALID_TIME_RANGE",
        "endTime must be later than startTime",
      );
    }

    const db = this.requireDb();
    const teacherUserId = input.teacherUserId?.trim() || user.id;
    const room = input.room?.trim() ?? "";

    // 3D Conflict check (class, teacher, room) within same school & day
    const sameDaySlots = await this.getSchoolDayTimetableSlots(user.schoolId, input.dayOfWeek);
    const conflicts = detectTimetableSlotConflicts(
      {
        classId,
        teacherUserId,
        dayOfWeek: input.dayOfWeek,
        startTime,
        endTime,
        subject,
        room,
      },
      sameDaySlots,
    );
    if (conflicts.length > 0) {
      throw new WorkbenchError(
        409,
        "TIMETABLE_CONFLICT",
        conflicts[0].message,
        { conflicts },
      );
    }

    const id = `tt_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    await db
      .prepare(
        `INSERT INTO class_timetable_slots (
          id, school_id, class_id, teacher_user_id, day_of_week, period_label,
          start_time, end_time, subject, room, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        user.schoolId,
        classId,
        teacherUserId,
        input.dayOfWeek,
        input.periodLabel?.trim() ?? "",
        startTime,
        endTime,
        subject,
        room,
        input.note?.trim() ?? "",
        now,
        now,
      )
      .run();

    const created = await db
      .prepare("SELECT * FROM class_timetable_slots WHERE id = ? LIMIT 1")
      .bind(id)
      .first<TimetableSlotRow>();
    return mapTimetableRow(created!);
  }

  async updateTimetableSlot(
    user: AuthUser,
    slotId: string,
    input: UpdateTimetableSlotRequest,
  ): Promise<TimetableSlot> {
    const db = this.requireDb();
    const existing = await db
      .prepare("SELECT * FROM class_timetable_slots WHERE id = ? LIMIT 1")
      .bind(slotId)
      .first<TimetableSlotRow>();

    if (!existing) {
      throw new WorkbenchError(404, "NOT_FOUND", "Timetable slot not found");
    }
    await this.ensureTeacherOwnsClass(user, existing.class_id);

    const dayOfWeek = input.dayOfWeek ?? existing.day_of_week;
    if (!VALID_DAYS.includes(dayOfWeek)) {
      throw new WorkbenchError(400, "INVALID_DAY", "dayOfWeek must be Mon..Sun");
    }
    const subject = input.subject !== undefined ? input.subject.trim() : existing.subject;
    const startTime = input.startTime !== undefined ? input.startTime.trim() : existing.start_time;
    const endTime = input.endTime !== undefined ? input.endTime.trim() : existing.end_time;
    const room = input.room !== undefined ? input.room.trim() : existing.room;
    const teacherUserId = input.teacherUserId?.trim() || existing.teacher_user_id;
    if (!subject || !startTime || !endTime) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "subject, startTime, and endTime cannot be empty");
    }
    if (startTime >= endTime) {
      throw new WorkbenchError(
        400,
        "INVALID_TIME_RANGE",
        "endTime must be later than startTime",
      );
    }

    const sameDaySlots = await this.getSchoolDayTimetableSlots(user.schoolId, dayOfWeek);
    const conflicts = detectTimetableSlotConflicts(
      {
        id: slotId,
        classId: existing.class_id,
        teacherUserId,
        dayOfWeek,
        startTime,
        endTime,
        subject,
        room,
      },
      sameDaySlots,
      { ignoreSlotId: slotId },
    );
    if (conflicts.length > 0) {
      throw new WorkbenchError(
        409,
        "TIMETABLE_CONFLICT",
        conflicts[0].message,
        { conflicts },
      );
    }

    const now = new Date().toISOString();
    await db
      .prepare(
        `UPDATE class_timetable_slots SET
          teacher_user_id = ?, day_of_week = ?, period_label = ?, start_time = ?, end_time = ?,
          subject = ?, room = ?, note = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        teacherUserId,
        dayOfWeek,
        input.periodLabel !== undefined ? input.periodLabel.trim() : existing.period_label,
        startTime,
        endTime,
        subject,
        room,
        input.note !== undefined ? input.note.trim() : existing.note,
        now,
        slotId,
      )
      .run();

    const updated = await db
      .prepare("SELECT * FROM class_timetable_slots WHERE id = ? LIMIT 1")
      .bind(slotId)
      .first<TimetableSlotRow>();
    return mapTimetableRow(updated!);
  }

  async bulkSaveTimetableSlots(
    user: AuthUser,
    input: TimetableBulkSaveRequest,
  ): Promise<TimetableBulkSaveResponse> {
    if (!Array.isArray(input.slots) || input.slots.length === 0) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "slots must be a non-empty array");
    }
    if (input.slots.length > 600) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "Too many timetable slots in a single batch");
    }

    const replaceSet = new Set(
      Array.isArray(input.replaceClassIds)
        ? input.replaceClassIds.map((c) => String(c).trim()).filter(Boolean)
        : [],
    );

    const affectedClassIds = new Set<string>(replaceSet);
    const normalizedIncoming = input.slots.map((s) => {
      const classId = String(s.classId ?? "").trim();
      const subject = String(s.subject ?? "").trim();
      const startTime = String(s.startTime ?? "").trim();
      const endTime = String(s.endTime ?? "").trim();
      if (!classId || !subject || !startTime || !endTime) {
        throw new WorkbenchError(
          400,
          "VALIDATION_ERROR",
          "Each slot requires classId, subject, startTime, and endTime",
        );
      }
      if (!VALID_DAYS.includes(s.dayOfWeek)) {
        throw new WorkbenchError(400, "INVALID_DAY", `Invalid dayOfWeek: ${s.dayOfWeek}`);
      }
      if (startTime >= endTime) {
        throw new WorkbenchError(400, "INVALID_TIME_RANGE", "endTime must be later than startTime");
      }
      affectedClassIds.add(classId);
      return {
        id: s.id,
        classId,
        teacherUserId: s.teacherUserId?.trim() || user.id,
        dayOfWeek: s.dayOfWeek,
        periodLabel: s.periodLabel?.trim() ?? "",
        startTime,
        endTime,
        subject,
        room: s.room?.trim() ?? "",
        note: s.note?.trim() ?? "",
      };
    });

    for (const cid of affectedClassIds) {
      await this.ensureTeacherOwnsClass(user, cid);
    }

    const db = this.requireDb();
    const allExistingSchoolSlots = await this.listSchoolTimetable(user);
    const untouchedExisting = allExistingSchoolSlots.filter((s) => !replaceSet.has(s.classId));

    const conflicts = detectBatchTimetableConflicts(normalizedIncoming, untouchedExisting);
    if (conflicts.length > 0) {
      throw new WorkbenchError(
        409,
        "TIMETABLE_CONFLICT",
        conflicts[0].message,
        { conflicts },
      );
    }

    const batchStmts: D1PreparedStatement[] = [];
    for (const cid of replaceSet) {
      batchStmts.push(
        db
          .prepare("DELETE FROM class_timetable_slots WHERE school_id = ? AND class_id = ?")
          .bind(user.schoolId, cid),
      );
    }

    const now = new Date().toISOString();
    const insertedIds: string[] = [];
    for (const slot of normalizedIncoming) {
      const id = `tt_${crypto.randomUUID().slice(0, 10)}`;
      insertedIds.push(id);
      batchStmts.push(
        db
          .prepare(
            `INSERT INTO class_timetable_slots (
              id, school_id, class_id, teacher_user_id, day_of_week, period_label,
              start_time, end_time, subject, room, note, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            user.schoolId,
            slot.classId,
            slot.teacherUserId,
            slot.dayOfWeek,
            slot.periodLabel,
            slot.startTime,
            slot.endTime,
            slot.subject,
            slot.room,
            slot.note,
            now,
            now,
          ),
      );
    }

    if (batchStmts.length > 0) {
      await db.batch(batchStmts);
    }

    const refreshed = await this.listSchoolTimetable(user);
    const idSet = new Set(insertedIds);
    return {
      savedCount: insertedIds.length,
      slots: refreshed.filter((s) => idSet.has(s.id)),
    };
  }

  async deleteTimetableSlot(user: AuthUser, slotId: string): Promise<void> {
    const db = this.requireDb();
    const existing = await db
      .prepare("SELECT id, class_id FROM class_timetable_slots WHERE id = ? LIMIT 1")
      .bind(slotId)
      .first<{ id: string; class_id: string }>();

    if (!existing) {
      throw new WorkbenchError(404, "NOT_FOUND", "Timetable slot not found");
    }
    await this.ensureTeacherOwnsClass(user, existing.class_id);
    await db.prepare("DELETE FROM class_timetable_slots WHERE id = ?").bind(slotId).run();
  }

  // ==================== Announcements (List, Pin, Delete) ====================

  async listAnnouncements(user: AuthUser, classId?: string): Promise<AnnouncementItem[]> {
    if (classId) {
      const allowed = await this.canReadClass(user, classId);
      if (!allowed) {
        throw new WorkbenchError(403, "FORBIDDEN", "Not authorized to view announcements for this class");
      }
    }

    const db = this.requireDb();
    const rows = await db
      .prepare(
        `SELECT an.id, an.class_id, an.author_user_id, an.audience, an.title_zh, an.title_en,
                an.body_zh, an.body_en, an.priority, an.is_pinned, an.published_at,
                an.attachment_key, an.attachment_name, an.attachment_mime, an.updated_at, an.last_reminded_at,
                u.display_name AS author_name, u.display_name_en AS author_name_en
         FROM announcements an
         JOIN users u ON u.id = an.author_user_id
         WHERE an.school_id = ?
         ORDER BY an.is_pinned DESC, an.published_at DESC
         LIMIT 50`,
      )
      .bind(user.schoolId)
      .all<{
        id: string;
        class_id: string | null;
        author_user_id: string;
        audience: "all" | "teachers" | "students" | "parents";
        title_zh: string;
        title_en: string;
        body_zh: string;
        body_en: string;
        priority: "normal" | "important" | "urgent";
        is_pinned: number;
        published_at: string;
        attachment_key?: string | null;
        attachment_name?: string | null;
        attachment_mime?: string | null;
        updated_at?: string | null;
        last_reminded_at?: string | null;
        author_name: string;
        author_name_en: string;
      }>();

    let allowedClassIds: Set<string> | null = null;
    if (user.role !== "admin") {
      if (user.role === "teacher" || user.role === "student") {
        const classes = await this.authService.listClassesForUser(user);
        allowedClassIds = new Set(classes.map((c) => c.id));
      } else if (user.role === "parent") {
        const childClassRows = await db
          .prepare(
            `SELECT DISTINCT ce.class_id
             FROM parent_student_links psl
             JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
             WHERE psl.parent_user_id = ?`,
          )
          .bind(user.id)
          .all<{ class_id: string }>();
        allowedClassIds = new Set((childClassRows.results ?? []).map((r) => r.class_id));
      }
    }

    const filteredRows = (rows.results ?? []).filter((row) => {
      if (classId) {
        return row.class_id === classId;
      }
      if (!row.class_id) return true;
      if (!allowedClassIds) return true;
      return allowedClassIds.has(row.class_id);
    });

    // Aggregate receipt stats for teachers/admins, and my-acknowledgement status for parents
    const ackCountMap = new Map<string, number>();
    const targetParentCountByClass = new Map<string, number>();
    let schoolTargetParentCount = 0;
    const myAckMap = new Map<string, string>();

    if (filteredRows.length > 0) {
      const annIds = filteredRows.map((r) => r.id);
      const annPlaceholders = annIds.map(() => "?").join(", ");

      if (user.role === "teacher" || user.role === "admin") {
        const ackRows = await db
          .prepare(
            `SELECT ar.announcement_id, COUNT(DISTINCT ar.user_id) AS cnt
             FROM announcement_receipts ar
             JOIN users u ON u.id = ar.user_id AND u.role = 'parent'
             WHERE ar.announcement_id IN (${annPlaceholders})
             GROUP BY ar.announcement_id`,
          )
          .bind(...annIds)
          .all<{ announcement_id: string; cnt: number }>();
        for (const a of ackRows.results ?? []) {
          ackCountMap.set(a.announcement_id, a.cnt);
        }

        const classIdsToCount = [
          ...new Set(filteredRows.map((r) => r.class_id).filter((id): id is string => Boolean(id))),
        ];
        if (classIdsToCount.length > 0) {
          const clsPlaceholders = classIdsToCount.map(() => "?").join(", ");
          const clsParentRows = await db
            .prepare(
              `SELECT ce.class_id, COUNT(DISTINCT psl.parent_user_id) AS cnt
               FROM class_enrollments ce
               JOIN parent_student_links psl ON psl.student_user_id = ce.student_user_id
               WHERE ce.class_id IN (${clsPlaceholders})
               GROUP BY ce.class_id`,
            )
            .bind(...classIdsToCount)
            .all<{ class_id: string; cnt: number }>();
          for (const cp of clsParentRows.results ?? []) {
            targetParentCountByClass.set(cp.class_id, cp.cnt);
          }
        }

        if (filteredRows.some((r) => !r.class_id)) {
          const schRow = await db
            .prepare(
              `SELECT COUNT(DISTINCT psl.parent_user_id) AS cnt
               FROM parent_student_links psl
               JOIN users u ON u.id = psl.parent_user_id
               WHERE u.school_id = ?`,
            )
            .bind(user.schoolId)
            .first<{ cnt: number }>();
          schoolTargetParentCount = schRow?.cnt ?? 0;
        }
      } else {
        const myRows = await db
          .prepare(
            `SELECT announcement_id, acknowledged_at
             FROM announcement_receipts
             WHERE user_id = ? AND announcement_id IN (${annPlaceholders})`,
          )
          .bind(user.id, ...annIds)
          .all<{ announcement_id: string; acknowledged_at: string }>();
        for (const m of myRows.results ?? []) {
          myAckMap.set(m.announcement_id, m.acknowledged_at);
        }
      }
    }

    return filteredRows.map((row) => {
      const targetParentCount =
        user.role === "teacher" || user.role === "admin"
          ? row.audience === "teachers" || row.audience === "students"
            ? 0
            : row.class_id
              ? (targetParentCountByClass.get(row.class_id) ?? 0)
              : schoolTargetParentCount
          : undefined;
      const acknowledgedCount =
        user.role === "teacher" || user.role === "admin"
          ? (ackCountMap.get(row.id) ?? 0)
          : undefined;
      const myAckAt = myAckMap.get(row.id) ?? null;

      return {
        id: row.id,
        classId: row.class_id,
        audience: row.audience,
        titleZh: row.title_zh,
        titleEn: row.title_en,
        bodyZh: row.body_zh,
        bodyEn: row.body_en,
        priority: row.priority,
        isPinned: row.is_pinned === 1,
        authorId: row.author_user_id,
        authorName: row.author_name,
        authorNameEn: row.author_name_en,
        publishedAt: row.published_at,
        updatedAt: row.updated_at ?? null,
        lastRemindedAt: row.last_reminded_at ?? null,
        attachmentKey: row.attachment_key ?? null,
        attachmentName: row.attachment_name ?? null,
        attachmentMime: row.attachment_mime ?? null,
        acknowledgedCount,
        targetParentCount,
        acknowledgedByMe: user.role === "teacher" || user.role === "admin" ? undefined : Boolean(myAckAt),
        acknowledgedAt: user.role === "teacher" || user.role === "admin" ? undefined : myAckAt,
      };
    });
  }

  private async ensureCanManageAnnouncement(
    user: AuthUser,
    announcementId: string,
  ): Promise<{ id: string; class_id: string | null; author_user_id: string; is_pinned: number }> {
    const db = this.requireDb();
    const row = await db
      .prepare(
        "SELECT id, class_id, author_user_id, is_pinned FROM announcements WHERE id = ? LIMIT 1",
      )
      .bind(announcementId)
      .first<{ id: string; class_id: string | null; author_user_id: string; is_pinned: number }>();

    if (!row) {
      throw new WorkbenchError(404, "NOT_FOUND", "Announcement not found");
    }
    if (user.role === "admin") return row;
    if (user.role !== "teacher") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only teachers can manage announcements");
    }
    if (row.class_id) {
      const owns = await this.authService.isTeacherOfClass(user, row.class_id);
      if (!owns) {
        throw new WorkbenchError(403, "FORBIDDEN", "You do not manage this class");
      }
      return row;
    }
    if (row.author_user_id !== user.id) {
      throw new WorkbenchError(403, "FORBIDDEN", "You can only manage your own announcements");
    }
    return row;
  }

  async setAnnouncementPinned(
    user: AuthUser,
    announcementId: string,
    isPinned?: boolean,
  ): Promise<{ id: string; isPinned: boolean }> {
    const row = await this.ensureCanManageAnnouncement(user, announcementId);
    const nextPinned = isPinned !== undefined ? isPinned : row.is_pinned !== 1;
    const db = this.requireDb();
    await db
      .prepare("UPDATE announcements SET is_pinned = ? WHERE id = ?")
      .bind(nextPinned ? 1 : 0, announcementId)
      .run();
    return { id: announcementId, isPinned: nextPinned };
  }

  async deleteAnnouncement(user: AuthUser, announcementId: string): Promise<void> {
    await this.ensureCanManageAnnouncement(user, announcementId);
    const db = this.requireDb();
    await db
      .prepare("DELETE FROM announcement_receipts WHERE announcement_id = ?")
      .bind(announcementId)
      .run();
    await db.prepare("DELETE FROM announcements WHERE id = ?").bind(announcementId).run();
  }

  async updateAnnouncement(
    user: AuthUser,
    announcementId: string,
    input: UpdateAnnouncementRequest,
  ): Promise<AnnouncementItem> {
    await this.ensureCanManageAnnouncement(user, announcementId);
    const db = this.requireDb();

    const existing = await db
      .prepare(
        `SELECT an.id, an.school_id, an.class_id, an.author_user_id, an.audience,
                an.title_zh, an.title_en, an.body_zh, an.body_en, an.priority,
                an.is_pinned, an.published_at, an.attachment_key, an.attachment_name,
                an.attachment_mime, an.updated_at, an.last_reminded_at,
                u.display_name AS author_name, u.display_name_en AS author_name_en
         FROM announcements an
         JOIN users u ON u.id = an.author_user_id
         WHERE an.id = ? LIMIT 1`,
      )
      .bind(announcementId)
      .first<{
        id: string;
        school_id: string;
        class_id: string | null;
        author_user_id: string;
        audience: "all" | "teachers" | "students" | "parents";
        title_zh: string;
        title_en: string;
        body_zh: string;
        body_en: string;
        priority: "normal" | "important" | "urgent";
        is_pinned: number;
        published_at: string;
        attachment_key: string | null;
        attachment_name: string | null;
        attachment_mime: string | null;
        updated_at: string | null;
        last_reminded_at: string | null;
        author_name: string;
        author_name_en: string;
      }>();

    if (!existing) {
      throw new WorkbenchError(404, "NOT_FOUND", "Announcement not found");
    }

    const nextTitleZh = input.titleZh !== undefined ? input.titleZh.trim() : existing.title_zh;
    const nextTitleEn = input.titleEn !== undefined ? input.titleEn.trim() : existing.title_en;
    const nextBodyZh = input.bodyZh !== undefined ? input.bodyZh.trim() : existing.body_zh;
    const nextBodyEn = input.bodyEn !== undefined ? input.bodyEn.trim() : existing.body_en;

    if (!nextTitleZh || !nextBodyZh) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "Title and body cannot be empty");
    }

    const nextPriority =
      input.priority && ["normal", "important", "urgent"].includes(input.priority)
        ? input.priority
        : existing.priority;
    const nextAudience =
      input.audience && ["all", "teachers", "students", "parents"].includes(input.audience)
        ? input.audience
        : existing.audience;
    const nextAttachmentKey =
      input.attachmentKey !== undefined ? input.attachmentKey : existing.attachment_key;
    const nextAttachmentName =
      input.attachmentName !== undefined
        ? input.attachmentName
        : nextAttachmentKey === null
          ? null
          : existing.attachment_name;
    const nextAttachmentMime =
      input.attachmentMime !== undefined
        ? input.attachmentMime
        : nextAttachmentKey === null
          ? null
          : existing.attachment_mime;

    const now = new Date().toISOString();

    // Non-destructive update: NEVER deletes announcement_receipts
    await db
      .prepare(
        `UPDATE announcements
         SET title_zh = ?, title_en = ?, body_zh = ?, body_en = ?,
             priority = ?, audience = ?,
             attachment_key = ?, attachment_name = ?, attachment_mime = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        nextTitleZh,
        nextTitleEn || nextTitleZh,
        nextBodyZh,
        nextBodyEn || nextBodyZh,
        nextPriority,
        nextAudience,
        nextAttachmentKey ?? null,
        nextAttachmentName ?? null,
        nextAttachmentMime ?? null,
        now,
        announcementId,
      )
      .run();

    return {
      id: existing.id,
      classId: existing.class_id,
      audience: nextAudience,
      titleZh: nextTitleZh,
      titleEn: nextTitleEn || nextTitleZh,
      bodyZh: nextBodyZh,
      bodyEn: nextBodyEn || nextBodyZh,
      priority: nextPriority,
      isPinned: existing.is_pinned === 1,
      authorId: existing.author_user_id,
      authorName: existing.author_name,
      authorNameEn: existing.author_name_en,
      publishedAt: existing.published_at,
      updatedAt: now,
      lastRemindedAt: existing.last_reminded_at ?? null,
      attachmentKey: nextAttachmentKey ?? null,
      attachmentName: nextAttachmentName ?? null,
      attachmentMime: nextAttachmentMime ?? null,
    };
  }

  async remindUnreadParents(
    user: AuthUser,
    announcementId: string,
    parentIds?: string[],
  ): Promise<RemindAnnouncementUnreadResponse> {
    await this.ensureCanManageAnnouncement(user, announcementId);
    const db = this.requireDb();

    const ann = await db
      .prepare(
        `SELECT id, school_id, class_id, title_zh, title_en, body_zh, last_reminded_at
         FROM announcements WHERE id = ? LIMIT 1`,
      )
      .bind(announcementId)
      .first<{
        id: string;
        school_id: string;
        class_id: string | null;
        title_zh: string;
        title_en: string;
        body_zh: string;
        last_reminded_at: string | null;
      }>();

    if (!ann) {
      throw new WorkbenchError(404, "NOT_FOUND", "Announcement not found");
    }

    const COOLDOWN_MS = 5 * 60 * 1000;
    const isBulkAll = !Array.isArray(parentIds) || parentIds.length === 0;
    if (isBulkAll && ann.last_reminded_at) {
      const elapsed = Date.now() - Date.parse(ann.last_reminded_at);
      if (elapsed >= 0 && elapsed < COOLDOWN_MS) {
        const retryAfterSeconds = Math.ceil((COOLDOWN_MS - elapsed) / 1000);
        throw new WorkbenchError(
          429,
          "REMIND_COOLDOWN",
          `Please wait ${retryAfterSeconds}s before reminding unread parents again`,
          { retryAfterSeconds },
        );
      }
    }

    const receipts = await this.getAnnouncementReceipts(user, announcementId);
    const unreadSet = new Map(receipts.unacknowledged.map((u) => [u.parentId, u]));

    const targetParents =
      Array.isArray(parentIds) && parentIds.length > 0
        ? parentIds
            .map((pid) => unreadSet.get(pid))
            .filter((item): item is AnnouncementReceiptItem => Boolean(item))
        : receipts.unacknowledged;

    const now = new Date().toISOString();
    if (targetParents.length === 0) {
      return {
        announcementId,
        remindedCount: 0,
        remindedParentIds: [],
        lastRemindedAt: ann.last_reminded_at ?? now,
      };
    }

    const snippet = ann.body_zh.slice(0, 80);
    const subject = `[公告催读] ${ann.title_zh}`;
    const body = `您好，请查收并确认已读班级/校园公告《${ann.title_zh}》：${snippet}${ann.body_zh.length > 80 ? "..." : ""} / Reminder to read announcement: "${ann.title_en}".`;

    const batchStmts: D1PreparedStatement[] = targetParents.map((p) =>
      db
        .prepare(
          `INSERT INTO home_school_messages
             (id, school_id, class_id, sender_user_id, recipient_user_id, student_user_id, subject, body, created_at)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
        )
        .bind(
          `msg_${crypto.randomUUID().slice(0, 10)}`,
          user.schoolId,
          ann.class_id ?? null,
          user.id,
          p.parentId,
          subject,
          body,
          now,
        ),
    );

    if (isBulkAll) {
      batchStmts.push(
        db
          .prepare("UPDATE announcements SET last_reminded_at = ? WHERE id = ?")
          .bind(now, announcementId),
      );
    }

    await db.batch(batchStmts);

    return {
      announcementId,
      remindedCount: targetParents.length,
      remindedParentIds: targetParents.map((p) => p.parentId),
      lastRemindedAt: now,
    };
  }

  async acknowledgeAnnouncement(
    user: AuthUser,
    announcementId: string,
  ): Promise<{ announcementId: string; acknowledged: boolean; acknowledgedAt: string }> {
    const db = this.requireDb();
    const ann = await db
      .prepare("SELECT id, school_id, class_id, audience FROM announcements WHERE id = ? LIMIT 1")
      .bind(announcementId)
      .first<{
        id: string;
        school_id: string;
        class_id: string | null;
        audience: "all" | "teachers" | "students" | "parents";
      }>();

    if (!ann) {
      throw new WorkbenchError(404, "NOT_FOUND", "Announcement not found");
    }
    if (ann.school_id !== user.schoolId) {
      throw new WorkbenchError(403, "FORBIDDEN", "Not authorized to access this announcement");
    }

    if (ann.class_id) {
      const canRead = await this.canReadClass(user, ann.class_id);
      if (!canRead) {
        throw new WorkbenchError(403, "FORBIDDEN", "You do not have access to this class announcement");
      }
    } else {
      if (user.role === "parent" && ann.audience !== "all" && ann.audience !== "parents") {
        throw new WorkbenchError(403, "FORBIDDEN", "Not authorized to acknowledge this announcement");
      }
      if (user.role === "student" && ann.audience !== "all" && ann.audience !== "students") {
        throw new WorkbenchError(403, "FORBIDDEN", "Not authorized to acknowledge this announcement");
      }
    }

    const now = new Date().toISOString();
    await db
      .prepare(
        `INSERT OR IGNORE INTO announcement_receipts (announcement_id, user_id, acknowledged_at)
         VALUES (?, ?, ?)`,
      )
      .bind(announcementId, user.id, now)
      .run();

    const receipt = await db
      .prepare(
        `SELECT acknowledged_at FROM announcement_receipts
         WHERE announcement_id = ? AND user_id = ? LIMIT 1`,
      )
      .bind(announcementId, user.id)
      .first<{ acknowledged_at: string }>();

    return {
      announcementId,
      acknowledged: true,
      acknowledgedAt: receipt?.acknowledged_at ?? now,
    };
  }

  async getAnnouncementReceipts(
    user: AuthUser,
    announcementId: string,
  ): Promise<AnnouncementReceiptsResponse> {
    const ann = await this.ensureCanManageAnnouncement(user, announcementId);
    const db = this.requireDb();

    const targetRows = ann.class_id
      ? await db
          .prepare(
            `SELECT DISTINCT p.id AS parent_id, p.display_name AS parent_name, p.display_name_en AS parent_name_en,
                    s.display_name AS student_name, s.display_name_en AS student_name_en
             FROM class_enrollments ce
             JOIN parent_student_links psl ON psl.student_user_id = ce.student_user_id
             JOIN users p ON p.id = psl.parent_user_id
             JOIN users s ON s.id = psl.student_user_id
             WHERE ce.class_id = ?
             ORDER BY p.display_name ASC`,
          )
          .bind(ann.class_id)
          .all<{
            parent_id: string;
            parent_name: string;
            parent_name_en: string;
            student_name: string;
            student_name_en: string;
          }>()
      : await db
          .prepare(
            `SELECT DISTINCT p.id AS parent_id, p.display_name AS parent_name, p.display_name_en AS parent_name_en,
                    s.display_name AS student_name, s.display_name_en AS student_name_en
             FROM parent_student_links psl
             JOIN users p ON p.id = psl.parent_user_id
             JOIN users s ON s.id = psl.student_user_id
             WHERE p.school_id = ?
             ORDER BY p.display_name ASC`,
          )
          .bind(user.schoolId)
          .all<{
            parent_id: string;
            parent_name: string;
            parent_name_en: string;
            student_name: string;
            student_name_en: string;
          }>();

    const receiptRows = await db
      .prepare(
        `SELECT user_id, acknowledged_at
         FROM announcement_receipts
         WHERE announcement_id = ?`,
      )
      .bind(announcementId)
      .all<{ user_id: string; acknowledged_at: string }>();

    const receiptMap = new Map<string, string>();
    for (const r of receiptRows.results ?? []) {
      receiptMap.set(r.user_id, r.acknowledged_at);
    }

    const parentMap = new Map<string, AnnouncementReceiptItem>();
    for (const row of targetRows.results ?? []) {
      const existing = parentMap.get(row.parent_id);
      if (existing) {
        if (!existing.studentNames.includes(row.student_name)) {
          existing.studentNames.push(row.student_name);
        }
        if (!existing.studentNamesEn.includes(row.student_name_en)) {
          existing.studentNamesEn.push(row.student_name_en);
        }
      } else {
        const ackAt = receiptMap.get(row.parent_id) ?? null;
        parentMap.set(row.parent_id, {
          parentId: row.parent_id,
          parentName: row.parent_name,
          parentNameEn: row.parent_name_en,
          studentNames: [row.student_name],
          studentNamesEn: [row.student_name_en],
          acknowledged: Boolean(ackAt),
          acknowledgedAt: ackAt,
        });
      }
    }

    const acknowledged: AnnouncementReceiptItem[] = [];
    const unacknowledged: AnnouncementReceiptItem[] = [];
    for (const item of parentMap.values()) {
      if (item.acknowledged) {
        acknowledged.push(item);
      } else {
        unacknowledged.push(item);
      }
    }

    acknowledged.sort((a, b) => (b.acknowledgedAt ?? "").localeCompare(a.acknowledgedAt ?? ""));

    return {
      announcementId,
      acknowledgedCount: acknowledged.length,
      targetParentCount: parentMap.size,
      acknowledged,
      unacknowledged,
    };
  }
}

// -------------------- Row Types & Mappers --------------------

interface LessonPlanRow {
  id: string;
  school_id: string;
  class_id: string | null;
  teacher_user_id: string;
  stage: K12Stage;
  grade_level: number;
  subject: string;
  topic: string;
  duration_minutes: number;
  objectives_json: string;
  key_points_json: string;
  difficult_points_json: string;
  teaching_flow_json: string;
  differentiated_exercises_json: string;
  attachment_keys_json: string;
  notes: string;
  ai_provider: string | null;
  ai_model: string | null;
  textbook_id?: string | null;
  chapter_id?: string | null;
  textbook_title?: string | null;
  textbook_title_en?: string | null;
  chapter_title?: string | null;
  chapter_title_en?: string | null;
  created_at: string;
  updated_at: string;
}

function mapLessonPlanRow(row: LessonPlanRow): LessonPlanItem {
  return {
    id: row.id,
    classId: row.class_id,
    teacherUserId: row.teacher_user_id,
    stage: row.stage,
    gradeLevel: row.grade_level,
    subject: row.subject,
    topic: row.topic,
    durationMinutes: row.duration_minutes,
    objectives: safeParseJson<string[]>(row.objectives_json, []),
    keyPoints: safeParseJson<string[]>(row.key_points_json, []),
    difficultPoints: safeParseJson<string[]>(row.difficult_points_json, []),
    teachingFlow: safeParseJson<LessonPlanFlowStep[]>(row.teaching_flow_json, []),
    differentiatedExercises: safeParseJson<LessonPlanExercise[]>(
      row.differentiated_exercises_json,
      [],
    ),
    attachmentKeys: safeParseJson<string[]>(row.attachment_keys_json, []),
    notes: row.notes,
    aiProvider: row.ai_provider,
    aiModel: row.ai_model,
    textbookId: row.textbook_id ?? null,
    chapterId: row.chapter_id ?? null,
    textbookTitle: row.textbook_title ?? null,
    textbookTitleEn: row.textbook_title_en ?? null,
    chapterTitle: row.chapter_title ?? null,
    chapterTitleEn: row.chapter_title_en ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface AssignmentRow {
  id: string;
  course_id: string;
  class_id: string;
  title_zh: string;
  title_en: string;
  description_zh: string;
  description_en: string;
  assignment_type: "homework" | "quiz";
  attachment_key: string | null;
  questions_json: string;
  rubric_json: string;
  due_at: string;
  publish_at?: string | null;
  time_limit_minutes?: number | null;
  max_score: number;
  status: "draft" | "published" | "closed";
  course_name_zh: string;
  course_name_en: string;
  submitted_count: number;
  textbook_id?: string | null;
  chapter_id?: string | null;
  textbook_title?: string | null;
  textbook_title_en?: string | null;
  chapter_title?: string | null;
  chapter_title_en?: string | null;
  knowledge_points_json?: string;
}

interface SubmissionRow {
  id: string;
  assignment_id: string;
  student_user_id: string;
  student_name: string;
  student_name_en: string;
  student_email: string;
  content: string;
  answers_json?: string | null;
  rubric_scores_json?: string | null;
  attachment_key: string | null;
  score: number | null;
  feedback: string | null;
  status: SubmissionStatus;
  submitted_at: string | null;
  graded_at: string | null;
  returned_at?: string | null;
  return_reason?: string | null;
  revision_count?: number | null;
  ai_suggested_score: number | null;
  ai_feedback_json: string | null;
}

function mapSubmissionRow(row: SubmissionRow): SubmissionItem {
  return {
    id: row.id,
    assignmentId: row.assignment_id,
    studentUserId: row.student_user_id,
    studentName: row.student_name,
    studentNameEn: row.student_name_en,
    studentEmail: row.student_email,
    content: row.content,
    quizAnswers: safeParseJson<QuizAnswerItem[]>(row.answers_json, []),
    rubricScores: safeParseJson<RubricScoreItem[]>(row.rubric_scores_json, []),
    attachmentKey: row.attachment_key ?? null,
    score: row.score,
    feedback: row.feedback,
    status: row.status,
    submittedAt: row.submitted_at,
    gradedAt: row.graded_at,
    returnedAt: row.returned_at ?? null,
    returnReason: row.return_reason ?? null,
    revisionCount: row.revision_count ?? 0,
    aiSuggestedScore: row.ai_suggested_score ?? null,
    aiFeedback: safeParseJson<AIGradeSuggestion | null>(row.ai_feedback_json, null),
  };
}

interface TimetableSlotRow {
  id: string;
  school_id: string;
  class_id: string;
  class_name?: string | null;
  class_name_en?: string | null;
  teacher_user_id: string;
  teacher_name?: string | null;
  teacher_name_en?: string | null;
  day_of_week: DayOfWeek;
  period_label: string;
  start_time: string;
  end_time: string;
  subject: string;
  room: string;
  note: string;
  created_at: string;
  updated_at: string;
}

function mapTimetableRow(row: TimetableSlotRow): TimetableSlot {
  return {
    id: row.id,
    classId: row.class_id,
    className: row.class_name ?? undefined,
    classNameEn: row.class_name_en ?? undefined,
    teacherUserId: row.teacher_user_id,
    teacherName: row.teacher_name ?? undefined,
    teacherNameEn: row.teacher_name_en ?? undefined,
    dayOfWeek: row.day_of_week,
    periodLabel: row.period_label,
    startTime: row.start_time,
    endTime: row.end_time,
    subject: row.subject,
    room: row.room,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface TeacherLeaveRequestRow {
  id: string;
  school_id: string;
  class_id: string;
  class_name: string;
  class_name_en: string;
  student_id: string;
  student_name: string;
  student_name_en: string;
  parent_id: string;
  parent_name: string;
  parent_name_en: string;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  reason: string;
  attachment_key: string | null;
  attachment_name: string | null;
  status: LeaveRequestStatus;
  reviewer_id: string | null;
  reviewer_name: string | null;
  reviewer_name_en: string | null;
  review_note: string;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

function mapTeacherLeaveRequestRow(row: TeacherLeaveRequestRow): LeaveRequest {
  return {
    id: row.id,
    schoolId: row.school_id,
    classId: row.class_id,
    className: row.class_name,
    classNameEn: row.class_name_en,
    studentId: row.student_id,
    studentName: row.student_name,
    studentNameEn: row.student_name_en,
    parentId: row.parent_id,
    parentName: row.parent_name,
    parentNameEn: row.parent_name_en,
    leaveType: row.leave_type,
    startDate: row.start_date,
    endDate: row.end_date,
    reason: row.reason,
    attachmentKey: row.attachment_key,
    attachmentName: row.attachment_name,
    status: row.status,
    reviewerId: row.reviewer_id,
    reviewerName: row.reviewer_name,
    reviewerNameEn: row.reviewer_name_en,
    reviewNote: row.review_note ?? "",
    reviewedAt: row.reviewed_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function enumerateIsoDateRange(startDate: string, endDate: string): string[] {
  const result: string[] = [];
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
    return result;
  }
  const cursor = new Date(start.getTime());
  while (cursor <= end && result.length < 35) {
    result.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return result;
}

async function runD1BatchChunked(
  db: D1Database,
  statements: D1PreparedStatement[],
  chunkSize = 50,
): Promise<void> {
  if (statements.length === 0) {
    return;
  }
  const size = Math.max(1, chunkSize);
  for (let i = 0; i < statements.length; i += size) {
    await db.batch(statements.slice(i, i + size));
  }
}
