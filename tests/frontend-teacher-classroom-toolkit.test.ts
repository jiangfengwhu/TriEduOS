import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BehaviorRule } from "../src/shared/types";
import {
  createBehaviorRule,
  deleteBehaviorRule,
  listBehaviorRules,
} from "../src/client/lib/api";
import {
  buildBehaviorAwardPayload,
  formatBehaviorDelta,
  resolveActiveBehaviorRule,
  shuffleIntoClassroomGroups,
} from "../src/client/features/teacher/TeacherClassroomToolkit";

function makeRule(overrides: Partial<BehaviorRule>): BehaviorRule {
  return {
    id: overrides.id ?? "cbr_1",
    schoolId: overrides.schoolId ?? "sch_1",
    classId: overrides.classId === undefined ? "cls_8a" : overrides.classId,
    labelZh: overrides.labelZh ?? "高效协作",
    labelEn: overrides.labelEn ?? "Great Teamwork",
    category: overrides.category ?? "positive",
    defaultDelta: overrides.defaultDelta ?? 3,
    icon: overrides.icon ?? "sparkles",
    isActive: overrides.isActive ?? true,
    createdBy: overrides.createdBy ?? "usr_teacher_1",
    createdAt: overrides.createdAt ?? "2026-12-28T00:00:00Z",
    updatedAt: overrides.updatedAt ?? "2026-12-28T00:00:00Z",
  };
}

describe("TeacherClassroomToolkit — 行为规则 API 封装", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("listBehaviorRules / createBehaviorRule / deleteBehaviorRule 正确对接后端 REST 契约", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    const rule = makeRule({ id: "cbr_custom_1", labelZh: "高效协作", defaultDelta: 3 });

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ rules: [rule] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const listRes = await listBehaviorRules("cls_8a");
    expect(listRes.rules).toHaveLength(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/classes/cls_8a/behavior/rules");

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ rule }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const createRes = await createBehaviorRule("cls_8a", {
      labelZh: "高效协作",
      labelEn: "高效协作",
      category: "positive",
      defaultDelta: 3,
      scope: "class",
    });
    expect(createRes.rule.id).toBe("cbr_custom_1");
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/classes/cls_8a/behavior/rules");
    expect(fetchMock.mock.calls[1]?.[1]?.method).toBe("POST");
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      labelZh: "高效协作",
      labelEn: "高效协作",
      category: "positive",
      defaultDelta: 3,
      scope: "class",
    });

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ deleted: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const delRes = await deleteBehaviorRule("cls_8a", "cbr_custom_1");
    expect(delRes.deleted).toBe(true);
    expect(fetchMock.mock.calls[2]?.[0]).toBe("/api/classes/cls_8a/behavior/rules/cbr_custom_1");
    expect(fetchMock.mock.calls[2]?.[1]?.method).toBe("DELETE");
  });
});

