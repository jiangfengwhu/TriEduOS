import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  Check,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  AgentWorkflowItem,
  AgentWorkflowRunStatus,
  AgentWorkflowTemplateInfo,
  AgentWorkflowTemplateType,
  Locale,
  UserRole,
  WorkspaceRole,
} from "../../../shared/types";
import {
  createAgentWorkflowApi,
  deleteAgentWorkflowApi,
  listAgentWorkflowsApi,
  toggleAgentWorkflowApi,
  triggerAgentWorkflowApi,
  updateAgentWorkflowApi,
} from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import { isAbortError } from "../../lib/useAsyncResource";
import { EmptyState } from "../ui/EmptyState";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";
import { CardListSkeleton, ContentFadeIn } from "../ui/Skeleton";

export interface AgentWorkflowsPanelProps {
  role: WorkspaceRole;
  userRole?: UserRole;
  locale: Locale;
  selectedChildId?: string | null;
  activeClassId?: string | null;
  onJumpToRun: (sessionId: string, runId: string) => void;
  /** Optional initial data for testing or SSR verification */
  initialWorkflows?: AgentWorkflowItem[];
  initialTemplates?: AgentWorkflowTemplateInfo[];
}

interface CronPresetOption {
  expr: string;
  labelZh: string;
  labelEn: string;
}

const CRON_PRESETS: readonly CronPresetOption[] = [
  { expr: "0 17 * * 1-5", labelZh: "工作日 17:00", labelEn: "Weekdays 17:00" },
  { expr: "0 18 * * *", labelZh: "每天 18:00", labelEn: "Daily 18:00" },
  { expr: "0 18 * * 5", labelZh: "每周五 18:00", labelEn: "Fridays 18:00" },
  { expr: "0 19 * * 5", labelZh: "每周五 19:00", labelEn: "Fridays 19:00" },
  { expr: "0 20 * * 0", labelZh: "每周日 20:00", labelEn: "Sundays 20:00" },
];

const TIMEZONE_OPTIONS = [
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Singapore",
  "UTC",
  "America/Los_Angeles",
  "America/New_York",
] as const;

const FALLBACK_TEMPLATES: readonly AgentWorkflowTemplateInfo[] = [
  {
    templateType: "teacher_daily_missing_homework",
    allowedRoles: ["teacher", "admin"],
    titleZh: "每日作业催交汇总",
    titleEn: "Daily Missing Homework Digest",
    descriptionZh: "自动汇总未提交作业名单，并生成待确认的作业催交通知草案（需人工确认后发送）。",
    descriptionEn: "Summarizes unsubmitted homework and drafts a reminder action for your HITL confirmation.",
    defaultCronExpr: "0 17 * * 1-5",
    defaultTimezone: "Asia/Shanghai",
    scheduleHintZh: "每个工作日 17:00",
    scheduleHintEn: "Weekdays at 17:00",
    requiresStudentId: false,
    supportsClassScope: true,
  },
  {
    templateType: "teacher_weekly_weakness_brief",
    allowedRoles: ["teacher", "admin"],
    titleZh: "每周班级薄弱点预警简报",
    titleEn: "Weekly Class Weakness & Risk Brief",
    descriptionZh: "汇总本周班级成绩分布、高频错题薄弱知识点与课堂行为趋势，输出下周教学干预建议。",
    descriptionEn: "Analyzes weekly gradebook trends, high-error questions, and behavior summary for early intervention.",
    defaultCronExpr: "0 18 * * 5",
    defaultTimezone: "Asia/Shanghai",
    scheduleHintZh: "每周五 18:00",
    scheduleHintEn: "Fridays at 18:00",
    requiresStudentId: false,
    supportsClassScope: true,
  },
  {
    templateType: "parent_weekly_growth_brief",
    allowedRoles: ["parent"],
    titleZh: "每周孩子成长简报",
    titleEn: "Weekly Child Growth Brief",
    descriptionZh: "仅汇总当前绑定孩子的本周作业完成度、知识图谱薄弱点、课堂表扬与出勤情况。",
    descriptionEn: "Summarizes your linked child's weekly homework completion, weak points, praises, and attendance.",
    defaultCronExpr: "0 19 * * 5",
    defaultTimezone: "Asia/Shanghai",
    scheduleHintZh: "每周五 19:00",
    scheduleHintEn: "Fridays at 19:00",
    requiresStudentId: true,
    supportsClassScope: false,
  },
];

