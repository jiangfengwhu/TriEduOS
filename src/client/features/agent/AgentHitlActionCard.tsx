import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Lock,
  Plus,
  ShieldAlert,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import type {
  AgentPendingActionItem,
  AgentRunItem,
  HitlWorkspacePrefillTarget,
  Locale,
  WorkspaceRole,
} from "@shared/types";
import { cancelAgentActionApi, confirmAgentActionApi } from "@/api";
import { useIsSandbox } from "@/core";
import {
  AGENT_WORKSPACE_REFRESH_EVENT,
  buildInitialHitlDraftValues,
  computeGradebookWeightsSum,
  normalizeWorkspaceRefreshDomains,
  parseHitlEditedParams,
  resolveHitlEnumLabel,
  resolveHitlFieldLabel,
  resolveHitlFieldWidget,
  resolveWorkspacePrefillTarget,
  type AgentWorkspaceRefreshDetail,
  type HitlAttendanceRecordDraft,
  type HitlDraftValues,
  type HitlEditableFieldMeta,
  type HitlGradebookWeightRow,
} from "@/lib/agent-store";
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
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

export interface AgentHitlActionOutcome {
  action: AgentPendingActionItem;
  run?: AgentRunItem;
  shouldResumeRun: boolean;
  result?: Record<string, unknown> | null;
}

export interface AgentHitlActionCardProps {
  action: AgentPendingActionItem;
  role?: WorkspaceRole;
  locale?: Locale;
  onUpdated?: (updated: AgentPendingActionItem, outcome?: AgentHitlActionOutcome) => void;
  onTransferToWorkspace?: (
    target: HitlWorkspacePrefillTarget,
    draftParams: Record<string, unknown>,
    action: AgentPendingActionItem,
  ) => void;
}

const STATUS_LABELS: Record<AgentPendingActionItem["status"], string> = {
  pending: "待人工审批",
  confirmed: "已确认",
  executing: "执行中",
  executed: "已执行完成",
  rejected: "已取消",
  expired: "已过期",
  failed: "执行失败",
};

const ATTENDANCE_STATUS_OPTIONS: Array<{
  value: HitlAttendanceRecordDraft["status"];
  labelZh: string;
  labelEn: string;
}> = [
  { value: "present", labelZh: "出勤", labelEn: "Present" },
  { value: "late", labelZh: "迟到", labelEn: "Late" },
  { value: "absent", labelZh: "缺勤", labelEn: "Absent" },
  { value: "excused", labelZh: "请假", labelEn: "Excused" },
];

