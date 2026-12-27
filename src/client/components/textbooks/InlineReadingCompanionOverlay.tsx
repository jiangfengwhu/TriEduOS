import { BookOpen, Sparkles, X } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo } from "react";
import type { ClientAISettings, WorkspaceRole } from "../../../shared/types";
import {
  useOptionalGlobalAgentActions,
  useOptionalGlobalAgentBridge,
  useOptionalGlobalAgentShell,
} from "../../agent/GlobalAgentProvider";
import { useI18n } from "../../i18n/context";
import { InlineContextualAgentBar } from "../agent/InlineContextualAgentBar";
import { DividerRule, Paper, Stamp, StickyNote } from "../looseleaf";

const LazySocraticTutorPanel = lazy(() =>
  import("../student/SocraticTutorPanel").then((m) => ({
    default: m.SocraticTutorPanel,
  })),
);

interface InlineReadingCompanionOverlayProps {
  /** Only active while PdfAnnotatorViewer is mounted inside TextbookLibraryPanel */
  active: boolean;
  role: WorkspaceRole;
  aiSettings?: ClientAISettings;
}

/**
 * In-place reading companion sidebar mounted alongside PdfAnnotatorViewer.
 *
 * Bridges PdfAnnotatorViewer's existing `agent.openDrawer({ mode: "socratic", socraticContext, transientEntity })`
 * calls into an in-place textbook reading companion without touching PdfAnnotatorViewer.tsx
 * and without mounting a global detached drawer.
 */
export function InlineReadingCompanionOverlay({
  active,
  role,
  aiSettings,
}: InlineReadingCompanionOverlayProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const shell = useOptionalGlobalAgentShell();
  const bridge = useOptionalGlobalAgentBridge();
  const actions = useOptionalGlobalAgentActions();

  const isLocked = Boolean(shell?.examLockState?.locked);
  const isOpen = Boolean(active && shell?.drawerOpen && !isLocked);
  const socraticContext = shell?.socraticLaunchContext ?? null;

  // Close reading companion on Escape
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        actions?.closeDrawer();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actions, isOpen]);

  // If teacher/parent triggers "问 AI" from PDF reader, forward initialPrompt to the inline companion bar
  useEffect(() => {
    if (!isOpen || role === "student") return;
    const prompt = socraticContext?.initialPrompt?.trim();
    if (!prompt) return;
    actions?.triggerInlinePrompt({
      prompt,
      autoSend: false,
      targetSlot: "textbook-reading-companion-ai",
    });
    actions?.consumeSocraticLaunchContext();
  }, [actions, isOpen, role, socraticContext?.initialPrompt]);

  const activeDocEntity = useMemo(() => {
    const entities = bridge?.agentContext.entities ?? [];
    return entities.find((e) => e.type === "document") ?? entities[0] ?? null;
  }, [bridge?.agentContext.entities]);

  if (!isOpen) {
    return null;
  }

  return (
    <Paper
      variant="plain"
      elevation="slip"
      data-testid="inline-reading-companion-overlay"
      data-inline-contextual-ai="true"
      role="complementary"
      aria-label={isEn ? "Textbook Reading AI Companion" : "教材伴读 AI 助手"}
      className="fixed top-14 right-3 bottom-3 z-[60] flex w-[min(430px,calc(100vw-24px))] flex-col overflow-hidden rounded-[var(--ll-radius-sheet)] border border-[var(--ll-border-strong)] bg-[var(--ll-paper)] shadow-[var(--ll-shadow-sheet)]"
    >
      <StickyNote
        color="yellow"
        tape={false}
        className="rounded-none border-0 border-b border-[var(--ll-border)] px-3.5 py-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--ll-radius-xs)] border border-[var(--ll-border-strong)] bg-[var(--ll-paper)] text-[var(--role-accent-fg)]">
              {role === "student" ? (
                <BookOpen className="h-3.5 w-3.5" />
              ) : (
                <Sparkles className="h-3.5 w-3.5" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="truncate text-xs font-semibold text-[var(--ll-ink)]">
                  {role === "student"
                    ? isEn
                      ? "Reading Socratic Companion"
                      : "教材伴读 · 书页便签导学"
                    : isEn
                      ? "Reading AI Companion"
                      : "教材研读 AI 伴读便签"}
                </h2>
                <Stamp tone="amber" className="shrink-0">
                  {isEn ? "Note" : "伴读"}
                </Stamp>
              </div>
              {(socraticContext?.title || activeDocEntity?.label) && (
                <p className="truncate text-xs text-[var(--ll-ink-muted)]">
                  {socraticContext?.title ?? activeDocEntity?.label}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            data-testid="inline-reading-companion-close"
            onClick={() => actions?.closeDrawer()}
            aria-label={isEn ? "Close reading companion" : "关闭教材伴读助手"}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--ll-radius-xs)] border border-[var(--ll-border)] bg-[var(--ll-paper)] text-[var(--ll-ink-soft)] transition hover:bg-[var(--ll-paper-2)] hover:text-[var(--ll-ink)]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </StickyNote>

      <DividerRule className="sr-only" />

      <div className="min-h-0 flex-1 overflow-y-auto bg-[var(--ll-paper)] p-3">
        {role === "student" && aiSettings ? (
          <Suspense
            fallback={
              <div className="flex h-40 items-center justify-center text-xs text-[var(--ink-muted)]">
                {isEn ? "Loading Socratic companion..." : "正在加载苏格拉底伴读…"}
              </div>
            }
          >
            <LazySocraticTutorPanel
              courses={[]}
              assignments={[]}
              aiSettings={aiSettings}
              launchContext={socraticContext}
              onConsumeLaunchContext={actions?.consumeSocraticLaunchContext}
              compact
              focusMode
            />
          </Suspense>
        ) : (
          <InlineContextualAgentBar
            role={role}
            slotId="textbook-reading-companion-ai"
            testId="textbook-reading-companion-inline-ai"
            title={
              isEn
                ? "Contextual Excerpt Analysis"
                : "划词摘录原地解析"
            }
            subtitle={
              isEn
                ? "Analyze the highlighted textbook excerpt right alongside the PDF."
                : "紧贴当前教材页面与划词摘录，原地给出概念拆解或教学/伴学建议。"
            }
            placeholder={
              isEn
                ? "Ask about the selected passage or page..."
                : "针对当前教材划词或页面提问…"
            }
            quickPrompts={
              role === "teacher"
                ? [
                    isEn
                      ? "Turn this excerpt into a 3-minute classroom hook question"
                      : "把这段教材内容改写成一个 3 分钟课堂引入提问",
                    isEn
                      ? "List common student misconceptions for this concept"
                      : "梳理本页知识点最容易出现的 3 个学生误区",
                  ]
                : [
                    isEn
                      ? "Explain this passage in simple everyday language for home review"
                      : "用通俗易懂的日常语言帮我理解这段教材，方便在家伴学",
                    isEn
                      ? "Suggest 2 gentle check-in questions to ask my child"
                      : "基于这段内容生成 2 个不施压的家庭亲子小提问",
                  ]
            }
            socraticGuardrail={role === "student"}
            defaultExpanded
            compact
          />
        )}
      </div>
    </Paper>
  );
}
