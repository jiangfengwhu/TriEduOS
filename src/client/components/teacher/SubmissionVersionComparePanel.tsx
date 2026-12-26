import React, { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Clock, FileText, GitCompare, History } from "lucide-react";
import type { RubricScoreItem, SubmissionVersionItem } from "../../../shared/types";
import { listSubmissionVersions } from "../../lib/api";
import {
  filterDisplaySubmissionVersions,
  getSubmissionVersionEventLabel,
} from "../../lib/rubricUtils";

interface CurrentSubmissionSnapshot {
  content: string;
  attachmentKey?: string | null;
  score: number | null;
  feedback: string | null;
  submittedAt: string | null;
  rubricScores?: RubricScoreItem[];
  revisionCount?: number;
  gradeReleaseStatus?: string;
}

interface SubmissionVersionComparePanelProps {
  submissionId: string;
  versionCount?: number;
  maxScore: number;
  mode: "teacher" | "student";
  current?: CurrentSubmissionSnapshot;
}

function formatTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const SubmissionVersionComparePanel: React.FC<SubmissionVersionComparePanelProps> = ({
  submissionId,
  versionCount = 0,
  maxScore,
  mode,
  current,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [versions, setVersions] = useState<SubmissionVersionItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null);

  const hasCurrentCompare = mode === "teacher" && Boolean(current);

  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    listSubmissionVersions(submissionId)
      .then((res) => {
        if (cancelled) return;
        const list = res.versions ?? [];
        setVersions(list);
        setLoaded(true);
        const filtered = filterDisplaySubmissionVersions(list, mode, hasCurrentCompare);
        if (filtered.length > 0) {
          setSelectedVersionId((prev) =>
            prev && filtered.some((v) => v.id === prev) ? prev : filtered[0].id,
          );
        } else {
          setSelectedVersionId(null);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "加载提交版本历史失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, submissionId, mode, hasCurrentCompare]);

  const displayVersions = filterDisplaySubmissionVersions(versions, mode, hasCurrentCompare);
  const effectiveCount = loaded ? displayVersions.length : versionCount;
  const selectedVersion =
    displayVersions.find((v) => v.id === selectedVersionId) ?? displayVersions[0] ?? null;

  return (
    <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
        data-testid="submission-version-toggle"
      >
        <span className="inline-flex items-center gap-1.5">
          {mode === "teacher" ? (
            <GitCompare className="h-3.5 w-3.5 text-[var(--role-primary)]" />
          ) : (
            <History className="h-3.5 w-3.5 text-[var(--role-primary)]" />
          )}
          <span>
            {mode === "teacher" ? "历史提交版本与前后对比" : "我的历史提交版本记录"}
          </span>
          {effectiveCount > 0 && (
            <span className="rounded-full bg-[var(--role-soft)] px-1.5 py-0.5 text-[10px] text-[var(--role-soft-ink)]">
              {effectiveCount} 个历史版本
            </span>
          )}
        </span>
        {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
      </button>

      {expanded && (
        <div className="space-y-3 border-t border-[var(--surface-border)] p-3 text-xs">
          {loading ? (
            <div className="py-4 text-center text-[var(--ink-secondary)]">正在加载历史版本...</div>
          ) : error ? (
            <div className="rounded-lg bg-[var(--tone-danger-bg)] px-3 py-2 text-[var(--tone-danger-ink)]">
              {error}
            </div>
          ) : displayVersions.length === 0 ? (
            <div className="py-3 text-center text-[var(--ink-secondary)]">
              暂无历史提交归档（退回订正或重新提交后会自动保留不可变历史版本）
            </div>
          ) : (
            <>
              {/* 版本选择器 */}
              <div className="flex flex-wrap items-center gap-1.5">
                {displayVersions.map((ver) => {
                  const active = selectedVersion?.id === ver.id;
                  return (
                    <button
                      key={ver.id}
                      type="button"
                      onClick={() => setSelectedVersionId(ver.id)}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] transition ${
                        active
                          ? "border-[var(--role-primary)] bg-[var(--role-soft)] font-medium text-[var(--role-soft-ink)]"
                          : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      <span>v{ver.versionNumber}</span>
                      <span className="text-[10px] opacity-80">
                        {getSubmissionVersionEventLabel(ver.triggerEvent)}
                      </span>
                    </button>
                  );
                })}
              </div>

              {selectedVersion && (
                <div
                  className={
                    hasCurrentCompare
                      ? "grid grid-cols-1 gap-3 md:grid-cols-2"
                      : "space-y-2"
                  }
                >
                  {/* 左侧：选中的历史版本（学生模式下也可能为当前版本） */}
                  <div className="space-y-2 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-3">
                    <div className="flex items-center justify-between border-b border-[var(--surface-border)] pb-1.5">
                      <span className="font-semibold text-[var(--ink-primary)]">
                        {selectedVersion.isCurrent || selectedVersion.triggerEvent === "current"
                          ? `当前版本 v${selectedVersion.versionNumber}`
                          : `历史版本 v${selectedVersion.versionNumber}`}
                      </span>
                      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-secondary)]">
                        <Clock className="h-3 w-3" />
                        {formatTime(selectedVersion.submittedAt || selectedVersion.createdAt)}
                      </span>
                    </div>

                    {selectedVersion.returnReason && (
                      <div className="rounded bg-[var(--tone-warning-bg)] px-2 py-1 text-[11px] text-[var(--tone-warning-ink)]">
                        退回原因：{selectedVersion.returnReason}
                      </div>
                    )}

                    <div>
                      <div className="mb-1 text-[11px] font-medium text-[var(--ink-secondary)]">
                        作答内容
                      </div>
                      <div className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded bg-[var(--surface-muted)] p-2 text-[11px] text-[var(--ink-primary)]">
                        {selectedVersion.content?.trim() || "（无文本作答）"}
                      </div>
                    </div>

                    {selectedVersion.attachmentKey && (
                      <div className="inline-flex items-center gap-1 text-[11px] text-[var(--role-soft-ink)]">
                        <FileText className="h-3 w-3" />
                        <span>已附带附件：{selectedVersion.attachmentKey.split("/").pop()}</span>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-3 border-t border-[var(--surface-border)] pt-2 text-[11px]">
                      <span>
                        历史得分：
                        <strong>
                          {typeof selectedVersion.score === "number"
                            ? `${selectedVersion.score} / ${maxScore}`
                            : selectedVersion.gradeReleaseStatus === "draft" && mode === "student"
                              ? "待发布"
                              : "未评分"}
                        </strong>
                      </span>
                      {selectedVersion.feedback && (
                        <span className="text-[var(--ink-secondary)]">
                          历史评语：{selectedVersion.feedback}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* 右侧：当前最新版本（教师端并排对比） */}
                  {mode === "teacher" && current && (
                    <div className="space-y-2 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)]/40 p-3">
                      <div className="flex items-center justify-between border-b border-[var(--surface-border)] pb-1.5">
                        <span className="font-semibold text-[var(--role-soft-ink)]">
                          当前版本（最新订正）
                        </span>
                        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--ink-secondary)]">
                          <Clock className="h-3 w-3" />
                          {formatTime(current.submittedAt)}
                        </span>
                      </div>

                      <div>
                        <div className="mb-1 text-[11px] font-medium text-[var(--ink-secondary)]">
                          当前作答内容
                        </div>
                        <div className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded bg-[var(--surface-card)] p-2 text-[11px] text-[var(--ink-primary)]">
                          {current.content?.trim() || "（无文本作答）"}
                        </div>
                      </div>

                      {current.attachmentKey && (
                        <div className="inline-flex items-center gap-1 text-[11px] text-[var(--role-soft-ink)]">
                          <FileText className="h-3 w-3" />
                          <span>当前附件：{current.attachmentKey.split("/").pop()}</span>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-3 border-t border-[var(--surface-border)] pt-2 text-[11px]">
                        <span>
                          当前得分：
                          <strong>
                            {typeof current.score === "number"
                              ? `${current.score} / ${maxScore}`
                              : "待评分"}
                          </strong>
                        </span>
                        {current.gradeReleaseStatus === "draft" && (
                          <span className="rounded bg-[var(--tone-warning-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tone-warning-ink)]">
                            草稿未放分
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
