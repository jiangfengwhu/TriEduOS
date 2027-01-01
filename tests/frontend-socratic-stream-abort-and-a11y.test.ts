import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TutorMessageItem, TutorScaffoldStage, TutorSessionItem } from "@shared/types";

const {
  mockListTutorSessions,
  mockFetchTutorSessionDetail,
  mockCreateTutorSession,
  mockDeleteTutorSession,
  mockStreamTutorMessage,
  mockCreateStudentMistake,
  mockToastSuccess,
  mockToastError,
  mockToastWarning,
  mockGuardWrite,
} = vi.hoisted(() => ({
  mockListTutorSessions: vi.fn(),
  mockFetchTutorSessionDetail: vi.fn(),
  mockCreateTutorSession: vi.fn(),
  mockDeleteTutorSession: vi.fn(),
  mockStreamTutorMessage: vi.fn(),
  mockCreateStudentMistake: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
  mockToastWarning: vi.fn(),
  mockGuardWrite: vi.fn(() => true),
}));

vi.mock("@/api", () => ({
  listTutorSessions: mockListTutorSessions,
  fetchTutorSessionDetail: mockFetchTutorSessionDetail,
  createTutorSession: mockCreateTutorSession,
  deleteTutorSession: mockDeleteTutorSession,
  streamTutorMessage: mockStreamTutorMessage,
  createStudentMistake: mockCreateStudentMistake,
  listAgentPendingActionsApi: vi.fn().mockResolvedValue({ actions: [] }),
  listAgentRunsApi: vi.fn().mockResolvedValue({ runs: [] }),
  AI_CUSTOM_PROMPTS_UPDATED_EVENT: "trieduos:ai-custom-prompts-updated",
  archiveAgentSessionApi: vi.fn(),
  cancelAgentRunApi: vi.fn(),
  createAgentRunApi: vi.fn(),
  createAgentSessionApi: vi.fn(),
  fetchAgentRunDetailApi: vi.fn(),
  fetchAgentSessionDetailApi: vi.fn(),
  fetchAIPromptTemplates: vi.fn(),
  getActiveProviderRequestConfig: vi.fn(),
  invokeAgentCardToolApi: vi.fn(),
  listAgentSessionsApi: vi.fn(),
  loadClientAISettings: vi.fn(),
  notifyParentForFamilyPack: vi.fn(),
  openAISettingsModal: vi.fn(),
  recordAIPromptTemplateUse: vi.fn(),
  renameAgentSessionApi: vi.fn(),
  retryAgentRunApi: vi.fn(),
  streamAgentRunEventsApi: vi.fn(),
  submitQuotaExpansionRequest: vi.fn(),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: mockToastSuccess,
    error: mockToastError,
    warning: mockToastWarning,
  },
}));

vi.mock("@/features/shared/workbench-primitives", async () => {
  const actual = await vi.importActual<typeof import("@/features/shared/workbench-primitives")>(
    "@/features/shared/workbench-primitives",
  );
  return {
    ...actual,
    useRoleSandboxWriteGuard: () => ({
      isSandbox: false,
      guardWrite: mockGuardWrite,
    }),
  };
});

import { SandboxProvider } from "@/context/SandboxContext";
import {
  GlobalAssistantProvider,
  useGlobalAssistantActions,
  useGlobalAssistantWorkspaceExpanded,
} from "@/features/agent/GlobalAssistantContext";
import {
  GlobalPersonalAssistant,
  resolveFocusTrapNextElement,
  resolveStudentModeTabKeyAction,
} from "@/features/agent/GlobalPersonalAssistant";
import { useStudentSocraticTutor } from "@/features/agent/useStudentSocraticTutor";
import { ThemeProvider } from "@/theme/context";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

class MiniNode {
  nodeType: number;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument;

  constructor(nodeType: number, ownerDocument: MiniDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx === -1) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
}

