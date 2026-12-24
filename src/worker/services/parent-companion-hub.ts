import type {
  AIGradeSuggestion,
  AnnouncementItem,
  AttendanceItem,
  AuthUser,
  DayOfWeek,
  HomeSchoolContactParent,
  HomeSchoolContactTeacher,
  HomeSchoolThreadMessage,
  K12Stage,
  Locale,
  ParentChildAssignmentItem,
  ParentChildHubResponse,
  ParentMistakeSubjectBreakdown,
  ParentThreadsResponse,
  ParentTimelineEvent,
  ParentUnreadSummaryResponse,
  ParentWeeklyReportItem,
  ParentWeeklyReportMetrics,
  SchoolClassSummary,
  SendHomeSchoolThreadMessageRequest,
  StudentTimetableSlot,
  TeacherThreadsResponse,
  ThreadMessagesResponse,
  UserRole,
} from "../../shared/types";
import type { ParentWeeklyReportAIContext, ParentWeeklyReportAIResult } from "../ai/structured";
import { WorkbenchError } from "./teacher-workbench";

const VALID_DAYS: readonly DayOfWeek[] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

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

function defaultWeekRange(): { weekStart: string; weekEnd: string } {
  const now = new Date();
  const end = now.toISOString().slice(0, 10);
  const startDate = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
  const start = startDate.toISOString().slice(0, 10);
  return { weekStart: start, weekEnd: end };
}

