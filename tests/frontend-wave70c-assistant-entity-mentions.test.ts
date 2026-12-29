import { act, createContext, createElement, useContext, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentFocusedEntity } from "@shared/types";
import type { GlobalSearchResponse } from "@/lib/search-api";

const {
  mockSearchGlobalEntities,
  mockCreateAgentSessionApi,
  mockCreateAgentRunApi,
  mockStreamAgentRunEventsApi,
  mockCancelAgentRunApi,
  mockToastInfo,
  sandboxState,
  passthrough,
} = vi.hoisted(() => {
  const makePassthrough = (tag = "div") => {
    const Comp = ({
      children,
      ref,
      onClick,
      onChange,
      onSelect,
      onBlur,
      onFocus,
      onKeyDown,
      onMouseDown,
      onSubmit,
      value,
      disabled,
      type,
      placeholder,
      id,
      className,
      ...props
    }: {
      children?: ReactNode;
      ref?: unknown;
      onClick?: (...args: unknown[]) => void;
      onChange?: (...args: unknown[]) => void;
      onSelect?: (...args: unknown[]) => void;
      onBlur?: (...args: unknown[]) => void;
      onFocus?: (...args: unknown[]) => void;
      onKeyDown?: (...args: unknown[]) => void;
      onMouseDown?: (...args: unknown[]) => void;
      onSubmit?: (...args: unknown[]) => void;
      value?: string;
      disabled?: boolean;
      type?: string;
      placeholder?: string;
      id?: string;
      className?: string;
      [key: string]: unknown;
    }) => {
      const domProps: Record<string, unknown> = {};
      if (ref !== undefined) domProps.ref = ref;
      if (id !== undefined) domProps.id = id;
      if (className !== undefined) domProps.className = className;
      if (value !== undefined) domProps.value = value;
      if (disabled !== undefined) domProps.disabled = disabled;
      if (type !== undefined) domProps.type = type;
      if (placeholder !== undefined) domProps.placeholder = placeholder;
      if (onClick) domProps.onClick = onClick;
      if (onChange) domProps.onChange = onChange;
      if (onSelect) domProps.onSelect = onSelect;
      if (onBlur) domProps.onBlur = onBlur;
      if (onFocus) domProps.onFocus = onFocus;
      if (onKeyDown) domProps.onKeyDown = onKeyDown;
      if (onMouseDown) domProps.onMouseDown = onMouseDown;
      if (onSubmit) domProps.onSubmit = onSubmit;
      for (const [k, v] of Object.entries(props)) {
        if (k.startsWith("data-") || k.startsWith("aria-")) {
          domProps[k] = v;
        }
      }
      return createElement(tag, domProps, children);
    };
    return Comp;
  };

  return {
    mockSearchGlobalEntities: vi.fn(),
    mockCreateAgentSessionApi: vi.fn(async () => ({ session: { id: "ses-70c" } })),
    mockCreateAgentRunApi: vi.fn(async (_payload?: unknown) => ({
      run: { id: "run-70c", sessionId: "ses-70c", status: "completed", assistantMessage: "好的" },
    })),
    mockStreamAgentRunEventsApi: vi.fn(async () => {}),
    mockCancelAgentRunApi: vi.fn(async () => ({})),
    mockToastInfo: vi.fn(),
    sandboxState: { value: false },
    passthrough: makePassthrough,
  };
});

vi.mock("@/lib/search-api", () => ({
  searchGlobalEntities: mockSearchGlobalEntities,
}));

