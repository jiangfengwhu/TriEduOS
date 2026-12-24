import type {
  AIProviderId,
  AnnouncementItem,
  AssignmentItem,
  AttendanceItem,
  AuthUser,
  CourseItem,
  HomeSchoolMessageItem,
  K12Stage,
  LinkedChildSummary,
  Locale,
  ParentLinkCodeInfo,
  SchoolClassSummary,
  StorageObjectSummary,
  UserRole,
  WorkspaceDashboardResponse,
  WorkspaceRole,
} from "../../shared/types";
import { AuthService } from "../auth/service";
import { buildDemoDashboard, DEMO_ANNOUNCEMENTS, DEMO_MESSAGES } from "./demo-data";

export interface CreateAnnouncementInput {
  authorUser?: AuthUser;
  classId?: string;
  titleZh: string;
  titleEn?: string;
  bodyZh: string;
  bodyEn?: string;
  audience: "all" | "teachers" | "students" | "parents";
  priority: "normal" | "important" | "urgent";
  attachmentKey?: string | null;
  attachmentName?: string | null;
  attachmentMime?: string | null;
}

export interface CreateMessageInput {
  senderUser?: AuthUser;
  senderId?: string;
  recipientId?: string;
  studentId?: string;
  subject: string;
  body: string;
}

export interface RecordAIUsageInput {
  sessionId: string;
  userId?: string;
  role: WorkspaceRole;
  providerId: AIProviderId;
  model: string;
  locale: Locale;
  title: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  usedFallback: boolean;
}

// In-memory store used only when D1 is unavailable (e.g., local preview without migrations)
const fallbackAnnouncements: AnnouncementItem[] = [...DEMO_ANNOUNCEMENTS];
const fallbackMessages: HomeSchoolMessageItem[] = [...DEMO_MESSAGES];

export class TriEduRepository {
  private readonly db?: D1Database;

  constructor(db?: D1Database) {
    this.db = db;
  }