describe("TeacherClassroomToolkit — 多维行为规则与批量赋分纯逻辑", () => {
  it("formatBehaviorDelta 正确渲染带正负号的分值字符串", () => {
    expect(formatBehaviorDelta(3)).toBe("+3");
    expect(formatBehaviorDelta(1)).toBe("+1");
    expect(formatBehaviorDelta(-1)).toBe("-1");
    expect(formatBehaviorDelta(-5)).toBe("-5");
    expect(formatBehaviorDelta(0)).toBe("0");
  });

  it("resolveActiveBehaviorRule 优先命中已选规则，其次按分类回退，空规则返回 null", () => {
    const rules = [
      makeRule({ id: "r_pos_1", category: "positive", labelZh: "积极发言", defaultDelta: 2 }),
      makeRule({ id: "r_neg_1", category: "needs_work", labelZh: "专注待提升", defaultDelta: -1 }),
    ];

    expect(resolveActiveBehaviorRule(rules, "r_neg_1", "positive")?.id).toBe("r_neg_1");
    expect(resolveActiveBehaviorRule(rules, null, "needs_work")?.id).toBe("r_neg_1");
    expect(resolveActiveBehaviorRule(rules, "r_deleted", "positive")?.id).toBe("r_pos_1");
    expect(resolveActiveBehaviorRule([], null, "positive")).toBeNull();
  });

  it("buildBehaviorAwardPayload 透传所选多维规则与多人 studentUserIds，并在空规则时安全降级", () => {
    const needsWorkRule = makeRule({
      id: "r_neg_focus",
      category: "needs_work",
      labelZh: "专注待提升",
      labelEn: "Needs Focus",
      defaultDelta: -1,
    });

    const batchPayload = buildBehaviorAwardPayload({
      studentUserIds: ["stu_1", "stu_2", "stu_3"],
      activeRule: needsWorkRule,
      fallbackLabelZh: "默认标签",
      fallbackCategory: "positive",
    });
    expect(batchPayload).toEqual({
      studentUserIds: ["stu_1", "stu_2", "stu_3"],
      ruleId: "r_neg_focus",
      labelZh: "专注待提升",
      labelEn: "Needs Focus",
      category: "needs_work",
      delta: -1,
      comment: "专注待提升",
    });

    const emptyPositiveFallback = buildBehaviorAwardPayload({
      studentUserIds: ["stu_1"],
      activeRule: null,
      fallbackLabelZh: "课堂思维闪光点",
      fallbackCategory: "positive",
    });
    expect(emptyPositiveFallback).toEqual({
      studentUserIds: ["stu_1"],
      labelZh: "课堂思维闪光点",
      category: "positive",
      delta: 1,
      comment: "课堂思维闪光点",
    });

    const emptyNeedsWorkFallback = buildBehaviorAwardPayload({
      studentUserIds: ["stu_2"],
      activeRule: null,
      fallbackLabelZh: "课堂待改进提醒",
      fallbackCategory: "needs_work",
    });
    expect(emptyNeedsWorkFallback).toEqual({
      studentUserIds: ["stu_2"],
      labelZh: "课堂待改进提醒",
      category: "needs_work",
      delta: -1,
      comment: "课堂待改进提醒",
    });
  });

  it("shuffleIntoClassroomGroups 保留学生 { id, name } 结构并均匀分配至各探究小组", () => {
    const roster = [
      { id: "stu_1", name: "林晓宇" },
      { id: "stu_2", name: "陈思涵" },
      { id: "stu_3", name: "周子昂" },
      { id: "stu_4", name: "王语桐" },
      { id: "stu_5", name: "李明轩" },
    ];
    const groups = shuffleIntoClassroomGroups(roster, 2, () => 0.42);
    expect(groups).toHaveLength(2);
    expect(groups[0].length + groups[1].length).toBe(5);
    const flattenedIds = groups.flat().map((m) => m.id).sort();
    expect(flattenedIds).toEqual(["stu_1", "stu_2", "stu_3", "stu_4", "stu_5"]);
    expect(shuffleIntoClassroomGroups([], 3)).toEqual([]);
  });

  it("源码护栏：移除硬编码 rules?.[0]，使用 rules=\"none\"、tabular-nums 与 guardWrite 保护", () => {
    const src = readFileSync(
      resolve(__dirname, "../src/client/features/teacher/TeacherClassroomToolkit.tsx"),
      "utf8",
    );
    expect(src).not.toContain("behaviorSummary?.rules?.[0]");
    expect(src).toContain('rules="none"');
    expect(src).toContain("tabular-nums");
    expect(src).toContain("toolkit-manage-rules-toggle");
    expect(src).toContain("toolkit-rules-manager");
    expect(src).toContain("toolkit-award-whole-class-btn");
    expect(src).toContain("toolkit-group-award-btn-");
    expect(src).toContain("createBehaviorRule");
    expect(src).toContain("deleteBehaviorRule");
  });
});
