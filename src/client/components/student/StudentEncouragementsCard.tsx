import { Flower2, Heart, Sparkles, ThumbsUp } from "lucide-react";
import { useEffect, useState } from "react";
import type { StudentEncouragementsResponse } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { fetchStudentEncouragements } from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";

interface StudentEncouragementsCardProps {
  initialData?: StudentEncouragementsResponse | null;
}

export function StudentEncouragementsCard({ initialData }: StudentEncouragementsCardProps) {
  const { locale, t, pick } = useI18n();
  const [data, setData] = useState<StudentEncouragementsResponse | null>(initialData ?? null);
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialData) {
      setData(initialData);
      setLoading(false);
      setError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchStudentEncouragements(12)
      .then((res) => {
        if (!cancelled) {
          setData(res);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError(t.parent.studentHighlightsLoadError);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initialData, t.parent.studentHighlightsLoadError]);

  const highlights = data?.highlights ?? [];
  const familyNotes = (data?.recentEncouragements ?? []).filter((e) => e.note.trim() !== "");

  return (
    <section
      data-testid="student-encouragements-card"
      className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-5 shadow-2xs"
    >
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-[var(--role-primary)]" />
            <h2 className="text-sm font-bold text-[var(--ink-primary)]">
              {t.parent.studentHighlightsCardTitle}
            </h2>
            {data && data.weeklyPraiseCount > 0 && (
              <span className="rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--tone-warning-ink)] tabular-nums">
                {t.parent.studentHighlightsWeeklyBadge.replace(
                  "{count}",
                  String(data.weeklyPraiseCount),
                )}
              </span>
            )}
            {data && data.totalFlowerCount > 0 && (
              <span
                data-testid="student-flower-count-badge"
                className="inline-flex items-center gap-1 rounded-full border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)] tabular-nums"
              >
                <Flower2 className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]" />
                <span>
                  {t.parent.studentHighlightsFlowerBadge.replace(
                    "{count}",
                    String(data.totalFlowerCount),
                  )}
                </span>
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-[var(--ink-secondary)]">
            {t.parent.studentHighlightsCardSubtitle}
          </p>
        </div>
      </div>

      {loading ? (
        <p className="text-xs text-[var(--ink-muted)]">{t.common.loading}</p>
      ) : error ? (
        <p className="rounded-xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3.5 py-2.5 text-xs text-[var(--tone-warning-ink)]">
          {error}
        </p>
      ) : highlights.length === 0 && familyNotes.length === 0 ? (
        <div
          data-testid="student-encouragements-empty"
          className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-4 py-3.5 text-xs text-[var(--ink-secondary)]"
        >
          {t.parent.studentHighlightsEmptyHint}
        </div>
      ) : (
        <div className="space-y-3">
          {highlights.length > 0 && (
            <div className="grid gap-2.5 sm:grid-cols-2">
              {highlights.slice(0, 4).map((item) => {
                const enc = item.encouragement;
                const teacherLabel = pick(item.teacherName, item.teacherNameEn || item.teacherName);
                const latestNote = enc?.recentNotes?.[0];
                return (
                  <article
                    key={item.id}
                    data-testid={`student-highlight-item-${item.id}`}
                    className="rounded-xl border border-[var(--surface-border)] bg-[var(--student-soft-card)] p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="rounded-full border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-0.5 text-xs font-semibold text-[var(--tone-warning-ink)] tabular-nums">
                        {pick(item.labelZh, item.labelEn || item.labelZh)} +{item.delta}
                      </span>
                      <span className="text-xs text-[var(--ink-muted)] tabular-nums">
                        {formatLocalDateTime(item.createdAt, locale)}
                      </span>
                    </div>

                    {item.comment && (
                      <p className="mt-2 text-xs leading-relaxed text-[var(--ink-primary)]">
                        “{item.comment}”
                      </p>
                    )}

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ink-muted)]">
                      <span>{teacherLabel}</span>
                      {enc && enc.totalCount > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                          {enc.flowerCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--role-soft)] px-2 py-0.5 text-xs font-semibold text-[var(--role-soft-ink)]">
                              <Flower2 className="h-3 w-3 text-[var(--role-primary)]" />
                              {enc.flowerCount}
                            </span>
                          )}
                          {enc.heartCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                              <Heart className="h-3 w-3 text-[var(--role-primary)]" />
                              {enc.heartCount}
                            </span>
                          )}
                          {enc.clapCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                              <ThumbsUp className="h-3 w-3 text-[var(--role-primary)]" />
                              {enc.clapCount}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {latestNote && (
                      <div className="mt-2.5 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-2 text-xs text-[var(--ink-primary)]">
                        <span className="font-semibold text-[var(--role-soft-ink)]">
                          {pick(latestNote.parentName, latestNote.parentNameEn || latestNote.parentName)}：
                        </span>
                        <span>{latestNote.note}</span>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          {highlights.length === 0 && familyNotes.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-[var(--ink-secondary)]">
                {t.parent.studentHighlightsFamilyNotesLabel}
              </p>
              {familyNotes.slice(0, 3).map((enc) => (
                <div
                  key={enc.id}
                  className="rounded-xl border border-[var(--surface-border)] bg-[var(--student-soft-card)] px-3.5 py-2.5 text-xs text-[var(--ink-primary)]"
                >
                  <span className="font-semibold text-[var(--role-soft-ink)]">
                    {pick(enc.parentName, enc.parentNameEn || enc.parentName)}：
                  </span>
                  <span>{enc.note}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
