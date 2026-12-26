import { BookMarked, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ClassTextbookBindingItem,
  TextbookChapterNode,
  TextbookSummary,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { fetchTextbookBindings, fetchTextbookDetail, fetchTextbooks } from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { isAbortError } from "../../lib/useAsyncResource";
import { InlineErrorAlert } from "../ui/InlineErrorAlert";

export interface TextbookChapterSelection {
  textbookId: string | null;
  chapterId: string | null;
  textbook: TextbookSummary | null;
  chapter: TextbookChapterNode | null;
}

interface TextbookChapterSelectorProps {
  classId?: string | null;
  textbookId: string | null;
  chapterId: string | null;
  onChange: (selection: TextbookChapterSelection) => void;
  compact?: boolean;
}

let cachedCatalog: TextbookSummary[] | null = null;
let inflightCatalogPromise: Promise<TextbookSummary[]> | null = null;

async function getCachedCatalog(): Promise<TextbookSummary[]> {
  if (cachedCatalog) return cachedCatalog;
  if (!inflightCatalogPromise) {
    inflightCatalogPromise = fetchTextbooks()
      .then((res) => {
        cachedCatalog = res.textbooks;
        return res.textbooks;
      })
      .finally(() => {
        inflightCatalogPromise = null;
      });
  }
  return inflightCatalogPromise;
}

function flattenChapters(nodes: TextbookChapterNode[]): Array<{
  node: TextbookChapterNode;
  labelZh: string;
  labelEn: string;
}> {
  const result: Array<{ node: TextbookChapterNode; labelZh: string; labelEn: string }> = [];
  for (const unit of nodes) {
    const unitPrefix = unit.code ? `${unit.code} ` : "";
    result.push({
      node: unit,
      labelZh: `${unitPrefix}${unit.titleZh}`,
      labelEn: `${unitPrefix}${unit.titleEn}`,
    });
    for (const child of unit.children) {
      const childPrefix = child.code ? `${child.code} ` : "";
      result.push({
        node: child,
        labelZh: `  └ ${childPrefix}${child.titleZh}`,
        labelEn: `  └ ${childPrefix}${child.titleEn}`,
      });
    }
  }
  return result;
}

export function TextbookChapterSelector({
  classId,
  textbookId,
  chapterId,
  onChange,
  compact = false,
}: TextbookChapterSelectorProps) {
  const { t, pick } = useI18n();
  const [bindings, setBindings] = useState<ClassTextbookBindingItem[]>([]);
  const [catalog, setCatalog] = useState<TextbookSummary[]>(cachedCatalog ?? []);
  const [chapters, setChapters] = useState<TextbookChapterNode[]>([]);
  const [loadingChapters, setLoadingChapters] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [showAllCatalog, setShowAllCatalog] = useState(false);

  const formatSchoolSystem = useCallback(
    (system: string): string => {
      if (system === "5-4") return t.textbooks.schoolSystem54;
      if (system === "6-3") return t.textbooks.schoolSystem63;
      if (system === "unified") return t.textbooks.schoolSystemUnified;
      if (system.includes("5-4") && system.includes("6-3")) return t.textbooks.schoolSystemBoth;
      return system;
    },
    [t.textbooks],
  );

  const loadBindingsAndCatalog = useCallback(
    async (signal?: AbortSignal) => {
      setLoadError(null);
      try {
        const [bindingsRes, catalogRes] = await Promise.all([
          fetchTextbookBindings(classId ? { classId } : undefined, signal),
          getCachedCatalog(),
        ]);
        if (signal?.aborted) return;
        setBindings(bindingsRes.bindings);
        setCatalog(catalogRes);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setLoadError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      }
    },
    [classId, t],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadBindingsAndCatalog(controller.signal);
    return () => controller.abort();
  }, [loadBindingsAndCatalog]);

  const loadChapters = useCallback(
    async (tbId: string, signal?: AbortSignal) => {
      setLoadingChapters(true);
      setLoadError(null);
      try {
        const res = await fetchTextbookDetail(tbId, signal);
        if (signal?.aborted) return;
        setChapters(res.chapters);
      } catch (err) {
        if (isAbortError(err) || signal?.aborted) return;
        setChapters([]);
        setLoadError(getLocalizedErrorMessage(err, t, t.common.loadFailed));
      } finally {
        if (!signal?.aborted) setLoadingChapters(false);
      }
    },
    [t],
  );

  useEffect(() => {
    if (!textbookId) {
      setChapters([]);
      return;
    }
    const controller = new AbortController();
    void loadChapters(textbookId, controller.signal);
    return () => controller.abort();
  }, [textbookId, loadChapters]);

  const boundTextbooks = useMemo(() => {
    const seen = new Set<string>();
    const list: TextbookSummary[] = [];
    for (const b of bindings) {
      if (!b?.textbook || !b.textbook.id) continue;
      if (!seen.has(b.textbookId)) {
        seen.add(b.textbookId);
        list.push(b.textbook);
      }
    }
    return list;
  }, [bindings]);

  const matchesSearch = useCallback(
    (tb: TextbookSummary, q: string) => {
      if (!q) return true;
      const haystack = [
        tb.titleZh,
        tb.titleEn,
        tb.subjectZh,
        tb.subjectEn,
        tb.editionName,
        tb.publisher,
        tb.regionNameZh,
        tb.regionNameEn,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    },
    [],
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  const filteredBoundTextbooks = useMemo(
    () => boundTextbooks.filter((tb) => matchesSearch(tb, normalizedQuery)),
    [boundTextbooks, matchesSearch, normalizedQuery],
  );

  const remainingCatalog = useMemo(() => {
    const boundSet = new Set(boundTextbooks.map((tb) => tb.id));
    const boundGrades = new Set(boundTextbooks.map((tb) => tb.gradeLevel));
    const boundSubjects = new Set(boundTextbooks.map((tb) => tb.subjectCode));
    const base = catalog.filter((tb) => !boundSet.has(tb.id));
    const relevant =
      !showAllCatalog && boundTextbooks.length > 0 && !normalizedQuery
        ? base.filter(
            (tb) =>
              tb.id === textbookId ||
              boundGrades.has(tb.gradeLevel) ||
              boundSubjects.has(tb.subjectCode),
          )
        : base;
    return relevant.filter((tb) => tb.id === textbookId || matchesSearch(tb, normalizedQuery));
  }, [boundTextbooks, catalog, matchesSearch, normalizedQuery, showAllCatalog, textbookId]);

  const allTextbooksMap = useMemo(() => {
    const map = new Map<string, TextbookSummary>();
    for (const tb of boundTextbooks) map.set(tb.id, tb);
    for (const tb of catalog) map.set(tb.id, tb);
    return map;
  }, [boundTextbooks, catalog]);

  const flatChapters = useMemo(() => flattenChapters(chapters), [chapters]);

  function handleSelectTextbook(nextTextbookId: string) {
    if (!nextTextbookId) {
      onChange({ textbookId: null, chapterId: null, textbook: null, chapter: null });
      return;
    }
    const tb = allTextbooksMap.get(nextTextbookId) ?? null;
    onChange({
      textbookId: nextTextbookId,
      chapterId: null,
      textbook: tb,
      chapter: null,
    });
  }

  function handleSelectChapter(nextChapterId: string) {
    const tb = textbookId ? (allTextbooksMap.get(textbookId) ?? null) : null;
    if (!nextChapterId) {
      onChange({
        textbookId,
        chapterId: null,
        textbook: tb,
        chapter: null,
      });
      return;
    }
    const found = flatChapters.find((item) => item.node.id === nextChapterId)?.node ?? null;
    onChange({
      textbookId,
      chapterId: nextChapterId,
      textbook: tb,
      chapter: found,
    });
  }

  const hasAnyFilteredTextbook =
    filteredBoundTextbooks.length > 0 || remainingCatalog.length > 0;

  return (
    <div
      className={`rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/50 ${
        compact ? "p-3" : "p-3.5"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--role-soft-ink)]">
          <BookMarked className="h-3.5 w-3.5 text-[var(--role-primary)]" />
          <span>{t.textbooks.selectorTitle}</span>
        </div>
        <div className="flex items-center gap-1.5">
          {boundTextbooks.length > 0 && (
            <button
              type="button"
              onClick={() => setShowAllCatalog((prev) => !prev)}
              className="rounded-md border border-[var(--role-border)] bg-[var(--surface-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              {showAllCatalog
                ? t.textbooks.selectorOnlyRelevant
                : t.textbooks.selectorShowAllCatalog}
            </button>
          )}
          {(textbookId || chapterId) && (
            <button
              type="button"
              onClick={() =>
                onChange({ textbookId: null, chapterId: null, textbook: null, chapter: null })
              }
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-card)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <X className="h-3 w-3" />
              {t.textbooks.selectorClear}
            </button>
          )}
        </div>
      </div>

      {!compact && <p className="mt-1 text-[11px] text-[var(--ink-muted)]">{t.textbooks.selectorSubtitle}</p>}

      {loadError && (
        <div className="mt-2">
          <InlineErrorAlert
            message={loadError}
            retryLabel={t.common.retry}
            onRetry={() => {
              cachedCatalog = null;
              void loadBindingsAndCatalog();
              if (textbookId) void loadChapters(textbookId);
            }}
          />
        </div>
      )}

      {/* Quick keyword search for textbooks */}
      <div className="relative mt-2.5">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={t.textbooks.selectorSearchPlaceholder}
          className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] py-1.5 pl-8 pr-7 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
        />
        {searchQuery && (
          <button
            type="button"
            aria-label={t.textbooks.selectorClear}
            onClick={() => setSearchQuery("")}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--ink-muted)] hover:text-[var(--ink-secondary)]"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]">
            {t.textbooks.selectorTextbookLabel}
          </label>
          <select
            value={textbookId ?? ""}
            onChange={(e) => handleSelectTextbook(e.target.value)}
            className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
          >
            <option value="">
              {hasAnyFilteredTextbook ? t.textbooks.selectorNone : t.textbooks.selectorNoMatches}
            </option>
            {filteredBoundTextbooks.length > 0 && (
              <optgroup label={t.textbooks.selectorBoundGroup}>
                {filteredBoundTextbooks.map((tb) => (
                  <option key={tb.id} value={tb.id}>
                    [{pick(tb.regionNameZh, tb.regionNameEn)} · {formatSchoolSystem(tb.schoolSystem)}]{" "}
                    {pick(tb.titleZh, tb.titleEn)}
                  </option>
                ))}
              </optgroup>
            )}
            {remainingCatalog.length > 0 && (
              <optgroup label={t.textbooks.selectorCatalogGroup}>
                {remainingCatalog.map((tb) => (
                  <option key={tb.id} value={tb.id}>
                    [{pick(tb.regionNameZh, tb.regionNameEn)} · {formatSchoolSystem(tb.schoolSystem)}]{" "}
                    {pick(tb.titleZh, tb.titleEn)}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-[var(--ink-secondary)]">
            {t.textbooks.selectorChapterLabel}
          </label>
          <select
            value={chapterId ?? ""}
            disabled={!textbookId || loadingChapters}
            onChange={(e) => handleSelectChapter(e.target.value)}
            className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)] disabled:bg-[var(--surface-muted)] disabled:text-[var(--ink-muted)]"
          >
            <option value="">
              {loadingChapters ? t.common.loading : t.textbooks.selectorNone}
            </option>
            {flatChapters.map((item) => (
              <option key={item.node.id} value={item.node.id}>
                {pick(item.labelZh, item.labelEn)}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
}
