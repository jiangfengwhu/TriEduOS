import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  act,
  createElement,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssignmentItem, SubmissionItem, TeacherCommentTemplate } from "@shared/types";

const {
  mockGradeSubmission,
  mockToastSuccess,
  mockToastError,
  mockToastWarning,
  mockToastInfo,
  mockPrivateCommentThreadRenders,
  mockPublicCommentThreadRenders,
  mockVoiceRecorderRenders,
  mockPreGradeShellRenders,
  mockStampCalls,
  mockSliderOnValueChangeRef,
  mockPublicAllowCommentsCallbackRef,
  mockArtDrawMemoSpy,
  mockArtDrawStampSpy,
} = vi.hoisted(() => ({
  mockGradeSubmission: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
  mockToastWarning: vi.fn(),
  mockToastInfo: vi.fn(),
  mockPrivateCommentThreadRenders: vi.fn(),
  mockPublicCommentThreadRenders: vi.fn(),
  mockVoiceRecorderRenders: vi.fn(),
  mockPreGradeShellRenders: vi.fn(),
  mockStampCalls: [] as Array<{ text?: string; seed?: string | number }>,
  mockSliderOnValueChangeRef: { current: null as ((vals: number[]) => void) | null },
  mockPublicAllowCommentsCallbackRef: { current: null as ((next: boolean) => void) | null },
  mockArtDrawMemoSpy: vi.fn(),
  mockArtDrawStampSpy: vi.fn(),
}));

vi.mock("@/api", async () => {
  const actual = await vi.importActual<typeof import("@/api")>("@/api");
  return {
    ...actual,
    gradeSubmission: mockGradeSubmission,
  };
});

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: mockToastSuccess,
    error: mockToastError,
    warning: mockToastWarning,
    info: mockToastInfo,
  },
}));

vi.mock("@/lib/ink/art-skeleton", async () => {
  const actual = await vi.importActual<typeof import("@/lib/ink/art-skeleton")>(
    "@/lib/ink/art-skeleton",
  );
  return {
    ...actual,
    memo: <T,>(key: string, fn: () => T): T => {
      mockArtDrawMemoSpy(key);
      return actual.memo(key, fn);
    },
  };
});

vi.mock("@/lib/ink/art/rubber-stamp", async () => {
  const actual = await vi.importActual<typeof import("@/lib/ink/art/rubber-stamp")>(
    "@/lib/ink/art/rubber-stamp",
  );
  return {
    ...actual,
    stamp: (...args: Parameters<typeof actual.stamp>) => {
      mockArtDrawStampSpy(...args);
      return actual.stamp(...args);
    },
  };
});

vi.mock("@/components/ui/stamp", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui/stamp")>(
    "@/components/ui/stamp",
  );
  const ActualStamp = actual.Stamp;
  const TrackedStamp = (props: ComponentProps<typeof ActualStamp>) => {
    mockStampCalls.push({ text: props.text, seed: props.seed });
    return createElement(ActualStamp, props);
  };
  return {
    ...actual,
    Stamp: TrackedStamp,
  };
});

vi.mock("@/components/ui/slider", () => ({
  Slider: ({
    value,
    onValueChange,
  }: {
    value?: number[];
    onValueChange?: (vals: number[]) => void;
  }) => {
    mockSliderOnValueChangeRef.current = onValueChange ?? null;
    return createElement("div", {
      "data-testid": "mock-score-slider",
      "data-value": String(value?.[0] ?? 0),
    });
  },
}));

vi.mock("@/components/ui/sticky-note", () => ({
  StickyNote: ({ children }: { children?: ReactNode }) => createElement("section", null, children),
  StickyNoteTitle: ({ children }: { children?: ReactNode }) =>
    createElement("header", null, children),
  StickyNoteContent: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
  StickyNoteFooter: ({ children }: { children?: ReactNode }) =>
    createElement("footer", null, children),
}));

vi.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  PopoverTrigger: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  PopoverContent: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
}));

