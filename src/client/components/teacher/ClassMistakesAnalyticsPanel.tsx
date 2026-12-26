import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  ClipboardList,
  RefreshCw,
  Sparkles,
  Users,
} from "lucide-react";
import { fetchClassMistakesAnalyticsApi } from "../../lib/api";
import { buildClassMistakesAssignmentDraft } from "../../lib/remediation-context";
import { isAbortError } from "../../lib/useAsyncResource";
import { EmptyState } from "../ui/EmptyState";
import type {
  ClassFrequentMistakeItem,
  ClassMistakesAnalyticsResponse,
  LessonPlanToAssignmentDraft,
  Locale,
  RemediationLessonContext,
} from "../../../shared/types";

interface ClassMistakesAnalyticsPanelProps {
  classId: string;
  locale: Locale;
  onCreateRemediationLesson?: (context: RemediationLessonContext) => void;
  onCreateRemediationAssignment?: (draft: LessonPlanToAssignmentDraft) => void;
}

type TimeWindowOption = 7 | 30 | 0;

export function ClassMistakesAnalyticsPanel({
  classId,
  locale,
  onCreateRemediationLesson,
  onCreateRemediationAssignment,
}: ClassMistakesAnalyticsPanelProps) {
  const zh = locale === "zh-CN";
  const [days, setDays] = useState<TimeWindowOption>(30);
  const [audience, setAudience] = useState<"class" | "unmastered">("class");
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [data, setData] = useState<ClassMistakesAnalyticsResponse | null>(null);

  const loadAnalytics = useCallback(
    async (signal?: AbortSignal) => {
      if (!classId) {
        setData(null);
        return;
      }
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await fetchClassMistakesAnalyticsApi(
          classId,
          { days: days > 0 ? days : undefined, limit: 12 },
          signal,
        );
        if (!signal?.aborted) {
          setData(res);
        }
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setErrorMsg(
          (err as Error)?.message ||
            (zh ? "加载全班高频错题聚合数据失败" : "Failed to load class mistakes analytics"),
        );
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [classId, days, zh],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAnalytics(controller.signal);
    return () => controller.abort();
  }, [loadAnalytics]);

  const topMistakes = useMemo(() => data?.frequentMistakes ?? [], [data]);
  const weakNodes = useMemo(() => data?.weakNodes ?? [], [data]);
  const knowledgeGroups = useMemo(() => data?.knowledgeGroups ?? [], [data]);

  const handleLaunchRemediationLesson = (
    mistakes: ClassFrequentMistakeItem[],
    customTopic?: string,
    customKp?: string,
    tbId?: string | null,
    chId?: string | null,
  ) => {
    if (!onCreateRemediationLesson || !data) return;
    const picked = mistakes.slice(0, 5);
    const kpSet = new Set<string>();
    if (customKp) kpSet.add(customKp);
    for (const m of picked) {
      if (m.knowledgePoint) kpSet.add(m.knowledgePoint);
    }
    for (const n of weakNodes.slice(0, 3)) {
      const label = zh ? n.nameZh : n.nameEn || n.nameZh;
      if (label) kpSet.add(label);
    }
    const resolvedTextbookId = tbId ?? picked.find((m) => m.textbookId)?.textbookId ?? null;
    const resolvedChapterId = chId ?? picked.find((m) => m.chapterId)?.chapterId ?? null;
    const classLabel = zh
      ? data.className || data.classNameEn
      : data.classNameEn || data.className;

    onCreateRemediationLesson({
      topic:
        customTopic ||
        (zh ? `${classLabel} 高频错题讲评与补强` : `${classLabel} High-Frequency Mistake Review`),
      classId: data.classId,
      textbookId: resolvedTextbookId,
      chapterId: resolvedChapterId,
      subject: data.classSubject || picked[0]?.subject || undefined,
      sourceLabel: zh ? `${classLabel} 全班高频错题聚合` : `${classLabel} Class Mistakes Analytics`,
      knowledgePoints: Array.from(kpSet),
      frequentMistakes: picked.map((m) => ({
        id: m.id,
        knowledgePoint: m.knowledgePoint,
        prompt: m.questionText,
        errorReasons: m.errorReasons,
        studentCount: m.studentCount,
        mistakeCount: m.mistakeCount,
      })),
    });
  };

  const handleGenerateReviewAssignment = (
    mistakes: ClassFrequentMistakeItem[],
    titlePrefix?: string,
  ) => {
    if (!onCreateRemediationAssignment || !data || mistakes.length === 0) return;
    const draft = buildClassMistakesAssignmentDraft({
      analytics: data,
      mistakes,
      audience,
      locale,
      titlePrefix,
    });
    onCreateRemediationAssignment(draft);
  };

  if (!classId) return null;

  return (
    <section
      aria-label={zh ? "全班高频错题聚合与薄弱点" : "Class High-Frequency Mistakes"}
      className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 sm:p-5"
    >
      {/* 顶部标题与操作栏 */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--surface-border)] pb-3.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-amber-600" />
            <h3 className="text-sm font-bold text-[var(--ink-primary)]">
              {zh ? "全班高频错题聚合与薄弱知识点" : "Class Mistake Analytics & Weak Points"}
            </h3>
          </div>
          <p className="mt-1 text-xs text-[var(--ink-muted)]">
            {zh
              ? "自动汇总全班未掌握与复习中错题，支持一键生成补救教案或全班错题讲评卷"
              : "Aggregates unmastered class mistakes for 1-click remediation lessons and review assignments"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* 时间窗口筛选 */}
          <div className="inline-flex rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-0.5 text-xs">
            {(
              [
                { value: 7 as TimeWindowOption, zh: "近7天", en: "7d" },
                { value: 30 as TimeWindowOption, zh: "近30天", en: "30d" },
                { value: 0 as TimeWindowOption, zh: "全部", en: "All" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setDays(opt.value)}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                  days === opt.value
                    ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-2xs"
                    : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                }`}
              >
                {zh ? opt.zh : opt.en}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadAnalytics()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>{zh ? "刷新" : "Refresh"}</span>
          </button>
        </div>
      </div>

      {/* 主体内容 */}
      {loading && !data ? (
        <div className="py-10 text-center text-xs text-[var(--ink-muted)]">
          {zh ? "正在聚合全班错题与薄弱知识点..." : "Aggregating class mistakes and weak points..."}
        </div>
      ) : errorMsg ? (
        <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
          {errorMsg}
        </div>
      ) : !data || (topMistakes.length === 0 && weakNodes.length === 0 && knowledgeGroups.length === 0) ? (
        <div className="mt-3">
          <EmptyState
            illustration="assignments"
            title={zh ? "当前时间窗口内暂无未掌握高频错题" : "No unmastered class mistakes in this window"}
            description={
              zh
                ? "学生错题本与作业批改产生的未掌握错题会自动汇总至此处，帮助快速备课与出讲评卷"
                : "Unmastered mistakes from grading and student notebooks will automatically appear here"
            }
            compact
          />
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          {/* 汇总指标 + 一键闭环操作栏 */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--ink-secondary)]">
              <span>
                {zh ? "未掌握错题：" : "Unmastered: "}
                <strong className="text-[var(--ink-primary)] tabular-nums">
                  {data.totalUnmasteredMistakes}
                </strong>
              </span>
              <span>
                {zh ? "涉及学生：" : "Affected Students: "}
                <strong className="text-[var(--ink-primary)] tabular-nums">
                  {data.affectedStudents}/{data.totalStudents}
                </strong>
              </span>
              <span>
                {zh ? "薄弱知识点：" : "Weak Points: "}
                <strong className="text-[var(--ink-primary)] tabular-nums">
                  {weakNodes.length || knowledgeGroups.length}
                </strong>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {onCreateRemediationAssignment && topMistakes.length > 0 && (
                <>
                  <div className="inline-flex items-center rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setAudience("class")}
                      className={`rounded-md px-2 py-1 font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                        audience === "class"
                          ? "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                          : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {zh ? "面向全班" : "Whole Class"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAudience("unmastered")}
                      className={`rounded-md px-2 py-1 font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                        audience === "unmastered"
                          ? "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                          : "text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {zh ? "未掌握学生" : "Unmastered Only"}
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleGenerateReviewAssignment(topMistakes)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--role-soft-ink)] hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    <ClipboardList className="h-3.5 w-3.5" />
                    <span>{zh ? "一键生成讲评卷" : "Generate Review Quiz"}</span>
                  </button>
                </>
              )}
              {onCreateRemediationLesson && (
                <button
                  type="button"
                  onClick={() => handleLaunchRemediationLesson(topMistakes)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{zh ? "一键发起补救教案" : "Prep Remediation Lesson"}</span>
                </button>
              )}
            </div>
          </div>

          {/* 班级薄弱知识点掌握度条形卡片 */}
          {weakNodes.length > 0 && (
            <div>
              <h4 className="mb-2 text-xs font-semibold text-[var(--ink-secondary)]">
                {zh ? "班级平均掌握度偏低知识点" : "Lowest Average Mastery Knowledge Points"}
              </h4>
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {weakNodes.slice(0, 6).map((node) => {
                  const pct = Math.max(0, Math.min(100, node.avgPKnow));
                  const barTone =
                    pct < 50
                      ? "bg-rose-400"
                      : pct < 70
                        ? "bg-amber-400"
                        : "bg-emerald-500";
                  return (
                    <div
                      key={node.nodeId}
                      className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold text-[var(--ink-primary)]">
                          {zh ? node.nameZh : node.nameEn || node.nameZh}
                        </span>
                        <span className="shrink-0 font-semibold text-[var(--ink-secondary)] tabular-nums">
                          {pct.toFixed(0)}%
                        </span>
                      </div>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
                        <div className={`h-full rounded-full ${barTone}`} style={{ width: `${pct}%` }} />
                      </div>
                      <div className="mt-1.5 flex items-center justify-between text-[11px] text-[var(--ink-muted)]">
                        <span>
                          {zh ? `待巩固 ${node.weakStudentCount} 人` : `${node.weakStudentCount} need review`}
                        </span>
                        <span>
                          {zh ? `共评测 ${node.studentCount} 人` : `${node.studentCount} tracked`}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 高频典型错题卡片列表 */}
          {topMistakes.length > 0 && (
            <div>
              <h4 className="mb-2 text-xs font-semibold text-[var(--ink-secondary)]">
                {zh ? "全班高频典型错题（按未掌握人数排序）" : "Top High-Frequency Class Mistakes"}
              </h4>
              <div className="grid gap-3 md:grid-cols-2">
                {topMistakes.slice(0, 6).map((item) => {
                  const chapterLabel = zh
                    ? item.chapterTitleZh || item.textbookTitleZh
                    : item.chapterTitleEn || item.textbookTitleEn || item.chapterTitleZh;
                  return (
                    <div
                      key={item.id}
                      className="flex flex-col justify-between rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3.5 text-xs"
                    >
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="rounded-md bg-[var(--role-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--role-soft-ink)]">
                            {item.knowledgePoint}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 tabular-nums">
                            <Users className="h-3 w-3" />
                            {zh
                              ? `${item.studentCount} 人未掌握 (${item.studentRatio}%)`
                              : `${item.studentCount} students (${item.studentRatio}%)`}
                          </span>
                        </div>
                        {chapterLabel && (
                          <p className="mt-1.5 text-[11px] text-[var(--ink-muted)]">
                            {zh ? `关联教材章节：${chapterLabel}` : `Chapter: ${chapterLabel}`}
                          </p>
                        )}
                        <p className="mt-2 whitespace-pre-wrap text-xs font-medium leading-relaxed text-[var(--ink-primary)]">
                          {item.questionText}
                        </p>
                        {item.errorReasons.length > 0 && (
                          <p className="mt-2 rounded-lg bg-[var(--surface-muted)] px-2.5 py-1.5 text-[11px] text-[var(--ink-secondary)]">
                            <span className="font-semibold">
                              {zh ? "常见错因：" : "Common error: "}
                            </span>
                            {item.errorReasons.join("；")}
                          </p>
                        )}
                      </div>

                      <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-[var(--surface-border)] pt-2.5">
                        {onCreateRemediationAssignment && (
                          <button
                            type="button"
                            onClick={() =>
                              handleGenerateReviewAssignment([item], item.knowledgePoint)
                            }
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            <ClipboardList className="h-3 w-3" />
                            <span>{zh ? "加入讲评卷" : "Assign Review"}</span>
                          </button>
                        )}
                        {onCreateRemediationLesson && (
                          <button
                            type="button"
                            onClick={() =>
                              handleLaunchRemediationLesson(
                                [item],
                                zh
                                  ? `${item.knowledgePoint} 专项错题讲评`
                                  : `${item.knowledgePoint} Mistake Remediation`,
                                item.knowledgePoint,
                                item.textbookId,
                                item.chapterId,
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                          >
                            <BookOpen className="h-3 w-3" />
                            <span>{zh ? "补救教案" : "Remediation"}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
