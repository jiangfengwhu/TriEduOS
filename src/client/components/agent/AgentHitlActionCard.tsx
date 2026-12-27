import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Loader2,
  Plus,
  RotateCcw,
  ShieldAlert,
  Trash2,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentPendingActionItem, WorkspaceRole } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import {
  buildInitialHitlDraftValues,
  computeGradebookWeightsSum,
  parseHitlEditedParams,
  resolveHitlEnumLabel,
  resolveHitlFieldLabel,
  resolveHitlFieldWidget,
  resolveWorkspacePrefillTarget,
  type HitlAttendanceRecordDraft,
  type HitlDraftValues,
  type HitlEditableFieldMeta,
  type HitlGradebookWeightRow,
  type HitlPendingActionWithMeta,
  type HitlWorkspacePrefillTarget,
} from "../../lib/agent-store";

interface AgentHitlActionCardProps {
  action: AgentPendingActionItem;
  role?: WorkspaceRole;
  highlighted?: boolean;
  onConfirm: (actionId: string, editedParams?: Record<string, unknown>) => Promise<boolean>;
  onCancel: (actionId: string, reason?: string) => Promise<boolean>;
  onExpired?: (actionId: string) => void;
  onReinitiate?: (payload: {
    action: AgentPendingActionItem;
    editedParams: Record<string, unknown>;
  }) => Promise<boolean | void> | boolean | void;
  onOpenInWorkspace?: (payload: {
    action: AgentPendingActionItem;
    target: HitlWorkspacePrefillTarget;
    draftValues: Record<string, unknown>;
  }) =>
    | Promise<
        | boolean
        | { ok: boolean; deliveryStatus?: "delivered" | "queued" | "undelivered"; message?: string }
        | void
      >
    | boolean
    | { ok: boolean; deliveryStatus?: "delivered" | "queued" | "undelivered"; message?: string }
    | void;
}

export function formatHitlCountdown(remainingMs: number): string {
  const clampedSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(clampedSec / 60);
  const secs = clampedSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function parseExpiresAtMs(expiresAt?: string): number | null {
  if (!expiresAt) return null;
  const ts = Date.parse(expiresAt);
  return Number.isFinite(ts) ? ts : null;
}

const READONLY_FIELD_LABELS: Record<string, { zh: string; en: string }> = {
  classId: { zh: "目标班级", en: "Class" },
  studentId: { zh: "目标学生", en: "Student" },
  submissionId: { zh: "作业提交", en: "Submission" },
  assignmentId: { zh: "关联作业", en: "Assignment" },
  requestId: { zh: "请假单", en: "Leave Request" },
  announcementId: { zh: "关联公告", en: "Announcement" },
  parentId: { zh: "目标家长", en: "Parent" },
  teacherId: { zh: "目标教师", en: "Teacher" },
  action: { zh: "执行方式", en: "Action" },
  decision: { zh: "审批结果", en: "Decision" },
  leaveType: { zh: "请假类型", en: "Leave Type" },
  priority: { zh: "优先级", en: "Priority" },
  audience: { zh: "受众范围", en: "Audience" },
  textbookId: { zh: "关联教材", en: "Textbook" },
  chapterId: { zh: "关联章节", en: "Chapter" },
};

const ATTENDANCE_STATUS_OPTIONS: Array<{
  value: HitlAttendanceRecordDraft["status"];
  zh: string;
  en: string;
}> = [
  { value: "present", zh: "出勤", en: "Present" },
  { value: "late", zh: "迟到", en: "Late" },
  { value: "absent", zh: "缺勤", en: "Absent" },
  { value: "excused", zh: "请假", en: "Excused" },
];

const INPUT_BASE_CLASS =
  "w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] transition focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:bg-[var(--surface-muted)] disabled:opacity-65";

function formatReadonlyValue(val: unknown, isEn: boolean): string {
  if (typeof val === "boolean") {
    return val ? (isEn ? "Yes" : "是") : isEn ? "No" : "否";
  }
  if (Array.isArray(val)) {
    return isEn ? `${val.length} items` : `共 ${val.length} 项`;
  }
  if (typeof val === "object" && val !== null) {
    return isEn ? "Structured object" : "结构化数据";
  }
  const str = String(val);
  const enumMap: Record<string, { zh: string; en: string }> = {
    grade: { zh: "评分批改", en: "Grade" },
    return: { zh: "打回订正", en: "Return for revision" },
    approved: { zh: "批准", en: "Approved" },
    rejected: { zh: "驳回", en: "Rejected" },
    sick: { zh: "病假", en: "Sick leave" },
    personal: { zh: "事假", en: "Personal leave" },
    normal: { zh: "普通", en: "Normal" },
    important: { zh: "重要", en: "Important" },
    urgent: { zh: "紧急", en: "Urgent" },
    all: { zh: "全员", en: "All" },
    parents: { zh: "家长", en: "Parents" },
    students: { zh: "学生", en: "Students" },
    teachers: { zh: "教师", en: "Teachers" },
  };
  const mapped = enumMap[str];
  if (mapped) return isEn ? mapped.en : mapped.zh;
  return str.length > 40 ? `${str.slice(0, 38)}…` : str;
}

function toDatetimeLocalValue(isoOrText: string): string {
  const trimmed = isoOrText.trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 16);
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return trimmed;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromDatetimeLocalValue(localVal: string): string {
  const trimmed = localVal.trim();
  if (!trimmed) return "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) {
    return `${trimmed}:00`;
  }
  return trimmed;
}