function getStatusBadgeMeta(
  status: AgentWorkflowRunStatus | null,
  isEn: boolean,
): { label: string; className: string } | null {
  if (!status) return null;
  switch (status) {
    case "queued":
      return {
        label: isEn ? "Queued" : "已入队",
        className: "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
      };
    case "running":
      return {
        label: isEn ? "Running" : "执行中",
        className: "border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] text-[var(--tone-info-ink)]",
      };
    case "awaiting_confirmation":
      return {
        label: isEn ? "Awaiting approval" : "待人工确认",
        className: "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
      };
    case "completed":
      return {
        label: isEn ? "Completed" : "已完成",
        className: "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]",
      };
    case "skipped_quota":
      return {
        label: isEn ? "Deferred (Quota)" : "配额已满顺延",
        className: "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
      };
    case "skipped_concurrency":
      return {
        label: isEn ? "Deferred (Busy)" : "并发已满顺延",
        className: "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]",
      };
    case "failed":
    case "timed_out":
      return {
        label: isEn ? "Failed" : "执行失败",
        className: "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]",
      };
    default:
      return {
        label: isEn ? "Cancelled" : "已取消",
        className: "border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] text-[var(--tone-neutral-ink)]",
      };
  }
}

function getTemplateLabel(
  templateType: AgentWorkflowTemplateType,
  templates: readonly AgentWorkflowTemplateInfo[],
  isEn: boolean,
): string {
  const found =
    templates.find((item) => item.templateType === templateType) ??
    FALLBACK_TEMPLATES.find((item) => item.templateType === templateType);
  if (!found) return templateType;
  return isEn ? found.titleEn : found.titleZh;
}