function formatParamValue(val: unknown): string {
  if (val === null || val === undefined) return "—";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function stableJsonValue(val: unknown): string {
  if (val === undefined) return "undefined";
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

/**
 * 仅提取白名单可编辑字段中相对 paramsSnapshot 实际发生变更的字段，避免提交未修改字段。
 */
export function extractChangedHitlEditedParams(
  parsedEditedParams: Record<string, unknown>,
  paramsSnapshot: Record<string, unknown> | null | undefined,
  editableFields: readonly HitlEditableFieldMeta[],
): Record<string, unknown> {
  const allowed = new Set(editableFields.map((f) => f.name));
  const baseline = paramsSnapshot ?? {};
  const changed: Record<string, unknown> = {};
  for (const [key, nextVal] of Object.entries(parsedEditedParams)) {
    if (!allowed.has(key)) continue;
    if (stableJsonValue(nextVal) !== stableJsonValue(baseline[key])) {
      changed[key] = nextVal;
    }
  }
  return changed;
}

export function formatHitlExpiryCountdown(expiresAt?: string | null, nowMs = Date.now()): {
  isExpired: boolean;
  label: string;
  remainingMs: number | null;
} {
  if (!expiresAt) {
    return { isExpired: false, label: "", remainingMs: null };
  }
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs)) {
    return { isExpired: false, label: "", remainingMs: null };
  }
  const remainingMs = expiresMs - nowMs;
  if (remainingMs <= 0) {
    return { isExpired: true, label: "已过期", remainingMs: 0 };
  }
  const totalSec = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const label =
    mins >= 60
      ? `剩余 ${Math.floor(mins / 60)} 小时 ${mins % 60} 分`
      : `剩余 ${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return { isExpired: false, label, remainingMs };
}

function toDatetimeLocalValue(raw: string): string {
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) {
    return raw.slice(0, 16);
  }
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return raw;
  const d = new Date(parsed);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function summarizeActionResult(result: Record<string, unknown> | null): {
  title?: string;
  summary?: string;
  entries: Array<[string, string]>;
} | null {
  if (!result || typeof result !== "object") return null;
  const title = typeof result.title === "string" && result.title.trim() ? result.title.trim() : undefined;
  const summary =
    typeof result.summary === "string" && result.summary.trim() ? result.summary.trim() : undefined;
  const skip = new Set(["title", "summary", "cardId", "schemaVersion", "cardType", "uiComponent", "uiPayload"]);
  const entries: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(result)) {
    if (skip.has(k) || v === null || v === undefined) continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      entries.push([k, String(v)]);
    }
  }
  if (!title && !summary && entries.length === 0) return null;
  return { title, summary, entries };
}

export function dispatchHitlWorkspaceRefresh(action: AgentPendingActionItem): void {
  if (typeof window === "undefined") return;
  const domains = normalizeWorkspaceRefreshDomains(action.refreshDomains, action.toolName);
  if (domains.length === 0) return;
  const detail: AgentWorkspaceRefreshDetail = {
    actionId: action.id,
    toolName: action.toolName,
    status: "executed",
    paramsSnapshot: action.paramsSnapshot,
    editedParams: action.editedParams,
    result: action.result,
    errorMessage: action.errorMessage,
    updatedAt: action.updatedAt,
    domains,
  };
  window.dispatchEvent(
    new CustomEvent<AgentWorkspaceRefreshDetail>(AGENT_WORKSPACE_REFRESH_EVENT, {
      detail,
    }),
  );
}

const hitlExpiryClockListeners = new Set<() => void>();
let hitlExpiryClockNowMs = Date.now();
let hitlExpiryClockTimer: ReturnType<typeof setInterval> | null = null;

function ensureHitlExpiryClockRunning(): void {
  if (hitlExpiryClockTimer !== null) return;
  hitlExpiryClockNowMs = Date.now();
  hitlExpiryClockTimer = setInterval(() => {
    hitlExpiryClockNowMs = Date.now();
    for (const listener of hitlExpiryClockListeners) {
      listener();
    }
  }, 1000);
}

function stopHitlExpiryClockIfIdle(): void {
  if (hitlExpiryClockListeners.size === 0 && hitlExpiryClockTimer !== null) {
    clearInterval(hitlExpiryClockTimer);
    hitlExpiryClockTimer = null;
  }
}

/**
 * 订阅全局共享 1Hz 审批倒计时时钟：仅在存在活跃订阅者时运行唯一 setInterval，归零后自动停止。
 */
export function subscribeHitlExpiryClock(listener: () => void): () => void {
  hitlExpiryClockListeners.add(listener);
  ensureHitlExpiryClockRunning();
  return () => {
    hitlExpiryClockListeners.delete(listener);
    stopHitlExpiryClockIfIdle();
  };
}

export function getHitlExpiryClockNowMs(): number {
  return hitlExpiryClockListeners.size > 0 ? hitlExpiryClockNowMs : Date.now();
}

export function getHitlExpiryClockSubscriberCount(): number {
  return hitlExpiryClockListeners.size;
}

export interface HitlExpiryBadgeProps {
  expiresAt: string;
  onExpire: () => void;
}

export const HitlExpiryBadge = memo(function HitlExpiryBadge({
  expiresAt,
  onExpire,
}: HitlExpiryBadgeProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const expiredNotifiedRef = useRef(false);

  useEffect(() => {
    expiredNotifiedRef.current = false;
    setNowMs(Date.now());
  }, [expiresAt]);

  const expiryState = useMemo(
    () => formatHitlExpiryCountdown(expiresAt, nowMs),
    [expiresAt, nowMs],
  );

  const hasActiveCountdown = Boolean(expiryState.label) && !expiryState.isExpired;

  useEffect(() => {
    if (!hasActiveCountdown) return;
    return subscribeHitlExpiryClock(() => {
      setNowMs(getHitlExpiryClockNowMs());
    });
  }, [hasActiveCountdown]);

  useEffect(() => {
    if (expiryState.isExpired && !expiredNotifiedRef.current) {
      expiredNotifiedRef.current = true;
      onExpire();
    }
  }, [expiryState.isExpired, onExpire]);

  if (!expiryState.label) return null;

  return (
    <Badge
      variant="outline"
      data-testid="hitl-expiry-badge"
      className={`gap-1 text-xs ${expiryState.isExpired ? "border-red text-red" : "text-ink-muted"}`}
    >
      <Clock className="size-3" />
      <span>{expiryState.label}</span>
    </Badge>
  );
});

export const AgentHitlActionCard = memo(function AgentHitlActionCard({
  action,
  role,
  locale = "zh-CN",
  onUpdated,
  onTransferToWorkspace,
}: AgentHitlActionCardProps) {
  const isSandbox = useIsSandbox();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [readonlyOpen, setReadonlyOpen] = useState(false);
  const [tagDrafts, setTagDrafts] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const editableFields = useMemo<HitlEditableFieldMeta[]>(
    () => (Array.isArray(action.editableFields) ? (action.editableFields as HitlEditableFieldMeta[]) : []),
    [action.editableFields],
  );

  const [draftValues, setDraftValues] = useState<HitlDraftValues>(() =>
    buildInitialHitlDraftValues({
      paramsSnapshot: action.paramsSnapshot ?? {},
      editedParams: action.editedParams,
      editableFields,
    }),
  );

  useEffect(() => {
    setDraftValues(
      buildInitialHitlDraftValues({
        paramsSnapshot: action.paramsSnapshot ?? {},
        editedParams: action.editedParams,
        editableFields,
      }),
    );
    setFieldErrors({});
  }, [action.id, action.updatedAt, action.paramsSnapshot, action.editedParams, editableFields]);

  const isPending = action.status === "pending";
  const isHighRisk = action.riskLevel === "high_risk";

  const [clockExpired, setClockExpired] = useState(
    () => isPending && formatHitlExpiryCountdown(action.expiresAt).isExpired,
  );

  useEffect(() => {
    setClockExpired(isPending && formatHitlExpiryCountdown(action.expiresAt).isExpired);
  }, [action.id, action.expiresAt, isPending]);

  const handleExpiryReached = useCallback(() => {
    setClockExpired(true);
  }, []);

  const isExpired = action.status === "expired" || (isPending && clockExpired);

  const editableFieldNames = useMemo(
    () => new Set(editableFields.map((f) => f.name)),
    [editableFields],
  );

  const readonlyParamEntries = useMemo(() => {
    const entries = Object.entries(action.paramsSnapshot ?? {});
    if (editableFields.length === 0 || !isPending) {
      return entries;
    }
    return entries.filter(([key]) => !editableFieldNames.has(key));
  }, [action.paramsSnapshot, editableFieldNames, editableFields.length, isPending]);

  const workspaceTarget = useMemo(
    () => resolveWorkspacePrefillTarget(action.toolName, role, action.workspaceTarget),
    [action.toolName, action.workspaceTarget, role],
  );

  const resultSummary = useMemo(
    () => (action.status === "executed" ? summarizeActionResult(action.result) : null),
    [action.result, action.status],
  );

  const updateFieldDraft = (fieldName: string, nextValue: HitlDraftValues[string]) => {
    setDraftValues((prev) => ({ ...prev, [fieldName]: nextValue }));
    setFieldErrors((prev) => {
      if (!prev[fieldName]) return prev;
      const copy = { ...prev };
      delete copy[fieldName];
      return copy;
    });
  };

  const validateBeforeConfirm = (): { ok: true; editedParams?: Record<string, unknown> } | { ok: false } => {
    if (editableFields.length === 0) {
      return { ok: true };
    }
    const parsed = parseHitlEditedParams(editableFields, draftValues);
    if (!parsed.ok) {
      setFieldErrors({ [parsed.fieldName]: parsed.message });
      toast.error(parsed.message);
      return { ok: false };
    }
    setFieldErrors({});
    const changed = extractChangedHitlEditedParams(
      parsed.editedParams,
      action.paramsSnapshot,
      editableFields,
    );
    return {
      ok: true,
      ...(Object.keys(changed).length > 0 ? { editedParams: changed } : {}),
    };
  };

  const handleOpenConfirm = () => {
    if (isExpired) {
      toast.warning("该待确认操作已过期，无法批准执行。");
      return;
    }
    const check = validateBeforeConfirm();
    if (!check.ok) return;
    setConfirmOpen(true);
  };

  const handleApprove = async () => {
    if (isSandbox) {
      toast.warning("当前处于只读体验模式，已拦截写操作审批。");
      setConfirmOpen(false);
      return;
    }
    if (isExpired) {
      toast.warning("该待确认操作已过期，无法批准执行。");
      setConfirmOpen(false);
      return;
    }
    const check = validateBeforeConfirm();
    if (!check.ok) {
      setConfirmOpen(false);
      return;
    }

    setBusy(true);
    try {
      const res = await confirmAgentActionApi(action.id, {
        idempotencyKey: action.idempotencyKey,
        ...(check.editedParams ? { editedParams: check.editedParams } : {}),
      });
      toast.success(`已批准并执行「${action.title}」`);
      if (res.action.status === "executed") {
        dispatchHitlWorkspaceRefresh(res.action);
      }
      const shouldResumeRun =
        typeof res.shouldResumeRun === "boolean"
          ? res.shouldResumeRun
          : res.run?.status === "running" || res.run?.status === "queued";
      onUpdated?.(res.action, {
        action: res.action,
        run: res.run,
        shouldResumeRun,
        result: res.result,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批准执行失败，请稍后重试");
    } finally {
      setBusy(false);
      setConfirmOpen(false);
    }
  };

  const handleReject = async () => {
    if (isSandbox) {
      toast.warning("当前处于只读体验模式，无法修改审批状态。");
      return;
    }
    setBusy(true);
    try {
      const res = await cancelAgentActionApi(action.id, { reason: "用户主动取消" });
      toast.success(`已取消「${action.title}」`);
      onUpdated?.(res.action, {
        action: res.action,
        run: res.run,
        shouldResumeRun: false,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "取消动作失败");
    } finally {
      setBusy(false);
    }
  };

  const handleTransferDraft = () => {
    if (!workspaceTarget) return;
    const parsed = parseHitlEditedParams(editableFields, draftValues);
    const mergedDraft: Record<string, unknown> = {
      ...(action.paramsSnapshot ?? {}),
      ...(parsed.ok ? parsed.editedParams : {}),
    };
    if (onTransferToWorkspace) {
      onTransferToWorkspace(workspaceTarget, mergedDraft, action);
      return;
    }
    if (typeof window !== "undefined") {
      const targetRole = role ?? (action.actorRole === "admin" ? "teacher" : action.actorRole);
      const classId =
        typeof mergedDraft.classId === "string" && mergedDraft.classId.trim()
          ? mergedDraft.classId.trim()
          : undefined;
      const studentId =
        typeof mergedDraft.studentId === "string" && mergedDraft.studentId.trim()
          ? mergedDraft.studentId.trim()
          : undefined;
      const childStudentId =
        typeof mergedDraft.childStudentId === "string" && mergedDraft.childStudentId.trim()
          ? mergedDraft.childStudentId.trim()
          : targetRole === "parent"
            ? studentId
            : undefined;
      const assignmentId =
        typeof mergedDraft.assignmentId === "string" && mergedDraft.assignmentId.trim()
          ? mergedDraft.assignmentId.trim()
          : undefined;
      window.dispatchEvent(
        new CustomEvent("trieduos:agent-workspace-action", {
          detail: {
            kind: "prefill_form",
            role: targetRole,
            actionId: action.id,
            label: locale === "en" ? workspaceTarget.labelEn : workspaceTarget.labelZh,
            payload: {
              tab: workspaceTarget.tab,
              formKey: workspaceTarget.formKey,
              draftParams: mergedDraft,
              toolName: action.toolName,
              entityLabel: action.title,
              ...(classId ? { classId } : {}),
              ...(studentId ? { studentId } : {}),
              ...(childStudentId ? { childStudentId } : {}),
              ...(assignmentId ? { assignmentId } : {}),
            },
          },
        }),
      );
    }
  };

  const renderEditableWidget = (field: HitlEditableFieldMeta) => {
    const widget = resolveHitlFieldWidget(field);
    const fieldLabel = resolveHitlFieldLabel(field, locale);
    const placeholder =
      locale === "en" && field.placeholderEn ? field.placeholderEn : field.placeholder || "";
    const errorMsg = fieldErrors[field.name];
    const fieldId = `hitl-${action.id}-${field.name}`;
    const rawVal = draftValues[field.name];
    const disabled = busy || isExpired || isSandbox;

    if (widget === "boolean") {
      return (
        <div
          key={field.name}
          data-hitl-field={field.name}
          data-hitl-widget="boolean"
          className="flex items-center justify-between gap-3 rounded-sm border border-line-soft bg-paper/70 px-3 py-2"
        >
          <Label htmlFor={fieldId} className="text-xs font-medium text-ink">
            {fieldLabel}
            {field.required ? <span className="ml-0.5 text-red">*</span> : null}
          </Label>
          <Switch
            id={fieldId}
            checked={Boolean(rawVal)}
            disabled={disabled}
            onCheckedChange={(checked) => updateFieldDraft(field.name, Boolean(checked))}
          />
        </div>
      );
    }

    if (widget === "segmented" && Array.isArray(field.enum) && field.enum.length > 0) {
      const current = String(rawVal ?? "");
      const labelId = `${fieldId}-label`;
      return (
        <div key={field.name} data-hitl-field={field.name} data-hitl-widget="segmented" className="space-y-1.5">
          <Label id={labelId} className="text-xs font-medium text-ink">
            {fieldLabel}
            {field.required ? <span className="ml-0.5 text-red">*</span> : null}
          </Label>
          <div role="radiogroup" aria-labelledby={labelId} className="flex flex-wrap gap-1.5">
            {field.enum.map((opt) => {
              const optStr = String(opt);
              const selected = current === optStr;
              return (
                <Button
                  key={optStr}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  size="sm"
                  variant={selected ? "default" : "outline"}
                  disabled={disabled}
                  onClick={() => updateFieldDraft(field.name, optStr)}
                  className="h-7 px-2.5 text-xs"
                >
                  {resolveHitlEnumLabel(field, opt, locale)}
                </Button>
              );
            })}
          </div>
          {errorMsg ? <p className="text-xs text-red">{errorMsg}</p> : null}
        </div>
      );
    }

    if (widget === "select" && Array.isArray(field.enum) && field.enum.length > 0) {
      const current = String(rawVal ?? "");
      return (
        <div key={field.name} data-hitl-field={field.name} data-hitl-widget="select" className="space-y-1">
          <Label htmlFor={fieldId} className="text-xs font-medium text-ink">
            {fieldLabel}
            {field.required ? <span className="ml-0.5 text-red">*</span> : null}
          </Label>
          <Select
            value={current}
            disabled={disabled}
            onValueChange={(next) => updateFieldDraft(field.name, next)}
          >
            <SelectTrigger id={fieldId} className="h-8 text-xs">
              <SelectValue placeholder={placeholder || `请选择${fieldLabel}`} />
            </SelectTrigger>
            <SelectContent>
              {field.enum.map((opt) => {
                const optStr = String(opt);
                return (
                  <SelectItem key={optStr} value={optStr}>
                    {resolveHitlEnumLabel(field, opt, locale)}
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
          {errorMsg ? <p className="text-xs text-red">{errorMsg}</p> : null}
        </div>
      );
    }

    if (widget === "tag_list") {
      const tags = Array.isArray(rawVal) ? (rawVal as string[]) : [];
      const pendingTag = tagDrafts[field.name] ?? "";
      const addTag = () => {
        const trimmed = pendingTag.trim();
        if (!trimmed) return;
        if (!tags.includes(trimmed)) {
          updateFieldDraft(field.name, [...tags, trimmed]);
        }
        setTagDrafts((prev) => ({ ...prev, [field.name]: "" }));
      };
      return (
        <div key={field.name} data-hitl-field={field.name} data-hitl-widget="tag_list" className="space-y-1.5">
          <Label htmlFor={fieldId} className="text-xs font-medium text-ink">
            {fieldLabel}
            {field.required ? <span className="ml-0.5 text-red">*</span> : null}
          </Label>
          <div className="flex flex-wrap gap-1.5">
            {tags.map((tag, idx) => (
              <Badge key={`${tag}-${idx}`} variant="secondary" className="gap-1 text-xs">
                <span>{tag}</span>
                {!disabled ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`移除 ${tag}`}
                    className="size-4 p-0 hover:text-red"
                    onClick={() => updateFieldDraft(field.name, tags.filter((_, i) => i !== idx))}
                  >
                    <X className="size-3" />
                  </Button>
                ) : null}
              </Badge>
            ))}
          </div>
          <div className="flex items-center gap-1.5">
            <Input
              id={fieldId}
              value={pendingTag}
              disabled={disabled}
              placeholder={field.itemPlaceholder || placeholder || "输入后回车添加"}
              className="h-8 text-xs"
              onChange={(e) => setTagDrafts((prev) => ({ ...prev, [field.name]: e.target.value }))}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addTag();
                }
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              aria-label={locale === "en" ? `Add ${fieldLabel}` : `添加 ${fieldLabel}`}
              onClick={addTag}
            >
              <Plus className="size-3.5" />
            </Button>
          </div>
          {errorMsg ? <p className="text-xs text-red">{errorMsg}</p> : null}
        </div>
      );
    }

    if (widget === "attendance_records") {
      const rows = Array.isArray(rawVal) ? (rawVal as HitlAttendanceRecordDraft[]) : [];
      const labelId = `${fieldId}-label`;
      return (
        <div
          key={field.name}
          role="group"
          aria-labelledby={labelId}
          data-hitl-field={field.name}
          data-hitl-widget="attendance_records"
          className="space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <Label id={labelId} className="text-xs font-medium text-ink">
              {fieldLabel}
              {field.required ? <span className="ml-0.5 text-red">*</span> : null}
            </Label>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              className="h-7 px-2 text-xs"
              onClick={() =>
                updateFieldDraft(field.name, [
                  ...rows,
                  { studentUserId: "", status: "present", noteZh: "" },
                ])
              }
            >
              <Plus className="size-3" />
              <span>添加记录</span>
            </Button>
          </div>
          <div className="space-y-2">
            {rows.map((row, idx) => (
              <div
                key={`att-${idx}`}
                className="grid grid-cols-1 gap-1.5 rounded-sm border border-line-soft bg-paper/70 p-2 sm:grid-cols-[1fr_auto_1fr_auto]"
              >
                <Input
                  value={row.studentUserId}
                  disabled={disabled}
                  placeholder="学生 ID"
                  aria-label={locale === "en" ? `Row ${idx + 1} student ID` : `第 ${idx + 1} 行学生 ID`}
                  className="h-8 text-xs"
                  onChange={(e) => {
                    const next = rows.map((r, i) =>
                      i === idx ? { ...r, studentUserId: e.target.value } : r,
                    );
                    updateFieldDraft(field.name, next);
                  }}
                />
                <Select
                  value={row.status}
                  disabled={disabled}
                  onValueChange={(nextStatus) => {
                    const next = rows.map((r, i) =>
                      i === idx
                        ? { ...r, status: nextStatus as HitlAttendanceRecordDraft["status"] }
                        : r,
                    );
                    updateFieldDraft(field.name, next);
                  }}
                >
                  <SelectTrigger
                    aria-label={locale === "en" ? `Row ${idx + 1} attendance status` : `第 ${idx + 1} 行考勤状态`}
                    className="h-8 w-24 text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ATTENDANCE_STATUS_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {locale === "en" ? opt.labelEn : opt.labelZh}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input
                  value={row.noteZh ?? ""}
                  disabled={disabled}
                  placeholder="备注（可选）"
                  aria-label={locale === "en" ? `Row ${idx + 1} attendance note` : `第 ${idx + 1} 行考勤备注`}
                  className="h-8 text-xs"
                  onChange={(e) => {
                    const next = rows.map((r, i) =>
                      i === idx ? { ...r, noteZh: e.target.value } : r,
                    );
                    updateFieldDraft(field.name, next);
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={`删除第 ${idx + 1} 行考勤`}
                  onClick={() => updateFieldDraft(field.name, rows.filter((_, i) => i !== idx))}
                >
                  <Trash2 className="size-3.5 text-ink-muted" />
                </Button>
              </div>
            ))}
          </div>
          {errorMsg ? <p className="text-xs text-red">{errorMsg}</p> : null}
        </div>
      );
    }

    if (widget === "gradebook_weights") {
      const rows = Array.isArray(rawVal) ? (rawVal as HitlGradebookWeightRow[]) : [];
      const sum = computeGradebookWeightsSum(rows);
      const isBalanced = Math.abs(sum - 100) <= 0.01;
      const labelId = `${fieldId}-label`;
      return (
        <div
          key={field.name}
          role="group"
          aria-labelledby={labelId}
          data-hitl-field={field.name}
          data-hitl-widget="gradebook_weights"
          className="space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Label id={labelId} className="text-xs font-medium text-ink">
                {fieldLabel}
                {field.required ? <span className="ml-0.5 text-red">*</span> : null}
              </Label>
              <Badge
                variant="outline"
                data-testid="gradebook-weights-sum"
                className={`text-xs ${isBalanced ? "border-green/50 text-check-ink" : "border-red text-red"}`}
              >
                总计 {sum}% {isBalanced ? "✓" : "（须为 100%）"}
              </Badge>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled}
              className="h-7 px-2 text-xs"
              onClick={() => updateFieldDraft(field.name, [...rows, { category: "", weight: "0" }])}
            >
              <Plus className="size-3" />
              <span>添加分类</span>
            </Button>
          </div>
          <div className="space-y-1.5">
            {rows.map((row, idx) => (
              <div
                key={`wt-${idx}`}
                className="grid grid-cols-[1fr_6rem_auto] items-center gap-1.5 rounded-sm border border-line-soft bg-paper/70 p-2"
              >
                <Input
                  value={row.category}
                  disabled={disabled}
                  placeholder="权重分类（如 homework）"
                  aria-label={locale === "en" ? `Row ${idx + 1} weight category` : `第 ${idx + 1} 行权重分类`}
                  className="h-8 text-xs"
                  onChange={(e) => {
                    const next = rows.map((r, i) =>
                      i === idx ? { ...r, category: e.target.value } : r,
                    );
                    updateFieldDraft(field.name, next);
                  }}
                />
                <Input
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  value={row.weight}
                  disabled={disabled}
                  placeholder="%"
                  aria-label={locale === "en" ? `Row ${idx + 1} weight percentage` : `第 ${idx + 1} 行权重百分比`}
                  className="h-8 text-xs"
                  onChange={(e) => {
                    const next = rows.map((r, i) =>
                      i === idx ? { ...r, weight: e.target.value } : r,
                    );
                    updateFieldDraft(field.name, next);
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={`删除第 ${idx + 1} 行权重`}
                  onClick={() => updateFieldDraft(field.name, rows.filter((_, i) => i !== idx))}
                >
                  <Trash2 className="size-3.5 text-ink-muted" />
                </Button>
              </div>
            ))}
          </div>
          {errorMsg ? <p className="text-xs text-red">{errorMsg}</p> : null}
        </div>
      );
    }

    if (widget === "textarea") {
      return (
        <div key={field.name} data-hitl-field={field.name} data-hitl-widget="textarea" className="space-y-1">
          <Label htmlFor={fieldId} className="text-xs font-medium text-ink">
            {fieldLabel}
            {field.required ? <span className="ml-0.5 text-red">*</span> : null}
          </Label>
          <Textarea
            id={fieldId}
            rows={3}
            value={String(rawVal ?? "")}
            disabled={disabled}
            placeholder={placeholder}
            aria-invalid={Boolean(errorMsg)}
            className="text-xs"
            onChange={(e) => updateFieldDraft(field.name, e.target.value)}
          />
          {errorMsg ? <p className="text-xs text-red">{errorMsg}</p> : null}
        </div>
      );
    }

    const inputType =
      widget === "number"
        ? "number"
        : widget === "date"
          ? "date"
          : widget === "datetime"
            ? "datetime-local"
            : "text";

    const displayValue =
      widget === "datetime" ? toDatetimeLocalValue(String(rawVal ?? "")) : String(rawVal ?? "");

    return (
      <div key={field.name} data-hitl-field={field.name} data-hitl-widget={widget} className="space-y-1">
        <Label htmlFor={fieldId} className="text-xs font-medium text-ink">
          {fieldLabel}
          {field.required ? <span className="ml-0.5 text-red">*</span> : null}
        </Label>
        <Input
          id={fieldId}
          type={inputType}
          value={displayValue}
          disabled={disabled}
          min={typeof field.min === "number" ? field.min : undefined}
          max={typeof field.max === "number" ? field.max : undefined}
          step={typeof field.step === "number" ? field.step : undefined}
          placeholder={placeholder}
          aria-invalid={Boolean(errorMsg)}
          className="h-8 text-xs"
          onChange={(e) => updateFieldDraft(field.name, e.target.value)}
        />
        {errorMsg ? <p className="text-xs text-red">{errorMsg}</p> : null}
      </div>
    );
  };

  return (
    <Paper
      role="region"
      aria-live="polite"
      aria-busy={busy}
      aria-label={`待人工审批：${action.title}`}
      stock="slip"
      tape="top"
      seed={`hitl-card-${action.id}`}
      className="space-y-3 border border-line p-4"
      data-agent-hitl-card="true"
      data-hitl-status={isExpired ? "expired" : action.status}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldAlert className={`size-4 ${isHighRisk ? "text-red" : "text-marker"}`} />
            <h4 className="font-hand text-base font-bold text-ink">{action.title}</h4>
            <Badge variant="outline" className="text-xs">
              {isExpired ? STATUS_LABELS.expired : (STATUS_LABELS[action.status] ?? action.status)}
            </Badge>
            {isPending && action.expiresAt ? (
              <HitlExpiryBadge
                expiresAt={action.expiresAt}
                onExpire={handleExpiryReached}
              />
            ) : null}
          </div>
          {action.summary ? <p className="text-sm text-ink-soft">{action.summary}</p> : null}
          {action.impactSummary ? (
            <p className="text-xs text-ink-muted">影响范围：{action.impactSummary}</p>
          ) : null}
        </div>

        <Stamp
          text={isHighRisk ? "高风险确认" : "人工确认"}
          shape="rect"
          ink={isHighRisk ? "red" : "ink-you"}
          w={88}
          h={26}
          tilt={-2}
          seed={`hitl-stamp-${action.id}`}
        />
      </div>

      {isPending && editableFields.length > 0 ? (
        <div
          className="space-y-2.5 rounded-sm border border-line-soft bg-paper-shade/30 p-3"
          data-hitl-editable-form="true"
        >
          <p className="font-hand text-xs font-bold text-ink-muted">
            核对并按需微调参数（仅白名单字段可编辑）
          </p>
          <div className="space-y-2.5">{editableFields.map(renderEditableWidget)}</div>
        </div>
      ) : null}

      {readonlyParamEntries.length > 0 ? (
        <Collapsible open={readonlyOpen || editableFields.length === 0} onOpenChange={setReadonlyOpen}>
          <div className="rounded-sm border border-line-soft bg-paper-shade/40 p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="font-hand text-xs font-bold text-ink-muted">
                {editableFields.length > 0 && isPending
                  ? `上下文只读参数（共 ${readonlyParamEntries.length} 项）`
                  : `拟执行参数完整预览（共 ${readonlyParamEntries.length} 项）`}
              </p>
              {editableFields.length > 0 && isPending ? (
                <CollapsibleTrigger asChild>
                  <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5 text-xs">
                    {readonlyOpen ? (
                      <>
                        <ChevronUp className="size-3.5" />
                        <span>收起</span>
                      </>
                    ) : (
                      <>
                        <ChevronDown className="size-3.5" />
                        <span>展开全部</span>
                      </>
                    )}
                  </Button>
                </CollapsibleTrigger>
              ) : null}
            </div>
            <CollapsibleContent>
              <dl
                className="mt-2 grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2"
                data-hitl-readonly-params="true"
              >
                {readonlyParamEntries.map(([key, val]) => (
                  <div key={key} className="flex min-w-0 items-baseline gap-1.5">
                    <dt className="shrink-0 font-mono text-ink-muted">{key}:</dt>
                    <dd className="break-all font-medium text-ink">{formatParamValue(val)}</dd>
                  </div>
                ))}
              </dl>
            </CollapsibleContent>
          </div>
        </Collapsible>
      ) : null}

      {resultSummary ? (
        <div
          data-testid="hitl-result-summary"
          className="space-y-1.5 rounded-sm border border-green/40 bg-green/10 p-3 text-xs"
        >
          <div className="flex items-center gap-1.5 font-hand font-bold text-check-ink">
            <CheckCircle2 className="size-3.5 shrink-0" />
            <span>{resultSummary.title || "执行结果摘要"}</span>
          </div>
          {resultSummary.summary ? <p className="text-ink-soft">{resultSummary.summary}</p> : null}
          {resultSummary.entries.length > 0 ? (
            <dl className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {resultSummary.entries.map(([k, v]) => (
                <div key={k} className="flex min-w-0 items-baseline gap-1">
                  <dt className="shrink-0 font-mono text-ink-muted">{k}:</dt>
                  <dd className="truncate text-ink">{v}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      ) : null}

      {action.errorMessage && (action.status === "failed" || action.status === "rejected") ? (
        <div
          role="alert"
          data-testid="hitl-error-message"
          className="flex items-start gap-2 rounded-sm border border-red/40 bg-red/5 px-3 py-2 text-xs text-red"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>{action.errorMessage}</span>
        </div>
      ) : null}

      {isSandbox && isPending ? (
        <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
          <Lock className="size-3.5 shrink-0" />
          <span>只读沙盒模式已开启：批准执行前将被安全拦截保护。</span>
        </div>
      ) : null}

      {isPending ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div>
            {workspaceTarget ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                data-testid="hitl-workspace-transfer-btn"
                onClick={handleTransferDraft}
              >
                <ArrowUpRight className="size-3.5" />
                <span>
                  {locale === "en"
                    ? `Edit in ${workspaceTarget.labelEn}`
                    : `转交「${workspaceTarget.labelZh}」草稿`}
                </span>
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void handleReject()}
            >
              <XCircle className="size-3.5" />
              <span>取消动作</span>
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || isExpired}
              onClick={handleOpenConfirm}
            >
              <CheckCircle2 className="size-3.5" />
              <span>{isExpired ? "已过期" : busy ? "执行中..." : "批准并执行"}</span>
            </Button>
          </div>
        </div>
      ) : null}

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="font-hand text-xl">
              确认批准 AI 助教执行此操作？
            </AlertDialogTitle>
            <AlertDialogDescription>
              即将执行「{action.title}」（工具：{action.toolName}）。
              {action.impactSummary
                ? `影响范围：${action.impactSummary}`
                : "请核对上方参数无误后再继续。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>再检查一下</AlertDialogCancel>
            <AlertDialogAction disabled={busy || isExpired} onClick={() => void handleApprove()}>
              确认批准执行
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Paper>
  );
});