export function AgentHitlActionCard({
  action,
  role,
  highlighted = false,
  onConfirm,
  onCancel,
  onExpired,
  onReinitiate,
  onOpenInWorkspace,
}: AgentHitlActionCardProps) {
  const { locale, t } = useI18n();
  const isEn = locale === "en";
  const typedAction = action as HitlPendingActionWithMeta;
  const editableFields: HitlEditableFieldMeta[] = typedAction.editableFields;

  const [draftValues, setDraftValues] = useState<HitlDraftValues>(() =>
    buildInitialHitlDraftValues(typedAction),
  );
  const [newTagInputs, setNewTagInputs] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState<
    "confirm" | "cancel" | "workspace" | "reinitiate" | null
  >(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [prefillNotice, setPrefillNotice] = useState<string | null>(null);
  const expiresAtMs = useMemo(() => parseExpiresAtMs(action.expiresAt), [action.expiresAt]);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [hasHydratedClock, setHasHydratedClock] = useState(false);
  const expiredNotifiedRef = useRef<string | null>(null);
  const latestTypedActionRef = useRef<HitlPendingActionWithMeta>(typedAction);
  latestTypedActionRef.current = typedAction;
  const lastDraftVersionKeyRef = useRef<string>(`${action.id}::${action.updatedAt}`);

  useEffect(() => {
    const nextVersionKey = `${action.id}::${action.updatedAt}`;
    if (lastDraftVersionKeyRef.current === nextVersionKey) {
      return;
    }
    lastDraftVersionKeyRef.current = nextVersionKey;
    setDraftValues(buildInitialHitlDraftValues(latestTypedActionRef.current));
    setNewTagInputs({});
    setValidationError(null);
    setPrefillNotice(null);
    expiredNotifiedRef.current = null;
  }, [action.id, action.updatedAt]);

  useEffect(() => {
    if (action.status !== "pending" || expiresAtMs === null) return;
    setHasHydratedClock(true);
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [action.status, expiresAtMs]);

  const remainingMs =
    action.status === "pending" && expiresAtMs !== null
      ? expiresAtMs > nowMs
        ? expiresAtMs - nowMs
        : hasHydratedClock
          ? 0
          : null
      : null;
  const isLocallyExpired =
    hasHydratedClock && action.status === "pending" && remainingMs !== null && remainingMs <= 0;
  const effectiveStatus = isLocallyExpired ? "expired" : action.status;
  const isExpiringSoon =
    effectiveStatus === "pending" && remainingMs !== null && remainingMs > 0 && remainingMs < 120_000;

  useEffect(() => {
    if (isLocallyExpired && onExpired && expiredNotifiedRef.current !== action.id) {
      expiredNotifiedRef.current = action.id;
      onExpired(action.id);
    }
  }, [action.id, isLocallyExpired, onExpired]);

  const editableNameSet = useMemo(
    () => new Set(editableFields.map((f) => f.name)),
    [editableFields],
  );

  const readonlyEntries = useMemo(
    () =>
      Object.entries(action.paramsSnapshot).filter(
        ([key, val]) => !editableNameSet.has(key) && val !== undefined && val !== null && val !== "",
      ),
    [action.paramsSnapshot, editableNameSet],
  );

  const workspaceTarget = useMemo(
    () => resolveWorkspacePrefillTarget(action.toolName, role, typedAction.workspaceTarget),
    [action.toolName, role, typedAction.workspaceTarget],
  );

  const isPending = effectiveStatus === "pending";
  const isExpired = effectiveStatus === "expired";
  const isHighRisk = action.riskLevel === "high_risk";
  const disabledAll = !isPending || submitting !== null;

  async function handleReinitiateClick() {
    if (!onReinitiate) return;
    setValidationError(null);
    const parsed = parseHitlEditedParams(editableFields, draftValues);
    const mergedParams: Record<string, unknown> = {
      ...action.paramsSnapshot,
      ...(parsed.ok ? parsed.editedParams : {}),
    };
    setSubmitting("reinitiate");
    try {
      await onReinitiate({ action, editedParams: mergedParams });
    } finally {
      setSubmitting(null);
    }
  }

  async function handleConfirmClick() {
    setValidationError(null);
    const parsed = parseHitlEditedParams(editableFields, draftValues);
    if (!parsed.ok) {
      setValidationError(parsed.message || t.agent.hitlInvalidJsonError);
      return;
    }
    setSubmitting("confirm");
    try {
      await onConfirm(action.id, parsed.editedParams);
    } finally {
      setSubmitting(null);
    }
  }

  async function handleCancelClick() {
    setValidationError(null);
    setSubmitting("cancel");
    try {
      await onCancel(action.id, t.agent.hitlDefaultCancelReason);
    } finally {
      setSubmitting(null);
    }
  }

  async function handleOpenInWorkspaceClick() {
    if (!workspaceTarget || !onOpenInWorkspace) return;
    setValidationError(null);
    const parsed = parseHitlEditedParams(editableFields, draftValues);
    if (!parsed.ok) {
      setValidationError(parsed.message || t.agent.hitlInvalidJsonError);
      return;
    }
    setSubmitting("workspace");
    try {
      const mergedDraft: Record<string, unknown> = {
        ...action.paramsSnapshot,
        ...parsed.editedParams,
      };
      const result = await onOpenInWorkspace({
        action,
        target: workspaceTarget,
        draftValues: mergedDraft,
      });
      if (result && typeof result === "object") {
        if (!result.ok || result.deliveryStatus === "undelivered") {
          setValidationError(
            result.message ||
              (isEn
                ? `Could not deliver draft to ${workspaceTarget.labelEn}.`
                : `未能将草稿送达${workspaceTarget.labelZh}，请手动切换后重试。`),
          );
          setPrefillNotice(null);
        } else if (result.deliveryStatus === "queued") {
          setPrefillNotice(
            result.message ||
              (isEn
                ? `Switching to ${workspaceTarget.labelEn} and applying draft… (pending action not executed)`
                : `正在切换至${workspaceTarget.labelZh}并填入草稿…（原待确认操作尚未执行落库）`),
          );
        } else {
          setPrefillNotice(
            result.message ||
              (isEn
                ? `Draft prefilled in ${workspaceTarget.labelEn}. This pending action has not been executed.`
                : `草稿已预填至${workspaceTarget.labelZh}，原待确认操作尚未执行落库。`),
          );
        }
      } else if (result === false) {
        setValidationError(
          isEn
            ? `Could not deliver draft to ${workspaceTarget.labelEn}.`
            : `未能将草稿送达${workspaceTarget.labelZh}，请手动切换后重试。`,
        );
        setPrefillNotice(null);
      } else {
        setPrefillNotice(
          isEn
            ? `Draft prefilled in ${workspaceTarget.labelEn}. This pending action has not been executed.`
            : `草稿已预填至${workspaceTarget.labelZh}，原待确认操作尚未执行落库。`,
        );
      }
    } finally {
      setSubmitting(null);
    }
  }

  function addTagItem(fieldName: string) {
    const candidate = (newTagInputs[fieldName] ?? "").trim();
    if (!candidate) return;
    setDraftValues((prev) => {
      const current = Array.isArray(prev[fieldName]) ? (prev[fieldName] as string[]) : [];
      if (current.includes(candidate)) return prev;
      return { ...prev, [fieldName]: [...current, candidate] };
    });
    setNewTagInputs((prev) => ({ ...prev, [fieldName]: "" }));
  }

  function updateTagItem(fieldName: string, index: number, value: string) {
    setDraftValues((prev) => {
      const current = Array.isArray(prev[fieldName]) ? [...(prev[fieldName] as string[])] : [];
      current[index] = value;
      return { ...prev, [fieldName]: current };
    });
  }

  function removeTagItem(fieldName: string, index: number) {
    setDraftValues((prev) => {
      const current = Array.isArray(prev[fieldName]) ? [...(prev[fieldName] as string[])] : [];
      current.splice(index, 1);
      return { ...prev, [fieldName]: current };
    });
  }

  function addAttendanceRow(fieldName: string) {
    setDraftValues((prev) => {
      const current = Array.isArray(prev[fieldName])
        ? [...(prev[fieldName] as HitlAttendanceRecordDraft[])]
        : [];
      current.push({ studentUserId: "", status: "present", noteZh: "" });
      return { ...prev, [fieldName]: current };
    });
  }

  function updateAttendanceRow(
    fieldName: string,
    index: number,
    patch: Partial<HitlAttendanceRecordDraft>,
  ) {
    setDraftValues((prev) => {
      const current = Array.isArray(prev[fieldName])
        ? [...(prev[fieldName] as HitlAttendanceRecordDraft[])]
        : [];
      const existing = current[index] ?? { studentUserId: "", status: "present" };
      current[index] = { ...existing, ...patch };
      return { ...prev, [fieldName]: current };
    });
  }

  function removeAttendanceRow(fieldName: string, index: number) {
    setDraftValues((prev) => {
      const current = Array.isArray(prev[fieldName])
        ? [...(prev[fieldName] as HitlAttendanceRecordDraft[])]
        : [];
      current.splice(index, 1);
      return { ...prev, [fieldName]: current };
    });
  }

  function addGradebookWeightRow(fieldName: string) {
    setDraftValues((prev) => {
      const current = Array.isArray(prev[fieldName])
        ? [...(prev[fieldName] as HitlGradebookWeightRow[])]
        : [];
      current.push({ category: "", weight: "0" });
      return { ...prev, [fieldName]: current };
    });
  }

  function updateGradebookWeightRow(
    fieldName: string,
    index: number,
    patch: Partial<HitlGradebookWeightRow>,
  ) {
    setDraftValues((prev) => {
      const current = Array.isArray(prev[fieldName])
        ? [...(prev[fieldName] as HitlGradebookWeightRow[])]
        : [];
      const existing = current[index] ?? { category: "", weight: "" };
      current[index] = { ...existing, ...patch };
      return { ...prev, [fieldName]: current };
    });
  }

  function removeGradebookWeightRow(fieldName: string, index: number) {
    setDraftValues((prev) => {
      const current = Array.isArray(prev[fieldName])
        ? [...(prev[fieldName] as HitlGradebookWeightRow[])]
        : [];
      current.splice(index, 1);
      return { ...prev, [fieldName]: current };
    });
  }

  const statusBadge = (() => {
    switch (effectiveStatus) {
      case "pending":
        return (
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${
              isHighRisk
                ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                : "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] text-[var(--tone-warning-ink)]"
            }`}
          >
            <ShieldAlert className="h-3 w-3" aria-hidden="true" />
            {isHighRisk ? t.agent.hitlHighRiskBadge : t.agent.hitlWriteBadge}
          </span>
        );
      case "executed":
      case "confirmed":
        return (
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-2 py-0.5 text-[10px] font-bold text-[var(--tone-success-ink)]">
            <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
            {t.agent.hitlStatusExecuted}
          </span>
        );
      case "rejected":
        return (
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] px-2 py-0.5 text-[10px] font-bold text-[var(--tone-neutral-ink)]">
            <XCircle className="h-3 w-3" aria-hidden="true" />
            {t.agent.hitlStatusRejected}
          </span>
        );
      case "expired":
        return (
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-neutral-border)] bg-[var(--tone-neutral-bg)] px-2 py-0.5 text-[10px] font-bold text-[var(--ink-muted)]">
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            {t.agent.hitlStatusExpired}
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-0.5 text-[10px] font-bold text-[var(--tone-danger-ink)]">
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            {t.agent.hitlStatusFailed}
          </span>
        );
    }
  })();

  const cardSurfaceClass = isPending
    ? isHighRisk
      ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)]/55"
      : "border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]/55"
    : "border-[var(--surface-border)] bg-[var(--surface-card)]";

  return (
    <article
      id={`agent-hitl-card-${action.id}`}
      data-testid={`agent-hitl-card-${action.id}`}
      data-hitl-status={effectiveStatus}
      data-hitl-risk={action.riskLevel}
      aria-label={action.title}
      className={`rounded-2xl border p-3.5 text-xs shadow-xs transition ${
        highlighted ? "ring-2 ring-[var(--role-primary)] ring-offset-1" : ""
      } ${cardSurfaceClass}`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold text-[var(--ink-primary)]">{action.title}</p>
          <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">{action.summary}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {isPending && remainingMs !== null && (
            <span
              data-testid={`hitl-countdown-${action.id}`}
              data-expiring-soon={isExpiringSoon ? "true" : "false"}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
                isExpiringSoon
                  ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                  : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)]"
              }`}
              title={t.agent.hitlCountdownLabel}
            >
              <Clock className="h-3 w-3" aria-hidden="true" />
              <span>
                {isExpiringSoon ? `${t.agent.hitlExpiringSoonLabel} ` : `${t.agent.hitlCountdownLabel} `}
                {formatHitlCountdown(remainingMs)}
              </span>
            </span>
          )}
          {statusBadge}
        </div>
      </div>

      {/* Impact Summary */}
      {action.impactSummary && (
        <div
          className={`mt-2.5 rounded-xl border px-3 py-2 text-[11px] leading-relaxed text-[var(--ink-secondary)] ${
            isHighRisk
              ? "border-[var(--tone-danger-border)] bg-[var(--surface-card)]"
              : "border-[var(--tone-warning-border)] bg-[var(--surface-card)]"
          }`}
        >
          <span
            className={`font-semibold ${
              isHighRisk ? "text-[var(--tone-danger-ink)]" : "text-[var(--tone-warning-ink)]"
            }`}
          >
            {t.agent.hitlImpactLabel}：
          </span>
          <span>{action.impactSummary}</span>
        </div>
      )}

      {/* Locked Read-Only Target Parameters (Human-Readable) */}
      {readonlyEntries.length > 0 && (
        <div className="mt-2.5">
          <p className="mb-1 text-[10px] font-semibold tracking-wide text-[var(--ink-muted)] uppercase">
            {t.agent.hitlReadonlyTargetLabel}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {readonlyEntries.map(([key, val]) => {
              const labelInfo = READONLY_FIELD_LABELS[key];
              const label = labelInfo ? (isEn ? labelInfo.en : labelInfo.zh) : key;
              return (
                <span
                  key={key}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)]"
                >
                  <span className="text-[var(--ink-muted)]">{label}：</span>
                  <span className="font-medium text-[var(--ink-primary)]">
                    {formatReadonlyValue(val, isEn)}
                  </span>
                </span>
              );
            })}
          </div>
        </div>
      )}

      {/* Editable Whitelisted Parameters (Structured Semantic Controls) */}
      {editableFields.length > 0 && (
        <div className="mt-3 space-y-2.5">
          <p className="text-[11px] font-semibold text-[var(--ink-secondary)]">
            {t.agent.hitlEditableParamsLabel}
          </p>
          <div className="space-y-2.5">
            {editableFields.map((field) => {
              const inputId = `hitl-${action.id}-${field.name}`;
              const val = draftValues[field.name];
              const widget = resolveHitlFieldWidget(field);
              const displayLabel = resolveHitlFieldLabel(field, locale);
              const placeholder =
                isEn && field.placeholderEn ? field.placeholderEn : (field.placeholder ?? "");

              if (widget === "boolean") {
                return (
                  <label
                    key={field.name}
                    htmlFor={inputId}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2"
                  >
                    <span className="text-[11px] font-medium text-[var(--ink-primary)]">
                      {displayLabel}
                    </span>
                    <input
                      id={inputId}
                      data-testid={`hitl-field-${field.name}`}
                      type="checkbox"
                      disabled={disabledAll}
                      checked={Boolean(val)}
                      onChange={(e) =>
                        setDraftValues((prev) => ({ ...prev, [field.name]: e.target.checked }))
                      }
                      className="h-4 w-4 rounded border-[var(--surface-border)] accent-[var(--role-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                    />
                  </label>
                );
              }

              if (widget === "segmented" && field.enum && field.enum.length > 0) {
                const currentVal = String(val ?? "");
                return (
                  <div key={field.name}>
                    <span className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]">
                      {displayLabel}
                      {field.required && (
                        <span className="ml-0.5 text-[var(--tone-danger-ink)]">*</span>
                      )}
                    </span>
                    <div
                      role="radiogroup"
                      aria-label={displayLabel}
                      data-testid={`hitl-field-${field.name}`}
                      className="flex flex-wrap gap-1.5"
                    >
                      {field.enum.map((opt) => {
                        const optStr = String(opt);
                        const selected = currentVal === optStr;
                        const optLabel = resolveHitlEnumLabel(field, opt, locale);
                        return (
                          <button
                            key={optStr}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            data-testid={`hitl-field-${field.name}-opt-${optStr}`}
                            disabled={disabledAll}
                            onClick={() =>
                              setDraftValues((prev) => ({ ...prev, [field.name]: optStr }))
                            }
                            className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-60 ${
                              selected
                                ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            {optLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              }

              if (field.enum && field.enum.length > 0) {
                return (
                  <div key={field.name}>
                    <label
                      htmlFor={inputId}
                      className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]"
                    >
                      {displayLabel}
                      {field.required && (
                        <span className="ml-0.5 text-[var(--tone-danger-ink)]">*</span>
                      )}
                    </label>
                    <select
                      id={inputId}
                      data-testid={`hitl-field-${field.name}`}
                      disabled={disabledAll}
                      value={String(val ?? "")}
                      onChange={(e) =>
                        setDraftValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                      }
                      className={INPUT_BASE_CLASS}
                    >
                      {field.enum.map((opt) => {
                        const optStr = String(opt);
                        return (
                          <option key={optStr} value={optStr}>
                            {resolveHitlEnumLabel(field, opt, locale)}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                );
              }

              if (widget === "tag_list" && field.type === "array") {
                const items = Array.isArray(val) ? (val as string[]) : [];
                const addInput = newTagInputs[field.name] ?? "";
                return (
                  <div
                    key={field.name}
                    data-testid={`hitl-field-${field.name}`}
                    className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-2.5"
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                        {displayLabel}
                        {field.required && (
                          <span className="ml-0.5 text-[var(--tone-danger-ink)]">*</span>
                        )}
                      </span>
                      <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-muted)] tabular-nums">
                        {isEn ? `${items.length} items` : `${items.length} 项`}
                      </span>
                    </div>

                    {items.length > 0 ? (
                      <div className="space-y-1.5">
                        {items.map((item, idx) => (
                          <div key={`${field.name}-${idx}`} className="flex items-center gap-1.5">
                            <input
                              type="text"
                              aria-label={`${displayLabel} #${idx + 1}`}
                              data-testid={`hitl-tag-item-${field.name}-${idx}`}
                              disabled={disabledAll}
                              value={item}
                              onChange={(e) => updateTagItem(field.name, idx, e.target.value)}
                              className={INPUT_BASE_CLASS}
                            />
                            {isPending && (
                              <button
                                type="button"
                                disabled={disabledAll}
                                onClick={() => removeTagItem(field.name, idx)}
                                aria-label={isEn ? "Remove item" : "删除该项"}
                                className="shrink-0 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-1.5 text-[var(--ink-muted)] transition hover:border-[var(--tone-danger-border)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-[var(--ink-muted)]">
                        {isEn ? "No items yet." : "暂无条目，可在下方新增。"}
                      </p>
                    )}

                    {isPending && (
                      <div className="mt-2 flex items-center gap-1.5">
                        <input
                          id={inputId}
                          type="text"
                          data-testid={`hitl-tag-add-input-${field.name}`}
                          disabled={disabledAll}
                          value={addInput}
                          placeholder={
                            field.itemPlaceholder ||
                            (isEn ? "Add new item..." : "输入新条目后点击添加")
                          }
                          onChange={(e) =>
                            setNewTagInputs((prev) => ({ ...prev, [field.name]: e.target.value }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              addTagItem(field.name);
                            }
                          }}
                          className={INPUT_BASE_CLASS}
                        />
                        <button
                          type="button"
                          data-testid={`hitl-tag-add-btn-${field.name}`}
                          disabled={disabledAll || !addInput.trim()}
                          onClick={() => addTagItem(field.name)}
                          className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--role-soft)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                        >
                          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{isEn ? "Add" : "添加"}</span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              }

              if (widget === "attendance_records" && field.type === "array") {
                const rows = Array.isArray(val) ? (val as HitlAttendanceRecordDraft[]) : [];
                return (
                  <div
                    key={field.name}
                    data-testid={`hitl-field-${field.name}`}
                    className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-2.5"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                        {displayLabel}
                        {field.required && (
                          <span className="ml-0.5 text-[var(--tone-danger-ink)]">*</span>
                        )}
                      </span>
                      <span className="rounded-full bg-[var(--surface-muted)] px-2 py-0.5 text-[10px] font-medium text-[var(--ink-muted)] tabular-nums">
                        {isEn ? `${rows.length} students` : `${rows.length} 人`}
                      </span>
                    </div>

                    <div className="space-y-2">
                      {rows.map((row, idx) => (
                        <div
                          key={`${field.name}-row-${idx}`}
                          data-testid={`hitl-attendance-row-${idx}`}
                          className="space-y-1.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/50 p-2"
                        >
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              aria-label={isEn ? `Student ID #${idx + 1}` : `第 ${idx + 1} 位学生 ID`}
                              data-testid={`hitl-attendance-student-${idx}`}
                              disabled={disabledAll}
                              value={row.studentUserId}
                              placeholder={isEn ? "Student ID" : "学生 ID"}
                              onChange={(e) =>
                                updateAttendanceRow(field.name, idx, {
                                  studentUserId: e.target.value,
                                })
                              }
                              className={INPUT_BASE_CLASS}
                            />
                            <select
                              aria-label={isEn ? `Status #${idx + 1}` : `第 ${idx + 1} 位考勤状态`}
                              data-testid={`hitl-attendance-status-${idx}`}
                              disabled={disabledAll}
                              value={row.status}
                              onChange={(e) =>
                                updateAttendanceRow(field.name, idx, {
                                  status: e.target.value as HitlAttendanceRecordDraft["status"],
                                })
                              }
                              className="w-28 shrink-0 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-2 py-1.5 text-xs text-[var(--ink-primary)] focus:bg-[var(--surface-input-focus)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)] disabled:bg-[var(--surface-muted)] disabled:opacity-65"
                            >
                              {ATTENDANCE_STATUS_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {isEn ? opt.en : opt.zh}
                                </option>
                              ))}
                            </select>
                            {isPending && (
                              <button
                                type="button"
                                disabled={disabledAll}
                                onClick={() => removeAttendanceRow(field.name, idx)}
                                aria-label={isEn ? "Remove student row" : "移除该生记录"}
                                className="shrink-0 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] p-1.5 text-[var(--ink-muted)] transition hover:border-[var(--tone-danger-border)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                          <input
                            type="text"
                            aria-label={isEn ? `Note #${idx + 1}` : `第 ${idx + 1} 位考勤备注`}
                            data-testid={`hitl-attendance-note-${idx}`}
                            disabled={disabledAll}
                            value={row.noteZh ?? ""}
                            placeholder={isEn ? "Optional note (e.g., late 5 min)" : "可选备注（如：迟到 5 分钟）"}
                            onChange={(e) =>
                              updateAttendanceRow(field.name, idx, { noteZh: e.target.value })
                            }
                            className={INPUT_BASE_CLASS}
                          />
                        </div>
                      ))}
                    </div>

                    {isPending && (
                      <button
                        type="button"
                        data-testid={`hitl-attendance-add-btn-${field.name}`}
                        disabled={disabledAll}
                        onClick={() => addAttendanceRow(field.name)}
                        className="mt-2 inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--role-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        <span>{isEn ? "Add Student Record" : "新增学生考勤行"}</span>
                      </button>
                    )}
                  </div>
                );
              }

              if (widget === "gradebook_weights") {
                const rows = Array.isArray(val) ? (val as HitlGradebookWeightRow[]) : [];
                const totalWeight = computeGradebookWeightsSum(rows);
                const isBalanced = Math.abs(totalWeight - 100) <= 0.01;
                return (
                  <div
                    key={field.name}
                    data-testid={`hitl-field-${field.name}`}
                    className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-2.5"
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <span className="text-[11px] font-medium text-[var(--ink-secondary)]">
                        {displayLabel}
                        {field.required && (
                          <span className="ml-0.5 text-[var(--tone-danger-ink)]">*</span>
                        )}
                      </span>
                      <span
                        data-testid={`hitl-weights-total-${field.name}`}
                        data-weights-balanced={isBalanced ? "true" : "false"}
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
                          isBalanced
                            ? "border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                            : "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                        }`}
                      >
                        {isEn
                          ? `Total: ${totalWeight}%${isBalanced ? "" : " (must be 100%)"}`
                          : `总计 ${totalWeight}%${isBalanced ? "（已配平）" : "（需等于 100%）"}`}
                      </span>
                    </div>

                    {rows.length > 0 ? (
                      <div className="space-y-1.5">
                        {rows.map((row, idx) => (
                          <div
                            key={`${field.name}-weight-${idx}`}
                            data-testid={`hitl-weight-row-${idx}`}
                            className="flex items-center gap-1.5"
                          >
                            <input
                              type="text"
                              aria-label={isEn ? `Weight category #${idx + 1}` : `第 ${idx + 1} 项权重分类`}
                              data-testid={`hitl-weight-category-${idx}`}
                              disabled={disabledAll}
                              value={row.category}
                              placeholder={isEn ? "Category (e.g. homework)" : "分类名（如 homework）"}
                              onChange={(e) =>
                                updateGradebookWeightRow(field.name, idx, {
                                  category: e.target.value,
                                })
                              }
                              className={INPUT_BASE_CLASS}
                            />
                            <div className="relative w-24 shrink-0">
                              <input
                                type="number"
                                min={0}
                                max={100}
                                step={1}
                                aria-label={isEn ? `Weight percent #${idx + 1}` : `第 ${idx + 1} 项权重占比`}
                                data-testid={`hitl-weight-value-${idx}`}
                                disabled={disabledAll}
                                value={row.weight}
                                onChange={(e) =>
                                  updateGradebookWeightRow(field.name, idx, {
                                    weight: e.target.value,
                                  })
                                }
                                className={`${INPUT_BASE_CLASS} pr-6 text-right tabular-nums`}
                              />
                              <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-[11px] text-[var(--ink-muted)]">
                                %
                              </span>
                            </div>
                            {isPending && (
                              <button
                                type="button"
                                disabled={disabledAll}
                                onClick={() => removeGradebookWeightRow(field.name, idx)}
                                aria-label={isEn ? "Remove weight row" : "移除该权重分类"}
                                className="shrink-0 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-1.5 text-[var(--ink-muted)] transition hover:border-[var(--tone-danger-border)] hover:bg-[var(--tone-danger-bg)] hover:text-[var(--tone-danger-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                              >
                                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-[var(--ink-muted)]">
                        {isEn ? "No weight categories yet." : "暂无权重分类，请点击下方新增。"}
                      </p>
                    )}

                    {isPending && (
                      <button
                        type="button"
                        data-testid={`hitl-weights-add-btn-${field.name}`}
                        disabled={disabledAll}
                        onClick={() => addGradebookWeightRow(field.name)}
                        className="mt-2 inline-flex items-center gap-1 rounded-lg border border-[var(--surface-border)] bg-[var(--role-soft)] px-2.5 py-1 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
                      >
                        <Plus className="h-3 w-3" aria-hidden="true" />
                        <span>{isEn ? "Add Category" : "新增权重分类"}</span>
                      </button>
                    )}
                  </div>
                );
              }

              if (widget === "date") {
                return (
                  <div key={field.name}>
                    <label
                      htmlFor={inputId}
                      className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]"
                    >
                      {displayLabel}
                      {field.required && (
                        <span className="ml-0.5 text-[var(--tone-danger-ink)]">*</span>
                      )}
                    </label>
                    <input
                      id={inputId}
                      data-testid={`hitl-field-${field.name}`}
                      type="date"
                      disabled={disabledAll}
                      value={String(val ?? "")}
                      onChange={(e) =>
                        setDraftValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                      }
                      className={INPUT_BASE_CLASS}
                    />
                  </div>
                );
              }

              if (widget === "datetime") {
                return (
                  <div key={field.name}>
                    <label
                      htmlFor={inputId}
                      className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]"
                    >
                      {displayLabel}
                      {field.required && (
                        <span className="ml-0.5 text-[var(--tone-danger-ink)]">*</span>
                      )}
                    </label>
                    <input
                      id={inputId}
                      data-testid={`hitl-field-${field.name}`}
                      type="datetime-local"
                      disabled={disabledAll}
                      value={toDatetimeLocalValue(String(val ?? ""))}
                      onChange={(e) =>
                        setDraftValues((prev) => ({
                          ...prev,
                          [field.name]: fromDatetimeLocalValue(e.target.value),
                        }))
                      }
                      className={INPUT_BASE_CLASS}
                    />
                  </div>
                );
              }

              if (widget === "number") {
                return (
                  <div key={field.name}>
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <label
                        htmlFor={inputId}
                        className="text-[11px] font-medium text-[var(--ink-secondary)]"
                      >
                        {displayLabel}
                        {field.required && (
                          <span className="ml-0.5 text-[var(--tone-danger-ink)]">*</span>
                        )}
                      </label>
                      {(field.min !== undefined || field.max !== undefined) && (
                        <span className="text-[10px] text-[var(--ink-muted)] tabular-nums">
                          {field.min ?? "—"} ~ {field.max ?? "—"}
                        </span>
                      )}
                    </div>
                    <input
                      id={inputId}
                      data-testid={`hitl-field-${field.name}`}
                      type="number"
                      min={field.min}
                      max={field.max}
                      step={field.step ?? (field.type === "integer" ? 1 : "any")}
                      disabled={disabledAll}
                      value={String(val ?? "")}
                      onChange={(e) =>
                        setDraftValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                      }
                      className={INPUT_BASE_CLASS}
                    />
                  </div>
                );
              }

              const isMultiline =
                widget === "textarea" || field.type === "array" || field.type === "object";

              return (
                <div key={field.name}>
                  <label
                    htmlFor={inputId}
                    className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]"
                  >
                    {displayLabel}
                    {field.required && (
                      <span className="ml-0.5 text-[var(--tone-danger-ink)]">*</span>
                    )}
                  </label>
                  {isMultiline ? (
                    <textarea
                      id={inputId}
                      data-testid={`hitl-field-${field.name}`}
                      rows={field.type === "array" || field.type === "object" ? 3 : 2}
                      disabled={disabledAll}
                      placeholder={placeholder}
                      value={typeof val === "string" ? val : JSON.stringify(val ?? "", null, 2)}
                      onChange={(e) =>
                        setDraftValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                      }
                      className={INPUT_BASE_CLASS}
                    />
                  ) : (
                    <input
                      id={inputId}
                      data-testid={`hitl-field-${field.name}`}
                      type="text"
                      disabled={disabledAll}
                      placeholder={placeholder}
                      value={String(val ?? "")}
                      onChange={(e) =>
                        setDraftValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                      }
                      className={INPUT_BASE_CLASS}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Collapsible Advanced JSON Preview */}
      <details className="mt-2.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)]/80 px-2.5 py-1.5">
        <summary className="cursor-pointer text-[10px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]">
          {t.agent.hitlTechnicalDetails}
        </summary>
        <pre className="mt-1.5 max-h-36 overflow-auto rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-2 font-mono text-[10px] leading-relaxed text-[var(--ink-primary)]">
          {JSON.stringify(action.paramsSnapshot, null, 2)}
        </pre>
      </details>

      {prefillNotice && (
        <p
          role="status"
          data-testid={`hitl-prefill-notice-${action.id}`}
          className="mt-2 rounded-lg border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--tone-info-ink)]"
        >
          {prefillNotice}
        </p>
      )}

      {validationError && (
        <p
          role="alert"
          className="mt-2 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2.5 py-1.5 text-[11px] font-medium text-[var(--tone-danger-ink)]"
        >
          {validationError}
        </p>
      )}

      {/* Action Buttons or Outcome Notice */}
      {isPending ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border)] pt-2.5">
          {workspaceTarget && onOpenInWorkspace ? (
            <button
              type="button"
              data-testid={`hitl-prefill-btn-${action.id}`}
              disabled={submitting !== null}
              onClick={() => void handleOpenInWorkspaceClick()}
              className="inline-flex items-center gap-1 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
            >
              {submitting === "workspace" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{isEn ? "Open & Prefill in Workspace" : "在主工作区打开并预填"}</span>
            </button>
          ) : (
            <span />
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              data-testid={`hitl-cancel-btn-${action.id}`}
              disabled={submitting !== null}
              onClick={() => void handleCancelClick()}
              className="inline-flex items-center gap-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-semibold text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
            >
              {submitting === "cancel" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>
                {submitting === "cancel" ? t.agent.hitlCancellingBtn : t.agent.hitlCancelBtn}
              </span>
            </button>
            <button
              type="button"
              data-testid={`hitl-confirm-btn-${action.id}`}
              disabled={submitting !== null}
              onClick={() => void handleConfirmClick()}
              className={`inline-flex items-center gap-1 rounded-xl px-3.5 py-1.5 text-xs font-semibold shadow-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50 ${
                isHighRisk
                  ? "border border-[var(--tone-danger-border)] bg-[var(--tone-danger-ink)] text-[var(--ink-inverse)] hover:opacity-90"
                  : "bg-[var(--role-primary)] text-[var(--role-primary-ink)] hover:opacity-90"
              }`}
            >
              {submitting === "confirm" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>
                {submitting === "confirm" ? t.agent.hitlConfirmingBtn : t.agent.hitlConfirmBtn}
              </span>
            </button>
          </div>
        </div>
      ) : isExpired ? (
        <div
          data-testid={`hitl-expired-panel-${action.id}`}
          className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)]/60 px-3 py-2 text-[11px] text-[var(--tone-warning-ink)]"
        >
          <span className="min-w-0 flex-1">{t.agent.hitlExpiredBanner}</span>
          {onReinitiate && (
            <button
              type="button"
              data-testid={`hitl-reinitiate-btn-${action.id}`}
              disabled={submitting !== null}
              onClick={() => void handleReinitiateClick()}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--role-soft-ink)] transition hover:bg-[var(--role-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
            >
              {submitting === "reinitiate" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>
                {submitting === "reinitiate"
                  ? t.agent.hitlReinitiatingBtn
                  : t.agent.hitlReinitiateBtn}
              </span>
            </button>
          )}
        </div>
      ) : (
        <div className="mt-2.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-3 py-2 text-[11px] text-[var(--ink-secondary)]">
          {effectiveStatus === "executed" || effectiveStatus === "confirmed"
            ? t.agent.hitlConfirmedNotice
            : effectiveStatus === "rejected"
              ? t.agent.hitlCancelledNotice
              : action.errorMessage || t.agent.hitlStatusFailed}
        </div>
      )}
    </article>
  );
}
