import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  collectRubricFromAssignmentApi,
  createRubricTemplateApi,
  deleteRubricTemplateApi,
  listRubricTemplatesApi,
  updateRubricTemplateApi,
} from "../src/client/lib/api";
import {
  buildDefaultRubricLevels,
  canModifyRubricTemplate,
  cloneRubricItems,
  hasCustomRubricEdits,
  templateHasMultiLevels,
  validateRubricItemsClient,
} from "../src/client/features/teacher/rubricTemplateHelpers";
import type { AssignmentRubricItem, RubricTemplateItem } from "../src/shared/types";

describe("教师端个人与校本评分量规模板库及多档位管理器", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("完整封装 5 个 /teacher/rubric-templates* 接口并传递正确参数", async () => {
    const mockFetch = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", mockFetch);

    const sampleTemplate: RubricTemplateItem = {
      id: "rub_001",
      schoolId: "sch_1",
      creatorUserId: "tch_1",
      creatorName: "林老师",
      scope: "school",
      subjectCode: "数学",
      gradeLevel: 8,
      title: "几何证明题四档量规",
      description: "适用于八年级几何证明大题",
      items: [
        {
          criterion: "辅助线与推理严密性",
          maxPoints: 60,
          description: "逻辑严谨无跳步",
          levels: buildDefaultRubricLevels(60),
        },
        {
          criterion: "结论规范与书写",
          maxPoints: 40,
          description: "格式工整",
        },
      ],
      totalPoints: 100,
      usageCount: 5,
      createdAt: "2026-12-28T08:00:00Z",
      updatedAt: "2026-12-28T09:00:00Z",
    };

    mockFetch
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ templates: [sampleTemplate] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ template: sampleTemplate }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ template: { ...sampleTemplate, title: "已更新量规" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ deleted: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ template: sampleTemplate }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const listRes = await listRubricTemplatesApi({
      scope: "school",
      subjectCode: "数学",
      q: "几何",
    });
    expect(listRes.templates).toHaveLength(1);
    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      "/api/teacher/rubric-templates?scope=school&subjectCode=%E6%95%B0%E5%AD%A6&q=%E5%87%A0%E4%BD%95",
    );

    const created = await createRubricTemplateApi({
      title: sampleTemplate.title,
      scope: "school",
      subjectCode: "数学",
      gradeLevel: 8,
      items: sampleTemplate.items,
    });
    expect(created.template.id).toBe("rub_001");
    expect(mockFetch.mock.calls[1]?.[0]).toBe("/api/teacher/rubric-templates");
    expect(mockFetch.mock.calls[1]?.[1]?.method).toBe("POST");

    const updated = await updateRubricTemplateApi("rub_001", { title: "已更新量规" });
    expect(updated.template.title).toBe("已更新量规");
    expect(mockFetch.mock.calls[2]?.[0]).toBe("/api/teacher/rubric-templates/rub_001");
    expect(mockFetch.mock.calls[2]?.[1]?.method).toBe("PUT");

    const deleted = await deleteRubricTemplateApi("rub_001");
    expect(deleted.deleted).toBe(true);
    expect(mockFetch.mock.calls[3]?.[0]).toBe("/api/teacher/rubric-templates/rub_001");
    expect(mockFetch.mock.calls[3]?.[1]?.method).toBe("DELETE");

    const collected = await collectRubricFromAssignmentApi({
      assignmentId: "asg_101",
      title: "期中压轴题量规",
      scope: "personal",
      subjectCode: "数学",
    });
    expect(collected.template.id).toBe("rub_001");
    expect(mockFetch.mock.calls[4]?.[0]).toBe("/api/teacher/rubric-templates/from-assignment");
    expect(mockFetch.mock.calls[4]?.[1]?.method).toBe("POST");
  });

  it("validateRubricItemsClient 对齐后端 NormalizeRubricItems 校验规则并向后兼容扁平量规", () => {
    expect(validateRubricItemsClient([]).ok).toBe(false);
    expect(
      validateRubricItemsClient([{ criterion: "   ", maxPoints: 50, description: "" }]).ok,
    ).toBe(false);
    expect(
      validateRubricItemsClient([{ criterion: "维度一", maxPoints: 0, description: "" }]).ok,
    ).toBe(false);
    expect(
      validateRubricItemsClient([
        {
          criterion: "维度一",
          maxPoints: 50,
          description: "",
          levels: [{ label: " ", points: 50, description: "" }],
        },
      ]).ok,
    ).toBe(false);

    // 扁平量规向后兼容
    const flatRes = validateRubricItemsClient([
      { criterion: "思路完整", maxPoints: 60, description: "逻辑清晰" },
      { criterion: "计算准确", maxPoints: 40, description: "书写规范" },
    ]);
    expect(flatRes.ok).toBe(true);
    if (flatRes.ok) {
      expect(flatRes.totalPoints).toBe(100);
      expect(flatRes.normalized[0]?.levels).toBeUndefined();
    }

    // 多档位最高分自动对齐维度满分
    const multiRes = validateRubricItemsClient([
      {
        criterion: "论据充分",
        maxPoints: 30,
        description: "",
        levels: [
          { label: "优秀", points: 45, description: "论据充分" },
          { label: "合格", points: 25, description: "论据基本完整" },
        ],
      },
    ]);
    expect(multiRes.ok).toBe(true);
    if (multiRes.ok) {
      expect(multiRes.totalPoints).toBe(45);
      expect(multiRes.normalized[0]?.maxPoints).toBe(45);
      expect(templateHasMultiLevels(multiRes.normalized)).toBe(true);
    }
  });

  it("canModifyRubricTemplate 与 hasCustomRubricEdits 权限与覆盖检测准确", () => {
    expect(
      canModifyRubricTemplate({ creatorUserId: "tch_1", scope: "personal" }, "tch_1", "teacher"),
    ).toBe(true);
    expect(
      canModifyRubricTemplate({ creatorUserId: "tch_1", scope: "personal" }, "tch_2", "admin"),
    ).toBe(false);
    expect(
      canModifyRubricTemplate({ creatorUserId: "tch_1", scope: "school" }, "tch_2", "teacher"),
    ).toBe(false);
    expect(
      canModifyRubricTemplate({ creatorUserId: "tch_1", scope: "school" }, "tch_2", "admin"),
    ).toBe(true);
    expect(
      canModifyRubricTemplate({ creatorUserId: "tch_1", scope: "school" }, "tch_1", "teacher"),
    ).toBe(true);

    const base: AssignmentRubricItem[] = [
      { criterion: "维度A", maxPoints: 50, description: "说明" },
    ];
    const cloned = cloneRubricItems(base);
    expect(hasCustomRubricEdits(cloned, base)).toBe(false);
    cloned[0].maxPoints = 60;
    expect(hasCustomRubricEdits(cloned, base)).toBe(true);
  });

  it("TeacherAssignmentsView 完整接入模板库入口、表单导入/存为模板与作业卡片收藏", () => {
    const src = [
      readFileSync(
        resolve(process.cwd(), "src/client/features/teacher/TeacherAssignmentsView.tsx"),
        "utf8",
      ),
      readFileSync(
        resolve(process.cwd(), "src/client/features/teacher/TeacherAssignmentEditorDrawer.tsx"),
        "utf8",
      ),
    ].join("\n");

    expect(src).toContain("open-rubric-template-manager-btn");
    expect(src).toContain("assignment-rubric-import-btn");
    expect(src).toContain("assignment-rubric-save-template-btn");
    expect(src).toContain("assignment-collect-rubric-btn-");
    expect(src).toContain("rubric-import-overwrite-dialog");
    expect(src).toContain("rubric-sync-max-score-btn");
    expect(src).toContain("RubricTemplateManagerSheet");
    expect(src).toContain("RubricItemsEditor");
  });
});
