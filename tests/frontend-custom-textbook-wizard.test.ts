import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  createCustomTextbookApi,
  deleteCustomTextbookApi,
  fetchTextbooks,
  updateTextbookChaptersApi,
} from "../src/client/lib/api";
import {
  deleteTextbookBindingApi,
  extractOutlineDraftsFromOcrPages,
  fetchTextbookBindingsApi,
  runBatchOcrPages,
  upsertTextbookBindingApi,
} from "../src/client/lib/textbook-chunks-api";

const ROOT = resolve(process.cwd());

afterEach(() => {
  vi.restoreAllMocks();
});

describe("校本自传教材建书与 K12 目录 API 客户端契约", () => {
  it("fetchTextbooks 正确传递学段、年级、学期与地区筛选参数", async () => {
    const urls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      urls.push(url);
      return new Response(JSON.stringify({ textbooks: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    await fetchTextbooks({
      stage: "high",
      grade: 11,
      semester: "选修1",
      subject: "math",
      region: "school_custom",
    });

    expect(urls).toHaveLength(1);
    const parsed = new URL(urls[0], "http://localhost");
    expect(parsed.pathname).toBe("/api/textbooks");
    expect(parsed.searchParams.get("stage")).toBe("high");
    expect(parsed.searchParams.get("grade")).toBe("11");
    expect(parsed.searchParams.get("semester")).toBe("选修1");
    expect(parsed.searchParams.get("subject")).toBe("math");
    expect(parsed.searchParams.get("region")).toBe("school_custom");
  });

  it("createCustomTextbookApi / updateTextbookChaptersApi / deleteCustomTextbookApi 命中正确端点与载荷", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (url.includes("/api/textbooks/custom") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            textbook: {
              id: "tb_custom_test_1",
              regionCode: "school_custom",
              subjectCode: "math",
              subjectZh: "数学",
              gradeLevel: 10,
              stage: "high",
              semester: "上册",
              titleZh: "高一校本数学导学",
              publisher: "校本自编",
              editionName: "2026校本",
              isCustom: true,
              schoolId: "sch_1",
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }

      if (url.includes("/chapters") && init?.method === "PATCH") {
        return new Response(
          JSON.stringify({
            textbook: {
              id: "tb_custom_test_1",
              titleZh: "高一校本数学导学",
            },
            chapters: [
              { id: "ch_u1", code: "1", titleZh: "第一章 集合与函数", nodeType: "unit" },
              { id: "ch_u1_s1", code: "1.1", titleZh: "1.1 集合的概念", nodeType: "section" },
            ],
            updatedChunks: 8,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify({ deleted: true, id: "tb_custom_test_1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const created = await createCustomTextbookApi({
      titleZh: "高一校本数学导学",
      subjectCode: "math",
      subjectZh: "数学",
      stage: "high",
      gradeLevel: 10,
      semester: "上册",
      publisher: "校本自编",
    });
    expect(created.textbook.id).toBe("tb_custom_test_1");

    const updated = await updateTextbookChaptersApi("tb_custom_test_1", {
      chapters: [
        {
          id: "ch_u1",
          code: "1",
          titleZh: "第一章 集合与函数",
          nodeType: "unit",
          startPage: 1,
          endPage: 20,
        },
        {
          id: "ch_u1_s1",
          parentId: "ch_u1",
          code: "1.1",
          titleZh: "1.1 集合的概念",
          nodeType: "section",
          startPage: 2,
          endPage: 8,
        },
      ],
    });
    expect(updated.chapters).toHaveLength(2);

    const deleted = await deleteCustomTextbookApi("tb_custom_test_1");
    expect(deleted.deleted).toBe(true);

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST /api/textbooks/custom",
      "PATCH /api/textbooks/tb_custom_test_1/chapters",
      "DELETE /api/textbooks/custom/tb_custom_test_1",
    ]);
  });
});

describe("班级教材绑定 API 与扫描版 PDF 视觉目录/分批 OCR 工具", () => {
  it("fetchTextbookBindingsApi / upsertTextbookBindingApi / deleteTextbookBindingApi 命中既有绑定端点", async () => {
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({
        url,
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (init?.method === "POST") {
        return new Response(
          JSON.stringify({
            binding: {
              id: "bind_1",
              classId: "cls_1",
              textbookId: "tb_custom_1",
              subjectCode: "math",
            },
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (init?.method === "DELETE") {
        return new Response(JSON.stringify({ deleted: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ bindings: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    await fetchTextbookBindingsApi({ classId: "cls_1" });
    const bound = await upsertTextbookBindingApi({
      classId: "cls_1",
      textbookId: "tb_custom_1",
      subjectCode: "math",
      note: "校本自建教材绑定",
    });
    expect(bound.binding.id).toBe("bind_1");
    const removed = await deleteTextbookBindingApi("bind_1");
    expect(removed.deleted).toBe(true);

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /api/textbooks/bindings?classId=cls_1",
      "POST /api/textbooks/bindings",
      "DELETE /api/textbooks/bindings/bind_1",
    ]);
  });

  it("extractOutlineDraftsFromOcrPages 能从 OCR Markdown 文本中提取中英文章节目录并推导起止页", () => {
    const drafts = extractOutlineDraftsFromOcrPages(
      [
        {
          pageNumber: 2,
          text: [
            "# 目录",
            "- 第1章 集合与常用逻辑用语 ...... 3",
            "- 1.1 集合的概念 ...... 4",
            "- 1.2 集合间的基本关系 ...... 9",
            "- 第2章 一元二次函数 ...... 18",
          ].join("\n"),
        },
      ],
      40,
    );

    expect(drafts).toHaveLength(4);
    expect(drafts[0]).toMatchObject({
      nodeType: "unit",
      code: "第1章",
      titleZh: "集合与常用逻辑用语",
      startPage: 3,
      endPage: 17,
    });
    expect(drafts[1]).toMatchObject({
      nodeType: "section",
      code: "1.1",
      titleZh: "集合的概念",
      startPage: 4,
      endPage: 8,
    });
    expect(drafts[3]).toMatchObject({
      nodeType: "unit",
      code: "第2章",
      titleZh: "一元二次函数",
      startPage: 18,
      endPage: 40,
    });
  });

  it("runBatchOcrPages 严格限制并发 ≤ 2，支持取消与进度上报", async () => {
    let active = 0;
    let maxActive = 0;
    const progressSnapshots: number[] = [];

    const result = await runBatchOcrPages({
      pageNumbers: [1, 2, 3, 4, 5],
      concurrency: 5, // 故意传入超过上限的值，验证内部钳制 ≤ 2
      renderPage: async (page) => `data:image/jpeg;base64,page-${page}`,
      submitOcr: async (page) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 10));
        active -= 1;
        return {
          document: { id: "doc_1" } as never,
          pageNumber: page,
          ocrText: `第${page}章 示例章节 ...... ${page * 5}`,
        };
      },
      onProgress: (p) => progressSnapshots.push(p.completed),
    });

    expect(maxActive).toBeLessThanOrEqual(2);
    expect(result.succeeded).toBe(5);
    expect(result.failed).toBe(0);
    expect(result.cancelled).toBe(false);
    expect(result.visionNotConfigured).toBe(false);
    expect(progressSnapshots[progressSnapshots.length - 1]).toBe(5);
  });

  it("runBatchOcrPages 遇到 VISION_NOT_CONFIGURED (503) 时提前停止并标记平滑降级", async () => {
    let calls = 0;
    const result = await runBatchOcrPages({
      pageNumbers: [1, 2, 3, 4],
      concurrency: 1,
      renderPage: async (page) => `data:image/jpeg;base64,page-${page}`,
      submitOcr: async () => {
        calls += 1;
        throw new ApiError(503, "Vision OCR service is not configured", "VISION_NOT_CONFIGURED");
      },
    });

    expect(result.visionNotConfigured).toBe(true);
    expect(calls).toBe(1);
    expect(result.succeeded).toBe(0);
  });
});

describe("校本教材建书向导 UI 集成与 Looseleaf 纸本设计守卫", () => {
  const wizardSource = readFileSync(
    resolve(ROOT, "src/client/features/shared/CustomTextbookWizardDialog.tsx"),
    "utf8",
  );
  const studentViewSource = readFileSync(
    resolve(ROOT, "src/client/features/student/StudentTextbooksView.tsx"),
    "utf8",
  );
  const teacherLessonPrepSource = readFileSync(
    resolve(ROOT, "src/client/features/teacher/TeacherLessonPrepView.tsx"),
    "utf8",
  );
  const teacherWorkbenchSource = readFileSync(
    resolve(ROOT, "src/client/features/workspaces/TeacherWorkbench.tsx"),
    "utf8",
  );

  it("教师端挂载共享校本建书向导、班级绑定管理与 textbooks 直达入口，学生端移除无效教师门控", () => {
    expect(teacherLessonPrepSource).toContain("CustomTextbookWizardDialog");
    expect(teacherLessonPrepSource).toContain("lesson-textbook-upload-btn");
    expect(teacherLessonPrepSource).toContain("lesson-textbook-empty-upload-btn");
    expect(teacherLessonPrepSource).toContain("fetchTextbookBindingsApi");
    expect(teacherLessonPrepSource).toContain("upsertTextbookBindingApi");
    expect(teacherLessonPrepSource).toContain("deleteTextbookBindingApi");
    expect(teacherWorkbenchSource).toContain("open-textbooks");

    expect(studentViewSource).not.toContain("CustomTextbookWizardDialog");
    expect(studentViewSource).not.toContain("canCreateCustomTextbook");
    expect(studentViewSource).toContain("catalogSemester");
    expect(studentViewSource).toContain("isCustom");
  });

  it("共享 CustomTextbookWizardDialog 支持多班绑定、扫描版视觉目录提取与限流分批 OCR", () => {
    expect(wizardSource).toContain("createCustomTextbookApi");
    expect(wizardSource).toContain("upsertTextbookBindingApi");
    expect(wizardSource).toContain("uploadStorageFile");
    expect(wizardSource).toContain("registerAndParseDocumentApi");
    expect(wizardSource).toContain("renderPdfPageToImageDataUrl");
    expect(wizardSource).toContain("submitDocumentOcrPageLightApi");
    expect(wizardSource).toContain("runBatchOcrPages");
    expect(wizardSource).toContain("updateTextbookChaptersApi");
    expect(wizardSource).toContain("fetchTextbookDetail");
    expect(wizardSource).toContain("确认章节并同步知识节点");
  });

  it("CustomTextbookWizardDialog 严格遵守 Looseleaf 纸本样式约束（无禁用样式）", () => {
    expect(wizardSource).not.toContain("fixed inset-0");
    expect(wizardSource).not.toContain("slate-");
    expect(wizardSource).not.toContain("transition-all");
    expect(wizardSource).not.toContain("backdrop-blur");
    expect(wizardSource).not.toContain("bg-white");
  });
});
