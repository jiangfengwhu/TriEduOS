import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ClipboardCheck, History, RefreshCw } from "lucide-react";
import { Paper } from "@/components/ui/paper";
import { toast } from "@/components/ui/sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  WORKSHEET_BACKFILL_RATING_OPTIONS,
  backfillPrintWorksheetApi,
  filterServerWorksheetBatches,
  isLocalWorksheetBatch,
  listPrintWorksheetsApi,
  type BackfillWorksheetOutcome,
  type PrintWorksheetBatchRecord,
} from "@/lib/paper-scan-worksheet-api";

export interface WorksheetBackfillDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: "student" | "parent";
  studentId?: string;
  studentName?: string;
  initialBatch?: PrintWorksheetBatchRecord | null;
  onBackfilled?: (outcomes: BackfillWorksheetOutcome[]) => void;
}

export function WorksheetBackfillDialog({
  open,
  onOpenChange,
  role,
  studentId,
  studentName,
  initialBatch,
  onBackfilled,
}: WorksheetBackfillDialogProps) {
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [batches, setBatches] = useState<PrintWorksheetBatchRecord[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<string>("");
  const [ratings, setRatings] = useState<Record<string, 1 | 2 | 3 | 4>>({});
  const [lastOutcomes, setLastOutcomes] = useState<BackfillWorksheetOutcome[]>([]);

  const loadBatches = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await listPrintWorksheetsApi(
        role === "parent" && studentId ? { studentId } : undefined,
      );
      const list = filterServerWorksheetBatches(res.batches);
      setBatches(list);
      const validInitial =
        initialBatch && !isLocalWorksheetBatch(initialBatch) ? initialBatch : null;
      if (validInitial && list.some((b) => b.id === validInitial.id)) {
        setSelectedBatchId(validInitial.id);
      } else if (list.length > 0) {
        setSelectedBatchId((prev) => (prev && list.some((b) => b.id === prev) ? prev : list[0].id));
      } else {
        setSelectedBatchId("");
      }
    } catch {
      setBatches([]);
      setSelectedBatchId("");
      setLoadError("加载打印批次列表失败，请检查网络连接后点击「重试加载」。");
    } finally {
      setLoading(false);
    }
  }, [initialBatch, role, studentId]);

  useEffect(() => {
    if (!open) return;
    setLastOutcomes([]);
    setRatings({});
    void loadBatches();
  }, [open, loadBatches]);

  const activeBatch = useMemo(
    () => batches.find((b) => b.id === selectedBatchId) ?? null,
    [batches, selectedBatchId],
  );

  const backfillableItems = useMemo(() => {
    if (!activeBatch) return [];
    return activeBatch.items.filter((it) => Boolean(it.mistakeId));
  }, [activeBatch]);

  const ratedCount = Object.keys(ratings).length;

  const handleSelectRating = (mistakeId: string, rating: 1 | 2 | 3 | 4) => {
    setRatings((prev) => ({ ...prev, [mistakeId]: rating }));
  };

  const handleSubmitBackfill = async () => {
    if (!activeBatch) return;
    const entries = Object.entries(ratings).map(([mistakeId, rating]) => ({
      mistakeId,
      rating,
    }));
    if (entries.length === 0) {
      toast.error("请至少为 1 道题目点选纸面重做后的掌握情况");
      return;
    }
    setSubmitting(true);
    try {
      const res = await backfillPrintWorksheetApi(activeBatch.id, entries);
      setLastOutcomes(res.outcomes ?? []);
      setBatches((prev) => prev.map((b) => (b.id === res.batch.id ? res.batch : b)));
      toast.success(`已同步 ${res.outcomes.length} 道错题的复习排期与掌握状态！`);
      onBackfilled?.(res.outcomes ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交回填失败，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[90vh] flex-col sm:max-w-2xl"
        data-testid="worksheet-backfill-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-xl text-ink">
            <ClipboardCheck className="size-5 text-ink-you" />
            <span>
              {role === "parent"
                ? `登记 ${studentName || "孩子"} 的纸面重做结果`
                : "纸面巩固卷重做登记"}
            </span>
          </DialogTitle>
          <DialogDescription>
            选择对应的打印卷批次号，逐题点选完成情况，系统将自动更新错题掌握状态与下次复习提醒时间。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1">
            <Select
              value={selectedBatchId}
              onValueChange={(v) => {
                setSelectedBatchId(v);
                setRatings({});
                setLastOutcomes([]);
              }}
              disabled={loading || batches.length === 0}
            >
              <SelectTrigger className="h-9 text-xs" data-testid="backfill-batch-select">
                <SelectValue placeholder={loading ? "正在加载打印批次..." : "暂无可回填的打印批次"} />
              </SelectTrigger>
              <SelectContent>
                {batches.map((b) => (
                  <SelectItem key={b.id} value={b.id}>
                    {b.batchCode} · {b.title}（{b.items.length}题）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => void loadBatches()} disabled={loading}>
            <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>刷新批次</span>
          </Button>
        </div>

        {activeBatch ? (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="secondary" className="font-mono">
              批次号：{activeBatch.batchCode}
            </Badge>
            <Badge variant={activeBatch.backfillStatus === "completed" ? "default" : "outline"}>
              {activeBatch.backfillStatus === "completed"
                ? "已完成回填"
                : activeBatch.backfillStatus === "partial"
                  ? `已回填 ${activeBatch.backfilledCount} 题`
                  : "待登记"}
            </Badge>
            <span className="text-ink-muted">
              本次已标记 {ratedCount} / {backfillableItems.length} 题
            </span>
          </div>
        ) : null}

        <Separator />

        <ScrollArea className="max-h-[46vh] min-h-[180px] pr-2">
          {loadError ? (
            <Paper
              stock="slip"
              edge="cut"
              tilt={false}
              seed="backfill-load-error"
              className="space-y-3 p-6 text-center"
              data-testid="backfill-load-error"
            >
              <AlertTriangle className="mx-auto size-8 text-red" />
              <p className="text-sm font-medium text-ink">{loadError}</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={loading}
                data-testid="backfill-retry-load-btn"
                onClick={() => void loadBatches()}
              >
                <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
                <span>重试加载</span>
              </Button>
            </Paper>
          ) : !activeBatch || backfillableItems.length === 0 ? (
            <Paper stock="slip" edge="cut" tilt={false} seed="backfill-empty" className="p-6 text-center">
              <History className="mx-auto size-8 text-ink-muted" />
              <p className="mt-2 text-sm font-medium text-ink">还没有待登记的纸质巩固卷批次</p>
              <p className="mt-1 text-xs text-ink-muted">
                先点击「打印错题巩固卷」生成带批次号的 A4 练习卷，纸面完成后即可在此一键回填。
              </p>
            </Paper>
          ) : (
            <div className="space-y-3">
              {backfillableItems.map((item, idx) => {
                const mid = item.mistakeId || item.id;
                const chosen = ratings[mid];
                const outcome = lastOutcomes.find((o) => o.mistakeId === mid);
                return (
                  <Paper
                    key={mid}
                    stock="paper"
                    edge="cut"
                    tilt={false}
                    seed={`bf-item-${mid}`}
                    className="space-y-2.5 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-bold text-ink">第 {idx + 1} 题</span>
                        <Badge variant="outline" className="text-xs">
                          {item.subject}
                        </Badge>
                        <Badge variant="secondary" className="text-xs">
                          {item.knowledgePoint}
                        </Badge>
                      </div>
                      {outcome ? (
                        <span className="flex items-center gap-1 text-xs font-medium text-green">
                          <CheckCircle2 className="size-3.5" />
                          <span>
                            已更新（约 {Math.max(1, outcome.scheduledDays)} 天后复查）
                          </span>
                        </span>
                      ) : null}
                    </div>
                    <p className="text-sm text-ink">{item.questionText}</p>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {WORKSHEET_BACKFILL_RATING_OPTIONS.map((opt) => {
                        const active = chosen === opt.rating;
                        return (
                          <Button
                            key={opt.rating}
                            type="button"
                            size="sm"
                            variant={active ? "default" : "outline"}
                            data-testid={`backfill-rate-${mid}-${opt.rating}`}
                            onClick={() => handleSelectRating(mid, opt.rating)}
                            className="h-auto flex-col items-start py-1.5 text-left"
                          >
                            <span className="text-xs font-bold">{opt.label}</span>
                            <span className="text-xs opacity-80">{opt.hint}</span>
                          </Button>
                        );
                      })}
                    </div>
                  </Paper>
                );
              })}
            </div>
          )}
        </ScrollArea>

        <DialogFooter className="gap-2 pt-2">
          <Button type="button" size="sm" variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={submitting || !activeBatch || ratedCount === 0}
            data-testid="submit-worksheet-backfill-btn"
            onClick={() => void handleSubmitBackfill()}
          >
            <CheckCircle2 className="size-4" />
            <span>{submitting ? "正在同步复习进度..." : `提交回填（${ratedCount} 题）`}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