  async getWorkspaceDashboard(
    role: WorkspaceRole,
    materials: StorageObjectSummary[],
    authUser?: AuthUser,
    selectedStudentId?: string,
  ): Promise<WorkspaceDashboardResponse> {
    const authService = new AuthService(this.db);

    if (!this.db) {
      const demo = buildDemoDashboard(role, materials);
      demo.announcements = [...fallbackAnnouncements];
      demo.messages = [...fallbackMessages];
      if (authUser) {
        demo.currentUser = {
          id: authUser.id,
          displayName: authUser.displayName,
          displayNameEn: authUser.displayNameEn,
          role: authUser.role,
          className: demo.currentUser.className,
          classNameEn: demo.currentUser.classNameEn,
        };
        if (role === "teacher" || role === "student") {
          demo.classes = await authService.listClassesForUser(authUser);
          demo.stats.primaryCount =
            role === "teacher" ? demo.classes.length : demo.courses.length;
        }
        if (role === "student") {
          demo.parentLinkCodes = await authService.listParentLinkCodes(authUser);
          demo.attendance = demo.attendance.filter((a) => a.studentId === authUser.id);
        }
        if (role === "parent") {
          const linkedChildren = await authService.listLinkedChildren(authUser);
          demo.linkedChildren = linkedChildren;
          const activeChild = selectedStudentId
            ? linkedChildren.find((c) => c.studentId === selectedStudentId)
            : linkedChildren[0];
          demo.childSummary = activeChild
            ? {
                studentId: activeChild.studentId,
                displayName: activeChild.displayName,
                displayNameEn: activeChild.displayNameEn,
                className: activeChild.className,
                classNameEn: activeChild.classNameEn,
                attendanceRate: activeChild.attendanceRate,
                averageScore: activeChild.averageScore,
                completedAssignments: activeChild.completedAssignments,
                totalAssignments: activeChild.totalAssignments,
              }
            : undefined;
          demo.attendance = activeChild
            ? demo.attendance.filter((a) => a.studentId === activeChild.studentId)
            : [];
          demo.stats = {
            primaryCount: activeChild?.averageScore ?? 0,
            secondaryCount: activeChild?.completedAssignments ?? 0,
            tertiaryValue: activeChild ? `${activeChild.attendanceRate}%` : "—",
            quaternaryCount: demo.messages.length,
          };
        }
      }
      return demo;
    }

    const db = this.db;
    try {
      type DashboardUserRow = {
        id: string;
        display_name: string;
        display_name_en: string;
        role: UserRole;
        class_name: string | null;
        class_name_en: string | null;
      };
      let schoolRow: { id: string; name: string; name_en: string; code: string } | null = null;
      let userRow: DashboardUserRow | null = null;
      let classes: SchoolClassSummary[] = [];
      let linkedChildren: LinkedChildSummary[] | undefined;
      let parentLinkCodes: ParentLinkCodeInfo[] | undefined;
      let activeChild: LinkedChildSummary | undefined;

      // Phase 1: Parallelize independent school/user/scope lookups
      if (authUser) {
        const coreBatchPromise = this.db.batch([
          this.db.prepare("SELECT id, name, name_en, code FROM schools LIMIT 1"),
          this.db
            .prepare(
              `SELECT u.id, u.display_name, u.display_name_en, u.role,
                      gc.class_name, gc.class_name_en
               FROM users u
               LEFT JOIN role_profiles rp ON rp.user_id = u.id
               LEFT JOIN grades_classes gc ON gc.id = rp.class_id
               WHERE u.id = ?
               LIMIT 1`,
            )
            .bind(authUser.id),
        ]);

        if (role === "teacher") {
          const [coreResults, userClasses] = await Promise.all([
            coreBatchPromise,
            authService.listClassesForUser(authUser),
          ]);
          schoolRow =
            ((coreResults[0]?.results?.[0] as
              | { id: string; name: string; name_en: string; code: string }
              | undefined) ?? null);
          userRow =
            ((coreResults[1]?.results?.[0] as DashboardUserRow | undefined) ?? null);
          classes = userClasses;
        } else if (role === "student") {
          const [coreResults, userClasses, linkCodes] = await Promise.all([
            coreBatchPromise,
            authService.listClassesForUser(authUser),
            authService.listParentLinkCodes(authUser),
          ]);
          schoolRow =
            ((coreResults[0]?.results?.[0] as
              | { id: string; name: string; name_en: string; code: string }
              | undefined) ?? null);
          userRow =
            ((coreResults[1]?.results?.[0] as DashboardUserRow | undefined) ?? null);
          classes = userClasses;
          parentLinkCodes = linkCodes;
        } else {
          // parent
          const [coreResults, children] = await Promise.all([
            coreBatchPromise,
            authService.listLinkedChildren(authUser),
          ]);
          schoolRow =
            ((coreResults[0]?.results?.[0] as
              | { id: string; name: string; name_en: string; code: string }
              | undefined) ?? null);
          userRow =
            ((coreResults[1]?.results?.[0] as DashboardUserRow | undefined) ?? null);
          linkedChildren = children;
          activeChild = selectedStudentId
            ? linkedChildren.find((c) => c.studentId === selectedStudentId)
            : linkedChildren[0];
        }

        if (!schoolRow) {
          const demo = buildDemoDashboard(role, materials);
          demo.announcements = [...fallbackAnnouncements];
          demo.messages = [...fallbackMessages];
          return demo;
        }

        if (role === "parent" && activeChild) {
          const childClassRows = await this.db
            .prepare(
              `SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en,
                      gc.subject, gc.academic_year,
                      (SELECT COUNT(DISTINCT ce2.student_user_id) FROM class_enrollments ce2 WHERE ce2.class_id = gc.id) AS student_count
               FROM class_enrollments ce
               JOIN grades_classes gc ON gc.id = ce.class_id
               WHERE ce.student_user_id = ?
               ORDER BY gc.grade_level ASC`,
            )
            .bind(activeChild.studentId)
            .all<{
              id: string;
              stage: K12Stage;
              grade_level: number;
              class_name: string;
              class_name_en: string;
              subject: string | null;
              academic_year: string;
              student_count: number;
            }>();
          classes = (childClassRows.results ?? []).map((row) => ({
            id: row.id,
            stage: row.stage,
            gradeLevel: row.grade_level,
            className: row.class_name,
            classNameEn: row.class_name_en,
            subject: row.subject ?? "",
            academicYear: row.academic_year,
            studentCount: row.student_count,
          }));
        }
      } else {
        schoolRow = await this.db
          .prepare("SELECT id, name, name_en, code FROM schools LIMIT 1")
          .first<{ id: string; name: string; name_en: string; code: string }>();

        if (!schoolRow) {
          const demo = buildDemoDashboard(role, materials);
          demo.announcements = [...fallbackAnnouncements];
          demo.messages = [...fallbackMessages];
          return demo;
        }

        const [userRes, classRes] = await this.db.batch([
          this.db
            .prepare(
              `SELECT u.id, u.display_name, u.display_name_en, u.role,
                      gc.class_name, gc.class_name_en
               FROM users u
               LEFT JOIN role_profiles rp ON rp.user_id = u.id
               LEFT JOIN grades_classes gc ON gc.id = rp.class_id
               WHERE u.school_id = ? AND u.role = ?
               ORDER BY u.id ASC
               LIMIT 1`,
            )
            .bind(schoolRow.id, role),
          this.db
            .prepare(
              `SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en, gc.academic_year,
                      (SELECT COUNT(*) FROM role_profiles rp WHERE rp.class_id = gc.id AND rp.role = 'student') AS student_count
               FROM grades_classes gc
               WHERE gc.school_id = ?
               ORDER BY gc.grade_level ASC`,
            )
            .bind(schoolRow.id),
        ]);

        userRow = (userRes?.results?.[0] as DashboardUserRow | undefined) ?? null;
        classes = (
          (classRes?.results ?? []) as Array<{
            id: string;
            stage: K12Stage;
            grade_level: number;
            class_name: string;
            class_name_en: string;
            academic_year: string;
            student_count: number;
          }>
        ).map((row) => ({
          id: row.id,
          stage: row.stage,
          gradeLevel: row.grade_level,
          className: row.class_name,
          classNameEn: row.class_name_en,
          academicYear: row.academic_year,
          studentCount: row.student_count,
        }));
      }

      const scopedClassIdList = [...new Set(classes.map((c) => c.id))];
      const hasScopedClasses = scopedClassIdList.length > 0;
      const classPlaceholders = scopedClassIdList.map(() => "?").join(", ");
      const isSchoolWide = !authUser || authUser.role === "admin";
      const targetStudentId =
        role === "student"
          ? authUser?.id ?? "usr_student_01"
          : role === "parent"
            ? activeChild?.studentId ?? ""
            : "usr_student_01";
      const nowIso = new Date().toISOString();

      // Phase 2: Build pushed-down SQL queries and execute them in a single db.batch()
      const batchStmts: D1PreparedStatement[] = [];
      let coursesIdx = -1;
      let assignmentsIdx = -1;
      let attendanceIdx = -1;
      let announcementsIdx = -1;
      let messagesIdx = -1;

      // 1. Courses (subjects_courses)
      if (isSchoolWide) {
        coursesIdx = batchStmts.length;
        batchStmts.push(
          this.db
            .prepare(
              `SELECT sc.id, sc.class_id, sc.code, sc.name_zh, sc.name_en, sc.stage, sc.schedule_json,
                      sc.teacher_user_id,
                      u.display_name AS teacher_name, u.display_name_en AS teacher_name_en
               FROM subjects_courses sc
               JOIN users u ON u.id = sc.teacher_user_id
               WHERE sc.school_id = ?
               ORDER BY sc.id ASC`,
            )
            .bind(schoolRow.id),
        );
      } else if (role === "teacher") {
        coursesIdx = batchStmts.length;
        if (hasScopedClasses) {
          batchStmts.push(
            this.db
              .prepare(
                `SELECT sc.id, sc.class_id, sc.code, sc.name_zh, sc.name_en, sc.stage, sc.schedule_json,
                        sc.teacher_user_id,
                        u.display_name AS teacher_name, u.display_name_en AS teacher_name_en
                 FROM subjects_courses sc
                 JOIN users u ON u.id = sc.teacher_user_id
                 WHERE sc.school_id = ? AND (sc.teacher_user_id = ? OR sc.class_id IN (${classPlaceholders}))
                 ORDER BY sc.id ASC`,
              )
              .bind(schoolRow.id, authUser.id, ...scopedClassIdList),
          );
        } else {
          batchStmts.push(
            this.db
              .prepare(
                `SELECT sc.id, sc.class_id, sc.code, sc.name_zh, sc.name_en, sc.stage, sc.schedule_json,
                        sc.teacher_user_id,
                        u.display_name AS teacher_name, u.display_name_en AS teacher_name_en
                 FROM subjects_courses sc
                 JOIN users u ON u.id = sc.teacher_user_id
                 WHERE sc.school_id = ? AND sc.teacher_user_id = ?
                 ORDER BY sc.id ASC`,
              )
              .bind(schoolRow.id, authUser.id),
          );
        }
      } else if (hasScopedClasses) {
        coursesIdx = batchStmts.length;
        batchStmts.push(
          this.db
            .prepare(
              `SELECT sc.id, sc.class_id, sc.code, sc.name_zh, sc.name_en, sc.stage, sc.schedule_json,
                      sc.teacher_user_id,
                      u.display_name AS teacher_name, u.display_name_en AS teacher_name_en
               FROM subjects_courses sc
               JOIN users u ON u.id = sc.teacher_user_id
               WHERE sc.school_id = ? AND sc.class_id IN (${classPlaceholders})
               ORDER BY sc.id ASC`,
            )
            .bind(schoolRow.id, ...scopedClassIdList),
        );
      }

      // 2. Assignments (pushed-down filter + bounded LIMIT 100 + CTE pre-aggregation)
      const buildAssignmentsStmt = (whereSql: string, whereParams: unknown[]) =>
        db
          .prepare(
            `WITH filtered_assignments AS (
               SELECT a.id, a.course_id, a.class_id, a.teacher_user_id, a.title_zh, a.title_en,
                      a.description_zh, a.description_en, a.attachment_key, a.due_at, a.publish_at,
                      a.max_score, a.status,
                      sc.name_zh AS course_name_zh, sc.name_en AS course_name_en
               FROM assignments a
               JOIN subjects_courses sc ON sc.id = a.course_id
               WHERE ${whereSql}
               ORDER BY a.due_at ASC
               LIMIT 100
             ),
             sub_counts AS (
               SELECT assignment_id, COUNT(*) AS submitted_count
               FROM submissions
               WHERE assignment_id IN (SELECT id FROM filtered_assignments)
                 AND status IN ('submitted', 'graded', 'late')
               GROUP BY assignment_id
             ),
             enr_counts AS (
               SELECT class_id, COUNT(DISTINCT student_user_id) AS enrolled_count
               FROM class_enrollments
               WHERE class_id IN (SELECT DISTINCT class_id FROM filtered_assignments)
               GROUP BY class_id
             )
             SELECT fa.id, fa.course_id, fa.class_id, fa.teacher_user_id, fa.title_zh, fa.title_en,
                    fa.description_zh, fa.description_en, fa.attachment_key, fa.due_at, fa.publish_at,
                    fa.max_score, fa.status, fa.course_name_zh, fa.course_name_en,
                    s.status AS submission_status, s.score, s.feedback,
                    COALESCE(subc.submitted_count, 0) AS submitted_count,
                    COALESCE(enrc.enrolled_count, 0) AS enrolled_count
             FROM filtered_assignments fa
             LEFT JOIN submissions s ON s.assignment_id = fa.id AND s.student_user_id = ?
             LEFT JOIN sub_counts subc ON subc.assignment_id = fa.id
             LEFT JOIN enr_counts enrc ON enrc.class_id = fa.class_id
             ORDER BY fa.due_at ASC`,
          )
          .bind(...whereParams, targetStudentId);

      if (isSchoolWide) {
        assignmentsIdx = batchStmts.length;
        batchStmts.push(buildAssignmentsStmt("sc.school_id = ?", [schoolRow.id]));
      } else if (role === "teacher") {
        assignmentsIdx = batchStmts.length;
        if (hasScopedClasses) {
          batchStmts.push(
            buildAssignmentsStmt(
              `sc.school_id = ? AND (a.teacher_user_id = ? OR a.class_id IN (${classPlaceholders}))`,
              [schoolRow.id, authUser.id, ...scopedClassIdList],
            ),
          );
        } else {
          batchStmts.push(
            buildAssignmentsStmt("sc.school_id = ? AND a.teacher_user_id = ?", [
              schoolRow.id,
              authUser.id,
            ]),
          );
        }
      } else if (hasScopedClasses) {
        assignmentsIdx = batchStmts.length;
        batchStmts.push(
          buildAssignmentsStmt(
            `sc.school_id = ? AND a.class_id IN (${classPlaceholders}) AND a.status != 'draft' AND (a.publish_at IS NULL OR a.publish_at <= ?)`,
            [schoolRow.id, ...scopedClassIdList, nowIso],
          ),
        );
      }

      // 3. Attendance (pushed-down WHERE before LIMIT 30 to prevent cross-class truncation)
      if (isSchoolWide) {
        attendanceIdx = batchStmts.length;
        batchStmts.push(
          this.db
            .prepare(
              `SELECT ar.id, ar.class_id, ar.student_user_id, ar.record_date, ar.status, ar.note_zh, ar.note_en,
                      u.display_name AS student_name, u.display_name_en AS student_name_en
               FROM attendance_records ar
               JOIN users u ON u.id = ar.student_user_id
               JOIN grades_classes gc ON gc.id = ar.class_id
               WHERE gc.school_id = ?
               ORDER BY ar.record_date DESC
               LIMIT 30`,
            )
            .bind(schoolRow.id),
        );
      } else if (role === "teacher") {
        if (hasScopedClasses) {
          attendanceIdx = batchStmts.length;
          batchStmts.push(
            this.db
              .prepare(
                `SELECT ar.id, ar.class_id, ar.student_user_id, ar.record_date, ar.status, ar.note_zh, ar.note_en,
                        u.display_name AS student_name, u.display_name_en AS student_name_en
                 FROM attendance_records ar
                 JOIN users u ON u.id = ar.student_user_id
                 WHERE ar.class_id IN (${classPlaceholders})
                 ORDER BY ar.record_date DESC
                 LIMIT 30`,
              )
              .bind(...scopedClassIdList),
          );
        }
      } else if (targetStudentId) {
        attendanceIdx = batchStmts.length;
        batchStmts.push(
          this.db
            .prepare(
              `SELECT ar.id, ar.class_id, ar.student_user_id, ar.record_date, ar.status, ar.note_zh, ar.note_en,
                      u.display_name AS student_name, u.display_name_en AS student_name_en
               FROM attendance_records ar
               JOIN users u ON u.id = ar.student_user_id
               WHERE ar.student_user_id = ?
               ORDER BY ar.record_date DESC
               LIMIT 30`,
            )
            .bind(targetStudentId),
        );
      }

      // 4. Announcements (pushed-down audience & class scope before LIMIT 30)
      {
        const annWhere: string[] = ["an.school_id = ?"];
        const annParams: unknown[] = [schoolRow.id];
        if (role === "student") {
          annWhere.push("an.audience IN ('all', 'students')");
        }
        if (!isSchoolWide) {
          if (hasScopedClasses) {
            annWhere.push(`(an.class_id IS NULL OR an.class_id IN (${classPlaceholders}))`);
            annParams.push(...scopedClassIdList);
          } else {
            annWhere.push("an.class_id IS NULL");
          }
        }
        announcementsIdx = batchStmts.length;
        batchStmts.push(
          this.db
            .prepare(
              `SELECT an.id, an.class_id, an.author_user_id, an.audience, an.title_zh, an.title_en, an.body_zh, an.body_en,
                      an.priority, an.is_pinned, an.published_at,
                      an.attachment_key, an.attachment_name, an.attachment_mime, an.updated_at, an.last_reminded_at,
                      u.display_name AS author_name, u.display_name_en AS author_name_en
               FROM announcements an
               JOIN users u ON u.id = an.author_user_id
               WHERE ${annWhere.join(" AND ")}
               ORDER BY an.is_pinned DESC, an.published_at DESC
               LIMIT 30`,
            )
            .bind(...annParams),
        );
      }

      // 5. Home-School Messages (pushed-down participant & student scope before LIMIT 20)
      {
        const msgWhere: string[] = ["m.school_id = ?"];
        const msgParams: unknown[] = [schoolRow.id];
        if (!isSchoolWide) {
          msgWhere.push("(m.sender_user_id = ? OR m.recipient_user_id = ?)");
          msgParams.push(authUser.id, authUser.id);
          if (role === "parent" && targetStudentId) {
            msgWhere.push("(m.student_user_id IS NULL OR m.student_user_id = ?)");
            msgParams.push(targetStudentId);
          }
        }
        messagesIdx = batchStmts.length;
        batchStmts.push(
          this.db
            .prepare(
              `SELECT m.id, m.sender_user_id, m.recipient_user_id, m.student_user_id, m.subject, m.body, m.created_at,
                      s.display_name AS sender_name, s.display_name_en AS sender_name_en, s.role AS sender_role,
                      r.display_name AS recipient_name, r.display_name_en AS recipient_name_en
               FROM home_school_messages m
               JOIN users s ON s.id = m.sender_user_id
               JOIN users r ON r.id = m.recipient_user_id
               WHERE ${msgWhere.join(" AND ")}
               ORDER BY m.created_at DESC
               LIMIT 20`,
            )
            .bind(...msgParams),
        );
      }

      const batchResults = batchStmts.length > 0 ? await this.db.batch(batchStmts) : [];

      const courseRows =
        coursesIdx >= 0
          ? ((batchResults[coursesIdx]?.results ?? []) as Array<{
              id: string;
              class_id: string;
              code: string;
              name_zh: string;
              name_en: string;
              stage: K12Stage;
              schedule_json: string;
              teacher_user_id: string;
              teacher_name: string;
              teacher_name_en: string;
            }>)
          : [];

      const courses: CourseItem[] = courseRows.map((row) => ({
        id: row.id,
        classId: row.class_id,
        code: row.code,
        nameZh: row.name_zh,
        nameEn: row.name_en,
        stage: row.stage,
        teacherName: row.teacher_name,
        teacherNameEn: row.teacher_name_en,
        schedule: safeParseSchedule(row.schedule_json),
      }));

      const assignmentRows =
        assignmentsIdx >= 0
          ? ((batchResults[assignmentsIdx]?.results ?? []) as Array<{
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
              publish_at?: string | null;
              max_score: number;
              status: "draft" | "published" | "closed";
              course_name_zh: string;
              course_name_en: string;
              submission_status: "pending" | "submitted" | "graded" | "late" | "returned" | null;
              score: number | null;
              feedback: string | null;
              submitted_count: number;
              enrolled_count: number;
            }>)
          : [];

      const assignments: AssignmentItem[] = assignmentRows.map((row) => ({
        id: row.id,
        courseId: row.course_id,
        classId: row.class_id,
        courseNameZh: row.course_name_zh,
        courseNameEn: row.course_name_en,
        titleZh: row.title_zh,
        titleEn: row.title_en,
        descriptionZh: row.description_zh,
        descriptionEn: row.description_en,
        attachmentKey: row.attachment_key ?? null,
        dueAt: row.due_at,
        publishAt: row.publish_at ?? null,
        isScheduled: Boolean(row.status === "published" && row.publish_at && row.publish_at > nowIso),
        maxScore: row.max_score,
        status: row.status,
        submissionStatus: row.submission_status ?? "pending",
        score: row.score,
        feedback: row.feedback,
        submittedCount: row.submitted_count,
        totalStudents: Math.max(row.enrolled_count || 0, row.submitted_count),
      }));

      const attendanceRows =
        attendanceIdx >= 0
          ? ((batchResults[attendanceIdx]?.results ?? []) as Array<{
              id: string;
              class_id: string;
              student_user_id: string;
              record_date: string;
              status: "present" | "late" | "absent" | "excused";
              note_zh: string;
              note_en: string;
              student_name: string;
              student_name_en: string;
            }>)
          : [];

      const attendance: AttendanceItem[] = attendanceRows.map((row) => ({
        id: row.id,
        studentId: row.student_user_id,
        studentName: row.student_name,
        studentNameEn: row.student_name_en,
        recordDate: row.record_date,
        status: row.status,
        noteZh: row.note_zh,
        noteEn: row.note_en,
      }));

      const announcementRows =
        announcementsIdx >= 0
          ? ((batchResults[announcementsIdx]?.results ?? []) as Array<{
              id: string;
              class_id: string | null;
              author_user_id: string;
              audience: "all" | "teachers" | "students" | "parents";
              title_zh: string;
              title_en: string;
              body_zh: string;
              body_en: string;
              priority: "normal" | "important" | "urgent";
              is_pinned?: number;
              published_at: string;
              attachment_key?: string | null;
              attachment_name?: string | null;
              attachment_mime?: string | null;
              updated_at?: string | null;
              last_reminded_at?: string | null;
              author_name: string;
              author_name_en: string;
            }>)
          : [];

      const announcements: AnnouncementItem[] = announcementRows.map((row) => ({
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
      }));

      const messageRows =
        messagesIdx >= 0
          ? ((batchResults[messagesIdx]?.results ?? []) as Array<{
              id: string;
              sender_user_id: string;
              recipient_user_id: string;
              student_user_id: string | null;
              subject: string;
              body: string;
              created_at: string;
              sender_name: string;
              sender_name_en: string;
              sender_role: UserRole;
              recipient_name: string;
              recipient_name_en: string;
            }>)
          : [];

      const messages: HomeSchoolMessageItem[] = messageRows.map((row) => ({
        id: row.id,
        senderId: row.sender_user_id,
        senderName: row.sender_name,
        senderNameEn: row.sender_name_en,
        senderRole: row.sender_role,
        recipientId: row.recipient_user_id,
        recipientName: row.recipient_name,
        recipientNameEn: row.recipient_name_en,
        subject: row.subject,
        body: row.body,
        createdAt: row.created_at,
      }));

      const scored = assignments.filter((a) => typeof a.score === "number");
      const avgScore =
        scored.length > 0
          ? Math.round(scored.reduce((acc, a) => acc + (a.score ?? 0), 0) / scored.length)
          : 0;
      const presentCount = attendance.filter((a) => a.status === "present").length;
      const attendanceRate =
        attendance.length > 0 ? Math.round((presentCount / attendance.length) * 1000) / 10 : 100;

      const completedCount = assignments.filter(
        (a) => a.submissionStatus === "submitted" || a.submissionStatus === "graded",
      ).length;

      return {
        role,
        dataSource: "d1",
        school: {
          id: schoolRow.id,
          name: schoolRow.name,
          nameEn: schoolRow.name_en,
          code: schoolRow.code,
        },
        currentUser: userRow
          ? {
              id: userRow.id,
              displayName: userRow.display_name,
              displayNameEn: userRow.display_name_en,
              role: userRow.role,
              className: userRow.class_name ?? classes[0]?.className,
              classNameEn: userRow.class_name_en ?? classes[0]?.classNameEn,
            }
          : buildDemoDashboard(role, materials).currentUser,
        stats:
          role === "teacher"
            ? {
                primaryCount: classes.length,
                secondaryCount: assignments.filter((a) => a.status === "published").length,
                tertiaryValue: `${attendanceRate}%`,
                quaternaryCount: announcements.length,
              }
            : role === "student"
              ? {
                  primaryCount: courses.length,
                  secondaryCount: assignments.filter((a) => a.submissionStatus === "pending")
                    .length,
                  tertiaryValue: avgScore > 0 ? String(avgScore) : "—",
                  quaternaryCount: completedCount,
                }
              : {
                  primaryCount: activeChild ? avgScore : 0,
                  secondaryCount: activeChild ? completedCount : 0,
                  tertiaryValue: activeChild ? `${attendanceRate}%` : "—",
                  quaternaryCount: messages.length,
                },
        classes,
        courses,
        assignments,
        attendance,
        announcements,
        messages,
        materials,
        ...(parentLinkCodes ? { parentLinkCodes } : {}),
        ...(linkedChildren ? { linkedChildren } : {}),
        ...(role === "parent" && activeChild
          ? {
              childSummary: {
                studentId: activeChild.studentId,
                displayName: activeChild.displayName,
                displayNameEn: activeChild.displayNameEn,
                className: activeChild.className,
                classNameEn: activeChild.classNameEn,
                attendanceRate,
                averageScore: avgScore,
                completedAssignments: completedCount,
                totalAssignments: assignments.length,
              },
            }
          : {}),
      };
    } catch {
      const demo = buildDemoDashboard(role, materials);
      demo.announcements = [...fallbackAnnouncements];
      demo.messages = [...fallbackMessages];
      return demo;
    }
  }

