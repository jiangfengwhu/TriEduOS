import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  Eye,
  Loader2,
  Mail,
  Play,
  Plus,
  RefreshCw,
  Save,
  Send,
  Settings2,
  Sparkles,
  Square,
  Trash2,
} from "lucide-react";
import type {
  AgentWorkflowItem,
  ParentWeeklyEmailSummaryPreviewResponse,
} from "@shared/types";
import {
  cancelAgentRunApi,
  createAgentWorkflowApi,
  deleteAgentWorkflowApi,
  fetchParentWeeklyEmailSummaryPreviewApi,
  listAgentWorkflowsApi,
  sendTestParentWeeklyEmailSummaryApi,
  toggleAgentWorkflowApi,
  triggerAgentWorkflowApi,
  updateAgentWorkflowApi,
  updateNotificationPreferencesApi,
} from "@/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/sonner";
import { useI18nNamespace } from "@/core";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import { dispatchParentWorkflowsUpdated } from "@/features/shell/ai-automation-hub-events";
import {
  AUTO_WEEKLY_REPORT_CRON,
  findChildAutoWeeklyReportWorkflow,
  resolveAutoWeeklyReportMode,
  type AutoWeeklyReportMode,
  type AutoWeeklyReportWorkflowStatus,
} from "./ParentWeeklyReportView";

function getBrowserTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz.trim().length > 0) return tz.trim();
  } catch {
    // fallback
  }
  return "Asia/Shanghai";
}

const PARENT_CUSTOM_CRON_OPTIONS = [
  { cron: "0 19 * * 5", labelKey: "automation.cronFriday", fallback: "每周五 19:00" },
  { cron: "0 19 * * 0", labelKey: "automation.cronSunday", fallback: "每周日 19:00" },
  { cron: "0 20 * * *", labelKey: "automation.cronNightly", fallback: "每晚 20:00" },
] as const;

export interface ParentCompanionAutomationPanelProps {
  studentId: string | null;
  studentName?: string | null;
  initialAutoWorkflow?: AgentWorkflowItem | null;
  initialCustomWorkflows?: AgentWorkflowItem[];
  initialEmailSummary?: ParentWeeklyEmailSummaryPreviewResponse | null;
  onOpenAccountSettings?: () => void;
}

/**
 * 家长端宽幅伴学计划与自动周报管理面板（位于统一「AI 自动化与指令中心」主工作区）：
 * 承接每周邮件摘要订阅与预览、1000 字符补充关注点编辑与 `parent-custom-workflow-form` 自定义伴学计划完整 CRUD。
 */
