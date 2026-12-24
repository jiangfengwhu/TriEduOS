import {
  computeRetrievability,
  reviewMistakeCard,
  scoreRatioToFsrsRating,
} from "../../shared/fsrs-engine";
import {
  computeScoreDistribution,
  computeScoreTrendRegression,
} from "../../shared/stats-engine";
import type {
  AIGradeSuggestion,
  AIProviderId,
  AnnouncementItem,
  AssignmentQuestion,
  AssignmentRubricItem,
  AttendanceItem,
  AuthUser,
  CreateMistakeRequest,
  CreateTutorSessionRequest,
  DayOfWeek,
  DueMistakesResponse,
  FsrsRating,
  ImportMistakeResponse,
  K12Stage,
  LessonPlanExercise,
  Locale,
  MistakeDifficulty,
  MistakeMasteryStatus,
  MistakeNotebookItem,
  PracticeAnswerResult,
  PracticeQuestionItem,
  QuizAnswerItem,
  RubricScoreItem,
  SchoolClassSummary,
  ScoreTrendPoint,
  StartAssignmentResponse,
  StorageObjectSummary,
  StudentAssignmentDetail,
  StudentHubResponse,
  StudentLessonMaterial,
  StudentPracticeSession,
  StudentProgressResponse,
  StudentSubmitAssignmentRequest,
  StudentTimetableSlot,
  SubjectMasteryItem,
  SubmissionItem,
  TutorMessageItem,
  TutorSessionDetail,
  TutorSessionItem,
  UpdateMistakeRequest,
} from "../../shared/types";
import type { AIProviderRegistry } from "../ai/registry";
import { gradePracticeSubjectiveAnswer } from "../ai/structured";
import { AuthService } from "../auth/service";
import { KnowledgeOerService } from "./knowledge-oer";
import { WorkbenchError } from "./teacher-workbench";
import { TextbookCurriculumService } from "./textbook-curriculum";

const VALID_DAYS: readonly DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const VALID_DIFFICULTIES: readonly MistakeDifficulty[] = ["easy", "medium", "hard"];
const VALID_MASTERY_STATUSES: readonly MistakeMasteryStatus[] = [
  "unmastered",
  "reviewing",
  "mastered",
];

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

function normalizeAnswerForCheck(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s,.;:!?'"()[\]{}，。；：！？、“”‘’（）【】]/g, "")
    .trim();
}

function extractOptionLetter(text: string): string | null {
  const trimmed = text.trim();
  if (/^[A-Fa-f]$/.test(trimmed)) return trimmed.toUpperCase();
  const match = trimmed.match(/^([A-Fa-f])\s*[.、:：)\]]/);
  return match ? match[1].toUpperCase() : null;
}

function stripOptionPrefix(text: string): string {
  return text.trim().replace(/^[A-Fa-f]\s*[.、:：)\]]\s*/, "").trim();
}

function gradeMultipleChoiceAnswer(
  studentAnswer: string,
  question: PracticeQuestionItem,
): boolean {
  const trimmedStudent = studentAnswer.trim();
  const trimmedRef = question.referenceAnswer.trim();
  if (!trimmedStudent || !trimmedRef) return false;

  const normStudent = normalizeAnswerForCheck(trimmedStudent);
  const normRef = normalizeAnswerForCheck(trimmedRef);
  if (normStudent === normRef) return true;

  const options = Array.isArray(question.options) ? question.options : [];

  // Resolve the canonical correct option (both letter and stripped body) if options exist
  const refLetter = extractOptionLetter(trimmedRef);
  const refBodyNorm = normalizeAnswerForCheck(stripOptionPrefix(trimmedRef));

  let matchedOption: string | null = null;
  let matchedOptionIndex = -1;
  for (let i = 0; i < options.length; i++) {
    const opt = options[i] ?? "";
    const optLetter = extractOptionLetter(opt) ?? String.fromCharCode(65 + i);
    const optNorm = normalizeAnswerForCheck(opt);
    const optBodyNorm = normalizeAnswerForCheck(stripOptionPrefix(opt));
    if (
      optNorm === normRef ||
      (refBodyNorm && optBodyNorm === refBodyNorm) ||
      (refLetter && optLetter === refLetter)
    ) {
      matchedOption = opt;
      matchedOptionIndex = i;
      break;
    }
  }

  const studentLetter = extractOptionLetter(trimmedStudent);
  const studentBodyNorm = normalizeAnswerForCheck(stripOptionPrefix(trimmedStudent));

  if (matchedOption !== null) {
    const canonicalLetter =
      extractOptionLetter(matchedOption) ?? String.fromCharCode(65 + matchedOptionIndex);
    const canonicalNorm = normalizeAnswerForCheck(matchedOption);
    const canonicalBodyNorm = normalizeAnswerForCheck(stripOptionPrefix(matchedOption));

    // Exact match on full option text or stripped body
    if (normStudent === canonicalNorm || (studentBodyNorm && studentBodyNorm === canonicalBodyNorm)) {
      return true;
    }
    // Exact match on option letter ONLY when student submitted a letter-labeled option (e.g. "B" or "B. ...")
    if (studentLetter && studentLetter === canonicalLetter) {
      // If student provided text after the letter, verify it doesn't contradict the canonical body
      if (!studentBodyNorm || studentBodyNorm === canonicalBodyNorm) {
        return true;
      }
    }
    return false;
  }

  // Fallback when no options list is present
  if (refLetter && studentLetter && refLetter === studentLetter) {
    return true;
  }
  return Boolean(refBodyNorm && studentBodyNorm && refBodyNorm === studentBodyNorm);
}

const KEYWORD_STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "that",
  "with",
  "this",
  "from",
  "into",
  "then",
  "than",
  "when",
  "what",
  "which",
  "where",
  "have",
  "will",
  "your",
  "answer",
  "because",
  "therefore",
  "所以",
  "因为",
  "然后",
  "可以",
  "应该",
  "答案",
  "解析",
  "步骤",
  "我们",
  "一个",
  "这个",
  "就是",
]);

function extractKeyPoints(referenceAnswer: string): string[] {
  const tokens = new Set<string>();
  const lower = referenceAnswer.toLowerCase();

  // Extract math expressions / numbers (e.g. x=2, 3/4, -5, 90)
  const mathMatches = lower.match(/[a-z]\s*=\s*-?\d+(?:\.\d+)?|-?\d+(?:\.\d+)?(?:\/\d+)?/g) ?? [];
  for (const m of mathMatches) {
    const cleaned = m.replace(/\s+/g, "");
    if (cleaned) tokens.add(cleaned);
  }

  // Extract English words (>= 3 chars)
  const enMatches = lower.match(/[a-z]{3,}/g) ?? [];
  for (const w of enMatches) {
    if (!KEYWORD_STOP_WORDS.has(w)) tokens.add(w);
  }

  // Extract Chinese phrases/keywords (split by punctuation & connectors)
  const cjkSegments = referenceAnswer.match(/[\u4e00-\u9fff]{2,}/g) ?? [];
  for (const seg of cjkSegments) {
    if (seg.length <= 4) {
      if (!KEYWORD_STOP_WORDS.has(seg)) tokens.add(seg);
    } else {
      // Break long CJK clauses into meaningful 2-char bigrams for resilient key-point matching
      for (let i = 0; i <= seg.length - 2; i += 2) {
        const piece = seg.slice(i, i + 2);
        if (!KEYWORD_STOP_WORDS.has(piece)) tokens.add(piece);
      }
    }
  }

  return [...tokens].slice(0, 12);
}

function gradeSubjectiveByKeyPoints(
  studentAnswer: string,
  question: PracticeQuestionItem,
): { isCorrect: boolean; earnedPoints: number; feedback: string } {
  const normStudent = normalizeAnswerForCheck(studentAnswer);
  const normRef = normalizeAnswerForCheck(question.referenceAnswer);

  if (!normStudent) {
    return {
      isCorrect: false,
      earnedPoints: 0,
      feedback: `未作答，建议对照解析复盘关键步骤：${question.explanation}`,
    };
  }

  if (normRef && (normStudent === normRef || normStudent.includes(normRef))) {
    return {
      isCorrect: true,
      earnedPoints: question.points,
      feedback: "回答正确，思路清晰！",
    };
  }

  const keyPoints = extractKeyPoints(question.referenceAnswer);
  if (keyPoints.length === 0) {
    return {
      isCorrect: false,
      earnedPoints: 0,
      feedback: `建议对照解析复盘关键步骤：${question.explanation}`,
    };
  }

  const normalizedStudentLower = studentAnswer.toLowerCase().replace(/\s+/g, "");
  let matchedCount = 0;
  for (const kp of keyPoints) {
    if (normalizedStudentLower.includes(kp) || normStudent.includes(normalizeAnswerForCheck(kp))) {
      matchedCount++;
    }
  }

  const hitRatio = matchedCount / keyPoints.length;
  if (hitRatio >= 0.75 && matchedCount >= 1) {
    return {
      isCorrect: true,
      earnedPoints: question.points,
      feedback: "回答准确，关键要点已覆盖！",
    };
  }

  if (hitRatio >= 0.4 && (matchedCount >= 2 || keyPoints.length <= 2)) {
    return {
      isCorrect: false,
      earnedPoints: Math.round(question.points * hitRatio),
      feedback: `答出了部分要点，建议结合解析补全细节：${question.explanation}`,
    };
  }

  return {
    isCorrect: false,
    earnedPoints: 0,
    feedback: `核心要点未命中，建议对照解析重新梳理：${question.explanation}`,
  };
}

export class StudentLearningHubService {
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

