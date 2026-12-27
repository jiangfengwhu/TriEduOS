import { Flower2, Heart, Sparkles, ThumbsUp } from "lucide-react";
import { useEffect, useState } from "react";
import type { StudentEncouragementsResponse } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { fetchStudentEncouragements } from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import { IndexCard, Stamp } from "../looseleaf";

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
    <IndexCard
      ribbon="amber"
      data-testid="student-encouragements-card"
      className="p-4"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-[var(--ll-stamp-amber)]" />
            <h2 className="text-sm font-bold text-[var(--ll-ink)]">
              {t.parent.studentHighlightsCardTitle}
            </h2>
            {data && data.weeklyPraiseCount > 0 && (
              <Stamp tone="amber" className="tabular-nums">
                {t.parent.studentHighlightsWeeklyBadge.replace(
                  "{count}",
                  String(data.weeklyPraiseCount),
                )}
              </Stamp>
            )}
            {data && data.totalFlowerCount > 0 && (
              <Stamp
                tone="green"
                data-testid="student-flower-count-badge"
                className="tabular-nums"
              >
                <Flower2 className="h-3 w-3 shrink-0" />
                <span>
                  {t.parent.studentHighlightsFlowerBadge.replace(
                    "{count}",
                    String(data.totalFlowerCount),
                  )}
                </span>
              </Stamp>
            )}
          </div>
          <p className="mt-1 text-xs text-[var(--ll-ink-muted)]">
            {t.parent.studentHighlightsCardSubtitle}
          </p>
        </div>
      </div>

      {loading ? (
        <p className="text-xs text-[var(--ll-ink-muted)]">{t.common.loading}</p>
      ) : error ? (
        <p className="rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-3 py-2 text-xs text-[var(--tone-warning-ink)]">
          {error}
        </p>
      ) : highlights.length === 0 && familyNotes.length === 0 ? (
        <div
          data-testid="student-encouragements-empty"
          className="rounded-lg border border-[var(--ll-border-subtle)] bg-[var(--ll-paper-2)] px-3.5 py-3 text-xs text-[var(--ll-ink-soft)]"
        >
          {t.parent.studentHighlightsEmptyHint}
        </div>
      ) : (
        <div className="space-y-2.5">
          {highlights.length > 0 && (
            <div className="space-y-2.5">
              {highlights.slice(0, 4).map((item) => {
                const enc = item.encouragement;
                const teacherLabel = pick(item.teacherName, item.teacherNameEn || item.teacherName);
                const latestNote = enc?.recentNotes?.[0];
                return (
                  <article
                    key={item.id}
                    data-testid={`student-highlight-item-${item.id}`}
                    className="ll-sticky rounded-lg border border-[var(--ll-sticky-yellow-border)] bg-[var(--ll-sticky-yellow)] p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Stamp tone="amber" className="tabular-nums">
                        {pick(item.labelZh, item.labelEn || item.labelZh)} +{item.delta}
                      </Stamp>
                      <span className="text-xs text-[var(--ll-ink-muted)] tabular-nums">
                        {formatLocalDateTime(item.createdAt, locale)}
                      </span>
                    </div>

                    {item.comment && (
                      <p className="mt-2 text-xs leading-relaxed text-[var(--ll-ink)]">
                        “{item.comment}”
                      </p>
                    )}

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ll-ink-muted)]">
                      <span>{teacherLabel}</span>
                      {enc && enc.totalCount > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                          {enc.flowerCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--ll-paper)]/85 px-2 py-0.5 text-xs font-semibold text-[var(--ll-pen)]">
                              <Flower2 className="h-3 w-3 text-[var(--ll-pen)]" />
                              {enc.flowerCount}
                            </span>
                          )}
                          {enc.heartCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--ll-paper)]/85 px-2 py-0.5 text-xs font-medium text-[var(--ll-ink-soft)]">
                              <Heart className="h-3 w-3 text-[var(--ll-stamp-red)]" />
                              {enc.heartCount}
                            </span>
                          )}
                          {enc.clapCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--ll-paper)]/85 px-2 py-0.5 text-xs font-medium text-[var(--ll-ink-soft)]">
                              <ThumbsUp className="h-3 w-3 text-[var(--ll-pen)]" />
                              {enc.clapCount}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {latestNote && (
                      <div className="mt-2 rounded-md border border-[var(--ll-border-subtle)] bg-[var(--ll-paper)] px-2.5 py-1.5 text-xs text-[var(--ll-ink)]">
                        <span className="font-semibold text-[var(--ll-pen)]">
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
              <p className="text-xs font-semibold text-[var(--ll-ink-soft)]">
                {t.parent.studentHighlightsFamilyNotesLabel}
              </p>
              {familyNotes.slice(0, 3).map((enc) => (
                <div
                  key={enc.id}
                  className="ll-sticky rounded-lg border border-[var(--ll-sticky-yellow-border)] bg-[var(--ll-sticky-yellow)] px-3 py-2 text-xs text-[var(--ll-ink)]"
                >
                  <span className="font-semibold text-[var(--ll-pen)]">
                    {pick(enc.parentName, enc.parentNameEn || enc.parentName)}：
                  </span>
                  <span>{enc.note}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </IndexCard>
  );
}