export function AgentWorkflowsPanel({
  role,
  userRole,
  locale,
  selectedChildId,
  activeClassId,
  onJumpToRun,
  initialWorkflows,
  initialTemplates,
}: AgentWorkflowsPanelProps) {
  const isEn = locale === "en";
  const effectiveRole: UserRole = userRole === "admin" ? "admin" : role;

  const [workflows, setWorkflows] = useState<AgentWorkflowItem[]>(initialWorkflows ?? []);
  const [templates, setTemplates] = useState<AgentWorkflowTemplateInfo[]>(
    initialTemplates ??
      FALLBACK_TEMPLATES.filter((tpl) => tpl.allowedRoles.includes(effectiveRole)),
  );
  const [loading, setLoading] = useState(initialWorkflows === undefined);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create / Edit form state
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formTemplateType, setFormTemplateType] = useState<AgentWorkflowTemplateType>(
    effectiveRole === "parent" ? "parent_weekly_growth_brief" : "teacher_daily_missing_homework",
  );
  const [formName, setFormName] = useState("");
  const [formCronExpr, setFormCronExpr] = useState("0 17 * * 1-5");
  const [formTimezone, setFormTimezone] = useState("Asia/Shanghai");
  const [formClassId, setFormClassId] = useState("");
  const [formCustomPrompt, setFormCustomPrompt] = useState("");
  const [saving, setSaving] = useState(false);

  // Row action loading states
  const [togglingIds, setTogglingIds] = useState<Record<string, boolean>>({});
  const [triggeringIds, setTriggeringIds] = useState<Record<string, boolean>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingIds, setDeletingIds] = useState<Record<string, boolean>>({});

  const visibleTemplates = useMemo(
    () =>
      templates.length > 0
        ? templates
        : FALLBACK_TEMPLATES.filter((tpl) => tpl.allowedRoles.includes(effectiveRole)),
    [templates, effectiveRole],
  );

  const loadWorkflows = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const res = await listAgentWorkflowsApi(
          effectiveRole === "parent" && selectedChildId ? { studentId: selectedChildId } : undefined,
          signal,
        );
        setWorkflows(res.workflows ?? []);
        if (Array.isArray(res.templates) && res.templates.length > 0) {
          setTemplates(res.templates);
        }
      } catch (err) {
        if (isAbortError(err)) return;
        setError(err instanceof Error ? err.message : isEn ? "Failed to load schedules" : "加载自动化计划失败");
      } finally {
        setLoading(false);
      }
    },
    [effectiveRole, selectedChildId, isEn],
  );

  useEffect(() => {
    if (initialWorkflows !== undefined) return;
    const ctrl = new AbortController();
    void loadWorkflows(ctrl.signal);
    return () => ctrl.abort();
  }, [initialWorkflows, loadWorkflows]);

  const openCreateWithTemplate = useCallback(
    (tpl: AgentWorkflowTemplateInfo) => {
      setEditingId(null);
      setFormTemplateType(tpl.templateType);
      setFormName(isEn ? tpl.titleEn : tpl.titleZh);
      setFormCronExpr(tpl.defaultCronExpr);
      setFormTimezone(tpl.defaultTimezone || "Asia/Shanghai");
      setFormClassId(tpl.supportsClassScope && activeClassId ? activeClassId : "");
      setFormCustomPrompt("");
      setError(null);
      setNotice(null);
      setFormOpen(true);
    },
    [activeClassId, isEn],
  );

  const openEditWorkflow = useCallback((wf: AgentWorkflowItem) => {
    setEditingId(wf.id);
    setFormTemplateType(wf.templateType);
    setFormName(wf.name);
    setFormCronExpr(wf.cronExpr);
    setFormTimezone(wf.timezone || "Asia/Shanghai");
    setFormClassId(wf.classId ?? "");
    setFormCustomPrompt(wf.customPrompt ?? "");
    setError(null);
    setNotice(null);
    setFormOpen(true);
  }, []);

  const handleSaveForm = async (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (effectiveRole === "parent" && !selectedChildId && !editingId) {
      setError(
        isEn
          ? "Please select a linked child first before creating a schedule."
          : "请先在顶部选择已绑定的孩子后再创建定时计划。",
      );
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      if (editingId) {
        const res = await updateAgentWorkflowApi(editingId, {
          name: formName.trim(),
          cronExpr: formCronExpr.trim(),
          timezone: formTimezone.trim(),
          classId: effectiveRole === "parent" ? undefined : formClassId.trim() || null,
          customPrompt: formCustomPrompt.trim(),
        });
        setWorkflows((prev) => prev.map((item) => (item.id === editingId ? res.workflow : item)));
        setNotice(isEn ? "Schedule updated." : "自动化计划已更新。");
      } else {
        const res = await createAgentWorkflowApi({
          name: formName.trim() || undefined,
          templateType: formTemplateType,
          cronExpr: formCronExpr.trim(),
          timezone: formTimezone.trim(),
          studentId: effectiveRole === "parent" ? selectedChildId ?? null : undefined,
          classId: effectiveRole === "parent" ? undefined : formClassId.trim() || null,
          customPrompt: formCustomPrompt.trim(),
          enabled: true,
        });
        setWorkflows((prev) => [res.workflow, ...prev]);
        setNotice(isEn ? "Schedule created and enabled." : "自动化计划已创建并启用。");
      }
      setFormOpen(false);
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : isEn ? "Failed to save schedule" : "保存计划失败");
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (wf: AgentWorkflowItem) => {
    setTogglingIds((prev) => ({ ...prev, [wf.id]: true }));
    setError(null);
    try {
      const res = await toggleAgentWorkflowApi(wf.id, !wf.enabled);
      setWorkflows((prev) => prev.map((item) => (item.id === wf.id ? res.workflow : item)));
    } catch (err) {
      setError(err instanceof Error ? err.message : isEn ? "Failed to toggle schedule" : "切换计划状态失败");
    } finally {
      setTogglingIds((prev) => {
        const next = { ...prev };
        delete next[wf.id];
        return next;
      });
    }
  };

  const handleTriggerNow = async (wf: AgentWorkflowItem) => {
    setTriggeringIds((prev) => ({ ...prev, [wf.id]: true }));
    setError(null);
    setNotice(null);
    try {
      const res = await triggerAgentWorkflowApi(wf.id);
      setWorkflows((prev) => prev.map((item) => (item.id === wf.id ? res.workflow : item)));
      onJumpToRun(res.session.id, res.run.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : isEn ? "Failed to trigger test run" : "立即试运行失败");
    } finally {
      setTriggeringIds((prev) => {
        const next = { ...prev };
        delete next[wf.id];
        return next;
      });
    }
  };

  const handleDelete = async (workflowId: string) => {
    setDeletingIds((prev) => ({ ...prev, [workflowId]: true }));
    setError(null);
    try {
      await deleteAgentWorkflowApi(workflowId);
      setWorkflows((prev) => prev.filter((item) => item.id !== workflowId));
      setConfirmDeleteId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : isEn ? "Failed to delete schedule" : "删除计划失败");
    } finally {
      setDeletingIds((prev) => {
        const next = { ...prev };
        delete next[workflowId];
        return next;
      });
    }
  };

  return (
    <div
      id="agent-subview-panel-workflows"
      role="tabpanel"
      data-testid="agent-workflows-panel"
      className="flex flex-1 flex-col gap-3 overflow-y-auto p-4"
    >
      {/* Header toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-[var(--ink-primary)]">
            <CalendarClock className="h-4 w-4 text-[var(--role-primary)]" aria-hidden="true" />
            <span>{isEn ? "Scheduled Workflows" : "自动化计划"}</span>
          </h3>
          <p className="mt-0.5 text-xs text-[var(--ink-muted)]">
            {isEn
              ? "Run periodic briefs automatically. All write actions still require your HITL confirmation."
              : "按计划自动巡检并生成简报，涉及发送通知或写操作仍需人工确认。"}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="agent-workflows-refresh-btn"
            disabled={loading}
            onClick={() => void loadWorkflows()}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
          >
            <RefreshCw
              className={`h-3 w-3 ${loading ? "animate-spin motion-reduce:animate-none" : ""}`}
              aria-hidden="true"
            />
            <span>{isEn ? "Refresh" : "刷新"}</span>
          </button>
          {visibleTemplates.length > 0 && !formOpen && (
            <button
              type="button"
              data-testid="agent-workflows-create-btn"
              onClick={() => openCreateWithTemplate(visibleTemplates[0])}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{isEn ? "New Schedule" : "新建计划"}</span>
            </button>
          )}
        </div>
      </div>

      {/* HITL safety note */}
      <div className="flex items-start gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--ink-secondary)]">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" aria-hidden="true" />
        <span>
          {isEn
            ? "Safety guardrail: Scheduled runs are read-first and queue any reminders or messages into HITL pending approvals."
            : "安全护栏：定时计划默认只读汇总；若需催交或群发通知，将自动进入待确认队列并推送站内提醒。"}
        </span>
      </div>

      {error && <InlineErrorAlert message={error} onDismiss={() => setError(null)} />}
      {notice && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-xl border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-3 py-2 text-xs text-[var(--tone-success-ink)]"
        >
          <span className="inline-flex items-center gap-1.5">
            <Check className="h-3.5 w-3.5" aria-hidden="true" />
            {notice}
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded p-0.5 opacity-75 hover:opacity-100"
            aria-label={isEn ? "Dismiss notice" : "关闭提示"}
          >
            <X className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Quick preset templates */}
      {!formOpen && visibleTemplates.length > 0 && (
        <section aria-label={isEn ? "Preset templates" : "预设模板"} className="space-y-2">
          <p className="text-xs font-semibold text-[var(--ink-secondary)]">
            {isEn ? "Quick-start Templates" : "预设模板快速创建"}
          </p>
          <div className="grid grid-cols-1 gap-2">
            {visibleTemplates.map((tpl) => (
              <div
                key={tpl.templateType}
                data-testid={`agent-workflow-template-${tpl.templateType}`}
                className="flex items-start justify-between gap-2.5 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 text-xs shadow-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5 text-[var(--role-primary)]" aria-hidden="true" />
                    <span className="font-semibold text-[var(--ink-primary)]">
                      {isEn ? tpl.titleEn : tpl.titleZh}
                    </span>
                    <span className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-xs text-[var(--ink-muted)]">
                      {isEn ? tpl.scheduleHintEn : tpl.scheduleHintZh}
                    </span>
                  </div>
                  <p className="mt-1 leading-relaxed text-[var(--ink-muted)]">
                    {isEn ? tpl.descriptionEn : tpl.descriptionZh}
                  </p>
                </div>
                <button
                  type="button"
                  data-testid={`agent-workflow-use-template-${tpl.templateType}`}
                  onClick={() => openCreateWithTemplate(tpl)}
                  className="shrink-0 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  {isEn ? "Configure" : "使用模板"}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Create / Edit form */}
      {formOpen && (
        <form
          onSubmit={(e) => void handleSaveForm(e)}
          data-testid="agent-workflow-form"
          className="space-y-3 rounded-2xl border border-[var(--role-border)] bg-[var(--surface-card)] p-3.5 text-xs shadow-xs"
        >
          <div className="flex items-center justify-between">
            <h4 className="font-semibold text-[var(--ink-primary)]">
              {editingId
                ? isEn
                  ? "Edit Schedule"
                  : "编辑自动化计划"
                : isEn
                  ? "Create Scheduled Workflow"
                  : "创建自动化计划"}
            </h4>
            <button
              type="button"
              onClick={() => {
                setFormOpen(false);
                setEditingId(null);
              }}
              className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              aria-label={isEn ? "Cancel" : "取消"}
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          {!editingId && visibleTemplates.length > 1 && (
            <div className="space-y-1">
              <label className="block font-medium text-[var(--ink-secondary)]">
                {isEn ? "Template" : "选择模板"}
              </label>
              <select
                value={formTemplateType}
                onChange={(e) => {
                  const nextType = e.target.value as AgentWorkflowTemplateType;
                  setFormTemplateType(nextType);
                  const found = visibleTemplates.find((t) => t.templateType === nextType);
                  if (found) {
                    setFormName(isEn ? found.titleEn : found.titleZh);
                    setFormCronExpr(found.defaultCronExpr);
                  }
                }}
                className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-bg)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus-visible:border-[var(--role-primary)]"
              >
                {visibleTemplates.map((tpl) => (
                  <option key={tpl.templateType} value={tpl.templateType}>
                    {isEn ? tpl.titleEn : tpl.titleZh}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="space-y-1">
            <label className="block font-medium text-[var(--ink-secondary)]">
              {isEn ? "Schedule Name" : "计划名称"}
            </label>
            <input
              type="text"
              required
              maxLength={120}
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              placeholder={isEn ? "e.g., Daily Homework Digest" : "例如：高一(2)班每日作业催交汇总"}
              className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-bg)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus-visible:border-[var(--role-primary)]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block font-medium text-[var(--ink-secondary)]">
              {isEn ? "Schedule (5-field Cron)" : "触发时间（5 位 Cron 表达式）"}
            </label>
            <div className="flex flex-wrap gap-1.5">
              {CRON_PRESETS.map((preset) => (
                <button
                  key={preset.expr}
                  type="button"
                  onClick={() => setFormCronExpr(preset.expr)}
                  className={`rounded-lg border px-2 py-0.5 text-xs font-medium transition ${
                    formCronExpr.trim() === preset.expr
                      ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                      : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  {isEn ? preset.labelEn : preset.labelZh}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input
                type="text"
                required
                value={formCronExpr}
                onChange={(e) => setFormCronExpr(e.target.value)}
                placeholder="0 17 * * 1-5"
                className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-bg)] px-2.5 py-1.5 font-mono text-xs text-[var(--ink-primary)] focus-visible:border-[var(--role-primary)]"
              />
              <select
                value={formTimezone}
                onChange={(e) => setFormTimezone(e.target.value)}
                aria-label={isEn ? "Timezone" : "时区"}
                className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-bg)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus-visible:border-[var(--role-primary)]"
              >
                {TIMEZONE_OPTIONS.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {effectiveRole !== "parent" && (
            <div className="space-y-1">
              <label className="block font-medium text-[var(--ink-secondary)]">
                {isEn ? "Target Class ID (Optional)" : "目标班级 ID（可选，留空覆盖全部任教班级）"}
              </label>
              <input
                type="text"
                value={formClassId}
                onChange={(e) => setFormClassId(e.target.value)}
                placeholder={isEn ? "Leave blank for all classes" : "例如 cls_demo_01，留空则汇总所有任教班级"}
                className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-bg)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus-visible:border-[var(--role-primary)]"
              />
            </div>
          )}

          <div className="space-y-1">
            <label className="block font-medium text-[var(--ink-secondary)]">
              {isEn ? "Additional Instructions (Optional)" : "补充提示词（可选）"}
            </label>
            <textarea
              rows={2}
              maxLength={1000}
              value={formCustomPrompt}
              onChange={(e) => setFormCustomPrompt(e.target.value)}
              placeholder={
                isEn
                  ? "e.g., Focus on math assignments due this week."
                  : "例如：重点标注连续两次未交作业的同学，并用鼓励语气草拟家校提醒。"
              }
              className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-bg)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus-visible:border-[var(--role-primary)]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setFormOpen(false);
                setEditingId(null);
              }}
              className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
            >
              {isEn ? "Cancel" : "取消"}
            </button>
            <button
              type="submit"
              data-testid="agent-workflow-submit-btn"
              disabled={saving}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
            >
              {saving && <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />}
              <span>{editingId ? (isEn ? "Save Changes" : "保存修改") : isEn ? "Create & Enable" : "创建并启用"}</span>
            </button>
          </div>
        </form>
      )}

      {/* Existing workflows list */}
      <section aria-label={isEn ? "Configured schedules" : "已配置计划"} className="space-y-2">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold text-[var(--ink-secondary)]">
            {isEn ? `Active & Saved Schedules (${workflows.length})` : `我的自动化计划（${workflows.length}）`}
          </p>
        </div>

        {loading && workflows.length === 0 ? (
          <CardListSkeleton count={2} />
        ) : workflows.length === 0 ? (
          <EmptyState
            illustration="ai"
            title={isEn ? "No scheduled workflows yet" : "还没有配置自动化计划"}
            description={
              isEn
                ? "Pick a preset template above to receive automatic periodic briefs."
                : "点击上方预设模板即可快速创建定时巡检与简报计划。"
            }
            compact
          />
        ) : (
          <ContentFadeIn className="space-y-2.5">
            {workflows.map((wf) => {
              const statusMeta = getStatusBadgeMeta(wf.lastRunStatus, isEn);
              const isToggling = Boolean(togglingIds[wf.id]);
              const isTriggering = Boolean(triggeringIds[wf.id]);
              const isDeleting = Boolean(deletingIds[wf.id]);

              return (
                <article
                  key={wf.id}
                  data-testid={`agent-workflow-card-${wf.id}`}
                  className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3 text-xs shadow-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <h4 className="truncate font-semibold text-[var(--ink-primary)]">{wf.name}</h4>
                        <span className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-0.5 text-xs text-[var(--ink-muted)]">
                          {getTemplateLabel(wf.templateType, visibleTemplates, isEn)}
                        </span>
                        {statusMeta && (
                          <span
                            className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${statusMeta.className}`}
                          >
                            {statusMeta.label}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ink-muted)]">
                        <span className="font-mono">
                          {wf.cronExpr} ({wf.timezone})
                        </span>
                        {wf.enabled && wf.nextRunAt ? (
                          <span className="tabular-nums">
                            {isEn ? "Next: " : "下次执行："}
                            {formatLocalDateTime(wf.nextRunAt, locale)}
                          </span>
                        ) : (
                          <span>{isEn ? "Paused" : "已暂停"}</span>
                        )}
                      </div>
                      {wf.customPrompt && (
                        <p className="mt-1 line-clamp-2 text-xs text-[var(--ink-secondary)]">
                          {wf.customPrompt}
                        </p>
                      )}
                      {wf.lastErrorMessage && (
                        <p className="mt-1.5 flex items-start gap-1 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2 py-1 text-xs text-[var(--tone-warning-ink)]">
                          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
                          <span className="line-clamp-2">{wf.lastErrorMessage}</span>
                        </p>
                      )}
                    </div>

                    {/* Enable / Disable switch */}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={wf.enabled}
                      aria-label={
                        wf.enabled
                          ? isEn
                            ? `Pause ${wf.name}`
                            : `暂停 ${wf.name}`
                          : isEn
                            ? `Enable ${wf.name}`
                            : `启用 ${wf.name}`
                      }
                      data-testid={`agent-workflow-toggle-${wf.id}`}
                      disabled={isToggling}
                      onClick={() => void handleToggle(wf)}
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50 ${
                        wf.enabled ? "bg-[var(--role-primary)]" : "bg-[var(--surface-border)]"
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 transform rounded-full bg-[var(--surface-card)] shadow transition ${
                          wf.enabled ? "translate-x-4.5" : "translate-x-1"
                        }`}
                      />
                    </button>
                  </div>

                  {/* Card action footer */}
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border)] pt-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`agent-workflow-trigger-${wf.id}`}
                        disabled={isTriggering}
                        onClick={() => void handleTriggerNow(wf)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2 py-1 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                      >
                        {isTriggering ? (
                          <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" aria-hidden="true" />
                        ) : (
                          <Play className="h-3 w-3" aria-hidden="true" />
                        )}
                        <span>{isEn ? "Run Now" : "立即试运行"}</span>
                      </button>

                      {wf.lastSessionId && wf.lastRunId && (
                        <button
                          type="button"
                          data-testid={`agent-workflow-jump-${wf.id}`}
                          onClick={() => onJumpToRun(wf.lastSessionId!, wf.lastRunId!)}
                          className="inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] px-2 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        >
                          <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                          <span>{isEn ? "Last Result" : "查看最近结果"}</span>
                        </button>
                      )}
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        data-testid={`agent-workflow-edit-${wf.id}`}
                        onClick={() => openEditWorkflow(wf)}
                        className="rounded-lg p-1 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                        title={isEn ? "Edit" : "编辑"}
                        aria-label={isEn ? `Edit ${wf.name}` : `编辑 ${wf.name}`}
                      >
                        <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>

                      {confirmDeleteId === wf.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            data-testid={`agent-workflow-confirm-delete-${wf.id}`}
                            disabled={isDeleting}
                            onClick={() => void handleDelete(wf.id)}
                            className="rounded-md bg-[var(--tone-danger-ink)] px-2 py-0.5 text-xs font-semibold text-white disabled:opacity-50"
                          >
                            {isEn ? "Confirm" : "确认删除"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-md border border-[var(--surface-border)] px-1.5 py-0.5 text-xs text-[var(--ink-muted)]"
                          >
                            {isEn ? "Cancel" : "取消"}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          data-testid={`agent-workflow-delete-${wf.id}`}
                          onClick={() => setConfirmDeleteId(wf.id)}
                          className="rounded-lg p-1 text-[var(--ink-muted)] transition hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)]"
                          title={isEn ? "Delete" : "删除"}
                          aria-label={isEn ? `Delete ${wf.name}` : `删除 ${wf.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </ContentFadeIn>
        )}
      </section>
    </div>
  );
}
