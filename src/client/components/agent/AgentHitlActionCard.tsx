import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { AgentPendingActionItem } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { buildInitialHitlDraftValues, parseHitlEditedParams } from "../../lib/agent-store";

interface AgentHitlActionCardProps {
  action: AgentPendingActionItem;
  highlighted?: boolean;
  onConfirm: (actionId: string, editedParams?: Record<string, unknown>) => Promise<boolean>;
  onCancel: (actionId: string, reason?: string) => Promise<boolean>;
}

export function AgentHitlActionCard({
  action,
  highlighted = false,
  onConfirm,
  onCancel,
}: AgentHitlActionCardProps) {
  const { t } = useI18n();
  const [draftValues, setDraftValues] = useState<Record<string, string | boolean>>(() =>
    buildInitialHitlDraftValues(action),
  );
  const [submitting, setSubmitting] = useState<"confirm" | "cancel" | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    setDraftValues(buildInitialHitlDraftValues(action));
    setValidationError(null);
  }, [action.id, action.updatedAt, action]);

  const editableNameSet = useMemo(
    () => new Set(action.editableFields.map((f) => f.name)),
    [action.editableFields],
  );

  const readonlyEntries = useMemo(
    () =>
      Object.entries(action.paramsSnapshot).filter(
        ([key, val]) => !editableNameSet.has(key) && val !== undefined && val !== null && val !== "",
      ),
    [action.paramsSnapshot, editableNameSet],
  );

  const isPending = action.status === "pending";
  const isHighRisk = action.riskLevel === "high_risk";

  async function handleConfirmClick() {
    setValidationError(null);
    const parsed = parseHitlEditedParams(action.editableFields, draftValues);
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
      await onCancel(action.id, "用户在确认卡片中主动取消");
    } finally {
      setSubmitting(null);
    }
  }

  const statusBadge = (() => {
    switch (action.status) {
      case "pending":
        return (
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
              isHighRisk
                ? "bg-rose-100 text-rose-800"
                : "bg-amber-100 text-amber-800"
            }`}
          >
            <ShieldAlert className="h-3 w-3" />
            {isHighRisk ? t.agent.hitlHighRiskBadge : t.agent.hitlWriteBadge}
          </span>
        );
      case "executed":
      case "confirmed":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
            <CheckCircle2 className="h-3 w-3" />
            {t.agent.hitlStatusExecuted}
          </span>
        );
      case "rejected":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-700">
            <XCircle className="h-3 w-3" />
            {t.agent.hitlStatusRejected}
          </span>
        );
      case "expired":
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-600">
            <AlertTriangle className="h-3 w-3" />
            {t.agent.hitlStatusExpired}
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
            <AlertTriangle className="h-3 w-3" />
            {t.agent.hitlStatusFailed}
          </span>
        );
    }
  })();

  return (
    <div
      id={`agent-hitl-card-${action.id}`}
      data-testid={`agent-hitl-card-${action.id}`}
      data-hitl-status={action.status}
      className={`rounded-2xl border p-3.5 text-xs shadow-xs transition ${
        highlighted ? "ring-2 ring-[var(--role-primary)] ring-offset-1" : ""
      } ${
        isPending
          ? isHighRisk
            ? "border-rose-300 bg-rose-50/70"
            : "border-amber-300 bg-amber-50/70"
          : "border-[var(--surface-border)] bg-[var(--surface-card)]"
      }`}
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold text-slate-900">{action.title}</p>
          <p className="mt-0.5 text-[11px] text-slate-600">{action.summary}</p>
        </div>
        {statusBadge}
      </div>

      {/* Impact Summary */}
      {action.impactSummary && (
        <div className="mt-2.5 rounded-xl border border-amber-200/80 bg-white/80 px-3 py-2 text-[11px] leading-relaxed text-slate-700">
          <span className="font-semibold text-amber-900">{t.agent.hitlImpactLabel}：</span>
          <span>{action.impactSummary}</span>
        </div>
      )}

      {/* Locked Read-Only Target Parameters */}
      {readonlyEntries.length > 0 && (
        <div className="mt-2.5">
          <p className="mb-1 text-[10px] font-semibold tracking-wide text-slate-500 uppercase">
            {t.agent.hitlReadonlyTargetLabel}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {readonlyEntries.map(([key, val]) => (
              <span
                key={key}
                className="rounded-lg border border-slate-200 bg-white/90 px-2 py-0.5 font-mono text-[10px] text-slate-600"
              >
                {key}: {typeof val === "object" ? JSON.stringify(val) : String(val)}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Editable Whitelisted Parameters */}
      {action.editableFields.length > 0 && (
        <div className="mt-3 space-y-2">
          <p className="text-[11px] font-semibold text-slate-700">
            {t.agent.hitlEditableParamsLabel}
          </p>
          <div className="space-y-2">
            {action.editableFields.map((field) => {
              const inputId = `hitl-${action.id}-${field.name}`;
              const val = draftValues[field.name];

              if (field.type === "boolean") {
                return (
                  <label
                    key={field.name}
                    htmlFor={inputId}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2"
                  >
                    <span className="text-[11px] font-medium text-slate-800">{field.label}</span>
                    <input
                      id={inputId}
                      data-testid={`hitl-field-${field.name}`}
                      type="checkbox"
                      disabled={!isPending || submitting !== null}
                      checked={Boolean(val)}
                      onChange={(e) =>
                        setDraftValues((prev) => ({ ...prev, [field.name]: e.target.checked }))
                      }
                      className="h-4 w-4 rounded border-slate-300 accent-[var(--role-primary)]"
                    />
                  </label>
                );
              }

              if (field.enum && field.enum.length > 0) {
                return (
                  <div key={field.name}>
                    <label
                      htmlFor={inputId}
                      className="mb-1 block text-[11px] font-medium text-slate-700"
                    >
                      {field.label}
                      {field.required && <span className="ml-0.5 text-rose-500">*</span>}
                    </label>
                    <select
                      id={inputId}
                      data-testid={`hitl-field-${field.name}`}
                      disabled={!isPending || submitting !== null}
                      value={String(val ?? "")}
                      onChange={(e) =>
                        setDraftValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                      }
                      className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 disabled:bg-slate-100"
                    >
                      {field.enum.map((opt) => (
                        <option key={String(opt)} value={String(opt)}>
                          {String(opt)}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              }

              const isMultiline =
                field.type === "array" ||
                field.type === "object" ||
                field.name.toLowerCase().includes("body") ||
                field.name.toLowerCase().includes("description") ||
                field.name.toLowerCase().includes("feedback") ||
                field.name.toLowerCase().includes("reason") ||
                field.name.toLowerCase().includes("message");

              return (
                <div key={field.name}>
                  <label
                    htmlFor={inputId}
                    className="mb-1 block text-[11px] font-medium text-slate-700"
                  >
                    {field.label}
                    {field.required && <span className="ml-0.5 text-rose-500">*</span>}
                  </label>
                  {isMultiline ? (
                    <textarea
                      id={inputId}
                      data-testid={`hitl-field-${field.name}`}
                      rows={field.type === "array" || field.type === "object" ? 3 : 2}
                      disabled={!isPending || submitting !== null}
                      value={String(val ?? "")}
                      onChange={(e) =>
                        setDraftValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                      }
                      className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 disabled:bg-slate-100"
                    />
                  ) : (
                    <input
                      id={inputId}
                      data-testid={`hitl-field-${field.name}`}
                      type={field.type === "number" || field.type === "integer" ? "number" : "text"}
                      disabled={!isPending || submitting !== null}
                      value={String(val ?? "")}
                      onChange={(e) =>
                        setDraftValues((prev) => ({ ...prev, [field.name]: e.target.value }))
                      }
                      className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 disabled:bg-slate-100"
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {validationError && (
        <p className="mt-2 rounded-lg bg-rose-100 px-2.5 py-1.5 text-[11px] font-medium text-rose-700">
          {validationError}
        </p>
      )}

      {/* Action Buttons or Outcome Notice */}
      {isPending ? (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-amber-200/70 pt-2.5">
          <button
            type="button"
            data-testid={`hitl-cancel-btn-${action.id}`}
            disabled={submitting !== null}
            onClick={() => void handleCancelClick()}
            className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
          >
            {submitting === "cancel" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <XCircle className="h-3.5 w-3.5" />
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
            className={`inline-flex items-center gap-1 rounded-xl px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition disabled:opacity-50 ${
              isHighRisk
                ? "bg-rose-600 hover:bg-rose-700"
                : "bg-[var(--role-primary)] hover:opacity-90"
            }`}
          >
            {submitting === "confirm" ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5" />
            )}
            <span>
              {submitting === "confirm" ? t.agent.hitlConfirmingBtn : t.agent.hitlConfirmBtn}
            </span>
          </button>
        </div>
      ) : (
        <div className="mt-2.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-3 py-2 text-[11px] text-[var(--ink-secondary)]">
          {action.status === "executed" || action.status === "confirmed"
            ? t.agent.hitlConfirmedNotice
            : action.status === "rejected"
              ? t.agent.hitlCancelledNotice
              : action.errorMessage || t.agent.hitlStatusFailed}
        </div>
      )}
    </div>
  );
}