vi.mock("@/api", () => ({
  AI_CUSTOM_PROMPTS_UPDATED_EVENT: "trieduos:ai-custom-prompts-updated",
  cancelAgentRunApi: mockCancelAgentRunApi,
  createAgentRunApi: mockCreateAgentRunApi,
  createAgentSessionApi: mockCreateAgentSessionApi,
  fetchAgentRunDetailApi: vi.fn(async () => ({ run: { id: "run-70c", status: "completed" }, steps: [] })),
  fetchAgentSessionDetailApi: vi.fn(async () => ({ session: { id: "ses-70c" }, runs: [], steps: [] })),
  fetchAIPromptTemplates: vi.fn(async () => ({ items: [] })),
  getActiveProviderRequestConfig: vi.fn(() => ({ provider: "mock", model: "mock", apiKey: "" })),
  invokeAgentCardToolApi: vi.fn(async () => ({ status: "completed" })),
  listAgentSessionsApi: vi.fn(async () => ({ sessions: [] })),
  loadClientAISettings: vi.fn(() => ({})),
  openAISettingsModal: vi.fn(),
  recordAIPromptTemplateUse: vi.fn(async () => ({})),
  streamAgentRunEventsApi: mockStreamAgentRunEventsApi,
  submitQuotaExpansionRequest: vi.fn(async () => ({ deduplicated: false })),
}));

vi.mock("@/core", () => ({
  StreamAIChatError: class StreamAIChatError extends Error {},
  streamContextualAIChat: vi.fn(async () => {}),
  useIsSandbox: () => sandboxState.value,
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: mockToastInfo,
  },
}));

vi.mock("@/components/ui/badge", () => ({ Badge: passthrough("span") }));
vi.mock("@/components/ui/button", () => ({ Button: passthrough("button") }));
vi.mock("@/components/ui/paper", () => ({ Paper: passthrough("div") }));
vi.mock("@/components/ui/textarea", () => ({ TextareaControl: passthrough("textarea") }));
vi.mock("@/components/ui/icon", () => ({ Icon: passthrough("span") }));
vi.mock("@/lib/ink/react", () => ({
  useInk: () => ({ hostRef: { current: null }, hostProps: {}, node: null }),
  useInkScope: () => ({}),
  useInkSeed: () => "test-seed",
  useMergedRef:
    <T,>(...refs: Array<((el: T | null) => void) | { current: T | null } | null | undefined>) =>
    (el: T | null) => {
      for (const r of refs) {
        if (!r) continue;
        if (typeof r === "function") r(el);
        else r.current = el;
      }
    },
}));
vi.mock("@/lib/ink/recipes/prompt-input-ink", () => ({ promptInputBodyRecipe: {} }));
vi.mock("@/components/ui/popover", () => {
  const PopoverCtx = createContext<((next: boolean) => void) | undefined>(undefined);
  return {
    Popover: ({
      open,
      onOpenChange,
      children,
    }: {
      open?: boolean;
      onOpenChange?: (next: boolean) => void;
      children?: ReactNode;
    }) =>
      createElement(
        PopoverCtx.Provider,
        { value: onOpenChange },
        createElement("div", { "data-popover-open": open ? "true" : "false" }, children),
      ),
    PopoverTrigger: ({ children }: { children?: ReactNode }) => {
      const onOpenChange = useContext(PopoverCtx);
      return createElement(
        "div",
        {
          "data-testid": "popover-trigger-wrapper",
          onClick: () => onOpenChange?.(true),
        },
        children,
      );
    },
    PopoverContent: passthrough("div"),
  };
});
vi.mock("@/components/ui/scroll-cue-container", () => ({ ScrollCueContainer: passthrough("div") }));
vi.mock("@/components/ui/sheet", () => ({
  Sheet: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", null, children) : null,
  SheetContent: passthrough("div"),
  SheetDescription: passthrough("p"),
  SheetTitle: passthrough("h3"),
}));
vi.mock("@/components/ui/stamp", () => ({
  Stamp: ({ text }: { text: string }) => createElement("span", null, text),
}));
vi.mock("@/components/ui/bubble", () => ({
  Bubble: passthrough("div"),
  BubbleContent: passthrough("div"),
  BubbleGroup: passthrough("div"),
}));
vi.mock("@/components/ui/message-scroller", () => ({
  MessageScroller: passthrough("div"),
  MessageScrollerButton: () => null,
  MessageScrollerContent: passthrough("div"),
  MessageScrollerItem: passthrough("div"),
  MessageScrollerProvider: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  MessageScrollerViewport: passthrough("div"),
  useMessageScroller: () => ({
    scrollToEnd: vi.fn(),
    isAtEnd: true,
    scrollToTop: vi.fn(),
  }),
}));
vi.mock("@/components/ui/rich-markdown-math", () => ({
  RichMarkdownMath: ({ content }: { content: string }) => createElement("div", null, content),
}));
vi.mock("@/features/agent/AgentExecutionTrace", () => ({ AgentExecutionTrace: () => null }));
vi.mock("@/features/agent/AgentGenUICards", () => ({ AgentGenUICards: () => null }));
vi.mock("@/features/agent/AgentHitlActionCard", () => ({ AgentHitlActionCard: () => null }));
vi.mock("@/features/agent/AgentSourcesBar", () => ({ AgentSourcesBar: () => null }));