vi.mock("@/components/ui/scroll-area", () => ({
  ScrollArea: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onClick,
    ...rest
  }: {
    children?: ReactNode;
    onClick?: () => void;
    [k: string]: unknown;
  }) => createElement("button", { onClick, ...rest }, children),
}));

vi.mock("@/components/ui/input", () => ({
  Input: (props: Record<string, unknown>) => createElement("input", props),
}));

vi.mock("@/components/ui/textarea", () => ({
  Textarea: (props: Record<string, unknown>) => createElement("textarea", props),
}));

vi.mock("@/components/ui/label", () => ({
  Label: ({ children, ...rest }: { children?: ReactNode; [k: string]: unknown }) =>
    createElement("label", rest, children),
}));

vi.mock("@/components/ui/badge", () => ({
  Badge: ({ children }: { children?: ReactNode }) => createElement("span", null, children),
}));

vi.mock("@/features/agent/InlineStructuredDraftShell", () => ({
  InlineStructuredDraftShell: () => {
    mockPreGradeShellRenders();
    return createElement("div", { "data-testid": "mock-pregrade-shell" });
  },
}));

vi.mock("@/features/agent/InlineTextAssistTrigger", () => ({
  InlineTextAssistTrigger: ({ contextHint }: { contextHint?: string }) =>
    createElement("div", { "data-testid": "mock-text-assist", "data-hint": contextHint ?? "" }),
}));

vi.mock("@/features/shared/VoiceAudioBubble", () => ({
  VoiceAudioBubble: () => createElement("div", { "data-testid": "mock-voice-bubble" }),
}));

vi.mock("@/features/shared/VoiceRecorderBar", () => ({
  VoiceRecorderBar: () => {
    mockVoiceRecorderRenders();
    return createElement("div", { "data-testid": "mock-voice-recorder" });
  },
}));

vi.mock("@/features/shared/ClassCommentThread", () => ({
  ClassCommentThread: ({
    targetType,
    targetId,
    onAllowCommentsChanged,
  }: {
    targetType: string;
    targetId: string;
    onAllowCommentsChanged?: (next: boolean) => void;
  }) => {
    if (targetType === "submission") {
      mockPrivateCommentThreadRenders(targetId);
    } else if (targetType === "assignment") {
      mockPublicCommentThreadRenders(targetId);
      mockPublicAllowCommentsCallbackRef.current = onAllowCommentsChanged ?? null;
    }
    return createElement("div", {
      "data-testid": `mock-comment-thread-${targetType}`,
      "data-target-id": targetId,
    });
  },
}));

import { Stamp } from "@/components/ui/stamp";
import { RedPenGradingPanel } from "@/features/teacher/TeacherRedPenGradingPanel";

// =================== 轻量级内存 DOM 垫片（供 React 19 createRoot 在 Node 环境运行） ===================

type EventListenerFn = (event: Record<string, unknown>) => void;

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
  style: Record<string, string> = {};
  value = "";
  defaultValue = "";
  innerHTML = "";
  private listeners = new Map<string, Set<EventListenerFn>>();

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

  addEventListener(type: string, fn: EventListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(event: Record<string, unknown>): boolean {
    const type = String(event.type ?? "");
    const fns = this.listeners.get(type);
    if (fns) {
      for (const fn of fns) fn(event);
    }
    return true;
  }

  querySelectorAll(predicate: (el: MiniElement) => boolean): MiniElement[] {
    const results: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (predicate(child)) results.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return results;
  }

  queryById(id: string): MiniElement | null {
    return this.querySelectorAll((el) => el.getAttribute("id") === id)[0] ?? null;
  }
}