  async createAnnouncement(input: CreateAnnouncementInput): Promise<AnnouncementItem> {
    const id = `ann_${crypto.randomUUID().slice(0, 8)}`;
    const publishedAt = new Date().toISOString();
    const authorId = input.authorUser?.id ?? "usr_teacher_01";
    const schoolId = input.authorUser?.schoolId ?? "sch_triedu_01";
    const item: AnnouncementItem = {
      id,
      classId: input.classId ?? null,
      audience: input.audience,
      titleZh: input.titleZh,
      titleEn: input.titleEn || input.titleZh,
      bodyZh: input.bodyZh,
      bodyEn: input.bodyEn || input.bodyZh,
      priority: input.priority,
      authorId,
      authorName: input.authorUser?.displayName ?? "林梅老师",
      authorNameEn: input.authorUser?.displayNameEn ?? "Ms. Mei Lin",
      publishedAt,
      updatedAt: null,
      lastRemindedAt: null,
      attachmentKey: input.attachmentKey ?? null,
      attachmentName: input.attachmentName ?? null,
      attachmentMime: input.attachmentMime ?? null,
    };

    if (!this.db) {
      fallbackAnnouncements.unshift(item);
      return item;
    }

    try {
      await this.db
        .prepare(
          `INSERT INTO announcements
            (id, school_id, class_id, author_user_id, audience, title_zh, title_en, body_zh, body_en, priority, published_at,
             attachment_key, attachment_name, attachment_mime)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          schoolId,
          input.classId ?? null,
          authorId,
          item.audience,
          item.titleZh,
          item.titleEn,
          item.bodyZh,
          item.bodyEn,
          item.priority,
          publishedAt,
          item.attachmentKey ?? null,
          item.attachmentName ?? null,
          item.attachmentMime ?? null,
        )
        .run();
      return item;
    } catch {
      fallbackAnnouncements.unshift(item);
      return item;
    }
  }

  async createMessage(input: CreateMessageInput): Promise<HomeSchoolMessageItem> {
    const id = `msg_${crypto.randomUUID().slice(0, 8)}`;
    const createdAt = new Date().toISOString();
    const senderId = input.senderUser?.id ?? input.senderId ?? "usr_parent_01";
    const recipientId = input.recipientId || "usr_teacher_01";
    const isParentSender = (input.senderUser?.role ?? "parent") === "parent";

    const item: HomeSchoolMessageItem = {
      id,
      senderId,
      senderName: input.senderUser?.displayName ?? (isParentSender ? "张伟（家长）" : "林梅老师"),
      senderNameEn:
        input.senderUser?.displayNameEn ?? (isParentSender ? "Wei Zhang (Parent)" : "Ms. Mei Lin"),
      senderRole: input.senderUser?.role ?? (isParentSender ? "parent" : "teacher"),
      recipientId,
      recipientName: isParentSender ? "林梅老师" : "张伟（家长）",
      recipientNameEn: isParentSender ? "Ms. Mei Lin" : "Wei Zhang (Parent)",
      subject: input.subject,
      body: input.body,
      createdAt,
    };

    if (!this.db) {
      fallbackMessages.unshift(item);
      return item;
    }

    try {
      await this.db
        .prepare(
          `INSERT INTO home_school_messages
            (id, school_id, class_id, sender_user_id, recipient_user_id, student_user_id, subject, body, created_at)
           VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          input.senderUser?.schoolId ?? "sch_triedu_01",
          senderId,
          recipientId,
          input.studentId ?? null,
          input.subject,
          input.body,
          createdAt,
        )
        .run();
      return item;
    } catch {
      fallbackMessages.unshift(item);
      return item;
    }
  }

