import { createPortal } from "react-dom";
import type { TermReportCardRecord } from "@shared/types";

const CATEGORY_LABELS_ZH: Record<string, string> = {
  homework: "平时作业",
  quiz: "随堂测验",
  midterm: "期中考试",
  final: "期末考试",
  participation: "课堂参与",
};

export function formatReportCardCategoryLabel(category: string): string {
  return CATEGORY_LABELS_ZH[category] ?? category;
}

export function formatReportCardPeriod(
  periodStart?: string | null,
  periodEnd?: string | null,
): string {
  const start = (periodStart ?? "").trim().slice(0, 10);
  const end = (periodEnd ?? "").trim().slice(0, 10);
  if (start && end) return `${start} 至 ${end}`;
  if (start) return `${start} 起`;
  if (end) return `截至 ${end}`;
  return "本学期统计周期";
}

export function triggerReportCardA4Print(onAfterPrint?: () => void): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }
  document.body?.classList?.add("printing-report-card");
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    document.body?.classList?.remove("printing-report-card");
    window.removeEventListener("afterprint", cleanup);
    onAfterPrint?.();
  };
  window.addEventListener("afterprint", cleanup);
  const timer = window.setTimeout(() => {
    if (typeof window.print === "function") {
      window.print();
    }
    window.setTimeout(cleanup, 1200);
  }, 60);
  return () => {
    window.clearTimeout(timer);
    cleanup();
  };
}

export interface TermReportCardPrintPortalProps {
  cards: TermReportCardRecord[];
}

/**
 * 独立于主视图树的 A4 学期评语报告单打印门户，支持单份打印与全班分页批量打印保存 PDF。
 */
