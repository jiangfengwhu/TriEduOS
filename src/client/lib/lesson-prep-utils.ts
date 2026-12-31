import type {
  LessonPlanPacingChapterItem,
  LessonPlanPacingResponse,
  SchoolClassSummary,
  TextbookSummary,
} from "@shared/types";

export interface PacingMetrics {
  totalChapters: number;
  taughtCount: number;
  readyCount: number;
  plannedCount: number;
}

/**
 * 返回当前教材中所有「可排期」的章节/课时节点：
 * - 若某个 unit 节点存在子章节（parentId === unit.chapterId），它仅作为单元分组标题，不计入课时总数；
 * - 无子章节的 unit 节点（如单层单元目录教材）与全部 section 节点均计入可排期课时。
 */
export function getSchedulablePacingChapters(
  chapters: readonly LessonPlanPacingChapterItem[],
): LessonPlanPacingChapterItem[] {
  const parentIds = new Set<string>();
  for (const ch of chapters) {
    if (ch.parentId) {
      parentIds.add(ch.parentId);
    }
  }
  return chapters.filter((ch) => !(ch.nodeType === "unit" && parentIds.has(ch.chapterId)));
}

/**
 * 统计教学进度表顶部 KPI 所需的已授课、已备课、待安排与总课时分母。
 * 优先按 chapters 明细聚合，确保与下方渲染的课时总数严格一致。
 */
export function computePacingMetrics(
  pacing: Pick<LessonPlanPacingResponse, "summary" | "chapters"> | null | undefined,
): PacingMetrics {
  if (!pacing) {
    return { totalChapters: 0, taughtCount: 0, readyCount: 0, plannedCount: 0 };
  }
  const chapters = pacing.chapters ?? [];
  if (chapters.length === 0) {
    const taughtCount = pacing.summary?.taughtCount ?? 0;
    const readyCount = pacing.summary?.readyCount ?? 0;
    const plannedCount = pacing.summary?.plannedCount ?? 0;
    const fallbackTotal = Math.max(
      pacing.summary?.totalChapters ?? 0,
      taughtCount + readyCount + plannedCount,
    );
    return {
      totalChapters: fallbackTotal,
      taughtCount,
      readyCount,
      plannedCount,
    };
  }

  const schedulable = getSchedulablePacingChapters(chapters);
  let taughtCount = 0;
  let readyCount = 0;
  let plannedCount = 0;
  for (const ch of schedulable) {
    if (ch.pacingStatus === "taught") {
      taughtCount += 1;
    } else if (ch.pacingStatus === "ready") {
      readyCount += 1;
    } else {
      plannedCount += 1;
    }
  }
  return {
    totalChapters: schedulable.length,
    taughtCount,
    readyCount,
    plannedCount,
  };
}

const SUBJECT_CANONICAL_ALIASES: ReadonlyArray<{ canonical: string; aliases: readonly string[] }> = [
  { canonical: "math", aliases: ["math", "mathematics", "数学", "数"] },
  { canonical: "chinese", aliases: ["chinese", "yuwen", "语文"] },
  { canonical: "english", aliases: ["english", "yingyu", "英语", "外语"] },
  { canonical: "physics", aliases: ["physics", "wuli", "物理"] },
  { canonical: "chemistry", aliases: ["chemistry", "huaxue", "化学"] },
  { canonical: "biology", aliases: ["biology", "shengwu", "生物", "生物学"] },
  { canonical: "history", aliases: ["history", "lishi", "历史"] },
  { canonical: "geography", aliases: ["geography", "dili", "地理"] },
  {
    canonical: "politics",
    aliases: ["politics", "morality", "civics", "道德与法治", "思想政治", "政治", "道法"],
  },
  { canonical: "science", aliases: ["science", "kexue", "科学"] },
  { canonical: "art", aliases: ["art", "meishu", "美术", "艺术"] },
  { canonical: "music", aliases: ["music", "yinyue", "音乐"] },
  { canonical: "pe", aliases: ["pe", "sport", "sports", "体育", "体育与健康"] },
  { canonical: "it", aliases: ["it", "info", "cs", "信息技术", "信息科技", "通用技术"] },
];

export function normalizeSubjectKey(raw?: string | null): string {
  const cleaned = (raw ?? "").trim().toLowerCase();
  if (!cleaned) return "";
  for (const entry of SUBJECT_CANONICAL_ALIASES) {
    if (entry.aliases.some((alias) => cleaned === alias || cleaned.includes(alias))) {
      return entry.canonical;
    }
  }
  return cleaned;
}

function textbookMatchesSubject(tb: TextbookSummary, targetKey: string, rawSubject: string): boolean {
  if (!targetKey && !rawSubject) return false;
  const candidates = [tb.subjectZh, tb.subjectCode, tb.subjectEn].filter(Boolean);
  for (const candidate of candidates) {
    const key = normalizeSubjectKey(candidate);
    if (key && targetKey && key === targetKey) return true;
    if (rawSubject && candidate.toLowerCase().includes(rawSubject)) return true;
  }
  if (tb.titleZh) {
    const titleKey = normalizeSubjectKey(tb.titleZh);
    if (titleKey && targetKey && titleKey === targetKey) return true;
    if (rawSubject && tb.titleZh.toLowerCase().includes(rawSubject)) return true;
  }
  return false;
}