import { detectTrigger } from "@/components/ui/prompt-input";
import {
  applyMentionSelection,
  getSearchEntityGroupLabel,
  mapSearchItemToAgentEntity,
  markEntityManuallyAttached,
  MAX_MANUAL_ATTACHED_ENTITIES,
  MENTION_SEARCH_DEBOUNCE_MS,
  mergeContextEntities,
} from "@/lib/composer-commands";
import { GlobalAssistantProvider } from "@/features/agent/GlobalAssistantContext";
import { GlobalPersonalAssistant } from "@/features/agent/GlobalPersonalAssistant";

class MiniNode {
  nodeType: number;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument;

  constructor(nodeType: number, doc: MiniDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = doc;
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, refNode: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (!refNode) {
      this.childNodes.push(child);
    } else {
      const idx = this.childNodes.indexOf(refNode);
      if (idx >= 0) this.childNodes.splice(idx, 0, child);
      else this.childNodes.push(child);
    }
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

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (val) this.appendChild(new MiniText(val, this.ownerDocument));
  }
}

class MiniText extends MiniNode {
  private _data: string;

  constructor(data: string, doc: MiniDocument) {
    super(3, doc);
    this._data = data;
  }

  get nodeValue(): string {
    return this._data;
  }

  set nodeValue(val: string) {
    this._data = val;
  }

  get textContent(): string {
    return this._data;
  }