export function TermReportCardPrintPortal({ cards }: TermReportCardPrintPortalProps) {
  if (cards.length === 0 || typeof document === "undefined" || !document.body) {
    return null;
  }

  return createPortal(
    <div className="report-card-print-portal" data-testid="term-report-card-print-portal">
      {cards.map((card) => {
        const snap = card.snapshot;
        const avgDisplay =
          snap?.weightedAverageScore != null
            ? `${snap.weightedAverageScore.toFixed(1)}%`
            : snap?.averagePercent != null
              ? `${snap.averagePercent.toFixed(1)}%`
              : "--";
        const catEntries = Object.entries(snap?.categoryAverages ?? {});

        return (
          <article key={card.id} className="report-card-print-page">
            <header className="report-card-print-header">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "12pt" }}>
                <div>
                  <h1 style={{ margin: 0, fontSize: "16pt", fontWeight: 700 }}>
                    {card.schoolName || snap?.schoolName || "三元示范学校"} · 学期成绩评语报告单
                  </h1>
                  <p style={{ margin: "3pt 0 0", fontSize: "10pt" }}>
                    {card.termName}（{formatReportCardPeriod(card.periodStart, card.periodEnd)}）
                  </p>
                </div>
                <div style={{ textAlign: "right", fontSize: "9.5pt" }}>
                  <div>学生：{card.studentName}{card.studentNameEn ? ` (${card.studentNameEn})` : ""}</div>
                  <div>班级：{card.className}{card.subject ? ` · ${card.subject}` : ""}</div>
                </div>
              </div>
            </header>

            <section className="report-card-print-section">
              <h2 style={{ margin: "0 0 6pt", fontSize: "11.5pt", fontWeight: 700 }}>一、阶段学业与出勤概览</h2>
              <table className="report-card-print-table">
                <thead>
                  <tr>
                    <th>综合总评</th>
                    <th>作业完成率</th>
                    <th>已交 / 应交</th>
                    <th>出勤率</th>
                    <th>课堂正向表现</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td><strong>{avgDisplay}</strong></td>
                    <td>{Math.round(snap?.completionRate ?? 0)}%</td>
                    <td>
                      {snap?.submittedCount ?? 0} / {snap?.totalAssignments ?? 0}
                      {(snap?.excusedCount ?? 0) > 0 ? `（免考 ${snap.excusedCount}）` : ""}
                    </td>
                    <td>
                      {Math.round(snap?.attendanceSummary?.rate ?? 100)}%
                      {snap?.attendanceSummary?.total
                        ? `（实到 ${snap.attendanceSummary.present} / 共 ${snap.attendanceSummary.total}）`
                        : ""}
                    </td>
                    <td>表扬 {snap?.behaviorSummary?.positiveCount ?? 0} 次</td>
                  </tr>
                </tbody>
              </table>

              {catEntries.length > 0 ? (
                <div style={{ marginTop: "8pt", fontSize: "9.5pt" }}>
                  <strong>分类均分：</strong>
                  {catEntries
                    .map(([cat, val]) => `${formatReportCardCategoryLabel(cat)} ${val.toFixed(1)}%`)
                    .join(" ｜ ")}
                </div>
              ) : null}
            </section>

            {(snap?.recentScores?.length ?? 0) > 0 ? (
              <section className="report-card-print-section">
                <h2 style={{ margin: "0 0 6pt", fontSize: "11.5pt", fontWeight: 700 }}>二、主要作业与测评记录</h2>
                <table className="report-card-print-table">
                  <thead>
                    <tr>
                      <th>作业 / 测评名称</th>
                      <th>类型</th>
                      <th>得分</th>
                      <th>状态说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {snap.recentScores.slice(0, 10).map((item) => (
                      <tr key={item.assignmentId}>
                        <td>{item.titleZh}</td>
                        <td>{formatReportCardCategoryLabel(String(item.assignmentType))}</td>
                        <td>
                          {item.score != null ? `${item.score} / ${item.maxScore}` : "--"}
                        </td>
                        <td>
                          {item.status === "returned"
                            ? "待订正"
                            : item.isLate
                              ? item.latePenaltyApplied
                                ? `迟交（扣 ${item.latePenaltyApplied} 分）`
                                : "迟交"
                              : item.status === "graded"
                                ? "已批改"
                                : "已提交"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ) : null}

            <section className="report-card-print-section">
              <h2 style={{ margin: "0 0 6pt", fontSize: "11.5pt", fontWeight: 700 }}>三、教师阶段性评语与成长建议</h2>
              {card.strengthsZh ? (
                <p style={{ margin: "0 0 6pt" }}>
                  <strong>成长亮点：</strong>
                  {card.strengthsZh}
                </p>
              ) : null}
              {card.growthSuggestionsZh ? (
                <p style={{ margin: "0 0 6pt" }}>
                  <strong>下阶段建议：</strong>
                  {card.growthSuggestionsZh}
                </p>
              ) : null}
              <p style={{ margin: "0 0 6pt" }}>
                <strong>教师总评：</strong>
                {card.teacherCommentZh || "本阶段学习平稳推进，继续保持良好的学习节奏与思考习惯。"}
              </p>
              {card.teacherCommentEn ? (
                <p style={{ margin: "4pt 0 0", fontSize: "9.5pt", color: "#333333" }}>
                  <strong>Teacher Comment (EN):</strong> {card.teacherCommentEn}
                </p>
              ) : null}
            </section>

            <footer
              style={{
                display: "flex",
                justifyContent: "space-between",
                marginTop: "12pt",
                fontSize: "9.5pt",
              }}
            >
              <span>签发教师：{card.publishedByName || "任课教师"}</span>
              <span>
                签发日期：{card.publishedAt ? card.publishedAt.slice(0, 10) : card.updatedAt.slice(0, 10)}
              </span>
              <span>
                家长签收：{card.parentAcknowledgedAt ? `已确认（${card.parentAcknowledgedAt.slice(0, 10)}）` : "_______________"}
              </span>
            </footer>
          </article>
        );
      })}
    </div>,
    document.body,
  );
}