function pickBestMatchingTextbook(
  list: readonly TextbookSummary[],
  targetKey: string,
  rawSubject: string,
  gradeLevel?: number | null,
): TextbookSummary | null {
  const matches = list.filter((tb) => textbookMatchesSubject(tb, targetKey, rawSubject));
  if (matches.length === 0) return null;
  if (typeof gradeLevel === "number" && gradeLevel > 0) {
    const gradeMatch = matches.find((tb) => tb.gradeLevel === gradeLevel);
    if (gradeMatch) return gradeMatch;
  }
  return matches[0];
}

/**
 * 按当前授课班级学科智能选择默认教材：
 * 1. 优先在「当前班级已绑定教材」中匹配学科（同年级优先）；
 * 2. 若已绑定教材无学科匹配，再在全部可用教材中匹配学科（同年级优先）；
 * 3. 无匹配时回退至第一本已绑定教材；
 * 4. 最终回退至全部可用教材的第一本。
 */
export function selectDefaultTextbookForClass(params: {
  activeClass: Pick<SchoolClassSummary, "id" | "subject" | "gradeLevel"> | null | undefined;
  availableTextbooks: readonly TextbookSummary[];
  boundTextbookIds?: ReadonlySet<string>;
}): TextbookSummary | null {
  const { activeClass, availableTextbooks, boundTextbookIds } = params;
  if (availableTextbooks.length === 0) return null;

  const boundList =
    boundTextbookIds && boundTextbookIds.size > 0
      ? availableTextbooks.filter((tb) => boundTextbookIds.has(tb.id))
      : [];

  const rawSubject = (activeClass?.subject ?? "").trim().toLowerCase();
  const targetKey = normalizeSubjectKey(activeClass?.subject);
  const gradeLevel = activeClass?.gradeLevel;

  if (targetKey || rawSubject) {
    const boundMatch = pickBestMatchingTextbook(boundList, targetKey, rawSubject, gradeLevel);
    if (boundMatch) return boundMatch;

    const anyMatch = pickBestMatchingTextbook(availableTextbooks, targetKey, rawSubject, gradeLevel);
    if (anyMatch) return anyMatch;
  }

  return boundList[0] ?? availableTextbooks[0] ?? null;
}

export interface PartitionedReaderTextbooks {
  primaryTextbooks: TextbookSummary[];
  otherTextbooks: TextbookSummary[];
}

/**
 * 将同屏对照教材列表拆分为「默认展示（当前班级已绑定教材）」与「折叠收纳的其余可用教材」，
 * 防止一次性平铺上百本全校教材按钮墙将章节目录与正文挤出首屏。
 */
export function partitionReaderTextbooks(params: {
  availableTextbooks: readonly TextbookSummary[];
  boundTextbookIds: ReadonlySet<string>;
  activeTextbookId?: string | null;
  fallbackLimit?: number;
}): PartitionedReaderTextbooks {
  const { availableTextbooks, boundTextbookIds, activeTextbookId, fallbackLimit = 5 } = params;
  if (availableTextbooks.length === 0) {
    return { primaryTextbooks: [], otherTextbooks: [] };
  }

  const primaryIds = new Set<string>();
  const primaryTextbooks: TextbookSummary[] = [];

  for (const tb of availableTextbooks) {
    if (boundTextbookIds.has(tb.id)) {
      primaryIds.add(tb.id);
      primaryTextbooks.push(tb);
    }
  }

  if (primaryTextbooks.length === 0) {
    for (const tb of availableTextbooks.slice(0, fallbackLimit)) {
      primaryIds.add(tb.id);
      primaryTextbooks.push(tb);
    }
  }

  if (activeTextbookId && !primaryIds.has(activeTextbookId)) {
    const activeTb = availableTextbooks.find((tb) => tb.id === activeTextbookId);
    if (activeTb) {
      primaryIds.add(activeTb.id);
      primaryTextbooks.unshift(activeTb);
    }
  }

  const otherTextbooks = availableTextbooks.filter((tb) => !primaryIds.has(tb.id));
  return { primaryTextbooks, otherTextbooks };
}

/**
 * 教案右上角保存状态印章文案：简体中文界面显示「已保存 / 草稿」，英文界面保留「SAVED / DRAFT」。
 */
export function getLessonStatusStampText(isSaved: boolean, locale?: string | null): string {
  const isZh = !locale || locale.toLowerCase().startsWith("zh");
  if (isZh) {
    return isSaved ? "已保存" : "草稿";
  }
  return isSaved ? "SAVED" : "DRAFT";
}
