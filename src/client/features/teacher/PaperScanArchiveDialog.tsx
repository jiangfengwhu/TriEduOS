import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileScan,
  Loader2,
  Sparkles,
  Upload,
  UserCheck,
} from "lucide-react";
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
import { uploadStorageFile } from "@/lib/api";
import { isAbortError, runWithConcurrency } from "@/lib/concurrency";
import {
  PAPER_SCAN_POLL_INTERVAL_MS,
  canConfirmPaperScanBatch,
  confirmPaperScanBatchApi,
  createPaperScanBatchApi,
  getPaperScanBatchApi,
  isPaperScanBatchProcessing,
  updatePaperScanBatchPagesApi,
  type PaperScanBatchDetail,
  type PaperScanFilePayload,
  type PaperScanPageRecord,
} from "@/lib/paper-scan-worksheet-api";

export interface PaperScanArchiveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assignmentId: string;
  assignmentTitle: string;
  onArchived?: (archivedCount: number, runBatchAiAfter: boolean) => void;
}

const UNASSIGNED_VALUE = "__unassigned__";
const SKIPPED_VALUE = "__skipped__";

function statusLabel(status: PaperScanPageRecord["matchStatus"]): {
  text: string;
  variant: "default" | "secondary" | "outline" | "destructive";
} {
  switch (status) {
    case "auto_matched":
      return { text: "已自动匹配", variant: "secondary" };
    case "manual_assigned":
      return { text: "人工已归属", variant: "default" };
    case "low_confidence":
      return { text: "待核对", variant: "outline" };
    case "skipped":
      return { text: "已跳过", variant: "outline" };
    default:
      return { text: "未识别", variant: "destructive" };
  }
}

