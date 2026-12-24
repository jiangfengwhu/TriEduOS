import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";

function normalizeParam(value: unknown): SQLInputValue {
  if (value === undefined) return null;
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    value instanceof Uint8Array
  ) {
    return value;
  }
  return String(value);
}

export function createTestD1Database(): { db: D1Database; close: () => void } {
  const sqlite = new DatabaseSync(":memory:");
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
    "migrations/0020_student_leave_requests.sql",
    "migrations/0021_messaging_rich_features.sql",
    "migrations/0022_notifications_and_preferences.sql",
    "migrations/0023_textbook_documents_and_parsing.sql",
    "migrations/0024_performance_composite_indexes.sql",
    "migrations/0025_announcements_composite_indexes.sql",
    "migrations/0026_agent_runtime.sql",
  ]) {
    const sql = readFileSync(path.resolve(process.cwd(), file), "utf-8");
    sqlite.exec(sql);
  }

  const createStatement = (sql: string, boundParams: SQLInputValue[] = []) => {
    const stmt = {
      bind(...params: unknown[]) {
        return createStatement(sql, params.map(normalizeParam));
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const prepared = sqlite.prepare(sql);
        const row = prepared.get(...boundParams) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName) {
          return (row[colName] as T) ?? null;
        }
        return row as T;
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const prepared = sqlite.prepare(sql);
        const rows = prepared.all(...boundParams) as T[];
        return {
          results: rows,
          success: true,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: rows.length,
            rows_written: 0,
            last_row_id: 0,
            changed_db: false,
            changes: 0,
          },
        };
      },
      async run(): Promise<D1Result<unknown>> {
        const prepared = sqlite.prepare(sql);
        const info = prepared.run(...boundParams);
        return {
          results: [],
          success: true,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: 0,
            rows_written: Number(info.changes),
            last_row_id: Number(info.lastInsertRowid),
            changed_db: Number(info.changes) > 0,
            changes: Number(info.changes),
          },
        };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        const prepared = sqlite.prepare(sql);
        const rows = prepared.all(...boundParams) as Array<Record<string, unknown>>;
        return rows.map((row) => Object.values(row)) as T[];
      },
    };
    return stmt;
  };

  const db = {
    prepare(sql: string) {
      return createStatement(sql);
    },
    async exec(sql: string) {
      sqlite.exec(sql);
      return { count: 1, duration: 0 };
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<Array<D1Result<T>>> {
      const results: Array<D1Result<T>> = [];
      for (const s of statements) {
        results.push((await s.all()) as D1Result<T>);
      }
      return results;
    },
    async dump(): Promise<ArrayBuffer> {
      return new ArrayBuffer(0);
    },
  } as unknown as D1Database;

  return {
    db,
    close: () => sqlite.close(),
  };
}

export interface D1Metrics {
  preparedSqls: string[];
  executedSqls: string[];
  batchCalls: number;
  batchStatementCounts: number[];
  standaloneCalls: number;
  reset: () => void;
}

export function instrumentD1Database(inner: D1Database): { db: D1Database; metrics: D1Metrics } {
  const metrics: D1Metrics = {
    preparedSqls: [],
    executedSqls: [],
    batchCalls: 0,
    batchStatementCounts: [],
    standaloneCalls: 0,
    reset() {
      this.preparedSqls.length = 0;
      this.executedSqls.length = 0;
      this.batchCalls = 0;
      this.batchStatementCounts.length = 0;
      this.standaloneCalls = 0;
    },
  };

  let inBatch = false;
  const stmtSqlMap = new WeakMap<object, string>();

  const wrapStmt = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const wrapped = {
      bind(...params: unknown[]) {
        return wrapStmt(stmt.bind(...params), sql);
      },
      async first<T = unknown>(colName?: string): Promise<T | null> {
        if (!inBatch) {
          metrics.standaloneCalls += 1;
          metrics.executedSqls.push(sql);
        }
        return colName !== undefined ? stmt.first<T>(colName) : stmt.first<T>();
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        if (!inBatch) {
          metrics.standaloneCalls += 1;
          metrics.executedSqls.push(sql);
        }
        return stmt.all<T>();
      },
      async run(): Promise<D1Result<unknown>> {
        if (!inBatch) {
          metrics.standaloneCalls += 1;
          metrics.executedSqls.push(sql);
        }
        return stmt.run();
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        if (!inBatch) {
          metrics.standaloneCalls += 1;
          metrics.executedSqls.push(sql);
        }
        return stmt.raw<T>();
      },
    } as unknown as D1PreparedStatement;
    stmtSqlMap.set(wrapped, sql);
    return wrapped;
  };

  const db = {
    prepare(sql: string) {
      metrics.preparedSqls.push(sql);
      return wrapStmt(inner.prepare(sql), sql);
    },
    async exec(sql: string) {
      metrics.executedSqls.push(sql);
      metrics.standaloneCalls += 1;
      return inner.exec(sql);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<Array<D1Result<T>>> {
      metrics.batchCalls += 1;
      metrics.batchStatementCounts.push(statements.length);
      for (const s of statements) {
        const sql = stmtSqlMap.get(s);
        if (sql) {
          metrics.executedSqls.push(sql);
        }
      }
      const prev = inBatch;
      inBatch = true;
      try {
        return await inner.batch<T>(statements);
      } finally {
        inBatch = prev;
      }
    },
    async dump() {
      return inner.dump();
    },
  } as unknown as D1Database;

  return { db, metrics };
}
