import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCustomTextbookApi,
  deleteCustomTextbookApi,
  fetchTextbooks,
  updateTextbookChaptersApi,
} from "../src/client/lib/api";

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

describe("校本教材建书向导 UI 集成与 Looseleaf 纸本设计守卫", () => {
  const wizardSource = readFileSync(
    resolve(ROOT, "src/client/features/student/CustomTextbookWizardDialog.tsx"),
    "utf8",
  );
  const viewSource = readFileSync(
    resolve(ROOT, "src/client/features/student/StudentTextbooksView.tsx"),
    "utf8",
  );

  it("StudentTextbooksView 集成上传校本 PDF 新建教材入口与全学段筛选", () => {
    expect(viewSource).toContain("CustomTextbookWizardDialog");
    expect(viewSource).toContain("上传校本 PDF 新建教材");
    expect(viewSource).toContain("catalogSemester");
    expect(viewSource).toContain("isCustom");
  });

  it("CustomTextbookWizardDialog 支持创建校本教材、上传 PDF 解析与章节微调确认", () => {
    expect(wizardSource).toContain("createCustomTextbookApi");
    expect(wizardSource).toContain("uploadStorageFile");
    expect(wizardSource).toContain("registerAndParseDocumentApi");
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