export function PaperScanArchiveDialog({
  open,
  onOpenChange,
  assignmentId,
  assignmentTitle,
  onArchived,
}: PaperScanArchiveDialogProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ completed: number; total: number } | null>(
    null,
  );
  const [confirming, setConfirming] = useState(false);
  const [detail, setDetail] = useState<PaperScanBatchDetail | null>(null);
  const [pendingOverrides, setPendingOverrides] = useState<
    Record<string, { matchedStudentId: string | null; skipped: boolean }>
  >({});

  const isProcessing = isPaperScanBatchProcessing(detail?.batch);
  const pollingBatchId = open && isProcessing ? detail?.batch.id ?? null : null;

  useEffect(() => {
    if (!pollingBatchId) return;
    let cancelled = false;
    let inFlight = false;

    const pollOnce = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const latest = await getPaperScanBatchApi(pollingBatchId);
        if (cancelled) return;
        setDetail(latest);
        if (!isPaperScanBatchProcessing(latest.batch)) {
          if (latest.batch.ocrMode === "fallback_manual") {
            toast.info(
              `视觉识别已自动降级为手动核对：当前已匹配 ${latest.batch.matchedCount} / ${latest.pages.length} 页，可继续手动归属并归档`,
            );
          } else {
            toast.success(
              `后台识别已完成：共 ${latest.pages.length} 页，自动匹配 ${latest.summary.autoMatched} 页，待核对/未识别 ${latest.summary.lowConfidence + latest.summary.unmatched} 页`,
            );
          }
        }
      } catch {
        // 轮询瞬时网络波动不打断，等待下一次轮询重试
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(() => {
      void pollOnce();
    }, PAPER_SCAN_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pollingBatchId]);

  useEffect(() => {
    if (!open && uploadAbortRef.current) {
      uploadAbortRef.current.abort();
      uploadAbortRef.current = null;
    }
  }, [open]);

  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
      uploadAbortRef.current = null;
    };
  }, []);

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList).slice(0, 100);
    uploadAbortRef.current?.abort();
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setUploading(true);
    setUploadProgress({ completed: 0, total: files.length });
    try {
      const results = await runWithConcurrency(
        files,
        async (file, _idx, signal): Promise<PaperScanFilePayload> => {
          const res = await uploadStorageFile({
            file,
            category: "homework",
            scopeId: assignmentId,
            signal,
          });
          return {
            fileKey: res.object.key,
            filename: file.name,
            contentType: file.type || "image/jpeg",
          };
        },
        {
          concurrency: 4,
          signal: controller.signal,
          onProgress: (completed, total) => {
            if (!controller.signal.aborted) {
              setUploadProgress({ completed, total });
            }
          },
        },
      );

      if (controller.signal.aborted) return;

      const uploaded: PaperScanFilePayload[] = [];
      const failedNames: string[] = [];
      results.forEach((entry, idx) => {
        if (entry.status === "fulfilled") {
          uploaded.push(entry.value);
        } else if (!isAbortError(entry.reason)) {
          failedNames.push(files[idx]?.name || `第 ${idx + 1} 张`);
        }
      });

      if (uploaded.length === 0) {
        toast.error(
          failedNames.length > 0
            ? `${failedNames.length} 张答卷上传失败，请检查网络或文件格式后重试`
            : "上传或识别纸质答卷失败，请稍后重试",
        );
        return;
      }

      const batchRes = await createPaperScanBatchApi(assignmentId, uploaded);
      if (controller.signal.aborted) return;

      setDetail(batchRes);
      setPendingOverrides({});
      if (isPaperScanBatchProcessing(batchRes.batch)) {
        toast.info(
          `已提交 ${batchRes.pages.length} 页答卷，正在后台自动识别学号与姓名，请稍候...`,
        );
      } else {
        toast.success(
          `已识别 ${batchRes.pages.length} 页答卷：自动匹配 ${batchRes.summary.autoMatched} 页，待核对/未识别 ${batchRes.summary.lowConfidence + batchRes.summary.unmatched} 页`,
        );
      }
      if (failedNames.length > 0) {
        const preview = failedNames.slice(0, 3).join("、");
        const suffix = failedNames.length > 3 ? ` 等 ${failedNames.length} 张` : "";
        toast.warning(`有 ${failedNames.length} 张答卷上传失败（${preview}${suffix}），其余已成功归档识别`);
      }
    } catch (err) {
      if (controller.signal.aborted || isAbortError(err)) return;
      toast.error(err instanceof Error ? err.message : "上传或识别纸质答卷失败，请稍后重试");
    } finally {
      if (uploadAbortRef.current === controller) {
        uploadAbortRef.current = null;
        setUploading(false);
        setUploadProgress(null);
      }
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const getEffectiveValue = (page: PaperScanPageRecord): string => {
    const override = pendingOverrides[page.id];
    if (override) {
      if (override.skipped) return SKIPPED_VALUE;
      return override.matchedStudentId || UNASSIGNED_VALUE;
    }
    if (page.matchStatus === "skipped") return SKIPPED_VALUE;
    return page.matchedStudentId || UNASSIGNED_VALUE;
  };

  const handleAssignPage = (pageId: string, value: string) => {
    setPendingOverrides((prev) => ({
      ...prev,
      [pageId]:
        value === SKIPPED_VALUE
          ? { matchedStudentId: null, skipped: true }
          : value === UNASSIGNED_VALUE
            ? { matchedStudentId: null, skipped: false }
            : { matchedStudentId: value, skipped: false },
    }));
  };

  const handleConfirmArchive = async (runBatchAiAfter: boolean) => {
    if (!detail) return;
    setConfirming(true);
    try {
      const overrideEntries = Object.entries(pendingOverrides).map(([pageId, val]) => ({
        pageId,
        matchedStudentId: val.matchedStudentId,
        skipped: val.skipped,
      }));
      if (overrideEntries.length > 0) {
        const updated = await updatePaperScanBatchPagesApi(detail.batch.id, overrideEntries);
        setDetail(updated);
        setPendingOverrides({});
      }
      const confirmed = await confirmPaperScanBatchApi(detail.batch.id);
      toast.success(
        `已归档 ${confirmed.submissions.length} 位学生的纸质答卷到批改队列${runBatchAiAfter ? "，即将启动批量 AI 预批" : ""}`,
      );
      onArchived?.(confirmed.submissions.length, runBatchAiAfter);
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "归档纸质答卷失败，请检查是否至少归属 1 位学生");
    } finally {
      setConfirming(false);
    }
  };

  const assignableCount = detail
    ? detail.pages.filter((p) => {
        const val = getEffectiveValue(p);
        return val !== UNASSIGNED_VALUE && val !== SKIPPED_VALUE;
      }).length
    : 0;
  const canConfirm = canConfirmPaperScanBatch(detail, assignableCount, confirming);
  const progressPercent =
    detail && detail.pages.length > 0
      ? Math.min(100, Math.round((detail.batch.matchedCount / detail.pages.length) * 100))
      : 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[90vh] flex-col sm:max-w-3xl"
        data-testid="paper-scan-archive-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-xl text-ink">
            <FileScan className="size-5 text-ink-you" />
            <span>批量扫卷归档 · 《{assignmentTitle}》</span>
          </DialogTitle>
          <DialogDescription>
            一次性拖入或选择多张纸质作业照片/扫描件，系统自动识别学号与姓名匹配班级花名册，支持人工改派与多页合并至同一学生。
          </DialogDescription>
        </DialogHeader>

        <Paper
          stock="slip"
          edge="cut"
          tilt={false}
          seed="paper-scan-upload-zone"
          className="flex flex-wrap items-center justify-between gap-3 p-4"
        >
          <div className="space-y-1">
            <p className="text-sm font-bold text-ink">上传全班纸质答卷扫描件（支持 PNG / JPG / PDF）</p>
            <p className="text-xs text-ink-muted">
              建议高拍仪或手机连拍后一次多选上传；同一学生有多页答卷时，归属为同一姓名即可自动合并。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,.pdf"
              className="hidden"
              onChange={(e) => void handleFilesSelected(e.target.files)}
              data-testid="paper-scan-file-input"
            />
            <Button
              type="button"
              size="sm"
              disabled={uploading}
              data-testid="paper-scan-upload-btn"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="size-4" />
              <span>
                {uploading
                  ? uploadProgress
                    ? `上传中 (${uploadProgress.completed}/${uploadProgress.total})...`
                    : "正在上传并识别..."
                  : detail
                    ? "重新批量上传"
                    : "选择答卷图片/PDF"}
              </span>
            </Button>
          </div>
        </Paper>

        {detail ? (
          <>
            {isProcessing ? (
              <Paper
                stock="slip"
                edge="cut"
                tilt={false}
                seed="paper-scan-processing-banner"
                className="space-y-2 p-3"
                data-testid="paper-scan-processing-banner"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-1.5 font-bold text-ink">
                    <Loader2 className="size-4 animate-spin text-ink-you" />
                    <span>正在后台并发识别卷头学号与姓名，识别完成后即可确认归档</span>
                  </span>
                  <span className="tabular-nums text-ink-soft">
                    已匹配 {detail.batch.matchedCount} / {detail.pages.length} 页（{progressPercent}%）
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink/10">
                  <div
                    className="h-full rounded-full bg-ink-you transition-[width] duration-300"
                    style={{ width: `${Math.max(progressPercent, 8)}%` }}
                  />
                </div>
              </Paper>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary" className="tabular-nums">
                  共 {detail.pages.length} 页
                </Badge>
                {isProcessing ? (
                  <Badge variant="outline" className="tabular-nums">
                    识别中
                  </Badge>
                ) : null}
                <Badge variant="secondary" className="tabular-nums">
                  已自动匹配 {detail.summary.autoMatched}
                </Badge>
                <Badge variant="outline" className="tabular-nums">
                  待核对 {detail.summary.lowConfidence}
                </Badge>
                <Badge variant="destructive" className="tabular-nums">
                  未识别 {detail.summary.unmatched}
                </Badge>
              </div>
              {!isProcessing && detail.batch.ocrMode === "fallback_manual" ? (
                <span className="flex items-center gap-1 text-xs text-ink-muted">
                  <AlertTriangle className="size-3.5 text-marker" />
                  <span>当前已切换为手动核对模式，已按文件名自动预匹配并支持人工快速归属</span>
                </span>
              ) : null}
            </div>

            <Separator />

            <ScrollArea className="max-h-[42vh] min-h-[180px] pr-2">
              <div className="space-y-2.5">
                {detail.pages.map((page, idx) => {
                  const badge = statusLabel(page.matchStatus);
                  const val = getEffectiveValue(page);
                  return (
                    <Paper
                      key={page.id}
                      stock="paper"
                      edge="cut"
                      tilt={false}
                      seed={`scan-pg-${page.id}`}
                      className="flex flex-wrap items-center justify-between gap-3 p-3"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-bold text-ink">第 {idx + 1} 页</span>
                          <span className="truncate text-xs text-ink-soft">{page.filename}</span>
                          <Badge variant={badge.variant} className="text-xs">
                            {badge.text}
                          </Badge>
                        </div>
                        <p className="text-xs text-ink-muted">
                          识别线索：
                          {page.detectedStudentNo ? `学号 ${page.detectedStudentNo}` : "未检出学号"}
                          {" · "}
                          {page.detectedStudentName ? `姓名 ${page.detectedStudentName}` : "未检出姓名"}
                        </p>
                      </div>

                      <div className="w-full sm:w-56">
                        <Select value={val} onValueChange={(next) => handleAssignPage(page.id, next)}>
                          <SelectTrigger className="h-9 text-xs" data-testid={`scan-assign-${page.id}`}>
                            <SelectValue placeholder="选择归属学生" />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={UNASSIGNED_VALUE}>未归属（暂不入库）</SelectItem>
                            <SelectItem value={SKIPPED_VALUE}>跳过此页（空白/缺考）</SelectItem>
                            {detail.roster.map((st) => (
                              <SelectItem key={st.studentId} value={st.studentId}>
                                {st.displayName}
                                {st.studentNo ? ` (${st.studentNo})` : ""}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </Paper>
                  );
                })}
              </div>
            </ScrollArea>
          </>
        ) : (
          <div className="py-6 text-center text-xs text-ink-muted">
            <UserCheck className="mx-auto mb-2 size-7 text-ink-muted" />
            上传答卷后将在此展示「已自动匹配 / 待核对 / 未识别」核对清单，确认后一键入库并支持批量 AI 预批。
          </div>
        )}

        <DialogFooter className="flex flex-wrap items-center justify-end gap-2 pt-2">
          <Button type="button" size="sm" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!canConfirm}
            data-testid="confirm-paper-scan-archive-btn"
            onClick={() => void handleConfirmArchive(false)}
          >
            <CheckCircle2 className="size-4" />
            <span>
              {confirming
                ? "正在归档..."
                : isProcessing
                  ? "识别中，暂不可归档"
                  : `仅确认归档（${assignableCount} 页）`}
            </span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!canConfirm}
            data-testid="confirm-paper-scan-and-ai-btn"
            onClick={() => void handleConfirmArchive(true)}
          >
            <Sparkles className="size-4" />
            <span>{isProcessing ? "等待识别完成..." : "确认归档并启动批量 AI 预批"}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
