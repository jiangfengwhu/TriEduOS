import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FileText,
  ListTree,
  Lock,
  RefreshCw,
} from "lucide-react";
import type {
  LinkedChildSummary,
  TextbookChapterNode,
  TextbookSummary,
  WorkbenchTextbookItem,
} from "@shared/types";
import { fetchTextbookDetail, fetchWorkbenchTextbooks } from "@/api";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import {
  fetchDocumentChunksApi,
  isAbortError,
  mergeChunksIntoPageCache,
  openBuiltinTextbookReaderLightApi,
  type LightweightDocumentDetailResponse,
  type PageChunkCache,
} from "@/lib/textbook-chunks-api";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardFooter,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Separator } from "@/components/ui/separator";
import { Stamp } from "@/components/ui/stamp";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { WorkbenchSectionSkeleton } from "@/features/shared/workbench-primitives";
import { InAppDocumentPreviewDialog } from "@/features/shared/InAppDocumentPreviewDialog";
import { useI18n } from "@/i18n/context";
import type { PendingEntityFocus } from "@/lib/agent-store";

export interface ParentTextbooksViewProps {
  activeChild: LinkedChildSummary;
  initialSubject?: string | null;
  embedded?: boolean;
  notificationFocus?: {
    targetEntityId: string | null;
    category?: string | null;
    nonce: number;
  } | null;
  onClearNotificationFocus?: () => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: () => void;
}

const FOCUS_HIGHLIGHT_DURATION_MS = 4500;

function flattenChapters(nodes: TextbookChapterNode[]): TextbookChapterNode[] {
  const result: TextbookChapterNode[] = [];
  for (const node of nodes) {
    result.push(node);
    if (node.children?.length) {
      result.push(...flattenChapters(node.children));
    }
  }
  return result;
}

