import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  FileCheck2,
  Loader2,
  Printer,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  Sparkles,
} from "lucide-react";
import type {
  TermReportCardProgressSummary,
  TermReportCardRecord,
  TermReportCardTermType,
} from "@shared/types";
import {
  draftTermReportCardCommentAiApi,
  generateClassTermReportCardsApi,
  listClassTermReportCardsApi,
  publishTermReportCardsApi,
  recallTermReportCardApi,
  updateTermReportCardCommentApi,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import { WorkspacePageView } from "@/features/shell/WorkspaceRouteContext";
import {
  formatReportCardCategoryLabel,
  TermReportCardPrintPortal,
  triggerReportCardA4Print,
} from "@/features/shared/TermReportCardPrintPortal";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import { useI18nNamespace } from "@/i18n/context";

export interface TermReportCardDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classId: string;
  className: string;
  initialStudentId?: string | null;
}

const DEFAULT_TERM_NAME = "2026年秋季学期 · 期末评语";

const STATUS_META: Record<
  TermReportCardRecord["status"],
  { label: string; variant: "outline" | "secondary" | "destructive" }
> = {
  draft: { label: "草稿", variant: "outline" },
  published: { label: "已签发", variant: "secondary" },
  recalled: { label: "已撤回修订", variant: "destructive" },
};

export function summarizeTermReportCards(
  cards: readonly TermReportCardRecord[],
): TermReportCardProgressSummary {
  let draft = 0;
  let published = 0;
  let recalled = 0;
  let acknowledged = 0;
  for (const c of cards) {
    if (c.status === "draft") draft += 1;
    else if (c.status === "published") {
      published += 1;
      if (c.parentAcknowledgedAt) acknowledged += 1;
    } else if (c.status === "recalled") recalled += 1;
  }
  return { total: cards.length, draft, published, recalled, acknowledged };
}

