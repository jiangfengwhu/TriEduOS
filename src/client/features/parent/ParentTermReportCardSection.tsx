import { useCallback, useEffect, useRef, useState } from "react";
import {
  Award,
  CheckCircle2,
  FileText,
  Loader2,
  Printer,
  Sparkles,
} from "lucide-react";
import type { TermReportCardRecord } from "@shared/types";
import {
  acknowledgeParentTermReportCardApi,
  listParentChildTermReportCardsApi,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { WorkspacePageView } from "@/features/shell/WorkspaceRouteContext";
import {
  formatReportCardCategoryLabel,
  formatReportCardPeriod,
  TermReportCardPrintPortal,
  triggerReportCardA4Print,
} from "@/features/shared/TermReportCardPrintPortal";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";

export interface ParentTermReportCardSectionProps {
  studentId: string;
  studentName: string;
  onUnreadCountChange?: (count: number) => void;
}

/**
 * 家长端温暖低焦虑、移动优先卡片风格的「学期成绩评语报告单」归档区：
 * 支持浏览教师正式签发的历史学期报告单、一键确认已阅回执与 A4 打印保存 PDF。
 */
export function ParentTermReportCardSection({
  studentId,
  studentName,
  onUnreadCountChange,
}: ParentTermReportCardSectionProps) {
  const { guardWrite } = useRoleSandboxWriteGuard("家长");
  const [cards, setCards] = useState<TermReportCardRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeCard, setActiveCard] = useState<TermReportCardRecord | null>(null);
  const [ackingId, setAckingId] = useState<string | null>(null);
  const [printCards, setPrintCards] = useState<TermReportCardRecord[]>([]);
  const printCleanupRef = useRef<(() => void) | null>(null);

  const cleanupPrint = useCallback(() => {
    if (printCleanupRef.current) {
      printCleanupRef.current();
      printCleanupRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      cleanupPrint();
    };
  }, [cleanupPrint]);

  useEffect(() => {
    if (!studentId) return;
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setActiveCard(null);

    void listParentChildTermReportCardsApi(studentId, controller.signal)
      .then((res) => {
        if (!active) return;
        const nextCards = res.reportCards ?? [];
        setCards(nextCards);
        onUnreadCountChange?.(nextCards.filter((c) => !c.parentAcknowledgedAt).length);
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return;
        setCards([]);
        onUnreadCountChange?.(0);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [onUnreadCountChange, studentId]);

  const handleAcknowledge = async (card: TermReportCardRecord) => {
    if (!guardWrite("确认已阅学期评语报告单")) return;
    setAckingId(card.id);
    try {
      const res = await acknowledgeParentTermReportCardApi(studentId, card.id);
      setCards((prev) => {
        const next = prev.map((c) => (c.id === res.reportCard.id ? res.reportCard : c));
        onUnreadCountChange?.(next.filter((c) => !c.parentAcknowledgedAt).length);
        return next;
      });
      setActiveCard((prev) => (prev?.id === res.reportCard.id ? res.reportCard : prev));
      toast.success("已向老师同步「已阅回执」，感谢您的陪伴与关注");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "确认已阅失败，请稍后重试");
    } finally {
      setAckingId(null);
    }
  };

  const handlePrint = (card: TermReportCardRecord) => {
    cleanupPrint();
    setPrintCards([card]);
    printCleanupRef.current = triggerReportCardA4Print(() => {
      setPrintCards([]);
    });
  };

  return (
    <>
      <Paper
        stock="index-card"
        seed={`parent-term-report-cards-${studentId}`}
        data-testid="parent-term-report-cards-section"
        className="space-y-4 p-4 sm:p-5 print:hidden"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <h3 className="flex items-center gap-1.5 font-hand text-base font-bold text-ink sm:text-lg">
              <Award className="size-4 text-marker" />
              <span>正式学期成绩评语报告单</span>
            </h3>
            <p className="text-xs text-ink-muted">
              由任课教师正式签发并归档，记录 {studentName} 的阶段成长足迹与老师温暖寄语
            </p>
          </div>
          <Badge variant="outline" className="tabular-nums text-xs">
            已归档 {cards.length} 份
          </Badge>
        </div>

        {loading ? (
          <div className="flex items-center gap-2 py-4 text-xs text-ink-muted">
            <Loader2 className="size-3.5 animate-spin" />
            <span>正在读取已签发的学期报告单...</span>
          </div>
        ) : cards.length === 0 ? (
          <div
            data-testid="parent-term-report-cards-empty"
            className="rounded-sm border border-dashed border-line bg-paper/70 p-3.5 text-xs leading-relaxed text-ink-soft"
          >
            老师暂未签发本学期的正式成绩评语报告单。期中或期末签发后，报告单将第一时间自动归档到这里，支持随时查阅与 A4 打印留念。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {cards.map((card) => {
              const acked = Boolean(card.parentAcknowledgedAt);
              const snap = card.snapshot;
              return (
                <Paper
                  key={card.id}
                  stock="paper"
                  seed={`parent-trc-card-${card.id}`}
                  data-testid={`parent-term-report-card-${card.id}`}
                  className="flex flex-col justify-between gap-3 p-3.5"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate font-hand text-sm font-bold text-ink">
                          {card.termName}
                        </p>
                        <p className="text-xs text-ink-muted">
                          {card.className}
                          {card.subject ? ` · ${card.subject}` : ""}
                          {card.publishedAt ? ` · ${card.publishedAt.slice(0, 10)} 签发` : ""}
                        </p>
                      </div>
                      <Badge variant={acked ? "secondary" : "outline"} className="shrink-0 text-xs">
                        {acked ? "已确认已阅" : "待查收"}
                      </Badge>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <Badge variant="outline" className="tabular-nums text-xs">
                        作业完成 {Math.round(snap?.completionRate ?? 0)}%
                      </Badge>
                      <Badge variant="outline" className="tabular-nums text-xs">
                        出勤 {Math.round(snap?.attendanceSummary?.rate ?? 100)}%
                      </Badge>
                      {(snap?.behaviorSummary?.positiveCount ?? 0) > 0 ? (
                        <Badge variant="secondary" className="gap-1 tabular-nums text-xs">
                          <Sparkles className="size-3 text-marker" />
                          <span>课堂表扬 {snap.behaviorSummary.positiveCount} 次</span>
                        </Badge>
                      ) : null}
                    </div>

                    {card.teacherCommentZh ? (
                      <p className="line-clamp-2 text-xs leading-relaxed text-ink-soft">
                        “{card.teacherCommentZh}”
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid={`parent-trc-view-${card.id}`}
                      onClick={() => setActiveCard(card)}
                    >
                      <FileText className="size-3.5" />
                      <span>查看详情</span>
                    </Button>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid={`parent-trc-print-${card.id}`}
                        onClick={() => handlePrint(card)}
                      >
                        <Printer className="size-3.5" />
                        <span>打印</span>
                      </Button>
                      {!acked ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={ackingId === card.id}
                          data-testid={`parent-trc-ack-${card.id}`}
                          onClick={() => void handleAcknowledge(card)}
                        >
                          {ackingId === card.id ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="size-3.5" />
                          )}
                          <span>确认已阅</span>
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </Paper>
              );
            })}
          </div>
        )}
      </Paper>

      {/* 家长端学期报告单详情主工作区页面（WorkspacePageView，支持面包屑返回） */}
      <WorkspacePageView
        open={Boolean(activeCard)}
        onClose={() => setActiveCard(null)}
        subviewId="parent-term-report-card"
        entityId={activeCard?.id}
        testId="parent-term-report-card-detail-sheet"
        breadcrumbLabel="学期报告单详情"
        title={activeCard?.termName ?? "正式学期成绩评语报告单"}
        description={
          activeCard
            ? `${activeCard.studentName} · ${activeCard.className}（${formatReportCardPeriod(activeCard.periodStart, activeCard.periodEnd)}）`
            : undefined
        }
        icon={<Award className="size-5 text-marker" />}
      >
        {activeCard ? (
          <Paper
            stock="paper"
            seed={`p-trc-detail-${activeCard.id}`}
            className="flex flex-col gap-4 p-5 sm:p-6"
          >
            <ScrollCueContainer
              direction="vertical"
              className="min-h-0 flex-1"
              viewportClassName="space-y-4 pr-1"
            >
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <Paper stock="slip" seed="p-trc-m1" className="p-2.5 text-xs">
                  <div className="text-ink-muted">综合成长评估</div>
                  <div className="mt-1 font-mono text-base font-bold tabular-nums text-ink">
                    {activeCard.snapshot?.averagePercent != null
                      ? `${activeCard.snapshot.averagePercent.toFixed(1)}%`
                      : "--"}
                  </div>
                </Paper>
                <Paper stock="slip" seed="p-trc-m2" className="p-2.5 text-xs">
                  <div className="text-ink-muted">作业完成率</div>
                  <div className="mt-1 font-mono text-base font-bold tabular-nums text-ink">
                    {Math.round(activeCard.snapshot?.completionRate ?? 0)}%
                  </div>
                </Paper>
                <Paper stock="slip" seed="p-trc-m3" className="p-2.5 text-xs">
                  <div className="text-ink-muted">阶段出勤率</div>
                  <div className="mt-1 font-mono text-base font-bold tabular-nums text-ink">
                    {Math.round(activeCard.snapshot?.attendanceSummary?.rate ?? 100)}%
                  </div>
                </Paper>
                <Paper stock="slip" seed="p-trc-m4" className="p-2.5 text-xs">
                  <div className="text-ink-muted">课堂表扬</div>
                  <div className="mt-1 font-mono text-base font-bold tabular-nums text-ink">
                    {activeCard.snapshot?.behaviorSummary?.positiveCount ?? 0} 次
                  </div>
                </Paper>
              </div>

              {Object.keys(activeCard.snapshot?.categoryAverages ?? {}).length > 0 ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {Object.entries(activeCard.snapshot.categoryAverages).map(([cat, val]) => (
                    <Badge key={cat} variant="outline" className="tabular-nums text-xs">
                      {formatReportCardCategoryLabel(cat)}：{val.toFixed(1)}%
                    </Badge>
                  ))}
                </div>
              ) : null}

              <Separator />

              <Paper stock="paper" seed={`p-trc-note-${activeCard.id}`} className="space-y-3 p-4">
                <h4 className="font-hand text-base font-bold text-ink">老师的温暖寄语</h4>
                {activeCard.strengthsZh ? (
                  <div className="space-y-1">
                    <p className="text-xs font-bold text-green">成长亮点</p>
                    <p className="text-xs leading-relaxed text-ink">{activeCard.strengthsZh}</p>
                  </div>
                ) : null}
                {activeCard.growthSuggestionsZh ? (
                  <div className="space-y-1">
                    <p className="text-xs font-bold text-ink-you">下阶段陪伴建议</p>
                    <p className="text-xs leading-relaxed text-ink">
                      {activeCard.growthSuggestionsZh}
                    </p>
                  </div>
                ) : null}
                <div className="space-y-1">
                  <p className="text-xs font-bold text-ink">教师总评</p>
                  <p className="text-xs leading-relaxed text-ink">
                    {activeCard.teacherCommentZh || "孩子本学期稳步成长，期待继续保持好习惯！"}
                  </p>
                </div>
                {activeCard.teacherCommentEn ? (
                  <p className="border-t border-line-soft pt-2 text-xs leading-relaxed text-ink-muted">
                    {activeCard.teacherCommentEn}
                  </p>
                ) : null}
              </Paper>
            </ScrollCueContainer>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => handlePrint(activeCard)}
              >
                <Printer className="size-3.5" />
                <span>A4 打印 / 保存 PDF</span>
              </Button>
              {activeCard.parentAcknowledgedAt ? (
                <Badge variant="secondary" className="gap-1 text-xs">
                  <CheckCircle2 className="size-3.5 text-green" />
                  <span>已于 {activeCard.parentAcknowledgedAt.slice(0, 10)} 确认已阅</span>
                </Badge>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  disabled={ackingId === activeCard.id}
                  onClick={() => void handleAcknowledge(activeCard)}
                >
                  {ackingId === activeCard.id ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <CheckCircle2 className="size-3.5" />
                  )}
                  <span>确认已阅并回执老师</span>
                </Button>
              )}
            </div>
          </Paper>
        ) : null}
      </WorkspacePageView>

      <TermReportCardPrintPortal cards={printCards} />
    </>
  );
}
