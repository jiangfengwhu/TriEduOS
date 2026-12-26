import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentRunRow } from "../src/client/components/agent/GlobalAgentDrawer";
import { AgentWorkspaceActionBus } from "../src/client/lib/agent-store";
import {
  clearWorkspacePrefetch,
  consumeOrFetchParentChildHub,
  consumeOrFetchStudentHub,
  invalidateParentChildHubPrefetch,
  invalidateStudentHubPrefetch,
  prefetchParentChildHub,
  prefetchStudentHub,
} from "../src/client/lib/workspace-prefetch";
import type { ParentChildHubResponse, StudentHubResponse } from "../src/shared/types";

const ROOT = process.cwd();
const MEMO_SYMBOL = Symbol.for("react.memo");

function readSource(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), "utf8");
}

function makeStudentHub(tag: string): StudentHubResponse {
  return {
    assignments: [],
    mistakes: [],
    submissions: [],
    weeklyOverview: {
      totalTasks: 0,
      completedTasks: 0,
      pendingTasks: 0,
      tag,
    },
  } as unknown as StudentHubResponse;
}

function makeParentHub(studentId: string, tag: string): ParentChildHubResponse {
  return {
    student: { id: studentId, name: `Student ${studentId}` },
    tag,
  } as unknown as ParentChildHubResponse;
}

