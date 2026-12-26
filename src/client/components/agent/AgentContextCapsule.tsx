import {
  AtSign,
  ChevronDown,
  ChevronUp,
  Layers,
  Plus,
  RotateCcw,
  School,
  Sparkles,
  UserCheck,
  X,
} from "lucide-react";
import { useId, useState } from "react";
import type { AgentContextPayload, AgentFocusedEntity } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { getEntityKey } from "../../lib/agent-store";
import { isManuallyAttachedEntity } from "../../lib/composer-commands";

interface AgentContextCapsuleProps {
  context: AgentContextPayload;
  allEntities: AgentFocusedEntity[];
  detachedKeys: ReadonlySet<string>;
  focusedEntityKey: string | null;
  onDetach: (key: string) => void;
  onRestoreAll: () => void;
  onFocusEntity: (key: string | null) => void;
  /** 点击 `+` 按钮打开统一跨实体检索浮层 */
  onOpenEntityPicker?: () => void;
  /** 当前实体搜索浮层是否已打开 */
  entityPickerOpen?: boolean;
}

export function AgentContextCapsule({
  context,
  allEntities,
  detachedKeys,
  focusedEntityKey,
  onDetach,
  onRestoreAll,
  onFocusEntity,
  onOpenEntityPicker,
  entityPickerOpen = false,
}: AgentContextCapsuleProps) {
  const { locale, t } = useI18n();
  const isEn = locale === "en";
  const contentId = useId();
  const [expanded, setExpanded] = useState(true);

  const attachedCount =
    (context.classId ? 1 : 0) +
    (context.studentId ? 1 : 0) +
    (context.entities?.length ?? 0);

  const hasDetached = detachedKeys.size > 0;

  return (
    <div
      data-testid="agent-context-capsule"
      className="border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-4 py-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex min-w-0 items-center gap-1.5 rounded-md text-left text-xs font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
        >
          <Layers className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <span className="truncate">{t.agent.contextCapsuleTitle}</span>
          <span className="rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--role-soft-ink)] tabular-nums">
            {t.agent.contextAttachedCount.replace("{count}", String(attachedCount + 1))}
          </span>
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--ink-muted)]" />
          )}
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {onOpenEntityPicker && (
            <button
              type="button"
              onClick={onOpenEntityPicker}
              aria-expanded={entityPickerOpen}
              aria-label={isEn ? "Attach entity to context" : "检索并附加跨页实体"}
              title={isEn ? "Search & attach entity (@)" : "检索并附加跨页实体（@）"}
              data-testid="agent-context-add-entity-btn"
              className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                entityPickerOpen
                  ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                  : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)] hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)]"
              }`}
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
              <span>{isEn ? "Attach" : "引用"}</span>
            </button>
          )}

          {hasDetached && (
            <button
              type="button"
              onClick={onRestoreAll}
              data-testid="agent-context-restore-all"
              className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium text-[var(--role-primary)] transition hover:bg-[var(--role-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>{t.agent.contextRestoreAllBtn}</span>
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div id={contentId} className="mt-2 flex flex-wrap items-center gap-1.5">
          {/* Active Page Pill (always attached) */}
          <span
            data-testid="agent-context-page-pill"
            className="inline-flex items-center gap-1 rounded-full border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]"
          >
            <Sparkles className="h-3 w-3 text-[var(--role-primary)]" />
            <span>
              {t.agent.contextPageLabel}: {context.tabLabel ?? context.activeTab}
            </span>
          </span>

          {/* Teacher Selected Class Pill */}
          {context.classId && (
            <span
              data-testid="agent-context-class-pill"
              className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-info-border)] bg-[var(--tone-info-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--tone-info-ink)]"
            >
              <School className="h-3 w-3 shrink-0" />
              <span className="max-w-[160px] truncate">
                {t.agent.contextClassLabel}: {context.className ?? context.classId}
              </span>
              <button
                type="button"
                onClick={() => onDetach(`class:${context.classId}`)}
                aria-label={t.agent.contextDetachBtn}
                title={t.agent.contextDetachBtn}
                className="ml-0.5 rounded-full p-0.5 transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          )}

          {/* Parent Selected Child Pill */}
          {context.studentId && (
            <span
              data-testid="agent-context-child-pill"
              className="inline-flex items-center gap-1 rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--tone-warning-ink)]"
            >
              <UserCheck className="h-3 w-3 shrink-0" />
              <span className="max-w-[160px] truncate">
                {t.agent.contextChildLabel}: {context.studentName ?? context.studentId}
              </span>
              <button
                type="button"
                onClick={() => onDetach(`student:${context.studentId}`)}
                aria-label={t.agent.contextDetachBtn}
                title={t.agent.contextDetachBtn}
                className="ml-0.5 rounded-full p-0.5 transition hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          )}

          {/* Focused & Manually Attached Business Entities */}
          {(context.entities ?? []).map((ent) => {
            const key = getEntityKey(ent);
            const isFocused = focusedEntityKey === key;
            const isManual = isManuallyAttachedEntity(ent);
            return (
              <span
                key={key}
                data-testid={`agent-context-entity-${ent.type}`}
                data-manual-attached={isManual ? "true" : "false"}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition ${
                  isFocused
                    ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                    : isManual
                      ? "border-[var(--role-border)] bg-[var(--role-soft)]/55 text-[var(--role-soft-ink)]"
                      : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-secondary)]"
                }`}
              >
                {isManual && (
                  <AtSign
                    className="h-3 w-3 shrink-0 text-[var(--role-primary)]"
                    aria-hidden="true"
                  />
                )}
                <button
                  type="button"
                  onClick={() => onFocusEntity(isFocused ? null : key)}
                  className="max-w-[180px] truncate rounded text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                  title={ent.sublabel ? `${ent.label} (${ent.sublabel})` : ent.label}
                >
                  {ent.label}
                </button>
                {isFocused && (
                  <span className="rounded bg-[var(--role-primary)] px-1 py-0.2 text-[9px] font-bold text-[var(--role-primary-ink)]">
                    {t.agent.contextFocusedBadge}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => onDetach(key)}
                  aria-label={t.agent.contextDetachBtn}
                  title={t.agent.contextDetachBtn}
                  className="ml-0.5 rounded-full p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <X className="h-2.5 w-2.5" />
                </button>
              </span>
            );
          })}

          {attachedCount === 0 && allEntities.length === 0 && (
            <span className="text-[11px] text-[var(--ink-muted)]">{t.agent.contextEmpty}</span>
          )}
        </div>
      )}
    </div>
  );
}