  set textContent(val: string) {
    this._data = val;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  nodeName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  value = "";
  disabled = false;
  type = "";
  selectionStart = 0;
  selectionEnd = 0;
  listeners = new Map<string, Set<(ev: unknown) => void>>();
  [key: string]: unknown;

  constructor(tagName: string, doc: MiniDocument) {
    super(1, doc);
    this.tagName = tagName.toUpperCase();
    this.nodeName = this.tagName;
  }

  get isConnected(): boolean {
    if (this === this.ownerDocument.body) return true;
    let cur: MiniNode | null = this.parentNode;
    while (cur) {
      if (cur === this.ownerDocument.body) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === "value") this.value = String(value);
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

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(ev: { type: string }): boolean {
    const handlers = this.listeners.get(ev.type);
    if (handlers) {
      for (const h of handlers) h(ev);
    }
    return true;
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }

  requestSubmit(): void {
    const props = getReactProps(this);
    props.onSubmit?.({ preventDefault: () => {} });
  }

  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const matchOption = selector.includes('[role="option"]');
    const visit = (node: MiniNode) => {
      if (node instanceof MiniElement) {
        if (matchOption) {
          if (
            node.getAttribute("role") === "option" &&
            node.getAttribute("aria-disabled") !== "true"
          ) {
            out.push(node);
          }
        }
      }
      for (const c of node.childNodes) visit(c);
    };
    visit(this);
    return out;
  }

  findByTestId(id: string): MiniElement | null {
    if (this.getAttribute("data-testid") === id) return this;
    for (const c of this.childNodes) {
      if (c instanceof MiniElement) {
        const found = c.findByTestId(id);
        if (found) return found;
      }
    }
    return null;
  }

  findAllByTestId(id: string): MiniElement[] {
    const out: MiniElement[] = [];
    const visit = (node: MiniNode) => {
      if (node instanceof MiniElement && node.getAttribute("data-testid") === id) {
        out.push(node);
      }
      for (const c of node.childNodes) visit(c);
    };
    visit(this);
    return out;
  }
}

class MiniDocument {
  nodeType = 9;
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;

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

  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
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

function getReactProps(el: MiniElement | null): Record<string, (...args: unknown[]) => void> {
  if (!el) return {};
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return (key ? (el[key] as Record<string, (...args: unknown[]) => void>) : {}) ?? {};
}

function makeSearchResponse(
  query: string,
  groups: GlobalSearchResponse["groups"],
): GlobalSearchResponse {
  const items = groups.flatMap((g) => g.items);
  return {
    query,
    limit: 5,
    total: items.length,
    groups,
    items,
    durationMs: 12,
  };
}

describe("Wave 70C：全局个人助手 `@` 跨页实体引用能力", () => {
  describe("1. PromptInput 触发边界检测与 IME 组合态守卫", () => {
    it("支持开头、空格后与中文标点后的 `@`，且忽略邮箱地址中的 `@`", () => {
      expect(detectTrigger("@高一", 3, ["/", "@"])).toEqual({
        char: "@",
        query: "高一",
        from: 0,
        to: 3,
      });

      expect(detectTrigger("请分析，@高一", 7, ["/", "@"])).toEqual({
        char: "@",
        query: "高一",
        from: 4,
        to: 7,
      });

      expect(detectTrigger("帮我看看（@数学作业", 10, ["/", "@"])).toEqual({
        char: "@",
        query: "数学作业",
        from: 5,
        to: 10,
      });

      // 邮箱地址不误触
      expect(detectTrigger("teacher@school.edu", 18, ["/", "@"])).toBeNull();
      expect(detectTrigger("请联系 teacher@school.edu", 22, ["/", "@"])).toBeNull();
    });

    it("`/` 仅在行首或空白后触发，避免分数与 URL 误触；IME 组合态恒返回 null", () => {
      expect(detectTrigger("/分析", 3, ["/", "@"])).toEqual({
        char: "/",
        query: "分析",
        from: 0,
        to: 3,
      });
      expect(detectTrigger("1/2", 3, ["/", "@"])).toBeNull();
      expect(detectTrigger("https://trieduos.edu/help", 25, ["/", "@"])).toBeNull();

      // IME 组合态严格守卫
      expect(detectTrigger("@shuxue", 7, ["/", "@"], true)).toBeNull();
      expect(detectTrigger("/fenxi", 6, ["/", "@"], true)).toBeNull();
    });
  });

  describe("2. composer-commands 实体映射与去重合并工具", () => {
    it("applyMentionSelection 干净清除 `@query` 且不产生双空格", () => {
      const res = applyMentionSelection("请对比 @高一 的作业", {
        kind: "mention",
        query: "高一",
        start: 4,
        end: 7,
      });
      expect(res.nextValue).toBe("请对比 的作业");
      expect(res.nextCaret).toBe(4);
    });

    it("mapSearchItemToAgentEntity 与 mergeContextEntities 幂等去重并保留 manualAttached 标记", () => {
      const pageEntity: AgentFocusedEntity = {
        type: "assignment",
        id: "asg-1",
        label: "二次函数巩固练习",
      };
      const mapped = mapSearchItemToAgentEntity(
        {
          entityType: "assignment",
          id: "asg-1",
          title: "二次函数巩固练习",
          subtitle: "高一(2)班 · 数学",
          targetTab: "assignments",
          classId: "cls-2",
        },
        "zh-CN",
      );
      const mappedCourse = mapSearchItemToAgentEntity(
        {
          entityType: "course",
          id: "course-9",
          title: "高中数学必修一",
          targetTab: "courses",
        },
        "zh-CN",
      );

      expect(mapped.metadata?.manualAttached).toBe(true);
      expect(mappedCourse.type).toBe("document");
      expect(getSearchEntityGroupLabel("mistake", "zh-CN")).toBe("错题");
      expect(getSearchEntityGroupLabel("mistake", "en")).toBe("Mistakes");

      const merged = mergeContextEntities([pageEntity], [mapped, mappedCourse]);
      expect(merged).toHaveLength(2);
      expect(merged[0].id).toBe("asg-1");
      expect(merged[0].metadata?.manualAttached).toBe(true);
      expect(merged[1].id).toBe("course-9");
      expect(markEntityManuallyAttached(pageEntity).metadata?.manualAttached).toBe(true);
    });
  });

  describe("3. GlobalPersonalAssistant `@` 防抖检索、挂载胶囊、作用域透传与重置", () => {
    let doc: MiniDocument;
    let container: MiniElement;
    let root: Root | null = null;
    const savedGlobals: Record<string, unknown> = {};

    beforeEach(() => {
      vi.useFakeTimers();
      sandboxState.value = false;
      mockSearchGlobalEntities.mockReset();
      mockCreateAgentRunApi.mockClear();
      mockCreateAgentSessionApi.mockClear();
      mockStreamAgentRunEventsApi.mockClear();
      mockCancelAgentRunApi.mockClear();
      mockToastInfo.mockClear();

      doc = new MiniDocument();
      container = doc.createElement("div");
      doc.body.appendChild(container);

      class MiniIFrameElement extends MiniElement {}
      const win = {
        document: doc,
        Element: MiniElement,
        HTMLElement: MiniElement,
        HTMLIFrameElement: MiniIFrameElement,
        Node: MiniNode,
        matchMedia: () => ({
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
        requestAnimationFrame: (cb: () => void) => {
          cb();
          return 1;
        },
        cancelAnimationFrame: () => {},
      };
      doc.defaultView = win;

      savedGlobals.window = globalThis.window;
      savedGlobals.document = globalThis.document;
      savedGlobals.Element = (globalThis as { Element?: unknown }).Element;
      savedGlobals.HTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
      savedGlobals.Node = (globalThis as { Node?: unknown }).Node;
      savedGlobals.IS_REACT_ACT_ENVIRONMENT = (
        globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
      ).IS_REACT_ACT_ENVIRONMENT;

      Object.defineProperty(globalThis, "window", {
        value: win,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "document", {
        value: doc,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "Element", {
        value: MiniElement,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "HTMLElement", {
        value: MiniElement,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "Node", {
        value: MiniNode,
        configurable: true,
        writable: true,
      });
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    });

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      vi.useRealTimers();
      Object.defineProperty(globalThis, "window", {
        value: savedGlobals.window,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "document", {
        value: savedGlobals.document,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "Element", {
        value: savedGlobals.Element,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "HTMLElement", {
        value: savedGlobals.HTMLElement,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, "Node", {
        value: savedGlobals.Node,
        configurable: true,
        writable: true,
      });
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
        savedGlobals.IS_REACT_ACT_ENVIRONMENT as boolean | undefined;
    });

    function findTextarea(): MiniElement {
      const visit = (node: MiniNode): MiniElement | null => {
        if (node instanceof MiniElement && node.getAttribute("data-slot") === "prompt-input-textarea") {
          return node;
        }
        for (const c of node.childNodes) {
          const found = visit(c);
          if (found) return found;
        }
        return null;
      };
      const el = visit(container);
      if (!el) throw new Error("PromptInputTextarea not found");
      return el;
    }

    async function typeInComposer(value: string, caret = value.length) {
      const textarea = findTextarea();
      textarea.value = value;
      textarea.selectionStart = caret;
      textarea.selectionEnd = caret;
      await act(async () => {
        getReactProps(textarea).onChange?.({
          currentTarget: textarea,
          target: textarea,
          nativeEvent: { isComposing: false },
        });
      });
    }

    it("250ms 防抖仅发起一次检索，连续输入取消旧请求，选中后清除 @query、展示胶囊并在发送时合并透传", async () => {
      const capturedSignals: AbortSignal[] = [];
      mockSearchGlobalEntities.mockImplementation(
        (query: string, opts?: { signal?: AbortSignal }) => {
          if (opts?.signal) capturedSignals.push(opts.signal);
          return Promise.resolve(
            makeSearchResponse(query, [
              {
                entityType: "assignment",
                items: [
                  {
                    entityType: "assignment",
                    id: "asg-math-1",
                    title: "一次函数单元测验",
                    subtitle: "初二(1)班 · 数学",
                    targetTab: "assignments",
                    classId: "cls-1",
                  },
                ],
              },
            ]),
          );
        },
      );

      const passiveEntity: AgentFocusedEntity = {
        type: "class",
        id: "cls-1",
        label: "初二(1)班",
      };

      root = createRoot(container as unknown as Element);
      await act(async () => {
        root?.render(
          createElement(
            GlobalAssistantProvider,
            null,
            createElement(GlobalPersonalAssistant, {
              open: true,
              onClose: () => {},
              role: "teacher",
              sectionLabel: "班级概览",
              userId: "teacher-1",
              entities: [passiveEntity],
            }),
          ),
        );
      });

      // 连续输入：在 250ms 之前继续输入，不应提前发请求
      await typeInComposer("请分析 @数");
      await act(async () => {
        vi.advanceTimersByTime(150);
      });
      expect(mockSearchGlobalEntities).toHaveBeenCalledTimes(0);

      await typeInComposer("请分析 @数学");
      await act(async () => {
        vi.advanceTimersByTime(MENTION_SEARCH_DEBOUNCE_MS);
      });
      expect(mockSearchGlobalEntities).toHaveBeenCalledTimes(1);
      expect(mockSearchGlobalEntities).toHaveBeenLastCalledWith(
        "数学",
        expect.objectContaining({ limit: 5, signal: expect.any(AbortSignal) }),
      );

      // 再次输入新词触发二次搜索时，前一次请求的 signal 被 abort
      await typeInComposer("请分析 @数学测验");
      expect(capturedSignals[0]?.aborted).toBe(true);
      await act(async () => {
        vi.advanceTimersByTime(MENTION_SEARCH_DEBOUNCE_MS);
      });
      expect(mockSearchGlobalEntities).toHaveBeenCalledTimes(2);

      // 浮层按分组渲染候选实体，点击选中
      const itemEl = container.findByTestId("mention-item-assignment-asg-math-1");
      expect(itemEl).not.toBeNull();
      await act(async () => {
        getReactProps(itemEl).onClick?.({ defaultPrevented: false });
      });

      // 输入框中 @数学测验 已被干净移除，胶囊区展示 1 个手动挂载实体
      expect(findTextarea().value).toBe("请分析 ");
      const pills = container.findAllByTestId("assistant-manual-entity-pill");
      expect(pills).toHaveLength(1);
      expect(pills[0].textContent).toContain("一次函数单元测验");

      // 发送提问：context.entities 同时包含被动页面实体与 manualAttached: true 手动挂载实体
      await typeInComposer("请分析这份测验的薄弱点");
      const formEl = container.findByTestId("global-personal-assistant");
      expect(formEl).not.toBeNull();
      await act(async () => {
        const submitBtn = container.findAllByTestId("prompt-input-submit")[0];
        // 通过 PromptInputTextarea 回车触发 submit
        getReactProps(findTextarea()).onKeyDown?.({
          key: "Enter",
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          defaultPrevented: false,
          nativeEvent: { isComposing: false },
          preventDefault: () => {},
        });
        void submitBtn;
      });

      expect(mockCreateAgentRunApi).toHaveBeenCalledTimes(1);
      const runPayload = mockCreateAgentRunApi.mock.calls[0][0] as {
        agentContext?: { entities?: AgentFocusedEntity[] };
      };
      const sentEntities = runPayload.agentContext?.entities ?? [];
      expect(sentEntities).toHaveLength(2);
      expect(sentEntities.some((e) => e.id === "cls-1" && !e.metadata?.manualAttached)).toBe(true);
      expect(
        sentEntities.some((e) => e.id === "asg-math-1" && e.metadata?.manualAttached === true),
      ).toBe(true);

      // 点击胶囊移除按钮可单独移除
      const removeBtn = container.findByTestId("assistant-manual-entity-remove-assignment-asg-math-1");
      expect(removeBtn).not.toBeNull();
      await act(async () => {
        getReactProps(removeBtn).onClick?.({});
      });
      expect(container.findAllByTestId("assistant-manual-entity-pill")).toHaveLength(0);

      // 重新挂载后点击清空会话按钮，手动实体应被原子清空
      await typeInComposer("@数学");
      await act(async () => {
        vi.advanceTimersByTime(MENTION_SEARCH_DEBOUNCE_MS);
      });
      await act(async () => {
        getReactProps(container.findByTestId("mention-item-assignment-asg-math-1")).onClick?.({
          defaultPrevented: false,
        });
      });
      expect(container.findAllByTestId("assistant-manual-entity-pill")).toHaveLength(1);
      const moreTriggerWrapper = container.findByTestId("popover-trigger-wrapper");
      expect(moreTriggerWrapper).not.toBeNull();
      await act(async () => {
        getReactProps(moreTriggerWrapper).onClick?.({});
      });
      const clearBtn = container.findByTestId("global-assistant-clear");
      expect(clearBtn).not.toBeNull();
      await act(async () => {
        getReactProps(clearBtn).onClick?.({});
      });
      expect(container.findAllByTestId("assistant-manual-entity-pill")).toHaveLength(0);
    });

    it("家长端自动透传 studentId，切换子女时原子清空已挂载实体；超出 8 个实体上限给出温和提示", async () => {
      const nineItems = Array.from({ length: MAX_MANUAL_ATTACHED_ENTITIES + 1 }, (_, i) => ({
        entityType: "assignment" as const,
        id: `asg-${i + 1}`,
        title: `数学作业 ${i + 1}`,
        targetTab: "assignments",
      }));
      mockSearchGlobalEntities.mockResolvedValue(
        makeSearchResponse("作业", [{ entityType: "assignment", items: nineItems }]),
      );

      root = createRoot(container as unknown as Element);
      const renderParent = async (studentId: string) => {
        await act(async () => {
          root?.render(
            createElement(
              GlobalAssistantProvider,
              null,
              createElement(GlobalPersonalAssistant, {
                open: true,
                onClose: () => {},
                role: "parent",
                sectionLabel: "周报",
                userId: "parent-1",
                studentId,
                studentName: studentId === "stu-a" ? "小明" : "小红",
              }),
            ),
          );
        });
      };

      await renderParent("stu-a");

      // 依次挂载 9 个实体：前 8 个成功，第 9 个触发温和提示
      for (let i = 1; i <= MAX_MANUAL_ATTACHED_ENTITIES + 1; i += 1) {
        await typeInComposer("@作业");
        await act(async () => {
          vi.advanceTimersByTime(MENTION_SEARCH_DEBOUNCE_MS);
        });
        const opt = container.findByTestId(`mention-item-assignment-asg-${i}`);
        expect(opt).not.toBeNull();
        await act(async () => {
          getReactProps(opt).onClick?.({ defaultPrevented: false });
        });
      }

      // 校验家长角色透传了 studentId: "stu-a"
      expect(mockSearchGlobalEntities).toHaveBeenCalledWith(
        "作业",
        expect.objectContaining({ studentId: "stu-a" }),
      );
      expect(container.findAllByTestId("assistant-manual-entity-pill")).toHaveLength(
        MAX_MANUAL_ATTACHED_ENTITIES,
      );
      expect(mockToastInfo).toHaveBeenCalledTimes(1);

      // 重复选中已挂载的 asg-1 不增加数量也不误报上限提示
      await typeInComposer("@作业");
      await act(async () => {
        vi.advanceTimersByTime(MENTION_SEARCH_DEBOUNCE_MS);
      });
      expect(container.findByTestId("mention-attached-badge-assignment-asg-1")).not.toBeNull();
      await act(async () => {
        getReactProps(container.findByTestId("mention-item-assignment-asg-1")).onClick?.({
          defaultPrevented: false,
        });
      });
      expect(container.findAllByTestId("assistant-manual-entity-pill")).toHaveLength(
        MAX_MANUAL_ATTACHED_ENTITIES,
      );
      expect(mockToastInfo).toHaveBeenCalledTimes(1);

      // 切换子女 stu-a -> stu-b：立即原子清空所有手动挂载实体
      await renderParent("stu-b");
      expect(container.findAllByTestId("assistant-manual-entity-pill")).toHaveLength(0);
    });

    it("只读沙盒模式下触发 `@` 不发起 GET /api/search 请求，展示沙盒提示并支持挂载当前页实体", async () => {
      sandboxState.value = true;
      const pageEntity: AgentFocusedEntity = {
        type: "textbook",
        id: "tb-1",
        label: "人教版七年级数学上册",
        sublabel: "第 3 章 一元一次方程",
      };

      root = createRoot(container as unknown as Element);
      await act(async () => {
        root?.render(
          createElement(
            GlobalAssistantProvider,
            null,
            createElement(GlobalPersonalAssistant, {
              open: true,
              onClose: () => {},
              role: "student",
              sectionLabel: "教材阅读",
              userId: "sandbox-student",
              entities: [pageEntity],
            }),
          ),
        );
      });

      await typeInComposer("@数学");
      await act(async () => {
        vi.advanceTimersByTime(500);
      });

      // 绝不发起远程检索
      expect(mockSearchGlobalEntities).not.toHaveBeenCalled();
      expect(container.findByTestId("assistant-mention-sandbox-notice")).not.toBeNull();

      // 仍可挂载当前页实体
      const pageOpt = container.findByTestId("mention-page-entity-textbook-tb-1");
      expect(pageOpt).not.toBeNull();
      await act(async () => {
        getReactProps(pageOpt).onClick?.({ defaultPrevented: false });
      });

      const pills = container.findAllByTestId("assistant-manual-entity-pill");
      expect(pills).toHaveLength(1);
      expect(pills[0].textContent).toContain("人教版七年级数学上册");
    });

    it("点击 `@ 引用` 按钮插入 `@` 并展示空词引导与当前页快捷实体", async () => {
      const pageEntity: AgentFocusedEntity = {
        type: "mistake",
        id: "mk-7",
        label: "因式分解易错题 #7",
      };

      root = createRoot(container as unknown as Element);
      await act(async () => {
        root?.render(
          createElement(
            GlobalAssistantProvider,
            null,
            createElement(GlobalPersonalAssistant, {
              open: true,
              onClose: () => {},
              role: "student",
              sectionLabel: "错题本",
              userId: "stu-1",
              entities: [pageEntity],
            }),
          ),
        );
      });

      const triggerBtn = container.findByTestId("assistant-mention-trigger-btn");
      expect(triggerBtn).not.toBeNull();
      await act(async () => {
        getReactProps(triggerBtn).onClick?.({});
      });

      expect(findTextarea().value).toBe("@");
      // 同步 caret 触发浮层展示
      const textarea = findTextarea();
      await act(async () => {
        getReactProps(textarea).onSelect?.({ currentTarget: textarea });
      });

      expect(mockSearchGlobalEntities).not.toHaveBeenCalled();
      expect(container.findByTestId("assistant-mention-empty-hint")).not.toBeNull();
      expect(container.findByTestId("mention-page-entity-mistake-mk-7")).not.toBeNull();
    });
  });
});
