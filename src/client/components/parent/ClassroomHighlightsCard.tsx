import {
  Check,
  Flower2,
  Heart,
  MessageSquareHeart,
  Send,
  Sparkles,
  ThumbsUp,
} from "lucide-react";
import { useState } from "react";
import type {
  ClassroomHighlightItem,
  ClassroomHighlightsSummary,
  EncouragementReactionType,
  EncouragementTargetType,
  ParentEncouragementSummary,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { deleteParentEncouragement, sendParentEncouragement } from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import { localizeSubjectName } from "../../lib/subject";

const MAX_NOTE_CHARS = 80;

export const EMPTY_ENCOURAGEMENT_SUMMARY: ParentEncouragementSummary = {
  totalCount: 0,
  flowerCount: 0,
  heartCount: 0,
  clapCount: 0,
  recentNotes: [],
};

export function encouragementTargetKey(
  targetType: EncouragementTargetType,
  targetId: string,
): string {
  return `${targetType}:${targetId}`;
}

export interface ParentEncouragementBarProps {
  studentId: string;
  targetType: EncouragementTargetType;
  targetId: string;
  summary?: ParentEncouragementSummary;
  childDisplayName?: string;
  compact?: boolean;
  showPresetChipsInline?: boolean;
  onSummaryChange?: (
    targetType: EncouragementTargetType,
    targetId: string,
    next: ParentEncouragementSummary,
  ) => void;
}

export function ParentEncouragementBar({
  studentId,
  targetType,
  targetId,
  summary = EMPTY_ENCOURAGEMENT_SUMMARY,
  childDisplayName,
  compact = false,
  showPresetChipsInline = false,
  onSummaryChange,
}: ParentEncouragementBarProps) {
  const { t } = useI18n();
  const [submitting, setSubmitting] = useState<EncouragementReactionType | "note" | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState(summary.myNote ?? "");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const presets = [
    t.parent.encouragePreset1,
    t.parent.encouragePreset2,
    t.parent.encouragePreset3,
    t.parent.encouragePreset4,
  ];

  const myFlowerId = summary.myReactions?.flower;
  const myHeartId = summary.myReactions?.heart;
  const myClapId = summary.myReactions?.clap;
  const hasAnyMyReaction = Boolean(myFlowerId || myHeartId || myClapId);

  async function handleToggleReaction(reactionType: EncouragementReactionType) {
    if (submitting) return;
    setSubmitting(reactionType);
    setErrorMsg(null);
    try {
      const existingId = summary.myReactions?.[reactionType];
      if (existingId) {
        const res = await deleteParentEncouragement(studentId, existingId);
        onSummaryChange?.(targetType, targetId, res.summary);
      } else {
        const res = await sendParentEncouragement(studentId, {
          targetType,
          targetId,
          reactionType,
        });
        onSummaryChange?.(targetType, targetId, res.summary);
      }
    } catch {
      setErrorMsg(t.parent.encourageSaveError);
    } finally {
      setSubmitting(null);
    }
  }

  async function handleSendNote(noteText: string) {
    const trimmed = noteText.trim();
    if (!trimmed || submitting) return;
    const clipped = Array.from(trimmed).slice(0, MAX_NOTE_CHARS).join("");
    setSubmitting("note");
    setErrorMsg(null);
    try {
      const res = await sendParentEncouragement(studentId, {
        targetType,
        targetId,
        reactionType: "flower",
        note: clipped,
      });
      setNoteDraft(clipped);
      setComposerOpen(false);
      onSummaryChange?.(targetType, targetId, res.summary);
    } catch {
      setErrorMsg(t.parent.encourageSaveError);
    } finally {
      setSubmitting(null);
    }
  }

  const noteCharCount = Array.from(noteDraft).length;

  return (
    <div
      className={compact ? "space-y-2" : "space-y-2.5"}
      data-testid={`parent-encouragement-bar-${targetType}-${targetId}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid={`encourage-flower-${targetId}`}
          aria-pressed={Boolean(myFlowerId)}
          disabled={submitting !== null}
          onClick={() => void handleToggleReaction("flower")}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-60 ${
            myFlowerId
              ? "bg-[var(--role-primary)] text-[var(--role-primary-ink)] shadow-2xs hover:bg-[var(--role-primary-hover)]"
              : "border border-[var(--role-border)] bg-[var(--surface-card)] text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
          }`}
        >
          <Flower2 className="h-3.5 w-3.5 shrink-0" />
          <span>
            {myFlowerId
              ? t.parent.encourageFlowerSentBtn.replace("{count}", String(Math.max(1, summary.flowerCount)))
              : summary.flowerCount > 0
                ? `${t.parent.encourageFlowerBtn} (${summary.flowerCount})`
                : t.parent.encourageFlowerBtn}
          </span>
        </button>

        <button
          type="button"
          data-testid={`encourage-heart-${targetId}`}
          aria-pressed={Boolean(myHeartId)}
          disabled={submitting !== null}
          onClick={() => void handleToggleReaction("heart")}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-60 ${
            myHeartId
              ? "border-[var(--role-primary)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
              : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
          }`}
        >
          <Heart className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <span>
            {myHeartId
              ? t.parent.encourageHeartSentBtn.replace("{count}", String(Math.max(1, summary.heartCount)))
              : summary.heartCount > 0
                ? `${t.parent.encourageHeartBtn} (${summary.heartCount})`
                : t.parent.encourageHeartBtn}
          </span>
        </button>

        <button
          type="button"
          data-testid={`encourage-clap-${targetId}`}
          aria-pressed={Boolean(myClapId)}
          disabled={submitting !== null}
          onClick={() => void handleToggleReaction("clap")}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-60 ${
            myClapId
              ? "border-[var(--role-primary)] bg-[var(--role-soft)] font-semibold text-[var(--role-soft-ink)]"
              : "border-[var(--surface-border)] bg-[var(--surface-card)] text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
          }`}
        >
          <ThumbsUp className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <span>
            {myClapId
              ? t.parent.encourageClapSentBtn.replace("{count}", String(Math.max(1, summary.clapCount)))
              : summary.clapCount > 0
                ? `${t.parent.encourageClapBtn} (${summary.clapCount})`
                : t.parent.encourageClapBtn}
          </span>
        </button>

        <button
          type="button"
          data-testid={`encourage-note-toggle-${targetId}`}
          aria-expanded={composerOpen}
          onClick={() => {
            setNoteDraft(summary.myNote ?? noteDraft);
            setComposerOpen((prev) => !prev);
            setErrorMsg(null);
          }}
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
        >
          <MessageSquareHeart className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
          <span>{composerOpen ? t.parent.encourageCancelNoteBtn : t.parent.encourageWriteNoteBtn}</span>
        </button>
      </div>

      {showPresetChipsInline && !composerOpen && (
        <div className="flex flex-wrap items-center gap-1.5">
          {presets.slice(0, 2).map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={submitting !== null}
              onClick={() => void handleSendNote(preset)}
              className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-60"
            >
              {preset}
            </button>
          ))}
        </div>
      )}

      {composerOpen && (
        <div
          data-testid={`encourage-note-composer-${targetId}`}
          className="space-y-2 rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] p-3"
        >
          <div className="flex flex-wrap gap-1.5">
            {presets.map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={submitting !== null}
                onClick={() => void handleSendNote(preset)}
                className="rounded-full border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:border-[var(--role-border)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-60"
              >
                {preset}
              </button>
            ))}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              type="text"
              value={noteDraft}
              maxLength={MAX_NOTE_CHARS}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder={t.parent.encourageNotePlaceholder}
              aria-label={t.parent.encourageWriteNoteBtn}
              className="flex-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:ring-1 focus:ring-[var(--input-focus-ring)] focus-visible:outline-none"
            />
            <div className="flex items-center justify-between gap-2 sm:justify-end">
              <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                {noteCharCount}/{MAX_NOTE_CHARS}
              </span>
              <button
                type="button"
                disabled={submitting !== null || !noteDraft.trim()}
                onClick={() => void handleSendNote(noteDraft)}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-[var(--role-primary-ink)] transition hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                <span>{t.parent.encourageSendNoteBtn}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {summary.myNote && (
        <p className="text-xs text-[var(--ink-secondary)]">
          <span className="font-semibold text-[var(--role-soft-ink)]">
            {t.parent.encourageMyNotePrefix}
          </span>
          “{summary.myNote}”
        </p>
      )}

      {errorMsg && (
        <p
          role="alert"
          className="text-xs font-medium text-[var(--tone-danger-ink)]"
        >
          {errorMsg}
        </p>
      )}

      {childDisplayName && hasAnyMyReaction && !compact && (
        <p className="inline-flex items-center gap-1 text-xs text-[var(--ink-muted)]">
          <Check className="h-3.5 w-3.5 text-[var(--tone-success-ink)]" />
          <span>{t.parent.classroomHighlightsSyncedHint.replace("{name}", childDisplayName)}</span>
        </p>
      )}
    </div>
  );
}