  async recordAIUsage(input: RecordAIUsageInput): Promise<void> {
    if (!this.db) return;

    const now = new Date().toISOString();
    const logId = `ail_${crypto.randomUUID().slice(0, 10)}`;

    try {
      await this.db
        .prepare(
          `INSERT OR IGNORE INTO ai_sessions (id, user_id, role, provider_id, model, title, locale, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          input.sessionId,
          input.userId ?? null,
          input.role,
          input.providerId,
          input.model,
          input.title.slice(0, 80),
          input.locale,
          now,
          now,
        )
        .run();

      await this.db
        .prepare(
          `INSERT INTO ai_usage_logs
            (id, session_id, user_id, provider_id, model, prompt_tokens, completion_tokens, total_tokens, latency_ms, used_fallback, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          logId,
          input.sessionId,
          input.userId ?? null,
          input.providerId,
          input.model,
          input.promptTokens,
          input.completionTokens,
          input.totalTokens,
          input.latencyMs,
          input.usedFallback ? 1 : 0,
          input.usedFallback ? "fallback" : "success",
          now,
        )
        .run();
    } catch {
      // Telemetry write failures should never break user-facing AI responses
    }
  }
}

function safeParseSchedule(raw: string): Array<{ day: string; time: string; room: string }> {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}
