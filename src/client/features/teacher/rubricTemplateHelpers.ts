import type {
  AssignmentRubricItem,
  AssignmentRubricLevel,
  RubricTemplateItem,
  TeacherCommentTemplate,
} from "@shared/types";

export const DEFAULT_FALLBACK_COMMENTS: readonly string[] = [
  "解题思路清晰，步骤规范工整，继续保持！",
  "配方法符号变换处有小疏漏，已标出，请订正。",
  "结论正确，建议补充关键辅助线说明。",
];

export const COMMENT_CATEGORY_PRESETS: readonly string[] = [
  "鼓励肯定",
  "错因提醒",
  "书写规范",
  "审题指导",
  "general",
];

export const RUBRIC_SUBJECT_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "general", label: "通用学科" },
  { value: "语文", label: "语文" },
  { value: "数学", label: "数学" },
  { value: "英语", label: "英语" },
  { value: "物理", label: "物理" },
  { value: "化学", label: "化学" },
  { value: "生物", label: "生物" },
  { value: "历史", label: "历史" },
  { value: "地理", label: "地理" },
  { value: "道德与法治", label: "道德与法治" },
  { value: "科学", label: "科学" },
];

export function cloneRubricItems(items: AssignmentRubricItem[]): AssignmentRubricItem[] {
  return items.map((item) => ({
    criterion: item.criterion,
    maxPoints: Number(item.maxPoints) || 0,
    description: item.description ?? "",
    ...(Array.isArray(item.levels) && item.levels.length > 0
      ? {
          levels: item.levels.map((lvl) => ({
            label: lvl.label,
            points: Number(lvl.points) || 0,
            description: lvl.description ?? "",
          })),
        }
      : {}),
  }));
}

export function buildDefaultRubricLevels(maxPoints: number): AssignmentRubricLevel[] {
  const safeMax = Math.max(1, Number(maxPoints) || 20);
  const round1 = (n: number) => Math.round(n * 10) / 10;
  return [
    { label: "优秀", points: safeMax, description: "思路完整严密，表达规范准确，无明显疏漏" },
    { label: "良好", points: round1(safeMax * 0.8), description: "核心要点到位，细节略有不足" },
    { label: "合格", points: round1(safeMax * 0.6), description: "基本达成要求，步骤或论据不够充分" },
    { label: "待改进", points: round1(safeMax * 0.3), description: "存在明显偏差或遗漏，需针对性订正" },
  ];
}

/**
 * 与后端 CanModifyRubricTemplate 权限逻辑保持一致：
 * - 个人模板仅创建者本人可编辑删除；
 * - 校本共享模板仅创建者本人或学校管理员可编辑删除。
 */
export function canModifyRubricTemplate(
  template: Pick<RubricTemplateItem, "creatorUserId" | "scope">,
  currentUserId?: string,
  currentUserRole?: string,
): boolean {
  const uid = (currentUserId ?? "").trim();
  const isCreator = Boolean(uid) && uid === template.creatorUserId;
  if (template.scope === "school") {
    return currentUserRole === "admin" || isCreator;
  }
  return isCreator;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export type RubricValidationResult =
  | { ok: true; totalPoints: number; normalized: AssignmentRubricItem[] }
  | { ok: false; error: string };

/**
 * 与后端 NormalizeRubricItems 校验规则保持一致，向后兼容扁平量规。
 */
export function validateRubricItemsClient(items: AssignmentRubricItem[]): RubricValidationResult {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: "量规模板至少需要包含 1 个评分维度" };
  }

  const normalized: AssignmentRubricItem[] = [];
  let total = 0;

  for (let idx = 0; idx < items.length; idx += 1) {
    const item = items[idx];
    const crit = (item.criterion ?? "").trim();
    if (!crit) {
      return { ok: false, error: `第 ${idx + 1} 条量规维度名称不能为空` };
    }
    let maxPts = Number(item.maxPoints);
    if (!Number.isFinite(maxPts) || maxPts < 0) {
      return { ok: false, error: `量规「${crit}」满分值不合法` };
    }

    let normLevels: AssignmentRubricLevel[] | undefined;
    if (Array.isArray(item.levels) && item.levels.length > 0) {
      normLevels = [];
      let highestLevelPts = 0;
      for (let lIdx = 0; lIdx < item.levels.length; lIdx += 1) {
        const lvl = item.levels[lIdx];
        const label = (lvl.label ?? "").trim();
        if (!label) {
          return { ok: false, error: `量规「${crit}」第 ${lIdx + 1} 档位名称不能为空` };
        }
        const pts = Number(lvl.points);
        if (!Number.isFinite(pts) || pts < 0) {
          return { ok: false, error: `量规「${crit}」档位「${label}」分值不合法` };
        }
        if (pts > highestLevelPts) {
          highestLevelPts = pts;
        }
        normLevels.push({
          label,
          points: round2(pts),
          description: (lvl.description ?? "").trim(),
        });
      }
      if ((maxPts <= 0 && highestLevelPts > 0) || highestLevelPts > maxPts) {
        maxPts = highestLevelPts;
      }
    }

    if (maxPts <= 0) {
      return { ok: false, error: `量规「${crit}」满分值必须大于 0` };
    }
    maxPts = round2(maxPts);
    total += maxPts;
    normalized.push({
      criterion: crit,
      maxPoints: maxPts,
      description: (item.description ?? "").trim(),
      ...(normLevels && normLevels.length > 0 ? { levels: normLevels } : {}),
    });
  }

  return {
    ok: true,
    totalPoints: Math.round(total),
    normalized,
  };
}

function serializeRubricForComparison(items: AssignmentRubricItem[]): string {
  return JSON.stringify(
    items.map((item) => ({
      criterion: (item.criterion ?? "").trim(),
      maxPoints: Number(item.maxPoints) || 0,
      description: (item.description ?? "").trim(),
      levels: (item.levels ?? []).map((lvl) => ({
        label: (lvl.label ?? "").trim(),
        points: Number(lvl.points) || 0,
        description: (lvl.description ?? "").trim(),
      })),
    })),
  );
}

export function hasCustomRubricEdits(
  current: AssignmentRubricItem[],
  baseline: AssignmentRubricItem[],
): boolean {
  return serializeRubricForComparison(current) !== serializeRubricForComparison(baseline);
}

export function templateHasMultiLevels(items: AssignmentRubricItem[]): boolean {
  return items.some((item) => Array.isArray(item.levels) && item.levels.length > 0);
}

/**
 * 与后端 ListCommentTemplates 排序规则保持一致：
 * is_pinned DESC, usage_count DESC, updated_at DESC
 */
export function sortCommentTemplates(
  templates: TeacherCommentTemplate[],
): TeacherCommentTemplate[] {
  return [...templates].sort((a, b) => {
    const pinDiff = Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned));
    if (pinDiff !== 0) return pinDiff;
    const usageDiff = (b.usageCount ?? 0) - (a.usageCount ?? 0);
    if (usageDiff !== 0) return usageDiff;
    return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
  });
}

export function filterCommentTemplates(
  templates: TeacherCommentTemplate[],
  query: string,
  category: string,
): TeacherCommentTemplate[] {
  const q = query.trim().toLowerCase();
  const cat = category.trim();
  return templates.filter((item) => {
    if (cat && cat !== "all" && item.category !== cat) {
      return false;
    }
    if (!q) return true;
    return (
      item.content.toLowerCase().includes(q) ||
      (item.category ?? "").toLowerCase().includes(q)
    );
  });
}

export function formatCommentCategoryLabel(category: string): string {
  if (!category || category === "general") return "通用";
  return category;
}
