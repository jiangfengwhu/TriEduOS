import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AuthUser } from "../src/shared/types";
import {
  ALL_CORE_AGENT_TOOLS,
  AgentToolRegistry,
  assertToolRole,
  createDefaultAgentToolRegistry,
  validateJsonSchema,
  type AgentToolAuditRecord,
} from "../src/worker/agent/tools";
import { createTestD1Database } from "./helpers/d1-sqlite";

const TEACHER_1: AuthUser = {
  id: "usr_teacher_01",
  schoolId: "sch_triedu_01",
  email: "lin.mei@trieduos.edu",
  displayName: "林梅老师",
  displayNameEn: "Ms. Mei Lin",
  role: "teacher",
  preferredLocale: "zh-CN",
};

const TEACHER_2: AuthUser = {
  id: "usr_teacher_02",
  schoolId: "sch_triedu_01",
  email: "chen.hao@trieduos.edu",
  displayName: "陈浩老师",
  displayNameEn: "Mr. Hao Chen",
  role: "teacher",
  preferredLocale: "zh-CN",
};

const STUDENT_1: AuthUser = {
  id: "usr_student_01",
  schoolId: "sch_triedu_01",
  email: "zhang.yuhan@trieduos.edu",
  displayName: "张宇涵",
  displayNameEn: "Yuhan Zhang",
  role: "student",
  preferredLocale: "zh-CN",
};

const PARENT_1: AuthUser = {
  id: "usr_parent_01",
  schoolId: "sch_triedu_01",
  email: "zhang.wei@parent.trieduos.edu",
  displayName: "张伟（家长）",
  displayNameEn: "Wei Zhang (Parent)",
  role: "parent",
  preferredLocale: "zh-CN",
};

const ADMIN_1: AuthUser = {
  id: "usr_admin_01",
  schoolId: "sch_triedu_01",
  email: "admin@trieduos.edu",
  displayName: "王教务主任",
  displayNameEn: "Director Wang",
  role: "admin",
  preferredLocale: "zh-CN",
};

const OTHER_SCHOOL_TEACHER: AuthUser = {
  id: "usr_other_teacher",
  schoolId: "sch_other_02",
  email: "other.teacher@other.edu",
  displayName: "外校老师",
  displayNameEn: "Other School Teacher",
  role: "teacher",
  preferredLocale: "zh-CN",
};