class MiniDocument {
  nodeType = 9;
  documentElement: MiniElement;
  head: MiniElement;
  body: MiniElement;
  defaultView: Record<string, unknown>;

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.defaultView = {
      document: this,
      HTMLElement: MiniElement,
      SVGElement: MiniElement,
      HTMLIFrameElement: class {},
      Node: MiniNode,
      Element: MiniElement,
      Event: class MiniEvent {
        type: string;
        constructor(type: string) {
          this.type = type;
        }
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      navigator: { userAgent: "vitest-node" },
    };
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

  createComment(_data: string): MiniNode {
    return new MiniNode(8, this);
  }

  getElementById(id: string): MiniElement | null {
    return this.documentElement.queryById(id);
  }

  querySelector(_selector: string): MiniElement | null {
    return null;
  }

  addEventListener(): void {}

  removeEventListener(): void {}
}

function makeAssignment(overrides: Partial<AssignmentItem> = {}): AssignmentItem {
  return {
    id: "asg-redpen-1",
    classId: "cls-1",
    titleZh: "二次函数综合应用练习",
    description: "请写出完整推导过程",
    maxScore: 100,
    dueAt: "2026-12-31T12:00:00Z",
    status: "published",
    allowComments: true,
    rubric: [
      { criterion: "建模列式", maxPoints: 40 },
      { criterion: "计算推导", maxPoints: 60 },
    ],
    createdAt: "2026-12-20T00:00:00Z",
    ...overrides,
  } as AssignmentItem;
}

function makeSubmission(overrides: Partial<SubmissionItem> = {}): SubmissionItem {
  return {
    id: "sub-stu-1",
    assignmentId: "asg-redpen-1",
    studentId: "stu-1",
    studentName: "张小明",
    content: "设顶点式 y = a(x-h)^2 + k ...",
    status: "submitted",
    score: 85,
    feedback: "步骤清晰",
    submittedAt: "2026-12-25T10:00:00Z",
    ...overrides,
  } as SubmissionItem;
}

describe("红笔批改面板：Stamp 种子稳定化与子区域/评论流重渲染隔离回归", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;
  let prevGlobals: Record<string, unknown> = {};

  beforeEach(() => {
    vi.clearAllMocks();
    mockStampCalls.length = 0;
    mockSliderOnValueChangeRef.current = null;
    mockPublicAllowCommentsCallbackRef.current = null;
    mockGradeSubmission.mockResolvedValue({ submission: {} });

    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);

    const g = globalThis as Record<string, unknown>;
    prevGlobals = {
      IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
      window: g.window,
      document: g.document,
      Node: g.Node,
      Element: g.Element,
      HTMLElement: g.HTMLElement,
      SVGElement: g.SVGElement,
      HTMLIFrameElement: g.HTMLIFrameElement,
    };
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.window = doc.defaultView;
    g.document = doc;
    g.Node = MiniNode;
    g.Element = MiniElement;
    g.HTMLElement = MiniElement;
    g.SVGElement = MiniElement;
    g.HTMLIFrameElement = class {};
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    const g = globalThis as Record<string, unknown>;
    for (const [k, v] of Object.entries(prevGlobals)) {
      if (v === undefined) delete g[k];
      else g[k] = v;
    }
  });

