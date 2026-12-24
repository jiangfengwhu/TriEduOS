import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

describe("D1 SQLite Schema & Seed Migrations", () => {
  it("applies 0001_initial_schema.sql and 0002_seed_demo_data.sql cleanly with foreign keys", () => {
    const db = new DatabaseSync(":memory:");
    const schemaSql = readFileSync(
      path.resolve(process.cwd(), "migrations/0001_initial_schema.sql"),
      "utf-8",
    );
    const seedSql = readFileSync(
      path.resolve(process.cwd(), "migrations/0002_seed_demo_data.sql"),
      "utf-8",
    );

    db.exec(schemaSql);
    db.exec(seedSql);

    // Re-running seed should remain idempotent
    db.exec(seedSql);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name).sort();

    expect(tableNames).toEqual([
      "ai_sessions",
      "ai_usage_logs",
      "announcements",
      "assignments",
      "attendance_records",
      "grades_classes",
      "home_school_messages",
      "parent_student_links",
      "role_profiles",
      "schools",
      "subjects_courses",
      "submissions",
      "users",
    ]);

    const schoolCount = db.prepare("SELECT COUNT(*) AS cnt FROM schools").get() as { cnt: number };
    const classCount = db.prepare("SELECT COUNT(*) AS cnt FROM grades_classes").get() as {
      cnt: number;
    };
    const userCount = db.prepare("SELECT COUNT(*) AS cnt FROM users").get() as { cnt: number };
    const linkCount = db.prepare("SELECT COUNT(*) AS cnt FROM parent_student_links").get() as {
      cnt: number;
    };

    expect(schoolCount.cnt).toBe(1);
    expect(classCount.cnt).toBe(3); // Elementary, Middle, High
    expect(userCount.cnt).toBe(6);
    expect(linkCount.cnt).toBe(1);

    db.close();
  });

  it("applies 0003_auth_and_invites.sql cleanly on top of 0001 and 0002", () => {
    const db = new DatabaseSync(":memory:");
    for (const file of [
      "migrations/0001_initial_schema.sql",
      "migrations/0002_seed_demo_data.sql",
      "migrations/0003_auth_and_invites.sql",
    ]) {
      db.exec(readFileSync(path.resolve(process.cwd(), file), "utf-8"));
    }

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name);

    expect(tableNames).toContain("user_credentials");
    expect(tableNames).toContain("user_sessions");
    expect(tableNames).toContain("class_enrollments");
    expect(tableNames).toContain("class_invite_codes");
    expect(tableNames).toContain("parent_link_codes");

    const inviteCount = db.prepare("SELECT COUNT(*) AS cnt FROM class_invite_codes").get() as {
      cnt: number;
    };
    const enrollmentCount = db.prepare("SELECT COUNT(*) AS cnt FROM class_enrollments").get() as {
      cnt: number;
    };

    expect(inviteCount.cnt).toBeGreaterThanOrEqual(2);
    expect(enrollmentCount.cnt).toBeGreaterThanOrEqual(2);

    db.close();
  });

  it("applies 0004_teacher_workbench.sql cleanly on top of 0001-0003", () => {
    const db = new DatabaseSync(":memory:");
    for (const file of [
      "migrations/0001_initial_schema.sql",
      "migrations/0002_seed_demo_data.sql",
      "migrations/0003_auth_and_invites.sql",
      "migrations/0004_teacher_workbench.sql",
    ]) {
      db.exec(readFileSync(path.resolve(process.cwd(), file), "utf-8"));
    }

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name);

    expect(tableNames).toContain("lesson_plans");
    expect(tableNames).toContain("class_timetable_slots");

    const lpCount = db.prepare("SELECT COUNT(*) AS cnt FROM lesson_plans").get() as { cnt: number };
    const ttCount = db.prepare("SELECT COUNT(*) AS cnt FROM class_timetable_slots").get() as {
      cnt: number;
    };
    expect(lpCount.cnt).toBeGreaterThanOrEqual(1);
    expect(ttCount.cnt).toBeGreaterThanOrEqual(5);

    db.close();
  });

  it("applies 0005_student_learning_hub.sql cleanly on top of 0001-0004", () => {
    const db = new DatabaseSync(":memory:");
    for (const file of [
      "migrations/0001_initial_schema.sql",
      "migrations/0002_seed_demo_data.sql",
      "migrations/0003_auth_and_invites.sql",
      "migrations/0004_teacher_workbench.sql",
      "migrations/0005_student_learning_hub.sql",
    ]) {
      db.exec(readFileSync(path.resolve(process.cwd(), file), "utf-8"));
    }

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name);

    expect(tableNames).toContain("student_mistakes");
    expect(tableNames).toContain("student_practice_sessions");
    expect(tableNames).toContain("student_tutor_sessions");
    expect(tableNames).toContain("student_tutor_messages");

    const mistakeCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM student_mistakes")
      .get() as { cnt: number };
    const tutorSessionCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM student_tutor_sessions")
      .get() as { cnt: number };
    const tutorMsgCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM student_tutor_messages")
      .get() as { cnt: number };

    expect(mistakeCount.cnt).toBeGreaterThanOrEqual(2);
    expect(tutorSessionCount.cnt).toBeGreaterThanOrEqual(1);
    expect(tutorMsgCount.cnt).toBeGreaterThanOrEqual(2);

    db.close();
  });

  it("applies 0006_parent_companion_hub.sql cleanly on top of 0001-0005", () => {
    const db = new DatabaseSync(":memory:");
    for (const file of [
      "migrations/0001_initial_schema.sql",
      "migrations/0002_seed_demo_data.sql",
      "migrations/0003_auth_and_invites.sql",
      "migrations/0004_teacher_workbench.sql",
      "migrations/0005_student_learning_hub.sql",
      "migrations/0006_parent_companion_hub.sql",
    ]) {
      db.exec(readFileSync(path.resolve(process.cwd(), file), "utf-8"));
    }

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name);

    expect(tableNames).toContain("parent_weekly_reports");

    const reportCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM parent_weekly_reports")
      .get() as { cnt: number };
    expect(reportCount.cnt).toBeGreaterThanOrEqual(1);

    db.close();
  });

  it("applies 0007_textbook_curriculum.sql cleanly on top of 0001-0006 with seed data", () => {
    const db = new DatabaseSync(":memory:");
    for (const file of [
      "migrations/0001_initial_schema.sql",
      "migrations/0002_seed_demo_data.sql",
      "migrations/0003_auth_and_invites.sql",
      "migrations/0004_teacher_workbench.sql",
      "migrations/0005_student_learning_hub.sql",
      "migrations/0006_parent_companion_hub.sql",
      "migrations/0007_textbook_curriculum.sql",
    ]) {
      db.exec(readFileSync(path.resolve(process.cwd(), file), "utf-8"));
    }

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name);

    expect(tableNames).toContain("curriculum_regions");
    expect(tableNames).toContain("textbooks");
    expect(tableNames).toContain("textbook_chapters");
    expect(tableNames).toContain("class_textbooks");

    const regionCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM curriculum_regions")
      .get() as { cnt: number };
    const textbookCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM textbooks")
      .get() as { cnt: number };
    const chapterCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM textbook_chapters")
      .get() as { cnt: number };
    const bindingCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM class_textbooks")
      .get() as { cnt: number };

    expect(regionCount.cnt).toBe(4);
    expect(textbookCount.cnt).toBeGreaterThanOrEqual(40);
    expect(chapterCount.cnt).toBeGreaterThanOrEqual(80);
    expect(bindingCount.cnt).toBeGreaterThanOrEqual(2);

    db.close();
  });

  it("applies 0008_password_reset_tokens.sql cleanly on top of 0001-0007", () => {
    const db = new DatabaseSync(":memory:");
    for (const file of [
      "migrations/0001_initial_schema.sql",
      "migrations/0002_seed_demo_data.sql",
      "migrations/0003_auth_and_invites.sql",
      "migrations/0004_teacher_workbench.sql",
      "migrations/0005_student_learning_hub.sql",
      "migrations/0006_parent_companion_hub.sql",
      "migrations/0007_textbook_curriculum.sql",
      "migrations/0008_password_reset_tokens.sql",
    ]) {
      db.exec(readFileSync(path.resolve(process.cwd(), file), "utf-8"));
    }

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name);

    expect(tableNames).toContain("password_reset_tokens");

    const indexes = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'password_reset_tokens'",
      )
      .all() as Array<{ name: string }>;
    const indexNames = indexes.map((i) => i.name);

    expect(indexNames).toContain("idx_password_reset_tokens_user");
    expect(indexNames).toContain("idx_password_reset_tokens_expires");

    db.close();
  });

  it("applies 0009_announcement_receipts.sql and 0010_submission_rubric_scores.sql cleanly on top of 0001-0008", () => {
    const db = new DatabaseSync(":memory:");
    for (const file of [
      "migrations/0001_initial_schema.sql",
      "migrations/0002_seed_demo_data.sql",
      "migrations/0003_auth_and_invites.sql",
      "migrations/0004_teacher_workbench.sql",
      "migrations/0005_student_learning_hub.sql",
      "migrations/0006_parent_companion_hub.sql",
      "migrations/0007_textbook_curriculum.sql",
      "migrations/0008_password_reset_tokens.sql",
      "migrations/0009_announcement_receipts.sql",
      "migrations/0010_submission_rubric_scores.sql",
    ]) {
      db.exec(readFileSync(path.resolve(process.cwd(), file), "utf-8"));
    }

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>;
    const tableNames = tables.map((t) => t.name);
    expect(tableNames).toContain("announcement_receipts");

    const submissionCols = db
      .prepare("PRAGMA table_info(submissions)")
      .all() as Array<{ name: string }>;
    expect(submissionCols.map((c) => c.name)).toContain("rubric_scores_json");

    db.close();
  });

  it("applies Loop 7 migrations 0011 through 0016 cleanly and preserves all submissions columns", () => {
    const db = new DatabaseSync(":memory:");
    for (const file of [
      "migrations/0001_initial_schema.sql",
      "migrations/0002_seed_demo_data.sql",
      "migrations/0003_auth_and_invites.sql",
      "migrations/0004_teacher_workbench.sql",
      "migrations/0005_student_learning_hub.sql",
      "migrations/0006_parent_companion_hub.sql",
      "migrations/0007_textbook_curriculum.sql",
      "migrations/0008_password_reset_tokens.sql",
      "migrations/0009_announcement_receipts.sql",
      "migrations/0010_submission_rubric_scores.sql",
      "migrations/0011_clean_region_stage_notes.sql",
      "migrations/0012_class_roster_audit.sql",
      "migrations/0013_submission_revision_state.sql",
      "migrations/0014_assignment_publish_at.sql",
      "migrations/0015_announcement_attachments_and_edits.sql",
      "migrations/0016_timetable_conflict_indexes.sql",
    ]) {
      db.exec(readFileSync(path.resolve(process.cwd(), file), "utf-8"));
    }

    // Verify submissions table rebuild preserved all 14 original columns + 3 new revision columns
    const submissionCols = (
      db.prepare("PRAGMA table_info(submissions)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    for (const col of [
      "id",
      "assignment_id",
      "student_user_id",
      "content",
      "attachment_key",
      "score",
      "feedback",
      "status",
      "submitted_at",
      "graded_at",
      "ai_suggested_score",
      "ai_feedback_json",
      "answers_json",
      "rubric_scores_json",
      "returned_at",
      "return_reason",
      "revision_count",
    ]) {
      expect(submissionCols).toContain(col);
    }

    // Verify assignments.publish_at
    const assignmentCols = (
      db.prepare("PRAGMA table_info(assignments)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    expect(assignmentCols).toContain("publish_at");

    // Verify announcements attachment + updated_at + last_reminded_at
    const announcementCols = (
      db.prepare("PRAGMA table_info(announcements)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    for (const col of [
      "attachment_key",
      "attachment_name",
      "attachment_mime",
      "updated_at",
      "last_reminded_at",
    ]) {
      expect(announcementCols).toContain(col);
    }

    // Verify 3D timetable composite indexes
    const ttIndexes = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'class_timetable_slots'",
        )
        .all() as Array<{ name: string }>
    ).map((i) => i.name);
    expect(ttIndexes).toContain("idx_timetable_school_day_teacher");
    expect(ttIndexes).toContain("idx_timetable_school_day_room");
    expect(ttIndexes).toContain("idx_timetable_school_day_class");

    db.close();
  });

  it("applies Loop 8 migrations 0017-0019 cleanly without rebuilding submissions", () => {
    const db = new DatabaseSync(":memory:");
    for (const file of [
      "migrations/0001_initial_schema.sql",
      "migrations/0002_seed_demo_data.sql",
      "migrations/0003_auth_and_invites.sql",
      "migrations/0004_teacher_workbench.sql",
      "migrations/0005_student_learning_hub.sql",
      "migrations/0006_parent_companion_hub.sql",
      "migrations/0007_textbook_curriculum.sql",
      "migrations/0008_password_reset_tokens.sql",
      "migrations/0009_announcement_receipts.sql",
      "migrations/0010_submission_rubric_scores.sql",
      "migrations/0011_clean_region_stage_notes.sql",
      "migrations/0012_class_roster_audit.sql",
      "migrations/0013_submission_revision_state.sql",
      "migrations/0014_assignment_publish_at.sql",
      "migrations/0015_announcement_attachments_and_edits.sql",
      "migrations/0016_timetable_conflict_indexes.sql",
      "migrations/0017_mistake_srs_and_photo.sql",
      "migrations/0018_quiz_options_and_timer.sql",
      "migrations/0019_textbook_progress_and_oer_kg.sql",
    ]) {
      db.exec(readFileSync(path.resolve(process.cwd(), file), "utf-8"));
    }

    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map((t) => t.name);

    for (const tbl of [
      "mistake_review_logs",
      "student_chapter_progress",
      "knowledge_nodes",
      "knowledge_edges",
      "student_knowledge_mastery",
      "oer_sources",
      "oer_questions",
    ]) {
      expect(tables).toContain(tbl);
    }

    // Verify 0017 columns on student_mistakes
    const mistakeCols = (
      db.prepare("PRAGMA table_info(student_mistakes)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    for (const col of [
      "due_at",
      "fsrs_state",
      "fsrs_stability",
      "fsrs_difficulty",
      "fsrs_reps",
      "fsrs_lapses",
      "image_key",
      "textbook_id",
      "chapter_id",
    ]) {
      expect(mistakeCols).toContain(col);
    }

    // Verify 0018 forward-only columns on assignments & submissions
    const assignmentCols = (
      db.prepare("PRAGMA table_info(assignments)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    expect(assignmentCols).toContain("time_limit_minutes");

    const submissionCols = (
      db.prepare("PRAGMA table_info(submissions)").all() as Array<{ name: string }>
    ).map((c) => c.name);
    expect(submissionCols).toContain("started_at");
    expect(submissionCols).toContain("flagged_question_ids_json");

    // Verify 0018 migration does NOT drop/rebuild submissions
    const m0018Sql = readFileSync(
      path.resolve(process.cwd(), "migrations/0018_quiz_options_and_timer.sql"),
      "utf-8",
    );
    expect(m0018Sql.toUpperCase()).not.toContain("DROP TABLE");

    // Verify 0019 seeded TAL-SCQ5K MIT OER source & knowledge graph nodes/edges
    const oerCount = db
      .prepare("SELECT COUNT(*) AS cnt FROM oer_sources WHERE status = 'approved'")
      .get() as { cnt: number };
    const oerQCount = db.prepare("SELECT COUNT(*) AS cnt FROM oer_questions").get() as {
      cnt: number;
    };
    const kgNodeCount = db.prepare("SELECT COUNT(*) AS cnt FROM knowledge_nodes").get() as {
      cnt: number;
    };
    expect(oerCount.cnt).toBeGreaterThanOrEqual(1);
    expect(oerQCount.cnt).toBeGreaterThanOrEqual(3);
    expect(kgNodeCount.cnt).toBeGreaterThanOrEqual(5);

    db.close();
  });

  it("applies 0023_textbook_documents_and_parsing.sql cleanly on top of 0001-0022", () => {
    const db = new DatabaseSync(":memory:");
    const migrationsDir = path.resolve(process.cwd(), "migrations");
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    expect(files).toContain("0023_textbook_documents_and_parsing.sql");
    for (const file of files) {
      db.exec(readFileSync(path.join(migrationsDir, file), "utf-8"));
    }

    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map((t) => t.name);

    expect(tables).toContain("textbook_documents");
    expect(tables).toContain("textbook_document_chunks");
    expect(tables).toContain("textbook_annotations");

    db.close();
  });

  it("applies 0024_performance_composite_indexes.sql cleanly and idempotently", () => {
    const db = new DatabaseSync(":memory:");
    const migrationsDir = path.resolve(process.cwd(), "migrations");
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    expect(files).toContain("0024_performance_composite_indexes.sql");
    for (const file of files) {
      db.exec(readFileSync(path.join(migrationsDir, file), "utf-8"));
    }
    // Re-running 0024 must be idempotent
    db.exec(
      readFileSync(path.join(migrationsDir, "0024_performance_composite_indexes.sql"), "utf-8"),
    );

    const indexes = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{
        name: string;
      }>
    ).map((i) => i.name);

    for (const idx of [
      "idx_assignments_class_status_due",
      "idx_assignments_teacher_due",
      "idx_submissions_assignment_status",
      "idx_attendance_student_date_desc",
      "idx_attendance_class_date_desc",
      "idx_messages_school_sender_created",
      "idx_messages_school_recipient_created",
      "idx_messages_recipient_unread_thread",
      "idx_messages_student_created_desc",
      "idx_student_mistakes_student_status_updated",
      "idx_lesson_plans_school_class_updated",
    ]) {
      expect(indexes).toContain(idx);
    }

    db.close();
  });

  it("applies 0025_announcements_composite_indexes.sql cleanly, idempotently, and uses indexes in EXPLAIN QUERY PLAN", () => {
    const db = new DatabaseSync(":memory:");
    const migrationsDir = path.resolve(process.cwd(), "migrations");
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    expect(files).toContain("0025_announcements_composite_indexes.sql");
    for (const file of files) {
      db.exec(readFileSync(path.join(migrationsDir, file), "utf-8"));
    }
    // Re-running 0025 must be idempotent
    db.exec(
      readFileSync(path.join(migrationsDir, "0025_announcements_composite_indexes.sql"), "utf-8"),
    );

    const indexes = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'announcements'")
        .all() as Array<{ name: string }>
    ).map((i) => i.name);

    expect(indexes).toContain("idx_announcements_school_pinned_pub");
    expect(indexes).toContain("idx_announcements_class_pinned_pub");

    // Verify SQLite query planner leverages both composite indexes without TEMP B-TREE sorting
    const schoolPlan = (
      db
        .prepare(
          `EXPLAIN QUERY PLAN
           SELECT id FROM announcements
           WHERE school_id = 'sch_triedu_01'
           ORDER BY is_pinned DESC, published_at DESC
           LIMIT 30`,
        )
        .all() as Array<{ detail: string }>
    )
      .map((r) => r.detail)
      .join(" | ");
    expect(schoolPlan).toContain("idx_announcements_school_pinned_pub");
    expect(schoolPlan).not.toContain("USE TEMP B-TREE FOR ORDER BY");

    const classPlan = (
      db
        .prepare(
          `EXPLAIN QUERY PLAN
           SELECT id FROM announcements
           WHERE class_id = 'cls_mid_8a'
           ORDER BY is_pinned DESC, published_at DESC
           LIMIT 30`,
        )
        .all() as Array<{ detail: string }>
    )
      .map((r) => r.detail)
      .join(" | ");
    expect(classPlan).toContain("idx_announcements_class_pinned_pub");
    expect(classPlan).not.toContain("USE TEMP B-TREE FOR ORDER BY");

    db.close();
  });
});