export function TermReportCardDrawer({
  open,
  onOpenChange,
  classId,
  className,
  initialStudentId,
}: TermReportCardDrawerProps) {
  const { tn } = useI18nNamespace("teacher");
  const { guardWrite } = useRoleSandboxWriteGuard("教师");
  const [termName, setTermName] = useState(() => tn("trc.defaultTermName", DEFAULT_TERM_NAME));
  const statusLabel = useCallback(
    (status: TermReportCardRecord["status"]) =>
      tn(`trc.status.${status}`, STATUS_META[status]?.label ?? status),
    [tn],
  );
  const [termType, setTermType] = useState<TermReportCardTermType>("final");
  const [periodStart, setPeriodStart] = useState("");
  const [periodEnd, setPeriodEnd] = useState("");

  const [cards, setCards] = useState<TermReportCardRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [aiDrafting, setAiDrafting] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [recalling, setRecalling] = useState(false);

  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [strengthsZh, setStrengthsZh] = useState("");
  const [growthSuggestionsZh, setGrowthSuggestionsZh] = useState("");
  const [teacherCommentZh, setTeacherCommentZh] = useState("");
  const [teacherCommentEn, setTeacherCommentEn] = useState("");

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

  const loadCards = useCallback(async () => {
    if (!classId) return;
    setLoading(true);
    try {
      const res = await listClassTermReportCardsApi(classId);
      const list = res.reportCards ?? [];
      setCards(list);
      if (list.length > 0) {
        const preferred =
          (initialStudentId ? list.find((c) => c.studentId === initialStudentId) : null) ??
          list[0];
        if (preferred) {
          setSelectedCardId(preferred.id);
          setTermName(preferred.termName);
          setTermType(preferred.termType);
        }
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("trc.loadFailed", "读取学期报告单失败"));
    } finally {
      setLoading(false);
    }
  }, [classId, initialStudentId, tn]);

  useEffect(() => {
    if (open && classId) {
      void loadCards();
    }
  }, [open, classId, loadCards]);

  const activeCard = useMemo(() => {
    if (cards.length === 0) return null;
    if (selectedCardId) {
      const found = cards.find((c) => c.id === selectedCardId);
      if (found) return found;
    }
    if (initialStudentId) {
      const byStu = cards.find((c) => c.studentId === initialStudentId);
      if (byStu) return byStu;
    }
    return cards[0];
  }, [cards, initialStudentId, selectedCardId]);

  useEffect(() => {
    if (!activeCard) {
      setStrengthsZh("");
      setGrowthSuggestionsZh("");
      setTeacherCommentZh("");
      setTeacherCommentEn("");
      return;
    }
    setStrengthsZh(activeCard.strengthsZh ?? "");
    setGrowthSuggestionsZh(activeCard.growthSuggestionsZh ?? "");
    setTeacherCommentZh(activeCard.teacherCommentZh ?? "");
    setTeacherCommentEn(activeCard.teacherCommentEn ?? "");
  }, [activeCard]);

  const summary = useMemo(() => summarizeTermReportCards(cards), [cards]);
  const unpublishedIds = useMemo(
    () => cards.filter((c) => c.status !== "published").map((c) => c.id),
    [cards],
  );

  const handleGenerate = async (onlyStudentId?: string) => {
    if (!classId) return;
    if (!guardWrite(tn("trc.guardGenerate", "生成学期评语报告单草稿"))) return;
    const trimmedTerm = termName.trim();
    if (!trimmedTerm) {
      toast.error(tn("trc.termNameRequired", "请先填写学期报告单名称"));
      return;
    }
    setGenerating(true);
    try {
      const res = await generateClassTermReportCardsApi(classId, {
        termName: trimmedTerm,
        termType,
        periodStart: periodStart.trim() || null,
        periodEnd: periodEnd.trim() || null,
        studentId: onlyStudentId,
      });
      const list = res.reportCards ?? [];
      setCards(list);
      const nextSelected =
        (onlyStudentId ? list.find((c) => c.studentId === onlyStudentId) : null) ??
        list.find((c) => c.id === selectedCardId) ??
        list[0] ??
        null;
      if (nextSelected) setSelectedCardId(nextSelected.id);
      const skipped = res.skippedPublished ?? 0;
      toast.success(
        skipped > 0
          ? tn(
              "trc.generatedWithSkipped",
              "已更新 {updated} 份草稿（已签发 {skipped} 份快照保持冻结）",
              { updated: res.updatedCount ?? list.length, skipped },
            )
          : tn("trc.generated", "已生成/刷新 {updated} 份学期报告单草稿", {
              updated: res.updatedCount ?? list.length,
            }),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("trc.generateFailed", "生成学期报告单失败"));
    } finally {
      setGenerating(false);
    }
  };

  const handleSaveComment = async () => {
    if (!activeCard || !classId) return;
    if (!guardWrite(tn("trc.guardSave", "保存学期报告单评语"))) return;
    setSaving(true);
    try {
      const res = await updateTermReportCardCommentApi(classId, activeCard.id, {
        strengthsZh,
        growthSuggestionsZh,
        teacherCommentZh,
        teacherCommentEn,
      });
      setCards((prev) => prev.map((c) => (c.id === res.reportCard.id ? res.reportCard : c)));
      toast.success(tn("trc.saved", "已保存 {name} 的学期评语", { name: activeCard.studentName }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("trc.saveFailed", "保存评语失败"));
    } finally {
      setSaving(false);
    }
  };

  const handleAiDraft = async () => {
    if (!activeCard || !classId) return;
    if (!guardWrite(tn("trc.guardAiDraft", "AI 草拟学期双语评语"))) return;
    setAiDrafting(true);
    try {
      const res = await draftTermReportCardCommentAiApi(classId, activeCard.id);
      setStrengthsZh(res.draft.strengthsZh);
      setGrowthSuggestionsZh(res.draft.growthSuggestionsZh);
      setTeacherCommentZh(res.draft.teacherCommentZh);
      setTeacherCommentEn(res.draft.teacherCommentEn);
      toast.success(
        res.draft.source === "ai"
          ? tn("trc.aiDraftSuccess", "已结合学情快照草拟中英文评语，请审阅后保存")
          : tn("trc.templateDraftSuccess", "已按学情模板生成双语评语初稿，可直接微调"),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("trc.aiDraftFailed", "草拟评语失败"));
    } finally {
      setAiDrafting(false);
    }
  };

  const handlePublish = async (cardIds: string[]) => {
    if (!classId || cardIds.length === 0) return;
    if (!guardWrite(tn("trc.guardPublish", "签发学期评语报告单"))) return;
    setPublishing(true);
    try {
      const res = await publishTermReportCardsApi(classId, { cardIds });
      setCards(res.reportCards ?? []);
      toast.success(
        tn("trc.published", "已正式签发 {count} 份学期报告单并推送至家长与学生端", {
          count: res.publishedCount,
        }),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("trc.publishFailed", "签发报告单失败"));
    } finally {
      setPublishing(false);
    }
  };

  const handleRecall = async () => {
    if (!activeCard || !classId) return;
    if (!guardWrite(tn("trc.guardRecall", "撤回学期报告单以修订"))) return;
    setRecalling(true);
    try {
      const res = await recallTermReportCardApi(classId, activeCard.id);
      setCards((prev) => prev.map((c) => (c.id === res.reportCard.id ? res.reportCard : c)));
      toast.success(tn("trc.recalled", "已撤回该生报告单，修订后可重新签发"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("trc.recallFailed", "撤回报告单失败"));
    } finally {
      setRecalling(false);
    }
  };

  const handlePrintCards = (targetCards: TermReportCardRecord[]) => {
    if (targetCards.length === 0) return;
    cleanupPrint();
    setPrintCards(targetCards);
    printCleanupRef.current = triggerReportCardA4Print(() => {
      setPrintCards([]);
    });
  };

  const isPublished = activeCard?.status === "published";
  const snap = activeCard?.snapshot;

  return (
    <>
      <WorkspacePageView
        open={open}
        onClose={() => onOpenChange(false)}
        subviewId="term-report-card"
        entityId={activeCard?.studentId ?? initialStudentId ?? undefined}
        testId="term-report-card-drawer"
        breadcrumbLabel={tn("trc.breadcrumb", "学期成绩评语报告单")}
        title={tn("trc.title", "{className} · 学期成绩评语报告单", { className })}
        description={tn(
          "trc.description",
          "基于已放分加权成绩册与 360° 学情画像自动汇总，支持双语评语编辑、A4 分页打印与一键签发归档。",
        )}
        icon={<FileCheck2 className="size-5 text-ink-you" />}
      >
        <Paper
          stock="paper"
          seed="term-report-card-surface"
          className="flex flex-col gap-4 p-5"
        >

          {/* 周期配置与全班生成栏 */}
          <Paper stock="index-card" rules="none" seed="trc-config-bar" className="space-y-3 p-3.5">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
              <div className="space-y-1 sm:col-span-5">
                <Label htmlFor="trc-term-name" className="text-xs font-bold text-ink">
                  {tn("trc.termName", "学期名称")}
                </Label>
                <Input
                  id="trc-term-name"
                  data-testid="trc-term-name-input"
                  value={termName}
                  onChange={(e) => setTermName(e.target.value)}
                  placeholder={tn("trc.termNamePlaceholder", "例如：2026年秋季学期 · 期末评语")}
                  className="h-8 text-xs"
                />
              </div>
              <div className="space-y-1 sm:col-span-3">
                <Label className="text-xs font-bold text-ink">{tn("trc.reportType", "报告类型")}</Label>
                <Select
                  value={termType}
                  onValueChange={(v) => setTermType(v as TermReportCardTermType)}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="midterm">{tn("trc.type.midterm", "期中报告单")}</SelectItem>
                    <SelectItem value="final">{tn("trc.type.final", "期末报告单")}</SelectItem>
                    <SelectItem value="monthly">{tn("trc.type.monthly", "阶段月度评语")}</SelectItem>
                    <SelectItem value="custom">{tn("trc.type.custom", "自定义周期")}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="trc-period-start" className="text-xs font-bold text-ink">
                  {tn("trc.periodStart", "起始日期")}
                </Label>
                <Input
                  id="trc-period-start"
                  type="date"
                  value={periodStart}
                  onChange={(e) => setPeriodStart(e.target.value)}
                  className="h-8 text-xs"
                />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="trc-period-end" className="text-xs font-bold text-ink">
                  {tn("trc.periodEnd", "截止日期")}
                </Label>
                <Input
                  id="trc-period-end"
                  type="date"
                  value={periodEnd}
                  onChange={(e) => setPeriodEnd(e.target.value)}
                  className="h-8 text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <Badge variant="outline" className="tabular-nums">
                  {tn("trc.totalCount", "共 {count} 份", { count: summary.total })}
                </Badge>
                <Badge variant="outline" className="tabular-nums">
                  {tn("trc.draftCount", "草稿 {count}", { count: summary.draft + summary.recalled })}
                </Badge>
                <Badge variant="secondary" className="tabular-nums">
                  {tn("trc.publishedCount", "已签发 {count}", { count: summary.published })}
                </Badge>
                <Badge variant="secondary" className="tabular-nums">
                  {tn("trc.acknowledgedCount", "家长已阅 {count}", { count: summary.acknowledged })}
                </Badge>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={generating}
                  data-testid="trc-generate-all-btn"
                  onClick={() => void handleGenerate()}
                >
                  {generating ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="size-3.5" />
                  )}
                  <span>
                    {cards.length > 0
                      ? tn("trc.refreshDrafts", "刷新全班草稿")
                      : tn("trc.generateDrafts", "生成全班草稿")}
                  </span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={cards.length === 0}
                  data-testid="trc-print-all-btn"
                  onClick={() => handlePrintCards(cards)}
                >
                  <Printer className="size-3.5" />
                  <span>{tn("trc.printAll", "全班分页打印")}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={publishing || unpublishedIds.length === 0}
                  data-testid="trc-publish-all-btn"
                  onClick={() => void handlePublish(unpublishedIds)}
                >
                  {publishing ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Send className="size-3.5" />
                  )}
                  <span>{tn("trc.publishAll", "批量签发 ({count})", { count: unpublishedIds.length })}</span>
                </Button>
              </div>
            </div>
          </Paper>

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-ink-muted">
              <Loader2 className="size-4 animate-spin" />
              <span>{tn("trc.loading", "正在读取班级学期报告单...")}</span>
            </div>
          ) : cards.length === 0 ? (
            <Empty seed="trc-empty">
              <EmptyHeader>
                <EmptyMedia doodle="pencil" size={56} />
                <EmptyTitle>{tn("trc.emptyTitle", "尚未生成本学期评语报告单")}</EmptyTitle>
                <EmptyDescription>
                  {tn(
                    "trc.emptyDesc",
                    "点击上方「生成全班草稿」，系统将自动聚合成绩册加权总评、考勤与课堂表现生成每生报告单。",
                  )}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
              {/* 学生列表 */}
              <div className="space-y-1.5 md:col-span-4">
                <p className="text-xs font-bold text-ink-muted">
                  {tn("trc.studentList", "学生名单（{count} 人）", { count: cards.length })}
                </p>
                <ScrollCueContainer
                  direction="vertical"
                  showScrollButtons={false}
                  className="max-h-[460px]"
                  viewportClassName="space-y-1.5 pr-1"
                >
                  {cards.map((card) => {
                    const active = card.id === activeCard?.id;
                    const meta = STATUS_META[card.status] ?? STATUS_META.draft;
                    return (
                      <button
                        key={card.id}
                        type="button"
                        data-testid={`trc-student-item-${card.studentId}`}
                        aria-pressed={active}
                        onClick={() => setSelectedCardId(card.id)}
                        className={`flex w-full items-center justify-between gap-2 rounded-sm border px-2.5 py-2 text-left text-xs transition-[background-color,border-color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                          active
                            ? "border-ink-you bg-paper-soft font-bold text-ink"
                            : "border-line-soft bg-paper hover:bg-paper-soft/60 text-ink-soft"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="truncate text-ink">{card.studentName}</div>
                          <div className="truncate text-xs text-ink-muted">
                            {tn("trc.overallLabel", "总评")}{" "}
                            {card.snapshot?.averagePercent != null
                              ? `${card.snapshot.averagePercent.toFixed(1)}%`
                              : "--"}
                            {card.parentAcknowledgedAt ? tn("trc.parentAckSuffix", " · 家长已阅") : ""}
                          </div>
                        </div>
                        <Badge variant={meta.variant} className="shrink-0 text-xs">
                          {statusLabel(card.status)}
                        </Badge>
                      </button>
                    );
                  })}
                </ScrollCueContainer>
              </div>

              {/* 右侧单生快照与结构化评语编辑 */}
              {activeCard ? (
                <div className="space-y-4 md:col-span-8">
                  <Paper stock="paper" seed={`trc-snap-${activeCard.id}`} className="space-y-3 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="font-hand text-lg font-bold text-ink">
                          {tn("trc.snapshotTitle", "{name} · 学情快照", { name: activeCard.studentName })}
                        </h3>
                        <p className="text-xs text-ink-muted">
                          {activeCard.termName}
                          {activeCard.parentAcknowledgedAt
                            ? tn("trc.parentAckDate", " · 家长已于 {date} 签收", {
                                date: activeCard.parentAcknowledgedAt.slice(0, 10),
                              })
                            : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Badge variant={STATUS_META[activeCard.status].variant} className="text-xs">
                          {statusLabel(activeCard.status)}
                        </Badge>
                        {activeCard.parentAcknowledgedAt ? (
                          <Badge variant="secondary" className="gap-1 text-xs">
                            <CheckCircle2 className="size-3 text-green" />
                            <span>{tn("trc.ackReceipt", "已阅回执")}</span>
                          </Badge>
                        ) : null}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      <div className="rounded-sm border border-line-soft bg-paper-soft/60 p-2 text-xs">
                        <div className="text-ink-muted">{tn("trc.metricOverall", "综合总评")}</div>
                        <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-ink">
                          {snap?.averagePercent != null ? `${snap.averagePercent.toFixed(1)}%` : "--"}
                        </div>
                      </div>
                      <div className="rounded-sm border border-line-soft bg-paper-soft/60 p-2 text-xs">
                        <div className="text-ink-muted">{tn("trc.metricCompletion", "作业完成率")}</div>
                        <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-ink">
                          {Math.round(snap?.completionRate ?? 0)}%
                        </div>
                      </div>
                      <div className="rounded-sm border border-line-soft bg-paper-soft/60 p-2 text-xs">
                        <div className="text-ink-muted">{tn("trc.metricAttendance", "出勤率")}</div>
                        <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-ink">
                          {Math.round(snap?.attendanceSummary?.rate ?? 100)}%
                        </div>
                      </div>
                      <div className="rounded-sm border border-line-soft bg-paper-soft/60 p-2 text-xs">
                        <div className="text-ink-muted">{tn("trc.metricPraise", "课堂表扬")}</div>
                        <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-ink">
                          {tn("trc.timesCount", "{count} 次", {
                            count: snap?.behaviorSummary?.positiveCount ?? 0,
                          })}
                        </div>
                      </div>
                    </div>

                    {Object.keys(snap?.categoryAverages ?? {}).length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        {Object.entries(snap?.categoryAverages ?? {}).map(([cat, val]) => (
                          <Badge key={cat} variant="outline" className="tabular-nums text-xs">
                            {formatReportCardCategoryLabel(cat)} {val.toFixed(1)}%
                          </Badge>
                        ))}
                      </div>
                    ) : null}

                    {(snap?.weakKnowledgePoints?.length ?? 0) > 0 ? (
                      <p className="text-xs text-ink-muted">
                        {tn("trc.weakPoints", "建议重点巩固：{points}", {
                          points: snap?.weakKnowledgePoints.join("、") ?? "",
                        })}
                      </p>
                    ) : null}
                  </Paper>

                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-hand text-base font-bold text-ink">
                        {tn("trc.structuredComment", "结构化阶段性评语")}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={aiDrafting || isPublished}
                        data-testid="trc-ai-draft-btn"
                        onClick={() => void handleAiDraft()}
                      >
                        {aiDrafting ? (
                          <Loader2 className="size-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="size-3.5 text-marker" />
                        )}
                        <span>{tn("trc.aiDraftBtn", "AI 草拟双语评语")}</span>
                      </Button>
                    </div>

                    <div className="space-y-1">
                      <Label htmlFor="trc-strengths" className="text-xs font-bold text-ink">
                        {tn("trc.strengths", "成长亮点")}
                      </Label>
                      <Textarea
                        id="trc-strengths"
                        rows={2}
                        disabled={isPublished}
                        value={strengthsZh}
                        onChange={(e) => setStrengthsZh(e.target.value)}
                        placeholder={tn(
                          "trc.strengthsPlaceholder",
                          "记录孩子本阶段的专注度、课堂亮点与学习习惯优势...",
                        )}
                        className="text-xs"
                      />
                    </div>

                    <div className="space-y-1">
                      <Label htmlFor="trc-suggestions" className="text-xs font-bold text-ink">
                        {tn("trc.suggestions", "下阶段家校协同建议")}
                      </Label>
                      <Textarea
                        id="trc-suggestions"
                        rows={2}
                        disabled={isPublished}
                        value={growthSuggestionsZh}
                        onChange={(e) => setGrowthSuggestionsZh(e.target.value)}
                        placeholder={tn("trc.suggestionsPlaceholder", "给出温和、可执行的小步巩固方向...")}
                        className="text-xs"
                      />
                    </div>

                    <div className="space-y-1">
                      <Label htmlFor="trc-comment-zh" className="text-xs font-bold text-ink">
                        {tn("trc.commentZh", "中文总评")}
                      </Label>
                      <Textarea
                        id="trc-comment-zh"
                        data-testid="trc-comment-zh-input"
                        rows={3}
                        disabled={isPublished}
                        value={teacherCommentZh}
                        onChange={(e) => setTeacherCommentZh(e.target.value)}
                        placeholder={tn("trc.commentZhPlaceholder", "面向学生与家长的正式学期评语...")}
                        className="text-xs"
                      />
                    </div>

                    <div className="space-y-1">
                      <Label htmlFor="trc-comment-en" className="text-xs font-bold text-ink">
                        {tn("trc.commentEn", "英文总评（可选）")}
                      </Label>
                      <Textarea
                        id="trc-comment-en"
                        rows={2}
                        disabled={isPublished}
                        value={teacherCommentEn}
                        onChange={(e) => setTeacherCommentEn(e.target.value)}
                        placeholder={tn("trc.commentEnPlaceholder", "Optional bilingual teacher comment...")}
                        className="text-xs"
                      />
                    </div>
                  </div>

                  <Separator />

                  <div className="flex flex-wrap items-center justify-between gap-2 pb-4">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="trc-print-single-btn"
                      onClick={() => handlePrintCards([activeCard])}
                    >
                      <Printer className="size-3.5" />
                      <span>{tn("trc.printSingle", "A4 打印当前报告单")}</span>
                    </Button>

                    <div className="flex flex-wrap items-center gap-2">
                      {isPublished ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={recalling}
                          data-testid="trc-recall-btn"
                          onClick={() => void handleRecall()}
                        >
                          {recalling ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="size-3.5" />
                          )}
                          <span>{tn("trc.recall", "撤回修订")}</span>
                        </Button>
                      ) : (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={saving}
                            data-testid="trc-save-comment-btn"
                            onClick={() => void handleSaveComment()}
                          >
                            {saving ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Save className="size-3.5" />
                            )}
                            <span>{tn("trc.saveDraft", "保存草稿")}</span>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={publishing}
                            data-testid="trc-publish-single-btn"
                            onClick={() => void handlePublish([activeCard.id])}
                          >
                            {publishing ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <Send className="size-3.5" />
                            )}
                            <span>{tn("trc.publishSingle", "签发给家长与学生")}</span>
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </Paper>
      </WorkspacePageView>

      <TermReportCardPrintPortal cards={printCards} />
    </>
  );
}
