import { act, createElement, Profiler, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TutorMessageItem, TutorSessionItem } from "@shared/types";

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
  mockReactMarkdownSpy,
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
  mockReactMarkdownSpy: vi.fn(),
}));

vi.mock("@/api", () => ({
  listTutorSessions: mockListTutorSessions,
  fetchTutorSessionDetail: mockFetchTutorSessionDetail,
  createTutorSession: mockCreateTutorSession,
  deleteTutorSession: mockDeleteTutorSession,
  streamTutorMessage: mockStreamTutorMessage,
  createStudentMistake: mockCreateStudentMistake,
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

vi.mock("react-markdown", async () => {
  const actual = await vi.importActual<{ default: (props: Record<string, unknown>) => ReactNode }>(
    "react-markdown",
  );
  return {
    ...actual,
    default: (props: Record<string, unknown>) => {
      mockReactMarkdownSpy(props.children);
      return actual.default(props);
    },
  };
});

import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
import { RichMarkdownMathCore } from "@/components/ui/rich-markdown-math-core";
import { MessageScrollerProvider } from "@/components/ui/message-scroller";
import { SocraticMessageItem } from "@/features/agent/GlobalPersonalAssistant";
import { useStudentSocraticTutor } from "@/features/agent/useStudentSocraticTutor";
import * as socraticTutorUtils from "@/features/student/socraticTutorUtils";

type Listener = (event: Record<string, unknown>) => void;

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
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
      ? this.parentNode.childNodes[idx + 1]
      : null;
  }

  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore(newNode: MiniNode, refNode: MiniNode | null): MiniNode {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    const idx = this.childNodes.indexOf(refNode);
    newNode.parentNode = this;
    if (idx === -1) this.childNodes.push(newNode);
    else this.childNodes.splice(idx, 0, newNode);
    return newNode;
  }

  removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
}

class MiniText extends MiniNode {
  private _text: string;
  constructor(text: string, ownerDocument: MiniDocument) {
    super(3, ownerDocument);
    this._text = text;
  }
  get nodeValue(): string {
    return this._text;
  }
  set nodeValue(val: string) {
    this._text = String(val ?? "");
  }
  get textContent(): string {
    return this._text;
  }
  set textContent(val: string) {
    this._text = String(val ?? "");
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  nodeName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, unknown> = {
    setProperty: () => {},
    removeProperty: () => {},
  };
  value = "";
  private listeners = new Map<string, Set<Listener>>();

  constructor(tag: string, ownerDocument: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ownerDocument);
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.namespaceURI = ns;
  }

  get textContent(): string {
    return this.childNodes
      .map((c) => (c instanceof MiniText || c instanceof MiniElement ? c.textContent : ""))
      .join("");
  }

  set textContent(val: string) {
    this.childNodes = [];
    if (val) this.appendChild(new MiniText(String(val), this.ownerDocument));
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

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(event: Record<string, unknown>): boolean {
    const type = String(event.type ?? "");
    const set = this.listeners.get(type);
    if (set) {
      for (const fn of Array.from(set)) {
        fn(event);
      }
    }
    return true;
  }

  findByAttr(attr: string, value: string): MiniElement | null {
    if (this.getAttribute(attr) === value) return this;
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        const found = child.findByAttr(attr, value);
        if (found) return found;
      }
    }
    return null;
  }

  closest(): MiniElement | null {
    return null;
  }

  contains(other: MiniNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  getBoundingClientRect() {
    return { width: 320, height: 48, top: 0, left: 0, right: 320, bottom: 48, x: 0, y: 0 };
  }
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
  getElementById(id: string): MiniElement | null {
    return this.documentElement.findByAttr("id", id);
  }
}

function makeSession(overrides: Partial<TutorSessionItem> = {}): TutorSessionItem {
  return {
    id: overrides.id ?? "sess-math-1",
    studentUserId: overrides.studentUserId ?? "stu-1",
    title: overrides.title ?? "数学 · 二次函数最值",
    subject: overrides.subject ?? "数学",
    classId: overrides.classId ?? null,
    assignmentId: overrides.assignmentId ?? null,
    mistakeId: overrides.mistakeId ?? null,
    knowledgePoint: overrides.knowledgePoint ?? "二次函数顶点式",
    locale: overrides.locale ?? "zh-CN",
    aiProvider: overrides.aiProvider ?? null,
    aiModel: overrides.aiModel ?? null,
    messageCount: overrides.messageCount ?? 0,
    createdAt: overrides.createdAt ?? "2026-12-28T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-28T00:00:00.000Z",
    ...overrides,
  };
}

function makeMessage(overrides: Partial<TutorMessageItem> = {}): TutorMessageItem {
  return {
    id: overrides.id ?? "msg-1",
    sessionId: overrides.sessionId ?? "sess-math-1",
    role: overrides.role ?? "assistant",
    content: overrides.content ?? "请先尝试配方：$y = a(x - h)^2 + k$",
    hintLevel: overrides.hintLevel ?? 0,
    aiProvider: null,
    aiModel: null,
    createdAt: overrides.createdAt ?? "2026-12-28T00:00:00.000Z",
    ...overrides,
  };
}

describe("苏格拉底流式帧合批器（RAF batching）与导学消息/公式渲染组件记忆化", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;
  let rafQueue: Map<number, FrameRequestCallback>;
  let nextRafId: number;
  let canceledRafIds: number[];

  const flushRafFrame = () => {
    const entries = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of entries) {
      cb(performance.now());
    }
  };

  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;

    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);

    rafQueue = new Map<number, FrameRequestCallback>();
    nextRafId = 1;
    canceledRafIds = [];

    const mockRaf = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    const mockCancelRaf = vi.fn((id: number) => {
      canceledRafIds.push(id);
      rafQueue.delete(id);
    });

    class MiniIFrameElement extends MiniElement {}
    class MiniSVGElement extends MiniElement {}

    const win = {
      document: doc,
      navigator: { userAgent: "node" },
      HTMLElement: MiniElement,
      HTMLIFrameElement: MiniIFrameElement,
      SVGElement: MiniSVGElement,
      Node: MiniNode,
      Element: MiniElement,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      getComputedStyle: () => ({ direction: "ltr", getPropertyValue: () => "" }),
      speechSynthesis: { speak: vi.fn(), cancel: vi.fn(), getVoices: () => [] },
      SpeechSynthesisUtterance: class SpeechSynthesisUtterance {
        text: string;
        constructor(text: string) {
          this.text = text;
        }
      },
      requestAnimationFrame: mockRaf,
      cancelAnimationFrame: mockCancelRaf,
    };
    doc.defaultView = win;

    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
    vi.stubGlobal("HTMLElement", MiniElement);
    vi.stubGlobal("Element", MiniElement);
    vi.stubGlobal("Node", MiniNode);
    vi.stubGlobal("HTMLIFrameElement", MiniIFrameElement);
    vi.stubGlobal("SVGElement", MiniSVGElement);
    vi.stubGlobal("speechSynthesis", win.speechSynthesis);
    vi.stubGlobal("SpeechSynthesisUtterance", win.SpeechSynthesisUtterance);
    vi.stubGlobal("requestAnimationFrame", mockRaf);
    vi.stubGlobal("cancelAnimationFrame", mockCancelRaf);

    root = createRoot(container as unknown as HTMLElement);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    vi.unstubAllGlobals();
  });

  describe("1. useStudentSocraticTutor：帧合批提交与流结束无截断刷出", () => {
    it("同一动画帧内连续触发多次 onDelta 仅合并为 1 次状态提交，流结束立即 flush 尾部文本不丢字", async () => {
      const session = makeSession();
      mockListTutorSessions.mockResolvedValue({ sessions: [session] });
      mockFetchTutorSessionDetail.mockResolvedValue({
        session,
        messages: [makeMessage({ id: "hist-1", content: "历史引导：$x^2 - 4x + 3 = 0$" })],
        scaffoldStage: "understand",
      });

      let resolveStream!: (val: unknown) => void;
      let capturedOnDelta: ((delta: string) => void) | undefined;
      mockStreamTutorMessage.mockImplementationOnce(
        (
          _sessionId: string,
          _payload: unknown,
          opts: { onDelta?: (delta: string) => void },
        ) => {
          capturedOnDelta = opts.onDelta;
          return new Promise((resolve) => {
            resolveStream = resolve;
          });
        },
      );

      const hookRef: { current: ReturnType<typeof useStudentSocraticTutor> | null } = {
        current: null,
      };
      let renderCount = 0;

      function Harness() {
        renderCount += 1;
        const socratic = useStudentSocraticTutor({ enabled: true, examLocked: false });
        hookRef.current = socratic;
        return createElement(
          "div",
          null,
          socratic.messages.map((m) => createElement("p", { key: m.id }, m.content)),
        );
      }

      await act(async () => {
        root?.render(createElement(Harness));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(hookRef.current?.messages).toHaveLength(1);

      let sendPromise!: Promise<void>;
      await act(async () => {
        sendPromise = hookRef.current!.handleSend("如何配方？", false);
        await Promise.resolve();
      });

      expect(hookRef.current?.status).toBe("streaming");
      expect(hookRef.current?.messages).toHaveLength(3);
      const rendersBeforeDeltas = renderCount;

      // 同一动画帧内连续推送 10 个 SSE 增量片段
      await act(async () => {
        for (let i = 1; i <= 10; i += 1) {
          capturedOnDelta?.(`片段${i}-`);
        }
      });

      // 未触发动画帧前不应提交 setMessages
      expect(renderCount).toBe(rendersBeforeDeltas);
      expect(rafQueue.size).toBe(1);
      expect(hookRef.current?.messages[2]?.content).toBe("");

      // 触发一次动画帧，10 个片段合并为 1 次 React 提交
      await act(async () => {
        flushRafFrame();
      });

      expect(renderCount).toBe(rendersBeforeDeltas + 1);
      expect(hookRef.current?.messages[2]?.content).toBe(
        "片段1-片段2-片段3-片段4-片段5-片段6-片段7-片段8-片段9-片段10-",
      );

      // 流结束前再次推送尾部未刷新的帧缓冲，且后端不返回替换 assistantMessage，验证 flush 保留完整尾部文本
      await act(async () => {
        capturedOnDelta?.("尾部结论：$x=1$ 或 $x=3$");
        expect(rafQueue.size).toBe(1);
        resolveStream({ scaffoldStage: "verify" });
        await sendPromise;
      });

      expect(rafQueue.size).toBe(0);
      expect(hookRef.current?.status).toBe("ready");
      expect(hookRef.current?.scaffoldStage).toBe("verify");
      expect(hookRef.current?.messages[2]?.content).toBe(
        "片段1-片段2-片段3-片段4-片段5-片段6-片段7-片段8-片段9-片段10-尾部结论：$x=1$ 或 $x=3$",
      );
    });
  });

  describe("2. 帧合批器完整生命周期清理（停止、回滚、切会话、新建/删除、卸载）", () => {
    it("handleStop 立即取消待刷新帧缓冲，停止后不会继续向旧消息追加文本", async () => {
      const session = makeSession();
      mockListTutorSessions.mockResolvedValue({ sessions: [session] });
      mockFetchTutorSessionDetail.mockResolvedValue({
        session,
        messages: [],
        scaffoldStage: "understand",
      });

      let capturedOnDelta: ((delta: string) => void) | undefined;
      let capturedSignal: AbortSignal | undefined;
      mockStreamTutorMessage.mockImplementationOnce(
        (
          _sessionId: string,
          _payload: unknown,
          opts: { signal?: AbortSignal; onDelta?: (delta: string) => void },
        ) => {
          capturedOnDelta = opts.onDelta;
          capturedSignal = opts.signal;
          return new Promise((_resolve, reject) => {
            opts.signal?.addEventListener("abort", () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
        },
      );

      const hookRef: { current: ReturnType<typeof useStudentSocraticTutor> | null } = {
        current: null,
      };
      function Harness() {
        hookRef.current = useStudentSocraticTutor({ enabled: true, examLocked: false });
        return createElement("div");
      }

      await act(async () => {
        root?.render(createElement(Harness));
        await Promise.resolve();
        await Promise.resolve();
      });

      let sendPromise!: Promise<void>;
      await act(async () => {
        sendPromise = hookRef.current!.handleSend("推导求根公式", false);
        await Promise.resolve();
      });

      // 第一帧正常提交
      await act(async () => {
        capturedOnDelta?.("第一步：移项。");
        flushRafFrame();
      });
      expect(hookRef.current?.messages[1]?.content).toBe("第一步：移项。");

      // 第二帧尚未刷出时点击停止
      await act(async () => {
        capturedOnDelta?.("未提交的残留增量");
        expect(rafQueue.size).toBe(1);
        hookRef.current?.handleStop();
        await sendPromise;
      });

      expect(capturedSignal?.aborted).toBe(true);
      expect(rafQueue.size).toBe(0);
      expect(canceledRafIds.length).toBeGreaterThan(0);

      // 即使后续再刷 RAF，也不会把残留文本追加到旧消息
      await act(async () => {
        flushRafFrame();
      });
      expect(hookRef.current?.messages[1]?.content).toBe("第一步：移项。");
    });

    it("切换会话与卸载组件时立即 cancel 待刷新帧缓冲，零串会话残留与告警", async () => {
      const sess1 = makeSession({ id: "sess-1", title: "数学会话 1" });
      const sess2 = makeSession({ id: "sess-2", title: "物理会话 2", subject: "物理" });
      mockListTutorSessions.mockResolvedValue({ sessions: [sess1, sess2] });
      mockFetchTutorSessionDetail.mockImplementation(async (id: string) => ({
        session: id === "sess-1" ? sess1 : sess2,
        messages:
          id === "sess-1"
            ? []
            : [makeMessage({ id: "phys-1", sessionId: "sess-2", content: "欧姆定律 $I = U/R$" })],
        scaffoldStage: "understand",
      }));

      let capturedOnDelta: ((delta: string) => void) | undefined;
      let capturedSignal: AbortSignal | undefined;
      mockStreamTutorMessage.mockImplementation(
        (
          _sessionId: string,
          _payload: unknown,
          opts: { signal?: AbortSignal; onDelta?: (delta: string) => void },
        ) => {
          capturedOnDelta = opts.onDelta;
          capturedSignal = opts.signal;
          return new Promise(() => {});
        },
      );

      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const hookRef: { current: ReturnType<typeof useStudentSocraticTutor> | null } = {
        current: null,
      };
      function Harness() {
        hookRef.current = useStudentSocraticTutor({ enabled: true, examLocked: false });
        return createElement("div");
      }

      await act(async () => {
        root?.render(createElement(Harness));
        await Promise.resolve();
        await Promise.resolve();
      });

      // 在会话 1 开始流式并写入待刷新缓冲
      await act(async () => {
        void hookRef.current!.handleSend("问题 1", false);
        await Promise.resolve();
        capturedOnDelta?.("来自会话1的残留片段");
      });
      expect(rafQueue.size).toBe(1);

      // 切换至会话 2，验证帧合批器立即 cancel 且不会污染会话 2
      await act(async () => {
        await hookRef.current!.handleSelectSession(sess2);
      });
      expect(rafQueue.size).toBe(0);
      expect(hookRef.current?.messages).toHaveLength(1);
      expect(hookRef.current?.messages[0]?.content).toBe("欧姆定律 $I = U/R$");

      // 再触发一次新流并推入缓冲，随后直接卸载组件
      await act(async () => {
        void hookRef.current!.handleSend("问题 2", false);
        await Promise.resolve();
        capturedOnDelta?.("卸载前缓冲片段");
      });
      expect(rafQueue.size).toBe(1);

      await act(async () => {
        root?.unmount();
        root = null;
      });

      expect(rafQueue.size).toBe(0);
      expect(capturedSignal?.aborted).toBe(true);
      expect(errorSpy).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    });
  });

  describe("3. React.Profiler 渲染隔离：多轮含公式导学流式输出与收藏笔记零冗余重渲染", () => {
    it("12 轮含复杂 LaTeX 公式历史消息在尾部流式输出 20 次增量期间渲染次数均为 0", async () => {
      const historyMessages: TutorMessageItem[] = [];
      for (let i = 1; i <= 12; i += 1) {
        historyMessages.push(
          makeMessage({
            id: `u-${i}`,
            role: "user",
            content: `第 ${i} 轮追问：如何求导 $f(x) = x^{${i}} + \\frac{1}{x}$？`,
          }),
          makeMessage({
            id: `a-${i}`,
            role: "assistant",
            content: `第 ${i} 轮启发：请先回顾幂函数求导法则 $$(x^n)' = n x^{n-1}$$ 并思考第 ${i} 项。`,
          }),
        );
      }

      const tailId = "temp-a-stream";
      const stripSpy = vi.spyOn(socraticTutorUtils, "stripStreamingSubjectToolDirective");
      const onPreviewImage = vi.fn();
      const onFollowUp = vi.fn();
      const onSaveNote = vi.fn();

      let pushTailDelta!: (delta: string) => void;
      let finishStream!: () => void;
      let markSaved!: (id: string) => void;

      function MultiTurnHarness() {
        const [messages, setMessages] = useState<TutorMessageItem[]>([
          ...historyMessages,
          makeMessage({ id: tailId, role: "assistant", content: "初始推导" }),
        ]);
        const [streaming, setStreaming] = useState(true);
        const [savedNotes, setSavedNotes] = useState<Record<string, boolean>>({});

        pushTailDelta = (delta: string) => {
          setMessages((prev) =>
            prev.map((m) => (m.id === tailId ? { ...m, content: m.content + delta } : m)),
          );
        };
        finishStream = () => setStreaming(false);
        markSaved = (id: string) => setSavedNotes((prev) => ({ ...prev, [id]: true }));

        const lastMsg = messages[messages.length - 1];
        const streamingTailId = streaming && lastMsg?.role === "assistant" ? lastMsg.id : null;

        return createElement(
          MessageScrollerProvider,
          null,
          createElement(
            Profiler,
            {
              id: "socratic-list",
              onRender: () => {},
            },
            messages.map((msg) =>
              createElement(SocraticMessageItem, {
                key: msg.id,
                message: msg,
                isStreaming: streamingTailId !== null && msg.id === streamingTailId,
                isSaved: Boolean(savedNotes[msg.id]),
                onPreviewImage,
                onFollowUp,
                onSaveNote,
              }),
            ),
          ),
        );
      }

      // 确认 SocraticMessageItem 已被 React.memo 包裹
      expect((SocraticMessageItem as unknown as { $$typeof?: symbol }).$$typeof).toBe(
        Symbol.for("react.memo"),
      );

      await act(async () => {
        root?.render(createElement(MultiTurnHarness));
        await Promise.resolve();
      });

      // 初始挂载：12 条历史助手消息 + 1 条尾部流式助手消息 = 13 次 stripStreamingSubjectToolDirective 调用
      expect(stripSpy).toHaveBeenCalledTimes(13);
      // 流式输出期间尾部消息隐藏朗读按钮
      expect(container.findByAttr("data-testid", `tutor-read-aloud-${tailId}`)).toBeNull();

      stripSpy.mockClear();
      mockReactMarkdownSpy.mockClear();

      // 连续 20 次尾部流式更新
      for (let step = 1; step <= 20; step += 1) {
        await act(async () => {
          pushTailDelta(` 步骤${step}: $x_{${step}}$`);
        });
      }

      // 20 次流式更新仅触发尾部消息渲染 20 次；12 条已完结历史助手消息重渲染次数严格为 0
      expect(stripSpy).toHaveBeenCalledTimes(20);
      for (const call of stripSpy.mock.calls) {
        expect(String(call[0])).toContain("初始推导");
        expect(String(call[0])).not.toContain("第 1 轮启发");
      }
      // ReactMarkdown / KaTeX 仅针对尾部流式消息编译，历史消息公式零重编译
      for (const call of mockReactMarkdownSpy.mock.calls) {
        expect(String(call[0])).toContain("初始推导");
      }

      // 流式结束后尾部消息立即展示朗读按钮，历史消息仍零重渲染
      stripSpy.mockClear();
      await act(async () => {
        finishStream();
      });
      expect(container.findByAttr("data-testid", `tutor-read-aloud-${tailId}`)).not.toBeNull();
      expect(stripSpy).toHaveBeenCalledTimes(1);
      expect(String(stripSpy.mock.calls[0]?.[0])).toContain("初始推导");

      // 收藏第 3 条助手消息笔记后，仅 a-3 重渲染 1 次，其余 11 条历史助手消息零重渲染且不触发公式重编译
      stripSpy.mockClear();
      mockReactMarkdownSpy.mockClear();
      await act(async () => {
        markSaved("a-3");
      });
      expect(stripSpy).toHaveBeenCalledTimes(1);
      expect(String(stripSpy.mock.calls[0]?.[0])).toContain("第 3 轮启发");
      // 由于 a-3 的内容未变，内层 RichMarkdownMath / RichMarkdownMathCore 跳过 KaTeX 重编译
      expect(mockReactMarkdownSpy).toHaveBeenCalledTimes(0);

      stripSpy.mockRestore();
    });

    it("handleSaveInspirationNote 在收藏笔记后保持稳定回调引用", async () => {
      const session = makeSession();
      const targetMsg = makeMessage({ id: "msg-note-1", content: "启发步骤：配方" });
      mockListTutorSessions.mockResolvedValue({ sessions: [session] });
      mockFetchTutorSessionDetail.mockResolvedValue({
        session,
        messages: [targetMsg],
        scaffoldStage: "derive",
      });
      mockCreateStudentMistake.mockResolvedValue({ id: "mistake-1" });

      const hookRef: { current: ReturnType<typeof useStudentSocraticTutor> | null } = {
        current: null,
      };
      function Harness() {
        hookRef.current = useStudentSocraticTutor({ enabled: true, examLocked: false });
        return createElement("div");
      }

      await act(async () => {
        root?.render(createElement(Harness));
        await Promise.resolve();
        await Promise.resolve();
      });

      const initialSaveRef = hookRef.current!.handleSaveInspirationNote;

      await act(async () => {
        await hookRef.current!.handleSaveInspirationNote(targetMsg);
      });

      expect(hookRef.current?.savedNotes["msg-note-1"]).toBe(true);
      expect(hookRef.current?.handleSaveInspirationNote).toBe(initialSaveRef);
    });
  });

  describe("4. RichMarkdownMath 与 RichMarkdownMathCore：React.memo 跳过无关重渲染", () => {
    it("父组件状态更新但公式 props 不变时，RichMarkdownMathCore 与 RichMarkdownMath 零重编译 KaTeX", async () => {
      expect((RichMarkdownMath as unknown as { $$typeof?: symbol }).$$typeof).toBe(
        Symbol.for("react.memo"),
      );
      expect((RichMarkdownMathCore as unknown as { $$typeof?: symbol }).$$typeof).toBe(
        Symbol.for("react.memo"),
      );

      let bumpParentState!: () => void;
      let updateFormula!: (next: string) => void;

      function ParentHarness(): ReactNode {
        const [tick, setTick] = useState(0);
        const [formula, setFormula] = useState("欧姆定律：$I = \\frac{U}{R}$");
        bumpParentState = () => setTick((t) => t + 1);
        updateFormula = (next: string) => setFormula(next);

        return createElement(
          "div",
          { "data-tick": String(tick) },
          createElement(RichMarkdownMathCore, { content: formula }),
          createElement(RichMarkdownMath, { content: formula }),
        );
      }

      await act(async () => {
        root?.render(createElement(ParentHarness));
        await Promise.resolve();
      });

      const initialCalls = mockReactMarkdownSpy.mock.calls.length;
      expect(initialCalls).toBeGreaterThanOrEqual(1);

      mockReactMarkdownSpy.mockClear();

      // 连续触发 5 次父组件无关状态更新，公式内容不变 -> ReactMarkdown / KaTeX 调用次数严格为 0
      for (let i = 0; i < 5; i += 1) {
        await act(async () => {
          bumpParentState();
        });
      }

      expect(mockReactMarkdownSpy).toHaveBeenCalledTimes(0);

      // 真正更新公式内容时才重新编译 KaTeX
      await act(async () => {
        updateFormula("牛顿第二定律：$F = ma$");
      });

      expect(mockReactMarkdownSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      expect(String(mockReactMarkdownSpy.mock.calls[0]?.[0])).toContain("$F = ma$");
    });
  });
});