  private ensureStudent(user: AuthUser): void {
    if (user.role !== "student") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only students can access this resource");
    }
  }

  async getEnrolledClassIds(studentId: string): Promise<string[]> {
    const db = this.requireDb();
    const rows = await db
      .prepare("SELECT class_id FROM class_enrollments WHERE student_user_id = ?")
      .bind(studentId)
      .all<{ class_id: string }>();
    return (rows.results ?? []).map((r) => r.class_id);
  }

  async isEnrolledInClass(studentId: string, classId: string): Promise<boolean> {
    const db = this.requireDb();
    const row = await db
      .prepare("SELECT id FROM class_enrollments WHERE class_id = ? AND student_user_id = ? LIMIT 1")
      .bind(classId, studentId)
      .first<{ id: string }>();
    return Boolean(row);
  }

  // ==================== Unified Student Hub ====================

  async getStudentHub(
    student: AuthUser,
    allR2Materials: StorageObjectSummary[] | Promise<StorageObjectSummary[]>,
  ): Promise<StudentHubResponse> {
    this.ensureStudent(student);
    const db = this.requireDb();
    const enrolledClasses = await this.authService.listClassesForUser(student);
    const classIds = enrolledClasses.map((c) => c.id);
    const hasClasses = classIds.length > 0;
    const placeholders = classIds.map(() => "?").join(", ");
    const nowIso = new Date().toISOString();

    // Execute all independent hub queries in a single D1 batch round-trip
    const batchStmts: D1PreparedStatement[] = [];
    let asgIdx = -1;
    let importedIdx = -1;
    let matIdx = -1;
    let ttIdx = -1;
    let courseIdx = -1;

    if (hasClasses) {
      asgIdx = batchStmts.length;
      batchStmts.push(
        db
          .prepare(
            `SELECT a.id, a.course_id, a.class_id, a.title_zh, a.title_en, a.description_zh, a.description_en,
                    a.assignment_type, a.attachment_key, a.questions_json, a.rubric_json,
                    a.due_at, a.publish_at, a.time_limit_minutes, a.max_score, a.status,
                    a.textbook_id, a.chapter_id, a.knowledge_points_json,
                    tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en, ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en,
                    sc.name_zh AS course_name_zh, sc.name_en AS course_name_en,
                    gc.class_name, gc.class_name_en,
                    s.id AS submission_id, s.content AS submission_content, s.answers_json AS submission_answers_json,
                    s.rubric_scores_json AS submission_rubric_scores_json,
                    s.attachment_key AS submission_attachment_key, s.status AS submission_status,
                    s.score, s.feedback, s.ai_suggested_score, s.ai_feedback_json,
                    s.submitted_at, s.graded_at, s.started_at, s.flagged_question_ids_json,
                    s.returned_at, s.return_reason, s.revision_count
             FROM assignments a
             JOIN subjects_courses sc ON sc.id = a.course_id
             JOIN grades_classes gc ON gc.id = a.class_id
             LEFT JOIN textbooks tb ON tb.id = a.textbook_id
             LEFT JOIN textbook_chapters ch ON ch.id = a.chapter_id
             LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = ?
             WHERE a.class_id IN (${placeholders})
               AND a.status != 'draft'
               AND (a.publish_at IS NULL OR a.publish_at <= ?)
             ORDER BY a.due_at ASC, a.created_at DESC
             LIMIT 100`,
          )
          .bind(student.id, ...classIds, nowIso),
      );

      importedIdx = batchStmts.length;
      batchStmts.push(
        db
          .prepare(
            `SELECT submission_id, COUNT(*) AS cnt
             FROM student_mistakes
             WHERE student_user_id = ? AND submission_id IS NOT NULL
             GROUP BY submission_id`,
          )
          .bind(student.id),
      );

      matIdx = batchStmts.length;
      batchStmts.push(
        db
          .prepare(
            `SELECT lp.id, lp.class_id, lp.stage, lp.grade_level, lp.subject, lp.topic,
                    lp.duration_minutes, lp.objectives_json, lp.key_points_json, lp.difficult_points_json,
                    lp.differentiated_exercises_json, lp.attachment_keys_json, lp.notes, lp.updated_at,
                    gc.class_name, gc.class_name_en,
                    u.display_name AS teacher_name, u.display_name_en AS teacher_name_en
             FROM lesson_plans lp
             JOIN grades_classes gc ON gc.id = lp.class_id
             JOIN users u ON u.id = lp.teacher_user_id
             WHERE lp.school_id = ? AND lp.class_id IN (${placeholders})
             ORDER BY lp.updated_at DESC
             LIMIT 60`,
          )
          .bind(student.schoolId, ...classIds),
      );

      ttIdx = batchStmts.length;
      batchStmts.push(
        db
          .prepare(
            `SELECT ts.*, gc.class_name, gc.class_name_en
             FROM class_timetable_slots ts
             JOIN grades_classes gc ON gc.id = ts.class_id
             WHERE ts.school_id = ? AND ts.class_id IN (${placeholders})`,
          )
          .bind(student.schoolId, ...classIds),
      );

      courseIdx = batchStmts.length;
      batchStmts.push(
        db
          .prepare(`SELECT id FROM subjects_courses WHERE class_id IN (${placeholders})`)
          .bind(...classIds),
      );
    }

    const annIdx = batchStmts.length;
    batchStmts.push(
      db
        .prepare(
          `SELECT an.id, an.class_id, an.author_user_id, an.audience, an.title_zh, an.title_en,
                  an.body_zh, an.body_en, an.priority, an.is_pinned, an.published_at,
                  an.attachment_key, an.attachment_name, an.attachment_mime, an.updated_at, an.last_reminded_at,
                  u.display_name AS author_name, u.display_name_en AS author_name_en
           FROM announcements an
           JOIN users u ON u.id = an.author_user_id
           WHERE an.school_id = ?
             AND an.audience IN ('all', 'students')
           ORDER BY an.is_pinned DESC, an.published_at DESC
           LIMIT 50`,
        )
        .bind(student.schoolId),
    );

    const mistakesStatusIdx = batchStmts.length;
    batchStmts.push(
      db
        .prepare(
          `SELECT mastery_status, COUNT(*) AS cnt
           FROM student_mistakes
           WHERE student_user_id = ?
           GROUP BY mastery_status`,
        )
        .bind(student.id),
    );

    const mistakesDueIdx = batchStmts.length;
    batchStmts.push(
      db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM student_mistakes
           WHERE student_user_id = ?
             AND (due_at IS NULL OR due_at <= ?)`,
        )
        .bind(student.id, nowIso),
    );

    const [batchResults, resolvedR2Materials] = await Promise.all([
      db.batch(batchStmts),
      Promise.resolve(allR2Materials),
    ]);

    // Map assignments
    const importedCountMap = new Map<string, number>();
    if (importedIdx >= 0) {
      for (const r of (batchResults[importedIdx]?.results ?? []) as Array<{
        submission_id: string;
        cnt: number;
      }>) {
        importedCountMap.set(r.submission_id, Number(r.cnt) || 0);
      }
    }

    const assignments: StudentAssignmentDetail[] =
      asgIdx >= 0
        ? ((batchResults[asgIdx]?.results ?? []) as StudentAssignmentRow[]).map((row) =>
            this.mapStudentAssignmentRow(row, nowIso, importedCountMap),
          )
        : [];

    // Map lesson materials
    const materials: StudentLessonMaterial[] =
      matIdx >= 0
        ? ((batchResults[matIdx]?.results ?? []) as StudentLessonMaterialRow[]).map((row) => ({
            id: row.id,
            classId: row.class_id,
            className: row.class_name,
            classNameEn: row.class_name_en,
            teacherName: row.teacher_name,
            teacherNameEn: row.teacher_name_en,
            stage: row.stage,
            gradeLevel: row.grade_level,
            subject: row.subject,
            topic: row.topic,
            durationMinutes: row.duration_minutes,
            objectives: safeParseJson<string[]>(row.objectives_json, []),
            keyPoints: safeParseJson<string[]>(row.key_points_json, []),
            difficultPoints: safeParseJson<string[]>(row.difficult_points_json, []),
            differentiatedExercises: safeParseJson<LessonPlanExercise[]>(
              row.differentiated_exercises_json,
              [],
            ),
            attachmentKeys: safeParseJson<string[]>(row.attachment_keys_json, []),
            notes: row.notes,
            updatedAt: row.updated_at,
          }))
        : [];

    // Map timetable
    const timetable: StudentTimetableSlot[] =
      ttIdx >= 0
        ? ((batchResults[ttIdx]?.results ?? []) as StudentTimetableSlotRow[])
            .map((row) => ({
              id: row.id,
              classId: row.class_id,
              className: row.class_name,
              classNameEn: row.class_name_en,
              teacherUserId: row.teacher_user_id,
              dayOfWeek: row.day_of_week,
              periodLabel: row.period_label,
              startTime: row.start_time,
              endTime: row.end_time,
              subject: row.subject,
              room: row.room,
              note: row.note,
              createdAt: row.created_at,
              updatedAt: row.updated_at,
            }))
            .sort((a, b) => {
              const d = dayOrder(a.dayOfWeek) - dayOrder(b.dayOfWeek);
              if (d !== 0) return d;
              return a.startTime.localeCompare(b.startTime);
            })
        : [];

    // Map announcements
    const allowedClassIdSet = new Set(classIds);
    const announcements: AnnouncementItem[] = (
      (batchResults[annIdx]?.results ?? []) as AnnouncementRow[]
    )
      .filter((row) => !row.class_id || allowedClassIdSet.has(row.class_id))
      .map((row) => ({
        id: row.id,
        classId: row.class_id,
        audience: row.audience,
        titleZh: row.title_zh,
        titleEn: row.title_en,
        bodyZh: row.body_zh,
        bodyEn: row.body_en,
        priority: row.priority,
        isPinned: Boolean(row.is_pinned),
        authorId: row.author_user_id,
        authorName: row.author_name,
        authorNameEn: row.author_name_en,
        publishedAt: row.published_at,
        updatedAt: row.updated_at ?? null,
        lastRemindedAt: row.last_reminded_at ?? null,
        attachmentKey: row.attachment_key ?? null,
        attachmentName: row.attachment_name ?? null,
        attachmentMime: row.attachment_mime ?? null,
      }));

    // Map mistakes summary
    let unmastered = 0;
    let reviewing = 0;
    let mastered = 0;
    for (const r of (batchResults[mistakesStatusIdx]?.results ?? []) as Array<{
      mastery_status: MistakeMasteryStatus;
      cnt: number;
    }>) {
      const c = Number(r.cnt) || 0;
      if (r.mastery_status === "unmastered") unmastered = c;
      else if (r.mastery_status === "reviewing") reviewing = c;
      else if (r.mastery_status === "mastered") mastered = c;
    }
    const dueRow = (batchResults[mistakesDueIdx]?.results?.[0] ?? null) as { cnt: number } | null;
    const mistakesSummary = {
      total: unmastered + reviewing + mastered,
      unmastered,
      reviewing,
      mastered,
      dueCount: Number(dueRow?.cnt ?? 0),
    };

    // Filter R2 lesson materials to those matching enrolled courses/classes or general school demo materials
    const allowedCourseIds = new Set(
      courseIdx >= 0
        ? ((batchResults[courseIdx]?.results ?? []) as Array<{ id: string }>).map((r) => r.id)
        : [],
    );
    const r2Materials = resolvedR2Materials.filter((item) => {
      if (item.category !== "lesson-materials") return false;
      if (classIds.length === 0) return false;
      // Match by scope segment: schools/{schoolId}/lesson-materials/{scopeId}/...
      const parts = item.key.split("/");
      const scopeId = parts[3] ?? "";
      return (
        allowedCourseIds.has(scopeId) ||
        allowedClassIdSet.has(scopeId) ||
        scopeId === "general"
      );
    });

    return {
      enrolledClasses,
      assignments,
      materials,
      r2Materials,
      timetable,
      announcements,
      mistakesSummary,
    };
  }

  // ==================== Published Assignments & Submissions ====================

  private mapStudentAssignmentRow(
    row: StudentAssignmentRow,
    nowIso: string,
    importedCountMap: Map<string, number>,
  ): StudentAssignmentDetail {
    const subStatus = row.submission_status ?? "pending";
    const isOverdue =
      Boolean(row.due_at) &&
      nowIso > row.due_at &&
      (subStatus === "pending" || subStatus === "late");

    return {
      id: row.id,
      courseId: row.course_id,
      classId: row.class_id,
      className: row.class_name,
      classNameEn: row.class_name_en,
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
      timeLimitMinutes: row.time_limit_minutes ?? null,
      maxScore: row.max_score,
      status: row.status,
      submissionId: row.submission_id ?? null,
      submissionContent: row.submission_content ?? "",
      quizAnswers: safeParseJson<QuizAnswerItem[]>(row.submission_answers_json, []),
      rubricScores: safeParseJson<RubricScoreItem[]>(row.submission_rubric_scores_json, []),
      submissionAttachmentKey: row.submission_attachment_key ?? null,
      submissionStatus: subStatus,
      score: row.score ?? null,
      feedback: row.feedback ?? null,
      returnedAt: row.returned_at ?? null,
      returnReason: row.return_reason ?? null,
      revisionCount: row.revision_count ?? 0,
      aiSuggestedScore: row.ai_suggested_score ?? null,
      aiFeedback: safeParseJson<AIGradeSuggestion | null>(row.ai_feedback_json, null),
      submittedAt: row.submitted_at ?? null,
      gradedAt: row.graded_at ?? null,
      startedAt: row.started_at ?? null,
      flaggedQuestionIds: safeParseJson<string[]>(row.flagged_question_ids_json, []),
      isOverdue,
      importedMistakeCount: row.submission_id ? (importedCountMap.get(row.submission_id) ?? 0) : 0,
      textbookId: row.textbook_id ?? null,
      chapterId: row.chapter_id ?? null,
      textbookTitle: row.textbook_title ?? null,
      textbookTitleEn: row.textbook_title_en ?? null,
      chapterTitle: row.chapter_title ?? null,
      chapterTitleEn: row.chapter_title_en ?? null,
      knowledgePoints: safeParseJson<string[]>(row.knowledge_points_json, []),
    };
  }

  async listStudentAssignments(
    student: AuthUser,
    preloadedClassIds?: string[],
    options?: { limit?: number },
  ): Promise<StudentAssignmentDetail[]> {
    this.ensureStudent(student);
    const db = this.requireDb();
    const classIds =
      preloadedClassIds !== undefined
        ? preloadedClassIds
        : await this.getEnrolledClassIds(student.id);
    if (classIds.length === 0) return [];

    const limitVal =
      options?.limit && Number.isFinite(options.limit)
        ? Math.min(500, Math.max(1, Math.floor(options.limit)))
        : 100;
    const placeholders = classIds.map(() => "?").join(", ");
    const nowIso = new Date().toISOString();

    const [asgRes, importedRes] = await db.batch([
      db
        .prepare(
          `SELECT a.id, a.course_id, a.class_id, a.title_zh, a.title_en, a.description_zh, a.description_en,
                  a.assignment_type, a.attachment_key, a.questions_json, a.rubric_json,
                  a.due_at, a.publish_at, a.time_limit_minutes, a.max_score, a.status,
                  a.textbook_id, a.chapter_id, a.knowledge_points_json,
                  tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en, ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en,
                  sc.name_zh AS course_name_zh, sc.name_en AS course_name_en,
                  gc.class_name, gc.class_name_en,
                  s.id AS submission_id, s.content AS submission_content, s.answers_json AS submission_answers_json,
                  s.rubric_scores_json AS submission_rubric_scores_json,
                  s.attachment_key AS submission_attachment_key, s.status AS submission_status,
                  s.score, s.feedback, s.ai_suggested_score, s.ai_feedback_json,
                  s.submitted_at, s.graded_at, s.started_at, s.flagged_question_ids_json,
                  s.returned_at, s.return_reason, s.revision_count
           FROM assignments a
           JOIN subjects_courses sc ON sc.id = a.course_id
           JOIN grades_classes gc ON gc.id = a.class_id
           LEFT JOIN textbooks tb ON tb.id = a.textbook_id
           LEFT JOIN textbook_chapters ch ON ch.id = a.chapter_id
           LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = ?
           WHERE a.class_id IN (${placeholders})
             AND a.status != 'draft'
             AND (a.publish_at IS NULL OR a.publish_at <= ?)
           ORDER BY a.due_at ASC, a.created_at DESC
           LIMIT ?`,
        )
        .bind(student.id, ...classIds, nowIso, limitVal),
      db
        .prepare(
          `SELECT submission_id, COUNT(*) AS cnt
           FROM student_mistakes
           WHERE student_user_id = ? AND submission_id IS NOT NULL
           GROUP BY submission_id`,
        )
        .bind(student.id),
    ]);

    const importedCountMap = new Map<string, number>();
    for (const r of (importedRes?.results ?? []) as Array<{ submission_id: string; cnt: number }>) {
      importedCountMap.set(r.submission_id, Number(r.cnt) || 0);
    }

    return ((asgRes?.results ?? []) as StudentAssignmentRow[]).map((row) =>
      this.mapStudentAssignmentRow(row, nowIso, importedCountMap),
    );
  }

  async startAssignmentAttempt(
    student: AuthUser,
    assignmentId: string,
  ): Promise<StartAssignmentResponse> {
    this.ensureStudent(student);
    const db = this.requireDb();
    const asg = await db
      .prepare(
        "SELECT id, class_id, status, due_at, publish_at, time_limit_minutes FROM assignments WHERE id = ? LIMIT 1",
      )
      .bind(assignmentId)
      .first<{
        id: string;
        class_id: string;
        status: string;
        due_at: string;
        publish_at: string | null;
        time_limit_minutes: number | null;
      }>();

    if (!asg) {
      throw new WorkbenchError(404, "NOT_FOUND", "Assignment not found");
    }
    const enrolled = await this.isEnrolledInClass(student.id, asg.class_id);
    if (!enrolled) {
      throw new WorkbenchError(403, "FORBIDDEN", "You are not enrolled in this class");
    }

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    if (asg.status !== "published" || (asg.publish_at && asg.publish_at > nowIso)) {
      throw new WorkbenchError(400, "ASSIGNMENT_NOT_OPEN", "Assignment is not open");
    }

    const existing = await db
      .prepare(
        "SELECT id, started_at, flagged_question_ids_json FROM submissions WHERE assignment_id = ? AND student_user_id = ? LIMIT 1",
      )
      .bind(assignmentId, student.id)
      .first<{ id: string; started_at: string | null; flagged_question_ids_json: string | null }>();

    const submissionId = existing?.id ?? `sub_${crypto.randomUUID().slice(0, 10)}`;
    const startedAt = existing?.started_at ?? nowIso;
    const flaggedQuestionIds = safeParseJson<string[]>(existing?.flagged_question_ids_json, []);

    if (!existing) {
      await db
        .prepare(
          `INSERT INTO submissions (id, assignment_id, student_user_id, content, answers_json, status, started_at, flagged_question_ids_json)
           VALUES (?, ?, ?, '', '[]', 'pending', ?, '[]')`,
        )
        .bind(submissionId, assignmentId, student.id, startedAt)
        .run();
    } else if (!existing.started_at) {
      await db
        .prepare("UPDATE submissions SET started_at = ? WHERE id = ?")
        .bind(startedAt, submissionId)
        .run();
    }

    const deadlineAt =
      asg.time_limit_minutes && asg.time_limit_minutes > 0
        ? new Date(Date.parse(startedAt) + asg.time_limit_minutes * 60_000).toISOString()
        : null;

    return {
      submissionId,
      assignmentId,
      startedAt,
      timeLimitMinutes: asg.time_limit_minutes ?? null,
      deadlineAt,
      serverNow: nowIso,
      flaggedQuestionIds,
    };
  }

  async submitStudentAssignment(
    student: AuthUser,
    assignmentId: string,
    input: StudentSubmitAssignmentRequest,
  ): Promise<SubmissionItem & { quizAnswers: QuizAnswerItem[]; flaggedQuestionIds?: string[] }> {
    this.ensureStudent(student);

    const quizAnswers: QuizAnswerItem[] = Array.isArray(input.quizAnswers)
      ? input.quizAnswers
          .filter((a) => a && typeof a.questionId === "string" && typeof a.answer === "string")
          .map((a) => ({ questionId: a.questionId.trim(), answer: a.answer.trim() }))
          .filter((a) => a.questionId && a.answer)
      : [];

    const flaggedQuestionIds = Array.isArray(input.flaggedQuestionIds)
      ? input.flaggedQuestionIds.map((id) => String(id).trim()).filter(Boolean)
      : undefined;

    let content = input.content?.trim() ?? "";
    if (!content && quizAnswers.length > 0) {
      content = quizAnswers
        .map((a, idx) => `Q${idx + 1} (${a.questionId}): ${a.answer}`)
        .join("\n");
    }
    if (!content && !input.attachmentKey) {
      throw new WorkbenchError(
        400,
        "VALIDATION_ERROR",
        "Submission content, quiz answers, or file attachment is required",
      );
    }

    const db = this.requireDb();
    const asg = await db
      .prepare(
        "SELECT id, class_id, status, due_at, publish_at, time_limit_minutes, max_score, questions_json, knowledge_points_json FROM assignments WHERE id = ? LIMIT 1",
      )
      .bind(assignmentId)
      .first<{
        id: string;
        class_id: string;
        status: string;
        due_at: string;
        publish_at: string | null;
        time_limit_minutes: number | null;
        max_score: number;
        questions_json: string | null;
        knowledge_points_json: string | null;
      }>();

    if (!asg) {
      throw new WorkbenchError(404, "NOT_FOUND", "Assignment not found");
    }

    const enrolled = await this.isEnrolledInClass(student.id, asg.class_id);
    if (!enrolled) {
      throw new WorkbenchError(403, "FORBIDDEN", "You are not enrolled in this class");
    }

    const nowDate = new Date();
    const now = nowDate.toISOString();
    if (asg.status !== "published" || (asg.publish_at && asg.publish_at > now)) {
      throw new WorkbenchError(400, "ASSIGNMENT_NOT_OPEN", "Assignment is not open for submission");
    }

    const existing = await db
      .prepare(
        "SELECT id, status, attachment_key, revision_count, started_at, flagged_question_ids_json FROM submissions WHERE assignment_id = ? AND student_user_id = ? LIMIT 1",
      )
      .bind(assignmentId, student.id)
      .first<{
        id: string;
        status: string;
        attachment_key: string | null;
        revision_count: number;
        started_at: string | null;
        flagged_question_ids_json: string | null;
      }>();

    if (existing && existing.status === "graded") {
      throw new WorkbenchError(
        409,
        "ALREADY_GRADED",
        "This submission has already been graded and cannot be modified",
      );
    }

    // Server-authoritative time limit check (with 30s network grace window)
    let isTimerExceeded = false;
    if (asg.time_limit_minutes && asg.time_limit_minutes > 0 && existing?.started_at) {
      const deadlineMs = Date.parse(existing.started_at) + asg.time_limit_minutes * 60_000 + 30_000;
      if (nowDate.getTime() > deadlineMs) {
        isTimerExceeded = true;
      }
    }

    const isLate = Boolean((asg.due_at && now > asg.due_at) || isTimerExceeded);

    // Objective multiple-choice auto-grading
    const questions = safeParseJson<AssignmentQuestion[]>(asg.questions_json, []);
    const mcQuestionsWithKey = questions.filter(
      (q) => q.type === "multiple-choice" && Boolean(q.answerKey?.trim()),
    );
    const allAutoGradable =
      questions.length > 0 && mcQuestionsWithKey.length === questions.length;

    let autoScore: number | null = null;
    let autoFeedbackText: string | null = null;
    let gradedAt: string | null = null;
    let status: "submitted" | "late" | "graded" = isLate ? "late" : "submitted";

    if (mcQuestionsWithKey.length > 0 && quizAnswers.length > 0) {
      const answerMap = new Map(quizAnswers.map((a) => [a.questionId, a.answer]));
      let earned = 0;
      let totalMcPoints = 0;
      let correctCount = 0;
      for (const q of mcQuestionsWithKey) {
        totalMcPoints += q.points || 0;
        const rawAns = (answerMap.get(q.id) ?? "").trim();
        const isCorrect = gradeObjectiveAssignmentQuestion(rawAns, q);
        if (isCorrect) {
          earned += q.points || 0;
          correctCount += 1;
        }
      }
      if (allAutoGradable) {
        const scaledScore =
          totalMcPoints > 0 ? Math.round((earned / totalMcPoints) * asg.max_score) : earned;
        autoScore = Math.min(asg.max_score, Math.max(0, scaledScore));
        status = "graded";
        gradedAt = now;
        autoFeedbackText = isTimerExceeded
          ? `超时自动交卷 · 客观题自动批改：答对 ${correctCount}/${mcQuestionsWithKey.length} 题（${autoScore}/${asg.max_score} 分）`
          : `客观题自动批改：答对 ${correctCount}/${mcQuestionsWithKey.length} 题（${autoScore}/${asg.max_score} 分）`;
      }
    }

    const id = existing?.id || `sub_${crypto.randomUUID().slice(0, 10)}`;
    const nextAttachmentKey =
      input.attachmentKey === undefined ? (existing?.attachment_key ?? null) : input.attachmentKey;
    const nextRevisionCount =
      existing && existing.status === "returned"
        ? (existing.revision_count ?? 0) + 1
        : (existing?.revision_count ?? 0);
    const nextFlagsJson =
      flaggedQuestionIds !== undefined
        ? JSON.stringify(flaggedQuestionIds)
        : (existing?.flagged_question_ids_json ?? "[]");

    await db
      .prepare(
        `INSERT INTO submissions (
          id, assignment_id, student_user_id, content, answers_json, attachment_key,
          score, feedback, status, submitted_at, graded_at, revision_count, flagged_question_ids_json
        )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(assignment_id, student_user_id) DO UPDATE SET
           content = excluded.content,
           answers_json = excluded.answers_json,
           attachment_key = excluded.attachment_key,
           score = COALESCE(excluded.score, submissions.score),
           feedback = COALESCE(excluded.feedback, submissions.feedback),
           status = excluded.status,
           submitted_at = excluded.submitted_at,
           graded_at = COALESCE(excluded.graded_at, submissions.graded_at),
           returned_at = NULL,
           revision_count = excluded.revision_count,
           flagged_question_ids_json = excluded.flagged_question_ids_json`,
      )
      .bind(
        id,
        assignmentId,
        student.id,
        content,
        JSON.stringify(quizAnswers),
        nextAttachmentKey,
        autoScore,
        autoFeedbackText,
        status,
        now,
        gradedAt,
        nextRevisionCount,
        nextFlagsJson,
      )
      .run();

    // Update BKT mastery when auto-graded
    if (autoScore !== null && asg.max_score > 0) {
      const kps = safeParseJson<string[]>(asg.knowledge_points_json, []);
      const passed = autoScore / asg.max_score >= 0.7;
      const kgSvc = new KnowledgeOerService(this.db);
      for (const kp of kps) {
        await kgSvc.recordKnowledgeObservationByName(student, kp, passed).catch(() => null);
      }
    }

    const row = await db
      .prepare(
        `SELECT s.id, s.assignment_id, s.student_user_id, s.content, s.answers_json, s.attachment_key,
                s.score, s.feedback, s.status, s.submitted_at, s.graded_at,
                s.returned_at, s.return_reason, s.revision_count,
                s.ai_suggested_score, s.ai_feedback_json,
                u.display_name AS student_name, u.display_name_en AS student_name_en, u.email AS student_email
         FROM submissions s
         JOIN users u ON u.id = s.student_user_id
         WHERE s.assignment_id = ? AND s.student_user_id = ?
         LIMIT 1`,
      )
      .bind(assignmentId, student.id)
      .first<SubmissionWithAnswersRow>();

    return {
      id: row!.id,
      assignmentId: row!.assignment_id,
      studentUserId: row!.student_user_id,
      studentName: row!.student_name,
      studentNameEn: row!.student_name_en,
      studentEmail: row!.student_email,
      content: row!.content,
      quizAnswers: safeParseJson<QuizAnswerItem[]>(row!.answers_json, []),
      attachmentKey: row!.attachment_key ?? null,
      score: row!.score,
      feedback: row!.feedback,
      status: row!.status,
      submittedAt: row!.submitted_at,
      gradedAt: row!.graded_at,
      returnedAt: row!.returned_at ?? null,
      returnReason: row!.return_reason ?? null,
      revisionCount: row!.revision_count ?? 0,
      aiSuggestedScore: row!.ai_suggested_score ?? null,
      aiFeedback: safeParseJson<AIGradeSuggestion | null>(row!.ai_feedback_json, null),
      flaggedQuestionIds: safeParseJson<string[]>(nextFlagsJson, []),
    };
  }

  async unsubmitAssignment(
    student: AuthUser,
    assignmentId: string,
  ): Promise<SubmissionItem & { quizAnswers: QuizAnswerItem[] }> {
    this.ensureStudent(student);
    const db = this.requireDb();

    const asg = await db
      .prepare("SELECT id, class_id, status FROM assignments WHERE id = ? LIMIT 1")
      .bind(assignmentId)
      .first<{ id: string; class_id: string; status: string }>();

    if (!asg) {
      throw new WorkbenchError(404, "NOT_FOUND", "Assignment not found");
    }

    const enrolled = await this.isEnrolledInClass(student.id, asg.class_id);
    if (!enrolled) {
      throw new WorkbenchError(403, "FORBIDDEN", "You are not enrolled in this class");
    }

    const existing = await db
      .prepare(
        "SELECT id, status FROM submissions WHERE assignment_id = ? AND student_user_id = ? LIMIT 1",
      )
      .bind(assignmentId, student.id)
      .first<{ id: string; status: string }>();

    if (!existing) {
      throw new WorkbenchError(404, "NOT_FOUND", "Submission not found");
    }
    if (existing.status === "graded") {
      throw new WorkbenchError(
        409,
        "ALREADY_GRADED",
        "Graded submissions cannot be unsubmitted",
      );
    }
    if (existing.status !== "submitted" && existing.status !== "late") {
      throw new WorkbenchError(
        400,
        "CANNOT_UNSUBMIT",
        "Only submitted or late submissions can be unsubmitted",
      );
    }

    await db
      .prepare(
        "UPDATE submissions SET status = 'pending', submitted_at = NULL WHERE id = ?",
      )
      .bind(existing.id)
      .run();

    const row = await db
      .prepare(
        `SELECT s.id, s.assignment_id, s.student_user_id, s.content, s.answers_json, s.attachment_key,
                s.score, s.feedback, s.status, s.submitted_at, s.graded_at,
                s.returned_at, s.return_reason, s.revision_count,
                s.ai_suggested_score, s.ai_feedback_json,
                u.display_name AS student_name, u.display_name_en AS student_name_en, u.email AS student_email
         FROM submissions s
         JOIN users u ON u.id = s.student_user_id
         WHERE s.id = ? LIMIT 1`,
      )
      .bind(existing.id)
      .first<SubmissionWithAnswersRow>();

    return {
      id: row!.id,
      assignmentId: row!.assignment_id,
      studentUserId: row!.student_user_id,
      studentName: row!.student_name,
      studentNameEn: row!.student_name_en,
      studentEmail: row!.student_email,
      content: row!.content,
      quizAnswers: safeParseJson<QuizAnswerItem[]>(row!.answers_json, []),
      attachmentKey: row!.attachment_key ?? null,
      score: row!.score,
      feedback: row!.feedback,
      status: row!.status,
      submittedAt: row!.submitted_at,
      gradedAt: row!.graded_at,
      returnedAt: row!.returned_at ?? null,
      returnReason: row!.return_reason ?? null,
      revisionCount: row!.revision_count ?? 0,
      aiSuggestedScore: row!.ai_suggested_score ?? null,
      aiFeedback: safeParseJson<AIGradeSuggestion | null>(row!.ai_feedback_json, null),
    };
  }

  // ==================== Mistake Notebook (智能错题本) ====================

  private async getMistakesCountSummary(studentId: string): Promise<{
    total: number;
    unmastered: number;
    reviewing: number;
    mastered: number;
    dueCount: number;
  }> {
    const db = this.requireDb();
    const rows = await db
      .prepare(
        `SELECT mastery_status, COUNT(*) AS cnt
         FROM student_mistakes
         WHERE student_user_id = ?
         GROUP BY mastery_status`,
      )
      .bind(studentId)
      .all<{ mastery_status: MistakeMasteryStatus; cnt: number }>();

    const nowIso = new Date().toISOString();
    const dueRow = await db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM student_mistakes
         WHERE student_user_id = ?
           AND (due_at IS NULL OR due_at <= ?)`,
      )
      .bind(studentId, nowIso)
      .first<{ cnt: number }>();

    let unmastered = 0;
    let reviewing = 0;
    let mastered = 0;
    for (const r of rows.results ?? []) {
      if (r.mastery_status === "unmastered") unmastered = r.cnt;
      if (r.mastery_status === "reviewing") reviewing = r.cnt;
      if (r.mastery_status === "mastered") mastered = r.cnt;
    }
    return {
      total: unmastered + reviewing + mastered,
      unmastered,
      reviewing,
      mastered,
      dueCount: Number(dueRow?.cnt) || 0,
    };
  }

  async listMistakes(
    student: AuthUser,
    filters?: {
      subject?: string;
      masteryStatus?: string;
      difficulty?: string;
      q?: string;
      dueOnly?: boolean;
    },
  ): Promise<MistakeNotebookItem[]> {
    this.ensureStudent(student);
    const db = this.requireDb();

    const clauses = ["m.student_user_id = ?"];
    const params: unknown[] = [student.id];

    if (filters?.subject?.trim()) {
      clauses.push("m.subject = ?");
      params.push(filters.subject.trim());
    }
    if (
      filters?.masteryStatus &&
      VALID_MASTERY_STATUSES.includes(filters.masteryStatus as MistakeMasteryStatus)
    ) {
      clauses.push("m.mastery_status = ?");
      params.push(filters.masteryStatus);
    }
    if (
      filters?.difficulty &&
      VALID_DIFFICULTIES.includes(filters.difficulty as MistakeDifficulty)
    ) {
      clauses.push("m.difficulty = ?");
      params.push(filters.difficulty);
    }
    if (filters?.q?.trim()) {
      const like = `%${filters.q.trim()}%`;
      clauses.push(
        "(m.question_text LIKE ? OR m.knowledge_point LIKE ? OR m.error_reason LIKE ? OR m.notes LIKE ? OR m.subject LIKE ?)",
      );
      params.push(like, like, like, like, like);
    }
    if (filters?.dueOnly) {
      clauses.push("(m.due_at IS NULL OR m.due_at <= ?)");
      params.push(new Date().toISOString());
    }

    const orderBy = filters?.dueOnly
      ? "ORDER BY COALESCE(m.due_at, m.created_at) ASC, m.updated_at DESC"
      : "ORDER BY m.updated_at DESC, m.created_at DESC";

    const rows = await db
      .prepare(
        `SELECT m.*, tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en, ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en
         FROM student_mistakes m
         LEFT JOIN textbooks tb ON tb.id = m.textbook_id
         LEFT JOIN textbook_chapters ch ON ch.id = m.chapter_id
         WHERE ${clauses.join(" AND ")}
         ${orderBy}`,
      )
      .bind(...params)
      .all<MistakeRow>();

    return (rows.results ?? []).map(mapMistakeRow);
  }

  async listDueMistakes(student: AuthUser): Promise<DueMistakesResponse> {
    this.ensureStudent(student);
    const items = await this.listMistakes(student, { dueOnly: true });
    const summary = await this.getMistakesCountSummary(student.id);
    return {
      items,
      dueCount: items.length,
      totalCount: summary.total,
    };
  }

  async reviewMistake(
    student: AuthUser,
    mistakeId: string,
    input: { rating: FsrsRating; elapsedMs?: number },
  ): Promise<MistakeNotebookItem> {
    this.ensureStudent(student);
    const rating = Number(input.rating) as FsrsRating;
    if (![1, 2, 3, 4].includes(rating)) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "rating must be 1 (Again), 2 (Hard), 3 (Good), or 4 (Easy)");
    }

    const existing = await this.getOwnedMistake(student, mistakeId);
    const nowDate = new Date();
    const nowIso = nowDate.toISOString();

    const outcome = reviewMistakeCard(
      {
        dueAt: existing.fsrs?.dueAt ?? existing.dueAt,
        fsrsState: existing.fsrs?.state ?? 0,
        fsrsStability: existing.fsrs?.stability ?? 0,
        fsrsDifficulty: existing.fsrs?.difficulty ?? 0,
        fsrsReps: existing.fsrs?.reps ?? 0,
        fsrsLapses: existing.fsrs?.lapses ?? 0,
        fsrsScheduledDays: existing.fsrs?.scheduledDays ?? 0,
        fsrsLearningSteps: existing.fsrs?.learningSteps ?? 0,
        fsrsLastReviewAt: existing.fsrs?.lastReviewAt ?? null,
      },
      rating,
      nowDate,
    );

    const db = this.requireDb();
    const logId = `mrl_${crypto.randomUUID().slice(0, 10)}`;

    await db.batch([
      db
        .prepare(
          `UPDATE student_mistakes SET
            due_at = ?,
            fsrs_state = ?,
            fsrs_stability = ?,
            fsrs_difficulty = ?,
            fsrs_reps = ?,
            fsrs_lapses = ?,
            fsrs_scheduled_days = ?,
            fsrs_learning_steps = ?,
            fsrs_last_review_at = ?,
            mastery_status = ?,
            practice_count = practice_count + 1,
            last_practiced_at = ?,
            updated_at = ?
           WHERE id = ? AND student_user_id = ?`,
        )
        .bind(
          outcome.fsrs.dueAt,
          outcome.fsrs.state,
          outcome.fsrs.stability,
          outcome.fsrs.difficulty,
          outcome.fsrs.reps,
          outcome.fsrs.lapses,
          outcome.fsrs.scheduledDays,
          outcome.fsrs.learningSteps,
          outcome.fsrs.lastReviewAt,
          outcome.derivedMasteryStatus,
          nowIso,
          nowIso,
          mistakeId,
          student.id,
        ),
      db
        .prepare(
          `INSERT INTO mistake_review_logs (
            id, mistake_id, student_user_id, school_id, rating,
            state_before, state_after, stability_after, difficulty_after,
            scheduled_days, due_after, elapsed_ms, source, reviewed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'flashcard', ?)`,
        )
        .bind(
          logId,
          mistakeId,
          student.id,
          student.schoolId,
          rating,
          outcome.stateBefore,
          outcome.fsrs.state,
          outcome.fsrs.stability,
          outcome.fsrs.difficulty,
          outcome.fsrs.scheduledDays,
          outcome.fsrs.dueAt ?? nowIso,
          input.elapsedMs !== undefined ? Math.max(0, Math.round(input.elapsedMs)) : null,
          nowIso,
        ),
    ]);

    // Update BKT mastery for linked knowledge point
    const kgSvc = new KnowledgeOerService(this.db);
    await kgSvc
      .recordKnowledgeObservationByName(student, existing.knowledgePoint, rating >= 3)
      .catch(() => null);

    return this.getOwnedMistake(student, mistakeId);
  }

  async getOwnedMistake(student: AuthUser, mistakeId: string): Promise<MistakeNotebookItem> {
    this.ensureStudent(student);
    const db = this.requireDb();
    const row = await db
      .prepare(
        `SELECT m.*, tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en, ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en
         FROM student_mistakes m
         LEFT JOIN textbooks tb ON tb.id = m.textbook_id
         LEFT JOIN textbook_chapters ch ON ch.id = m.chapter_id
         WHERE m.id = ? LIMIT 1`,
      )
      .bind(mistakeId)
      .first<MistakeRow>();

    if (!row) {
      throw new WorkbenchError(404, "NOT_FOUND", "Mistake entry not found");
    }
    if (row.student_user_id !== student.id) {
      throw new WorkbenchError(403, "FORBIDDEN", "You do not own this mistake entry");
    }
    return mapMistakeRow(row);
  }

  async createMistake(
    student: AuthUser,
    input: CreateMistakeRequest,
  ): Promise<MistakeNotebookItem> {
    this.ensureStudent(student);
    const subject = input.subject?.trim();
    const knowledgePoint = input.knowledgePoint?.trim();
    const questionText = input.questionText?.trim();
    if (!subject || !knowledgePoint || !questionText) {
      throw new WorkbenchError(
        400,
        "VALIDATION_ERROR",
        "subject, knowledgePoint, and questionText are required",
      );
    }

    if (input.classId) {
      const enrolled = await this.isEnrolledInClass(student.id, input.classId);
      if (!enrolled) {
        throw new WorkbenchError(403, "FORBIDDEN", "You are not enrolled in this class");
      }
    }

    const difficulty: MistakeDifficulty = VALID_DIFFICULTIES.includes(
      input.difficulty as MistakeDifficulty,
    )
      ? input.difficulty!
      : "medium";
    const masteryStatus: MistakeMasteryStatus = VALID_MASTERY_STATUSES.includes(
      input.masteryStatus as MistakeMasteryStatus,
    )
      ? input.masteryStatus!
      : "unmastered";

    const id = `mst_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const db = this.requireDb();

    await db
      .prepare(
        `INSERT INTO student_mistakes (
          id, school_id, student_user_id, class_id, course_id, assignment_id, submission_id,
          textbook_id, chapter_id, image_key, due_at,
          subject, knowledge_point, question_text, student_answer, correct_answer,
          error_reason, difficulty, mastery_status, notes, source_type, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
      )
      .bind(
        id,
        student.schoolId,
        student.id,
        input.classId ?? null,
        input.courseId ?? null,
        input.assignmentId ?? null,
        input.submissionId ?? null,
        input.textbookId ?? null,
        input.chapterId ?? null,
        input.imageKey ?? null,
        now,
        subject,
        knowledgePoint,
        questionText,
        input.studentAnswer?.trim() ?? "",
        input.correctAnswer?.trim() ?? "",
        input.errorReason?.trim() ?? "",
        difficulty,
        masteryStatus,
        input.notes?.trim() ?? "",
        now,
        now,
      )
      .run();

    return this.getOwnedMistake(student, id);
  }

  async importMistakeFromSubmission(
    student: AuthUser,
    input: {
      submissionId: string;
      questionId?: string;
      splitByQuestion?: boolean;
      knowledgePoint?: string;
      errorReason?: string;
      difficulty?: MistakeDifficulty;
    },
  ): Promise<ImportMistakeResponse> {
    this.ensureStudent(student);
    const submissionId = input.submissionId?.trim();
    if (!submissionId) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "submissionId is required");
    }

    const db = this.requireDb();
    const sub = await db
      .prepare(
        `SELECT s.id, s.assignment_id, s.student_user_id, s.content, s.answers_json, s.score, s.feedback,
                s.status, s.ai_feedback_json,
                a.class_id, a.course_id, a.title_zh, a.title_en, a.description_zh, a.questions_json, a.max_score,
                a.textbook_id, a.chapter_id,
                sc.name_zh AS course_name_zh
         FROM submissions s
         JOIN assignments a ON a.id = s.assignment_id
         JOIN subjects_courses sc ON sc.id = a.course_id
         WHERE s.id = ?
         LIMIT 1`,
      )
      .bind(submissionId)
      .first<{
        id: string;
        assignment_id: string;
        student_user_id: string;
        content: string;
        answers_json: string | null;
        score: number | null;
        feedback: string | null;
        status: string;
        ai_feedback_json: string | null;
        class_id: string;
        course_id: string;
        title_zh: string;
        title_en: string;
        description_zh: string;
        questions_json: string | null;
        max_score: number;
        textbook_id: string | null;
        chapter_id: string | null;
        course_name_zh: string;
      }>();

    if (!sub) {
      throw new WorkbenchError(404, "NOT_FOUND", "Submission not found");
    }
    if (sub.student_user_id !== student.id) {
      throw new WorkbenchError(
        403,
        "FORBIDDEN",
        "You can only import mistakes from your own submissions",
      );
    }

    const existingRows = await db
      .prepare(
        `SELECT m.*, tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en, ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en
         FROM student_mistakes m
         LEFT JOIN textbooks tb ON tb.id = m.textbook_id
         LEFT JOIN textbook_chapters ch ON ch.id = m.chapter_id
         WHERE m.student_user_id = ? AND m.submission_id = ?
         ORDER BY m.created_at ASC`,
      )
      .bind(student.id, sub.id)
      .all<MistakeRow>();
    const existingMistakes = (existingRows.results ?? []).map(mapMistakeRow);

    const questions = safeParseJson<AssignmentQuestion[]>(sub.questions_json, []);
    const quizAnswers = safeParseJson<QuizAnswerItem[]>(sub.answers_json, []);
    const quizAnswerMap = new Map(quizAnswers.map((qa) => [qa.questionId, qa.answer]));

    const aiFeedback = safeParseJson<AIGradeSuggestion | null>(sub.ai_feedback_json, null);
    const inferredKnowledgePoint =
      input.knowledgePoint?.trim() ||
      aiFeedback?.knowledgeGaps?.[0] ||
      sub.title_zh;
    const inferredErrorReason =
      input.errorReason?.trim() ||
      aiFeedback?.weaknesses?.join("；") ||
      sub.feedback ||
      "作业得分偏低，需复盘解题步骤与易错点";
    const difficulty: MistakeDifficulty = VALID_DIFFICULTIES.includes(
      input.difficulty as MistakeDifficulty,
    )
      ? input.difficulty!
      : sub.score !== null && sub.max_score > 0 && sub.score / sub.max_score < 0.7
        ? "hard"
        : "medium";
    const now = new Date().toISOString();

    const targetQuestionId = input.questionId?.trim();
    const shouldSplit =
      Boolean(targetQuestionId) ||
      (input.splitByQuestion !== false && questions.length >= 2);

    if (shouldSplit && questions.length > 0) {
      const targetQuestions = targetQuestionId
        ? questions.filter((q) => q.id === targetQuestionId)
        : questions;

      if (targetQuestionId && targetQuestions.length === 0) {
        throw new WorkbenchError(404, "NOT_FOUND", "Question not found in assignment");
      }

      const created: MistakeNotebookItem[] = [];
      const matchedExisting: MistakeNotebookItem[] = [];

      for (const q of targetQuestions) {
        const marker = `[Q:${q.id}]`;
        const already = existingMistakes.find(
          (m) => m.notes.includes(marker) || m.questionText.trim() === q.prompt.trim(),
        );
        if (already) {
          matchedExisting.push(already);
          continue;
        }

        const id = `mst_${crypto.randomUUID().slice(0, 10)}`;
        const studentAns = quizAnswerMap.get(q.id) ?? sub.content ?? "";
        const correctAns =
          q.answerKey?.trim() ||
          aiFeedback?.feedback ||
          sub.feedback ||
          "请结合老师评语与课堂例题梳理完整规范解法。";
        const scoreNote =
          sub.score !== null
            ? `${marker} 原作业《${sub.title_zh}》得分：${sub.score}/${sub.max_score}`
            : `${marker} 原作业《${sub.title_zh}》`;

        await db
          .prepare(
            `INSERT INTO student_mistakes (
              id, school_id, student_user_id, class_id, course_id, assignment_id, submission_id,
              textbook_id, chapter_id,
              subject, knowledge_point, question_text, student_answer, correct_answer,
              error_reason, difficulty, mastery_status, notes, source_type, due_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unmastered', ?, 'submission', ?, ?, ?)`,
          )
          .bind(
            id,
            student.schoolId,
            student.id,
            sub.class_id,
            sub.course_id,
            sub.assignment_id,
            sub.id,
            sub.textbook_id ?? null,
            sub.chapter_id ?? null,
            sub.course_name_zh,
            inferredKnowledgePoint,
            q.prompt,
            studentAns,
            correctAns,
            inferredErrorReason,
            difficulty,
            scoreNote,
            now,
            now,
            now,
          )
          .run();

        created.push(await this.getOwnedMistake(student, id));
      }

      if (created.length === 0) {
        const list = matchedExisting.length > 0 ? matchedExisting : existingMistakes;
        return {
          mistake: list[0],
          mistakes: list,
          createdCount: 0,
          alreadyImported: true,
        };
      }

      return {
        mistake: created[0],
        mistakes: created,
        createdCount: created.length,
        alreadyImported: false,
      };
    }

    // Non-split single-submission import -> deduplicate by submission_id
    if (existingMistakes.length > 0) {
      return {
        mistake: existingMistakes[0],
        mistakes: existingMistakes,
        createdCount: 0,
        alreadyImported: true,
      };
    }

    const id = `mst_${crypto.randomUUID().slice(0, 10)}`;
    const questionText = sub.description_zh
      ? `${sub.title_zh}：${sub.description_zh}`
      : sub.title_zh;
    const correctAnswer =
      aiFeedback?.feedback ||
      sub.feedback ||
      "请结合老师评语与课堂例题梳理完整规范解法。";

    await db
      .prepare(
        `INSERT INTO student_mistakes (
          id, school_id, student_user_id, class_id, course_id, assignment_id, submission_id,
          textbook_id, chapter_id,
          subject, knowledge_point, question_text, student_answer, correct_answer,
          error_reason, difficulty, mastery_status, notes, source_type, due_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'unmastered', ?, 'submission', ?, ?, ?)`,
      )
      .bind(
        id,
        student.schoolId,
        student.id,
        sub.class_id,
        sub.course_id,
        sub.assignment_id,
        sub.id,
        sub.textbook_id ?? null,
        sub.chapter_id ?? null,
        sub.course_name_zh,
        inferredKnowledgePoint,
        questionText,
        sub.content || "",
        correctAnswer,
        inferredErrorReason,
        difficulty,
        sub.score !== null ? `原作业得分：${sub.score}/${sub.max_score}` : "",
        now,
        now,
        now,
      )
      .run();

    const created = await this.getOwnedMistake(student, id);
    return {
      mistake: created,
      mistakes: [created],
      createdCount: 1,
      alreadyImported: false,
    };
  }

  async updateMistake(
    student: AuthUser,
    mistakeId: string,
    input: UpdateMistakeRequest,
  ): Promise<MistakeNotebookItem> {
    const existing = await this.getOwnedMistake(student, mistakeId);
    const subject = input.subject !== undefined ? input.subject.trim() : existing.subject;
    const knowledgePoint =
      input.knowledgePoint !== undefined ? input.knowledgePoint.trim() : existing.knowledgePoint;
    const questionText =
      input.questionText !== undefined ? input.questionText.trim() : existing.questionText;

    if (!subject || !knowledgePoint || !questionText) {
      throw new WorkbenchError(
        400,
        "VALIDATION_ERROR",
        "subject, knowledgePoint, and questionText cannot be empty",
      );
    }

    const difficulty: MistakeDifficulty =
      input.difficulty && VALID_DIFFICULTIES.includes(input.difficulty)
        ? input.difficulty
        : existing.difficulty;
    const masteryStatus: MistakeMasteryStatus =
      input.masteryStatus && VALID_MASTERY_STATUSES.includes(input.masteryStatus)
        ? input.masteryStatus
        : existing.masteryStatus;

    const now = new Date().toISOString();
    const db = this.requireDb();

    await db
      .prepare(
        `UPDATE student_mistakes SET
          textbook_id = ?, chapter_id = ?, image_key = ?,
          subject = ?, knowledge_point = ?, question_text = ?,
          student_answer = ?, correct_answer = ?, error_reason = ?,
          difficulty = ?, mastery_status = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        input.textbookId !== undefined ? input.textbookId : existing.textbookId ?? null,
        input.chapterId !== undefined ? input.chapterId : existing.chapterId ?? null,
        input.imageKey !== undefined ? input.imageKey : existing.imageKey ?? null,
        subject,
        knowledgePoint,
        questionText,
        input.studentAnswer !== undefined ? input.studentAnswer.trim() : existing.studentAnswer,
        input.correctAnswer !== undefined ? input.correctAnswer.trim() : existing.correctAnswer,
        input.errorReason !== undefined ? input.errorReason.trim() : existing.errorReason,
        difficulty,
        masteryStatus,
        input.notes !== undefined ? input.notes.trim() : existing.notes,
        now,
        mistakeId,
      )
      .run();

    return this.getOwnedMistake(student, mistakeId);
  }

  async deleteMistake(student: AuthUser, mistakeId: string): Promise<void> {
    await this.getOwnedMistake(student, mistakeId);
    const db = this.requireDb();
    await db.prepare("DELETE FROM student_mistakes WHERE id = ?").bind(mistakeId).run();
  }

  // ==================== Personalized Practice Sessions ("举一反三") ====================

  async listPracticeSessions(
    student: AuthUser,
    mistakeId?: string,
  ): Promise<StudentPracticeSession[]> {
    this.ensureStudent(student);
    const db = this.requireDb();

    const query = mistakeId
      ? db
          .prepare(
            `SELECT * FROM student_practice_sessions
             WHERE student_user_id = ? AND mistake_id = ?
             ORDER BY created_at DESC LIMIT 20`,
          )
          .bind(student.id, mistakeId)
      : db
          .prepare(
            `SELECT * FROM student_practice_sessions
             WHERE student_user_id = ?
             ORDER BY created_at DESC LIMIT 30`,
          )
          .bind(student.id);

    const rows = await query.all<PracticeSessionRow>();
    return (rows.results ?? []).map(mapPracticeSessionRow);
  }

  async savePracticeSession(
    student: AuthUser,
    input: {
      mistakeId: string | null;
      textbookId?: string | null;
      chapterId?: string | null;
      subject: string;
      knowledgePoint: string;
      title: string;
      questions: PracticeQuestionItem[];
      aiProvider: string;
      aiModel: string;
    },
  ): Promise<StudentPracticeSession> {
    this.ensureStudent(student);
    const db = this.requireDb();
    const id = `prc_${crypto.randomUUID().slice(0, 10)}`;
    const maxScore = input.questions.reduce((sum, q) => sum + (q.points || 0), 0) || 100;
    const now = new Date().toISOString();

    await db
      .prepare(
        `INSERT INTO student_practice_sessions (
          id, school_id, student_user_id, mistake_id, textbook_id, chapter_id, subject, knowledge_point,
          title, questions_json, answers_json, max_score, status, ai_provider, ai_model, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, 'in_progress', ?, ?, ?)`,
      )
      .bind(
        id,
        student.schoolId,
        student.id,
        input.mistakeId,
        input.textbookId ?? null,
        input.chapterId ?? null,
        input.subject,
        input.knowledgePoint,
        input.title,
        JSON.stringify(input.questions),
        maxScore,
        input.aiProvider,
        input.aiModel,
        now,
      )
      .run();

    const row = await db
      .prepare("SELECT * FROM student_practice_sessions WHERE id = ? LIMIT 1")
      .bind(id)
      .first<PracticeSessionRow>();

    return mapPracticeSessionRow(row!);
  }

  async submitPracticeSession(
    student: AuthUser,
    sessionId: string,
    answers: QuizAnswerItem[],
    aiContext?: {
      registry?: AIProviderRegistry;
      provider?: AIProviderId;
      model?: string;
      apiKey?: string;
      baseUrl?: string;
      locale?: Locale;
    },
  ): Promise<{ session: StudentPracticeSession; updatedMistake?: MistakeNotebookItem }> {
    this.ensureStudent(student);
    if (!Array.isArray(answers) || answers.length === 0) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "answers must be a non-empty array");
    }

    const db = this.requireDb();
    const row = await db
      .prepare("SELECT * FROM student_practice_sessions WHERE id = ? LIMIT 1")
      .bind(sessionId)
      .first<PracticeSessionRow>();

    if (!row) {
      throw new WorkbenchError(404, "NOT_FOUND", "Practice session not found");
    }
    if (row.student_user_id !== student.id) {
      throw new WorkbenchError(403, "FORBIDDEN", "You do not own this practice session");
    }

    const questions = safeParseJson<PracticeQuestionItem[]>(row.questions_json, []);
    const answerMap = new Map<string, string>();
    for (const a of answers) {
      if (a && typeof a.questionId === "string" && typeof a.answer === "string") {
        answerMap.set(a.questionId.trim(), a.answer.trim());
      }
    }

    const results = new Array<PracticeAnswerResult>(questions.length);
    const pendingAiTasks: Array<{
      index: number;
      question: PracticeQuestionItem;
      studentAnswer: string;
    }> = [];
    const canUseAiGrading = Boolean(aiContext?.registry && aiContext.provider !== "mock");

    for (let index = 0; index < questions.length; index += 1) {
      const q = questions[index];
      const studentAnswer = answerMap.get(q.id) ?? "";

      if (q.type === "multiple-choice") {
        const isCorrect = gradeMultipleChoiceAnswer(studentAnswer, q);
        const earnedPoints = isCorrect ? q.points : 0;
        results[index] = {
          questionId: q.id,
          studentAnswer,
          isCorrect,
          earnedPoints,
          maxPoints: q.points,
          feedback: isCorrect
            ? "回答正确，思路清晰！"
            : `选项有误，建议对照解析复盘关键步骤：${q.explanation}`,
        };
        continue;
      }

      // Subjective question: exact match -> AI semantic grading (bounded concurrency pool) -> deterministic key-point fallback
      const normStudent = normalizeAnswerForCheck(studentAnswer);
      const normRef = normalizeAnswerForCheck(q.referenceAnswer);

      if (!normStudent) {
        results[index] = {
          questionId: q.id,
          studentAnswer,
          isCorrect: false,
          earnedPoints: 0,
          maxPoints: q.points,
          feedback: `未作答，建议对照解析复盘关键步骤：${q.explanation}`,
        };
      } else if (normRef && (normStudent === normRef || normStudent.includes(normRef))) {
        results[index] = {
          questionId: q.id,
          studentAnswer,
          isCorrect: true,
          earnedPoints: q.points,
          maxPoints: q.points,
          feedback: "回答正确，思路清晰！",
        };
      } else if (canUseAiGrading) {
        pendingAiTasks.push({ index, question: q, studentAnswer });
      } else {
        const graded = gradeSubjectiveByKeyPoints(studentAnswer, q);
        results[index] = {
          questionId: q.id,
          studentAnswer,
          isCorrect: graded.isCorrect,
          earnedPoints: graded.earnedPoints,
          maxPoints: q.points,
          feedback: graded.feedback,
        };
      }
    }

    if (pendingAiTasks.length > 0 && aiContext?.registry) {
      const registry = aiContext.registry;
      await runWithConcurrency(
        pendingAiTasks,
        PRACTICE_AI_GRADING_CONCURRENCY,
        async ({ index, question: q, studentAnswer }) => {
          let aiGraded: { isCorrect: boolean; earnedPoints: number; feedback: string } | null =
            null;
          try {
            aiGraded = await gradePracticeSubjectiveAnswer(registry, {
              subject: row.subject,
              questionPrompt: q.prompt,
              referenceAnswer: q.referenceAnswer,
              explanation: q.explanation,
              studentAnswer,
              maxPoints: q.points,
              provider: aiContext.provider,
              model: aiContext.model,
              apiKey: aiContext.apiKey,
              baseUrl: aiContext.baseUrl,
              locale: aiContext.locale,
            });
          } catch {
            aiGraded = null;
          }
          const graded = aiGraded ?? gradeSubjectiveByKeyPoints(studentAnswer, q);
          results[index] = {
            questionId: q.id,
            studentAnswer,
            isCorrect: graded.isCorrect,
            earnedPoints: graded.earnedPoints,
            maxPoints: q.points,
            feedback: graded.feedback,
          };
        },
      );
    }

    let totalEarned = 0;
    for (const r of results) {
      totalEarned += r.earnedPoints;
    }

    const now = new Date().toISOString();
    await db
      .prepare(
        `UPDATE student_practice_sessions
         SET answers_json = ?, score = ?, status = 'completed', completed_at = ?
         WHERE id = ?`,
      )
      .bind(JSON.stringify(results), totalEarned, now, sessionId)
      .run();

    let updatedMistake: MistakeNotebookItem | undefined;
    const scoreRatio = row.max_score > 0 ? totalEarned / row.max_score : 0;
    if (row.mistake_id) {
      const mistakeRow = await db
        .prepare("SELECT * FROM student_mistakes WHERE id = ? AND student_user_id = ? LIMIT 1")
        .bind(row.mistake_id, student.id)
        .first<MistakeRow>();

      if (mistakeRow) {
        const mappedRating = scoreRatioToFsrsRating(scoreRatio);
        const nowDate = new Date(now);
        const outcome = reviewMistakeCard(
          {
            dueAt: mistakeRow.due_at,
            fsrsState: mistakeRow.fsrs_state,
            fsrsStability: mistakeRow.fsrs_stability,
            fsrsDifficulty: mistakeRow.fsrs_difficulty,
            fsrsReps: mistakeRow.fsrs_reps,
            fsrsLapses: mistakeRow.fsrs_lapses,
            fsrsScheduledDays: mistakeRow.fsrs_scheduled_days,
            fsrsLearningSteps: mistakeRow.fsrs_learning_steps,
            fsrsLastReviewAt: mistakeRow.fsrs_last_review_at,
          },
          mappedRating,
          nowDate,
        );
        const logId = `mrl_${crypto.randomUUID().slice(0, 10)}`;
        const practiceMasteryStatus =
          outcome.derivedMasteryStatus === "mastered" && scoreRatio >= 0.85
            ? "mastered"
            : "reviewing";

        await db.batch([
          db
            .prepare(
              `UPDATE student_mistakes
               SET practice_count = practice_count + 1,
                   last_practiced_at = ?,
                   mastery_status = ?,
                   due_at = ?,
                   fsrs_state = ?,
                   fsrs_stability = ?,
                   fsrs_difficulty = ?,
                   fsrs_reps = ?,
                   fsrs_lapses = ?,
                   fsrs_scheduled_days = ?,
                   fsrs_learning_steps = ?,
                   fsrs_last_review_at = ?,
                   updated_at = ?
               WHERE id = ?`,
            )
            .bind(
              now,
              practiceMasteryStatus,
              outcome.fsrs.dueAt,
              outcome.fsrs.state,
              outcome.fsrs.stability,
              outcome.fsrs.difficulty,
              outcome.fsrs.reps,
              outcome.fsrs.lapses,
              outcome.fsrs.scheduledDays,
              outcome.fsrs.learningSteps,
              outcome.fsrs.lastReviewAt,
              now,
              mistakeRow.id,
            ),
          db
            .prepare(
              `INSERT INTO mistake_review_logs (
                id, mistake_id, student_user_id, school_id, rating,
                state_before, state_after, stability_after, difficulty_after,
                scheduled_days, due_after, elapsed_ms, source, reviewed_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'practice', ?)`,
            )
            .bind(
              logId,
              mistakeRow.id,
              student.id,
              student.schoolId,
              mappedRating,
              outcome.stateBefore,
              outcome.fsrs.state,
              outcome.fsrs.stability,
              outcome.fsrs.difficulty,
              outcome.fsrs.scheduledDays,
              outcome.fsrs.dueAt ?? now,
              now,
            ),
        ]);

        updatedMistake = await this.getOwnedMistake(student, mistakeRow.id);
      }
    }

    // Update BKT mastery for the practiced knowledge point
    const kgSvc = new KnowledgeOerService(this.db);
    await kgSvc
      .recordKnowledgeObservationByName(student, row.knowledge_point, scoreRatio >= 0.7)
      .catch(() => null);

    const updatedSession = await db
      .prepare("SELECT * FROM student_practice_sessions WHERE id = ? LIMIT 1")
      .bind(sessionId)
      .first<PracticeSessionRow>();

    return {
      session: mapPracticeSessionRow(updatedSession!),
      updatedMistake,
    };
  }

  // ==================== Socratic AI Tutor Sessions (D1 Persisted) ====================

  async listTutorSessions(student: AuthUser): Promise<TutorSessionItem[]> {
    this.ensureStudent(student);
    const db = this.requireDb();
    const rows = await db
      .prepare(
        `SELECT s.*,
                tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en, ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en,
                (SELECT COUNT(*) FROM student_tutor_messages m WHERE m.session_id = s.id) AS message_count,
                (SELECT m2.content FROM student_tutor_messages m2 WHERE m2.session_id = s.id ORDER BY m2.created_at DESC LIMIT 1) AS last_message_preview
         FROM student_tutor_sessions s
         LEFT JOIN textbooks tb ON tb.id = s.textbook_id
         LEFT JOIN textbook_chapters ch ON ch.id = s.chapter_id
         WHERE s.student_user_id = ?
         ORDER BY s.updated_at DESC
         LIMIT 40`,
      )
      .bind(student.id)
      .all<TutorSessionRow>();

    return (rows.results ?? []).map(mapTutorSessionRow);
  }

  async createTutorSession(
    student: AuthUser,
    input: CreateTutorSessionRequest,
  ): Promise<TutorSessionDetail> {
    this.ensureStudent(student);
    const db = this.requireDb();

    let classId = input.classId ?? null;
    let subject = input.subject?.trim() ?? "";
    let title = input.title?.trim() ?? "";

    if (classId) {
      const enrolled = await this.isEnrolledInClass(student.id, classId);
      if (!enrolled) {
        throw new WorkbenchError(403, "FORBIDDEN", "You are not enrolled in this class");
      }
    }

    let textbookId = input.textbookId?.trim() || null;
    let chapterId = input.chapterId?.trim() || null;

    if (input.assignmentId) {
      const asg = await db
        .prepare(
          `SELECT a.id, a.class_id, a.title_zh, a.status, a.publish_at, a.textbook_id, a.chapter_id, sc.name_zh AS course_name_zh
           FROM assignments a
           JOIN subjects_courses sc ON sc.id = a.course_id
           WHERE a.id = ? LIMIT 1`,
        )
        .bind(input.assignmentId)
        .first<{
          id: string;
          class_id: string;
          title_zh: string;
          status: string;
          publish_at: string | null;
          textbook_id: string | null;
          chapter_id: string | null;
          course_name_zh: string;
        }>();
      const nowIso = new Date().toISOString();
      if (!asg || asg.status === "draft" || (asg.publish_at && asg.publish_at > nowIso)) {
        throw new WorkbenchError(404, "NOT_FOUND", "Assignment not found");
      }
      const enrolled = await this.isEnrolledInClass(student.id, asg.class_id);
      if (!enrolled) {
        throw new WorkbenchError(
          403,
          "FORBIDDEN",
          "You cannot start a tutor session for an unenrolled class assignment",
        );
      }
      classId = asg.class_id;
      if (!subject) subject = asg.course_name_zh;
      if (!title) title = `${asg.title_zh} · 苏格拉底引导`;
      if (!textbookId && asg.textbook_id) textbookId = asg.textbook_id;
      if (!chapterId && asg.chapter_id) chapterId = asg.chapter_id;
    }

    if (input.mistakeId) {
      const mistake = await this.getOwnedMistake(student, input.mistakeId);
      if (!classId) classId = mistake.classId;
      if (!subject) subject = mistake.subject;
      if (!title) title = `${mistake.knowledgePoint} · 错题苏格拉底引导`;
      if (!textbookId && mistake.textbookId) textbookId = mistake.textbookId;
      if (!chapterId && mistake.chapterId) chapterId = mistake.chapterId;
    }

    const knowledgePoint = input.knowledgePoint?.trim() ?? "";

    if (textbookId || chapterId) {
      const textbookSvc = new TextbookCurriculumService(this.db);
      const tbCtx = await textbookSvc.getTextbookChapterContext(textbookId, chapterId);
      if (tbCtx) {
        textbookId = tbCtx.textbookId;
        chapterId = tbCtx.chapterId ?? chapterId;
        if (!subject) subject = `${tbCtx.subjectZh} / ${tbCtx.subjectEn}`;
        if (!title) {
          title = tbCtx.chapterTitleZh
            ? `${tbCtx.chapterTitleZh}（${tbCtx.editionName}）· 苏格拉底学伴`
            : `${tbCtx.titleZh} · 苏格拉底学伴`;
        }
      }
    }

    const locale: Locale = input.locale === "en" ? "en" : "zh-CN";
    const finalTitle =
      title ||
      (locale === "en"
        ? `${subject || "K12 Study"} Socratic Session`
        : `${subject || "学科探究"}苏格拉底学伴会话`);

    const id = `tut_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    await db
      .prepare(
        `INSERT INTO student_tutor_sessions (
          id, school_id, student_user_id, title, subject, class_id, assignment_id, mistake_id,
          textbook_id, chapter_id, knowledge_point, locale, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        student.schoolId,
        student.id,
        finalTitle,
        subject,
        classId,
        input.assignmentId ?? null,
        input.mistakeId ?? null,
        textbookId,
        chapterId,
        knowledgePoint,
        locale,
        now,
        now,
      )
      .run();

    return this.getTutorSessionDetail(student, id);
  }

  async getTutorSessionDetail(student: AuthUser, sessionId: string): Promise<TutorSessionDetail> {
    this.ensureStudent(student);
    const db = this.requireDb();
    const sessionRow = await db
      .prepare(
        `SELECT s.*,
                tb.title_zh AS textbook_title, tb.title_en AS textbook_title_en, ch.title_zh AS chapter_title, ch.title_en AS chapter_title_en,
                (SELECT COUNT(*) FROM student_tutor_messages m WHERE m.session_id = s.id) AS message_count,
                (SELECT m2.content FROM student_tutor_messages m2 WHERE m2.session_id = s.id ORDER BY m2.created_at DESC LIMIT 1) AS last_message_preview
         FROM student_tutor_sessions s
         LEFT JOIN textbooks tb ON tb.id = s.textbook_id
         LEFT JOIN textbook_chapters ch ON ch.id = s.chapter_id
         WHERE s.id = ?
         LIMIT 1`,
      )
      .bind(sessionId)
      .first<TutorSessionRow>();

    if (!sessionRow) {
      throw new WorkbenchError(404, "NOT_FOUND", "Tutor session not found");
    }
    if (sessionRow.student_user_id !== student.id) {
      throw new WorkbenchError(403, "FORBIDDEN", "You do not own this tutor session");
    }

    const msgRows = await db
      .prepare(
        `SELECT * FROM student_tutor_messages
         WHERE session_id = ?
         ORDER BY created_at ASC, rowid ASC`,
      )
      .bind(sessionId)
      .all<TutorMessageRow>();

    return {
      session: mapTutorSessionRow(sessionRow),
      messages: (msgRows.results ?? []).map(mapTutorMessageRow),
    };
  }

  async getTutorSessionContextSummary(
    student: AuthUser,
    session: TutorSessionItem,
  ): Promise<string> {
    const db = this.requireDb();
    const parts: string[] = [];
    if (session.subject) parts.push(`Subject: ${session.subject}`);

    if (session.assignmentId) {
      const asg = await db
        .prepare("SELECT title_zh, description_zh FROM assignments WHERE id = ? LIMIT 1")
        .bind(session.assignmentId)
        .first<{ title_zh: string; description_zh: string }>();
      if (asg) {
        parts.push(`Linked Assignment: ${asg.title_zh} — ${asg.description_zh}`);
      }
    }

    if (session.mistakeId) {
      const mst = await db
        .prepare(
          `SELECT knowledge_point, question_text, student_answer, error_reason
           FROM student_mistakes
           WHERE id = ? AND student_user_id = ? LIMIT 1`,
        )
        .bind(session.mistakeId, student.id)
        .first<{
          knowledge_point: string;
          question_text: string;
          student_answer: string;
          error_reason: string;
        }>();
      if (mst) {
        parts.push(
          `Linked Mistake (${mst.knowledge_point}): Question="${mst.question_text}", Student's prior wrong answer="${mst.student_answer}", Error reason="${mst.error_reason}"`,
        );
      }
    }

    if (session.textbookId || session.chapterId) {
      const textbookSvc = new TextbookCurriculumService(this.db);
      const tbCtx = await textbookSvc.getTextbookChapterContext(
        session.textbookId,
        session.chapterId,
      );
      if (tbCtx) {
        parts.push(
          `Regional Textbook: ${tbCtx.regionNameZh} ${tbCtx.titleZh} (${tbCtx.editionName}, ${tbCtx.publisher}, ${tbCtx.schoolSystem})`,
        );
        if (tbCtx.chapterTitleZh) {
          parts.push(`Textbook Chapter: ${tbCtx.chapterCode ?? ""} ${tbCtx.chapterTitleZh}`);
        }
        if (tbCtx.learningObjectives) {
          parts.push(`Chapter Objectives: ${tbCtx.learningObjectives}`);
        }
        if (tbCtx.keyPoints && tbCtx.keyPoints.length > 0) {
          parts.push(`Core Knowledge Points: ${tbCtx.keyPoints.join(" / ")}`);
        }
      }
    }

    if (session.knowledgePoint) {
      parts.push(`Focus Knowledge Point: ${session.knowledgePoint}`);
    }

    return parts.join("\n");
  }

  async appendTutorMessages(
    student: AuthUser,
    sessionId: string,
    input: {
      userContent: string;
      assistantContent: string;
      hintLevel: number;
      aiProvider: string;
      aiModel: string;
    },
  ): Promise<{
    session: TutorSessionItem;
    userMessage: TutorMessageItem;
    assistantMessage: TutorMessageItem;
  }> {
    await this.getTutorSessionDetail(student, sessionId);
    const db = this.requireDb();

    const userMsgId = `tmsg_${crypto.randomUUID().slice(0, 10)}`;
    const assistantMsgId = `tmsg_${crypto.randomUUID().slice(0, 10)}`;
    const userTime = new Date().toISOString();
    const assistantTime = new Date(Date.now() + 2).toISOString();

    await db
      .prepare(
        `INSERT INTO student_tutor_messages (id, session_id, role, content, hint_level, created_at)
         VALUES (?, ?, 'user', ?, 0, ?)`,
      )
      .bind(userMsgId, sessionId, input.userContent, userTime)
      .run();

    await db
      .prepare(
        `INSERT INTO student_tutor_messages (id, session_id, role, content, hint_level, ai_provider, ai_model, created_at)
         VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?)`,
      )
      .bind(
        assistantMsgId,
        sessionId,
        input.assistantContent,
        input.hintLevel,
        input.aiProvider,
        input.aiModel,
        assistantTime,
      )
      .run();

    await db
      .prepare(
        `UPDATE student_tutor_sessions
         SET ai_provider = ?, ai_model = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(input.aiProvider, input.aiModel, assistantTime, sessionId)
      .run();

    const detail = await this.getTutorSessionDetail(student, sessionId);
    const userMessage = detail.messages.find((m) => m.id === userMsgId)!;
    const assistantMessage = detail.messages.find((m) => m.id === assistantMsgId)!;

    return {
      session: detail.session,
      userMessage,
      assistantMessage,
    };
  }

  async deleteTutorSession(student: AuthUser, sessionId: string): Promise<void> {
    await this.getTutorSessionDetail(student, sessionId);
    const db = this.requireDb();
    await db.prepare("DELETE FROM student_tutor_sessions WHERE id = ?").bind(sessionId).run();
  }

  // ==================== Learning Progress & Mastery Aggregation ====================

  async getStudentProgress(student: AuthUser): Promise<StudentProgressResponse> {
    this.ensureStudent(student);
    const db = this.requireDb();
    const classIds = await this.getEnrolledClassIds(student.id);
    const hasClasses = classIds.length > 0;
    const placeholders = classIds.map(() => "?").join(", ");
    const nowIso = new Date().toISOString();

    // Execute all scalar/aggregated progress queries in a single D1 batch (zero large JSON parsing)
    const batchStmts: D1PreparedStatement[] = [];
    let asgIdx = -1;
    let courseIdx = -1;
    let peerIdx = -1;

    if (hasClasses) {
      asgIdx = batchStmts.length;
      batchStmts.push(
        db
          .prepare(
            `SELECT a.id, a.course_id, a.title_zh, a.title_en, a.due_at, a.max_score,
                    sc.name_zh AS course_name_zh, sc.name_en AS course_name_en,
                    s.status AS submission_status, s.score, s.submitted_at, s.graded_at
             FROM assignments a
             JOIN subjects_courses sc ON sc.id = a.course_id
             LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = ?
             WHERE a.class_id IN (${placeholders})
               AND a.status != 'draft'
               AND (a.publish_at IS NULL OR a.publish_at <= ?)
             ORDER BY a.due_at ASC, a.created_at DESC`,
          )
          .bind(student.id, ...classIds, nowIso),
      );

      courseIdx = batchStmts.length;
      batchStmts.push(
        db
          .prepare(
            `SELECT id, name_zh, name_en FROM subjects_courses WHERE class_id IN (${placeholders}) ORDER BY id ASC`,
          )
          .bind(...classIds),
      );

      peerIdx = batchStmts.length;
      batchStmts.push(
        db
          .prepare(
            `SELECT s.score, a.max_score
             FROM submissions s
             JOIN assignments a ON a.id = s.assignment_id
             WHERE a.class_id IN (${placeholders})
               AND s.status = 'graded'
               AND s.score IS NOT NULL
               AND a.max_score > 0`,
          )
          .bind(...classIds),
      );
    }

    const mistakesAggIdx = batchStmts.length;
    batchStmts.push(
      db
        .prepare(
          `SELECT course_id, subject, mastery_status, COUNT(*) AS cnt
           FROM student_mistakes
           WHERE student_user_id = ?
           GROUP BY course_id, subject, mastery_status`,
        )
        .bind(student.id),
    );

    const practiceCountIdx = batchStmts.length;
    batchStmts.push(
      db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM student_practice_sessions
           WHERE student_user_id = ? AND status = 'completed'`,
        )
        .bind(student.id),
    );

    const attendanceIdx = batchStmts.length;
    batchStmts.push(
      db
        .prepare(
          `SELECT ar.id, ar.class_id, ar.student_user_id, ar.record_date, ar.status, ar.note_zh, ar.note_en,
                  u.display_name AS student_name, u.display_name_en AS student_name_en
           FROM attendance_records ar
           JOIN users u ON u.id = ar.student_user_id
           WHERE ar.student_user_id = ?
           ORDER BY ar.record_date DESC
           LIMIT 50`,
        )
        .bind(student.id),
    );

    const batchResults = await db.batch(batchStmts);

    const assignmentRows =
      asgIdx >= 0
        ? ((batchResults[asgIdx]?.results ?? []) as Array<{
            id: string;
            course_id: string;
            title_zh: string;
            title_en: string;
            due_at: string;
            max_score: number;
            course_name_zh: string;
            course_name_en: string;
            submission_status: "pending" | "submitted" | "graded" | "late" | "returned" | null;
            score: number | null;
            submitted_at: string | null;
            graded_at: string | null;
          }>)
        : [];

    const totalAssignments = assignmentRows.length;
    let completedAssignments = 0;
    let pendingAssignments = 0;
    let overdueAssignments = 0;
    const gradedList: Array<{
      id: string;
      courseId: string;
      courseNameZh: string;
      courseNameEn: string;
      titleZh: string;
      titleEn: string;
      score: number;
      maxScore: number;
      gradedAt: string;
    }> = [];

    for (const row of assignmentRows) {
      const subStatus = row.submission_status ?? "pending";
      const isOverdue =
        Boolean(row.due_at) &&
        nowIso > row.due_at &&
        (subStatus === "pending" || subStatus === "late");
      if (subStatus === "submitted" || subStatus === "graded" || subStatus === "late") {
        completedAssignments += 1;
      }
      if (subStatus === "pending") {
        pendingAssignments += 1;
      }
      if (isOverdue) {
        overdueAssignments += 1;
      }
      if (subStatus === "graded" && typeof row.score === "number") {
        gradedList.push({
          id: row.id,
          courseId: row.course_id,
          courseNameZh: row.course_name_zh,
          courseNameEn: row.course_name_en,
          titleZh: row.title_zh,
          titleEn: row.title_en,
          score: row.score,
          maxScore: row.max_score,
          gradedAt: row.graded_at || row.submitted_at || row.due_at,
        });
      }
    }

    const gradedAssignments = gradedList.length;
    const completionRate =
      totalAssignments > 0 ? Math.round((completedAssignments / totalAssignments) * 100) : 0;

    const scorePercents = gradedList.map((a) =>
      a.maxScore > 0 ? Math.round((a.score / a.maxScore) * 100) : 0,
    );
    const averageScorePercent =
      scorePercents.length > 0
        ? Math.round(scorePercents.reduce((acc, v) => acc + v, 0) / scorePercents.length)
        : null;

    // Score trend sorted chronologically
    const scoreTrend: ScoreTrendPoint[] = gradedList
      .map((a) => ({
        assignmentId: a.id,
        titleZh: a.titleZh,
        titleEn: a.titleEn,
        subject: a.courseNameZh,
        score: a.score,
        maxScore: a.maxScore,
        percent: a.maxScore > 0 ? Math.round((a.score / a.maxScore) * 100) : 0,
        gradedAt: a.gradedAt,
      }))
      .sort((a, b) => a.gradedAt.localeCompare(b.gradedAt));

    // Subject Mastery combining enrolled courses + graded assignments + SQL-aggregated mistake mastery
    const subjectMap = new Map<
      string,
      {
        subject: string;
        subjectEn: string;
        courseId?: string;
        scorePercents: number[];
        mistakesTotal: number;
        mistakesMastered: number;
      }
    >();

    // O(1) lookup indexes + per-request substring fallback cache (eliminates O(M * S) scans)
    const exactSubjectIndex = new Map<string, string>();
    const exactSubjectEnLowerIndex = new Map<string, string>();
    const registerSubjectEntry = (
      key: string,
      entry: {
        subject: string;
        subjectEn: string;
        courseId?: string;
        scorePercents: number[];
        mistakesTotal: number;
        mistakesMastered: number;
      },
    ) => {
      subjectMap.set(key, entry);
      if (!exactSubjectIndex.has(entry.subject)) {
        exactSubjectIndex.set(entry.subject, key);
      }
      const lowerEn = entry.subjectEn.toLowerCase();
      if (!exactSubjectEnLowerIndex.has(lowerEn)) {
        exactSubjectEnLowerIndex.set(lowerEn, key);
      }
    };

    if (courseIdx >= 0) {
      for (const c of (batchResults[courseIdx]?.results ?? []) as Array<{
        id: string;
        name_zh: string;
        name_en: string;
      }>) {
        registerSubjectEntry(c.id, {
          subject: c.name_zh,
          subjectEn: c.name_en,
          courseId: c.id,
          scorePercents: [],
          mistakesTotal: 0,
          mistakesMastered: 0,
        });
      }
    }

    for (const a of gradedList) {
      const key = a.courseId;
      if (!subjectMap.has(key)) {
        registerSubjectEntry(key, {
          subject: a.courseNameZh,
          subjectEn: a.courseNameEn,
          courseId: a.courseId,
          scorePercents: [],
          mistakesTotal: 0,
          mistakesMastered: 0,
        });
      }
      const pct = a.maxScore > 0 ? Math.round((a.score / a.maxScore) * 100) : 0;
      subjectMap.get(key)!.scorePercents.push(pct);
    }

    const mistakeAggRows = (batchResults[mistakesAggIdx]?.results ?? []) as Array<{
      course_id: string | null;
      subject: string;
      mastery_status: MistakeMasteryStatus;
      cnt: number;
    }>;

    const subjectMatchCache = new Map<string, string>();
    let totalMistakes = 0;
    let unmastered = 0;
    let reviewing = 0;
    let mastered = 0;

    for (const m of mistakeAggRows) {
      const count = Number(m.cnt ?? 0);
      totalMistakes += count;
      if (m.mastery_status === "unmastered") unmastered += count;
      else if (m.mastery_status === "reviewing") reviewing += count;
      else if (m.mastery_status === "mastered") mastered += count;

      let matchedKey: string | undefined;
      if (m.course_id && subjectMap.has(m.course_id)) {
        matchedKey = m.course_id;
      } else {
        matchedKey =
          exactSubjectIndex.get(m.subject) ??
          exactSubjectEnLowerIndex.get(m.subject.toLowerCase()) ??
          subjectMatchCache.get(m.subject);

        if (!matchedKey) {
          const lowerSubj = m.subject.toLowerCase();
          for (const [k, entry] of subjectMap.entries()) {
            if (
              entry.subject.includes(m.subject) ||
              m.subject.includes(entry.subject) ||
              entry.subjectEn.toLowerCase().includes(lowerSubj)
            ) {
              matchedKey = k;
              break;
            }
          }
          if (!matchedKey) {
            matchedKey = `subj_${m.subject}`;
          }
          subjectMatchCache.set(m.subject, matchedKey);
        }
      }

      if (!subjectMap.has(matchedKey)) {
        registerSubjectEntry(matchedKey, {
          subject: m.subject,
          subjectEn: m.subject,
          mistakesTotal: 0,
          mistakesMastered: 0,
          scorePercents: [],
        });
      }
      const entry = subjectMap.get(matchedKey)!;
      entry.mistakesTotal += count;
      if (m.mastery_status === "mastered") {
        entry.mistakesMastered += count;
      }
    }

    const subjectMastery: SubjectMasteryItem[] = [...subjectMap.values()].map((entry) => {
      const avgScore =
        entry.scorePercents.length > 0
          ? Math.round(
              entry.scorePercents.reduce((sum, v) => sum + v, 0) / entry.scorePercents.length,
            )
          : null;
      const mistakeMasteryPct =
        entry.mistakesTotal > 0
          ? Math.round((entry.mistakesMastered / entry.mistakesTotal) * 100)
          : null;

      let masteryPercent = 0;
      if (avgScore !== null && mistakeMasteryPct !== null) {
        masteryPercent = Math.round(avgScore * 0.7 + mistakeMasteryPct * 0.3);
      } else if (avgScore !== null) {
        masteryPercent = avgScore;
      } else if (mistakeMasteryPct !== null) {
        masteryPercent = mistakeMasteryPct;
      }

      return {
        subject: entry.subject,
        subjectEn: entry.subjectEn,
        courseId: entry.courseId,
        gradedCount: entry.scorePercents.length,
        averageScorePercent: avgScore,
        mistakesTotal: entry.mistakesTotal,
        mistakesMastered: entry.mistakesMastered,
        masteryPercent,
      };
    });

    const masteryRate = totalMistakes > 0 ? Math.round((mastered / totalMistakes) * 100) : 100;
    const practiceCountRow = (batchResults[practiceCountIdx]?.results?.[0] ?? null) as {
      cnt: number;
    } | null;
    const practiceSessionsCompleted = Number(practiceCountRow?.cnt ?? 0);

    const overallMasteryPercent =
      subjectMastery.length > 0
        ? Math.round(
            subjectMastery.reduce((sum, s) => sum + s.masteryPercent, 0) / subjectMastery.length,
          )
        : averageScorePercent ?? 0;

    // Attendance summary across enrolled classes
    const attendanceRows = (batchResults[attendanceIdx]?.results ?? []) as AttendanceRow[];
    const recentAttendance: AttendanceItem[] = attendanceRows.map((r) => ({
      id: r.id,
      classId: r.class_id,
      studentId: r.student_user_id,
      studentName: r.student_name,
      studentNameEn: r.student_name_en,
      recordDate: r.record_date,
      status: r.status,
      noteZh: r.note_zh,
      noteEn: r.note_en,
    }));

    const present = recentAttendance.filter((a) => a.status === "present").length;
    const late = recentAttendance.filter((a) => a.status === "late").length;
    const absent = recentAttendance.filter((a) => a.status === "absent").length;
    const excused = recentAttendance.filter((a) => a.status === "excused").length;
    const attTotal = recentAttendance.length;
    const attendanceRate =
      attTotal > 0 ? Math.round((present / attTotal) * 100) : 100;

    // Compute standardized statistics via simple-statistics & anonymous class quantile comparison (zero peer PII)
    const statistics = computeScoreDistribution(scorePercents);
    const scoreTrendStats = computeScoreTrendRegression(scoreTrend.map((p) => p.percent));

    let classAnonymousDistribution = null;
    if (peerIdx >= 0) {
      const peerScoreRows = (batchResults[peerIdx]?.results ?? []) as Array<{
        score: number;
        max_score: number;
      }>;
      const peerPercents = peerScoreRows.map((r) => Math.round((r.score / r.max_score) * 100));
      classAnonymousDistribution = computeScoreDistribution(peerPercents);
    }

    return {
      overview: {
        totalAssignments,
        completedAssignments,
        gradedAssignments,
        pendingAssignments,
        overdueAssignments,
        completionRate,
        averageScorePercent,
        overallMasteryPercent,
      },
      subjectMastery,
      scoreTrend,
      mistakesSummary: {
        total: totalMistakes,
        unmastered,
        reviewing,
        mastered,
        masteryRate,
        practiceSessionsCompleted,
      },
      attendance: {
        total: attTotal,
        present,
        late,
        absent,
        excused,
        attendanceRate,
        recent: recentAttendance.slice(0, 10),
      },
      statistics,
      scoreTrendStats,
      classAnonymousDistribution,
    };
  }
}

