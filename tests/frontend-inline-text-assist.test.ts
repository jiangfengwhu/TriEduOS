import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockStreamAIInlinePolish,
  mockToastInfo,
  mockToastError,
  mockToastSuccess,
  passthrough,
} = vi.hoisted(() => {
  const makePassthrough = (tag = "div") => {
    const Comp = ({
      children,
      ref,
      onClick,
      onChange,
      onKeyDown,
      onPointerDown,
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
      onKeyDown?: (...args: unknown[]) => void;
      onPointerDown?: (...args: unknown[]) => void;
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
      if (onKeyDown) domProps.onKeyDown = onKeyDown;
      if (onPointerDown) domProps.onPointerDown = onPointerDown;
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
    mockStreamAIInlinePolish: vi.fn(),
    mockToastInfo: vi.fn(),
    mockToastError: vi.fn(),
    mockToastSuccess: vi.fn(),
    passthrough: makePassthrough,
  };
});

vi.mock("@/api", () => ({
  getActiveProviderRequestConfig: vi.fn(() => ({ provider: "mock", model: "mock", apiKey: "" })),
  loadClientAISettings: vi.fn(() => ({})),
  openAISettingsModal: vi.fn(),
  streamAIInlinePolish: mockStreamAIInlinePolish,
}));

vi.mock("@/core", () => ({
  useIsSandbox: () => false,
}));

vi.mock("@/features/agent/GlobalAssistantContext", () => ({
  useGlobalAssistantState: () => ({ context: { userId: "u-teacher-1" } }),
}));

vi.mock("@/components/ui/badge", () => ({ Badge: passthrough("span") }));
vi.mock("@/components/ui/button", () => ({ Button: passthrough("button") }));
vi.mock("@/components/ui/input", () => ({ Input: passthrough("input") }));
vi.mock("@/components/ui/separator", () => ({ Separator: passthrough("hr") }));
vi.mock("@/components/ui/popover", () => ({
  Popover: passthrough("div"),
  PopoverTrigger: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  PopoverContent: passthrough("div"),
}));
vi.mock("@/components/ui/tooltip", () => ({
  TooltipProvider: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  Tooltip: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  TooltipTrigger: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  TooltipContent: passthrough("div"),
}));
vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: mockToastSuccess,
    error: mockToastError,
    info: mockToastInfo,
  },
}));
vi.mock("@/lib/ai-error-presenter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/client/lib/ai-error-presenter")>();
  return {
    ...actual,
    classifyAIError: vi.fn(actual.classifyAIError),
  };
});

vi.mock("../src/client/features/agent/inlineTextAssistUtils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/client/features/agent/inlineTextAssistUtils")>();
  return {
    ...actual,
    computeInlineTextDiff: vi.fn(actual.computeInlineTextDiff),
  };
});

import { ApiError } from "../src/client/lib/api";
import { OPEN_FAMILY_AI_PACK_EVENT } from "../src/client/features/agent/family-ai-pack-events";
import {
  INLINE_TEXT_ASSIST_PRESETS,
  InlineTextAssistTrigger,
} from "../src/client/features/agent/InlineTextAssistTrigger";
import {
  applySelectionReplacement,
  buildSelectionContextHint,
  captureSelectionSnapshot,
  computeInlineTextDiff,
  MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH,
  summarizeDiffStats,
  validateCustomInstructionInput,
} from "../src/client/features/agent/inlineTextAssistUtils";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

class MiniNode {
  nodeType: number;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument;

  constructor(nodeType: number, doc: MiniDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = doc;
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
    this._data = String(val ?? "");
  }

  get textContent(): string {
    return this._data;
  }

  set textContent(val: string) {
    this._data = String(val ?? "");
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  nodeName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, unknown> = {
    setProperty(name: string, val: string) {
      (this as Record<string, unknown>)[name] = val;
    },
    removeProperty(name: string) {
      delete (this as Record<string, unknown>)[name];
    },
  };
  value = "";
  disabled = false;
  readOnly = false;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(tag: string, doc: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, doc);
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.namespaceURI = ns;
  }