export function ParentTextbooksView({
  activeChild,
  initialSubject = null,
  embedded = false,
  notificationFocus,
  onClearNotificationFocus,
  pendingEntityFocus,
  onClearEntityFocus,
}: ParentTextbooksViewProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dataStudentId, setDataStudentId] = useState("");
  const [shelfItems, setShelfItems] = useState<WorkbenchTextbookItem[]>([]);
  const [subjectTab, setSubjectTab] = useState("all");
  const [highlightedTextbookId, setHighlightedTextbookId] = useState<string | null>(null);

  // Read-only textbook detail / chapter standards & page preview state
  const [activeBook, setActiveBook] = useState<TextbookSummary | null>(null);
  const [readerLoading, setReaderLoading] = useState(false);
  const [readerError, setReaderError] = useState<string | null>(null);
  const [chapters, setChapters] = useState<TextbookChapterNode[]>([]);
  const [docDetail, setDocDetail] = useState<LightweightDocumentDetailResponse | null>(null);
  const [pageChunkCache, setPageChunkCache] = useState<PageChunkCache>({});
  const [chunkLoadingPage, setChunkLoadingPage] = useState<number | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pdfPreviewTarget, setPdfPreviewTarget] = useState<{
    url: string;
    title: string;
    filename: string;
    initialPage: number;
  } | null>(null);

  const shelfSeqRef = useRef(0);
  const readerSeqRef = useRef(0);
  const shelfAbortRef = useRef<AbortController | null>(null);
  const readerAbortRef = useRef<AbortController | null>(null);
  const chunkAbortRef = useRef<AbortController | null>(null);
  const pageChunkCacheRef = useRef<PageChunkCache>({});
  const bookCardRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastAppliedSubjectKeyRef = useRef<string | null>(null);

  useEffect(() => {
    pageChunkCacheRef.current = pageChunkCache;
  }, [pageChunkCache]);

  const abortAll = useCallback(() => {
    shelfAbortRef.current?.abort();
    shelfAbortRef.current = null;
    readerAbortRef.current?.abort();
    readerAbortRef.current = null;
    chunkAbortRef.current?.abort();
    chunkAbortRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      abortAll();
    };
  }, [abortAll]);

  const loadChildTextbooks = useCallback(async (studentId: string) => {
    shelfAbortRef.current?.abort();
    const controller = new AbortController();
    shelfAbortRef.current = controller;
    const seq = ++shelfSeqRef.current;

    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchWorkbenchTextbooks({ studentId }, controller.signal);
      if (seq !== shelfSeqRef.current || controller.signal.aborted) return;
      setDataStudentId(studentId);
      setShelfItems(res.items ?? []);
      setLoadError(null);
    } catch (err) {
      if (isAbortError(err) || seq !== shelfSeqRef.current) return;
      setDataStudentId(studentId);
      setShelfItems([]);
      setLoadError("孩子当前绑定教材暂时未能加载，请稍后点击重试。");
    } finally {
      if (seq === shelfSeqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }, []);

  // 切换子女时清空当前教材与阅读器状态并重新按子女 ID 拉取，杜绝跨子女数据串台
  useEffect(() => {
    readerSeqRef.current += 1;
    readerAbortRef.current?.abort();
    chunkAbortRef.current?.abort();
    setActiveBook(null);
    setChapters([]);
    setDocDetail(null);
    setPageChunkCache({});
    setCurrentPage(1);
    setSubjectTab("all");
    lastAppliedSubjectKeyRef.current = null;
    setHighlightedTextbookId(null);
    setReaderError(null);
    setDataStudentId("");
    setShelfItems([]);
    void loadChildTextbooks(activeChild.studentId);
  }, [activeChild.studentId, loadChildTextbooks]);

  const openTextbookReadOnly = useCallback(
    async (book: TextbookSummary, options?: { initialPage?: number }) => {
      readerAbortRef.current?.abort();
      chunkAbortRef.current?.abort();
      const controller = new AbortController();
      readerAbortRef.current = controller;
      const seq = ++readerSeqRef.current;

      const requestedPage =
        typeof options?.initialPage === "number" && options.initialPage > 0
          ? Math.floor(options.initialPage)
          : 1;

      setActiveBook(book);
      setReaderLoading(true);
      setReaderError(null);
      setChapters([]);
      setDocDetail(null);
      setPageChunkCache({});
      setCurrentPage(requestedPage);

    try {
      const [detailRes, readerRes] = await Promise.allSettled([
        fetchTextbookDetail(book.id, controller.signal),
        openBuiltinTextbookReaderLightApi(book.id, { includeChunks: false }, controller.signal),
      ]);
      if (seq !== readerSeqRef.current || controller.signal.aborted) return;

      if (detailRes.status === "fulfilled") {
        setActiveBook(detailRes.value.textbook);
        setChapters(detailRes.value.chapters ?? []);
      }
      if (readerRes.status === "fulfilled") {
        setDocDetail(readerRes.value);
        if (readerRes.value.chunks?.length) {
          setPageChunkCache(mergeChunksIntoPageCache({}, 1, readerRes.value.chunks));
        }
      }
      if (detailRes.status === "rejected" && readerRes.status === "rejected") {
        setReaderError("该教材详情暂时无法加载，您可以返回书架或在站内预览工作台查看原版 PDF。");
      }
    } finally {
      if (seq === readerSeqRef.current && !controller.signal.aborted) {
        setReaderLoading(false);
      }
    }
  }, []);

  const openTextbookById = useCallback(
    async (textbookId: string, options?: { initialPage?: number }) => {
      readerAbortRef.current?.abort();
      chunkAbortRef.current?.abort();
      const controller = new AbortController();
      readerAbortRef.current = controller;
      const seq = ++readerSeqRef.current;

      setReaderLoading(true);
      setReaderError(null);
      try {
        const detail = await fetchTextbookDetail(textbookId, controller.signal);
        if (seq !== readerSeqRef.current || controller.signal.aborted) return;
        await openTextbookReadOnly(detail.textbook, options);
      } catch (err) {
        if (isAbortError(err) || seq !== readerSeqRef.current) return;
        setReaderLoading(false);
      }
    },
    [openTextbookReadOnly],
  );

  // 按页懒加载只读教材正文分块
  useEffect(() => {
    const documentId = docDetail?.document?.id;
    if (!activeBook || !documentId) return;
    if (Object.prototype.hasOwnProperty.call(pageChunkCacheRef.current, currentPage)) {
      return;
    }

    chunkAbortRef.current?.abort();
    const controller = new AbortController();
    chunkAbortRef.current = controller;
    setChunkLoadingPage(currentPage);

    void fetchDocumentChunksApi(documentId, { page: currentPage }, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setPageChunkCache((prev) => mergeChunksIntoPageCache(prev, currentPage, res.chunks ?? []));
      })
      .catch((err) => {
        if (isAbortError(err)) return;
        setPageChunkCache((prev) => ({ ...prev, [currentPage]: null }));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setChunkLoadingPage((prev) => (prev === currentPage ? null : prev));
        }
      });
  }, [activeBook, currentPage, docDetail?.document?.id]);

  // 深链与 AI 引用聚焦：匹配孩子书架上的目标教材或直接打开只读教材详情
  const lastConsumedFocusNonceRef = useRef<number | null>(null);
  const pendingChapterIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!pendingEntityFocus) return;
    const isTextbookFocus =
      pendingEntityFocus.tab === "textbooks" ||
      Boolean(pendingEntityFocus.textbookId) ||
      pendingEntityFocus.entityType === "textbook" ||
      pendingEntityFocus.entityType === "chapter" ||
      pendingEntityFocus.entityType === "courseware";
    if (!isTextbookFocus) return;
    const targetStudentId = (
      pendingEntityFocus.childStudentId ||
      pendingEntityFocus.studentId ||
      ""
    ).trim();
    if (targetStudentId && targetStudentId !== activeChild.studentId) return;
    if (loading || dataStudentId !== activeChild.studentId) return;
    if (lastConsumedFocusNonceRef.current === pendingEntityFocus.nonce) return;
    lastConsumedFocusNonceRef.current = pendingEntityFocus.nonce;

    const targetTextbookId = pendingEntityFocus.textbookId?.trim();
    const targetChapterId = pendingEntityFocus.chapterId?.trim();
    const targetPage =
      typeof pendingEntityFocus.pageNumber === "number" && pendingEntityFocus.pageNumber > 0
        ? Math.floor(pendingEntityFocus.pageNumber)
        : undefined;

    pendingChapterIdRef.current = targetPage ? null : (targetChapterId ?? null);

    if (!targetTextbookId) {
      if (targetPage && activeBook) {
        setCurrentPage(targetPage);
      }
      onClearEntityFocus?.();
      return;
    }

    if (activeBook?.id === targetTextbookId) {
      if (targetPage) {
        setCurrentPage(targetPage);
      } else if (targetChapterId) {
        const matchedChapter = flattenChapters(chapters).find((c) => c.id === targetChapterId);
        if (matchedChapter?.startPage && matchedChapter.startPage > 0) {
          setCurrentPage(matchedChapter.startPage);
          pendingChapterIdRef.current = null;
        }
      }
      onClearEntityFocus?.();
      return;
    }

    const matched = shelfItems.find((item) => item.textbook.id === targetTextbookId);
    if (matched) {
      if (subjectTab !== "all" && matched.textbook.subjectZh !== subjectTab) {
        setSubjectTab("all");
      }
      setHighlightedTextbookId(matched.textbook.id);
      void openTextbookReadOnly(matched.textbook, { initialPage: targetPage });
    } else {
      void openTextbookById(targetTextbookId, { initialPage: targetPage });
    }
    onClearEntityFocus?.();
  }, [
    activeBook,
    activeChild.studentId,
    chapters,
    dataStudentId,
    loading,
    onClearEntityFocus,
    openTextbookById,
    openTextbookReadOnly,
    pendingEntityFocus,
    shelfItems,
    subjectTab,
  ]);

  useEffect(() => {
    const pendingChapterId = pendingChapterIdRef.current;
    if (!pendingChapterId || readerLoading || chapters.length === 0) return;
    const matched = flattenChapters(chapters).find((c) => c.id === pendingChapterId);
    pendingChapterIdRef.current = null;
    if (matched?.startPage && matched.startPage > 0) {
      setCurrentPage(matched.startPage);
    }
  }, [chapters, readerLoading]);

  useEffect(() => {
    const targetId = notificationFocus?.targetEntityId?.trim();
    if (!targetId) return;
    if (loading || dataStudentId !== activeChild.studentId) return;

    const matched = shelfItems.find((item) => item.textbook.id === targetId);

    if (matched) {
      if (subjectTab !== "all" && matched.textbook.subjectZh !== subjectTab) {
        setSubjectTab("all");
      }
      setHighlightedTextbookId(matched.textbook.id);
      const scrollCard = () => {
        const node = bookCardRefs.current[matched.textbook.id];
        if (node && typeof node.scrollIntoView === "function") {
          node.scrollIntoView({ behavior: getScrollBehavior(node), block: "center" });
        }
      };
      const rafId =
        typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
          ? window.requestAnimationFrame(scrollCard)
          : null;
      if (rafId === null) scrollCard();

      void openTextbookReadOnly(matched.textbook);

      const timer = setTimeout(() => {
        setHighlightedTextbookId(null);
        onClearNotificationFocus?.();
      }, FOCUS_HIGHLIGHT_DURATION_MS);

      return () => {
        if (rafId !== null && typeof window !== "undefined") {
          window.cancelAnimationFrame(rafId);
        }
        clearTimeout(timer);
      };
    }

    // 若目标教材来自公共目录检索或 AI 引用（尚未出现在孩子书架中），直接以只读模式打开详情
    if (
      notificationFocus?.category === "textbook" ||
      notificationFocus?.category === "chapter" ||
      notificationFocus?.category === "courseware"
    ) {
      void openTextbookById(targetId);
      const timer = setTimeout(() => {
        onClearNotificationFocus?.();
      }, FOCUS_HIGHLIGHT_DURATION_MS);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [
    activeChild.studentId,
    dataStudentId,
    loading,
    notificationFocus,
    onClearNotificationFocus,
    openTextbookById,
    openTextbookReadOnly,
    shelfItems,
    subjectTab,
  ]);

  const flatChapters = useMemo(() => flattenChapters(chapters), [chapters]);

  const totalPages = useMemo(() => {
    const docPages = docDetail?.document?.pageCount ?? 0;
    const maxChapterPage = flatChapters.reduce(
      (max, ch) => Math.max(max, ch.endPage ?? ch.startPage ?? 0),
      0,
    );
    return Math.max(1, docPages, maxChapterPage, flatChapters.length);
  }, [docDetail?.document?.pageCount, flatChapters]);

  const activeChunk = useMemo(() => {
    if (Object.prototype.hasOwnProperty.call(pageChunkCache, currentPage)) {
      return pageChunkCache[currentPage] ?? null;
    }
    return (docDetail?.chunks ?? []).find((c) => c.pageNumber === currentPage) ?? null;
  }, [currentPage, docDetail?.chunks, pageChunkCache]);

  const activeChapter = useMemo(() => {
    return (
      flatChapters.find(
        (ch) =>
          typeof ch.startPage === "number" &&
          typeof ch.endPage === "number" &&
          currentPage >= ch.startPage &&
          currentPage <= ch.endPage,
      ) ?? flatChapters[Math.min(Math.max(0, flatChapters.length - 1), currentPage - 1)]
    );
  }, [currentPage, flatChapters]);

  const subjects = useMemo(() => {
    const set = new Set<string>();
    for (const item of shelfItems) {
      if (item.textbook.subjectZh) set.add(item.textbook.subjectZh);
    }
    return Array.from(set);
  }, [shelfItems]);

  // 书架加载完成后，根据透传的 initialSubject 自动匹配学科页签（无匹配回退 "all"）
  useEffect(() => {
    if (loading || dataStudentId !== activeChild.studentId) return;
    const normalizedHint = initialSubject?.trim() ?? "";
    const applyKey = `${activeChild.studentId}::${normalizedHint}`;
    if (lastAppliedSubjectKeyRef.current === applyKey) return;
    lastAppliedSubjectKeyRef.current = applyKey;
    if (!normalizedHint) {
      setSubjectTab("all");
      return;
    }
    const matchedSubject =
      subjects.find((sub) => sub === normalizedHint) ??
      subjects.find((sub) => sub.includes(normalizedHint) || normalizedHint.includes(sub));
    setSubjectTab(matchedSubject ?? "all");
  }, [activeChild.studentId, dataStudentId, initialSubject, loading, subjects]);

  const filteredShelf = useMemo(() => {
    if (subjectTab === "all") return shelfItems;
    return shelfItems.filter((item) => item.textbook.subjectZh === subjectTab);
  }, [shelfItems, subjectTab]);

  // =================== 只读教材章节课标与内容浏览 ===================
  if (activeBook) {
    const pdfHref = `/api/textbooks/${encodeURIComponent(activeBook.id)}/pdf`;

    return (
      <div
        className="flex flex-col gap-5"
        data-parent-view="textbook-reader"
        data-testid="parent-textbook-reader"
        data-readonly="true"
      >
        <Paper
          stock="slip"
          edge="cut"
          tilt={false}
          seed={`parent-tb-toolbar-${activeBook.id}`}
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              data-testid="parent-textbook-back-btn"
              onClick={() => {
                readerAbortRef.current?.abort();
                chunkAbortRef.current?.abort();
                setActiveBook(null);
              }}
            >
              <ArrowLeft className="size-4" />
              <span>返回教材列表</span>
            </Button>
            <Separator orientation="vertical" className="hidden h-5 sm:block" />
            <span className="max-w-64 truncate font-hand text-base font-bold text-ink">
              {activeBook.titleZh}
            </span>
            <Badge variant="secondary" className="gap-1 text-xs">
              <Lock className="size-3" />
              <span>家长只读伴学视图</span>
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="上一页"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <span className="ll-num text-xs tabular-nums text-ink-muted">
              第 {currentPage} / {totalPages} 页
            </span>
            <Button
              type="button"
              size="icon"
              variant="outline"
              aria-label="下一页"
              disabled={currentPage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
            >
              <ChevronRight className="size-4" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="parent-textbook-open-pdf-btn"
              onClick={() =>
                setPdfPreviewTarget({
                  url: pdfHref,
                  title: activeBook.titleZh,
                  filename: activeBook.pdfFilename || `${activeBook.titleZh}.pdf`,
                  initialPage: currentPage,
                })
              }
            >
              <FileText className="size-3.5" />
              <span>站内阅读 PDF</span>
            </Button>
          </div>
        </Paper>

        {readerError ? (
          <Alert variant="destructive" seed={`parent-tb-reader-err-${activeBook.id}`}>
            <AlertCircle className="size-4" />
            <AlertTitle>教材详情暂未加载</AlertTitle>
            <AlertDescription>{readerError}</AlertDescription>
          </Alert>
        ) : null}

        {readerLoading ? (
          <WorkbenchSectionSkeleton rows={2} seed="parent-skeleton-sheet" />
        ) : (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* 左侧：章节与课标要点大纲（只读） */}
            <Paper
              stock="paper"
              seed={`parent-tb-outline-${activeBook.id}`}
              className="space-y-3 p-5 lg:col-span-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 font-hand text-lg font-bold text-ink">
                  <ListTree className="size-4 text-green" />
                  <span>章节与课标大纲</span>
                </h3>
                <Badge variant="outline">{flatChapters.length} 节</Badge>
              </div>
              {flatChapters.length === 0 ? (
                <p className="text-sm text-ink-muted">
                  该教材暂未录入细分章节大纲，可直接阅读右侧教材正文或打开原版 PDF。
                </p>
              ) : (
                <ScrollCueContainer
                  direction="vertical"
                  showScrollButtons={false}
                  viewportClassName="max-h-[32rem] space-y-1.5 pr-1"
                >
                  {flatChapters.map((ch) => {
                    const isActive = activeChapter?.id === ch.id;
                    return (
                      <Button
                        key={ch.id}
                        type="button"
                        variant={isActive ? "secondary" : "ghost"}
                        className="h-auto w-full justify-start px-3 py-2 text-left whitespace-normal"
                        onClick={() => {
                          if (typeof ch.startPage === "number" && ch.startPage > 0) {
                            setCurrentPage(ch.startPage);
                          }
                        }}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <p className="text-sm font-medium text-ink">
                            {ch.code ? `${ch.code} ` : ""}
                            {ch.titleZh}
                          </p>
                          {typeof ch.startPage === "number" ? (
                            <p className="ll-num text-xs tabular-nums text-ink-muted">
                              第 {ch.startPage} 页起
                            </p>
                          ) : null}
                        </div>
                      </Button>
                    );
                  })}
                </ScrollCueContainer>
              )}
            </Paper>

            {/* 右侧：只读教材页面与伴学要点 */}
            <div className="space-y-4 lg:col-span-8">
              <ScrollCueContainer
                direction="horizontal"
                showHorizontalHint
                hintLabel="左右滑动浏览教材页面"
                className="rounded-sm border border-line-soft bg-paper-shade/40"
                viewportClassName="p-4 sm:p-6"
              >
                <article className="pdf-page-surface mx-auto min-h-[28rem] max-w-3xl rounded-sm border border-line-soft p-6 sm:p-8">
                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b pb-3 text-xs opacity-75">
                    <span>
                      {activeBook.publisher} · {activeBook.editionName}
                    </span>
                    <span>
                      {activeChapter
                        ? `${activeChapter.code} ${activeChapter.titleZh}`
                        : activeBook.subjectZh}{" "}
                      · 第 {currentPage} 页
                    </span>
                  </div>

                  <div className="space-y-4 text-sm leading-relaxed">
                    <h2 className="text-lg font-bold">
                      {activeChunk?.heading ||
                        activeChapter?.titleZh ||
                        `${activeBook.titleZh} — 第 ${currentPage} 页`}
                    </h2>

                    {chunkLoadingPage === currentPage && !activeChunk ? (
                      <p className="text-sm text-ink-muted">
                        正在加载第 {currentPage} 页教材内容...
                      </p>
                    ) : activeChunk?.content ? (
                      <p className="whitespace-pre-wrap">{activeChunk.content}</p>
                    ) : (
                      <div className="space-y-3">
                        <p>
                          <strong>本节课标与学习目标：</strong>
                          {activeChapter?.learningObjectives ||
                            "了解本节核心概念与常见解题思路，陪伴孩子用自己的语言复述关键步骤。"}
                        </p>
                        {activeChapter?.keyPoints?.length ? (
                          <div className="space-y-1.5">
                            <p className="font-bold">家庭伴学关注要点：</p>
                            <ul className="list-disc space-y-1 pl-5">
                              {activeChapter.keyPoints.map((kp, i) => (
                                <li key={i}>{kp}</li>
                              ))}
                            </ul>
                          </div>
                        ) : (
                          <p className="text-ink-muted">
                            如需浏览完整版式与插图，请点击右上角「只读 PDF 预览」。
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </article>
              </ScrollCueContainer>
            </div>
          </div>
        )}

        <InAppDocumentPreviewDialog
          open={Boolean(pdfPreviewTarget)}
          onOpenChange={(open) => {
            if (!open) setPdfPreviewTarget(null);
          }}
          url={pdfPreviewTarget?.url ?? null}
          title={pdfPreviewTarget?.title}
          filename={pdfPreviewTarget?.filename}
          mimeType="application/pdf"
          initialPage={pdfPreviewTarget?.initialPage ?? 1}
          readOnlyBadge="家长只读伴学视图"
          testId="parent-textbook-pdf-preview-dialog"
        />
      </div>
    );
  }

  // =================== 孩子绑定教材书架（严格只读） ===================
  return (
    <div
      className="flex flex-col gap-6"
      data-parent-view="textbooks"
      data-testid="parent-textbooks-view"
      data-readonly="true"
    >
      {!embedded ? (
        <Paper
          stock="paper"
          rules="none"
          seed={`parent-textbooks-header-${activeChild.studentId}`}
          className="p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <h2 className="flex items-center gap-2 font-hand text-2xl font-bold text-ink">
                <BookOpen className="size-5 text-green" />
                <span>{activeChild.displayName} 的教材与学情标准</span>
              </h2>
              <p className="text-sm text-ink-soft">
                同步展示孩子所在班级当前使用的教材目录、章节课标要点与只读正文预览，方便在家温和辅导，不涉及任何编辑或批注写入。
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Badge variant="secondary" className="gap-1">
                <Lock className="size-3.5" />
                <span>只读伴学参考</span>
              </Badge>
              <Stamp
                text={isEn ? "READ ONLY" : "只读参考"}
                shape="rect"
                ink="green"
                w={92}
                h={28}
                tilt={-2}
                seed="parent-textbooks-readonly-stamp"
              />
            </div>
          </div>
        </Paper>
      ) : null}

      {loadError ? (
        <Alert
          variant="destructive"
          seed={`parent-textbooks-error-${activeChild.studentId}`}
          data-testid="parent-textbooks-error-alert"
        >
          <AlertCircle className="size-4" />
          <AlertTitle>教材列表暂时未能加载</AlertTitle>
          <AlertDescription className="flex w-full flex-wrap items-center justify-between gap-3">
            <span>{loadError}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="parent-textbooks-retry-btn"
              onClick={() => void loadChildTextbooks(activeChild.studentId)}
            >
              <RefreshCw className="size-3.5" />
              <span>重新加载</span>
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {loading ? (
        <WorkbenchSectionSkeleton rows={3} seed="parent-skeleton-sheet" />
      ) : shelfItems.length === 0 ? (
        <Paper stock="paper" seed={`parent-textbooks-empty-${activeChild.studentId}`} className="p-6">
          <Empty>
            <EmptyMedia doodle="flower" size={76} seed="parent-textbooks-empty-doodle" />
            <EmptyHeader>
              <EmptyTitle>暂未关联到 {activeChild.displayName} 的在读教材</EmptyTitle>
              <EmptyDescription>
                任课老师为班级绑定电子教材或上传课标参考资料后，这里会自动同步展示只读目录与学习要点。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Paper>
      ) : (
        <div className="space-y-4">
          {subjects.length > 1 ? (
            <Tabs value={subjectTab} onValueChange={setSubjectTab}>
              <TabsList>
                <TabsTrigger value="all">全部学科 ({shelfItems.length})</TabsTrigger>
                {subjects.map((subj) => (
                  <TabsTrigger key={subj} value={subj}>
                    {subj}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          ) : null}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredShelf.map((item) => {
              const book = item.textbook;
              const isHighlighted = highlightedTextbookId === book.id;
              return (
                <div
                  key={item.shelfId || book.id}
                  ref={(el) => {
                    bookCardRefs.current[book.id] = el;
                  }}
                  data-textbook-id={book.id}
                  data-highlighted={isHighlighted ? "true" : undefined}
                  className={
                    isHighlighted
                      ? "rounded-sm ring-2 ring-marker ring-offset-2 ring-offset-paper"
                      : undefined
                  }
                >
                  <IndexCard
                    seed={`parent-tb-card-${book.id}`}
                    rules="none"
                    hole
                    className="flex h-full min-h-0 max-w-none flex-col justify-between gap-2 pb-4 leading-normal"
                  >
                    <IndexCardHeader className="h-auto items-start pt-4 pb-1">
                      <IndexCardTitle className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="secondary">{book.subjectZh || "学科"}</Badge>
                          {book.gradeLevel ? (
                            <Badge variant="outline">{book.gradeLevel} 年级</Badge>
                          ) : null}
                          {book.semester ? (
                            <Badge variant="outline">{book.semester}</Badge>
                          ) : null}
                        </div>
                        <p className="font-hand text-lg font-bold text-ink">{book.titleZh}</p>
                      </IndexCardTitle>
                    </IndexCardHeader>
                    <IndexCardContent className="space-y-1.5 text-xs text-ink-soft">
                      <p>
                        {book.publisher || "官方课标教材"}
                        {book.editionName ? ` · ${book.editionName}` : ""}
                      </p>
                      {book.curriculumStandardZh ? (
                        <p className="line-clamp-2 text-ink-muted">{book.curriculumStandardZh}</p>
                      ) : null}
                    </IndexCardContent>
                    <IndexCardFooter className="mt-2 flex flex-wrap items-center justify-between gap-2 pt-2 leading-normal">
                      <Button
                        type="button"
                        size="sm"
                        data-testid={`parent-open-textbook-${book.id}`}
                        onClick={() => void openTextbookReadOnly(book)}
                      >
                        <BookOpen className="size-3.5" />
                        <span>查看章节与要点</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        data-testid={`parent-open-textbook-pdf-${book.id}`}
                        onClick={() =>
                          setPdfPreviewTarget({
                            url: `/api/textbooks/${encodeURIComponent(book.id)}/pdf`,
                            title: book.titleZh,
                            filename: book.pdfFilename || `${book.titleZh}.pdf`,
                            initialPage: 1,
                          })
                        }
                      >
                        <FileText className="size-3.5" />
                        <span>站内 PDF</span>
                      </Button>
                    </IndexCardFooter>
                  </IndexCard>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <InAppDocumentPreviewDialog
        open={Boolean(pdfPreviewTarget)}
        onOpenChange={(open) => {
          if (!open) setPdfPreviewTarget(null);
        }}
        url={pdfPreviewTarget?.url ?? null}
        title={pdfPreviewTarget?.title}
        filename={pdfPreviewTarget?.filename}
        mimeType="application/pdf"
        initialPage={pdfPreviewTarget?.initialPage ?? 1}
        readOnlyBadge="家长只读伴学视图"
        testId="parent-textbook-pdf-preview-dialog"
      />
    </div>
  );
}