const PRACTICE_AI_GRADING_CONCURRENCY = 4;

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  const concurrency = Math.max(1, Math.min(limit, items.length));
  let nextIndex = 0;

  const runners = Array.from({ length: concurrency }, async () => {
    while (true) {
      const current = nextIndex;
      if (current >= items.length) break;
      nextIndex += 1;
      await worker(items[current]);
    }
  });

  await Promise.all(runners);
}

// ==================== Internal Row Types & Mappers ====================

interface StudentAssignmentRow {
  id: string;
  course_id: string;
  class_id: string;
  class_name: string;
  class_name_en: string;
  course_name_zh: string;
  course_name_en: string;
  title_zh: string;
  title_en: string;
  description_zh: string;
  description_en: string;
  assignment_type: "homework" | "quiz" | null;
  attachment_key: string | null;
  questions_json: string;
  rubric_json: string;
  due_at: string;
  time_limit_minutes?: number | null;
  max_score: number;
  status: "draft" | "published" | "closed";
  submission_id: string | null;
  submission_content: string | null;
  submission_answers_json: string | null;
  submission_rubric_scores_json?: string | null;
  submission_attachment_key: string | null;
  submission_status: "pending" | "submitted" | "graded" | "late" | "returned" | null;
  score: number | null;
  feedback: string | null;
  ai_suggested_score: number | null;
  ai_feedback_json: string | null;
  submitted_at: string | null;
  started_at?: string | null;
  flagged_question_ids_json?: string | null;
  graded_at: string | null;
  returned_at?: string | null;
  return_reason?: string | null;
  revision_count?: number | null;
  publish_at?: string | null;
  textbook_id?: string | null;
  chapter_id?: string | null;
  textbook_title?: string | null;
  textbook_title_en?: string | null;
  chapter_title?: string | null;
  chapter_title_en?: string | null;
  knowledge_points_json?: string;
}

