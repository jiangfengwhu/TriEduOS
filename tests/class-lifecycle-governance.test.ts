import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { roleBadgeLabel } from "../src/client/components/teacher/ClassLifecycleModals";
import { ApiError, setUnauthorizedHandler } from "../src/client/lib/api";
import {
  addClassTeacher,
  archiveClass,
  canManageClassLifecycle,
  exportClassStudentsCsv,
  inferStageFromGrade,
  listClassesByStatus,
  promoteClass,
  removeClassTeacher,
  restoreClass,
  suggestNextAcademicYear,
  suggestPromotedClassName,
  updateClassInfo,
  type ClassLifecycleSummary,
} from "../src/client/lib/class-lifecycle-api";

const originalFetch = globalThis.fetch;

afterEach(() => {
  setUnauthorizedHandler(null);
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("Wave 20-B Class Collaborators & Lifecycle Governance", () => {
  it("suggestNextAcademicYear increments YYYY-YYYY spans cleanly", () => {
    expect(suggestNextAcademicYear("2025-2026")).toBe("2026-2027");
    expect(suggestNextAcademicYear(" 2026-2027 ")).toBe("2027-2028");
    expect(suggestNextAcademicYear("invalid")).toMatch(/^\d{4}-\d{4}$/);
  });

  it("suggestPromotedClassName updates Chinese and English grade labels", () => {
    expect(suggestPromotedClassName("七年级(1)班", 8)).toBe("八年级(1)班");
    expect(suggestPromotedClassName("初一(2)班", 8)).toBe("初二(2)班");
    expect(suggestPromotedClassName("高一(3)班", 11)).toBe("高二(3)班");
    expect(suggestPromotedClassName("Grade 7 Class 1", 8)).toBe("Grade 8 Class 1");
  });

  it("inferStageFromGrade maps grade 1..12 to elementary/middle/high", () => {
    expect(inferStageFromGrade(1)).toBe("elementary");
    expect(inferStageFromGrade(6)).toBe("elementary");
    expect(inferStageFromGrade(7)).toBe("middle");
    expect(inferStageFromGrade(9)).toBe("middle");
    expect(inferStageFromGrade(10)).toBe("high");
    expect(inferStageFromGrade(12)).toBe("high");
  });

  it("canManageClassLifecycle enforces homeroom & admin permissions over subject_teacher & assistant", () => {
    const base: ClassLifecycleSummary = {
      id: "cls_1",
      stage: "middle",
      gradeLevel: 7,
      className: "七年级(1)班",
      classNameEn: "Grade 7 Class 1",
      academicYear: "2025-2026",
      homeroomTeacherId: "usr_homeroom",
      studentCount: 30,
    };

    expect(canManageClassLifecycle({ ...base, myRole: "homeroom" }, "usr_homeroom", false)).toBe(true);
    expect(canManageClassLifecycle({ ...base, myRole: "subject_teacher" }, "usr_math", false)).toBe(false);
    expect(canManageClassLifecycle({ ...base, myRole: "assistant" }, "usr_ta", false)).toBe(false);
    expect(canManageClassLifecycle({ ...base, myRole: "subject_teacher" }, "usr_admin", true)).toBe(true);
  });

  it("roleBadgeLabel returns localized role names", () => {
    expect(roleBadgeLabel("homeroom", "zh-CN")).toBe("班主任");
    expect(roleBadgeLabel("subject_teacher", "zh-CN")).toBe("任课教师");
    expect(roleBadgeLabel("assistant", "zh-CN")).toBe("助教");
    expect(roleBadgeLabel("subject_teacher", "en")).toBe("Subject Teacher");
  });

  it("sends correct REST requests for class lifecycle & collaborator endpoints", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      return new Response(JSON.stringify({ classes: [], class: { id: "cls_1" }, teacher: { id: "ct_1" }, removed: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    await listClassesByStatus("archived");
    await updateClassInfo("cls_1", { className: "七(1)班", gradeLevel: 7, academicYear: "2025-2026" });
    await archiveClass("cls_1");
    await restoreClass("cls_1");
    await promoteClass("cls_1", {
      className: "八(1)班",
      gradeLevel: 8,
      academicYear: "2026-2027",
      copyStudyGroups: true,
      archiveSourceClass: true,
    });
    await addClassTeacher("cls_1", { email: "math@school.edu", role: "subject_teacher", subjectLabel: "数学" });
    await removeClassTeacher("cls_1", "usr_math");

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /api/classes?status=archived",
      "PATCH /api/classes/cls_1",
      "POST /api/classes/cls_1/archive",
      "POST /api/classes/cls_1/restore",
      "POST /api/classes/cls_1/promote",
      "POST /api/classes/cls_1/teachers",
      "DELETE /api/classes/cls_1/teachers/usr_math",
    ]);
  });

  it("exportClassStudentsCsv parses UTF-8 filename from Content-Disposition", async () => {
    globalThis.fetch = vi.fn(async () => {
      const csvText = "\uFEFF中文姓名,英文姓名,邮箱\n张三,Zhang San,zhang@school.edu\n";
      return new Response(csvText, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="class-roster.csv"; filename*=UTF-8''${encodeURIComponent("七年级(1)班-roster.csv")}`,
        },
      });
    }) as typeof fetch;

    const result = await exportClassStudentsCsv("cls_1");
    expect(result.filename).toBe("七年级(1)班-roster.csv");
    expect(result.blob.size).toBeGreaterThan(0);
  });

  it("exportClassStudentsCsv reuses requestBlob to throw ApiError and trigger 401 unauthorizedHandler", async () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/client/lib/class-lifecycle-api.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/\bconst\s+API_BASE\b/);
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(src).toContain("requestBlob");

    let requestedUrl = "";
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      requestedUrl = String(input);
      return new Response(
        JSON.stringify({ error: { code: "CLASS_FORBIDDEN", message: "无权导出该班级花名册" } }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    await expect(exportClassStudentsCsv("cls_1")).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ApiError &&
        err.status === 403 &&
        err.code === "CLASS_FORBIDDEN" &&
        err.message === "无权导出该班级花名册"
      );
    });
    expect(requestedUrl).toBe("/api/classes/cls_1/students/export");

    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ error: "班级不存在", code: "CLASS_NOT_FOUND" }),
        { status: 404, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    await expect(exportClassStudentsCsv("cls_missing")).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ApiError &&
        err.status === 404 &&
        err.code === "CLASS_NOT_FOUND" &&
        err.message === "班级不存在"
      );
    });

    globalThis.fetch = vi.fn(async () => {
      return new Response("", { status: 500 });
    }) as typeof fetch;

    await expect(exportClassStudentsCsv("cls_err")).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ApiError &&
        err.status === 500 &&
        err.message === "Export failed (500)"
      );
    });

    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    globalThis.fetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({ error: { code: "UNAUTHORIZED", message: "登录已过期" } }),
        { status: 401, headers: { "Content-Type": "application/json", "X-Request-ID": "req-csv-401" } },
      );
    }) as typeof fetch;

    await expect(exportClassStudentsCsv("cls_unauth")).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ApiError &&
        err.status === 401 &&
        err.code === "UNAUTHORIZED" &&
        err.requestId === "req-csv-401"
      );
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