function isValidIsoDate(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return false;
  const trimmed = value.trim();
  const [y, m, d] = trimmed.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function computePreviousPeriodRange(
  startIso: string,
  endIso: string,
): { prevStart: string; prevEnd: string } {
  const [sy, sm, sd] = startIso.split("-").map(Number);
  const [ey, em, ed] = endIso.split("-").map(Number);
  const startMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  const dayMs = 24 * 60 * 60 * 1000;
  const spanDays = Math.max(1, Math.round((endMs - startMs) / dayMs) + 1);
  const prevEndMs = startMs - dayMs;
  const prevStartMs = prevEndMs - (spanDays - 1) * dayMs;
  return {
    prevStart: new Date(prevStartMs).toISOString().slice(0, 10),
    prevEnd: new Date(prevEndMs).toISOString().slice(0, 10),
  };
}

export class ParentCompanionHubService {
  private readonly db?: D1Database;

  constructor(db?: D1Database) {
    this.db = db;
  }

  private requireDb(): D1Database {
    if (!this.db) {
      throw new WorkbenchError(503, "DB_UNAVAILABLE", "Database binding is not available");
    }
    return this.db;
  }

  // ==================== Authorization & Ownership Guards ====================

  async ensureParentLinkedToChild(
    parent: AuthUser,
    studentId: string,
  ): Promise<{
    studentId: string;
    displayName: string;
    displayNameEn: string;
    relationship: "mother" | "father" | "guardian";
    schoolId: string;
  }> {
    if (parent.role !== "parent") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only parents can access this resource");
    }
    const db = this.requireDb();
    const row = await db
      .prepare(
        `SELECT psl.relationship, u.id, u.school_id, u.display_name, u.display_name_en
         FROM parent_student_links psl
         JOIN users u ON u.id = psl.student_user_id
         WHERE psl.parent_user_id = ? AND psl.student_user_id = ?
         LIMIT 1`,
      )
      .bind(parent.id, studentId)
      .first<{
        relationship: "mother" | "father" | "guardian";
        id: string;
        school_id: string;
        display_name: string;
        display_name_en: string;
      }>();

    if (!row) {
      throw new WorkbenchError(
        403,
        "FORBIDDEN",
        "You are not linked to this student",
      );
    }

    return {
      studentId: row.id,
      displayName: row.display_name,
      displayNameEn: row.display_name_en,
      relationship: row.relationship,
      schoolId: row.school_id,
    };
  }

  private async getStudentEnrolledClasses(studentId: string): Promise<SchoolClassSummary[]> {
    const db = this.requireDb();
    const enrolled = await db
      .prepare(
        `SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en, gc.subject,
                gc.academic_year, gc.homeroom_teacher_id,
                (SELECT COUNT(*) FROM class_enrollments ce2 WHERE ce2.class_id = gc.id) AS student_count
         FROM class_enrollments ce
         JOIN grades_classes gc ON gc.id = ce.class_id
         WHERE ce.student_user_id = ?
         ORDER BY gc.grade_level ASC, gc.class_name ASC`,
      )
      .bind(studentId)
      .all<{
        id: string;
        stage: K12Stage;
        grade_level: number;
        class_name: string;
        class_name_en: string;
        subject: string;
        academic_year: string;
        homeroom_teacher_id: string | null;
        student_count: number;
      }>();

    const rows = enrolled.results ?? [];
    if (rows.length > 0) {
      return rows.map((r) => ({
        id: r.id,
        stage: r.stage,
        gradeLevel: r.grade_level,
        className: r.class_name,
        classNameEn: r.class_name_en,
        subject: r.subject || undefined,
        academicYear: r.academic_year,
        homeroomTeacherId: r.homeroom_teacher_id || undefined,
        studentCount: r.student_count,
      }));
    }

    // Fallback to role_profiles.class_id if student has no class_enrollments row yet
    const fallback = await db
      .prepare(
        `SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en, gc.subject,
                gc.academic_year, gc.homeroom_teacher_id,
                (SELECT COUNT(*) FROM role_profiles rp2 WHERE rp2.class_id = gc.id AND rp2.role = 'student') AS student_count
         FROM role_profiles rp
         JOIN grades_classes gc ON gc.id = rp.class_id
         WHERE rp.user_id = ? AND rp.class_id IS NOT NULL
         LIMIT 1`,
      )
      .bind(studentId)
      .first<{
        id: string;
        stage: K12Stage;
        grade_level: number;
        class_name: string;
        class_name_en: string;
        subject: string;
        academic_year: string;
        homeroom_teacher_id: string | null;
        student_count: number;
      }>();

    if (!fallback) return [];
    return [
      {
        id: fallback.id,
        stage: fallback.stage,
        gradeLevel: fallback.grade_level,
        className: fallback.class_name,
        classNameEn: fallback.class_name_en,
        subject: fallback.subject || undefined,
        academicYear: fallback.academic_year,
        homeroomTeacherId: fallback.homeroom_teacher_id || undefined,
        studentCount: fallback.student_count,
      },
    ];
  }

  /**
   * Returns teachers who manage or teach at least one of the student's enrolled classes.
   */
  private async getEligibleTeachersForStudent(
    studentId: string,
  ): Promise<
    Array<{
      teacherId: string;
      displayName: string;
      displayNameEn: string;
      email: string;
      classId: string;
      className: string;
      classNameEn: string;
      subjects: string[];
      subjectsEn: string[];
    }>
  > {
    const db = this.requireDb();
    const classes = await this.getStudentEnrolledClasses(studentId);
    if (classes.length === 0) return [];

    const classIds = classes.map((c) => c.id);
    const classMap = new Map(classes.map((c) => [c.id, c]));
    const placeholders = classIds.map(() => "?").join(", ");

    // Collect homeroom teachers + course teachers for the student's enrolled classes
    const teacherMap = new Map<
      string,
      {
        teacherId: string;
        classId: string;
        className: string;
        classNameEn: string;
        subjects: Set<string>;
        subjectsEn: Set<string>;
      }
    >();

    for (const cls of classes) {
      if (cls.homeroomTeacherId) {
        const entry = teacherMap.get(cls.homeroomTeacherId) ?? {
          teacherId: cls.homeroomTeacherId,
          classId: cls.id,
          className: cls.className,
          classNameEn: cls.classNameEn,
          subjects: new Set<string>(),
          subjectsEn: new Set<string>(),
        };
        if (cls.subject) {
          entry.subjects.add(cls.subject);
          entry.subjectsEn.add(cls.subject);
        }
        teacherMap.set(cls.homeroomTeacherId, entry);
      }
    }

    const courseRows = await db
      .prepare(
        `SELECT class_id, teacher_user_id, name_zh, name_en
         FROM subjects_courses
         WHERE class_id IN (${placeholders})`,
      )
      .bind(...classIds)
      .all<{
        class_id: string;
        teacher_user_id: string;
        name_zh: string;
        name_en: string;
      }>();

    for (const row of courseRows.results ?? []) {
      const cls = classMap.get(row.class_id);
      if (!cls) continue;
      const entry = teacherMap.get(row.teacher_user_id) ?? {
        teacherId: row.teacher_user_id,
        classId: cls.id,
        className: cls.className,
        classNameEn: cls.classNameEn,
        subjects: new Set<string>(),
        subjectsEn: new Set<string>(),
      };
      if (row.name_zh) entry.subjects.add(row.name_zh);
      if (row.name_en || row.name_zh) entry.subjectsEn.add(row.name_en || row.name_zh);
      teacherMap.set(row.teacher_user_id, entry);
    }

    const teacherIds = Array.from(teacherMap.keys());
    if (teacherIds.length === 0) return [];

    const tPlaceholders = teacherIds.map(() => "?").join(", ");
    const userRows = await db
      .prepare(
        `SELECT id, display_name, display_name_en, email
         FROM users
         WHERE id IN (${tPlaceholders}) AND role IN ('teacher', 'admin')`,
      )
      .bind(...teacherIds)
      .all<{
        id: string;
        display_name: string;
        display_name_en: string;
        email: string;
      }>();

    return (userRows.results ?? []).map((u) => {
      const info = teacherMap.get(u.id)!;
      return {
        teacherId: u.id,
        displayName: u.display_name,
        displayNameEn: u.display_name_en,
        email: u.email,
        classId: info.classId,
        className: info.className,
        classNameEn: info.classNameEn,
        subjects: Array.from(info.subjects),
        subjectsEn: Array.from(info.subjectsEn),
      };
    });
  }

  private async ensureTeacherEligibleForChild(
    studentId: string,
    teacherId: string,
  ): Promise<{ classId: string; teacherId: string }> {
    const eligible = await this.getEligibleTeachersForStudent(studentId);
    const match = eligible.find((t) => t.teacherId === teacherId);
    if (!match) {
      throw new WorkbenchError(
        403,
        "FORBIDDEN",
        "You can only message teachers of classes your bound child is enrolled in",
      );
    }
    return { classId: match.classId, teacherId: match.teacherId };
  }

  private async getTeacherManagedClassIds(teacher: AuthUser): Promise<string[]> {
    const db = this.requireDb();
    if (teacher.role === "admin") {
      const all = await db
        .prepare("SELECT id FROM grades_classes WHERE school_id = ?")
        .bind(teacher.schoolId)
        .all<{ id: string }>();
      return (all.results ?? []).map((r) => r.id);
    }

    const owned = await db
      .prepare(
        `SELECT DISTINCT id FROM (
           SELECT id FROM grades_classes WHERE homeroom_teacher_id = ?
           UNION
           SELECT class_id AS id FROM subjects_courses WHERE teacher_user_id = ?
         )`,
      )
      .bind(teacher.id, teacher.id)
      .all<{ id: string }>();
    return (owned.results ?? []).map((r) => r.id);
  }

  private async ensureTeacherCanMessageParent(
    teacher: AuthUser,
    studentId: string,
    parentId: string,
  ): Promise<{ classId: string }> {
    if (teacher.role !== "teacher" && teacher.role !== "admin") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only teachers can access this resource");
    }
    const db = this.requireDb();

    // 1. Verify parent is actually linked to student
    const link = await db
      .prepare(
        `SELECT id FROM parent_student_links
         WHERE parent_user_id = ? AND student_user_id = ?
         LIMIT 1`,
      )
      .bind(parentId, studentId)
      .first<{ id: string }>();

    if (!link) {
      throw new WorkbenchError(
        403,
        "FORBIDDEN",
        "Parent is not linked to this student",
      );
    }

    // 2. Verify student is enrolled in a class managed/taught by this teacher
    const teacherClassIds = await this.getTeacherManagedClassIds(teacher);
    if (teacherClassIds.length === 0) {
      throw new WorkbenchError(
        403,
        "FORBIDDEN",
        "You do not teach any class containing this student",
      );
    }

    const studentClasses = await this.getStudentEnrolledClasses(studentId);
    const sharedClass = studentClasses.find((cls) => teacherClassIds.includes(cls.id));
    if (!sharedClass) {
      throw new WorkbenchError(
        403,
        "FORBIDDEN",
        "This student is not enrolled in any of your classes",
      );
    }

    return { classId: sharedClass.id };
  }

  // ==================== 1. Child Performance Overview & Unified Timeline ====================

  async getChildHub(parent: AuthUser, studentId: string): Promise<ParentChildHubResponse> {
    const childLink = await this.ensureParentLinkedToChild(parent, studentId);
    const db = this.requireDb();

    const enrolledClasses = await this.getStudentEnrolledClasses(studentId);
    const classIds = enrolledClasses.map((c) => c.id);
    const primaryClass = enrolledClasses[0];

    // 1. Attendance records & summary
    const attRows = await db
      .prepare(
        `SELECT ar.id, ar.class_id, ar.student_user_id, ar.record_date, ar.status, ar.note_zh, ar.note_en
         FROM attendance_records ar
         WHERE ar.student_user_id = ?
         ORDER BY ar.record_date DESC, ar.created_at DESC
         LIMIT 30`,
      )
      .bind(studentId)
      .all<{
        id: string;
        class_id: string;
        student_user_id: string;
        record_date: string;
        status: "present" | "late" | "absent" | "excused";
        note_zh: string;
        note_en: string;
      }>();

    const attendanceRecords: AttendanceItem[] = (attRows.results ?? []).map((r) => ({
      id: r.id,
      classId: r.class_id,
      studentId: r.student_user_id,
      studentName: childLink.displayName,
      studentNameEn: childLink.displayNameEn,
      recordDate: r.record_date,
      status: r.status,
      noteZh: r.note_zh,
      noteEn: r.note_en,
    }));

    const present = attendanceRecords.filter((a) => a.status === "present").length;
    const late = attendanceRecords.filter((a) => a.status === "late").length;
    const absent = attendanceRecords.filter((a) => a.status === "absent").length;
    const excused = attendanceRecords.filter((a) => a.status === "excused").length;
    const attTotal = attendanceRecords.length;
    const attRate = attTotal > 0 ? Math.round((present / attTotal) * 100) : 100;

    // 2. Homework & Quizzes + Submissions (including teacher & AI feedback)
    const nowIsoForAsg = new Date().toISOString();
    let assignments: ParentChildAssignmentItem[] = [];
    if (classIds.length > 0) {
      const placeholders = classIds.map(() => "?").join(", ");
      const asgRows = await db
        .prepare(
          `SELECT a.id, a.class_id, a.course_id, a.title_zh, a.title_en, a.assignment_type,
                  a.due_at, a.max_score, a.status,
                  gc.class_name, gc.class_name_en,
                  sc.name_zh AS course_name_zh, sc.name_en AS course_name_en,
                  s.status AS sub_status, s.score, s.feedback,
                  s.ai_suggested_score, s.ai_feedback_json, s.submitted_at, s.graded_at
           FROM assignments a
           JOIN grades_classes gc ON gc.id = a.class_id
           LEFT JOIN subjects_courses sc ON sc.id = a.course_id
           LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = ?
           WHERE a.class_id IN (${placeholders})
             AND a.status != 'draft'
             AND (a.publish_at IS NULL OR a.publish_at <= ?)
           ORDER BY a.due_at DESC`,
        )
        .bind(studentId, ...classIds, nowIsoForAsg)
        .all<{
          id: string;
          class_id: string;
          course_id: string;
          title_zh: string;
          title_en: string;
          assignment_type: "homework" | "quiz";
          due_at: string;
          max_score: number;
          status: "draft" | "published" | "closed";
          class_name: string;
          class_name_en: string;
          course_name_zh: string | null;
          course_name_en: string | null;
          sub_status: "pending" | "submitted" | "graded" | "late" | "returned" | null;
          score: number | null;
          feedback: string | null;
          ai_suggested_score: number | null;
          ai_feedback_json: string | null;
          submitted_at: string | null;
          graded_at: string | null;
        }>();

      assignments = (asgRows.results ?? []).map((r) => ({
        id: r.id,
        classId: r.class_id,
        className: r.class_name,
        classNameEn: r.class_name_en,
        courseId: r.course_id,
        courseNameZh: r.course_name_zh || r.class_name,
        courseNameEn: r.course_name_en || r.class_name_en,
        titleZh: r.title_zh,
        titleEn: r.title_en,
        assignmentType: r.assignment_type === "quiz" ? "quiz" : "homework",
        dueAt: r.due_at,
        maxScore: r.max_score,
        status: r.status,
        submissionStatus: r.sub_status ?? "pending",
        score: r.score ?? null,
        feedback: r.feedback ?? null,
        aiSuggestedScore: r.ai_suggested_score ?? null,
        aiFeedback: safeParseJson<AIGradeSuggestion | null>(r.ai_feedback_json, null),
        submittedAt: r.submitted_at ?? null,
        gradedAt: r.graded_at ?? null,
      }));
    }

    const gradedList = assignments.filter((a) => typeof a.score === "number");
    const completedCount = assignments.filter(
      (a) => a.submissionStatus === "submitted" || a.submissionStatus === "graded" || a.submissionStatus === "late",
    ).length;
    const pendingCount = assignments.filter((a) => a.submissionStatus === "pending").length;
    const averageScore =
      gradedList.length > 0
        ? Math.round(
            gradedList.reduce((acc, item) => acc + (item.score ?? 0), 0) / gradedList.length,
          )
        : null;

    // 3. Mistake mastery summary & subject breakdown (with weak items for drill-down)
    const mistakeRows = await db
      .prepare(
        `SELECT id, subject, knowledge_point, error_reason, mastery_status
         FROM student_mistakes
         WHERE student_user_id = ?
         ORDER BY updated_at DESC`,
      )
      .bind(studentId)
      .all<{
        id: string;
        subject: string;
        knowledge_point: string;
        error_reason: string;
        mastery_status: "unmastered" | "reviewing" | "mastered";
      }>();

    const mistakes = mistakeRows.results ?? [];
    const bySubjectMap = new Map<string, ParentMistakeSubjectBreakdown>();
    let mastered = 0;
    let reviewing = 0;
    let unmastered = 0;
    for (const m of mistakes) {
      if (m.mastery_status === "mastered") mastered += 1;
      else if (m.mastery_status === "reviewing") reviewing += 1;
      else unmastered += 1;

      const current = bySubjectMap.get(m.subject) ?? {
        subject: m.subject,
        total: 0,
        mastered: 0,
        reviewing: 0,
        unmastered: 0,
        weakItems: [],
      };
      current.total += 1;
      if (m.mastery_status === "mastered") {
        current.mastered += 1;
      } else if (m.mastery_status === "reviewing") {
        current.reviewing += 1;
        current.weakItems?.push({
          id: m.id,
          knowledgePoint: m.knowledge_point,
          masteryStatus: "reviewing",
          errorReason: m.error_reason,
        });
      } else {
        current.unmastered += 1;
        current.weakItems?.push({
          id: m.id,
          knowledgePoint: m.knowledge_point,
          masteryStatus: "unmastered",
          errorReason: m.error_reason,
        });
      }
      bySubjectMap.set(m.subject, current);
    }

    const mistakesTotal = mistakes.length;
    const masteryRate =
      mistakesTotal > 0 ? Math.round((mastered / mistakesTotal) * 100) : 100;

    // 4. Weekly timetable for enrolled classes
    let timetable: StudentTimetableSlot[] = [];
    if (classIds.length > 0) {
      const placeholders = classIds.map(() => "?").join(", ");
      const ttRows = await db
        .prepare(
          `SELECT t.id, t.class_id, t.teacher_user_id, t.day_of_week, t.period_label,
                  t.start_time, t.end_time, t.subject, t.room, t.note, t.created_at, t.updated_at,
                  gc.class_name, gc.class_name_en
           FROM class_timetable_slots t
           JOIN grades_classes gc ON gc.id = t.class_id
           WHERE t.class_id IN (${placeholders})`,
        )
        .bind(...classIds)
        .all<{
          id: string;
          class_id: string;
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
          class_name: string;
          class_name_en: string;
        }>();

      timetable = (ttRows.results ?? [])
        .map((r) => ({
          id: r.id,
          classId: r.class_id,
          teacherUserId: r.teacher_user_id,
          dayOfWeek: r.day_of_week,
          periodLabel: r.period_label,
          startTime: r.start_time,
          endTime: r.end_time,
          subject: r.subject,
          room: r.room,
          note: r.note,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
          className: r.class_name,
          classNameEn: r.class_name_en,
        }))
        .sort((a, b) => {
          const dDiff = dayOrder(a.dayOfWeek) - dayOrder(b.dayOfWeek);
          return dDiff !== 0 ? dDiff : a.startTime.localeCompare(b.startTime);
        });
    }

    // 5. Class & School Announcements for enrolled classes
    let announcements: AnnouncementItem[] = [];
    if (classIds.length > 0) {
      const placeholders = classIds.map(() => "?").join(", ");
      const annRows = await db
        .prepare(
          `SELECT a.id, a.class_id, a.audience, a.title_zh, a.title_en, a.body_zh, a.body_en,
                  a.priority, a.is_pinned, a.author_user_id, a.published_at,
                  a.attachment_key, a.attachment_name, a.attachment_mime, a.updated_at, a.last_reminded_at,
                  u.display_name AS author_name, u.display_name_en AS author_name_en,
                  ar.acknowledged_at AS acknowledged_at
           FROM announcements a
           JOIN users u ON u.id = a.author_user_id
           LEFT JOIN announcement_receipts ar ON ar.announcement_id = a.id AND ar.user_id = ?
           WHERE a.school_id = ?
             AND (
               a.class_id IN (${placeholders})
               OR (a.class_id IS NULL AND a.audience IN ('all', 'parents'))
             )
           ORDER BY a.is_pinned DESC, a.published_at DESC
           LIMIT 20`,
        )
        .bind(parent.id, childLink.schoolId, ...classIds)
        .all<{
          id: string;
          class_id: string | null;
          audience: "all" | "teachers" | "students" | "parents";
          title_zh: string;
          title_en: string;
          body_zh: string;
          body_en: string;
          priority: "normal" | "important" | "urgent";
          is_pinned: number;
          author_user_id: string;
          published_at: string;
          attachment_key?: string | null;
          attachment_name?: string | null;
          attachment_mime?: string | null;
          updated_at?: string | null;
          last_reminded_at?: string | null;
          author_name: string;
          author_name_en: string;
          acknowledged_at: string | null;
        }>();

      announcements = (annRows.results ?? []).map((r) => ({
        id: r.id,
        classId: r.class_id,
        audience: r.audience,
        titleZh: r.title_zh,
        titleEn: r.title_en,
        bodyZh: r.body_zh,
        bodyEn: r.body_en,
        priority: r.priority,
        isPinned: Boolean(r.is_pinned),
        authorId: r.author_user_id,
        authorName: r.author_name,
        authorNameEn: r.author_name_en,
        publishedAt: r.published_at,
        updatedAt: r.updated_at ?? null,
        lastRemindedAt: r.last_reminded_at ?? null,
        attachmentKey: r.attachment_key ?? null,
        attachmentName: r.attachment_name ?? null,
        attachmentMime: r.attachment_mime ?? null,
        acknowledgedByMe: Boolean(r.acknowledged_at),
        acknowledgedAt: r.acknowledged_at ?? null,
      }));
    } else {
      const annRows = await db
        .prepare(
          `SELECT a.id, a.class_id, a.audience, a.title_zh, a.title_en, a.body_zh, a.body_en,
                  a.priority, a.is_pinned, a.author_user_id, a.published_at,
                  a.attachment_key, a.attachment_name, a.attachment_mime, a.updated_at, a.last_reminded_at,
                  u.display_name AS author_name, u.display_name_en AS author_name_en,
                  ar.acknowledged_at AS acknowledged_at
           FROM announcements a
           JOIN users u ON u.id = a.author_user_id
           LEFT JOIN announcement_receipts ar ON ar.announcement_id = a.id AND ar.user_id = ?
           WHERE a.school_id = ? AND a.class_id IS NULL AND a.audience IN ('all', 'parents')
           ORDER BY a.is_pinned DESC, a.published_at DESC
           LIMIT 20`,
        )
        .bind(parent.id, childLink.schoolId)
        .all<{
          id: string;
          class_id: string | null;
          audience: "all" | "teachers" | "students" | "parents";
          title_zh: string;
          title_en: string;
          body_zh: string;
          body_en: string;
          priority: "normal" | "important" | "urgent";
          is_pinned: number;
          author_user_id: string;
          published_at: string;
          attachment_key?: string | null;
          attachment_name?: string | null;
          attachment_mime?: string | null;
          updated_at?: string | null;
          last_reminded_at?: string | null;
          author_name: string;
          author_name_en: string;
          acknowledged_at: string | null;
        }>();

      announcements = (annRows.results ?? []).map((r) => ({
        id: r.id,
        classId: r.class_id,
        audience: r.audience,
        titleZh: r.title_zh,
        titleEn: r.title_en,
        bodyZh: r.body_zh,
        bodyEn: r.body_en,
        priority: r.priority,
        isPinned: Boolean(r.is_pinned),
        authorId: r.author_user_id,
        authorName: r.author_name,
        authorNameEn: r.author_name_en,
        publishedAt: r.published_at,
        updatedAt: r.updated_at ?? null,
        lastRemindedAt: r.last_reminded_at ?? null,
        attachmentKey: r.attachment_key ?? null,
        attachmentName: r.attachment_name ?? null,
        attachmentMime: r.attachment_mime ?? null,
        acknowledgedByMe: Boolean(r.acknowledged_at),
        acknowledgedAt: r.acknowledged_at ?? null,
      }));
    }

    // 6. Unified Chronological School Performance Timeline
    const timeline: ParentTimelineEvent[] = [];
    const nowIso = new Date().toISOString();

    for (const att of attendanceRecords.slice(0, 10)) {
      const statusMap = {
        present: { zh: "正常出勤", en: "Present", tone: "emerald" as const },
        late: { zh: "迟到", en: "Late", tone: "amber" as const },
        absent: { zh: "缺勤", en: "Absent", tone: "rose" as const },
        excused: { zh: "请假", en: "Excused", tone: "slate" as const },
      }[att.status];

      timeline.push({
        id: `tl_att_${att.id}`,
        type: "attendance",
        timestamp: `${att.recordDate}T08:00:00.000Z`,
        titleZh: `考勤记录：${statusMap.zh}`,
        titleEn: `Attendance: ${statusMap.en}`,
        detailZh: att.noteZh || `${att.recordDate} 课堂考勤状态为「${statusMap.zh}」`,
        detailEn: att.noteEn || `Attendance marked as ${statusMap.en} on ${att.recordDate}`,
        badgeZh: statusMap.zh,
        badgeEn: statusMap.en,
        tone: statusMap.tone,
        classId: att.classId,
        actionHint:
          att.status === "absent" ? "absent" : att.status === "late" ? "late" : undefined,
      });
    }

    for (const asg of assignments) {
      if (asg.submissionStatus === "graded" && typeof asg.score === "number") {
        const ts = asg.gradedAt || asg.submittedAt || asg.dueAt;
        const feedbackSnippet = asg.feedback || asg.aiFeedback?.feedback || "";
        const ratio = asg.score / Math.max(1, asg.maxScore);
        timeline.push({
          id: `tl_grade_${asg.id}`,
          type: "grade",
          timestamp: ts,
          titleZh: `${asg.titleZh}（${asg.score}/${asg.maxScore} 分）`,
          titleEn: `${asg.titleEn} (${asg.score}/${asg.maxScore})`,
          detailZh: feedbackSnippet || `${asg.courseNameZh} 已批改完成`,
          detailEn: feedbackSnippet || `Graded in ${asg.courseNameEn}`,
          badgeZh: `${asg.score}/${asg.maxScore} 分`,
          badgeEn: `${asg.score}/${asg.maxScore}`,
          tone: ratio >= 0.85 ? "emerald" : ratio < 0.6 ? "rose" : "indigo",
          classId: asg.classId,
          subject: asg.courseNameZh,
          actionHint: ratio < 0.6 ? "low_score" : undefined,
        });
      } else if (asg.submissionStatus === "submitted" || asg.submissionStatus === "late") {
        const ts = asg.submittedAt || asg.dueAt;
        timeline.push({
          id: `tl_sub_${asg.id}`,
          type: "grade",
          timestamp: ts,
          titleZh: `已提交：${asg.titleZh}`,
          titleEn: `Submitted: ${asg.titleEn}`,
          detailZh: `${asg.courseNameZh} · 等待老师批改`,
          detailEn: `${asg.courseNameEn} · Awaiting teacher grading`,
          badgeZh: asg.submissionStatus === "late" ? "迟交" : "已提交",
          badgeEn: asg.submissionStatus === "late" ? "Late" : "Submitted",
          tone: asg.submissionStatus === "late" ? "amber" : "indigo",
          classId: asg.classId,
          subject: asg.courseNameZh,
        });
      } else if (asg.submissionStatus === "pending") {
        const isOverdue = asg.dueAt < nowIso;
        const dueDateShort = asg.dueAt.slice(0, 10);
        timeline.push({
          id: isOverdue ? `tl_overdue_${asg.id}` : `tl_pending_${asg.id}`,
          type: "grade",
          timestamp: asg.dueAt,
          titleZh: isOverdue ? `已逾期未交：${asg.titleZh}` : `待提交作业：${asg.titleZh}`,
          titleEn: isOverdue ? `Overdue: ${asg.titleEn}` : `Pending Homework: ${asg.titleEn}`,
          detailZh: isOverdue
            ? `${asg.courseNameZh} · 原定截止 ${dueDateShort}，尚未提交，建议及时跟进`
            : `${asg.courseNameZh} · 截止日期 ${dueDateShort}，请提醒孩子按时完成`,
          detailEn: isOverdue
            ? `${asg.courseNameEn} · Was due ${dueDateShort} and not yet submitted`
            : `${asg.courseNameEn} · Due ${dueDateShort}, awaiting submission`,
          badgeZh: isOverdue ? "已逾期未交" : "待提交",
          badgeEn: isOverdue ? "Overdue" : "Pending",
          tone: isOverdue ? "rose" : "amber",
          actionHint: isOverdue ? "overdue" : "pending",
          classId: asg.classId,
          subject: asg.courseNameZh,
        });
      }
    }

    for (const ann of announcements.slice(0, 10)) {
      timeline.push({
        id: `tl_ann_${ann.id}`,
        type: "announcement",
        timestamp: ann.publishedAt,
        titleZh: ann.titleZh,
        titleEn: ann.titleEn,
        detailZh: ann.bodyZh,
        detailEn: ann.bodyEn,
        badgeZh:
          ann.priority === "urgent"
            ? "紧急通知"
            : ann.priority === "important"
              ? "重要通知"
              : "班级通知",
        badgeEn:
          ann.priority === "urgent"
            ? "Urgent"
            : ann.priority === "important"
              ? "Important"
              : "Notice",
        tone: ann.priority === "urgent" ? "rose" : ann.priority === "important" ? "amber" : "slate",
        announcementId: ann.id,
        acknowledgedByMe: Boolean(ann.acknowledgedByMe),
        acknowledgedAt: ann.acknowledgedAt ?? null,
      });
    }

    timeline.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

    return {
      child: {
        studentId: childLink.studentId,
        displayName: childLink.displayName,
        displayNameEn: childLink.displayNameEn,
        relationship: childLink.relationship,
        className: primaryClass?.className ?? "未分班",
        classNameEn: primaryClass?.classNameEn ?? "Unassigned",
      },
      enrolledClasses,
      attendanceSummary: {
        total: attTotal,
        present,
        late,
        absent,
        excused,
        rate: attRate,
      },
      attendanceRecords,
      assignmentSummary: {
        total: assignments.length,
        completed: completedCount,
        graded: gradedList.length,
        pending: pendingCount,
        averageScore,
      },
      assignments,
      mistakesSummary: {
        total: mistakesTotal,
        mastered,
        reviewing,
        unmastered,
        masteryRate,
        bySubject: Array.from(bySubjectMap.values()),
      },
      timetable,
      announcements,
      timeline,
    };
  }

  // ==================== 2. AI Weekly Learning Reports ====================

  private mapWeeklyReportRow(row: {
    id: string;
    student_user_id: string;
    parent_user_id: string;
    locale: Locale;
    week_start: string;
    week_end: string;
    title: string;
    summary: string;
    highlights_json: string;
    weak_points_json: string;
    study_habits_json: string;
    parent_tips_json: string;
    metrics_snapshot_json: string;
    ai_provider: string | null;
    ai_model: string | null;
    used_fallback: number;
    created_at: string;
  }): ParentWeeklyReportItem {
    return {
      id: row.id,
      studentUserId: row.student_user_id,
      parentUserId: row.parent_user_id,
      locale: row.locale,
      weekStart: row.week_start,
      weekEnd: row.week_end,
      title: row.title,
      summary: row.summary,
      highlights: safeParseJson<string[]>(row.highlights_json, []),
      weakPoints: safeParseJson<string[]>(row.weak_points_json, []),
      studyHabits: safeParseJson<string[]>(row.study_habits_json, []),
      parentTips: safeParseJson<string[]>(row.parent_tips_json, []),
      metricsSnapshot: safeParseJson<ParentWeeklyReportMetrics>(row.metrics_snapshot_json, {
        attendanceRate: 100,
        presentCount: 0,
        lateCount: 0,
        absentCount: 0,
        excusedCount: 0,
        averageScore: null,
        completedAssignments: 0,
        totalAssignments: 0,
        gradedAssignments: 0,
        totalMistakes: 0,
        masteredMistakes: 0,
        reviewingMistakes: 0,
        unmasteredMistakes: 0,
      }),
      aiProvider: row.ai_provider,
      aiModel: row.ai_model,
      usedFallback: Boolean(row.used_fallback),
      createdAt: row.created_at,
    };
  }

  async listWeeklyReports(
    parent: AuthUser,
    studentId: string,
  ): Promise<ParentWeeklyReportItem[]> {
    await this.ensureParentLinkedToChild(parent, studentId);
    const db = this.requireDb();
    const rows = await db
      .prepare(
        `SELECT id, student_user_id, parent_user_id, locale, week_start, week_end,
                title, summary, highlights_json, weak_points_json, study_habits_json,
                parent_tips_json, metrics_snapshot_json, ai_provider, ai_model, used_fallback, created_at
         FROM parent_weekly_reports
         WHERE student_user_id = ? AND parent_user_id = ?
         ORDER BY created_at DESC
         LIMIT 20`,
      )
      .bind(studentId, parent.id)
      .all<{
        id: string;
        student_user_id: string;
        parent_user_id: string;
        locale: Locale;
        week_start: string;
        week_end: string;
        title: string;
        summary: string;
        highlights_json: string;
        weak_points_json: string;
        study_habits_json: string;
        parent_tips_json: string;
        metrics_snapshot_json: string;
        ai_provider: string | null;
        ai_model: string | null;
        used_fallback: number;
        created_at: string;
      }>();

    return (rows.results ?? []).map((r) => this.mapWeeklyReportRow(r));
  }

  async getWeeklyReport(
    parent: AuthUser,
    studentId: string,
    reportId: string,
  ): Promise<ParentWeeklyReportItem> {
    await this.ensureParentLinkedToChild(parent, studentId);
    const db = this.requireDb();
    const row = await db
      .prepare(
        `SELECT id, student_user_id, parent_user_id, locale, week_start, week_end,
                title, summary, highlights_json, weak_points_json, study_habits_json,
                parent_tips_json, metrics_snapshot_json, ai_provider, ai_model, used_fallback, created_at
         FROM parent_weekly_reports
         WHERE id = ? AND student_user_id = ? AND parent_user_id = ?
         LIMIT 1`,
      )
      .bind(reportId, studentId, parent.id)
      .first<{
        id: string;
        student_user_id: string;
        parent_user_id: string;
        locale: Locale;
        week_start: string;
        week_end: string;
        title: string;
        summary: string;
        highlights_json: string;
        weak_points_json: string;
        study_habits_json: string;
        parent_tips_json: string;
        metrics_snapshot_json: string;
        ai_provider: string | null;
        ai_model: string | null;
        used_fallback: number;
        created_at: string;
      }>();

    if (!row) {
      throw new WorkbenchError(404, "NOT_FOUND", "Weekly learning report not found");
    }
    return this.mapWeeklyReportRow(row);
  }

  private async aggregatePeriodData(
    db: D1Database,
    studentId: string,
    classIds: string[],
    startDate: string,
    endDate: string,
  ): Promise<{
    attendanceRate: number;
    attendanceRecordsCount: number;
    presentCount: number;
    lateCount: number;
    absentCount: number;
    excusedCount: number;
    attendanceNotes: string[];
    averageScore: number | null;
    completedAssignments: number;
    totalAssignments: number;
    gradedAssignments: number;
    recentGradedNotes: string[];
    totalMistakes: number;
    masteredMistakes: number;
    reviewingMistakes: number;
    unmasteredMistakes: number;
    weakKnowledgePoints: string[];
  }> {
    // 1. Period-filtered attendance
    const attRows = await db
      .prepare(
        `SELECT record_date, status, note_zh, note_en
         FROM attendance_records
         WHERE student_user_id = ? AND record_date BETWEEN ? AND ?
         ORDER BY record_date DESC, created_at DESC`,
      )
      .bind(studentId, startDate, endDate)
      .all<{
        record_date: string;
        status: "present" | "late" | "absent" | "excused";
        note_zh: string;
        note_en: string;
      }>();

    const attList = attRows.results ?? [];
    const presentCount = attList.filter((r) => r.status === "present").length;
    const lateCount = attList.filter((r) => r.status === "late").length;
    const absentCount = attList.filter((r) => r.status === "absent").length;
    const excusedCount = attList.filter((r) => r.status === "excused").length;
    const attendanceRecordsCount = attList.length;
    const attendanceRate =
      attendanceRecordsCount > 0 ? Math.round((presentCount / attendanceRecordsCount) * 100) : 100;
    const attendanceNotes = attList
      .slice(0, 5)
      .map((a) => `${a.record_date} [${a.status}] ${a.note_zh || a.note_en || ""}`.trim());

    // 2. Period-filtered assignments & submissions
    let totalAssignments = 0;
    let completedAssignments = 0;
    let gradedAssignments = 0;
    let averageScore: number | null = null;
    let recentGradedNotes: string[] = [];

    if (classIds.length > 0) {
      const placeholders = classIds.map(() => "?").join(", ");
      const nowIsoWeekly = new Date().toISOString();
      const asgRows = await db
        .prepare(
          `SELECT a.id, a.title_zh, a.max_score, a.due_at,
                  s.status AS sub_status, s.score, s.feedback, s.ai_feedback_json,
                  s.submitted_at, s.graded_at
           FROM assignments a
           LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = ?
           WHERE a.class_id IN (${placeholders})
             AND a.status != 'draft'
             AND (a.publish_at IS NULL OR a.publish_at <= ?)
             AND (
               substr(a.due_at, 1, 10) BETWEEN ? AND ?
               OR (s.submitted_at IS NOT NULL AND substr(s.submitted_at, 1, 10) BETWEEN ? AND ?)
               OR (s.graded_at IS NOT NULL AND substr(s.graded_at, 1, 10) BETWEEN ? AND ?)
             )
           ORDER BY COALESCE(s.graded_at, s.submitted_at, a.due_at) DESC`,
        )
        .bind(
          studentId,
          ...classIds,
          nowIsoWeekly,
          startDate,
          endDate,
          startDate,
          endDate,
          startDate,
          endDate,
        )
        .all<{
          id: string;
          title_zh: string;
          max_score: number;
          due_at: string;
          sub_status: "pending" | "submitted" | "graded" | "late" | null;
          score: number | null;
          feedback: string | null;
          ai_feedback_json: string | null;
          submitted_at: string | null;
          graded_at: string | null;
        }>();

      const asgList = asgRows.results ?? [];
      totalAssignments = asgList.length;
      completedAssignments = asgList.filter(
        (r) => r.sub_status === "submitted" || r.sub_status === "graded" || r.sub_status === "late",
      ).length;
      const gradedList = asgList.filter((r) => typeof r.score === "number");
      gradedAssignments = gradedList.length;
      averageScore =
        gradedList.length > 0
          ? Math.round(
              gradedList.reduce((acc, item) => acc + (item.score ?? 0), 0) / gradedList.length,
            )
          : null;

      recentGradedNotes = asgList
        .filter((r) => {
          const aiFb = safeParseJson<AIGradeSuggestion | null>(r.ai_feedback_json, null);
          return Boolean(r.feedback || aiFb?.feedback || typeof r.score === "number");
        })
        .slice(0, 5)
        .map((r) => {
          const aiFb = safeParseJson<AIGradeSuggestion | null>(r.ai_feedback_json, null);
          const fb = r.feedback || aiFb?.feedback || "";
          return `${r.title_zh} (${r.score ?? "-"}/${r.max_score})${fb ? `: ${fb}` : ""}`;
        });
    }

    // 3. Period-filtered mistakes
    const mistakeRows = await db
      .prepare(
        `SELECT subject, knowledge_point, mastery_status
         FROM student_mistakes
         WHERE student_user_id = ?
           AND (
             substr(updated_at, 1, 10) BETWEEN ? AND ?
             OR substr(created_at, 1, 10) BETWEEN ? AND ?
           )
         ORDER BY updated_at DESC`,
      )
      .bind(studentId, startDate, endDate, startDate, endDate)
      .all<{
        subject: string;
        knowledge_point: string;
        mastery_status: "unmastered" | "reviewing" | "mastered";
      }>();

    const mList = mistakeRows.results ?? [];
    const totalMistakes = mList.length;
    const masteredMistakes = mList.filter((m) => m.mastery_status === "mastered").length;
    const reviewingMistakes = mList.filter((m) => m.mastery_status === "reviewing").length;
    const unmasteredMistakes = mList.filter((m) => m.mastery_status === "unmastered").length;
    const weakKnowledgePoints = mList
      .filter((m) => m.mastery_status !== "mastered")
      .slice(0, 6)
      .map((r) => `${r.subject} - ${r.knowledge_point}`);

    return {
      attendanceRate,
      attendanceRecordsCount,
      presentCount,
      lateCount,
      absentCount,
      excusedCount,
      attendanceNotes,
      averageScore,
      completedAssignments,
      totalAssignments,
      gradedAssignments,
      recentGradedNotes,
      totalMistakes,
      masteredMistakes,
      reviewingMistakes,
      unmasteredMistakes,
      weakKnowledgePoints,
    };
  }

  async buildWeeklyReportAIContext(
    parent: AuthUser,
    studentId: string,
    weekStart?: string,
    weekEnd?: string,
  ): Promise<{
    schoolId: string;
    context: Omit<ParentWeeklyReportAIContext, "provider" | "model" | "apiKey" | "baseUrl" | "locale">;
  }> {
    const childLink = await this.ensureParentLinkedToChild(parent, studentId);
    const db = this.requireDb();

    if (weekStart !== undefined && weekStart.trim() !== "" && !isValidIsoDate(weekStart)) {
      throw new WorkbenchError(
        400,
        "INVALID_DATE_RANGE",
        "Invalid weekStart format; expected YYYY-MM-DD",
      );
    }
    if (weekEnd !== undefined && weekEnd.trim() !== "" && !isValidIsoDate(weekEnd)) {
      throw new WorkbenchError(
        400,
        "INVALID_DATE_RANGE",
        "Invalid weekEnd format; expected YYYY-MM-DD",
      );
    }

    const defaults = defaultWeekRange();
    const resolvedStart =
      weekStart && isValidIsoDate(weekStart) ? weekStart.trim() : defaults.weekStart;
    const resolvedEnd =
      weekEnd && isValidIsoDate(weekEnd) ? weekEnd.trim() : defaults.weekEnd;

    if (resolvedStart > resolvedEnd) {
      throw new WorkbenchError(
        400,
        "INVALID_DATE_RANGE",
        "weekStart must be on or before weekEnd",
      );
    }

    const enrolledClasses = await this.getStudentEnrolledClasses(studentId);
    const classIds = enrolledClasses.map((c) => c.id);

    const periodData = await this.aggregatePeriodData(
      db,
      studentId,
      classIds,
      resolvedStart,
      resolvedEnd,
    );

    const { prevStart, prevEnd } = computePreviousPeriodRange(resolvedStart, resolvedEnd);
    const prevData = await this.aggregatePeriodData(db, studentId, classIds, prevStart, prevEnd);

    // Cumulative mistake baseline (clearly separated from selected period activity)
    const cumulativeMistakeRow = await db
      .prepare(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN mastery_status = 'mastered' THEN 1 ELSE 0 END) AS mastered
         FROM student_mistakes
         WHERE student_user_id = ?`,
      )
      .bind(studentId)
      .first<{ total: number; mastered: number | null }>();

    const cumulativeTotalMistakes = Number(cumulativeMistakeRow?.total ?? 0);
    const cumulativeMasteredMistakes = Number(cumulativeMistakeRow?.mastered ?? 0);

    const metrics: ParentWeeklyReportMetrics = {
      attendanceRate: periodData.attendanceRate,
      attendanceRecordsCount: periodData.attendanceRecordsCount,
      presentCount: periodData.presentCount,
      lateCount: periodData.lateCount,
      absentCount: periodData.absentCount,
      excusedCount: periodData.excusedCount,
      averageScore: periodData.averageScore,
      completedAssignments: periodData.completedAssignments,
      totalAssignments: periodData.totalAssignments,
      gradedAssignments: periodData.gradedAssignments,
      totalMistakes: periodData.totalMistakes,
      masteredMistakes: periodData.masteredMistakes,
      reviewingMistakes: periodData.reviewingMistakes,
      unmasteredMistakes: periodData.unmasteredMistakes,
      cumulativeTotalMistakes,
      cumulativeMasteredMistakes,
      previousPeriod: {
        weekStart: prevStart,
        weekEnd: prevEnd,
        attendanceRate: prevData.attendanceRecordsCount > 0 ? prevData.attendanceRate : null,
        attendanceRecordsCount: prevData.attendanceRecordsCount,
        averageScore: prevData.averageScore,
        completedAssignments: prevData.completedAssignments,
        totalAssignments: prevData.totalAssignments,
        totalMistakes: prevData.totalMistakes,
        masteredMistakes: prevData.masteredMistakes,
      },
    };

    return {
      schoolId: childLink.schoolId,
      context: {
        studentName: childLink.displayName,
        studentNameEn: childLink.displayNameEn,
        classNames: enrolledClasses.map((c) => c.className),
        weekStart: resolvedStart,
        weekEnd: resolvedEnd,
        metrics,
        recentGradedNotes: periodData.recentGradedNotes,
        weakKnowledgePoints: periodData.weakKnowledgePoints,
        attendanceNotes: periodData.attendanceNotes,
      },
    };
  }

  async saveWeeklyReport(input: {
    schoolId: string;
    studentId: string;
    parentId: string;
    locale: Locale;
    weekStart: string;
    weekEnd: string;
    metrics: ParentWeeklyReportMetrics;
    aiResult: ParentWeeklyReportAIResult;
  }): Promise<ParentWeeklyReportItem> {
    const db = this.requireDb();
    const id = `pwr_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();

    await db
      .prepare(
        `INSERT INTO parent_weekly_reports (
           id, school_id, student_user_id, parent_user_id, locale, week_start, week_end,
           title, summary, highlights_json, weak_points_json, study_habits_json,
           parent_tips_json, metrics_snapshot_json, ai_provider, ai_model, used_fallback, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        input.schoolId,
        input.studentId,
        input.parentId,
        input.locale,
        input.weekStart,
        input.weekEnd,
        input.aiResult.title,
        input.aiResult.summary,
        JSON.stringify(input.aiResult.highlights),
        JSON.stringify(input.aiResult.weakPoints),
        JSON.stringify(input.aiResult.studyHabits),
        JSON.stringify(input.aiResult.parentTips),
        JSON.stringify(input.metrics),
        input.aiResult.provider,
        input.aiResult.model,
        input.aiResult.usedFallback ? 1 : 0,
        nowIso,
      )
      .run();

    return {
      id,
      studentUserId: input.studentId,
      parentUserId: input.parentId,
      locale: input.locale,
      weekStart: input.weekStart,
      weekEnd: input.weekEnd,
      title: input.aiResult.title,
      summary: input.aiResult.summary,
      highlights: input.aiResult.highlights,
      weakPoints: input.aiResult.weakPoints,
      studyHabits: input.aiResult.studyHabits,
      parentTips: input.aiResult.parentTips,
      metricsSnapshot: input.metrics,
      aiProvider: input.aiResult.provider,
      aiModel: input.aiResult.model,
      usedFallback: input.aiResult.usedFallback,
      createdAt: nowIso,
    };
  }

  // ==================== 3. Two-Way Home-School Messaging ====================

  async listParentThreads(
    parent: AuthUser,
    studentId: string,
  ): Promise<ParentThreadsResponse> {
    await this.ensureParentLinkedToChild(parent, studentId);
    const db = this.requireDb();
    const eligibleTeachers = await this.getEligibleTeachersForStudent(studentId);

    const teachers: HomeSchoolContactTeacher[] = [];
    let totalUnread = 0;

    for (const teacher of eligibleTeachers) {
      const unreadRow = await db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM home_school_messages
           WHERE student_user_id = ?
             AND sender_user_id = ?
             AND recipient_user_id = ?
             AND read_at IS NULL`,
        )
        .bind(studentId, teacher.teacherId, parent.id)
        .first<{ cnt: number }>();

      const latestRow = await db
        .prepare(
          `SELECT body, created_at
           FROM home_school_messages
           WHERE student_user_id = ?
             AND (
               (sender_user_id = ? AND recipient_user_id = ?)
               OR (sender_user_id = ? AND recipient_user_id = ?)
             )
           ORDER BY created_at DESC
           LIMIT 1`,
        )
        .bind(studentId, parent.id, teacher.teacherId, teacher.teacherId, parent.id)
        .first<{ body: string; created_at: string }>();

      const unreadCount = Number(unreadRow?.cnt ?? 0);
      totalUnread += unreadCount;

      teachers.push({
        teacherId: teacher.teacherId,
        displayName: teacher.displayName,
        displayNameEn: teacher.displayNameEn,
        email: teacher.email,
        classId: teacher.classId,
        className: teacher.className,
        classNameEn: teacher.classNameEn,
        subjects: teacher.subjects,
        subjectsEn: teacher.subjectsEn,
        unreadCount,
        lastMessageAt: latestRow?.created_at ?? null,
        lastMessagePreview: latestRow?.body ? latestRow.body.slice(0, 80) : null,
      });
    }

    teachers.sort((a, b) => {
      if (a.unreadCount !== b.unreadCount) return b.unreadCount - a.unreadCount;
      if (a.lastMessageAt && b.lastMessageAt) return b.lastMessageAt.localeCompare(a.lastMessageAt);
      if (a.lastMessageAt) return -1;
      if (b.lastMessageAt) return 1;
      return a.displayName.localeCompare(b.displayName);
    });

    return { childId: studentId, teachers, totalUnread };
  }

  async getUnreadSummaryForParent(parent: AuthUser): Promise<ParentUnreadSummaryResponse> {
    if (parent.role !== "parent" && parent.role !== "admin") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only parents can access this resource");
    }
    const db = this.requireDb();
    const linkedRows = await db
      .prepare("SELECT student_user_id FROM parent_student_links WHERE parent_user_id = ?")
      .bind(parent.id)
      .all<{ student_user_id: string }>();

    const unreadByChild: Record<string, number> = {};
    const linkedIds = (linkedRows.results ?? []).map((r) => r.student_user_id);
    for (const sid of linkedIds) {
      unreadByChild[sid] = 0;
    }

    if (linkedIds.length === 0) {
      return { totalUnread: 0, unreadByChild };
    }

    const placeholders = linkedIds.map(() => "?").join(", ");
    const rows = await db
      .prepare(
        `SELECT student_user_id, COUNT(*) AS cnt
         FROM home_school_messages
         WHERE recipient_user_id = ?
           AND read_at IS NULL
           AND student_user_id IN (${placeholders})
         GROUP BY student_user_id`,
      )
      .bind(parent.id, ...linkedIds)
      .all<{ student_user_id: string; cnt: number }>();

    let totalUnread = 0;
    for (const row of rows.results ?? []) {
      const count = Number(row.cnt ?? 0);
      unreadByChild[row.student_user_id] = count;
      totalUnread += count;
    }

    return { totalUnread, unreadByChild };
  }

  async getParentThreadMessages(
    parent: AuthUser,
    studentId: string,
    teacherId: string,
  ): Promise<ThreadMessagesResponse> {
    await this.ensureParentLinkedToChild(parent, studentId);
    await this.ensureTeacherEligibleForChild(studentId, teacherId);
    return this.fetchAndMarkThreadMessages(parent.id, teacherId, studentId);
  }

  async sendParentThreadMessage(
    parent: AuthUser,
    studentId: string,
    teacherId: string,
    req: SendHomeSchoolThreadMessageRequest,
  ): Promise<HomeSchoolThreadMessage> {
    const childLink = await this.ensureParentLinkedToChild(parent, studentId);
    const { classId } = await this.ensureTeacherEligibleForChild(studentId, teacherId);

    const body = req.body?.trim();
    if (!body) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "Message body is required");
    }
    const subject = req.subject?.trim() ?? "";

    return this.insertThreadMessage({
      schoolId: childLink.schoolId,
      classId: req.classId ?? classId,
      senderUser: parent,
      recipientUserId: teacherId,
      studentUserId: studentId,
      subject,
      body,
    });
  }

  async listTeacherThreads(
    teacher: AuthUser,
    classIdFilter?: string,
  ): Promise<TeacherThreadsResponse> {
    if (teacher.role !== "teacher" && teacher.role !== "admin") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only teachers can access this resource");
    }
    const db = this.requireDb();
    const managedClassIds = await this.getTeacherManagedClassIds(teacher);

    if (classIdFilter) {
      if (!managedClassIds.includes(classIdFilter)) {
        throw new WorkbenchError(
          403,
          "FORBIDDEN",
          "You do not manage or teach this class",
        );
      }
    }

    const targetClassIds = classIdFilter ? [classIdFilter] : managedClassIds;
    if (targetClassIds.length === 0) {
      return { contacts: [], totalUnread: 0 };
    }

    const placeholders = targetClassIds.map(() => "?").join(", ");
    const rows = await db
      .prepare(
        `SELECT DISTINCT
           psl.parent_user_id AS parent_id,
           p.display_name AS parent_name,
           p.display_name_en AS parent_name_en,
           p.email AS parent_email,
           psl.relationship,
           s.id AS student_id,
           s.display_name AS student_name,
           s.display_name_en AS student_name_en,
           gc.id AS class_id,
           gc.class_name,
           gc.class_name_en
         FROM class_enrollments ce
         JOIN grades_classes gc ON gc.id = ce.class_id
         JOIN users s ON s.id = ce.student_user_id
         JOIN parent_student_links psl ON psl.student_user_id = s.id
         JOIN users p ON p.id = psl.parent_user_id
         WHERE ce.class_id IN (${placeholders})
         ORDER BY gc.class_name ASC, s.display_name ASC`,
      )
      .bind(...targetClassIds)
      .all<{
        parent_id: string;
        parent_name: string;
        parent_name_en: string;
        parent_email: string;
        relationship: "mother" | "father" | "guardian";
        student_id: string;
        student_name: string;
        student_name_en: string;
        class_id: string;
        class_name: string;
        class_name_en: string;
      }>();

    // Deduplicate by (parent_id, student_id) in case student is in multiple classes taught by same teacher
    const seenPairs = new Set<string>();
    const contacts: HomeSchoolContactParent[] = [];
    let totalUnread = 0;

    for (const r of rows.results ?? []) {
      const pairKey = `${r.parent_id}::${r.student_id}`;
      if (seenPairs.has(pairKey)) continue;
      seenPairs.add(pairKey);

      const unreadRow = await db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM home_school_messages
           WHERE student_user_id = ?
             AND sender_user_id = ?
             AND recipient_user_id = ?
             AND read_at IS NULL`,
        )
        .bind(r.student_id, r.parent_id, teacher.id)
        .first<{ cnt: number }>();

      const latestRow = await db
        .prepare(
          `SELECT body, created_at
           FROM home_school_messages
           WHERE student_user_id = ?
             AND (
               (sender_user_id = ? AND recipient_user_id = ?)
               OR (sender_user_id = ? AND recipient_user_id = ?)
             )
           ORDER BY created_at DESC
           LIMIT 1`,
        )
        .bind(r.student_id, teacher.id, r.parent_id, r.parent_id, teacher.id)
        .first<{ body: string; created_at: string }>();

      const unreadCount = Number(unreadRow?.cnt ?? 0);
      totalUnread += unreadCount;

      contacts.push({
        parentId: r.parent_id,
        parentName: r.parent_name,
        parentNameEn: r.parent_name_en,
        parentEmail: r.parent_email,
        relationship: r.relationship,
        studentId: r.student_id,
        studentName: r.student_name,
        studentNameEn: r.student_name_en,
        classId: r.class_id,
        className: r.class_name,
        classNameEn: r.class_name_en,
        unreadCount,
        lastMessageAt: latestRow?.created_at ?? null,
        lastMessagePreview: latestRow?.body ? latestRow.body.slice(0, 80) : null,
      });
    }

    contacts.sort((a, b) => {
      if (a.unreadCount !== b.unreadCount) return b.unreadCount - a.unreadCount;
      if (a.lastMessageAt && b.lastMessageAt) return b.lastMessageAt.localeCompare(a.lastMessageAt);
      if (a.lastMessageAt) return -1;
      if (b.lastMessageAt) return 1;
      return a.studentName.localeCompare(b.studentName);
    });

    return { contacts, totalUnread };
  }

  async getTeacherThreadMessages(
    teacher: AuthUser,
    studentId: string,
    parentId: string,
  ): Promise<ThreadMessagesResponse> {
    await this.ensureTeacherCanMessageParent(teacher, studentId, parentId);
    return this.fetchAndMarkThreadMessages(teacher.id, parentId, studentId);
  }

  async sendTeacherThreadMessage(
    teacher: AuthUser,
    studentId: string,
    parentId: string,
    req: SendHomeSchoolThreadMessageRequest,
  ): Promise<HomeSchoolThreadMessage> {
    const { classId } = await this.ensureTeacherCanMessageParent(teacher, studentId, parentId);

    const body = req.body?.trim();
    if (!body) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "Message body is required");
    }
    const subject = req.subject?.trim() ?? "";

    return this.insertThreadMessage({
      schoolId: teacher.schoolId,
      classId: req.classId ?? classId,
      senderUser: teacher,
      recipientUserId: parentId,
      studentUserId: studentId,
      subject,
      body,
    });
  }

  private async fetchAndMarkThreadMessages(
    viewerId: string,
    counterpartId: string,
    studentId: string,
  ): Promise<ThreadMessagesResponse> {
    const db = this.requireDb();
    const nowIso = new Date().toISOString();

    const updateRes = await db
      .prepare(
        `UPDATE home_school_messages
         SET read_at = ?
         WHERE student_user_id = ?
           AND sender_user_id = ?
           AND recipient_user_id = ?
           AND read_at IS NULL`,
      )
      .bind(nowIso, studentId, counterpartId, viewerId)
      .run();

    const markedReadCount = Number(updateRes.meta?.changes ?? 0);

    const rows = await db
      .prepare(
        `SELECT m.id, m.class_id, m.student_user_id, m.sender_user_id, m.recipient_user_id,
                m.subject, m.body, m.read_at, m.created_at,
                su.display_name AS sender_name, su.display_name_en AS sender_name_en, su.role AS sender_role,
                ru.display_name AS recipient_name, ru.display_name_en AS recipient_name_en
         FROM home_school_messages m
         JOIN users su ON su.id = m.sender_user_id
         JOIN users ru ON ru.id = m.recipient_user_id
         WHERE m.student_user_id = ?
           AND (
             (m.sender_user_id = ? AND m.recipient_user_id = ?)
             OR (m.sender_user_id = ? AND m.recipient_user_id = ?)
           )
         ORDER BY m.created_at ASC`,
      )
      .bind(studentId, viewerId, counterpartId, counterpartId, viewerId)
      .all<{
        id: string;
        class_id: string | null;
        student_user_id: string | null;
        sender_user_id: string;
        recipient_user_id: string;
        subject: string;
        body: string;
        read_at: string | null;
        created_at: string;
        sender_name: string;
        sender_name_en: string;
        sender_role: UserRole;
        recipient_name: string;
        recipient_name_en: string;
      }>();

    const messages: HomeSchoolThreadMessage[] = (rows.results ?? []).map((r) => ({
      id: r.id,
      classId: r.class_id,
      studentUserId: r.student_user_id,
      senderId: r.sender_user_id,
      senderName: r.sender_name,
      senderNameEn: r.sender_name_en,
      senderRole: r.sender_role,
      recipientId: r.recipient_user_id,
      recipientName: r.recipient_name,
      recipientNameEn: r.recipient_name_en,
      subject: r.subject,
      body: r.body,
      readAt: r.read_at,
      createdAt: r.created_at,
    }));

    return {
      studentId,
      counterpartId,
      messages,
      markedReadCount,
    };
  }

  private async insertThreadMessage(input: {
    schoolId: string;
    classId: string | null;
    senderUser: AuthUser;
    recipientUserId: string;
    studentUserId: string;
    subject: string;
    body: string;
  }): Promise<HomeSchoolThreadMessage> {
    const db = this.requireDb();
    const recipient = await db
      .prepare("SELECT id, display_name, display_name_en FROM users WHERE id = ? LIMIT 1")
      .bind(input.recipientUserId)
      .first<{ id: string; display_name: string; display_name_en: string }>();

    if (!recipient) {
      throw new WorkbenchError(404, "NOT_FOUND", "Recipient user not found");
    }

    const id = `msg_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();

    await db
      .prepare(
        `INSERT INTO home_school_messages (
           id, school_id, class_id, sender_user_id, recipient_user_id,
           student_user_id, subject, body, read_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      )
      .bind(
        id,
        input.schoolId,
        input.classId,
        input.senderUser.id,
        input.recipientUserId,
        input.studentUserId,
        input.subject,
        input.body,
        nowIso,
      )
      .run();

    return {
      id,
      classId: input.classId,
      studentUserId: input.studentUserId,
      senderId: input.senderUser.id,
      senderName: input.senderUser.displayName,
      senderNameEn: input.senderUser.displayNameEn,
      senderRole: input.senderUser.role,
      recipientId: recipient.id,
      recipientName: recipient.display_name,
      recipientNameEn: recipient.display_name_en,
      subject: input.subject,
      body: input.body,
      readAt: null,
      createdAt: nowIso,
    };
  }
}