  get children(): MiniElement[] {
    return this.childNodes.filter((c): c is MiniElement => c instanceof MiniElement);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  toggleAttribute(name: string, force?: boolean): boolean {
    const exists = this.attributes.has(name);
    const shouldHave = force !== undefined ? force : !exists;
    if (shouldHave) this.attributes.set(name, "");
    else this.attributes.delete(name);
    return shouldHave;
  }

  addEventListener(type: string, cb: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(cb);
  }

  dispatchEvent(event: {
    type: string;
    bubbles?: boolean;
    target?: unknown;
    currentTarget?: unknown;
    defaultPrevented?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
  }): boolean {
    let stopped = false;
    const ev = {
      ...event,
      target: event.target ?? this,
      defaultPrevented: false,
      preventDefault() {
        ev.defaultPrevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
    };
    ev.currentTarget = this;
    for (const cb of this.listeners.get(event.type) ?? []) {
      cb(ev);
    }
    if (!stopped && event.bubbles !== false) {
      let cur: MiniNode | null = this.parentNode;
      while (cur) {
        if (cur instanceof MiniElement) {
          ev.currentTarget = cur;
          for (const cb of cur.listeners.get(event.type) ?? []) {
            cb(ev);
          }
          if (stopped) break;
        } else if (cur === this.ownerDocument) {
          ev.currentTarget = cur;
          for (const cb of this.ownerDocument.listeners.get(event.type) ?? []) {
            cb(ev);
          }
          break;
        }
        cur = cur.parentNode;
      }
    }
    return !ev.defaultPrevented;
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  private matchesSingleSelector(selector: string): boolean {
    const attrMatch = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);
    if (attrMatch) {
      return this.getAttribute(attrMatch[1]) === attrMatch[2];
    }
    return this.tagName === selector.toUpperCase();
  }

  closest(selector: string): MiniElement | null {
    if (this.matchesSingleSelector(selector)) return this;
    let cur: MiniNode | null = this.parentNode;
    while (cur) {
      if (cur instanceof MiniElement && cur.matchesSingleSelector(selector)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector(selector: string): MiniElement | null {
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        if (child.matchesSingleSelector(selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
    }
    return null;
  }

  querySelectorAll(selector: string): MiniElement[] {
    const results: MiniElement[] = [];
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        if (child.matchesSingleSelector(selector)) results.push(child);
        results.push(...child.querySelectorAll(selector));
      }
    }
    return results;
  }
}

class MiniDocument extends MiniNode {
  defaultView: unknown = null;
  body: MiniElement;
  documentElement: MiniElement;
  activeElement: MiniElement | null = null;
  listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor() {
    super(9, null as unknown as MiniDocument);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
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

  getElementById(id: string): MiniElement | null {
    return this.body.querySelector(`[id="${id}"]`);
  }

  addEventListener(type: string, cb: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  removeEventListener(type: string, cb: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(cb);
  }
}

function triggerClick(el: MiniElement | null): void {
  if (!el) throw new Error("Expected element to click");
  const reactPropsKey = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (reactPropsKey) {
    const props = (el as unknown as Record<string, Record<string, unknown>>)[reactPropsKey];
    if (typeof props?.onClick === "function") {
      (props.onClick as (ev: unknown) => void)({
        preventDefault() {},
        stopPropagation() {},
        target: el,
        currentTarget: el,
      });
      return;
    }
  }
  el.dispatchEvent({ type: "click", bubbles: true });
}

describe("InlineTextAssistTrigger 选区改写、自定义指令、差异对比与核心编辑器接入", () => {
  describe("1. 选区捕获与局部替换拼接", () => {
    it("存在非空选区时仅捕获选区与前后文，采纳后仅替换选区且未选中内容一字不变", () => {
      const full = "1. 理解二次函数概念\n2. 会画抛物线图像\n3. 掌握顶点坐标公式";
      const start = full.indexOf("2. 会画抛物线图像");
      const end = start + "2. 会画抛物线图像".length;

      const snapshot = captureSelectionSnapshot(full, {
        selectionStart: start,
        selectionEnd: end,
      });
      expect(snapshot.isSelection).toBe(true);
      expect(snapshot.selectedText).toBe("2. 会画抛物线图像");
      expect(snapshot.beforeContext).toContain("理解二次函数概念");
      expect(snapshot.afterContext).toContain("掌握顶点坐标公式");

      const replaced = applySelectionReplacement(
        snapshot,
        "2. 能通过列表描点独立绘制 y=ax²+bx+c 图像并标注对称轴（基础/进阶分层达成）",
      );
      expect(replaced.nextValue).toBe(
        "1. 理解二次函数概念\n2. 能通过列表描点独立绘制 y=ax²+bx+c 图像并标注对称轴（基础/进阶分层达成）\n3. 掌握顶点坐标公式",
      );
      expect(replaced.nextSelectionStart).toBe(start);
      expect(replaced.nextSelectionEnd).toBe(
        start + "2. 能通过列表描点独立绘制 y=ax²+bx+c 图像并标注对称轴（基础/进阶分层达成）".length,
      );

      const hint = buildSelectionContextHint("课题：二次函数", "自定义改写指令", snapshot);
      expect(hint).toContain("仅改写选中片段");
      expect(hint.length).toBeLessThanOrEqual(195);
    });

    it("无选区或纯空白选区时自动退化为整框模式", () => {
      const full = "解题思路清晰，计算过程需再复核符号。";
      const collapsed = captureSelectionSnapshot(full, { selectionStart: 5, selectionEnd: 5 });
      expect(collapsed.isSelection).toBe(false);
      expect(collapsed.selectedText).toBe(full);

      const noEl = captureSelectionSnapshot(full, null);
      expect(noEl.isSelection).toBe(false);

      const applied = applySelectionReplacement(collapsed, "解题思路非常清晰，建议复核第2步正负号。");
      expect(applied.nextValue).toBe("解题思路非常清晰，建议复核第2步正负号。");
      expect(applied.nextSelectionStart).toBe(0);
      expect(applied.nextSelectionEnd).toBe("解题思路非常清晰，建议复核第2步正负号。".length);
    });
  });

  describe("2. 自定义自然语言指令校验与词级/字级差异对比", () => {
    it("严格校验空指令与长度上限（300 字）", () => {
      expect(validateCustomInstructionInput("   ").valid).toBe(false);
      expect(validateCustomInstructionInput("改为先肯定再给订正步骤").valid).toBe(true);
      expect(
        validateCustomInstructionInput("改".repeat(MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH)).valid,
      ).toBe(true);
      const over = validateCustomInstructionInput(
        "改".repeat(MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH + 1),
      );
      expect(over.valid).toBe(false);
      expect(over.error).toContain(String(MAX_INLINE_CUSTOM_INSTRUCTION_LENGTH));
    });

    it("准确计算中英文混合文本的删改差异并汇总统计", () => {
      const segments = computeInlineTextDiff(
        "会画抛物线图像，理解 a 的符号作用。",
        "能独立绘制二次函数抛物线图像，并说明系数 a 对开口方向的影响。",
      );
      const reconstructedOriginal = segments
        .filter((s) => s.type !== "insert")
        .map((s) => s.text)
        .join("");
      const reconstructedRewritten = segments
        .filter((s) => s.type !== "delete")
        .map((s) => s.text)
        .join("");

      expect(reconstructedOriginal).toBe("会画抛物线图像，理解 a 的符号作用。");
      expect(reconstructedRewritten).toBe(
        "能独立绘制二次函数抛物线图像，并说明系数 a 对开口方向的影响。",
      );
      expect(segments.some((s) => s.type === "equal" && s.text.includes("抛物线图像"))).toBe(true);
      expect(segments.some((s) => s.type === "delete")).toBe(true);
      expect(segments.some((s) => s.type === "insert")).toBe(true);

      const stats = summarizeDiffStats(segments);
      expect(stats.addedChars).toBeGreaterThan(0);
      expect(stats.removedChars).toBeGreaterThan(0);
    });
  });

  describe("3. 领域预设补齐、非破坏性流式缓冲与核心编辑器统一接入", () => {
    it("已补齐 lesson_plan 与 grading_feedback 场景预设并保留 5 类家校/请假场景", () => {
      expect(INLINE_TEXT_ASSIST_PRESETS.lesson_plan.length).toBeGreaterThanOrEqual(4);
      expect(INLINE_TEXT_ASSIST_PRESETS.grading_feedback.length).toBeGreaterThanOrEqual(4);
      expect(INLINE_TEXT_ASSIST_PRESETS.direct_message.length).toBeGreaterThanOrEqual(4);
      expect(INLINE_TEXT_ASSIST_PRESETS.announcement.length).toBeGreaterThanOrEqual(4);
      expect(INLINE_TEXT_ASSIST_PRESETS.batch_message.length).toBeGreaterThanOrEqual(4);
      expect(INLINE_TEXT_ASSIST_PRESETS.parent_message.length).toBeGreaterThanOrEqual(3);
      expect(INLINE_TEXT_ASSIST_PRESETS.leave_reason.length).toBeGreaterThanOrEqual(2);
    });

    it("InlineTextAssistTrigger 接入合帧批处理并跳过流式阶段全量差异计算，保留差异切换与过期防错位守卫", () => {
      const src = readClient("features/agent/InlineTextAssistTrigger.tsx");
      expect(src).not.toContain("onChange(streamedText)");
      expect(src).not.toContain("setDraftText(streamedText)");
      expect(src).toContain("createKeyedDeltaBatcher");
      expect(src).toContain("batcher.push(runKey, delta)");
      expect(src).toContain("if (streaming || !reviewSnapshot || draftText === null)");
      expect(src).toContain("stream-preview");
      expect(src).toContain("targetRef");
      expect(src).toContain("customInstruction");
      expect(src).toContain("diff-mode-inline");
      expect(src).toContain("diff-mode-side");
      expect(src).toContain("stale-warning");
      expect(src).toContain("放弃");
      expect(src).toContain("停止生成");
      // Looseleaf 视觉红线守卫
      expect(src).not.toContain("fixed inset-0");
      expect(src).not.toContain("backdrop-blur");
      expect(src).not.toMatch(/\bslate-\d+/);
      expect(src).not.toContain("transition-all");
      expect(src).not.toContain("bg-white");
    });

    it("备课页学情补救上下文框、核心教学目标 #lp-obj 与红笔批改评语框 #redpen-feedback 均已接入", () => {
      const lessonPrepSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
      expect(lessonPrepSrc).toContain("InlineTextAssistTrigger");
      expect(lessonPrepSrc).toContain('testIdPrefix="lesson-remediation-assist"');
      expect(lessonPrepSrc).toContain('testIdPrefix="lesson-objectives-assist"');
      expect(lessonPrepSrc).toContain("targetRef={remediationNotesRef}");
      expect(lessonPrepSrc).toContain("targetRef={objectivesTextareaRef}");

      const assignmentsSrc = readClient("features/teacher/TeacherRedPenGradingPanel.tsx");
      expect(assignmentsSrc).toContain("InlineTextAssistTrigger");
      expect(assignmentsSrc).toContain('testIdPrefix="grading-feedback-assist"');
      expect(assignmentsSrc).toContain('scenario="grading_feedback"');
      expect(assignmentsSrc).toContain("targetRef={feedbackTextareaRef}");
      // 确保 PR #458 评语库 CRUD 浮层完好保留
      expect(assignmentsSrc).toContain('data-testid="grading-comment-bank-popover"');
      expect(assignmentsSrc).toContain('data-testid="comment-bank-collect-current-btn"');
      expect(assignmentsSrc).toContain('data-testid="comment-bank-create-submit"');
    });
  });

  describe("4. 流式合帧缓冲与延后 LCS 差异计算行为验证", () => {
    let doc: MiniDocument;
    let container: MiniElement;
    let root: Root | null = null;
    let origWindow: unknown;
    let origDocument: unknown;
    let origNode: unknown;
    let origElement: unknown;
    let origHTMLElement: unknown;
    let origHTMLIFrameElement: unknown;
    let origRAF: typeof globalThis.requestAnimationFrame | undefined;
    let origCAF: typeof globalThis.cancelAnimationFrame | undefined;
    let rafQueue: Map<number, FrameRequestCallback>;
    let rafSeq: number;

    const flushAnimationFrames = () => {
      const callbacks = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of callbacks) {
        cb(16);
      }
    };

    beforeEach(() => {
      vi.clearAllMocks();
      (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
      origWindow = (globalThis as Record<string, unknown>).window;
      origDocument = (globalThis as Record<string, unknown>).document;
      origNode = (globalThis as Record<string, unknown>).Node;
      origElement = (globalThis as Record<string, unknown>).Element;
      origHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
      origHTMLIFrameElement = (globalThis as Record<string, unknown>).HTMLIFrameElement;
      origRAF = globalThis.requestAnimationFrame;
      origCAF = globalThis.cancelAnimationFrame;

      doc = new MiniDocument();
      const winListeners = new Map<string, Set<(ev: Event) => void>>();
      const fakeWin = {
        document: doc,
        Node: MiniNode,
        Element: MiniElement,
        HTMLElement: MiniElement,
        HTMLIFrameElement: class MiniIFrameElement extends MiniElement {},
        addEventListener: (type: string, cb: (ev: Event) => void) => {
          let set = winListeners.get(type);
          if (!set) {
            set = new Set();
            winListeners.set(type, set);
          }
          set.add(cb);
        },
        removeEventListener: (type: string, cb: (ev: Event) => void) => {
          winListeners.get(type)?.delete(cb);
        },
        dispatchEvent: vi.fn((event: Event) => {
          for (const cb of winListeners.get(event.type) ?? []) {
            cb(event);
          }
          return true;
        }),
      };
      doc.defaultView = fakeWin;
      (globalThis as Record<string, unknown>).window = fakeWin;
      (globalThis as Record<string, unknown>).document = doc;
      (globalThis as Record<string, unknown>).Node = MiniNode;
      (globalThis as Record<string, unknown>).Element = MiniElement;
      (globalThis as Record<string, unknown>).HTMLElement = MiniElement;
      (globalThis as Record<string, unknown>).HTMLIFrameElement = fakeWin.HTMLIFrameElement;

      rafQueue = new Map();
      rafSeq = 0;
      globalThis.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
        rafSeq += 1;
        rafQueue.set(rafSeq, cb);
        return rafSeq;
      });
      globalThis.cancelAnimationFrame = vi.fn((id: number) => {
        rafQueue.delete(id);
      });

      container = doc.createElement("div");
      doc.body.appendChild(container);
    });

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      (globalThis as Record<string, unknown>).window = origWindow;
      (globalThis as Record<string, unknown>).document = origDocument;
      (globalThis as Record<string, unknown>).Node = origNode;
      (globalThis as Record<string, unknown>).Element = origElement;
      (globalThis as Record<string, unknown>).HTMLElement = origHTMLElement;
      (globalThis as Record<string, unknown>).HTMLIFrameElement = origHTMLIFrameElement;
      if (origRAF) globalThis.requestAnimationFrame = origRAF;
      else delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      if (origCAF) globalThis.cancelAnimationFrame = origCAF;
      else delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
    });

    it("高频 onDelta 分片按单帧合批提交且流式期间不触发 computeInlineTextDiff，结束后仅执行一次完整差异比对", async () => {
      const diffSpy = vi.mocked(computeInlineTextDiff);
      let resolveStream!: (value: { reply: string }) => void;
      let emitDelta!: (delta: string) => void;

      mockStreamAIInlinePolish.mockImplementation(
        (_payload: unknown, opts: { onDelta?: (delta: string) => void }) => {
          emitDelta = opts.onDelta ?? (() => {});
          return new Promise<{ reply: string }>((resolvePromise) => {
            resolveStream = resolvePromise;
          });
        },
      );

      root = createRoot(container as unknown as Element);
      await act(async () => {
        root?.render(
          createElement(InlineTextAssistTrigger, {
            role: "teacher",
            scenario: "direct_message",
            value: "请尽快完成今天的数学作业并签字。",
            onChange: vi.fn(),
            testIdPrefix: "perf-assist",
          }),
        );
      });

      const presetBtn = container.querySelector('[data-testid="perf-assist-preset-warmer_tone"]');
      await act(async () => {
        triggerClick(presetBtn);
      });

      // 在单帧内高频推送 12 个分片：应仅注册 1 次动画帧，且帧未执行前不触发差异计算
      const chunks = ["各位", "家长", "好，", "麻烦", "协助", "孩子", "完成", "今天", "的", "数学", "练习", "并签字。"];
      await act(async () => {
        for (const chunk of chunks) {
          emitDelta(chunk);
        }
      });

      expect(globalThis.requestAnimationFrame).toHaveBeenCalledTimes(1);
      expect(diffSpy).toHaveBeenCalledTimes(0);
      expect(container.querySelector('[data-testid="perf-assist-stream-preview"]')).toBeNull();

      // 执行该动画帧：一次性合批渲染轻量纯文本预览，仍不触发 computeInlineTextDiff
      await act(async () => {
        flushAnimationFrames();
      });

      const inlinePreview = container.querySelector('[data-testid="perf-assist-stream-preview"]');
      expect(inlinePreview).not.toBeNull();
      expect(inlinePreview?.textContent).toBe(chunks.join(""));
      expect(diffSpy).toHaveBeenCalledTimes(0);

      // 流式期间切换为并排对比模式：左侧展示静态原文、右侧展示实时草稿，仍跳过 LCS
      const sideBtn = container.querySelector('[data-testid="perf-assist-diff-mode-side"]');
      await act(async () => {
        triggerClick(sideBtn);
      });

      const sidePreview = container.querySelector('[data-testid="perf-assist-stream-preview"]');
      expect(sidePreview).not.toBeNull();
      expect(sidePreview?.textContent).toContain("请尽快完成今天的数学作业并签字。");
      expect(sidePreview?.textContent).toContain(chunks.join(""));
      expect(diffSpy).toHaveBeenCalledTimes(0);

      // 切回行内模式并结束流式：此时仅执行一次完整 computeInlineTextDiff 并渲染红绿差异标签
      const inlineBtn = container.querySelector('[data-testid="perf-assist-diff-mode-inline"]');
      await act(async () => {
        triggerClick(inlineBtn);
        resolveStream({ reply: chunks.join("") });
      });

      expect(diffSpy).toHaveBeenCalledTimes(1);
      expect(diffSpy).toHaveBeenCalledWith(
        "请尽快完成今天的数学作业并签字。",
        chunks.join(""),
      );
      expect(container.querySelector('[data-testid="perf-assist-stream-preview"]')).toBeNull();
      expect(container.querySelectorAll("del").length).toBeGreaterThan(0);
      expect(container.querySelectorAll("ins").length).toBeGreaterThan(0);
    });

    it("点击停止生成触发 AbortError 时取消挂起帧、保留已累积文本并仅计算一次差异", async () => {
      const diffSpy = vi.mocked(computeInlineTextDiff);
      let emitDelta!: (delta: string) => void;

      mockStreamAIInlinePolish.mockImplementation(
        (_payload: unknown, opts: { signal?: AbortSignal; onDelta?: (delta: string) => void }) => {
          emitDelta = opts.onDelta ?? (() => {});
          return new Promise<{ reply: string }>((_resolvePromise, rejectPromise) => {
            opts.signal?.addEventListener("abort", () => {
              const abortErr = new Error("Aborted");
              abortErr.name = "AbortError";
              rejectPromise(abortErr);
            });
          });
        },
      );

      root = createRoot(container as unknown as Element);
      await act(async () => {
        root?.render(
          createElement(InlineTextAssistTrigger, {
            role: "teacher",
            scenario: "direct_message",
            value: "明天带齐数学课本和练习册。",
            onChange: vi.fn(),
            testIdPrefix: "abort-assist",
          }),
        );
      });

      await act(async () => {
        triggerClick(container.querySelector('[data-testid="abort-assist-preset-warmer_tone"]'));
      });

      // 推送分片但不触发动画帧（分片仍在合帧队列中），直接点击停止生成
      await act(async () => {
        emitDelta("各位家长好，明天请提醒孩子带齐");
        emitDelta("数学课本。");
      });

      expect(rafQueue.size).toBe(1);
      expect(diffSpy).toHaveBeenCalledTimes(0);

      await act(async () => {
        triggerClick(container.querySelector('[data-testid="abort-assist-stop"]'));
      });

      // 挂起动画帧应被取消，已累积文本进入审阅态并仅计算一次差异
      expect(globalThis.cancelAnimationFrame).toHaveBeenCalled();
      expect(rafQueue.size).toBe(0);
      expect(diffSpy).toHaveBeenCalledTimes(1);
      expect(diffSpy).toHaveBeenCalledWith(
        "明天带齐数学课本和练习册。",
        "各位家长好，明天请提醒孩子带齐数学课本。",
      );
      expect(container.querySelector('[data-testid="abort-assist-accept"]')).not.toBeNull();
    });

    it("首帧前结束或仅通过 res.reply 返回时取消挂起帧并一次性写入最终差异", async () => {
      const diffSpy = vi.mocked(computeInlineTextDiff);
      mockStreamAIInlinePolish.mockImplementation(
        async (_payload: unknown, opts: { onDelta?: (delta: string) => void }) => {
          opts.onDelta?.("  已润色后的精简正文  ");
          return { reply: "已润色后的精简正文" };
        },
      );

      root = createRoot(container as unknown as Element);
      await act(async () => {
        root?.render(
          createElement(InlineTextAssistTrigger, {
            role: "teacher",
            scenario: "direct_message",
            value: "原始正文内容",
            onChange: vi.fn(),
            testIdPrefix: "fast-assist",
          }),
        );
      });

      await act(async () => {
        triggerClick(container.querySelector('[data-testid="fast-assist-preset-concise_points"]'));
      });

      expect(rafQueue.size).toBe(0);
      expect(diffSpy).toHaveBeenCalledTimes(1);
      expect(diffSpy).toHaveBeenCalledWith("原始正文内容", "已润色后的精简正文");
      expect(container.querySelector('[data-testid="fast-assist-diff-body"]')?.textContent).toContain(
        "已润色后的精简正文",
      );
    });

    it("快速重启请求与无 requestAnimationFrame 环境微任务回退均不串写旧帧", async () => {
      const diffSpy = vi.mocked(computeInlineTextDiff);
      // 模拟非浏览器环境：移除 requestAnimationFrame / cancelAnimationFrame，走 rafBatcher 微任务回退
      delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      delete (globalThis as Record<string, unknown>).cancelAnimationFrame;

      const emitters: Array<(delta: string) => void> = [];
      const resolvers: Array<(v: { reply: string }) => void> = [];

      mockStreamAIInlinePolish.mockImplementation(
        (_payload: unknown, opts: { signal?: AbortSignal; onDelta?: (delta: string) => void }) => {
          emitters.push(opts.onDelta ?? (() => {}));
          return new Promise<{ reply: string }>((resolvePromise, rejectPromise) => {
            resolvers.push(resolvePromise);
            opts.signal?.addEventListener("abort", () => {
              const abortErr = new Error("Aborted");
              abortErr.name = "AbortError";
              rejectPromise(abortErr);
            });
          });
        },
      );

      root = createRoot(container as unknown as Element);
      await act(async () => {
        root?.render(
          createElement(InlineTextAssistTrigger, {
            role: "teacher",
            scenario: "direct_message",
            value: "请按时提交本周实践作业。",
            onChange: vi.fn(),
            testIdPrefix: "micro-assist",
          }),
        );
      });

      // 第一次请求开始并推送分片
      await act(async () => {
        triggerClick(container.querySelector('[data-testid="micro-assist-preset-warmer_tone"]'));
      });
      await act(async () => {
        emitters[0]("旧请求分片A");
        emitters[0]("旧请求分片B");
      });
      expect(diffSpy).toHaveBeenCalledTimes(0);

      // 快速触发第二次请求，旧请求应被取消且不污染新请求
      await act(async () => {
        triggerClick(container.querySelector('[data-testid="micro-assist-preset-concise_points"]'));
      });
      await act(async () => {
        emitters[0]("过期旧分片不应写入");
        emitters[1]("新请求精简");
        emitters[1]("正文。");
        await Promise.resolve();
      });

      const preview = container.querySelector('[data-testid="micro-assist-stream-preview"]');
      expect(preview?.textContent).toBe("新请求精简正文。");
      expect(diffSpy).toHaveBeenCalledTimes(0);

      await act(async () => {
        resolvers[1]({ reply: "新请求精简正文。" });
      });

      expect(diffSpy).toHaveBeenCalledTimes(1);
      expect(diffSpy).toHaveBeenCalledWith("请按时提交本周实践作业。", "新请求精简正文。");
    });

    it("家长角色行内 AI 辅助触发每日额度耗尽时，Toast 渲染家庭 AI 加量包按钮且点击后派发 OPEN_FAMILY_AI_PACK_EVENT", async () => {
      mockStreamAIInlinePolish.mockRejectedValueOnce(
        new ApiError(429, "今日 AI 调用次数已达上限", "AI_DAILY_QUOTA_EXCEEDED"),
      );

      const dispatchedEvents: Event[] = [];
      const handleOpenFamilyPack = (ev: Event) => {
        dispatchedEvents.push(ev);
      };
      window.addEventListener(OPEN_FAMILY_AI_PACK_EVENT, handleOpenFamilyPack);

      try {
        root = createRoot(container as unknown as Element);
        await act(async () => {
          root?.render(
            createElement(InlineTextAssistTrigger, {
              role: "parent",
              scenario: "parent_message",
              value: "老师您好，想了解孩子近期数学作业完成情况。",
              onChange: vi.fn(),
              testIdPrefix: "parent-quota-assist",
            }),
          );
        });

        const presetId = INLINE_TEXT_ASSIST_PRESETS.parent_message[0]?.id;
        expect(presetId).toBeTruthy();

        await act(async () => {
          triggerClick(
            container.querySelector(`[data-testid="parent-quota-assist-preset-${presetId}"]`),
          );
        });

        expect(mockToastError).toHaveBeenCalledTimes(1);
        const [message, options] = mockToastError.mock.calls[0] as [
          string,
          { action?: { label: string; onClick: () => void } } | undefined,
        ];
        expect(message).toContain("购买家庭 AI 加量包");
        expect(message).toContain("当前消息内容已完整保留");
        expect(options?.action?.label).toBe("购买家庭 AI 加量包");
        expect(typeof options?.action?.onClick).toBe("function");

        options?.action?.onClick();
        expect(dispatchedEvents).toHaveLength(1);
        expect(dispatchedEvents[0]?.type).toBe(OPEN_FAMILY_AI_PACK_EVENT);
      } finally {
        window.removeEventListener(OPEN_FAMILY_AI_PACK_EVENT, handleOpenFamilyPack);
      }
    });
  });
});