interface ClassroomHighlightsCardProps {
  studentId: string;
  childDisplayName: string;
  highlights?: ClassroomHighlightsSummary;
  encouragementOverrides?: Record<string, ParentEncouragementSummary>;
  highlightedLogId?: string | null;
  onSummaryChange?: (
    targetType: EncouragementTargetType,
    targetId: string,
    next: ParentEncouragementSummary,
  ) => void;
  onFilterTimelinePraise?: () => void;
}

export function ClassroomHighlightsCard({
  studentId,
  childDisplayName,
  highlights,
  encouragementOverrides,
  highlightedLogId,
  onSummaryChange,
  onFilterTimelinePraise,
}: ClassroomHighlightsCardProps) {
  const { locale, t, pick } = useI18n();
  const items: ClassroomHighlightItem[] = highlights?.items ?? [];
  const weeklyCount = highlights?.weeklyPraiseCount ?? items.length;
  const featured = items[0] ?? null;
  const extraCount = Math.max(0, items.length - 1);

  const featuredSummary = featured
    ? (encouragementOverrides?.[encouragementTargetKey("behavior_log", featured.id)] ??
      featured.encouragement ??
      EMPTY_ENCOURAGEMENT_SUMMARY)
    : EMPTY_ENCOURAGEMENT_SUMMARY;

  const isCardHighlighted = Boolean(
    highlightedLogId &&
      (highlightedLogId === "parent-classroom-highlights" ||
        (featured && highlightedLogId === featured.id)),
  );

  const metaParts: string[] = [];
  if (featured?.subject) {
    metaParts.push(localizeSubjectName(featured.subject, locale));
  }
  const teacherLabel = featured
    ? pick(featured.teacherName, featured.teacherNameEn || featured.teacherName)
    : "";
  if (teacherLabel) {
    metaParts.push(teacherLabel);
  }
  if (featured?.createdAt) {
    metaParts.push(formatLocalDateTime(featured.createdAt, locale));
  }

  return (
    <section
      id="parent-classroom-highlights"
      data-testid="parent-classroom-highlights-card"
      className={`rounded-2xl border border-[var(--role-border)] border-l-4 border-l-[var(--role-primary)] bg-[var(--parent-card-sub)] p-4 shadow-2xs transition sm:p-5 ${
        isCardHighlighted ? "ring-2 ring-[var(--role-primary)]/40" : ""
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border)] pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <Sparkles className="h-4 w-4 shrink-0 text-[var(--role-primary)]" />
          <h2 className="text-sm font-bold text-[var(--ink-primary)]">
            {t.parent.classroomHighlightsTitle}
          </h2>
          <span
            data-testid="classroom-highlights-weekly-badge"
            className="rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--tone-warning-ink)] tabular-nums"
          >
            {t.parent.classroomHighlightsWeeklyBadge.replace("{count}", String(weeklyCount))}
          </span>
        </div>

        {extraCount > 0 && onFilterTimelinePraise && (
          <button
            type="button"
            onClick={onFilterTimelinePraise}
            className="text-xs font-semibold text-[var(--role-soft-ink)] transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            {t.parent.classroomHighlightsMoreCount.replace("{count}", String(extraCount))}
          </button>
        )}
      </div>

      {!featured ? (
        <div
          data-testid="classroom-highlights-empty"
          className="mt-3.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-3.5"
        >
          <p className="text-sm font-semibold text-[var(--ink-primary)]">
            {t.parent.classroomHighlightsEmptyTitle}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">
            {t.parent.classroomHighlightsEmptyHint}
          </p>
        </div>
      ) : (
        <div className="mt-4 flex flex-col justify-between gap-4 lg:flex-row lg:items-center">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--tone-warning-ink)] tabular-nums">
                {pick(featured.labelZh, featured.labelEn || featured.labelZh)} +{featured.delta}
              </span>
              {metaParts.length > 0 && (
                <span className="text-xs font-medium text-[var(--ink-muted)] tabular-nums">
                  {metaParts.join(" · ")}
                </span>
              )}
            </div>
            <p className="text-sm font-medium leading-relaxed text-[var(--ink-primary)]">
              {featured.comment
                ? `“${featured.comment}”`
                : locale === "en"
                  ? `Recognized in class for ${featured.labelEn || featured.labelZh}.`
                  : `老师在课堂中给予了「${featured.labelZh}」正向表扬。`}
            </p>
          </div>

          <div className="shrink-0 lg:max-w-[440px]">
            <ParentEncouragementBar
              studentId={studentId}
              targetType="behavior_log"
              targetId={featured.id}
              summary={featuredSummary}
              childDisplayName={childDisplayName}
              showPresetChipsInline
              onSummaryChange={onSummaryChange}
            />
          </div>
        </div>
      )}
    </section>
  );
}
