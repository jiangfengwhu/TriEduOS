import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  UserCheck,
  UserX,
  Users,
  X,
} from "lucide-react";
import type {
  GradebookAssignmentSummary,
  GradebookStudentRow,
  HomeSchoolContactParent,
} from "@shared/types";
import {
  createBatchIdempotencyKey,
  extractFailedBatchRecipients,
  fetchTeacherMessageThreads,
  formatBatchRateLimitMessage,
  getBatchRecipientKey,
  isBatchRateLimitError,
  mergeBatchResultsWithResponse,
  sendDirectMessageApi,
  sendTeacherBatchMessagesApi,
  type BatchRecipientResultState,
  type BatchSummaryState,
} from "@/api";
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
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import { runWithConcurrency } from "@/lib/concurrency";
import {
  buildGradebookRecipientRows,
  buildParentBatchRecipients,
  countDraftGradeRecipients,
  extractFailedStudentRecipients,
  filterStudentsByGradebookCondition,
  getGradebookMessageTemplate,
  GRADEBOOK_MESSAGE_CONDITION_OPTIONS,
  GRADEBOOK_STATUS_FILTER_LABELS,
  renderStudentDirectMessageText,
  shouldShowDraftGradeLeakWarning,
  type GradebookDeliveryChannel,
  type GradebookMessageCondition,
  type GradebookRecipientRow,
  type GradebookStudentNoticeResultState,
  type GradebookTemplateLocale,
} from "./gradebook-batch-messaging";

export interface GradebookBatchMessageDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  classId: string;
  className: string;
  assignments: GradebookAssignmentSummary[];
  allStudents: GradebookStudentRow[];
  filteredStudents: GradebookStudentRow[];
  activeStatusFilter: string;
  initialCondition: GradebookMessageCondition;
  initialAssignmentId: string | null;
}

const DELIVERY_CHANNEL_OPTIONS: Array<{
  value: GradebookDeliveryChannel;
  label: string;
  hint: string;
}> = [
  { value: "parents", label: "家长私信", hint: "经批量家校私信接口投递" },
  { value: "students", label: "学生站内通知", hint: "直接推送到学生应用内消息" },
  { value: "both", label: "家长 + 学生同步", hint: "同时触达已绑定家长与学生本人" },
];

