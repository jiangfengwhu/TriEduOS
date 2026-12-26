import { describe, expect, it } from "vitest";
import {
  applyRubricLevelSelection,
  buildDefaultRubricLevels,
  calculateRubricTotalPoints,
  getGradeReleasePolicyLabel,
  getSubmissionVersionEventLabel,
  isGradePendingReleaseForViewer,
  normalizeRubricItems,
} from "../src/client/lib/rubricUtils";
import type { AssignmentRubricItem } from "../src/shared/types";

describe("多档位量规规范化与历史扁平量规向后兼容", () => {
  it("完整保留历史 3 字段扁平量规且不强行注入 levels", () => {
    const legacy: AssignmentRubricItem[] = [
      { criterion: "内容完整性", maxPoints: 40, description: "涵盖全部题目要求" },
      { criterion: "逻辑与规范", maxPoints: 60, description: "推理严谨、书写工整" },
    ];
    const normalized = normalizeRubricItems(legacy);
    expect(normalized).toHaveLength(2);
    expect(normalized[0]).toEqual({
      criterion: "内容完整性",
      maxPoints: 40,
      description: "涵盖全部题目要求",
    });
    expect(normalized[0].levels).toBeUndefined();
    expect(calculateRubricTotalPoints(normalized)).toBe(100);
  });

  it("自动按分值降序排列多档位并同步修正维度满分", () => {
    const raw: AssignmentRubricItem[] = [
      {
        criterion: " 论点与立意 ",
        maxPoints: 15,
        description: "立意明确",
        levels: [
          { label: "合格", points: 12, description: "基本切题" },
          { label: "优秀", points: 20, description: "深刻独到" },
          { label: "   ", points: 5, description: "无效档位" },
          { label: "良好", points: 16, description: "观点清晰" },
        ],
      },
    ];
    const normalized = normalizeRubricItems(raw);
    expect(normalized).toHaveLength(1);
    expect(normalized[0].criterion).toBe("论点与立意");
    expect(normalized[0].maxPoints).toBe(20);
    expect(normalized[0].levels?.map((l) => l.label)).toEqual(["优秀", "良好", "合格"]);
    expect(normalized[0].levels?.map((l) => l.points)).toEqual([20, 16, 12]);
  });

  it("支持点击量规档位自动填充对应分值并汇总总分", () => {
    const rubric: AssignmentRubricItem[] = [
      {
        criterion: "论点",
        maxPoints: 20,
        description: "",
        levels: [
          { label: "优秀", points: 20, description: "" },
          { label: "良好", points: 16, description: "" },
        ],
      },
      {
        criterion: "结构",
        maxPoints: 10,
        description: "",
        levels: [
          { label: "优秀", points: 10, description: "" },
          { label: "合格", points: 6, description: "" },
        ],
      },
    ];

    const step1 = applyRubricLevelSelection(rubric, [], "论点", {
      label: "良好",
      points: 16,
      description: "",
    });
    expect(step1.totalScore).toBe(16);
    expect(step1.rubricScores[0].selectedLevelLabel).toBe("良好");

    const step2 = applyRubricLevelSelection(rubric, step1.rubricScores, "结构", {
      label: "合格",
      points: 6,
      description: "",
    });
    expect(step2.totalScore).toBe(22);
    expect(step2.rubricScores[1].score).toBe(6);
  });

  it("能够为任意满分生成默认四档评分细则", () => {
    const levels = buildDefaultRubricLevels(25);
    expect(levels).toHaveLength(4);
    expect(levels[0].label).toBe("优秀");
    expect(levels[0].points).toBe(25);
    expect(levels[3].points).toBeLessThan(levels[0].points);
  });
});

describe("放分策略与待发布状态展示判断", () => {
  it("草稿未放分或 gradePendingRelease=true 时对学生/家长隐藏成绩", () => {
    expect(isGradePendingReleaseForViewer({ gradePendingRelease: true })).toBe(true);
    expect(isGradePendingReleaseForViewer({ gradeReleaseStatus: "draft" })).toBe(true);
    expect(
      isGradePendingReleaseForViewer({
        gradePendingRelease: false,
        gradeReleaseStatus: "released",
      }),
    ).toBe(false);
    expect(isGradePendingReleaseForViewer({})).toBe(false);
  });

  it("正确返回放分策略与版本触发事件中文标签", () => {
    expect(getGradeReleasePolicyLabel("manual")).toBe("手动统一放分");
    expect(getGradeReleasePolicyLabel("immediate")).toBe("批改后立即放分");
    expect(getGradeReleasePolicyLabel(undefined)).toBe("批改后立即放分");

    expect(getSubmissionVersionEventLabel("return")).toBe("退回订正前归档");
    expect(getSubmissionVersionEventLabel("resubmit")).toBe("重新提交前归档");
    expect(getSubmissionVersionEventLabel("manual_snapshot")).toBe("手动快照");
  });
});
