import { BookMarked, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
  ClassTextbookBindingItem,
  TextbookChapterNode,
  TextbookSummary,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { fetchTextbookBindings, fetchTextbookDetail, fetchTextbooks } from "../../lib/api";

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
  const [catalog, setCatalog] = useState<TextbookSummary[]>([]);
  const [chapters, setChapters] = useState<TextbookChapterNode[]>([]);
  const [loadingChapters, setLoadingChapters] = useState(false);

  useEffect(() => {
    void fetchTextbookBindings(classId ? { classId } : undefined)
      .then((res) => setBindings(res.bindings))
      .catch(() => setBindings([]));
  }, [classId]);

  useEffect(() => {
    void fetchTextbooks()
      .then((res) => setCatalog(res.textbooks))
      .catch(() => setCatalog([]));
  }, []);

  useEffect(() => {
    if (!textbookId) {
      setChapters([]);
      return;
    }
    let cancelled = false;
    setLoadingChapters(true);
    void fetchTextbookDetail(textbookId)
      .then((res) => {
        if (!cancelled) setChapters(res.chapters);
      })
      .catch(() => {
        if (!cancelled) setChapters([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingChapters(false);
      });
    return () => {
      cancelled = true;
    };
  }, [textbookId]);

  const boundTextbooks = useMemo(() => {
    const seen = new Set<string>();
    const list: TextbookSummary[] = [];
    for (const b of bindings) {
      if (!seen.has(b.textbookId)) {
        seen.add(b.textbookId);
        list.push(b.textbook);
      }
    }
    return list;
  }, [bindings]);

  const remainingCatalog = useMemo(() => {
    const boundSet = new Set(boundTextbooks.map((tb) => tb.id));
    return catalog.filter((tb) => !boundSet.has(tb.id));
  }, [boundTextbooks, catalog]);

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

  return (
    <div
      className={`rounded-xl border border-indigo-100 bg-indigo-50/40 ${
        compact ? "p-3" : "p-3.5"
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-800">
          <BookMarked className="h-3.5 w-3.5 text-indigo-600" />
          <span>{t.textbooks.selectorTitle}</span>
        </div>
        {(textbookId || chapterId) && (
          <button
            type="button"
            onClick={() =>
              onChange({ textbookId: null, chapterId: null, textbook: null, chapter: null })
            }
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-500 hover:bg-white hover:text-slate-700"
          >
            <X className="h-3 w-3" />
            {t.textbooks.selectorClear}
          </button>
        )}
      </div>

      {!compact && <p className="mt-1 text-[11px] text-slate-500">{t.textbooks.selectorSubtitle}</p>}

      <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-600">
            {t.textbooks.selectorTextbookLabel}
          </label>
          <select
            value={textbookId ?? ""}
            onChange={(e) => handleSelectTextbook(e.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
          >
            <option value="">{t.textbooks.selectorNone}</option>
            {boundTextbooks.length > 0 && (
              <optgroup label={t.textbooks.selectorBoundGroup}>
                {boundTextbooks.map((tb) => (
                  <option key={tb.id} value={tb.id}>
                    [{pick(tb.regionNameZh, tb.regionNameEn)} · {tb.schoolSystem}]{" "}
                    {pick(tb.titleZh, tb.titleEn)}
                  </option>
                ))}
              </optgroup>
            )}
            {remainingCatalog.length > 0 && (
              <optgroup label={t.textbooks.selectorCatalogGroup}>
                {remainingCatalog.map((tb) => (
                  <option key={tb.id} value={tb.id}>
                    [{pick(tb.regionNameZh, tb.regionNameEn)} · {tb.schoolSystem}]{" "}
                    {pick(tb.titleZh, tb.titleEn)}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        <div>
          <label className="mb-1 block text-[11px] font-medium text-slate-600">
            {t.textbooks.selectorChapterLabel}
          </label>
          <select
            value={chapterId ?? ""}
            disabled={!textbookId || loadingChapters}
            onChange={(e) => handleSelectChapter(e.target.value)}
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-indigo-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1 disabled:bg-slate-100 disabled:text-slate-400"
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