describe("AgentToolRegistry, Schema Validator, RBAC Guards & Core Education Tools", () => {
  let db: D1Database;
  let close: () => void;
  let registry: AgentToolRegistry;

  beforeEach(async () => {
    const setup = createTestD1Database();
    db = setup.db;
    close = setup.close;
    registry = createDefaultAgentToolRegistry();

    // Seed a second school, class, teacher, student, and document for cross-school isolation tests
    await db.exec(`
      INSERT OR IGNORE INTO schools (id, name, name_en, code, stage_range, timezone, default_locale)
      VALUES ('sch_other_02', '外校实验中学', 'Other School', 'OTHER-02', 'k12', 'Asia/Shanghai', 'zh-CN');

      INSERT OR IGNORE INTO users (id, school_id, email, phone, display_name, display_name_en, role, preferred_locale)
      VALUES
        ('usr_other_teacher', 'sch_other_02', 'other.teacher@other.edu', '13900139001', '外校老师', 'Other Teacher', 'teacher', 'zh-CN'),
        ('usr_other_student', 'sch_other_02', 'other.student@other.edu', '13900139002', '外校学生', 'Other Student', 'student', 'zh-CN');

      INSERT OR IGNORE INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, academic_year, homeroom_teacher_id)
      VALUES ('cls_other_9a', 'sch_other_02', 'middle', 9, '外校九年级一班', 'Other Grade 9 Class 1', '2025-2026', 'usr_other_teacher');

      INSERT OR IGNORE INTO class_enrollments (id, class_id, student_user_id)
      VALUES ('enr_other_01', 'cls_other_9a', 'usr_other_student');

      INSERT OR IGNORE INTO textbook_documents (
        id, school_id, uploader_user_id, class_id, textbook_id, chapter_id,
        r2_key, filename, mime_type, file_size, source_type, parse_status,
        page_count, is_scanned, scanned_pages_json, outline_json, summary_text, word_count
      ) VALUES
        ('doc_school1_01', 'sch_triedu_01', 'usr_teacher_01', 'cls_mid_8a', NULL, NULL,
         'schools/sch_triedu_01/courseware/linear-functions.pdf', '一次函数课件.pdf', 'application/pdf', 10240,
         'courseware', 'ready', 8, 0, '[]', '[]', '一次函数斜率与截距讲解', 1200),
        ('doc_other_01', 'sch_other_02', 'usr_other_teacher', 'cls_other_9a', NULL, NULL,
         'schools/sch_other_02/courseware/secret.pdf', '外校机密课件.pdf', 'application/pdf', 8192,
         'courseware', 'ready', 4, 0, '[]', '[]', '外校私有教研资料', 800);

      INSERT OR IGNORE INTO student_mistakes (
        id, school_id, student_user_id, class_id, subject, knowledge_point, question_text,
        student_answer, correct_answer, error_reason, difficulty, mastery_status,
        due_at, fsrs_state, fsrs_stability, fsrs_difficulty, fsrs_reps, fsrs_lapses, fsrs_scheduled_days
      ) VALUES (
        'mst_due_01', 'sch_triedu_01', 'usr_student_01', 'cls_mid_8a', '物理', '浮力与阿基米德原理',
        '浸没在水中的金属块排开水体积为 100cm3，求所受浮力。',
        '0.5N', '1.0N', '单位换算错误', 'medium', 'reviewing',
        '2020-01-01T00:00:00.000Z', 2, 1.5, 5.0, 1, 0, 1
      );
    `);
  });

  afterEach(() => {
    close();
  });

  describe("1. Registry & Role Visibility Filtering", () => {
    it("registers at least 18 core tools across all domains", () => {
      expect(ALL_CORE_AGENT_TOOLS.length).toBeGreaterThanOrEqual(18);
      expect(registry.listAll().length).toBe(ALL_CORE_AGENT_TOOLS.length);
    });

    it("filters visible tools strictly by user role and exports valid Function Calling schemas", () => {
      const teacherTools = registry.listToolsForUser(TEACHER_1);
      const studentTools = registry.listToolsForUser(STUDENT_1);
      const parentTools = registry.listToolsForUser(PARENT_1);
      const adminTools = registry.listToolsForUser(ADMIN_1);

      const names = (list: typeof teacherTools) => list.map((t) => t.function.name);

      // Teacher sees teacher tools, NOT student-only or parent-only tools
      expect(names(teacherTools)).toContain("create_class_assignment");
      expect(names(teacherTools)).toContain("review_leave_request");
      expect(names(teacherTools)).toContain("publish_announcement");
      expect(names(teacherTools)).not.toContain("get_student_learning_hub");
      expect(names(teacherTools)).not.toContain("create_parent_leave_request");
      expect(names(teacherTools)).not.toContain("get_child_companion_overview");

      // Student sees student tools, NOT teacher write or parent tools
      expect(names(studentTools)).toContain("get_student_learning_hub");
      expect(names(studentTools)).toContain("list_due_mistakes");
      expect(names(studentTools)).toContain("schedule_mistake_review");
      expect(names(studentTools)).not.toContain("create_class_assignment");
      expect(names(studentTools)).not.toContain("review_leave_request");
      expect(names(studentTools)).not.toContain("get_child_companion_overview");

      // Parent sees parent tools, NOT teacher or student-only tools
      expect(names(parentTools)).toContain("get_child_companion_overview");
      expect(names(parentTools)).toContain("create_parent_leave_request");
      expect(names(parentTools)).toContain("send_home_school_message");
      expect(names(parentTools)).not.toContain("create_class_assignment");
      expect(names(parentTools)).not.toContain("schedule_mistake_review");

      // Admin sees management & read tools, NOT parent/student-only tools
      expect(names(adminTools)).toContain("publish_announcement");
      expect(names(adminTools)).toContain("review_leave_request");
      expect(names(adminTools)).not.toContain("get_student_learning_hub");
      expect(names(adminTools)).not.toContain("create_parent_leave_request");

      // Function Calling structure check
      const reviewTool = teacherTools.find((t) => t.function.name === "review_leave_request");
      expect(reviewTool?.type).toBe("function");
      expect(reviewTool?.riskLevel).toBe("high_risk");
      expect(reviewTool?.requiresConfirmation).toBe(true);
      expect(reviewTool?.function.parameters.type).toBe("object");
    });
  });

  describe("2. Zero-Dependency JSON Schema Validator", () => {
    it("validates primitive types, bounds, enum, pattern, arrays, and additionalProperties: false", () => {
      const schema = {
        type: "object" as const,
        additionalProperties: false,
        required: ["name", "age", "role", "date"],
        properties: {
          name: { type: "string" as const, minLength: 2, maxLength: 10 },
          age: { type: "integer" as const, minimum: 6, maximum: 18 },
          score: { type: "number" as const, minimum: 0, maximum: 100 },
          active: { type: "boolean" as const },
          role: { type: "string" as const, enum: ["student", "teacher"] },
          date: { type: "string" as const, pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          tags: {
            type: "array" as const,
            minItems: 1,
            maxItems: 3,
            items: { type: "string" as const, minLength: 1 },
          },
        },
      };

      const valid = validateJsonSchema(schema, {
        name: "张宇涵",
        age: 14,
        score: 95.5,
        active: true,
        role: "student",
        date: "2026-12-24",
        tags: ["math"],
      });
      expect(valid.ok).toBe(true);

      const invalid = validateJsonSchema(schema, {
        name: "A",
        age: 14.5,
        role: "hacker",
        date: "2026/12/24",
        tags: [],
        userId: "spoofed_user",
      });
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        expect(invalid.code).toBe("VALIDATION_ERROR");
        const keywords = invalid.errors.map((e) => e.keyword);
        expect(keywords).toContain("minLength");
        expect(keywords).toContain("type");
        expect(keywords).toContain("enum");
        expect(keywords).toContain("pattern");
        expect(keywords).toContain("minItems");
        expect(keywords).toContain("additionalProperties");
      }
    });

    it("returns structured VALIDATION_ERROR card before hitting domain services and blocks injected userId/role/schoolId", async () => {
      const res = await registry.execute(
        "create_class_assignment",
        {
          classId: "cls_mid_8a",
          // Missing required titleZh & dueAt, invalid enum, and injected identity fields
          assignmentType: "invalid_type",
          userId: "usr_admin_01",
          role: "admin",
          schoolId: "sch_other_02",
        },
        { user: TEACHER_1, db },
      );

      expect(res.ok).toBe(false);
      expect(res.status).toBe("error");
      expect(res.card.cardType).toBe("error");
      expect(res.card.errorCode).toBe("VALIDATION_ERROR");
      expect(res.card.validationErrors?.length).toBeGreaterThanOrEqual(5);
      expect(res.card.auditId).toMatch(/^agt_/);
    });
  });

  describe("3. RBAC & Multi-Tenant Isolation Guards (100% Block Rate)", () => {
    it("blocks unauthenticated and cross-role invocations", async () => {
      expect(() => assertToolRole(null, ["teacher"])).toThrow(/Authentication required/);

      const unauth = await registry.execute("get_timetable", {}, { user: null, db });
      expect(unauth.ok).toBe(false);
      expect(unauth.card.errorCode).toBe("UNAUTHORIZED");

      const studentCreatingAssignment = await registry.execute(
        "create_class_assignment",
        {
          classId: "cls_mid_8a",
          titleZh: "越权布置作业",
          dueAt: "2026-12-30T12:00:00Z",
        },
        { user: STUDENT_1, db },
      );
      expect(studentCreatingAssignment.ok).toBe(false);
      expect(studentCreatingAssignment.card.errorCode).toBe("FORBIDDEN");

      const parentReviewingMistake = await registry.execute(
        "schedule_mistake_review",
        { mistakeId: "mst_due_01", rating: 3 },
        { user: PARENT_1, db },
      );
      expect(parentReviewingMistake.ok).toBe(false);
      expect(parentReviewingMistake.card.errorCode).toBe("FORBIDDEN");
    });

    it("blocks cross-school access for teachers AND admins", async () => {
      const teacherCrossSchool = await registry.execute(
        "create_class_assignment",
        {
          classId: "cls_other_9a",
          titleZh: "跨校布置",
          dueAt: "2026-12-30T12:00:00Z",
        },
        { user: TEACHER_1, db },
      );
      expect(teacherCrossSchool.ok).toBe(false);
      expect(teacherCrossSchool.card.errorCode).toBe("FORBIDDEN");

      const adminCrossSchool = await registry.execute(
        "list_class_assignments",
        { classId: "cls_other_9a" },
        { user: ADMIN_1, db },
      );
      expect(adminCrossSchool.ok).toBe(false);
      expect(adminCrossSchool.card.errorCode).toBe("FORBIDDEN");

      const crossSchoolDoc = await registry.execute(
        "search_courseware_documents",
        { documentId: "doc_other_01" },
        { user: TEACHER_1, db },
      );
      expect(crossSchoolDoc.ok).toBe(false);
      expect(crossSchoolDoc.card.errorCode).toBe("FORBIDDEN");

      const otherTeacherOnSchool1 = await registry.execute(
        "get_timetable",
        { classId: "cls_mid_8a" },
        { user: OTHER_SCHOOL_TEACHER, db },
      );
      expect(otherTeacherOnSchool1.ok).toBe(false);
      expect(otherTeacherOnSchool1.card.errorCode).toBe("FORBIDDEN");
    });

    it("blocks cross-class teacher access, unenrolled student access, and unlinked parent access", async () => {
      // Teacher 2 does not own cls_mid_8a (owned by Teacher 1)
      const teacherCrossClass = await registry.execute(
        "create_class_assignment",
        {
          classId: "cls_mid_8a",
          titleZh: "跨班作业",
          dueAt: "2026-12-30T12:00:00Z",
        },
        { user: TEACHER_2, db },
      );
      expect(teacherCrossClass.ok).toBe(false);
      expect(teacherCrossClass.card.errorCode).toBe("FORBIDDEN");

      // Student 1 is enrolled in cls_mid_8a, NOT cls_elem_5a
      const studentCrossClass = await registry.execute(
        "list_class_assignments",
        { classId: "cls_elem_5a" },
        { user: STUDENT_1, db },
      );
      expect(studentCrossClass.ok).toBe(false);
      expect(studentCrossClass.card.errorCode).toBe("FORBIDDEN");

      // Parent 1 is linked to usr_student_01, NOT usr_student_02
      const parentUnlinkedOverview = await registry.execute(
        "get_child_companion_overview",
        { studentId: "usr_student_02" },
        { user: PARENT_1, db },
      );
      expect(parentUnlinkedOverview.ok).toBe(false);
      expect(parentUnlinkedOverview.card.errorCode).toBe("FORBIDDEN");

      const parentUnlinkedLeave = await registry.execute(
        "create_parent_leave_request",
        {
          studentId: "usr_student_02",
          leaveType: "sick",
          startDate: "2026-12-25",
          endDate: "2026-12-25",
          reason: "越权代请假",
        },
        { user: PARENT_1, db },
      );
      expect(parentUnlinkedLeave.ok).toBe(false);
      expect(parentUnlinkedLeave.card.errorCode).toBe("FORBIDDEN");

      const parentUnlinkedKG = await registry.execute(
        "query_student_knowledge_graph",
        { studentId: "usr_student_02" },
        { user: PARENT_1, db },
      );
      expect(parentUnlinkedKG.ok).toBe(false);
      expect(parentUnlinkedKG.card.errorCode).toBe("FORBIDDEN");
    });
  });

  describe("4. High-Risk Confirmation Gate (No DB Write Until Confirmed)", () => {
    it("returns pending_confirmation preview on first call and commits only after confirmed: true", async () => {
      // Step 1: Parent creates a leave request for linked child usr_student_01
      const created = await registry.execute(
        "create_parent_leave_request",
        {
          studentId: "usr_student_01",
          classId: "cls_mid_8a",
          leaveType: "sick",
          startDate: "2026-12-25",
          endDate: "2026-12-25",
          reason: "感冒发烧需在家休息一天",
        },
        { user: PARENT_1, db },
      );
      expect(created.ok).toBe(true);
      expect(created.card.cardType).toBe("leave_request");
      const leaveId = (created.data as { id: string }).id;
      expect(leaveId).toBeTruthy();

      // Step 2: Teacher invokes high_risk review_leave_request WITHOUT confirmation
      const preview = await registry.execute(
        "review_leave_request",
        {
          classId: "cls_mid_8a",
          requestId: leaveId,
          decision: "approved",
          reviewerNote: "早日康复",
        },
        { user: TEACHER_1, db },
      );
      expect(preview.ok).toBe(false);
      expect(preview.status).toBe("pending_confirmation");
      expect(preview.card.cardType).toBe("confirmation");
      expect(preview.card.riskLevel).toBe("high_risk");
      expect(preview.card.confirmationToken).toMatch(/^cfm_review_leave_request_/);
      expect(preview.card.actions?.some((a) => a.kind === "confirm")).toBe(true);

      // Verify DB was NOT modified
      const beforeRow = await db
        .prepare("SELECT status FROM leave_requests WHERE id = ?")
        .bind(leaveId)
        .first<{ status: string }>();
      expect(beforeRow?.status).toBe("pending");

      // Step 3: Teacher confirms execution
      const confirmed = await registry.execute(
        "review_leave_request",
        {
          classId: "cls_mid_8a",
          requestId: leaveId,
          decision: "approved",
          reviewerNote: "早日康复",
        },
        {
          user: TEACHER_1,
          db,
          confirmed: true,
          confirmationToken: preview.card.confirmationToken,
        },
      );
      expect(confirmed.ok).toBe(true);
      expect(confirmed.status).toBe("ok");
      expect(confirmed.card.cardType).toBe("leave_request");
      expect(confirmed.audit.confirmed).toBe(true);

      // Verify DB WAS updated
      const afterRow = await db
        .prepare("SELECT status FROM leave_requests WHERE id = ?")
        .bind(leaveId)
        .first<{ status: string }>();
      expect(afterRow?.status).toBe("approved");
    });
  });

  describe("5. End-to-End Core Workflows, Truncation & Audit Logging", () => {
    it("executes teacher assignment, grading, announcement, attendance, and timetable workflows with audit sink", async () => {
      const audits: AgentToolAuditRecord[] = [];
      const auditSink = (record: AgentToolAuditRecord) => {
        audits.push(record);
      };

      // Create assignment
      const createdAsg = await registry.execute(
        "create_class_assignment",
        {
          classId: "cls_mid_8a",
          titleZh: "二次函数综合练习",
          descriptionZh: "完成第 1-5 题",
          dueAt: "2026-12-29T12:00:00Z",
          status: "published",
          maxScore: 100,
        },
        { user: TEACHER_1, db, auditSink },
      );
      expect(createdAsg.ok).toBe(true);
      expect(createdAsg.card.cardType).toBe("assignment");

      // Remind missing submissions on seeded asg_01 or newly created assignment
      const reminded = await registry.execute(
        "remind_missing_submissions",
        { assignmentId: "asg_01" },
        { user: TEACHER_1, db, auditSink },
      );
      expect(reminded.ok).toBe(true);
      expect(reminded.card.cardType).toBe("assignment");

      // Grade submission sub_02
      const graded = await registry.execute(
        "grade_assignment_submission",
        {
          submissionId: "sub_02",
          action: "grade",
          score: 92,
          feedback: "实验数据准确，误差分析可以再详细些。",
        },
        { user: TEACHER_1, db, auditSink },
      );
      expect(graded.ok).toBe(true);
      expect(graded.card.cardType).toBe("grading");

      // Return submission sub_04 for revision
      const returned = await registry.execute(
        "grade_assignment_submission",
        {
          submissionId: "sub_04",
          action: "return",
          reason: "请补充第 3 题解题过程",
        },
        { user: TEACHER_1, db, auditSink },
      );
      expect(returned.ok).toBe(true);
      expect(returned.card.cardType).toBe("grading");

      // Publish announcement + remind unread parents
      const ann = await registry.execute(
        "publish_announcement",
        {
          classId: "cls_mid_8a",
          titleZh: "期中数学复习答疑通知",
          bodyZh: "本周四下午 4:30 在 B-204 教室开展集中答疑。",
          audience: "parents",
          priority: "important",
        },
        { user: TEACHER_1, db, auditSink },
      );
      expect(ann.ok).toBe(true);
      expect(ann.card.cardType).toBe("announcement");
      const annId = (ann.data as { announcement: { id: string } }).announcement.id;

      const remindParents = await registry.execute(
        "remind_unread_parents",
        { announcementId: annId },
        { user: TEACHER_1, db, auditSink },
      );
      expect(remindParents.ok).toBe(true);
      expect(remindParents.card.cardType).toBe("announcement");

      // Record attendance & query attendance
      const attWrite = await registry.execute(
        "record_class_attendance",
        {
          classId: "cls_mid_8a",
          recordDate: "2026-12-24",
          records: [
            { studentUserId: "usr_student_01", status: "present" },
            { studentUserId: "usr_student_02", status: "late", noteZh: "迟到 3 分钟" },
          ],
          notifyGuardiansOnAnomaly: false,
        },
        { user: TEACHER_1, db, auditSink },
      );
      expect(attWrite.ok).toBe(true);
      expect(attWrite.card.cardType).toBe("attendance");

      // Query timetable
      const tt = await registry.execute(
        "get_timetable",
        { classId: "cls_mid_8a" },
        { user: TEACHER_1, db, auditSink },
      );
      expect(tt.ok).toBe(true);
      expect(tt.card.cardType).toBe("timetable");

      expect(audits.length).toBe(8);
      expect(audits.every((a) => a.userId === TEACHER_1.id && a.status === "ok")).toBe(true);
    });

    it("executes student learning hub, due mistakes, and FSRS review workflows", async () => {
      const hub = await registry.execute(
        "get_student_learning_hub",
        { includeProgress: true },
        { user: STUDENT_1, db },
      );
      expect(hub.ok).toBe(true);
      expect(hub.card.cardType).toBe("learning_hub");

      const due = await registry.execute(
        "list_due_mistakes",
        { subject: "物理" },
        { user: STUDENT_1, db },
      );
      expect(due.ok).toBe(true);
      expect(due.card.cardType).toBe("mistake_review");
      expect(due.card.items?.some((i) => i.id === "mst_due_01")).toBe(true);

      const reviewed = await registry.execute(
        "schedule_mistake_review",
        { mistakeId: "mst_due_01", rating: 3, elapsedMs: 12000 },
        { user: STUDENT_1, db },
      );
      expect(reviewed.ok).toBe(true);
      expect(reviewed.card.cardType).toBe("mistake_review");
      expect(reviewed.card.summary).toContain("良好");
    });

    it("executes parent companion overview, home-school messaging, notifications, knowledge graph, textbook & courseware tools", async () => {
      const overview = await registry.execute(
        "get_child_companion_overview",
        { studentId: "usr_student_01", includeWeeklyReports: true },
        { user: PARENT_1, db },
      );
      expect(overview.ok).toBe(true);
      expect(overview.card.cardType).toBe("companion_overview");

      const msg = await registry.execute(
        "send_home_school_message",
        {
          studentId: "usr_student_01",
          teacherId: "usr_teacher_01",
          subject: "关于明天上午请假说明",
          body: "林老师您好，宇涵明天上午身体不适请假半天，麻烦关照。",
        },
        { user: PARENT_1, db },
      );
      expect(msg.ok).toBe(true);
      expect(msg.card.cardType).toBe("message");

      // Teacher receives notification and lists/acks notifications
      const notifRes = await registry.execute(
        "list_and_ack_notifications",
        { unreadOnly: false, markAllRead: true },
        { user: TEACHER_1, db },
      );
      expect(notifRes.ok).toBe(true);
      expect(notifRes.card.cardType).toBe("notification");

      // Knowledge graph + OER questions
      const kg = await registry.execute(
        "query_student_knowledge_graph",
        { studentId: "usr_student_01", includeOerQuestions: true },
        { user: PARENT_1, db },
      );
      expect(kg.ok).toBe(true);
      expect(kg.card.cardType).toBe("knowledge_graph");

      // Textbook curriculum search
      const textbook = await registry.execute(
        "search_textbook_curriculum",
        { classId: "cls_mid_8a" },
        { user: TEACHER_1, db },
      );
      expect(textbook.ok).toBe(true);
      expect(textbook.card.cardType).toBe("textbook");

      // Courseware documents search
      const docs = await registry.execute(
        "search_courseware_documents",
        { documentId: "doc_school1_01", includeAiContext: true },
        { user: TEACHER_1, db },
      );
      expect(docs.ok).toBe(true);
      expect(docs.card.cardType).toBe("courseware");
      expect(docs.card.items?.length).toBe(1);
    });

    it("truncates list outputs to at most 20 items by default to prevent context explosion", async () => {
      for (let i = 1; i <= 25; i++) {
        await db
          .prepare(
            `INSERT INTO assignments
              (id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en, due_at, max_score, status)
             VALUES (?, 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', ?, ?, 'desc', 'desc', '2026-12-30T12:00:00Z', 100, 'published')`,
          )
          .bind(`asg_bulk_${i}`, `批量作业 ${i}`, `Bulk Assignment ${i}`)
          .run();
      }

      const res = await registry.execute(
        "list_class_assignments",
        { classId: "cls_mid_8a" },
        { user: TEACHER_1, db },
      );
      expect(res.ok).toBe(true);
      expect(res.card.items?.length).toBe(20);
      expect(res.card.truncated).toBe(true);
      expect(res.card.totalCount).toBeGreaterThanOrEqual(25);
      expect(res.llmSummary.length).toBeLessThan(600);
    });
  });
});