afterEach(() => {
  clearWorkspacePrefetch();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Startup optimization: non-blocking local fonts & chunk/hub prefetch", () => {
  it("removes external Google Fonts stylesheet and preconnect from index.html and uses local CJK system font stacks in index.css", () => {
    const html = readSource("index.html");
    const css = readSource("src/client/index.css");

    expect(html).not.toContain("fonts.googleapis.com");
    expect(html).not.toContain("fonts.gstatic.com");
    expect(html).not.toMatch(/<link[^>]+rel=["']stylesheet["']/i);

    expect(css).toContain("--font-sans:");
    expect(css).toContain("--font-display:");
    expect(css).toContain('"PingFang SC"');
    expect(css).toContain("system-ui");
    expect(css).not.toContain("fonts.googleapis.com");
  });

  it("deduplicates in-flight student hub prefetch + consume into a single network request", async () => {
    let resolveFetch!: (value: StudentHubResponse) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<StudentHubResponse>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const prefetchPromise = prefetchStudentHub("stu_1", fetcher);
    const consumePromise = consumeOrFetchStudentHub("stu_1", undefined, { fetcher });

    expect(fetcher).toHaveBeenCalledTimes(1);

    const payload = makeStudentHub("initial");
    resolveFetch(payload);

    const [pResult, cResult] = await Promise.all([prefetchPromise, consumePromise]);
    expect(pResult).toBe(payload);
    expect(cResult).toBe(payload);

    // Subsequent call after consumption fetches fresh data
    const secondPayload = makeStudentHub("second");
    const secondFetcher = vi.fn().mockResolvedValue(secondPayload);
    const secondResult = await consumeOrFetchStudentHub("stu_1", undefined, {
      fetcher: secondFetcher,
    });
    expect(secondFetcher).toHaveBeenCalledTimes(1);
    expect(secondResult).toBe(secondPayload);
  });

  it("returns already-settled fresh student hub prefetch immediately and supports forceRefresh invalidation", async () => {
    const firstPayload = makeStudentHub("prefetched");
    const firstFetcher = vi.fn().mockResolvedValue(firstPayload);

    await prefetchStudentHub("stu_2", firstFetcher);
    expect(firstFetcher).toHaveBeenCalledTimes(1);

    const consumed = await consumeOrFetchStudentHub("stu_2", undefined, {
      fetcher: firstFetcher,
    });
    expect(consumed).toBe(firstPayload);
    expect(firstFetcher).toHaveBeenCalledTimes(1);

    // Prefetch again, then forceRefresh bypasses cached entry
    await prefetchStudentHub("stu_2", firstFetcher);
    const refreshedPayload = makeStudentHub("refreshed");
    const refreshFetcher = vi.fn().mockResolvedValue(refreshedPayload);
    const refreshed = await consumeOrFetchStudentHub("stu_2", undefined, {
      forceRefresh: true,
      fetcher: refreshFetcher,
    });
    expect(refreshFetcher).toHaveBeenCalledTimes(1);
    expect(refreshed).toBe(refreshedPayload);
  });

  it("respects AbortSignal when consuming a prefetched student hub without breaking other consumers", async () => {
    let resolveFetch!: (value: StudentHubResponse) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<StudentHubResponse>((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const prefetchPromise = prefetchStudentHub("stu_abort", fetcher);
    const controller = new AbortController();
    const consumePromise = consumeOrFetchStudentHub("stu_abort", controller.signal, { fetcher });

    controller.abort();
    await expect(consumePromise).rejects.toMatchObject({ name: "AbortError" });

    // Underlying prefetch still settles cleanly
    const payload = makeStudentHub("ok");
    resolveFetch(payload);
    await expect(prefetchPromise).resolves.toBe(payload);
  });

  it("isolates parent child hub prefetch strictly by userId::studentId", async () => {
    const hubA = makeParentHub("child_a", "A");
    const hubB = makeParentHub("child_b", "B");
    const fetcher = vi.fn((studentId: string) =>
      Promise.resolve(studentId === "child_a" ? hubA : hubB),
    );

    await prefetchParentChildHub("parent_1", "child_a", fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // Consuming child_b must NOT receive child_a's cached data
    const resultB = await consumeOrFetchParentChildHub("parent_1", "child_b", undefined, {
      fetcher,
    });
    expect(resultB).toBe(hubB);
    expect(fetcher).toHaveBeenCalledTimes(2);

    // Consuming child_a hits the prefetched cache without a third call
    const resultA = await consumeOrFetchParentChildHub("parent_1", "child_a", undefined, {
      fetcher,
    });
    expect(resultA).toBe(hubA);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("aborts in-flight prefetch controllers on invalidate and clearWorkspacePrefetch", async () => {
    const abortedSignals: AbortSignal[] = [];
    const studentFetcher = vi.fn(
      (signal?: AbortSignal) =>
        new Promise<StudentHubResponse>((_resolve, reject) => {
          if (signal) {
            abortedSignals.push(signal);
            signal.addEventListener("abort", () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          }
        }),
    );
    const parentFetcher = vi.fn(
      (_studentId: string, signal?: AbortSignal) =>
        new Promise<ParentChildHubResponse>((_resolve, reject) => {
          if (signal) {
            abortedSignals.push(signal);
            signal.addEventListener("abort", () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          }
        }),
    );

    const p1 = prefetchStudentHub("stu_clear", studentFetcher);
    const p2 = prefetchParentChildHub("par_clear", "child_1", parentFetcher);

    invalidateStudentHubPrefetch("stu_clear");
    invalidateParentChildHubPrefetch("par_clear", "child_1");

    await expect(p1).rejects.toMatchObject({ name: "AbortError" });
    await expect(p2).rejects.toMatchObject({ name: "AbortError" });
    expect(abortedSignals.every((s) => s.aborted)).toBe(true);
  });

  it("preloads role workspace chunks and hub data in parallel with loadWorkspace in App.tsx", () => {
    const appSrc = readSource("src/client/App.tsx");

    expect(appSrc).toContain("export function preloadWorkspaceChunk(");
    expect(appSrc).toContain("prefetchStudentHub(");
    expect(appSrc).toContain("prefetchParentChildHub(");
    expect(appSrc).toContain("clearWorkspacePrefetch()");
    // Chunk preload & hub prefetch are triggered from loadWorkspace, session bootstrap, and auth handlers
    const preloadCalls = appSrc.match(/preloadWorkspaceChunk\(/g) ?? [];
    expect(preloadCalls.length).toBeGreaterThanOrEqual(4); // 1 export + 3 call sites
  });

  it("skips initial 150ms debounce on empty search and parallelizes textbook detail + student progress", () => {
    const panelSrc = readSource("src/client/components/textbooks/TextbookLibraryPanel.tsx");

    // Initial mount and non-search filter changes trigger immediate loadCatalog instead of 150ms setTimeout
    expect(panelSrc).toContain("hasLoadedCatalogOnceRef");
    expect(panelSrc).toContain("prevSearchQueryRef");
    expect(panelSrc).toContain("void loadCatalog(controller.signal)");
    // Student progress depends directly on selectedTextbookId rather than waiting for detail?.textbook.id
    expect(panelSrc).toContain("void loadStudentProgress(selectedTextbookId, controller.signal)");
    expect(panelSrc).not.toContain("detail?.textbook.id");
  });
});

describe("Agent Context splitting, memoization, on-demand bootstrap & visibility-aware SSE", () => {
  it("keeps mounted handlers active across AgentWorkspaceActionBus.rebindScope", () => {
    const bus = new AgentWorkspaceActionBus();
    const handler = vi.fn().mockReturnValue(true);
    bus.registerHandler({
      sourceId: "parent-workspace",
      scopeKey: "usr_p1::parent::child_a",
      targetTab: "weekly-report",
      handler,
    });

    bus.rebindScope("usr_p1::parent::child_b");

    const delivered = bus.dispatch("usr_p1::parent::child_b", {
      type: "focusEntity",
      targetTab: "weekly-report",
    });
    expect(delivered.delivered).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);

    // Old scope should no longer deliver to the rebound handler
    const oldScope = bus.dispatch("usr_p1::parent::child_a", {
      type: "focusEntity",
      targetTab: "weekly-report",
    });
    expect(oldScope.delivered).toBe(false);

    bus.unregisterHandler("parent-workspace");
    const afterUnregister = bus.dispatch("usr_p1::parent::child_b", {
      type: "focusEntity",
      targetTab: "weekly-report",
    });
    expect(afterUnregister.delivered).toBe(false);
  });

  it("exports AgentRunRow wrapped in React.memo and isolates draftInput into AgentDrawerComposer", () => {
    expect((AgentRunRow as unknown as { $$typeof?: symbol }).$$typeof).toBe(MEMO_SYMBOL);

    const drawerSrc = readSource("src/client/components/agent/GlobalAgentDrawer.tsx");
    expect(drawerSrc).toContain("export const AgentRunRow = memo(");
    expect(drawerSrc).toContain("function AgentDrawerComposer(");
    expect(drawerSrc).toContain("useGlobalAgentDraft()");
    expect(drawerSrc).toContain("pendingActionsByRunId");
    // Main drawer uses fine-grained hooks instead of the broad useGlobalAgent()
    expect(drawerSrc).not.toMatch(/\buseGlobalAgent\(\)/);
  });

  it("splits GlobalAgentProvider into 4 fine-grained contexts, removes nested setState in mergeSteps, defers bootstrap on demand, and pauses SSE when hidden or closed", () => {
    const providerSrc = readSource("src/client/agent/GlobalAgentProvider.tsx");

    // 4 dedicated contexts
    expect(providerSrc).toContain("GlobalAgentActionsContext");
    expect(providerSrc).toContain("GlobalAgentShellContext");
    expect(providerSrc).toContain("GlobalAgentStreamContext");
    expect(providerSrc).toContain("GlobalAgentDraftContext");

    // Fine-grained hooks + backward-compatible combined hooks
    expect(providerSrc).toContain("export function useGlobalAgentActions()");
    expect(providerSrc).toContain("export function useOptionalGlobalAgentActions()");
    expect(providerSrc).toContain("export function useGlobalAgentShell()");
    expect(providerSrc).toContain("export function useOptionalGlobalAgentShell()");
    expect(providerSrc).toContain("export function useGlobalAgentStream()");
    expect(providerSrc).toContain("export function useOptionalGlobalAgentStream()");
    expect(providerSrc).toContain("export function useGlobalAgentDraft()");
    expect(providerSrc).toContain("export function useOptionalGlobalAgentDraft()");
    expect(providerSrc).toContain("export function useGlobalAgent()");
    expect(providerSrc).toContain("export function useOptionalGlobalAgent()");

    // mergeSteps no longer calls setLastSeqByRunId inside setStepsByRunId updater
    const mergeStepsStart = providerSrc.indexOf("const mergeSteps = useCallback(");
    const mergeStepsEnd = providerSrc.indexOf("updateLastSeq(runId, maxIncomingSeq);", mergeStepsStart);
    expect(mergeStepsStart).toBeGreaterThan(-1);
    expect(mergeStepsEnd).toBeGreaterThan(mergeStepsStart);
    const mergeStepsBody = providerSrc.slice(mergeStepsStart, mergeStepsEnd + 60);
    expect(mergeStepsBody).not.toContain("setLastSeqByRunId");
    expect(mergeStepsBody).toContain("updateLastSeq(runId, maxIncomingSeq)");

    // On-demand bootstrap: no eager bootstrap when drawer is closed
    expect(providerSrc).toContain("const ensureBootstrapped = useCallback(");
    expect(providerSrc).toContain("bootstrappedScopesRef");

    // Visibility-aware SSE pause/resume from lastSeq
    expect(providerSrc).toContain("visibilitychange");
    expect(providerSrc).toContain("document.hidden");
    expect(providerSrc).toContain("lastSeqRef.current[runId]");
  });

  it("subscribes AppShell and useAgentContextBridge only to fine-grained contexts and binds keydown once", () => {
    const appShellSrc = readSource("src/client/components/AppShell.tsx");
    const bridgeSrc = readSource("src/client/agent/useAgentContextBridge.ts");

    expect(appShellSrc).toContain("useOptionalGlobalAgentActions()");
    expect(appShellSrc).toContain("useOptionalGlobalAgentShell()");
    expect(appShellSrc).not.toContain("useOptionalGlobalAgent()");
    expect(appShellSrc).toContain("examAILockedRef");
    // Keydown listener effect should bind once with empty deps (not transient shell state)
    expect(appShellSrc).toMatch(
      /document\.addEventListener\("keydown",\s*handleGlobalShortcut\)[\s\S]*?\}, \[\]\);/,
    );

    expect(bridgeSrc).toContain("useOptionalGlobalAgentActions()");
    expect(bridgeSrc).not.toContain("useOptionalGlobalAgent()");
    expect(bridgeSrc).toContain("lastSerializedRef");
  });

  it("ensures workspaces and action-only components do not subscribe to the broad GlobalAgentContext", () => {
    const files = [
      "src/client/views/StudentWorkspace.tsx",
      "src/client/views/ParentWorkspace.tsx",
      "src/client/components/agent/GlobalAgentFloatingTrigger.tsx",
      "src/client/components/agent/AgentQuickLaunchCard.tsx",
      "src/client/components/student/KnowledgeGraphPanel.tsx",
      "src/client/components/textbooks/PdfAnnotatorViewer.tsx",
      "src/client/components/parent/ParentWeeklyReportPanel.tsx",
    ];

    for (const file of files) {
      const src = readSource(file);
      expect(src, `${file} should not call useGlobalAgent()`).not.toMatch(/\buseGlobalAgent\(\)/);
      expect(src, `${file} should not call useOptionalGlobalAgent()`).not.toMatch(
        /\buseOptionalGlobalAgent\(\)/,
      );
    }
  });
});