  it("Stamp 经过 React.memo 与 useMemo 包装：父组件无关状态更新和非路径属性变更均不重算手绘 SVG", async () => {
    // 直接验证真实的 Stamp（透过 vi.importActual）
    const { Stamp: RealStamp } = await vi.importActual<typeof import("@/components/ui/stamp")>(
      "@/components/ui/stamp",
    );
    expect((RealStamp as unknown as { $$typeof?: symbol }).$$typeof).toBe(Symbol.for("react.memo"));

    let bumpParentTick: (() => void) | null = null;
    let toggleClassName: (() => void) | null = null;

    function Host() {
      const [tick, setTick] = useState(0);
      const [extraClass, setExtraClass] = useState("opacity-100");
      bumpParentTick = () => setTick((t) => t + 1);
      toggleClassName = () => setExtraClass((c) => (c === "opacity-100" ? "opacity-90" : "opacity-100"));
      return createElement(
        "div",
        { "data-tick": String(tick) },
        createElement(RealStamp, {
          text: "85/100",
          shape: "round",
          ink: "red",
          size: 64,
          tilt: -8,
          seed: "stable-unit-seed-1",
          className: extraClass,
        }),
      );
    }

    root = createRoot(container as unknown as Element);
    await act(async () => {
      root!.render(createElement(Host));
    });

    const initialMemoCalls = mockArtDrawMemoSpy.mock.calls.length;
    const initialStampCalls = mockArtDrawStampSpy.mock.calls.length;
    expect(initialMemoCalls).toBe(1);

    // 1. 父组件无关状态连续更新 20 次：React.memo 阻断 Stamp 重渲染
    await act(async () => {
      for (let i = 0; i < 20; i++) {
        bumpParentTick?.();
      }
    });
    expect(mockArtDrawMemoSpy.mock.calls.length).toBe(initialMemoCalls);
    expect(mockArtDrawStampSpy.mock.calls.length).toBe(initialStampCalls);

    // 2. 仅变更非路径属性 className：Stamp 重渲染但 useMemo 跳过 memo()/stamp() 重算
    await act(async () => {
      toggleClassName?.();
    });
    expect(mockArtDrawMemoSpy.mock.calls.length).toBe(initialMemoCalls);
    expect(mockArtDrawStampSpy.mock.calls.length).toBe(initialStampCalls);

    // Suppress unused import lint if needed
    expect(Stamp).toBeDefined();
  });

  it("滑块从 0 连续拖拽至 100 分时，两处 ClassCommentThread 与语音/AI预批区保持 0 次重渲染，Stamp 种子恒定且最终分值与 ⌘↵ 保存一致", async () => {
    const assignment = makeAssignment();
    const submission1 = makeSubmission({ id: "sub-stu-1", studentName: "张小明", score: 85 });
    const submission2 = makeSubmission({
      id: "sub-stu-2",
      studentName: "李小红",
      score: 72,
      feedback: "继续加油",
    });

    const guardWrite = vi.fn(() => true);
    const onCommentTemplatesChange = vi.fn();
    const onReturnForRevision = vi.fn(async () => true);
    const onOpenReleaseDialog = vi.fn();
    const onSubmissionGraded = vi.fn();
    const onAllowCommentsChanged = vi.fn();
    const commentTemplates: TeacherCommentTemplate[] = [];
    const gradingDraftCacheRef = { current: new Map() } as RefObject<Map<string, never>>;
    const saveGradeActionRef = { current: null as (() => Promise<void>) | null };

    let setActiveSub: ((sub: SubmissionItem) => void) | null = null;

    function Harness() {
      const [activeSub, _setActiveSub] = useState<SubmissionItem>(submission1);
      setActiveSub = _setActiveSub;
      return createElement(RedPenGradingPanel, {
        gradingAssignment: assignment,
        activeSubmission: activeSub,
        currentUserId: "teacher-1",
        commentTemplates,
        onCommentTemplatesChange,
        guardWrite,
        gradingDraftCacheRef: gradingDraftCacheRef as never,
        saveGradeActionRef,
        onReturnForRevision,
        onOpenReleaseDialog,
        onSubmissionGraded,
        onAllowCommentsChanged,
      });
    }

    root = createRoot(container as unknown as Element);
    await act(async () => {
      root!.render(createElement(Harness));
    });

    // 初始挂载各渲染 1 次
    expect(mockPrivateCommentThreadRenders).toHaveBeenCalledTimes(1);
    expect(mockPublicCommentThreadRenders).toHaveBeenCalledTimes(1);
    expect(mockVoiceRecorderRenders).toHaveBeenCalledTimes(1);
    expect(mockPreGradeShellRenders).toHaveBeenCalledTimes(1);
    expect(mockStampCalls[mockStampCalls.length - 1]).toEqual({
      text: "85/100",
      seed: "score-stamp-sub-stu-1",
    });
    const initialPublicCb = mockPublicAllowCommentsCallbackRef.current;
    expect(typeof initialPublicCb).toBe("function");

    // 连续触发 0 -> 100 分的滑块拖拽变更（101 帧）
    for (let score = 0; score <= 100; score++) {
      await act(async () => {
        mockSliderOnValueChangeRef.current?.([score]);
      });
    }

    // 两处 ClassCommentThread 与语音区、AI预批区均 0 次额外重渲染
    expect(mockPrivateCommentThreadRenders).toHaveBeenCalledTimes(1);
    expect(mockPublicCommentThreadRenders).toHaveBeenCalledTimes(1);
    expect(mockVoiceRecorderRenders).toHaveBeenCalledTimes(1);
    expect(mockPreGradeShellRenders).toHaveBeenCalledTimes(1);
    expect(mockPublicAllowCommentsCallbackRef.current).toBe(initialPublicCb);

    // 所有 Stamp 渲染期间 seed 恒定为 score-stamp-sub-stu-1，绝不随 scoreInput 变动
    expect(mockStampCalls.length).toBeGreaterThan(1);
    for (const call of mockStampCalls) {
      expect(call.seed).toBe("score-stamp-sub-stu-1");
    }
    // 最终 Stamp 文案与数字输入框同步到 100
    expect(mockStampCalls[mockStampCalls.length - 1]?.text).toBe("100/100");
    const scoreNumberInput = container.queryById("redpen-score");
    expect(String(scoreNumberInput?.value)).toBe("100");

    // 快捷键 ⌘↵ 保存（saveGradeActionRef.current）提交实时 scoreInput = 100
    await act(async () => {
      await saveGradeActionRef.current?.();
    });
    expect(mockGradeSubmission).toHaveBeenCalledTimes(1);
    expect(mockGradeSubmission.mock.calls[0]?.[0]).toBe("sub-stu-1");
    expect(mockGradeSubmission.mock.calls[0]?.[1]).toMatchObject({
      score: 100,
      feedback: "步骤清晰",
    });
    expect(onSubmissionGraded).toHaveBeenCalledWith(
      "sub-stu-1",
      expect.objectContaining({ score: 100, status: "graded" }),
    );

    // 切换至下一份学生提交 sub-stu-2：Stamp 种子与分值立即同步到新学生（72/100）
    mockStampCalls.length = 0;
    await act(async () => {
      setActiveSub?.(submission2);
    });
    expect(mockStampCalls[mockStampCalls.length - 1]).toEqual({
      text: "72/100",
      seed: "score-stamp-sub-stu-2",
    });
    expect(String(container.queryById("redpen-score")?.value)).toBe("72");
  });

