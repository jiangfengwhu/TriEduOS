import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCommentTemplateApi,
  deleteCommentTemplateApi,
  listCommentTemplatesApi,
  updateCommentTemplateApi,
} from "../src/client/lib/api";
import {
  DEFAULT_FALLBACK_COMMENTS,
  filterCommentTemplates,
  formatCommentCategoryLabel,
  sortCommentTemplates,
} from "../src/client/features/teacher/rubricTemplateHelpers";
import type { TeacherCommentTemplate } from "../src/shared/types";

describe("教师端评语库 CRUD API 契约与批改浮层回归校验", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("list/create/update/deleteCommentTemplateApi 正确映射请求方法、路径与载荷", async () => {
    const mockFetch = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", mockFetch);

    const sample: TeacherCommentTemplate = {
      id: "cmt_001",
      schoolId: "sch_1",
      teacherUserId: "tch_1",
      category: "鼓励肯定",
      content: "解题思路清晰，步骤规范！",
      isPinned: true,
      usageCount: 3,
      createdAt: "2026-12-28T08:00:00Z",
      updatedAt: "2026-12-28T09:00:00Z",
    };

    mockFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ templates: [sample] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ template: sample }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ template: { ...sample, isPinned: false } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ deleted: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const listRes = await listCommentTemplatesApi();
    expect(listRes.templates).toHaveLength(1);
    expect(mockFetch.mock.calls[0]?.[0]).toBe("/api/teacher/comment-templates");

    const createRes = await createCommentTemplateApi({
      category: "鼓励肯定",
      content: "解题思路清晰，步骤规范！",
      isPinned: true,
    });
    expect(createRes.template.id).toBe("cmt_001");
    expect(mockFetch.mock.calls[1]?.[0]).toBe("/api/teacher/comment-templates");
    expect(mockFetch.mock.calls[1]?.[1]?.method).toBe("POST");
    expect(JSON.parse(String(mockFetch.mock.calls[1]?.[1]?.body))).toEqual({
      category: "鼓励肯定",
      content: "解题思路清晰，步骤规范！",
      isPinned: true,
    });

    const updateRes = await updateCommentTemplateApi("cmt_001", {
      category: "鼓励肯定",
      content: "解题思路清晰，步骤规范！",
      isPinned: false,
    });
    expect(updateRes.template.isPinned).toBe(false);
    expect(mockFetch.mock.calls[2]?.[0]).toBe("/api/teacher/comment-templates/cmt_001");
    expect(mockFetch.mock.calls[2]?.[1]?.method).toBe("PUT");

    const deleteRes = await deleteCommentTemplateApi("cmt_001");
    expect(deleteRes.deleted).toBe(true);
    expect(mockFetch.mock.calls[3]?.[0]).toBe("/api/teacher/comment-templates/cmt_001");
    expect(mockFetch.mock.calls[3]?.[1]?.method).toBe("DELETE");
  });

  it("sortCommentTemplates 与 filterCommentTemplates 与后端排序及筛选规则一致", () => {
    const items: TeacherCommentTemplate[] = [
      {
        id: "cmt_a",
        schoolId: "sch_1",
        teacherUserId: "tch_1",
        category: "错因提醒",
        content: "移项符号注意变号",
        isPinned: false,
        usageCount: 10,
        createdAt: "2026-12-20T08:00:00Z",
        updatedAt: "2026-12-25T08:00:00Z",
      },
      {
        id: "cmt_b",
        schoolId: "sch_1",
        teacherUserId: "tch_1",
        category: "鼓励肯定",
        content: "步骤非常清晰，继续加油",
        isPinned: true,
        usageCount: 2,
        createdAt: "2026-12-20T08:00:00Z",
        updatedAt: "2026-12-21T08:00:00Z",
      },
      {
        id: "cmt_c",
        schoolId: "sch_1",
        teacherUserId: "tch_1",
        category: "general",
        content: "请补充辅助线说明",
        isPinned: false,
        usageCount: 10,
        createdAt: "2026-12-20T08:00:00Z",
        updatedAt: "2026-12-27T08:00:00Z",
      },
    ];

    const sorted = sortCommentTemplates(items);
    expect(sorted.map((t) => t.id)).toEqual(["cmt_b", "cmt_c", "cmt_a"]);

    expect(filterCommentTemplates(sorted, "辅助线", "all").map((t) => t.id)).toEqual(["cmt_c"]);
    expect(filterCommentTemplates(sorted, "", "鼓励肯定").map((t) => t.id)).toEqual(["cmt_b"]);
    expect(formatCommentCategoryLabel("general")).toBe("通用");
    expect(DEFAULT_FALLBACK_COMMENTS.length).toBeGreaterThanOrEqual(3);
  });

  it("TeacherAssignmentsView 已移除 local-tpl- 假持久化并接入评语库 CRUD 与状态同步", () => {
    const src = [
      readFileSync(
        resolve(process.cwd(), "src/client/features/teacher/TeacherAssignmentsView.tsx"),
        "utf8",
      ),
      readFileSync(
        resolve(process.cwd(), "src/client/features/teacher/TeacherRedPenGradingPanel.tsx"),
        "utf8",
      ),
    ].join("\n");

    expect(src).not.toContain("local-tpl-");
    expect(src).toContain("createCommentTemplateApi");
    expect(src).toContain("updateCommentTemplateApi");
    expect(src).toContain("deleteCommentTemplateApi");
    expect(src).toContain("onCommentTemplatesChange");
    expect(src).toContain("comment-bank-collect-current-btn");
    expect(src).toContain("comment-bank-search-input");
    expect(src).toContain("comment-bank-inline-create-form");
    expect(src).toContain('guardWrite("保存评语模板")');
    expect(src).toContain('guardWrite("收藏当前红笔评语")');
    expect(src).toContain('guardWrite("删除评语模板")');
  });
});
