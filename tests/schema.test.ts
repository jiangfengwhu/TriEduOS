import { readFileSync } from "node:fs";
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
});