  it("源码契约：stamp.tsx 与 TeacherAssignmentsView.tsx 满足记忆化、稳定种子、useDeferredValue 与主工作区布局规范", () => {
    const stampSrc = readFileSync(
      resolve(process.cwd(), "src/client/components/ui/stamp.tsx"),
      "utf8",
    );
    expect(stampSrc).toContain("React.memo(function Stamp(");
    expect(stampSrc).toContain("React.useMemo(");

    const viewSrc = readFileSync(
      resolve(process.cwd(), "src/client/features/teacher/TeacherRedPenGradingPanel.tsx"),
      "utf8",
    );
    expect(viewSrc).not.toContain("seed={`score-stamp-${scoreInput}`}");
    expect(viewSrc).toContain("`score-stamp-${activeSubmission?.id ?? gradingAssignment.id}`");
    expect(viewSrc).toContain("useDeferredValue(scoreInput)");
    expect(viewSrc).toContain("const RedPenRubricSection = memo(");
    expect(viewSrc).toContain("const RedPenCommentBankPopover = memo(");
    expect(viewSrc).toContain("const RedPenFeedbackSection = memo(");
    expect(viewSrc).toContain("const RedPenVoiceFeedbackSection = memo(");
    expect(viewSrc).toContain("const RedPenCommentThreadsSection = memo(");
    expect(viewSrc).toContain("const handlePublicAllowCommentsChanged = useCallback(");
  });
});
