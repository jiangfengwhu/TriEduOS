import { useEffect, useState } from "react";
import { AlertTriangle, BarChart3, CheckCircle2, Sparkles, X } from "lucide-react";
import { fetchAssignmentQuestionAnalyticsApi } from "../../lib/api";
import { buildQuestionAnalyticsRemediationContext } from "../../lib/remediation-context";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import type {
  AssignmentQuestionAnalyticsResponse,
  Locale,
  QuestionAnalyticsItem,
  RemediationLessonContext,
} from "../../../shared/types";

interface QuestionAnalyticsModalProps {
  open: boolean;
  assignmentId: string | null;
  classId?: string;
  locale: Locale;
  onClose: () => void;
  onCreateRemediationLesson?: (context: RemediationLessonContext) => void;
}

export function QuestionAnalyticsModal({
  open,
  assignmentId,
  classId,
  locale,
  onClose,
  onCreateRemediationLesson,
}: QuestionAnalyticsModalProps) {
  const zh = locale === "zh-CN";
  const isModalOpen = Boolean(open && assignmentId);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [data, setData] = useState<AssignmentQuestionAnalyticsResponse | null>(null);

  useEffect(() => {
    if (!open || !assignmentId) return;
    const controller = new AbortController();
    setLoading(true);
    setErrorMsg(null);
    setData(null);
    fetchAssignmentQuestionAnalyticsApi(assignmentId, controller.signal)
      .then((res) => setData(res))
      .catch((err) => {
        if ((err as Error)?.name !== "AbortError") {
          setErrorMsg(
            (err as Error)?.message || (zh ? "加载逐题分析失败" : "Failed to load question analytics"),
          );
        }
      })
      .finally(() => setLoading(false));
    return () => controller.abort();
  }, [open, assignmentId, zh]);

  // Dialog manages open/closed presence with smooth enter/exit transitions

  const renderRateBadge = (item: QuestionAnalyticsItem) => {
    if (item.scoreRate === null || item.scoreRate === undefined) {
      return (
        <span className="rounded-full bg-[var(--surface-muted)] px-2.5 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
          {zh ? "暂无评分" : "No scores"}
        </span>
      );
    }
    const rate = item.scoreRate;
    const cls =
      rate < 60
        ? "bg-rose-100 text-rose-800"
        : rate < 80
          ? "bg-amber-100 text-amber-800"
          : "bg-emerald-100 text-emerald-800";
    return (
      <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${cls}`}>
        {zh ? `得分率 ${rate.toFixed(1)}%` : `Score Rate ${rate.toFixed(1)}%`}
      </span>
    );
  };

  return (
    <Dialog
      open={isModalOpen}
      onClose={onClose}
      ariaLabel={zh ? "逐题分析与薄弱题诊断" : "Per-Question Analytics"}
      maxWidthClassName="max-w-4xl"
      panelClassName="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] shadow-[var(--shadow-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2"
    >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--surface-border)] bg-[var(--surface-muted)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <BarChart3 className="h-5 w-5 text-[var(--role-soft-ink)]" />
            <div>
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                {zh ? "逐题分析与薄弱题诊断" : "Per-Question Analytics"}
                {data ? ` · ${zh ? data.titleZh : data.titleEn || data.titleZh}` : ""}
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">
                {zh
                  ? "按得分率从低到高排序，快速识别高频错题与最具迷惑性的干扰项"
                  : "Sorted ascending by score rate to surface weakest items and top distractors"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="py-16 text-center text-sm text-[var(--ink-muted)]">
              {zh ? "正在汇总逐题得分率与选项分布..." : "Analyzing question performance..."}
            </div>
          ) : errorMsg ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
              {errorMsg}
            </div>
          ) : !data || data.questions.length === 0 ? (
            <EmptyState
              illustration="assignments"
              title={zh ? "该作业暂无结构化题目可供逐题统计" : "No structured questions available for analytics"}
              description={
                zh
                  ? "支持对包含题目列表（questions）的作业和测验进行逐题得分率与选项分布分析"
                  : "Per-question analytics requires structured assignment questions"
              }
              compact
            />
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 px-4 py-2.5 text-xs text-[var(--ink-secondary)]">
                <div className="flex flex-wrap items-center gap-4">
                  <span>
                    {zh ? "题目总数：" : "Questions: "}
                    <strong className="text-[var(--ink-primary)]">{data.questions.length}</strong>
                  </span>
                  <span>
                    {zh ? "统计提交数：" : "Submissions: "}
                    <strong className="text-[var(--ink-primary)]">{data.totalSubmissions}</strong>
                  </span>
                  <span>
                    {zh ? "作业满分：" : "Max Score: "}
                    <strong className="text-[var(--ink-primary)]">{data.maxScore}</strong>
                  </span>
                </div>
                {onCreateRemediationLesson && (
                  <button
                    type="button"
                    onClick={() => {
                      onCreateRemediationLesson(
                        buildQuestionAnalyticsRemediationContext(data, undefined, classId),
                      );
                      onClose();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    {zh ? "一键发起补救教案" : "Create Remediation Lesson"}
                  </button>
                )}
              </div>

              {data.questions.map((q) => (
                <div
                  key={q.questionId}
                  className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 shadow-2xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="rounded bg-[var(--surface-muted)] px-2 py-0.5 font-semibold text-[var(--ink-secondary)]">
                          {zh ? `第 ${q.index} 题` : `Q${q.index}`}
                        </span>
                        <span className="text-[var(--ink-muted)]">
                          {zh ? `满分 ${q.maxPoints} 分` : `${q.maxPoints} pts`}
                        </span>
                        <span className="text-[var(--ink-muted)]">
                          {zh
                            ? `已作答 ${q.answeredCount}/${q.totalSubmissions}`
                            : `Answered ${q.answeredCount}/${q.totalSubmissions}`}
                        </span>
                        {q.averageScore !== null && (
                          <span className="text-[var(--ink-secondary)] font-medium">
                            {zh ? `均分 ${q.averageScore}` : `Avg ${q.averageScore}`}
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-sm font-medium text-[var(--ink-primary)] whitespace-pre-wrap">
                        {q.prompt}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1.5">
                      {renderRateBadge(q)}
                      {q.mostConfusingDistractor && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 ring-1 ring-rose-200">
                          <AlertTriangle className="h-3 w-3" />
                          {zh
                            ? `最高干扰项：${q.mostConfusingDistractor}`
                            : `Top Distractor: ${q.mostConfusingDistractor}`}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Objective option distribution */}
                  {q.optionDistribution && q.optionDistribution.length > 0 && (
                    <div className="mt-3 space-y-1.5 rounded-lg bg-[var(--surface-muted)] p-3">
                      <div className="text-[11px] font-medium text-[var(--ink-muted)]">
                        {zh ? "选项分布" : "Option Distribution"}
                        {q.answerKey ? (
                          <span className="ml-2 text-emerald-700">
                            ({zh ? `正确答案：${q.answerKey}` : `Key: ${q.answerKey}`})
                          </span>
                        ) : null}
                      </div>
                      {q.optionDistribution.map((opt) => (
                        <div key={opt.option} className="flex items-center gap-2.5 text-xs">
                          <div className="flex w-16 items-center gap-1 font-medium text-[var(--ink-secondary)]">
                            <span>{opt.option}</span>
                            {opt.isCorrect && (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                            )}
                          </div>
                          <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-[var(--surface-hover)]">
                            <div
                              className={`h-full rounded-full transition-[width] ${
                                opt.isCorrect
                                  ? "bg-emerald-500"
                                  : opt.isDistractor
                                    ? "bg-rose-500"
                                    : "bg-[var(--role-primary)]/80"
                              }`}
                              style={{ width: `${Math.min(100, Math.max(0, opt.percent))}%` }}
                            />
                          </div>
                          <div className="w-24 text-right text-[11px] text-[var(--ink-secondary)] tabular-nums">
                            {opt.count} {zh ? "人" : ""} ({opt.percent.toFixed(1)}%)
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Subjective error summary */}
                  {q.subjectiveErrorSummary && q.subjectiveErrorSummary.length > 0 && (
                    <div className="mt-3 rounded-lg border border-amber-200/80 bg-amber-50/50 p-3">
                      <div className="text-[11px] font-semibold text-amber-900">
                        {zh ? "主观题低分共性问题摘要" : "Subjective Common Error Summary"}
                      </div>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-amber-800">
                        {q.subjectiveErrorSummary.map((line, idx) => (
                          <li key={idx}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {onCreateRemediationLesson && q.scoreRate !== null && q.scoreRate < 70 && (
                    <div className="mt-3 flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          onCreateRemediationLesson(
                            buildQuestionAnalyticsRemediationContext(data, q, classId),
                          );
                          onClose();
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                      >
                        <Sparkles className="h-3 w-3" />
                        {zh ? "针对本题生成补救教案" : "Remediate this question"}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
    </Dialog>
  );
}