class MiniText extends MiniNode {
  nodeValue: string;
  constructor(text: string, ownerDocument: MiniDocument) {
    super(3, ownerDocument);
    this.nodeValue = text;
  }
  get textContent(): string {
    return this.nodeValue;
  }
  set textContent(val: string) {
    this.nodeValue = val;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  nodeName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};

  constructor(tagName: string, ownerDocument: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.nodeName = this.tagName;
    this.namespaceURI = ns;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }
  get textContent(): string {
    return this.childNodes.map((c) => (c instanceof MiniText || c instanceof MiniElement ? c.textContent : "")).join("");
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val) this.appendChild(this.ownerDocument.createTextNode(val));
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

class MiniDocument {
  nodeType = 9;
  hidden = false;
  visibilityState: "visible" | "hidden" = "visible";
  activeElement: MiniElement | null = null;
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  defaultView: unknown;

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
  createComment(text: string): MiniText {
    const node = new MiniText(text, this);
    node.nodeType = 8;
    return node;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  querySelector(): MiniElement | null {
    return null;
  }
  querySelectorAll(): MiniElement[] {
    return [];
  }
}

function makeSession(overrides: Partial<TutorSessionItem> = {}): TutorSessionItem {
  return {
    id: overrides.id ?? "sess-a",
    studentUserId: "stu-1",
    title: overrides.title ?? "数学 · 二次函数",
    subject: overrides.subject ?? "数学",
    classId: null,
    assignmentId: null,
    mistakeId: null,
    knowledgePoint: overrides.knowledgePoint ?? "二次函数",
    locale: "zh-CN",
    aiProvider: null,
    aiModel: null,
    messageCount: 0,
    createdAt: "2026-12-28T00:00:00.000Z",
    updatedAt: "2026-12-28T00:00:00.000Z",
    ...overrides,
  };
}

function makeMessage(overrides: Partial<TutorMessageItem> = {}): TutorMessageItem {
  return {
    id: overrides.id ?? "msg-1",
    sessionId: overrides.sessionId ?? "sess-a",
    role: overrides.role ?? "assistant",
    content: overrides.content ?? "默认回复",
    hintLevel: 0,
    aiProvider: null,
    aiModel: null,
    createdAt: "2026-12-28T00:00:00.000Z",
    ...overrides,
  };
}

describe("苏格拉底流式中止校验、显式上下文透传与宽屏无障碍隔离回归测试", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    class MiniIFrameElement extends MiniElement {}
    class MiniSVGElement extends MiniElement {}

    const fakeWindow = {
      document: doc,
      Element: MiniElement,
      HTMLElement: MiniElement,
      HTMLIFrameElement: MiniIFrameElement,
      SVGElement: MiniSVGElement,
      Node: MiniNode,
      localStorage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      sessionStorage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      },
      cancelAnimationFrame: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      setInterval: () => 1,
      clearInterval: () => {},
    };
    doc.defaultView = fakeWindow;
    vi.stubGlobal("window", fakeWindow);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("Element", MiniElement);
    vi.stubGlobal("HTMLElement", MiniElement);
    vi.stubGlobal("HTMLIFrameElement", class {});
    vi.stubGlobal("ShadowRoot", class {});
    vi.stubGlobal("Node", MiniNode);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    vi.unstubAllGlobals();
  });

  describe("1. useStudentSocraticTutor 流式中止、序号/会话归属校验与防串流", () => {
    it("流式输出期间切换会话会立即中止旧请求、恢复 ready，且旧流延迟回调与报错不污染新会话", async () => {
      const sessA = makeSession({ id: "sess-a", title: "数学 · 会话A", subject: "数学" });
      const sessB = makeSession({ id: "sess-b", title: "物理 · 会话B", subject: "物理" });
      mockListTutorSessions.mockResolvedValue({ sessions: [sessA, sessB] });
      mockFetchTutorSessionDetail.mockImplementation(async (sessionId: string) => ({
        session: sessionId === "sess-a" ? sessA : sessB,
        messages:
          sessionId === "sess-a"
            ? []
            : [makeMessage({ id: "msg-b-1", sessionId: "sess-b", content: "会话B原有消息" })],
        scaffoldStage: (sessionId === "sess-a" ? "understand" : "plan") as TutorScaffoldStage,
      }));

      let capturedSignal: AbortSignal | undefined;
      let capturedOnDelta: ((delta: string) => void) | undefined;
      let resolveOldStream: ((val: unknown) => void) | undefined;
      mockStreamTutorMessage.mockImplementationOnce(
        (_sessionId: string, _payload: unknown, opts: { signal?: AbortSignal; onDelta?: (d: string) => void }) => {
          capturedSignal = opts.signal;
          capturedOnDelta = opts.onDelta;
          return new Promise((resolve) => {
            resolveOldStream = resolve;
          });
        },
      );

      const onRestoreDraft = vi.fn();
      let latestHook!: ReturnType<typeof useStudentSocraticTutor>;
      function Harness() {
        latestHook = useStudentSocraticTutor({ enabled: true, onRestoreDraft });
        return null;
      }

      await act(async () => {
        root = createRoot(container as unknown as Element);
        root.render(createElement(Harness));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(latestHook.activeSession?.id).toBe("sess-a");

      // 发起会话A流式请求
      let sendPromise!: Promise<void>;
      await act(async () => {
        sendPromise = latestHook.handleSend("会话A的问题");
        await Promise.resolve();
      });

      expect(latestHook.status).toBe("streaming");
      expect(capturedSignal?.aborted).toBe(false);

      // 流式输出中途切换至会话B
      await act(async () => {
        await latestHook.handleSelectSession(sessB);
      });

      expect(capturedSignal?.aborted).toBe(true);
      expect(latestHook.status).toBe("ready");
      expect(latestHook.activeSession?.id).toBe("sess-b");
      expect(latestHook.scaffoldStage).toBe("plan");
      expect(latestHook.messages.map((m) => m.content)).toEqual(["会话B原有消息"]);

      // 模拟旧流延迟到达 delta 与最终完成态（携带不同 scaffoldStage）
      await act(async () => {
        capturedOnDelta?.("旧流串入文本");
        resolveOldStream?.({
          userMessage: makeMessage({ id: "u-old", sessionId: "sess-a", role: "user", content: "会话A的问题" }),
          assistantMessage: makeMessage({ id: "a-old", sessionId: "sess-a", content: "旧流最终内容" }),
          scaffoldStage: "verify",
        });
        await sendPromise;
      });

      expect(latestHook.activeSession?.id).toBe("sess-b");
      expect(latestHook.scaffoldStage).toBe("plan");
      expect(latestHook.messages.map((m) => m.content)).toEqual(["会话B原有消息"]);
      expect(onRestoreDraft).not.toHaveBeenCalled();
    });

    it("流式输出期间新建会话、删除活跃会话及应用新上下文均会中止旧流、重置 ready 且屏蔽旧流错误回滚", async () => {
      const sessA = makeSession({ id: "sess-a", title: "数学 · 会话A" });
      const sessNew = makeSession({ id: "sess-new", title: "数学 · 新会话" });
      mockListTutorSessions.mockResolvedValue({ sessions: [sessA] });
      mockFetchTutorSessionDetail.mockResolvedValue({
        session: sessA,
        messages: [],
        scaffoldStage: "understand",
      });
      mockCreateTutorSession.mockResolvedValue({
        session: sessNew,
        messages: [],
        scaffoldStage: "understand",
      });
      mockDeleteTutorSession.mockResolvedValue({ deleted: true });

      const onRestoreDraft = vi.fn();
      let latestHook!: ReturnType<typeof useStudentSocraticTutor>;
      function Harness() {
        latestHook = useStudentSocraticTutor({ enabled: true, onRestoreDraft });
        return null;
      }

      await act(async () => {
        root = createRoot(container as unknown as Element);
        root.render(createElement(Harness));
        await Promise.resolve();
        await Promise.resolve();
      });

      // 场景 1: handleCreateSession 中止旧流
      let signal1: AbortSignal | undefined;
      let reject1: ((err: Error) => void) | undefined;
      mockStreamTutorMessage.mockImplementationOnce((_sid: string, _p: unknown, opts: { signal?: AbortSignal }) => {
        signal1 = opts.signal;
        return new Promise((_res, rej) => {
          reject1 = rej;
        });
      });

      let p1!: Promise<void>;
      await act(async () => {
        p1 = latestHook.handleSend("旧流1");
        await Promise.resolve();
      });
      expect(latestHook.status).toBe("streaming");

      await act(async () => {
        await latestHook.handleCreateSession();
      });
      expect(signal1?.aborted).toBe(true);
      expect(latestHook.status).toBe("ready");
      expect(latestHook.activeSession?.id).toBe("sess-new");

      await act(async () => {
        reject1?.(new Error("network failed late"));
        await p1;
      });
      expect(latestHook.status).toBe("ready");
      expect(latestHook.lastStreamError).toBeNull();
      expect(onRestoreDraft).not.toHaveBeenCalled();

      // 场景 2: handleDeleteSession 删除活跃会话中止旧流
      let signal2: AbortSignal | undefined;
      let reject2: ((err: Error) => void) | undefined;
      mockStreamTutorMessage.mockImplementationOnce((_sid: string, _p: unknown, opts: { signal?: AbortSignal }) => {
        signal2 = opts.signal;
        return new Promise((_res, rej) => {
          reject2 = rej;
        });
      });

      let p2!: Promise<void>;
      await act(async () => {
        p2 = latestHook.handleSend("旧流2");
        await Promise.resolve();
      });
      expect(latestHook.status).toBe("streaming");

      await act(async () => {
        await latestHook.handleDeleteSession("sess-new");
      });
      expect(signal2?.aborted).toBe(true);
      expect(latestHook.status).toBe("ready");
      expect(latestHook.activeSession).toBeNull();

      await act(async () => {
        reject2?.(new Error("late delete error"));
        await p2;
      });
      expect(latestHook.status).toBe("ready");
      expect(onRestoreDraft).not.toHaveBeenCalled();

      // 场景 3: applyLaunchContext 中止旧流
      let signal3: AbortSignal | undefined;
      mockCreateTutorSession.mockResolvedValueOnce({
        session: makeSession({ id: "sess-c", subject: "数学" }),
        messages: [],
        scaffoldStage: "understand",
      });
      mockStreamTutorMessage.mockImplementationOnce((_sid: string, _p: unknown, opts: { signal?: AbortSignal }) => {
        signal3 = opts.signal;
        return new Promise(() => {});
      });

      await act(async () => {
        void latestHook.handleSend("旧流3");
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(latestHook.status).toBe("streaming");

      await act(async () => {
        latestHook.applyLaunchContext({
          subject: "物理",
          knowledgePoint: "牛顿第二定律",
          sourceLabel: "物理教材",
          excerpt: "F = ma",
        });
      });
      expect(signal3?.aborted).toBe(true);
      expect(latestHook.status).toBe("ready");
      expect(latestHook.subject).toBe("物理");
      expect(latestHook.knowledgePoint).toBe("牛顿第二定律");
      expect(latestHook.contextExcerpt).toBe("F = ma");
    });
  });

  describe("2. 同渲染周期 autoSend 显式上下文快照透传与条件清空摘录", () => {
    it("applyLaunchContext 与 handleSend(overrideContext) 同步调用时完整透传 subject、knowledgePoint 与 excerpt", async () => {
      mockListTutorSessions.mockResolvedValue({ sessions: [] });
      const createdSess = makeSession({
        id: "sess-physics",
        title: "物理 · 欧姆定律",
        subject: "物理",
        knowledgePoint: "欧姆定律",
      });
      mockCreateTutorSession.mockResolvedValueOnce({
        session: createdSess,
        messages: [],
        scaffoldStage: "understand",
      });
      mockStreamTutorMessage.mockResolvedValueOnce({
        userMessage: makeMessage({ id: "u-1", sessionId: "sess-physics", role: "user", content: "请引导我" }),
        assistantMessage: makeMessage({ id: "a-1", sessionId: "sess-physics", content: "先看电压与电阻关系" }),
        scaffoldStage: "understand",
      });

      let latestHook!: ReturnType<typeof useStudentSocraticTutor>;
      function Harness() {
        latestHook = useStudentSocraticTutor({ enabled: true });
        return null;
      }

      await act(async () => {
        root = createRoot(container as unknown as Element);
        root.render(createElement(Harness));
        await Promise.resolve();
      });

      // 默认闭包状态为数学 / 空知识点 / null 摘录
      expect(latestHook.subject).toBe("数学");
      expect(latestHook.knowledgePoint).toBe("");

      const launchCtx = {
        subject: "物理",
        knowledgePoint: "欧姆定律",
        sourceLabel: "物理错题本",
        excerpt: "电源电压 6V，串联电阻 3Ω",
        pageContext: "电学基础第 2 节",
      };

      // 模拟 GlobalPersonalAssistant 同渲染周期先 applyLaunchContext 再立即 handleSend(..., launchCtx)
      await act(async () => {
        latestHook.applyLaunchContext(launchCtx);
        await latestHook.handleSend("请引导我分析电流大小", false, [], launchCtx);
      });

      expect(mockCreateTutorSession).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: "物理",
          knowledgePoint: "欧姆定律",
          title: "物理 · 欧姆定律",
        }),
      );
      expect(mockStreamTutorMessage).toHaveBeenCalledWith(
        "sess-physics",
        expect.objectContaining({
          content: expect.stringContaining("选中摘录：「电源电压 6V，串联电阻 3Ω」"),
        }),
        expect.anything(),
      );
      // 发送后因当前摘录与本次消费快照一致，摘录被清空
      expect(latestHook.contextExcerpt).toBeNull();
    });
  });

  describe("3. 桌面宽屏专注模式 dialog 语义、app-shell-main inert 隔离与焦点陷阱", () => {
    it("打开态统一输出居中宽屏专注工作区 role='dialog'、aria-modal='true'，收起态关闭模态语义", () => {
      const expandedHtml = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(SandboxProvider, {
            isSandbox: true,
            onUpgradeToAuth: () => {},
            children: createElement(GlobalPersonalAssistant, {
              open: true,
              onClose: () => {},
              role: "student",
              sectionLabel: "今日学习",
            }),
          }),
        }),
      );
      expect(expandedHtml).toContain('data-layout-mode="workspace"');
      expect(expandedHtml).toContain('role="dialog"');
      expect(expandedHtml).toContain('aria-modal="true"');
      expect(expandedHtml).toContain('aria-label="全局个人 AI 助手宽屏专注工作区"');
      expect(expandedHtml).not.toContain("<aside");

      const closedHtml = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(SandboxProvider, {
            isSandbox: true,
            onUpgradeToAuth: () => {},
            children: createElement(GlobalPersonalAssistant, {
              open: false,
              onClose: () => {},
              role: "student",
              sectionLabel: "今日学习",
            }),
          }),
        }),
      );
      expect(closedHtml).toContain('data-layout-mode="workspace"');
      expect(closedHtml).toContain('data-state="closed"');
      expect(closedHtml).not.toContain('role="dialog"');
      expect(closedHtml).not.toContain('aria-modal="true"');
    });

    it("GlobalAssistantContext 同步 workspaceExpanded 状态，AppShell 为 app-shell-main 绑定 inert 与 aria-hidden", async () => {
      let actions!: ReturnType<typeof useGlobalAssistantActions>;
      let expandedFlag = false;

      function Probe() {
        actions = useGlobalAssistantActions();
        expandedFlag = useGlobalAssistantWorkspaceExpanded();
        return null;
      }

      await act(async () => {
        root = createRoot(container as unknown as Element);
        root.render(
          createElement(GlobalAssistantProvider, {
            role: "student",
            activeTab: "overview",
            sectionLabel: "今日学习",
            children: createElement(Probe),
          }),
        );
      });

      expect(expandedFlag).toBe(false);

      await act(async () => {
        actions.setOpen(true);
        actions.setWorkspaceExpanded(true);
      });
      expect(expandedFlag).toBe(true);

      await act(async () => {
        actions.setOpen(false);
      });
      expect(expandedFlag).toBe(false);

      const appShellSrc = readClient("features/shell/AppShell.tsx");
      expect(appShellSrc).toContain("useGlobalAssistantWorkspaceExpanded");
      expect(appShellSrc).toContain('data-testid="app-shell-main"');
      expect(appShellSrc).toContain("inert={isAssistantWorkspaceExpanded}");
      expect(appShellSrc).toContain("aria-hidden={isAssistantWorkspaceExpanded || undefined}");
    });

    it("resolveFocusTrapNextElement 在容器首尾严格循环 Tab / Shift+Tab 并将外部焦点拉回", () => {
      const btn1 = {} as HTMLElement;
      const btn2 = {} as HTMLElement;
      const btn3 = {} as HTMLElement;
      const outside = {} as HTMLElement;
      const focusables = [btn1, btn2, btn3];

      // 末尾按 Tab -> 回到首个
      expect(resolveFocusTrapNextElement(focusables, btn3, false)).toBe(btn1);
      // 首个按 Shift+Tab -> 回到末尾
      expect(resolveFocusTrapNextElement(focusables, btn1, true)).toBe(btn3);
      // 中间元素正常交由浏览器默认 Tab 顺序
      expect(resolveFocusTrapNextElement(focusables, btn2, false)).toBeNull();
      expect(resolveFocusTrapNextElement(focusables, btn2, true)).toBeNull();
      // 焦点在容器外部 -> 拉回首/尾
      expect(resolveFocusTrapNextElement(focusables, outside, false)).toBe(btn1);
      expect(resolveFocusTrapNextElement(focusables, outside, true)).toBe(btn3);
    });
  });

  describe("4. student-assistant-mode-bar ARIA tablist 结构、方向键导航与 tabpanel 关联", () => {
    it("role='tablist' 仅直接包裹两个 role='tab' 按钮，新开一页在 tablist 之外，且具备 id/aria-controls/tabIndex/tabpanel", () => {
      const socraticHtml = renderToStaticMarkup(
        createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(GlobalPersonalAssistant, {
            open: true,
            onClose: () => {},
            role: "student",
            initialMode: "socratic",
            sectionLabel: "今日学习",
            usePersistentAgent: false,
          }),
        }),
      );

      // 外层 student-assistant-mode-bar 不再承载 role="tablist"
      expect(socraticHtml).not.toMatch(/role="tablist"[^>]*data-testid="student-assistant-mode-bar"/);
      expect(socraticHtml).not.toMatch(/data-testid="student-assistant-mode-bar"[^>]*role="tablist"/);

      // 提取内层 role="tablist" 片段，确认仅含两个 role="tab"，不含 tutor-new-session-btn
      const tablistMatch = socraticHtml.match(
        /<div role="tablist" aria-label="学生端 AI 伴学模式切换"[^>]*>([\s\S]*?)<\/div>/,
      );
      expect(tablistMatch).not.toBeNull();
      const tablistInner = tablistMatch![1];
      const tabRoleCount = (tablistInner.match(/role="tab"/g) ?? []).length;
      expect(tabRoleCount).toBe(2);
      expect(tablistInner).toContain('id="assistant-mode-tab-general"');
      expect(tablistInner).toContain('id="assistant-mode-tab-socratic"');
      expect(tablistInner).toContain('aria-controls="assistant-mode-panel-general"');
      expect(tablistInner).toContain('aria-controls="assistant-mode-panel-socratic"');
      expect(tablistInner).toContain('tabindex="-1"');
      expect(tablistInner).toContain('tabindex="0"');
      expect(tablistInner).not.toContain("tutor-new-session-btn");

      // 新开一页按钮仍在 mode-bar 内，但在 tablist 外
      expect(socraticHtml).toContain('data-testid="tutor-new-session-btn"');

      // 对应 tabpanel 与 aria-labelledby 关联
      expect(socraticHtml).toContain('role="tabpanel"');
      expect(socraticHtml).toContain('id="assistant-mode-panel-socratic"');
      expect(socraticHtml).toContain('aria-labelledby="assistant-mode-tab-socratic"');
    });

    it("resolveStudentModeTabKeyAction 支持 ArrowLeft / ArrowRight / Home / End 键盘切换", () => {
      expect(resolveStudentModeTabKeyAction("general", "ArrowRight")).toBe("socratic");
      expect(resolveStudentModeTabKeyAction("socratic", "ArrowRight")).toBe("general");
      expect(resolveStudentModeTabKeyAction("general", "ArrowLeft")).toBe("socratic");
      expect(resolveStudentModeTabKeyAction("socratic", "ArrowLeft")).toBe("general");
      expect(resolveStudentModeTabKeyAction("socratic", "Home")).toBe("general");
      expect(resolveStudentModeTabKeyAction("general", "End")).toBe("socratic");
      expect(resolveStudentModeTabKeyAction("general", "Enter")).toBeNull();
    });
  });

  describe("5. 5 处助手加载与语音动画补齐 motion-reduce:animate-none", () => {
    it("AgentCardRegistry、GlobalPersonalAssistant 与 InlineTextAssistTrigger 全部 animate-spin/pulse 具备 motion-reduce:animate-none", () => {
      const targetFiles = [
        "features/agent/AgentCardRegistry.tsx",
        "features/agent/GlobalPersonalAssistant.tsx",
        "features/agent/InlineTextAssistTrigger.tsx",
      ];

      for (const relPath of targetFiles) {
        const lines = readClient(relPath).split("\n");
        const violations: string[] = [];
        lines.forEach((line, idx) => {
          if (/\banimate-(?:spin|pulse)\b/.test(line) && !line.includes("motion-reduce:animate-none")) {
            violations.push(`${relPath}:${idx + 1}: ${line.trim()}`);
          }
        });
        expect(violations, `${relPath} 不应存在遗漏 motion-reduce:animate-none 的动画元素`).toEqual([]);
      }
    });
  });

  describe("6. MessageScrollerButton 右下角默认定位与助手消息列表 pb-12 底部避让", () => {
    it("MessageScrollerButton 默认采用右下角定位且移除居中位移，GlobalPersonalAssistant 两处列表均预留 pb-12", () => {
      const scrollerSrc = readClient("components/ui/message-scroller.tsx");
      expect(scrollerSrc).toContain("end-3");
      expect(scrollerSrc).toContain("data-[direction=end]:bottom-3");
      expect(scrollerSrc).toContain("data-[direction=start]:top-3");
      expect(scrollerSrc).not.toContain("inset-s-1/2");
      expect(scrollerSrc).not.toContain("-translate-x-1/2");
      expect(scrollerSrc).not.toContain("rtl:translate-x-1/2");

      const assistantSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
      const pb12Matches = assistantSrc.match(/className="flex flex-col gap-3 p-0 pb-12"/g) ?? [];
      expect(pb12Matches).toHaveLength(2);
      expect(assistantSrc).not.toContain('className="flex flex-col gap-3 p-0"');
    });
  });
});