export function GradebookBatchMessageDialog({
  open,
  onOpenChange,
  classId,
  className,
  assignments,
  allStudents,
  filteredStudents,
  activeStatusFilter,
  initialCondition,
  initialAssignmentId,
}: GradebookBatchMessageDialogProps) {
  const { guardWrite } = useRoleSandboxWriteGuard("教师");

  const [condition, setCondition] = useState<GradebookMessageCondition>(initialCondition);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string>(
    initialAssignmentId ?? assignments[0]?.id ?? "",
  );
  const [scoreThresholdInput, setScoreThresholdInput] = useState<string>("60");
  const [channel, setChannel] = useState<GradebookDeliveryChannel>("parents");
  const [templateLocale, setTemplateLocale] = useState<GradebookTemplateLocale>("zh-CN");
  const [subject, setSubject] = useState<string>("");
  const [body, setBody] = useState<string>("");
  const [recipientSearch, setRecipientSearch] = useState<string>("");
  const [userEditedMessage, setUserEditedMessage] = useState<boolean>(false);

  // Parent-student mapping loaded from GET /api/teacher/messages/threads?classId=...
  const [contacts, setContacts] = useState<HomeSchoolContactParent[]>([]);
  const [loadingContacts, setLoadingContacts] = useState<boolean>(false);
  const [contactsError, setContactsError] = useState<string | null>(null);

  // Selected students in recipient confirmation list
  const [selectedStudentIds, setSelectedStudentIds] = useState<Set<string>>(() => new Set());

  // Sending & result tracking
  const [sending, setSending] = useState<boolean>(false);
  const [rateLimitHint, setRateLimitHint] = useState<string | null>(null);
  const [parentResults, setParentResults] = useState<Record<string, BatchRecipientResultState>>({});
  const [parentSummary, setParentSummary] = useState<BatchSummaryState | null>(null);
  const [skippedUnboundCount, setSkippedUnboundCount] = useState<number>(0);
  const [studentResults, setStudentResults] = useState<
    Record<string, GradebookStudentNoticeResultState>
  >({});
  const [hasSubmittedOnce, setHasSubmittedOnce] = useState<boolean>(false);

  const sendingRef = useRef<boolean>(false);

  const activeAssignment = useMemo(
    () => assignments.find((a) => a.id === selectedAssignmentId) ?? null,
    [assignments, selectedAssignmentId],
  );

  const parsedThreshold = useMemo(() => {
    const trimmed = scoreThresholdInput.trim();
    if (!trimmed) return null;
    const val = Number(trimmed);
    return Number.isFinite(val) ? val : null;
  }, [scoreThresholdInput]);

  const activeFilterLabel = useMemo(() => {
    const meta = GRADEBOOK_STATUS_FILTER_LABELS[activeStatusFilter] ?? GRADEBOOK_STATUS_FILTER_LABELS.all;
    return meta.zh;
  }, [activeStatusFilter]);

  const loadParentContacts = useCallback(
    async (signal?: AbortSignal) => {
      if (!classId) return;
      setLoadingContacts(true);
      setContactsError(null);
      try {
        const res = await fetchTeacherMessageThreads(classId, signal);
        if (signal?.aborted) return;
        setContacts(res.contacts ?? []);
      } catch (err) {
        if (signal?.aborted) return;
        setContactsError(err instanceof Error ? err.message : "加载家长绑定关系失败");
      } finally {
        if (!signal?.aborted) {
          setLoadingContacts(false);
        }
      }
    },
    [classId],
  );

  // Sync initial trigger props when dialog opens
  useEffect(() => {
    if (!open) return;
    const resolvedAsgId = initialAssignmentId ?? assignments[0]?.id ?? "";
    const resolvedAsg = assignments.find((a) => a.id === resolvedAsgId) ?? null;
    const defaultThreshold =
      initialCondition === "score_above"
        ? String(Math.round((resolvedAsg?.maxScore ?? 100) * 0.9))
        : String(Math.round((resolvedAsg?.maxScore ?? 100) * 0.6));

    setCondition(initialCondition);
    setSelectedAssignmentId(resolvedAsgId);
    setScoreThresholdInput(defaultThreshold);
    setChannel("parents");
    setTemplateLocale("zh-CN");
    setRecipientSearch("");
    setUserEditedMessage(false);
    setRateLimitHint(null);
    setParentResults({});
    setParentSummary(null);
    setSkippedUnboundCount(0);
    setStudentResults({});
    setHasSubmittedOnce(false);

    const tpl = getGradebookMessageTemplate({
      condition: initialCondition,
      locale: "zh-CN",
      assignmentTitle: resolvedAsg?.titleZh,
      scoreThreshold: Number(defaultThreshold),
      statusFilterKey: activeStatusFilter,
    });
    setSubject(tpl.subject);
    setBody(tpl.body);

    const controller = new AbortController();
    void loadParentContacts(controller.signal);
    return () => controller.abort();
  }, [open, initialCondition, initialAssignmentId, assignments, activeStatusFilter, loadParentContacts]);

  // Matched students for current condition + assignment + threshold
  const matchedStudents = useMemo(
    () =>
      filterStudentsByGradebookCondition({
        allStudents,
        filteredStudents,
        condition,
        assignmentId: condition === "filtered_roster" ? null : selectedAssignmentId || null,
        scoreThreshold: parsedThreshold,
      }),
    [allStudents, filteredStudents, condition, selectedAssignmentId, parsedThreshold],
  );

  const recipientRows = useMemo(
    () =>
      buildGradebookRecipientRows({
        students: matchedStudents,
        contacts,
        assignment: condition === "filtered_roster" ? null : activeAssignment,
        condition,
        activeFilterLabel,
      }),
    [matchedStudents, contacts, activeAssignment, condition, activeFilterLabel],
  );

  // Reset selected checkboxes to all matched students whenever condition/assignment/threshold changes
  useEffect(() => {
    setSelectedStudentIds(new Set(matchedStudents.map((s) => s.studentId)));
    setParentResults({});
    setParentSummary(null);
    setSkippedUnboundCount(0);
    setStudentResults({});
    setHasSubmittedOnce(false);
    setRateLimitHint(null);
  }, [matchedStudents]);

  // Auto-update template when condition/assignment/locale changes unless user manually edited
  useEffect(() => {
    if (!open || userEditedMessage) return;
    const tpl = getGradebookMessageTemplate({
      condition,
      locale: templateLocale,
      assignmentTitle:
        templateLocale === "en"
          ? activeAssignment?.titleEn || activeAssignment?.titleZh
          : activeAssignment?.titleZh,
      scoreThreshold: parsedThreshold,
      statusFilterKey: activeStatusFilter,
    });
    setSubject(tpl.subject);
    setBody(tpl.body);
  }, [
    open,
    userEditedMessage,
    condition,
    templateLocale,
    activeAssignment,
    parsedThreshold,
    activeStatusFilter,
  ]);

  const visibleRecipientRows = useMemo(() => {
    const q = recipientSearch.trim().toLowerCase();
    if (!q) return recipientRows;
    return recipientRows.filter(
      (row) =>
        row.studentName.toLowerCase().includes(q) ||
        row.studentNameEn.toLowerCase().includes(q) ||
        row.parents.some((p) => p.parentName.toLowerCase().includes(q)),
    );
  }, [recipientRows, recipientSearch]);

  const selectedRows = useMemo(
    () => recipientRows.filter((r) => selectedStudentIds.has(r.studentId)),
    [recipientRows, selectedStudentIds],
  );

  const parentPlan = useMemo(
    () => buildParentBatchRecipients(recipientRows, selectedStudentIds, classId),
    [recipientRows, selectedStudentIds, classId],
  );

  const draftWarningVisible = useMemo(
    () => shouldShowDraftGradeLeakWarning(condition, selectedRows),
    [condition, selectedRows],
  );
  const draftSelectedCount = useMemo(
    () => countDraftGradeRecipients(selectedRows),
    [selectedRows],
  );

  const allContactsForRetry = useMemo(() => {
    const list: Array<{ studentId: string; parentId: string; classId?: string; label: string }> = [];
    const seen = new Set<string>();
    for (const row of recipientRows) {
      for (const p of row.parents) {
        const k = getBatchRecipientKey(row.studentId, p.parentId);
        if (seen.has(k)) continue;
        seen.add(k);
        list.push({
          studentId: row.studentId,
          parentId: p.parentId,
          classId: p.classId || classId || undefined,
          label: `${row.studentName}（${p.parentName}）`,
        });
      }
    }
    return list;
  }, [recipientRows, classId]);

  const failedParentItems = useMemo(
    () => extractFailedBatchRecipients(allContactsForRetry, parentResults),
    [allContactsForRetry, parentResults],
  );

  const failedStudentItems = useMemo(
    () => extractFailedStudentRecipients(recipientRows, studentResults),
    [recipientRows, studentResults],
  );

  const studentSummary = useMemo(() => {
    let sent = 0;
    let failed = 0;
    for (const val of Object.values(studentResults)) {
      if (val.status === "sent") sent += 1;
      else if (val.status === "failed") failed += 1;
    }
    return { sent, failed, total: sent + failed };
  }, [studentResults]);

  const handleToggleStudent = useCallback((studentId: string, checked: boolean) => {
    setSelectedStudentIds((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(studentId);
      } else {
        next.delete(studentId);
      }
      return next;
    });
  }, []);

  const handleSelectAllVisible = useCallback(() => {
    setSelectedStudentIds((prev) => {
      const next = new Set(prev);
      for (const row of visibleRecipientRows) {
        next.add(row.studentId);
      }
      return next;
    });
  }, [visibleRecipientRows]);

  const handleClearSelection = useCallback(() => {
    setSelectedStudentIds(new Set());
  }, []);

  const handleConditionChange = useCallback(
    (nextCond: GradebookMessageCondition) => {
      setCondition(nextCond);
      if (nextCond === "score_above") {
        setScoreThresholdInput(String(Math.round((activeAssignment?.maxScore ?? 100) * 0.9)));
      } else if (nextCond === "score_below") {
        setScoreThresholdInput(String(Math.round((activeAssignment?.maxScore ?? 100) * 0.6)));
      }
    },
    [activeAssignment],
  );

  const handleApplyTemplate = useCallback(() => {
    const tpl = getGradebookMessageTemplate({
      condition,
      locale: templateLocale,
      assignmentTitle:
        templateLocale === "en"
          ? activeAssignment?.titleEn || activeAssignment?.titleZh
          : activeAssignment?.titleZh,
      scoreThreshold: parsedThreshold,
      statusFilterKey: activeStatusFilter,
    });
    setSubject(tpl.subject);
    setBody(tpl.body);
    setUserEditedMessage(false);
    toast.success(templateLocale === "en" ? "Applied English template" : "已套用当前条件话术模板");
  }, [condition, templateLocale, activeAssignment, parsedThreshold, activeStatusFilter]);

  const executeStudentDelivery = useCallback(
    async (
      targets: readonly GradebookRecipientRow[],
      subjectTpl: string,
      bodyTpl: string,
      prevMap: Record<string, GradebookStudentNoticeResultState>,
    ) => {
      const nextMap: Record<string, GradebookStudentNoticeResultState> = { ...prevMap };
      let hitRateLimit: unknown = null;

      await runWithConcurrency(
        targets,
        async (row) => {
          const renderedSubject = renderStudentDirectMessageText(subjectTpl, templateLocale, {
            studentName: templateLocale === "en" ? row.studentNameEn : row.studentName,
            className,
          });
          const renderedBody = renderStudentDirectMessageText(bodyTpl, templateLocale, {
            studentName: templateLocale === "en" ? row.studentNameEn : row.studentName,
            className,
          });
          try {
            const res = await sendDirectMessageApi(
              {
                recipientId: row.studentId,
                studentId: row.studentId,
                subject: renderedSubject,
                body: renderedBody,
              },
              { idempotencyKey: createBatchIdempotencyKey() },
            );
            nextMap[row.studentId] = {
              status: "sent",
              messageId: res.message?.id,
            };
          } catch (err) {
            if (isBatchRateLimitError(err)) {
              hitRateLimit = err;
            }
            nextMap[row.studentId] = {
              status: "failed",
              error: err instanceof Error ? err.message : "站内通知发送失败",
            };
          }
        },
        { concurrency: 4 },
      );

      setStudentResults(nextMap);
      return { nextMap, hitRateLimit };
    },
    [className, templateLocale],
  );

  const handleSend = useCallback(async () => {
    if (sendingRef.current) return;
    const trimmedSubject = subject.trim() || `${className}学习通知`;
    const trimmedBody = body.trim();
    if (!trimmedBody) {
      toast.error("请先填写通知正文内容");
      return;
    }
    if (selectedRows.length === 0) {
      toast.error("请至少勾选一名收件学生");
      return;
    }
    const wantParents = channel === "parents" || channel === "both";
    const wantStudents = channel === "students" || channel === "both";

    if (wantParents && !wantStudents && parentPlan.recipients.length === 0) {
      toast.error("当前勾选的学生均未绑定家长，请切换为学生站内通知或调整名单");
      return;
    }
    if (!guardWrite("成绩册按条件群发通知")) return;

    sendingRef.current = true;
    setSending(true);
    setRateLimitHint(null);
    setHasSubmittedOnce(true);

    try {
      let nextParentSummary: BatchSummaryState | null = null;
      let studentSentCount = 0;
      let studentFailCount = 0;

      if (wantParents) {
        setSkippedUnboundCount(parentPlan.skippedUnboundStudents.length);
        if (parentPlan.recipients.length > 0) {
          try {
            const res = await sendTeacherBatchMessagesApi({
              idempotencyKey: createBatchIdempotencyKey(),
              recipients: parentPlan.recipients,
              subjectTemplate: trimmedSubject,
              bodyTemplate: trimmedBody,
              locale: templateLocale,
            });
            const merged = mergeBatchResultsWithResponse({}, res);
            setParentResults(merged.nextResults);
            setParentSummary(merged.summary);
            nextParentSummary = merged.summary;
          } catch (err) {
            if (isBatchRateLimitError(err)) {
              const msg = formatBatchRateLimitMessage(err, templateLocale);
              setRateLimitHint(msg);
              toast.error(msg);
            } else {
              const errMsg = err instanceof Error ? err.message : "家长批量私信发送失败";
              const failedMap: Record<string, BatchRecipientResultState> = {};
              for (const rec of parentPlan.recipients) {
                failedMap[getBatchRecipientKey(rec.studentId, rec.parentId)] = {
                  status: "failed",
                  error: errMsg,
                };
              }
              setParentResults(failedMap);
              setParentSummary({
                batchId: "",
                idempotencyKey: "",
                totalCount: parentPlan.recipients.length,
                sentCount: 0,
                failedCount: parentPlan.recipients.length,
                status: "failed",
                idempotentReplay: false,
              });
              toast.error(errMsg);
            }
          }
        } else {
          setParentResults({});
          setParentSummary(null);
        }
      } else {
        setParentResults({});
        setParentSummary(null);
        setSkippedUnboundCount(0);
      }

      if (wantStudents) {
        const { nextMap, hitRateLimit } = await executeStudentDelivery(
          selectedRows,
          trimmedSubject,
          trimmedBody,
          {},
        );
        for (const val of Object.values(nextMap)) {
          if (val.status === "sent") studentSentCount += 1;
          else if (val.status === "failed") studentFailCount += 1;
        }
        if (hitRateLimit) {
          setRateLimitHint(formatBatchRateLimitMessage(hitRateLimit, templateLocale));
        }
      } else {
        setStudentResults({});
      }

      const totalSent = (nextParentSummary?.sentCount ?? 0) + studentSentCount;
      const totalFailed = (nextParentSummary?.failedCount ?? 0) + studentFailCount;
      if (totalSent > 0 && totalFailed === 0) {
        toast.success(`发送完成：共成功触达 ${totalSent} 条通知`);
      } else if (totalSent > 0 && totalFailed > 0) {
        toast.warning(`部分发送成功：成功 ${totalSent} 条，失败 ${totalFailed} 条，可一键重试失败项`);
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, [
    subject,
    body,
    className,
    selectedRows,
    channel,
    parentPlan,
    guardWrite,
    templateLocale,
    executeStudentDelivery,
  ]);

  const handleRetryFailed = useCallback(async () => {
    if (sendingRef.current) return;
    if (failedParentItems.length === 0 && failedStudentItems.length === 0) return;
    if (!guardWrite("重试发送失败的通知")) return;

    const trimmedSubject = subject.trim() || `${className}学习通知`;
    const trimmedBody = body.trim();
    if (!trimmedBody) return;

    sendingRef.current = true;
    setSending(true);
    setRateLimitHint(null);

    try {
      if (failedParentItems.length > 0) {
        try {
          const res = await sendTeacherBatchMessagesApi({
            idempotencyKey: createBatchIdempotencyKey(),
            recipients: failedParentItems.map((item) => ({
              studentId: item.studentId,
              parentId: item.parentId,
              classId: item.classId,
            })),
            subjectTemplate: trimmedSubject,
            bodyTemplate: trimmedBody,
            locale: templateLocale,
          });
          const merged = mergeBatchResultsWithResponse(parentResults, res);
          setParentResults(merged.nextResults);
          setParentSummary(merged.summary);
        } catch (err) {
          if (isBatchRateLimitError(err)) {
            const msg = formatBatchRateLimitMessage(err, templateLocale);
            setRateLimitHint(msg);
            toast.error(msg);
          } else {
            toast.error(err instanceof Error ? err.message : "重试家长批量私信失败");
          }
        }
      }

      if (failedStudentItems.length > 0) {
        const { hitRateLimit } = await executeStudentDelivery(
          failedStudentItems,
          trimmedSubject,
          trimmedBody,
          studentResults,
        );
        if (hitRateLimit) {
          setRateLimitHint(formatBatchRateLimitMessage(hitRateLimit, templateLocale));
        }
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }, [
    failedParentItems,
    failedStudentItems,
    guardWrite,
    subject,
    body,
    className,
    templateLocale,
    parentResults,
    executeStudentDelivery,
    studentResults,
  ]);

  const activeConditionOption = useMemo(
    () => GRADEBOOK_MESSAGE_CONDITION_OPTIONS.find((opt) => opt.value === condition),
    [condition],
  );

  const canSubmit =
    !sending &&
    body.trim().length > 0 &&
    selectedRows.length > 0 &&
    (channel !== "parents" || parentPlan.recipients.length > 0);

  const totalFailedCount = failedParentItems.length + failedStudentItems.length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        rules="none"
        data-layout-mode="workspace"
        data-testid="gradebook-batch-message-dialog"
        className="max-w-5xl p-5 sm:p-6"
      >
        <DialogHeader className="space-y-1">
          <DialogTitle className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
            <Send className="size-4 text-ink-you" />
            <span>按条件通知学生 / 家长</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-muted">
            在《{className}》成绩册原地按提交状态、分数区间或当前筛选名单精准触达，关闭弹窗后保持原筛选与滚动位置不变。
          </DialogDescription>
        </DialogHeader>

        {/* 一、条件筛选区 */}
        <div
          className="space-y-3 rounded-sm border border-line-soft bg-paper-shade/40 p-3"
          data-testid="gradebook-batch-condition-section"
        >
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="群发筛选条件">
              {GRADEBOOK_MESSAGE_CONDITION_OPTIONS.map((opt) => {
                const disabled = opt.requiresAssignment && assignments.length === 0;
                return (
                  <Button
                    key={opt.value}
                    type="button"
                    size="sm"
                    disabled={disabled || sending}
                    variant={condition === opt.value ? "default" : "outline"}
                    aria-pressed={condition === opt.value}
                    data-testid={`gradebook-batch-cond-${opt.value}`}
                    onClick={() => handleConditionChange(opt.value)}
                    className="h-8 px-2.5 text-xs"
                  >
                    {opt.label}
                  </Button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {activeConditionOption?.requiresAssignment ? (
              <div className="flex min-w-[220px] flex-1 items-center gap-2">
                <Label htmlFor="gradebook-batch-asg-select" className="shrink-0 text-xs text-ink-muted">
                  目标作业
                </Label>
                <Select
                  value={selectedAssignmentId}
                  onValueChange={(val) => setSelectedAssignmentId(val)}
                  disabled={sending}
                >
                  <SelectTrigger
                    id="gradebook-batch-asg-select"
                    data-testid="gradebook-batch-assignment-select"
                    className="h-8 text-xs"
                  >
                    <SelectValue placeholder="请选择作业列" />
                  </SelectTrigger>
                  <SelectContent>
                    {assignments.map((asg) => (
                      <SelectItem key={asg.id} value={asg.id} className="text-xs">
                        {asg.titleZh}（满分 {asg.maxScore}）
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs text-ink-muted">
                <Users className="size-3.5 text-ink-you" />
                <span>
                  当前引用成绩册顶栏筛选结果：<strong className="text-ink">{activeFilterLabel}</strong>（共{" "}
                  {filteredStudents.length} 人）
                </span>
              </div>
            )}

            {activeConditionOption?.requiresThreshold ? (
              <div className="flex items-center gap-2">
                <Label htmlFor="gradebook-batch-threshold" className="shrink-0 text-xs text-ink-muted">
                  {condition === "score_below" ? "分数低于" : "分数高于"}
                </Label>
                <Input
                  id="gradebook-batch-threshold"
                  type="number"
                  inputMode="decimal"
                  disabled={sending}
                  data-testid="gradebook-batch-threshold-input"
                  value={scoreThresholdInput}
                  onChange={(e) => setScoreThresholdInput(e.target.value)}
                  className="h-8 w-24 text-xs tabular-nums"
                />
                <span className="text-xs text-ink-muted">分</span>
              </div>
            ) : null}
          </div>

          {draftWarningVisible ? (
            <div
              role="alert"
              data-testid="gradebook-batch-draft-warning"
              className="flex items-start gap-2 rounded-sm border border-marker/60 bg-marker/15 px-3 py-2 text-xs text-ink"
            >
              <ShieldAlert className="mt-0.5 size-4 shrink-0 text-red" />
              <div className="space-y-0.5">
                <p className="font-bold text-ink">
                  未发布草稿成绩防泄露提示（当前勾选含 {draftSelectedCount} 名草稿成绩学生）
                </p>
                <p className="text-ink-muted">
                  该列存在尚未正式发布的草稿分数，请避免在通知正文中直接写入具体草稿分值，或先在成绩册列菜单发布成绩后再通知。
                </p>
              </div>
            </div>
          ) : null}
        </div>

        {/* 二 & 三、左右分栏：收件人确认区 + 消息编辑与结果区 */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* 左侧：收件人确认区 */}
          <div
            className="flex min-h-0 flex-col gap-2.5 rounded-sm border border-line-soft bg-paper p-3 lg:col-span-5"
            data-testid="gradebook-batch-recipients-section"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Users className="size-4 text-ink-you" />
                <span className="text-xs font-bold text-ink">收件人确认</span>
                <Badge variant="secondary" className="text-xs tabular-nums">
                  已选 {selectedRows.length} / {recipientRows.length}
                </Badge>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={sending || visibleRecipientRows.length === 0}
                  onClick={handleSelectAllVisible}
                  className="h-7 px-2 text-xs"
                >
                  全选
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={sending || selectedStudentIds.size === 0}
                  onClick={handleClearSelection}
                  className="h-7 px-2 text-xs text-ink-muted"
                >
                  清空
                </Button>
              </div>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
              <Input
                type="text"
                value={recipientSearch}
                onChange={(e) => setRecipientSearch(e.target.value)}
                placeholder="筛选学生或家长姓名..."
                aria-label="筛选收件人列表"
                data-testid="gradebook-batch-recipient-search"
                className="h-8 pr-7 pl-8 text-xs"
              />
              {recipientSearch ? (
                <button
                  type="button"
                  aria-label="清空收件人搜索"
                  onClick={() => setRecipientSearch("")}
                  className="absolute top-1/2 right-2 -translate-y-1/2 text-ink-muted hover:text-ink"
                >
                  <X className="size-3.5" />
                </button>
              ) : null}
            </div>

            {contactsError ? (
              <div className="flex items-center justify-between gap-2 rounded-sm border border-red/40 bg-red/10 px-2.5 py-2 text-xs text-red">
                <span>家长绑定关系加载失败：{contactsError}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void loadParentContacts()}
                  className="h-7 shrink-0 gap-1 px-2 text-xs"
                >
                  <RefreshCw className="size-3" />
                  重试
                </Button>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted tabular-nums">
              <span className="inline-flex items-center gap-1">
                <UserCheck className="size-3.5 text-green" />
                家长收件人 {parentPlan.recipients.length} 条
              </span>
              {parentPlan.skippedUnboundStudents.length > 0 ? (
                <span
                  data-testid="gradebook-batch-unbound-count"
                  className="inline-flex items-center gap-1 text-red"
                >
                  <UserX className="size-3.5" />
                  未绑定家长 {parentPlan.skippedUnboundStudents.length} 人
                </span>
              ) : null}
              {loadingContacts ? (
                <span className="inline-flex items-center gap-1">
                  <Loader2 className="size-3 animate-spin" />
                  同步家长绑定中...
                </span>
              ) : null}
            </div>

            <ScrollCueContainer
              direction="vertical"
              showScrollButtons={false}
              className="max-h-[300px] min-h-[180px]"
              viewportClassName="space-y-1.5 scrollbar-none pr-0.5"
              data-testid="gradebook-batch-recipient-list"
            >
              {visibleRecipientRows.length === 0 ? (
                <div className="flex h-36 flex-col items-center justify-center rounded-sm border border-dashed border-line-soft px-3 text-center text-xs text-ink-muted">
                  <p>当前条件下暂无匹配学生</p>
                  <p className="mt-1">可切换其他作业列、调整分数阈值或返回顶栏筛选。</p>
                </div>
              ) : (
                visibleRecipientRows.map((row) => {
                  const checked = selectedStudentIds.has(row.studentId);
                  return (
                    <label
                      key={row.studentId}
                      data-testid={`gradebook-batch-recipient-${row.studentId}`}
                      className="flex cursor-pointer items-start gap-2.5 rounded-sm border border-line-soft bg-paper-shade/25 px-2.5 py-2 transition-colors hover:bg-paper-shade/60"
                    >
                      <Checkbox
                        checked={checked}
                        disabled={sending}
                        data-testid={`gradebook-batch-checkbox-${row.studentId}`}
                        onCheckedChange={(val) => handleToggleStudent(row.studentId, val === true)}
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                          <span className="truncate text-xs font-bold text-ink">
                            {row.studentName}
                          </span>
                          <span className="shrink-0 text-xs tabular-nums text-ink-muted">
                            {row.statusSummary}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {row.hasLinkedParent ? (
                            <Badge variant="outline" className="text-xs font-normal text-ink">
                              家长：{row.parents.map((p) => p.parentName).join("、")}
                            </Badge>
                          ) : (
                            <Badge
                              variant="outline"
                              data-testid={`gradebook-batch-unbound-badge-${row.studentId}`}
                              className="border-red/40 bg-red/10 text-xs font-normal text-red"
                            >
                              未绑定家长（家长私信将跳过）
                            </Badge>
                          )}
                          {row.isDraftGrade ? (
                            <Badge
                              variant="outline"
                              className="border-marker/60 bg-marker/20 text-xs font-normal text-ink"
                            >
                              草稿成绩
                            </Badge>
                          ) : null}
                        </div>
                      </div>
                    </label>
                  );
                })
              )}
            </ScrollCueContainer>
          </div>

          {/* 右侧：消息编辑区 & 发送结果面板 */}
          <div
            className="flex min-h-0 flex-col gap-3 rounded-sm border border-line-soft bg-paper p-3 lg:col-span-7"
            data-testid="gradebook-batch-composer-section"
          >
            {/* 触达渠道选择 */}
            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-ink">触达对象</Label>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3" role="radiogroup" aria-label="选择触达对象">
                {DELIVERY_CHANNEL_OPTIONS.map((opt) => {
                  const active = channel === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      disabled={sending}
                      data-testid={`gradebook-batch-channel-${opt.value}`}
                      onClick={() => setChannel(opt.value)}
                      className={`rounded-sm border px-2.5 py-2 text-left transition-colors ${
                        active
                          ? "border-ink-you bg-ink-you/10 text-ink"
                          : "border-line-soft bg-paper hover:bg-paper-shade/50 text-ink-muted"
                      }`}
                    >
                      <div className="text-xs font-bold text-ink">{opt.label}</div>
                      <div className="mt-0.5 text-xs text-ink-muted">{opt.hint}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <Separator />

            {/* 模板语言与快捷套用 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1" role="group" aria-label="模板语言">
                <Button
                  type="button"
                  size="sm"
                  disabled={sending}
                  variant={templateLocale === "zh-CN" ? "default" : "outline"}
                  data-testid="gradebook-batch-locale-zh"
                  onClick={() => {
                    setTemplateLocale("zh-CN");
                    setUserEditedMessage(false);
                  }}
                  className="h-7 px-2.5 text-xs"
                >
                  中文模板
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={sending}
                  variant={templateLocale === "en" ? "default" : "outline"}
                  data-testid="gradebook-batch-locale-en"
                  onClick={() => {
                    setTemplateLocale("en");
                    setUserEditedMessage(false);
                  }}
                  className="h-7 px-2.5 text-xs"
                >
                  English
                </Button>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={sending}
                data-testid="gradebook-batch-apply-template-btn"
                onClick={handleApplyTemplate}
                className="h-7 gap-1 px-2.5 text-xs"
              >
                <RotateCcw className="size-3" />
                套用当前条件话术
              </Button>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="gradebook-batch-subject" className="text-xs font-bold text-ink">
                通知主题
              </Label>
              <Input
                id="gradebook-batch-subject"
                type="text"
                disabled={sending}
                data-testid="gradebook-batch-subject-input"
                value={subject}
                onChange={(e) => {
                  setSubject(e.target.value);
                  setUserEditedMessage(true);
                }}
                placeholder="请输入通知主题..."
                className="h-8 text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <Label htmlFor="gradebook-batch-body" className="text-xs font-bold text-ink">
                  通知正文
                </Label>
                <span className="text-xs text-ink-muted">
                  支持变量：{"{{studentName}}"} / {"{{parentName}}"} / {"{{className}}"}
                </span>
              </div>
              <Textarea
                id="gradebook-batch-body"
                rows={5}
                disabled={sending}
                data-testid="gradebook-batch-body-input"
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  setUserEditedMessage(true);
                }}
                placeholder="请输入要发送给家长或学生的通知内容..."
                className="min-h-[112px] text-xs"
              />
            </div>

            {channel === "parents" && selectedRows.length > 0 && parentPlan.recipients.length === 0 ? (
              <div className="rounded-sm border border-marker/60 bg-marker/15 px-3 py-2 text-xs text-ink">
                当前勾选的 {selectedRows.length} 名学生均未绑定家长账号，请切换为「学生站内通知」或勾选已绑定家长的学生。
              </div>
            ) : null}

            {rateLimitHint ? (
              <div
                role="alert"
                data-testid="gradebook-batch-rate-limit-alert"
                className="flex items-start gap-2 rounded-sm border border-red/50 bg-red/10 px-3 py-2 text-xs text-red"
              >
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>{rateLimitHint}</span>
              </div>
            ) : null}

            {/* 发送结果聚合回执面板 */}
            {hasSubmittedOnce && (parentSummary || studentSummary.total > 0 || skippedUnboundCount > 0) ? (
              <div
                data-testid="gradebook-batch-result-panel"
                className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-bold text-ink">
                    <CheckCircle2 className="size-4 text-green" />
                    <span>触达回执汇总</span>
                  </div>
                  {totalFailedCount > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={sending}
                      data-testid="gradebook-batch-retry-failed-btn"
                      onClick={() => void handleRetryFailed()}
                      className="h-7 gap-1 border-red/50 px-2.5 text-xs text-red hover:bg-red/10"
                    >
                      <RefreshCw className="size-3" />
                      仅重试失败项 ({totalFailedCount})
                    </Button>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2 tabular-nums">
                  {channel !== "students" ? (
                    <Badge variant="outline" className="text-xs font-normal">
                      家长私信：成功 {parentSummary?.sentCount ?? 0} · 失败{" "}
                      {parentSummary?.failedCount ?? 0} · 未绑定跳过 {skippedUnboundCount}
                      {parentSummary?.idempotentReplay ? "（幂等重放）" : ""}
                    </Badge>
                  ) : null}
                  {channel !== "parents" ? (
                    <Badge variant="outline" className="text-xs font-normal">
                      学生站内通知：成功 {studentSummary.sent} · 失败 {studentSummary.failed}
                    </Badge>
                  ) : null}
                </div>

                {totalFailedCount > 0 ? (
                  <ScrollCueContainer
                    direction="vertical"
                    showScrollButtons={false}
                    className="max-h-24 border-t border-line-soft pt-2"
                    viewportClassName="space-y-1"
                  >
                    {failedParentItems.map((item) => {
                      const st = parentResults[getBatchRecipientKey(item.studentId, item.parentId)];
                      return (
                        <div
                          key={`p-${item.studentId}-${item.parentId}`}
                          className="flex items-center justify-between gap-2 text-xs text-red"
                        >
                          <span className="truncate">家长 {item.label}</span>
                          <span className="shrink-0">{st?.error || "发送失败"}</span>
                        </div>
                      );
                    })}
                    {failedStudentItems.map((row) => {
                      const st = studentResults[row.studentId];
                      return (
                        <div
                          key={`s-${row.studentId}`}
                          className="flex items-center justify-between gap-2 text-xs text-red"
                        >
                          <span className="truncate">学生 {row.studentName}</span>
                          <span className="shrink-0">{st?.error || "发送失败"}</span>
                        </div>
                      );
                    })}
                  </ScrollCueContainer>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <p className="text-xs text-ink-muted">
            家长私信自动携带幂等键并记录审计日志；所有通知均在应用内闭环送达。
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={sending}
              data-testid="gradebook-batch-close-btn"
              onClick={() => onOpenChange(false)}
            >
              关闭
            </Button>
            <Button
              type="button"
              disabled={!canSubmit}
              data-testid="gradebook-batch-send-btn"
              onClick={() => void handleSend()}
              className="gap-1.5"
            >
              {sending ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
              <span>
                {sending
                  ? "正在发送..."
                  : channel === "parents"
                    ? `发送家长私信 (${parentPlan.recipients.length})`
                    : channel === "students"
                      ? `发送学生通知 (${selectedRows.length})`
                      : `同步发送 (家长 ${parentPlan.recipients.length} / 学生 ${selectedRows.length})`}
              </span>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