interface SubmissionWithAnswersRow {
  id: string;
  assignment_id: string;
  student_user_id: string;
  student_name: string;
  student_name_en: string;
  student_email: string;
  content: string;
  answers_json: string;
  attachment_key: string | null;
  score: number | null;
  feedback: string | null;
  status: "pending" | "submitted" | "graded" | "late" | "returned";
  submitted_at: string | null;
  graded_at: string | null;
  returned_at?: string | null;
  return_reason?: string | null;
  revision_count?: number | null;
  ai_suggested_score: number | null;
  ai_feedback_json: string | null;
}

interface StudentLessonMaterialRow {
  id: string;
  class_id: string;
  class_name: string;
  class_name_en: string;
  teacher_name: string;
  teacher_name_en: string;
  stage: K12Stage;
  grade_level: number;
  subject: string;
  topic: string;
  duration_minutes: number;
  objectives_json: string;
  key_points_json: string;
  difficult_points_json: string;
  differentiated_exercises_json: string;
  attachment_keys_json: string;
  notes: string;
  updated_at: string;
}

interface StudentTimetableSlotRow {
  id: string;
  class_id: string;
  class_name: string;
  class_name_en: string;
  teacher_user_id: string;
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

interface AnnouncementRow {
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
}

interface MistakeRow {
  id: string;
  student_user_id: string;
  class_id: string | null;
  course_id: string | null;
  assignment_id: string | null;
  submission_id: string | null;
  subject: string;
  knowledge_point: string;
  question_text: string;
  student_answer: string;
  correct_answer: string;
  error_reason: string;
  difficulty: MistakeDifficulty;
  mastery_status: MistakeMasteryStatus;
  notes: string;
  image_key?: string | null;
  source_type: "manual" | "submission";
  practice_count: number;
  last_practiced_at: string | null;
  due_at?: string | null;
  fsrs_state?: number | null;
  fsrs_stability?: number | null;
  fsrs_difficulty?: number | null;
  fsrs_reps?: number | null;
  fsrs_lapses?: number | null;
  fsrs_scheduled_days?: number | null;
  fsrs_learning_steps?: number | null;
  fsrs_last_review_at?: string | null;
  textbook_id?: string | null;
  chapter_id?: string | null;
  textbook_title?: string | null;
  textbook_title_en?: string | null;
  chapter_title?: string | null;
  chapter_title_en?: string | null;
  created_at: string;
  updated_at: string;
}

interface PracticeSessionRow {
  id: string;
  student_user_id: string;
  mistake_id: string | null;
  subject: string;
  knowledge_point: string;
  title: string;
  questions_json: string;
  answers_json: string;
  score: number | null;
  max_score: number;
  status: "in_progress" | "completed";
  ai_provider: string | null;
  ai_model: string | null;
  created_at: string;
  completed_at: string | null;
}

interface TutorSessionRow {
  id: string;
  student_user_id: string;
  title: string;
  subject: string;
  class_id: string | null;
  assignment_id: string | null;
  mistake_id: string | null;
  textbook_id?: string | null;
  chapter_id?: string | null;
  textbook_title?: string | null;
  textbook_title_en?: string | null;
  chapter_title?: string | null;
  chapter_title_en?: string | null;
  knowledge_point?: string;
  locale: Locale;
  ai_provider: string | null;
  ai_model: string | null;
  message_count: number;
  last_message_preview: string | null;
  created_at: string;
  updated_at: string;
}

interface TutorMessageRow {
  id: string;
  session_id: string;
  role: "user" | "assistant";
  content: string;
  hint_level: number;
  ai_provider: string | null;
  ai_model: string | null;
  created_at: string;
}

interface AttendanceRow {
  id: string;
  class_id: string;
  student_user_id: string;
  record_date: string;
  status: "present" | "late" | "absent" | "excused";
  note_zh: string;
  note_en: string;
  student_name: string;
  student_name_en: string;
}

function gradeObjectiveAssignmentQuestion(
  studentAnswer: string,
  question: AssignmentQuestion,
): boolean {
  const ref = (question.answerKey ?? "").trim();
  const ans = studentAnswer.trim();
  if (!ref || !ans) return false;

  if (question.allowMultiple) {
    const parseSet = (raw: string) =>
      [
        ...new Set(
          raw
            .split(/[,，;；|\s]+/)
            .map((part) => extractOptionLetter(part) ?? normalizeAnswerForCheck(part))
            .filter(Boolean),
        ),
      ].sort();
    const refTokens = parseSet(ref);
    const ansTokens = parseSet(ans);
    if (refTokens.length === 0 || refTokens.length !== ansTokens.length) return false;
    return refTokens.every((tok, idx) => tok === ansTokens[idx]);
  }

  return gradeMultipleChoiceAnswer(ans, {
    id: question.id,
    prompt: question.prompt,
    type: "multiple-choice",
    options: question.options,
    hint: "",
    referenceAnswer: ref,
    explanation: "",
    points: question.points,
  });
}

function mapMistakeRow(row: MistakeRow): MistakeNotebookItem {
  const fsrsInput = {
    dueAt: row.due_at ?? null,
    fsrsState: row.fsrs_state ?? 0,
    fsrsStability: row.fsrs_stability ?? 0,
    fsrsDifficulty: row.fsrs_difficulty ?? 0,
    fsrsReps: row.fsrs_reps ?? 0,
    fsrsLapses: row.fsrs_lapses ?? 0,
    fsrsScheduledDays: row.fsrs_scheduled_days ?? 0,
    fsrsLearningSteps: row.fsrs_learning_steps ?? 0,
    fsrsLastReviewAt: row.fsrs_last_review_at ?? null,
  };
  return {
    id: row.id,
    studentUserId: row.student_user_id,
    classId: row.class_id,
    courseId: row.course_id,
    assignmentId: row.assignment_id,
    submissionId: row.submission_id,
    subject: row.subject,
    knowledgePoint: row.knowledge_point,
    questionText: row.question_text,
    studentAnswer: row.student_answer,
    correctAnswer: row.correct_answer,
    errorReason: row.error_reason,
    difficulty: row.difficulty,
    masteryStatus: row.mastery_status,
    notes: row.notes,
    imageKey: row.image_key ?? null,
    sourceType: row.source_type,
    practiceCount: row.practice_count,
    lastPracticedAt: row.last_practiced_at,
    dueAt: row.due_at ?? null,
    fsrs: {
      dueAt: row.due_at ?? null,
      state: Number(row.fsrs_state ?? 0),
      stability: Number(row.fsrs_stability ?? 0),
      difficulty: Number(row.fsrs_difficulty ?? 0),
      reps: Number(row.fsrs_reps ?? 0),
      lapses: Number(row.fsrs_lapses ?? 0),
      scheduledDays: Number(row.fsrs_scheduled_days ?? 0),
      learningSteps: Number(row.fsrs_learning_steps ?? 0),
      lastReviewAt: row.fsrs_last_review_at ?? null,
      retrievability: computeRetrievability(fsrsInput),
    },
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

function mapPracticeSessionRow(row: PracticeSessionRow): StudentPracticeSession {
  return {
    id: row.id,
    studentUserId: row.student_user_id,
    mistakeId: row.mistake_id,
    subject: row.subject,
    knowledgePoint: row.knowledge_point,
    title: row.title,
    questions: safeParseJson<PracticeQuestionItem[]>(row.questions_json, []),
    answers: safeParseJson<PracticeAnswerResult[]>(row.answers_json, []),
    score: row.score,
    maxScore: row.max_score,
    status: row.status,
    aiProvider: row.ai_provider,
    aiModel: row.ai_model,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

function mapTutorSessionRow(row: TutorSessionRow): TutorSessionItem {
  return {
    id: row.id,
    studentUserId: row.student_user_id,
    title: row.title,
    subject: row.subject,
    classId: row.class_id,
    assignmentId: row.assignment_id,
    mistakeId: row.mistake_id,
    textbookId: row.textbook_id ?? null,
    chapterId: row.chapter_id ?? null,
    textbookTitle: row.textbook_title ?? null,
    textbookTitleEn: row.textbook_title_en ?? null,
    chapterTitle: row.chapter_title ?? null,
    chapterTitleEn: row.chapter_title_en ?? null,
    knowledgePoint: row.knowledge_point ?? "",
    locale: row.locale,
    aiProvider: row.ai_provider,
    aiModel: row.ai_model,
    messageCount: row.message_count ?? 0,
    lastMessagePreview: row.last_message_preview
      ? row.last_message_preview.slice(0, 90)
      : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTutorMessageRow(row: TutorMessageRow): TutorMessageItem {
  return {
    id: row.id,
    sessionId: row.session_id,
    role: row.role,
    content: row.content,
    hintLevel: row.hint_level,
    aiProvider: row.ai_provider,
    aiModel: row.ai_model,
    createdAt: row.created_at,
  };
}

// Re-export SchoolClassSummary so callers can reference cleanly
export type { SchoolClassSummary };
