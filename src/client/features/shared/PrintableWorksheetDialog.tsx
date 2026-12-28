import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckSquare, ClipboardCheck, FileText, Printer, Sparkles } from "lucide-react";
import { Paper } from "@/components/ui/paper";
import { toast } from "@/components/ui/sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  createPrintWorksheetApi,
  isLocalWorksheetBatch,
  type PrintWorksheetBatchRecord,
  type PrintWorksheetItemSnapshot,
  type PrintWorksheetScopeType,
} from "@/lib/paper-scan-worksheet-api";

export interface PrintableWorksheetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: "teacher" | "student" | "parent";
  scopeType: PrintWorksheetScopeType;
  defaultTitle: string;
  subtitle?: string;
  classId?: string;
  className?: string;
  studentUserId?: string;
  studentName?: string;
  items: PrintWorksheetItemSnapshot[];
  onBatchCreated?: (batch: PrintWorksheetBatchRecord) => void;
  onOpenBackfill?: (batch: PrintWorksheetBatchRecord) => void;
}

const BLANK_HEIGHT_OPTIONS = [
  { value: "24", label: "紧凑留白（24mm）" },
  { value: "36", label: "标准作答留白（36mm）" },
  { value: "52", label: "大题充裕留白（52mm）" },
];

export function PrintableWorksheetDialog({
  open,
  onOpenChange,
  role,
  scopeType,
  defaultTitle,
  subtitle,
  classId,
  className,
  studentUserId,
  studentName,
  items,
  onBatchCreated,
  onOpenBackfill,
}: PrintableWorksheetDialogProps) {
  const [title, setTitle] = useState(defaultTitle);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [includeAnswerSheet, setIncludeAnswerSheet] = useState(true);
  const [blankHeightMm, setBlankHeightMm] = useState<number>(36);
  const [printing, setPrinting] = useState(false);
  const [activeBatch, setActiveBatch] = useState<PrintWorksheetBatchRecord | null>(null);
  const prevOpenRef = useRef(false);
  const latestDefaultsRef = useRef({ defaultTitle, items });
  latestDefaultsRef.current = { defaultTitle, items };
  const printCleanupRef = useRef<(() => void) | null>(null);
  const printDelayTimerRef = useRef<number | null>(null);

  const cleanupPrintMode = useCallback(() => {
    if (printDelayTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(printDelayTimerRef.current);
      printDelayTimerRef.current = null;
    }
    const activeCleanup = printCleanupRef.current;
    printCleanupRef.current = null;
    if (activeCleanup) {
      activeCleanup();
    } else if (typeof document !== "undefined") {
      document.body?.classList?.remove("printing-worksheet");
    }
  }, []);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open) {
      cleanupPrintMode();
      return;
    }
    if (wasOpen) return;
    const { defaultTitle: nextTitle, items: nextItems } = latestDefaultsRef.current;
    setTitle(nextTitle);
    setSelectedIds(nextItems.slice(0, 20).map((it) => it.id));
    setIncludeAnswerSheet(true);
    setActiveBatch(null);
  }, [open, cleanupPrintMode]);

  useEffect(() => {
    return () => {
      cleanupPrintMode();
    };
  }, [cleanupPrintMode]);

  const selectedItems = useMemo(() => {
    const idSet = new Set(selectedIds);
    return items.filter((it) => idSet.has(it.id));
  }, [items, selectedIds]);

  const toggleItem = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      if (checked) {
        return prev.includes(id) ? prev : [...prev, id];
      }
      return prev.filter((x) => x !== id);
    });
  };

  const handleToggleAll = () => {
    if (selectedIds.length === items.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(items.map((it) => it.id));
    }
  };

  const triggerNativeWorksheetPrint = () => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    cleanupPrintMode();
    document.body?.classList?.add("printing-worksheet");

    const mediaQueryList =
      typeof window.matchMedia === "function" ? window.matchMedia("print") : null;
    let enteredPrintMedia = Boolean(mediaQueryList?.matches);
    let cleaned = false;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      document.body?.classList?.remove("printing-worksheet");
      window.removeEventListener("afterprint", cleanup);
      if (mediaQueryList && typeof mediaQueryList.removeEventListener === "function") {
        mediaQueryList.removeEventListener("change", handleMediaChange);
      }
      if (printCleanupRef.current === cleanup) {
        printCleanupRef.current = null;
      }
    };

    const handleMediaChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        enteredPrintMedia = true;
      } else if (enteredPrintMedia) {
        cleanup();
      }
    };

    printCleanupRef.current = cleanup;
    window.addEventListener("afterprint", cleanup);
    if (mediaQueryList && typeof mediaQueryList.addEventListener === "function") {
      mediaQueryList.addEventListener("change", handleMediaChange);
    }

    printDelayTimerRef.current = window.setTimeout(() => {
      printDelayTimerRef.current = null;
      if (typeof window.print === "function") {
        window.print();
      }
    }, 60);
  };

  const handleConfirmPrint = async () => {
    if (selectedItems.length === 0) {
      toast.error("请至少勾选 1 道题目后再生成打印卷");
      return;
    }
    setPrinting(true);
    try {
      const mistakeIds = selectedItems
        .map((it) => it.mistakeId)
        .filter((x): x is string => Boolean(x));

      const res = await createPrintWorksheetApi({
        scopeType,
        classId,
        studentUserId,
        title: title.trim() || defaultTitle,
        includeAnswerSheet,
        blankHeightMm,
        mistakeIds,
        items: selectedItems,
      });
      setActiveBatch(res.batch);
      onBatchCreated?.(res.batch);
      toast.success(`已生成打印批次 ${res.batch.batchCode}，正在调起 A4 打印预览`);
      triggerNativeWorksheetPrint();
    } catch {
      // 体验模式或离线时依然允许直接打印预览，不阻断纸面练习
      const fallbackBatch: PrintWorksheetBatchRecord = {
        id: `local_${Date.now()}`,
        batchCode: `PW-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-LOCAL`,
        schoolId: "",
        creatorUserId: "",
        creatorRole: role,
        scopeType,
        classId: classId ?? null,
        studentUserId: studentUserId ?? null,
        title: title.trim() || defaultTitle,
        includeAnswerSheet,
        blankHeightMm,
        mistakeIds: selectedItems.map((it) => it.mistakeId).filter((x): x is string => Boolean(x)),
        items: selectedItems,
        backfillStatus: "pending",
        backfilledCount: 0,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setActiveBatch(fallbackBatch);
      toast.info("当前网络或服务暂不可用，已为您直接打开本地 A4 打印视图（离线批次暂不支持线上回填）");
      triggerNativeWorksheetPrint();
    } finally {
      setPrinting(false);
    }
  };

  const roleHeaderTitle =
    role === "teacher"
      ? "全班高频错题 A4 讲评卷"
      : role === "parent"
        ? "孩子本周错题巩固卷（纸面陪练）"
        : "个人错题 A4 巩固练习卷";

  const answerSheetTitle =
    role === "teacher"
      ? "教师讲评参考答案与班级错因汇总页"
      : role === "parent"
        ? "独立家长核对答案与辅导解析页（请撕下保管）"
        : "独立参考答案与错因解析页";

  const isOfflineBatch = isLocalWorksheetBatch(activeBatch);
  const displayBatchCode = activeBatch?.batchCode ?? "打印时自动生成批次号";

  const printPortal =
    open && typeof document !== "undefined"
      ? createPortal(
          <div className="worksheet-print-portal" aria-hidden="true">
            <div className="worksheet-print-sheet">
              <div className="worksheet-print-header">
                <h1 className="worksheet-print-title">{title.trim() || defaultTitle}</h1>
                <div className="worksheet-print-meta">
                  <span>
                    {role === "teacher"
                      ? `班级：${className || "________"}   姓名：____________   学号：____________`
                      : `学生：${studentName || "____________"}   日期：____年__月__日`}
                  </span>
                  <span>
                    共 {selectedItems.length} 题 · 批次号：{displayBatchCode}
                  </span>
                </div>
              </div>

              <div>
                {selectedItems.map((item, idx) => (
                  <div key={`print-q-${item.id}`} className="worksheet-question-item">
                    <div style={{ fontWeight: 700, marginBottom: "4pt" }}>
                      {idx + 1}. 【{item.subject || "综合"} · {item.knowledgePoint || "核心考点"}】
                      {role === "teacher" && item.mistakeCount ? (
                        <span style={{ fontWeight: 400, marginLeft: "8pt", fontSize: "9.5pt" }}>
                          （班级易错 {item.mistakeCount} 人次）
                        </span>
                      ) : null}
                    </div>
                    <div style={{ whiteSpace: "pre-wrap" }}>{item.questionText}</div>
                    <div
                      style={{
                        minHeight: `${blankHeightMm}mm`,
                        marginTop: "6pt",
                        borderBottom: "1px dotted #bbbbbb",
                      }}
                    />
                  </div>
                ))}
              </div>

              {includeAnswerSheet ? (
                <div className="worksheet-answer-sheet">
                  <div className="worksheet-print-header">
                    <h2 className="worksheet-print-title">{answerSheetTitle}</h2>
                    <div className="worksheet-print-meta">
                      <span>对应试卷：{title.trim() || defaultTitle}</span>
                      <span>
                        批次号：{displayBatchCode}
                        {isOfflineBatch
                          ? "（本地离线打印卷，联网后重新生成即可线上回填）"
                          : "（重做后可按此批次一键回填掌握情况）"}
                      </span>
                    </div>
                  </div>
                  {selectedItems.map((item, idx) => (
                    <div key={`print-a-${item.id}`} className="worksheet-answer-item">
                      <div style={{ fontWeight: 700, marginBottom: "3pt" }}>
                        第 {idx + 1} 题 · {item.knowledgePoint || item.subject}
                        {role === "teacher" && item.studentRatio ? (
                          <span style={{ fontWeight: 400, marginLeft: "8pt" }}>
                            班级出错率约 {Math.round(item.studentRatio * 100)}%
                          </span>
                        ) : null}
                      </div>
                      <div>
                        <strong>参考答案：</strong>
                        {item.correctAnswer?.trim() || "略（请结合课堂笔记与教材例题核对）"}
                      </div>
                      {item.errorReason?.trim() ? (
                        <div style={{ marginTop: "3pt" }}>
                          <strong>原错因提示：</strong>
                          {item.errorReason}
                        </div>
                      ) : null}
                      {item.errorReasons && item.errorReasons.length > 0 ? (
                        <div style={{ marginTop: "3pt" }}>
                          <strong>班级高频错因：</strong>
                          {item.errorReasons.join("；")}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="flex max-h-[90vh] flex-col sm:max-w-3xl"
          data-testid="printable-worksheet-dialog"
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-hand text-xl text-ink">
              <Printer className="size-5 text-ink-you" />
              <span>{roleHeaderTitle}</span>
            </DialogTitle>
            <DialogDescription>
              {subtitle ||
                "采用 A4 防跨页截断排版，支持另存为 PDF 或直接打印；勾选独立答案页将自动另起新页，方便纸面作答后核对。"}
            </DialogDescription>
          </DialogHeader>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
            <div className="space-y-1.5 sm:col-span-6">
              <Label htmlFor="worksheet-title-input" className="text-xs font-bold text-ink">
                试卷标题
              </Label>
              <Input
                id="worksheet-title-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="输入打印卷标题"
                className="h-9 text-sm"
              />
            </div>
            <div className="space-y-1.5 sm:col-span-3">
              <Label htmlFor="worksheet-blank-select" className="text-xs font-bold text-ink">
                作答留白高度
              </Label>
              <Select
                value={String(blankHeightMm)}
                onValueChange={(v) => setBlankHeightMm(Number(v) || 36)}
              >
                <SelectTrigger id="worksheet-blank-select" className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {BLANK_HEIGHT_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-end sm:col-span-3">
              <div className="flex h-9 w-full items-center justify-between rounded-sm border border-line-soft bg-paper px-3">
                <Label htmlFor="worksheet-answer-switch" className="cursor-pointer text-xs font-medium text-ink">
                  独立答案解析页
                </Label>
                <Switch
                  id="worksheet-answer-switch"
                  checked={includeAnswerSheet}
                  onCheckedChange={setIncludeAnswerSheet}
                  data-testid="worksheet-answer-sheet-switch"
                />
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2 text-xs text-ink-muted">
              <Badge variant="secondary" className="tabular-nums">
                已选 {selectedItems.length} / {items.length} 题
              </Badge>
              {includeAnswerSheet ? (
                <Badge variant="outline">答案页将自动物理分页</Badge>
              ) : (
                <Badge variant="outline">仅打印空白练习卷</Badge>
              )}
              {activeBatch ? (
                <Badge variant={isOfflineBatch ? "outline" : "secondary"} className="font-mono">
                  {isOfflineBatch ? "本地离线打印" : `批次 ${activeBatch.batchCode}`}
                </Badge>
              ) : null}
            </div>
            <Button type="button" size="sm" variant="ghost" onClick={handleToggleAll}>
              <CheckSquare className="size-3.5" />
              <span>{selectedIds.length === items.length ? "取消全选" : "全选题目"}</span>
            </Button>
          </div>

          {isOfflineBatch ? (
            <Paper
              stock="slip"
              edge="cut"
              tilt={false}
              seed="worksheet-offline-banner"
              className="flex items-start gap-2 border-amber-500/40 bg-amber-50/70 px-3 py-2 text-xs text-ink dark:border-amber-500/50 dark:bg-amber-950/35"
              data-testid="worksheet-offline-notice"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-orange-text" />
              <span>
                当前为离线本地打印卷，仅支持直接打印或另存为 PDF，暂不支持线上登记掌握情况。请在网络恢复后重新生成打印批次再进行练后回填。
              </span>
            </Paper>
          ) : null}

          <Separator />

          <ScrollArea className="max-h-[44vh] min-h-[200px] pr-2">
            {items.length === 0 ? (
              <Paper stock="slip" edge="cut" tilt={false} seed="worksheet-empty" className="p-6 text-center">
                <FileText className="mx-auto size-8 text-ink-muted" />
                <p className="mt-2 text-sm font-medium text-ink">当前暂无可组卷的错题记录</p>
                <p className="mt-1 text-xs text-ink-muted">
                  完成作业批改或收录错题后，即可在此一键生成 A4 纸质巩固卷。
                </p>
              </Paper>
            ) : (
              <div className="space-y-2.5">
                {items.map((item, idx) => {
                  const checked = selectedIds.includes(item.id);
                  return (
                    <Paper
                      key={item.id}
                      stock="paper"
                      edge="cut"
                      tilt={false}
                      seed={`ws-item-${item.id}`}
                      className="flex items-start gap-3 p-3"
                    >
                      <Checkbox
                        id={`ws-chk-${item.id}`}
                        checked={checked}
                        onCheckedChange={(v) => toggleItem(item.id, v === true)}
                        className="mt-0.5"
                      />
                      <label htmlFor={`ws-chk-${item.id}`} className="min-w-0 flex-1 cursor-pointer space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-bold text-ink">第 {idx + 1} 题</span>
                          <Badge variant="outline" className="text-xs">
                            {item.subject || "综合"}
                          </Badge>
                          <Badge variant="secondary" className="text-xs">
                            {item.knowledgePoint || "核心考点"}
                          </Badge>
                          {role === "teacher" && item.mistakeCount ? (
                            <Badge variant="outline" className="text-xs text-red">
                              易错 {item.mistakeCount} 次
                            </Badge>
                          ) : null}
                        </div>
                        <p className="line-clamp-2 text-sm text-ink">{item.questionText}</p>
                        {item.errorReason ? (
                          <p className="text-xs text-ink-muted">错因提示：{item.errorReason}</p>
                        ) : null}
                      </label>
                    </Paper>
                  );
                })}
              </div>
            )}
          </ScrollArea>

          <DialogFooter className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div className="flex items-center gap-2 text-xs text-ink-muted">
              <Sparkles className="size-3.5 text-marker" />
              <span>打印时可在浏览器弹窗中选择「另存为 PDF」保存电子归档</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeBatch && !isOfflineBatch && onOpenBackfill && role !== "teacher" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="worksheet-open-backfill-btn"
                  onClick={() => {
                    onOpenChange(false);
                    onOpenBackfill(activeBatch);
                  }}
                >
                  <ClipboardCheck className="size-4" />
                  <span>练后登记掌握情况</span>
                </Button>
              ) : null}
              <Button type="button" size="sm" variant="outline" onClick={() => onOpenChange(false)}>
                关闭
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={printing || selectedItems.length === 0}
                data-testid="confirm-print-worksheet-btn"
                onClick={() => void handleConfirmPrint()}
              >
                <Printer className="size-4" />
                <span>{printing ? "正在生成批次..." : `生成并打印 A4 卷（${selectedItems.length} 题）`}</span>
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {printPortal}
    </>
  );
}