export function ParentCompanionAutomationPanel({
  studentId,
  studentName,
  initialAutoWorkflow,
  initialCustomWorkflows,
  initialEmailSummary,
  onOpenAccountSettings,
}: ParentCompanionAutomationPanelProps) {
  const { tn } = useI18nNamespace("parent");
  const { guardWrite } = useRoleSandboxWriteGuard("家长");
  const hasInitialData =
    initialAutoWorkflow !== undefined || initialCustomWorkflows !== undefined;
  const hasInitialEmailSummary = initialEmailSummary !== undefined;

  const [autoWorkflow, setAutoWorkflow] = useState<AgentWorkflowItem | null>(
    initialAutoWorkflow ?? null,
  );
  const [autoWorkflowStatus, setAutoWorkflowStatus] = useState<AutoWeeklyReportWorkflowStatus>(
    hasInitialData ? "loaded" : "loading",
  );
  const [autoPromptDraft, setAutoPromptDraft] = useState(
    initialAutoWorkflow?.customPrompt ?? "",
  );
  const [savingAutoMode, setSavingAutoMode] = useState(false);
  const [savingAutoPrompt, setSavingAutoPrompt] = useState(false);
  const [childCustomWorkflows, setChildCustomWorkflows] = useState<AgentWorkflowItem[]>(
    initialCustomWorkflows ?? [],
  );
  const [customFormOpen, setCustomFormOpen] = useState(false);
  const [customWfName, setCustomWfName] = useState("");
  const [customWfPrompt, setCustomWfPrompt] = useState("");
  const [customWfCron, setCustomWfCron] = useState("0 19 * * 5");
  const [creatingCustomWf, setCreatingCustomWf] = useState(false);
  const [busyCustomWfId, setBusyCustomWfId] = useState<string | null>(null);
  const [cancellingRunId, setCancellingRunId] = useState<string | null>(null);
  const [deleteWorkflowTarget, setDeleteWorkflowTarget] = useState<AgentWorkflowItem | null>(null);
  const [deletingWorkflowId, setDeletingWorkflowId] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  // Weekly email summary state
  const [emailSummary, setEmailSummary] =
    useState<ParentWeeklyEmailSummaryPreviewResponse | null>(initialEmailSummary ?? null);
  const [emailSummaryStatus, setEmailSummaryStatus] = useState<"loading" | "loaded" | "error">(
    hasInitialEmailSummary ? "loaded" : "loading",
  );
  const [savingEmailPref, setSavingEmailPref] = useState(false);
  const [sendingTestEmail, setSendingTestEmail] = useState(false);
  const [emailPreviewOpen, setEmailPreviewOpen] = useState(false);
  const [emailRetryNonce, setEmailRetryNonce] = useState(0);

  const loadEmailSummary = useCallback(
    async (signal?: AbortSignal) => {
      if (!studentId) {
        setEmailSummary(null);
        setEmailSummaryStatus("loaded");
        return;
      }
      setEmailSummaryStatus("loading");
      try {
        const res = await fetchParentWeeklyEmailSummaryPreviewApi(studentId, signal);
        if (signal?.aborted) return;
        setEmailSummary(res);
        setEmailSummaryStatus("loaded");
      } catch {
        if (signal?.aborted) return;
        setEmailSummary(null);
        setEmailSummaryStatus("error");
      }
    },
    [studentId],
  );

  useEffect(() => {
    if (hasInitialEmailSummary && emailRetryNonce === 0) return;
    const controller = new AbortController();
    void loadEmailSummary(controller.signal);
    return () => controller.abort();
  }, [hasInitialEmailSummary, loadEmailSummary, emailRetryNonce]);

  const handleToggleWeeklyEmailSummary = async (nextEnabled: boolean) => {
    if (!studentId || savingEmailPref || emailSummaryStatus !== "loaded" || !emailSummary) return;
    if (!guardWrite("切换每周邮件摘要订阅")) return;
    if (nextEnabled && !emailSummary.hasValidEmail) {
      toast.warning(
        tn("automation.emailToastNeedEmail", "请先在账号设置中绑定有效邮箱后再开启邮件摘要"),
      );
      return;
    }
    setSavingEmailPref(true);
    try {
      const res = await updateNotificationPreferencesApi({
        studentId,
        enableWeeklyEmailSummary: nextEnabled,
        weeklyEmailFrequency: nextEnabled ? "weekly" : "off",
      });
      const enabled = Boolean(
        res.preferences.enableWeeklyEmailSummary &&
          res.preferences.weeklyEmailFrequency === "weekly",
      );
      setEmailSummary((prev) =>
        prev
          ? {
              ...prev,
              subscriptionEnabled: enabled,
              frequency: enabled ? "weekly" : "off",
            }
          : prev,
      );
      toast.success(
        enabled
          ? tn("automation.emailToastOn", "已开启每周邮件摘要推送")
          : tn("automation.emailToastOff", "已关闭每周邮件摘要推送"),
      );
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : tn("automation.emailToastSaveFailed", "保存邮件摘要订阅设置失败，请稍后重试"),
      );
    } finally {
      setSavingEmailPref(false);
    }
  };

  const handleSendTestWeeklyEmail = async () => {
    if (!studentId || sendingTestEmail || !emailSummary) return;
    if (!guardWrite("发送每周邮件摘要测试邮件")) return;
    if (!emailSummary.hasValidEmail) {
      toast.warning(
        tn("automation.emailToastNeedEmail", "请先在账号设置中绑定有效邮箱后再开启邮件摘要"),
      );
      return;
    }
    setSendingTestEmail(true);
    try {
      const res = await sendTestParentWeeklyEmailSummaryApi(studentId);
      toast.success(
        tn("automation.emailToastTestSent", "测试邮件已发送至 {email}，请查收收件箱", {
          email: res.maskedEmail || emailSummary.maskedEmail || emailSummary.recipientEmail,
        }),
      );
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : tn("automation.emailToastTestFailed", "测试邮件发送失败，请稍后重试"),
      );
    } finally {
      setSendingTestEmail(false);
    }
  };

  const loadWorkflows = useCallback(
    async (signal?: AbortSignal) => {
      if (!studentId) {
        setAutoWorkflow(null);
        setChildCustomWorkflows([]);
        setAutoPromptDraft("");
        setAutoWorkflowStatus("loaded");
        return;
      }
      setAutoWorkflowStatus("loading");
      try {
        const res = await listAgentWorkflowsApi({ studentId }, signal);
        if (signal?.aborted) return;
        const allWorkflows = res.workflows ?? [];
        const matched = findChildAutoWeeklyReportWorkflow(allWorkflows, studentId);
        setAutoWorkflow(matched);
        setAutoPromptDraft(matched?.customPrompt ?? "");
        setChildCustomWorkflows(
          allWorkflows.filter(
            (wf) => wf.templateType === "custom_prompt" && wf.studentId === studentId,
          ),
        );
        setAutoWorkflowStatus("loaded");
      } catch {
        if (signal?.aborted) return;
        setAutoWorkflow(null);
        setChildCustomWorkflows([]);
        setAutoWorkflowStatus("error");
      }
    },
    [studentId],
  );

  useEffect(() => {
    if (hasInitialData && retryNonce === 0) return;
    const controller = new AbortController();
    void loadWorkflows(controller.signal);
    return () => controller.abort();
  }, [hasInitialData, loadWorkflows, retryNonce]);

  const autoMode = resolveAutoWeeklyReportMode(autoWorkflow, autoWorkflowStatus);
  const isAutoControlsDisabled = savingAutoMode || autoWorkflowStatus !== "loaded" || !studentId;

  const handleSelectAutoMode = async (nextMode: AutoWeeklyReportMode) => {
    if (!studentId || savingAutoMode || autoWorkflowStatus !== "loaded" || nextMode === autoMode) {
      return;
    }
    if (!guardWrite("设置自动周报定时计划")) return;

    setSavingAutoMode(true);
    try {
      if (nextMode === "off") {
        if (autoWorkflow) {
          const res = await toggleAgentWorkflowApi(autoWorkflow.id, false);
          setAutoWorkflow(res.workflow);
        }
        toast.success(tn("automation.toastOff", "已关闭自动周报推送"));
        dispatchParentWorkflowsUpdated(studentId);
        return;
      }

      const cronExpr =
        nextMode === "sunday" ? AUTO_WEEKLY_REPORT_CRON.sunday : AUTO_WEEKLY_REPORT_CRON.friday;
      const browserTimezone = getBrowserTimezone();
      if (autoWorkflow) {
        const res = await updateAgentWorkflowApi(autoWorkflow.id, {
          cronExpr,
          timezone: browserTimezone,
          enabled: true,
        });
        setAutoWorkflow(res.workflow);
      } else {
        const res = await createAgentWorkflowApi({
          templateType: "parent_weekly_growth_brief",
          studentId,
          cronExpr,
          timezone: browserTimezone,
          enabled: true,
        });
        setAutoWorkflow(res.workflow);
      }
      toast.success(
        nextMode === "sunday"
          ? tn("automation.toastSundayOn", "已开启：每周日 19:00 自动生成成长周报")
          : tn("automation.toastFridayOn", "已开启：每周五 19:00 自动生成成长周报"),
      );
      dispatchParentWorkflowsUpdated(studentId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("automation.toastSaveAutoFailed", "保存自动周报设置失败，请稍后重试"));
    } finally {
      setSavingAutoMode(false);
    }
  };

  const handleSaveAutoPrompt = async () => {
    if (!studentId || savingAutoPrompt || autoWorkflowStatus !== "loaded") return;
    if (!guardWrite("保存自动周报补充关注点")) return;
    const trimmedPrompt = autoPromptDraft.trim().slice(0, 1000);
    setSavingAutoPrompt(true);
    try {
      if (autoWorkflow) {
        const res = await updateAgentWorkflowApi(autoWorkflow.id, {
          customPrompt: trimmedPrompt,
        });
        setAutoWorkflow(res.workflow);
        setAutoPromptDraft(res.workflow.customPrompt);
      } else {
        const res = await createAgentWorkflowApi({
          templateType: "parent_weekly_growth_brief",
          studentId,
          cronExpr: AUTO_WEEKLY_REPORT_CRON.friday,
          timezone: getBrowserTimezone(),
          customPrompt: trimmedPrompt,
          enabled: false,
        });
        setAutoWorkflow(res.workflow);
        setAutoPromptDraft(res.workflow.customPrompt);
      }
      toast.success(tn("automation.toastPromptSaved", "已保存自动周报补充要求"));
      dispatchParentWorkflowsUpdated(studentId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("automation.toastPromptFailed", "保存补充要求失败"));
    } finally {
      setSavingAutoPrompt(false);
    }
  };

  const handleCreateChildCustomWorkflow = async () => {
    if (!studentId || creatingCustomWf) return;
    if (!guardWrite("新建孩子自定义定时计划")) return;
    const name = customWfName.trim();
    const prompt = customWfPrompt.trim();
    if (!name || !prompt) {
      toast.error(tn("automation.toastValidation", "请填写计划名称与自然语言执行指令"));
      return;
    }
    setCreatingCustomWf(true);
    try {
      const res = await createAgentWorkflowApi({
        templateType: "custom_prompt",
        studentId,
        name: name.slice(0, 120),
        customPrompt: prompt.slice(0, 1000),
        cronExpr: customWfCron,
        timezone: getBrowserTimezone(),
        enabled: true,
      });
      setChildCustomWorkflows((prev) => [res.workflow, ...prev]);
      setCustomWfName("");
      setCustomWfPrompt("");
      setCustomFormOpen(false);
      toast.success(tn("automation.toastCreated", "已创建定时计划「{name}」", { name: res.workflow.name }));
      dispatchParentWorkflowsUpdated(studentId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("automation.toastCreateFailed", "创建自定义计划失败"));
    } finally {
      setCreatingCustomWf(false);
    }
  };

  const handleToggleChildCustomWorkflow = async (wf: AgentWorkflowItem, enabled: boolean) => {
    if (!guardWrite(`${enabled ? "启用" : "停用"}定时计划「${wf.name}」`)) return;
    setBusyCustomWfId(wf.id);
    try {
      const res = await toggleAgentWorkflowApi(wf.id, enabled);
      setChildCustomWorkflows((prev) =>
        prev.map((item) => (item.id === wf.id ? res.workflow : item)),
      );
      toast.success(
        enabled
          ? tn("automation.toastEnabled", "已开启「{name}」", { name: wf.name })
          : tn("automation.toastPaused", "已暂停「{name}」", { name: wf.name }),
      );
      dispatchParentWorkflowsUpdated(studentId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("automation.toastToggleFailed", "更新计划状态失败"));
    } finally {
      setBusyCustomWfId(null);
    }
  };

  const handleTriggerChildCustomWorkflow = async (wf: AgentWorkflowItem) => {
    if (!guardWrite(`立即运行「${wf.name}」`)) return;
    setBusyCustomWfId(wf.id);
    try {
      const res = await triggerAgentWorkflowApi(wf.id);
      setChildCustomWorkflows((prev) =>
        prev.map((item) => (item.id === wf.id ? res.workflow : item)),
      );
      toast.success(tn("automation.toastTriggered", "已触发「{name}」", { name: wf.name }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("automation.toastTriggerFailed", "立即运行失败"));
    } finally {
      setBusyCustomWfId(null);
    }
  };

  const handleCancelParentWorkflowRun = async (wf: AgentWorkflowItem, runId: string) => {
    if (!guardWrite(`中止「${wf.name}」运行`)) return;
    setCancellingRunId(runId);
    try {
      await cancelAgentRunApi(runId);
      if (autoWorkflow?.id === wf.id) {
        setAutoWorkflow((prev) => (prev ? { ...prev, lastRunStatus: "cancelled" } : prev));
      }
      setChildCustomWorkflows((prev) =>
        prev.map((item) =>
          item.id === wf.id ? { ...item, lastRunStatus: "cancelled" } : item,
        ),
      );
      toast.success(tn("automation.toastAborted", "已中止「{name}」当前运行", { name: wf.name }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("automation.toastAbortFailed", "中止运行失败"));
    } finally {
      setCancellingRunId(null);
    }
  };

  const handleConfirmDeleteParentWorkflow = async () => {
    if (!deleteWorkflowTarget) return;
    if (!guardWrite(`删除定时计划「${deleteWorkflowTarget.name}」`)) return;
    const target = deleteWorkflowTarget;
    setDeletingWorkflowId(target.id);
    try {
      await deleteAgentWorkflowApi(target.id);
      if (autoWorkflow?.id === target.id) {
        setAutoWorkflow(null);
        setAutoPromptDraft("");
      }
      setChildCustomWorkflows((prev) => prev.filter((item) => item.id !== target.id));
      setDeleteWorkflowTarget(null);
      toast.success(tn("automation.toastDeleted", "已删除定时计划「{name}」", { name: target.name }));
      dispatchParentWorkflowsUpdated(studentId);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("automation.toastDeleteFailed", "删除定时计划失败"));
    } finally {
      setDeletingWorkflowId(null);
    }
  };

  if (!studentId) {
    return (
      <Paper
        stock="paper"
        seed="parent-companion-no-child"
        data-testid="parent-companion-automation-empty"
        className="space-y-2 p-6 text-sm text-ink-soft"
      >
        <p className="font-hand text-base font-bold text-ink">{tn("automation.noChildTitle", "请先在伴学工作台选择一位孩子")}</p>
        <p className="text-xs leading-relaxed text-ink-muted">
          {tn("automation.noChildDesc", "选择具体孩子后，即可在此统一配置每周自动成长周报的补充关注点与个性化定时伴学计划。")}
        </p>
      </Paper>
    );
  }

  return (
    <div
      className="grid grid-cols-1 gap-6 lg:grid-cols-12"
      data-testid="parent-companion-automation-panel"
    >
      {/* 顶部通栏：家长每周邮件摘要订阅与预览卡片（主工作区，低焦虑温暖排版） */}
      <Paper
        stock="paper"
        rules="none"
        seed={`parent-hub-weekly-email-${studentId}`}
        data-testid="parent-weekly-email-summary-card"
        className="space-y-4 p-5 lg:col-span-12"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Mail className="size-4 shrink-0 text-green" aria-hidden="true" />
              <h3 className="font-hand text-base font-bold text-ink">
                {tn("automation.emailTitle", "每周邮件摘要")}
                {studentName ? ` · ${studentName}` : ""}
              </h3>
              <Badge
                variant={
                  emailSummaryStatus === "error"
                    ? "destructive"
                    : emailSummary && !emailSummary.mailConfigured
                      ? "outline"
                      : emailSummary?.subscriptionEnabled
                        ? "secondary"
                        : "outline"
                }
                className="text-xs"
                data-testid="parent-weekly-email-status-badge"
              >
                {emailSummaryStatus === "loading"
                  ? tn("automation.statusLoading", "读取中…")
                  : emailSummaryStatus === "error"
                    ? tn("automation.statusError", "加载失败")
                    : !emailSummary?.mailConfigured
                      ? tn("automation.emailStatusUnconfigured", "通道未启用")
                      : emailSummary.subscriptionEnabled
                        ? tn("automation.emailStatusOn", "已开启 · 每周推送")
                        : tn("automation.emailStatusOff", "未开启")}
              </Badge>
              <Badge
                variant="outline"
                className="text-xs"
                data-testid="parent-weekly-email-child-scope-badge"
              >
                {tn("automation.emailChildScopeBadge", "仅作用于当前孩子")}
              </Badge>
            </div>
            <p className="text-xs leading-relaxed text-ink-soft">
              {tn(
                "automation.emailDesc",
                "每周成长周报自动生成后，同步将孩子的出勤亮点、作业进展与待关注事项发送到您的个人邮箱，无需反复登录也能安心掌握近况。",
              )}
            </p>
          </div>
          {emailSummaryStatus === "loaded" && emailSummary ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="parent-weekly-email-preview-btn"
                onClick={() => setEmailPreviewOpen(true)}
              >
                <Eye className="size-3.5" aria-hidden="true" />
                <span>{tn("automation.emailPreviewBtn", "预览邮件摘要")}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={
                  sendingTestEmail || !emailSummary.mailConfigured || !emailSummary.hasValidEmail
                }
                data-testid="parent-weekly-email-test-send-btn"
                onClick={() => void handleSendTestWeeklyEmail()}
              >
                {sendingTestEmail ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Send className="size-3.5" aria-hidden="true" />
                )}
                <span>
                  {sendingTestEmail
                    ? tn("automation.emailTestSending", "发送中…")
                    : tn("automation.emailTestSendBtn", "发送测试邮件")}
                </span>
              </Button>
            </div>
          ) : null}
        </div>

        {emailSummaryStatus === "loading" ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : emailSummaryStatus === "error" ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/25 p-3.5">
            <p className="text-xs text-red">
              {tn("automation.emailLoadError", "暂时无法读取每周邮件摘要设置，请重试。")}
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEmailRetryNonce((n) => n + 1)}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              <span>{tn("automation.retry", "重新加载")}</span>
            </Button>
          </div>
        ) : emailSummary ? (
          <div className="space-y-3">
            {!emailSummary.mailConfigured ? (
              <Alert data-testid="parent-weekly-email-unconfigured-alert">
                <AlertCircle className="size-4" aria-hidden="true" />
                <AlertDescription className="text-xs leading-relaxed">
                  {tn(
                    "automation.emailChannelUnconfigured",
                    "学校尚未启用邮件通道（需管理员配置 SMTP 或 Resend 服务）。站内成长周报与站内通知仍将照常生成。",
                  )}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {/* 绑定邮箱信息 */}
              <div className="flex flex-col justify-between gap-2.5 rounded-sm border border-line-soft bg-paper-warm/30 p-3.5">
                <div className="space-y-1">
                  <span className="text-xs font-medium text-ink-muted">
                    {tn("automation.emailBoundLabel", "当前接收邮箱")}
                  </span>
                  {emailSummary.hasValidEmail ? (
                    <div
                      className="flex items-center gap-2 text-sm font-medium text-ink"
                      data-testid="parent-weekly-email-bound-address"
                    >
                      <CheckCircle2 className="size-4 shrink-0 text-green" aria-hidden="true" />
                      <span className="truncate">{emailSummary.recipientEmail}</span>
                    </div>
                  ) : (
                    <div className="space-y-1" data-testid="parent-weekly-email-unbound-notice">
                      <p className="text-xs font-medium text-marker">
                        {tn("automation.emailUnbound", "当前账号尚未绑定有效邮箱")}
                      </p>
                      <p className="text-xs leading-relaxed text-ink-soft">
                        {tn(
                          "automation.emailUnboundHint",
                          "请先在应用内账号设置中补全或核对邮箱地址，随后即可开启每周邮件摘要。",
                        )}
                      </p>
                    </div>
                  )}
                </div>
                {!emailSummary.hasValidEmail && onOpenAccountSettings ? (
                  <div>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="parent-weekly-email-open-account-btn"
                      onClick={onOpenAccountSettings}
                    >
                      <Settings2 className="size-3.5" aria-hidden="true" />
                      <span>{tn("automation.emailGoAccountSettings", "前往账号设置")}</span>
                    </Button>
                  </div>
                ) : null}
              </div>

              {/* 订阅开关控制 */}
              <div className="flex items-center justify-between gap-4 rounded-sm border border-line-soft bg-paper-shade/25 p-3.5">
                <div className="min-w-0 space-y-1">
                  <label
                    htmlFor="parent-weekly-email-toggle"
                    className="block text-sm font-medium text-ink"
                  >
                    {tn("automation.emailToggleLabel", "开启每周邮件摘要")}
                  </label>
                  <p
                    className="text-xs leading-relaxed text-ink-soft"
                    data-testid="parent-weekly-email-child-scope-hint"
                  >
                    {studentName
                      ? tn(
                          "automation.emailChildScopeHint",
                          "该开关仅作用于「{child}」，多孩家庭可分别为每位孩子独立开启或关闭；未配置定时伴学时默认周五 19:00 推送。",
                          { child: studentName },
                        )
                      : tn(
                          "automation.emailToggleHint",
                          "仅在自动周报生成后每周发送 1 封摘要，不含敏感隐私信息，随时可一键关闭。",
                        )}
                  </p>
                </div>
                <Switch
                  id="parent-weekly-email-toggle"
                  checked={emailSummary.subscriptionEnabled}
                  disabled={savingEmailPref}
                  data-testid="parent-weekly-email-toggle"
                  aria-label={tn("automation.emailToggleLabel", "开启每周邮件摘要")}
                  onCheckedChange={(checked) => void handleToggleWeeklyEmailSummary(checked)}
                />
              </div>
            </div>
          </div>
        ) : null}
      </Paper>

      {/* 左栏：自动周报定时与 1000 字符补充关注点 */}
      <Paper
        stock="paper"
        seed={`parent-hub-weekly-report-${studentId}`}
        className="space-y-4 p-5 lg:col-span-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CalendarClock className="size-4 shrink-0 text-green" />
            <h3 className="font-hand text-base font-bold text-ink">
              {tn("automation.weeklyTitle", "自动周报与补充关注点")}{studentName ? ` · ${studentName}` : ""}
            </h3>
          </div>
          <Badge
            variant={
              autoWorkflowStatus === "error"
                ? "destructive"
                : autoMode === "off"
                  ? "outline"
                  : "secondary"
            }
            className="text-xs"
            data-testid="parent-hub-auto-status-badge"
          >
            {autoWorkflowStatus === "loading"
              ? tn("automation.statusLoading", "读取中…")
              : autoWorkflowStatus === "error"
                ? tn("automation.statusError", "加载失败")
                : autoMode === "friday"
                  ? tn("automation.cronFriday", "每周五 19:00")
                  : autoMode === "sunday"
                    ? tn("automation.cronSunday", "每周日 19:00")
                    : tn("automation.statusOff", "未开启")}
          </Badge>
        </div>

        <p className="text-xs leading-relaxed text-ink-soft">
          {tn("automation.weeklyDesc", "设定自动生成周报的固定时间，并补充您希望老师与 AI 重点汇总的学习关注点。")}
        </p>

        {autoWorkflowStatus === "loading" ? (
          <div className="space-y-2.5">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : autoWorkflowStatus === "error" ? (
          <div className="space-y-2">
            <p className="text-xs text-red">{tn("automation.loadError", "暂时无法读取自动周报状态，请重试。")}</p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setRetryNonce((n) => n + 1)}
            >
              <RefreshCw className="size-3.5" />
              <span>{tn("automation.retry", "重新加载")}</span>
            </Button>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label={tn("automation.freqGroupAria", "自动周报定时频次")}>
              <Button
                type="button"
                size="sm"
                variant={autoMode === "friday" ? "default" : "outline"}
                disabled={isAutoControlsDisabled}
                aria-pressed={autoMode === "friday"}
                data-testid="parent-hub-auto-friday"
                onClick={() => void handleSelectAutoMode("friday")}
              >
                {tn("automation.btnFriday", "每周五")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={autoMode === "sunday" ? "default" : "outline"}
                disabled={isAutoControlsDisabled}
                aria-pressed={autoMode === "sunday"}
                data-testid="parent-hub-auto-sunday"
                onClick={() => void handleSelectAutoMode("sunday")}
              >
                {tn("automation.btnSunday", "每周日")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={autoMode === "off" ? "default" : "outline"}
                disabled={isAutoControlsDisabled}
                aria-pressed={autoMode === "off"}
                data-testid="parent-hub-auto-off"
                onClick={() => void handleSelectAutoMode("off")}
              >
                {savingAutoMode ? tn("automation.saving", "保存中…") : tn("automation.btnOff", "关闭")}
              </Button>
            </div>

            <div className="space-y-2 border-t border-line-soft pt-4">
              <div className="flex items-center justify-between text-xs">
                <label
                  htmlFor="parent-hub-auto-prompt"
                  className="font-medium text-ink"
                >
                  {tn("automation.promptLabel", "补充关注点（可选）")}
                </label>
                <span className="ll-num text-ink-muted">{autoPromptDraft.length}/1000</span>
              </div>
              <Textarea
                id="parent-hub-auto-prompt"
                rows={4}
                maxLength={1000}
                data-testid="weekly-report-auto-prompt-input"
                value={autoPromptDraft}
                disabled={savingAutoPrompt}
                placeholder={tn("automation.promptPlaceholder", "例如：请重点汇总本周数学错题与英语阅读作业完成情况，并给出 2 条适合周末在家沟通的鼓励建议")}
                onChange={(e) => setAutoPromptDraft(e.target.value)}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {autoWorkflow &&
                  (autoWorkflow.lastRunStatus === "queued" ||
                    autoWorkflow.lastRunStatus === "running") &&
                  autoWorkflow.lastRunId ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="text-red hover:text-red"
                      disabled={cancellingRunId === autoWorkflow.lastRunId}
                      data-testid="weekly-report-auto-cancel-run-btn"
                      onClick={() =>
                        void handleCancelParentWorkflowRun(autoWorkflow, autoWorkflow.lastRunId!)
                      }
                    >
                      <Square className="size-3.5" />
                      <span>{tn("automation.abortRun", "中止运行")}</span>
                    </Button>
                  ) : null}
                  {autoWorkflow ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-red hover:text-red"
                      disabled={deletingWorkflowId === autoWorkflow.id}
                      data-testid="weekly-report-auto-delete-btn"
                      onClick={() => setDeleteWorkflowTarget(autoWorkflow)}
                    >
                      <Trash2 className="size-3.5" />
                      <span>{tn("automation.deletePlan", "删除计划")}</span>
                    </Button>
                  ) : null}
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={savingAutoPrompt}
                  data-testid="weekly-report-auto-save-prompt"
                  onClick={() => void handleSaveAutoPrompt()}
                >
                  {savingAutoPrompt ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <Save className="size-3.5" />
                  )}
                  <span>{tn("automation.savePrompt", "保存补充要求")}</span>
                </Button>
              </div>
            </div>
          </>
        )}
      </Paper>

      {/* 右栏：家长自定义定时伴学计划完整 CRUD */}
      <Paper
        stock="paper"
        seed={`parent-hub-custom-workflows-${studentId}`}
        className="space-y-4 p-5 lg:col-span-7"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-hand text-base font-bold text-ink">
              {tn("automation.customTitle", "自定义伴学计划（{count}）", { count: childCustomWorkflows.length })}
            </h3>
            <p className="text-xs text-ink-soft">
              {tn("automation.customDesc", "用自然语言创建专属伴学提醒，定期汇总孩子的错题巩固、作业进度与居家陪伴建议。")}
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant={customFormOpen ? "outline" : "default"}
            data-testid="parent-custom-workflow-toggle-form"
            onClick={() => setCustomFormOpen((prev) => !prev)}
          >
            <Plus className="size-3.5" />
            <span>{customFormOpen ? tn("automation.collapseForm", "收起表单") : tn("automation.newPlan", "新建计划")}</span>
          </Button>
        </div>

        {customFormOpen ? (
          <div
            className="space-y-3 rounded-sm border border-line-soft bg-paper-warm/30 p-4"
            data-testid="parent-custom-workflow-form"
          >
            <div className="space-y-1.5">
              <label htmlFor="parent-custom-wf-name" className="text-xs font-medium text-ink">
                {tn("automation.planNameLabel", "计划名称")}
              </label>
              <Input
                id="parent-custom-wf-name"
                value={customWfName}
                maxLength={120}
                placeholder={tn("automation.planNamePlaceholder", "例如：每晚作业提醒、周末错题复盘")}
                data-testid="parent-custom-workflow-name-input"
                onChange={(e) => setCustomWfName(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="parent-custom-wf-prompt" className="font-medium text-ink">
                  {tn("automation.planPromptLabel", "自然语言伴学要求")}
                </label>
                <span className="ll-num text-ink-muted">{customWfPrompt.length}/1000</span>
              </div>
              <Textarea
                id="parent-custom-wf-prompt"
                rows={3}
                maxLength={1000}
                value={customWfPrompt}
                placeholder={tn("automation.planPromptPlaceholder", "自然语言指令，如：汇总孩子本周待巩固错题并给出家庭陪伴建议")}
                data-testid="parent-custom-workflow-prompt-input"
                onChange={(e) => setCustomWfPrompt(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <span className="text-xs font-medium text-ink">{tn("automation.scheduleLabel", "提醒节奏")}</span>
              <div className="flex flex-wrap items-center gap-2">
                {PARENT_CUSTOM_CRON_OPTIONS.map((opt) => (
                  <Button
                    key={opt.cron}
                    type="button"
                    size="sm"
                    variant={customWfCron === opt.cron ? "default" : "outline"}
                    onClick={() => setCustomWfCron(opt.cron)}
                  >
                    {tn(opt.labelKey, opt.fallback)}
                  </Button>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={creatingCustomWf}
                onClick={() => setCustomFormOpen(false)}
              >
                {tn("automation.cancel", "取消")}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={creatingCustomWf}
                data-testid="parent-custom-workflow-submit-btn"
                onClick={() => void handleCreateChildCustomWorkflow()}
              >
                {creatingCustomWf ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Save className="size-3.5" />
                )}
                <span>{tn("automation.savePlan", "保存计划")}</span>
              </Button>
            </div>
          </div>
        ) : null}

        {autoWorkflowStatus === "loading" ? (
          <div className="space-y-2.5">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : childCustomWorkflows.length === 0 ? (
          <div className="rounded-sm border border-dashed border-line-soft px-4 py-6 text-center text-xs text-ink-muted">
            {tn("automation.emptyCustom", "尚未创建自定义伴学计划，点击右上角「新建计划」即可按需定制提醒。")}
          </div>
        ) : (
          <div className="space-y-3" data-testid="parent-custom-workflow-list">
            {childCustomWorkflows.map((wf) => {
              const isBusy = busyCustomWfId === wf.id;
              const isRunning =
                wf.lastRunStatus === "queued" || wf.lastRunStatus === "running";
              return (
                <div
                  key={wf.id}
                  data-testid={`parent-custom-workflow-item-${wf.id}`}
                  className="space-y-2.5 rounded-sm border border-line-soft bg-paper-shade/25 p-3.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-sm text-ink">{wf.name}</span>
                        <Badge variant={wf.enabled ? "secondary" : "outline"} className="text-xs">
                          {wf.enabled ? tn("automation.enabled", "已开启") : tn("automation.paused", "已暂停")}
                        </Badge>
                      </div>
                      {wf.customPrompt ? (
                        <p className="text-xs leading-relaxed text-ink-soft">{wf.customPrompt}</p>
                      ) : null}
                    </div>
                    <Switch
                      checked={wf.enabled}
                      disabled={isBusy}
                      aria-label={wf.name}
                      onCheckedChange={(checked) =>
                        void handleToggleChildCustomWorkflow(wf, checked)
                      }
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={isBusy}
                        onClick={() => void handleTriggerChildCustomWorkflow(wf)}
                      >
                        <Play className="size-3" />
                        <span>{tn("automation.runNow", "立即运行")}</span>
                      </Button>
                      {isRunning && wf.lastRunId ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          className="text-red hover:text-red"
                          disabled={cancellingRunId === wf.lastRunId}
                          onClick={() => void handleCancelParentWorkflowRun(wf, wf.lastRunId!)}
                        >
                          <Square className="size-3" />
                          <span>{tn("automation.abortRun", "中止运行")}</span>
                        </Button>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      className="text-red hover:text-red"
                      disabled={deletingWorkflowId === wf.id}
                      onClick={() => setDeleteWorkflowTarget(wf)}
                    >
                      <Trash2 className="size-3" />
                      <span>{tn("automation.delete", "删除")}</span>
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Paper>

      <AlertDialog
        open={Boolean(deleteWorkflowTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteWorkflowTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tn("automation.deleteDialogTitle", "确认删除这条伴学计划？")}</AlertDialogTitle>
            <AlertDialogDescription>
              {tn("automation.deleteDialogDesc", "删除「{name}」后将不再按计划自动生成提醒，过往已生成的周报与对话记录仍会保留。", { name: deleteWorkflowTarget?.name ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={Boolean(deletingWorkflowId)}>{tn("automation.cancel", "取消")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={Boolean(deletingWorkflowId)}
              onClick={() => void handleConfirmDeleteParentWorkflow()}
            >
              {deletingWorkflowId ? tn("automation.deleting", "删除中…") : tn("automation.confirmDelete", "确认删除")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 宽幅居中应用内邮件摘要预览弹窗 */}
      <Dialog open={emailPreviewOpen} onOpenChange={setEmailPreviewOpen}>
        <DialogContent
          className="max-w-2xl"
          data-testid="parent-weekly-email-preview-dialog"
        >
          <DialogHeader>
            <div className="flex flex-wrap items-center gap-2">
              <DialogTitle className="font-hand text-lg">
                {tn("automation.emailPreviewDialogTitle", "每周邮件摘要预览")}
              </DialogTitle>
              {emailSummary?.preview.isSample ? (
                <Badge variant="outline" className="text-xs">
                  {tn("automation.emailPreviewSampleBadge", "默认样式示例")}
                </Badge>
              ) : null}
            </div>
            <DialogDescription className="text-xs leading-relaxed">
              {tn(
                "automation.emailPreviewDialogDesc",
                "以下为将发送至您邮箱的结构化摘要内容预览，邮件内链接仅指向应用内周报页面并遵循标准登录校验。",
              )}
            </DialogDescription>
          </DialogHeader>

          {emailSummary ? (
            <ScrollCueContainer
              direction="vertical"
              showScrollButtons={false}
              className="max-h-[65vh]"
              viewportClassName="space-y-4 scrollbar-none pr-0.5"
            >
              {/* 邮件头信息 */}
              <div className="space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/30 p-3.5 text-xs">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="shrink-0 font-medium text-ink-muted">
                    {tn("automation.emailPreviewRecipient", "收件邮箱")}：
                  </span>
                  <span className="text-ink">
                    {emailSummary.hasValidEmail
                      ? emailSummary.recipientEmail
                      : tn("automation.emailUnbound", "当前账号尚未绑定有效邮箱")}
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="shrink-0 font-medium text-ink-muted">
                    {tn("automation.emailPreviewSubject", "邮件主题")}：
                  </span>
                  <span className="font-medium text-ink">{emailSummary.preview.subject}</span>
                </div>
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="shrink-0 font-medium text-ink-muted">
                    {tn("automation.emailPreviewPeriod", "统计周期")}：
                  </span>
                  <span className="ll-num text-ink">{emailSummary.preview.periodLabel}</span>
                </div>
              </div>

              {/* 邮件正文结构化渲染 */}
              <div className="space-y-4 rounded-sm border border-line-soft bg-paper-warm/35 p-4 sm:p-5">
                {(emailSummary.preview.attendanceRate !== undefined ||
                  (emailSummary.preview.completedAssignments !== undefined &&
                    emailSummary.preview.totalAssignments !== undefined &&
                    emailSummary.preview.totalAssignments > 0)) ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {emailSummary.preview.attendanceRate !== undefined ? (
                      <Badge variant="secondary" className="ll-num text-xs">
                        {tn("automation.emailPreviewAttendance", "出勤率 {rate}%", {
                          rate: emailSummary.preview.attendanceRate,
                        })}
                      </Badge>
                    ) : null}
                    {emailSummary.preview.completedAssignments !== undefined &&
                    emailSummary.preview.totalAssignments !== undefined &&
                    emailSummary.preview.totalAssignments > 0 ? (
                      <Badge variant="outline" className="ll-num text-xs">
                        {tn("automation.emailPreviewAssignments", "作业完成 {done}/{total} 项", {
                          done: emailSummary.preview.completedAssignments,
                          total: emailSummary.preview.totalAssignments,
                        })}
                      </Badge>
                    ) : null}
                  </div>
                ) : null}

                <p className="text-sm leading-relaxed text-ink">{emailSummary.preview.summary}</p>

                {emailSummary.preview.highlights.length > 0 ? (
                  <div className="space-y-1.5">
                    <h4 className="flex items-center gap-1.5 text-xs font-semibold text-green">
                      <Sparkles className="size-3.5" aria-hidden="true" />
                      <span>{tn("automation.emailPreviewHighlights", "出勤与作业亮点")}</span>
                    </h4>
                    <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-ink-soft">
                      {emailSummary.preview.highlights.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {emailSummary.preview.attentionItems.length > 0 ? (
                  <div className="space-y-1.5">
                    <h4 className="text-xs font-semibold text-marker">
                      {tn("automation.emailPreviewAttention", "待关注任务与提示")}
                    </h4>
                    <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-ink-soft">
                      {emailSummary.preview.attentionItems.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {emailSummary.preview.parentTips.length > 0 ? (
                  <div className="space-y-1.5">
                    <h4 className="text-xs font-semibold text-ink">
                      {tn("automation.emailPreviewTips", "家庭陪伴建议")}
                    </h4>
                    <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-ink-soft">
                      {emailSummary.preview.parentTips.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <div className="rounded-sm border border-dashed border-line-soft bg-paper-shade/20 px-3 py-2 text-xs text-ink-muted">
                  {tn(
                    "automation.emailPreviewDeepLinkLabel",
                    "邮件内将附带返回应用内完整周报的安全链接",
                  )}
                </div>
              </div>
            </ScrollCueContainer>
          ) : null}

          <DialogFooter className="gap-2 sm:justify-between">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={
                sendingTestEmail ||
                !emailSummary?.mailConfigured ||
                !emailSummary?.hasValidEmail
              }
              data-testid="parent-weekly-email-preview-test-send-btn"
              onClick={() => void handleSendTestWeeklyEmail()}
            >
              {sendingTestEmail ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Send className="size-3.5" aria-hidden="true" />
              )}
              <span>
                {sendingTestEmail
                  ? tn("automation.emailTestSending", "发送中…")
                  : tn("automation.emailTestSendBtn", "发送测试邮件")}
              </span>
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => setEmailPreviewOpen(false)}
            >
              {tn("automation.emailPreviewClose", "关闭预览")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
