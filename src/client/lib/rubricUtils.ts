import type {
  AssignmentRubricItem,
  AssignmentRubricLevel,
  GradeReleasePolicy,
  GradeReleaseStatus,
  RubricScoreItem,
} from "../../shared/types";

/**
 * 规范化多档位量规条目，完全兼容历史 3 字段（无 levels）扁平量规。
 */
export function normalizeRubricItems(
  items: AssignmentRubricItem[] | undefined | null,
): AssignmentRubricItem[] {
  if (!Array.isArray(items)) return [];
  const result: AssignmentRubricItem[] = [];
  for (const raw of items) {
    const criterion = (raw.criterion ?? "").trim();
    if (!criterion) continue;
    let maxPoints = Number(raw.maxPoints ?? 0);
    if (!Number.isFinite(maxPoints) || maxPoints < 0) maxPoints = 0;

    let levels: AssignmentRubricLevel[] | undefined;
    if (Array.isArray(raw.levels) && raw.levels.length > 0) {
      const cleanedLevels = raw.levels
        .map((lvl) => ({
          label: (lvl.label ?? "").trim(),
          points: Number.isFinite(Number(lvl.points)) ? Math.max(0, Number(lvl.points)) : 0,
          description: (lvl.description ?? "").trim(),
        }))
        .filter((lvl) => lvl.label.length > 0)
        .sort((a, b) => b.points - a.points);

      if (cleanedLevels.length > 0) {
        levels = cleanedLevels;
        const maxLevelPoints = cleanedLevels[0].points;
        if (maxLevelPoints > maxPoints) {
          maxPoints = maxLevelPoints;
        }
      }
    }

    result.push({
      criterion,
      maxPoints,
      description: (raw.description ?? "").trim(),
      ...(levels ? { levels } : {}),
    });
  }
  return result;
}

/**
 * 计算量规总分。
 */
export function calculateRubricTotalPoints(items: AssignmentRubricItem[] | undefined | null): number {
  if (!Array.isArray(items)) return 0;
  return items.reduce((sum, item) => sum + (Number.isFinite(item.maxPoints) ? item.maxPoints : 0), 0);
}

/**
 * 在教师批改中点击某个多档位量规档位时，更新评分列表并重新计算总分。
 */
export function applyRubricLevelSelection(
  rubric: AssignmentRubricItem[],
  currentScores: RubricScoreItem[],
  criterion: string,
  level: AssignmentRubricLevel,
): { rubricScores: RubricScoreItem[]; totalScore: number } {
  const scoreMap = new Map<string, RubricScoreItem>();
  for (const item of currentScores) {
    scoreMap.set(item.criterion, { ...item });
  }

  const nextScores: RubricScoreItem[] = rubric.map((item) => {
    if (item.criterion === criterion) {
      return {
        criterion: item.criterion,
        score: Math.min(Math.max(0, level.points), item.maxPoints),
        maxPoints: item.maxPoints,
        selectedLevelLabel: level.label,
      };
    }
    const existing = scoreMap.get(item.criterion);
    if (existing) {
      return {
        ...existing,
        maxPoints: item.maxPoints,
      };
    }
    return {
      criterion: item.criterion,
      score: 0,
      maxPoints: item.maxPoints,
    };
  });

  const totalScore = nextScores.reduce((acc, s) => acc + (Number.isFinite(s.score) ? s.score : 0), 0);
  return { rubricScores: nextScores, totalScore };
}

/**
 * 为默认多档位量规生成四档（优秀/良好/合格/待改进）初始档位。
 */
export function buildDefaultRubricLevels(maxPoints: number): AssignmentRubricLevel[] {
  const safeMax = Math.max(1, Math.round(maxPoints));
  return [
    { label: "优秀", points: safeMax, description: "要点完整准确，表达清晰规范" },
    { label: "良好", points: Math.round(safeMax * 0.8), description: "核心要点到位，偶有细节疏漏" },
    { label: "合格", points: Math.round(safeMax * 0.6), description: "基本达成要求，部分内容需补充" },
    { label: "待改进", points: Math.round(safeMax * 0.3), description: "与目标有明显差距，建议订正" },
  ];
}

/**
 * 判断学生/家长视角下是否应隐藏成绩并展示“待发布”状态。
 */
export function isGradePendingReleaseForViewer(item: {
  gradePendingRelease?: boolean;
  gradeReleaseStatus?: GradeReleaseStatus;
  submissionStatus?: string;
}): boolean {
  if (item.gradePendingRelease === true) return true;
  if (item.gradeReleaseStatus === "draft") return true;
  return false;
}

/**
 * 返回放分策略的中文展示标签。
 */
export function getGradeReleasePolicyLabel(policy?: GradeReleasePolicy): string {
  return policy === "manual" ? "手动统一放分" : "批改后立即放分";
}

/**
 * 返回提交版本触发事件的中文标签。
 */
export function getSubmissionVersionEventLabel(triggerEvent: string): string {
  switch (triggerEvent) {
    case "current":
      return "当前版本";
    case "submit":
      return "首次提交归档";
    case "return":
      return "退回订正前归档";
    case "resubmit":
      return "重新提交前归档";
    case "regrade_snapshot":
      return "重评前快照";
    case "manual_snapshot":
      return "手动快照";
    default:
      return "历史版本";
  }
}

/**
 * 过滤可展示的提交版本列表：
 * - 教师端并排对比模式（右侧已展示当前最新版本）下，过滤掉 isCurrent / triggerEvent === "current" 条目，
 *   避免左侧「历史版本」选择器出现当前版本导致“当前版本与自己对比”；
 * - 学生端完整保留所有版本（含当前版本）。
 */
export function filterDisplaySubmissionVersions<
  T extends { isCurrent?: boolean; triggerEvent?: string },
>(versions: T[], mode: "teacher" | "student", hasCurrentCompare: boolean): T[] {
  if (mode === "teacher" && hasCurrentCompare) {
    return versions.filter((v) => v.isCurrent !== true && v.triggerEvent !== "current");
  }
  return versions;
}
