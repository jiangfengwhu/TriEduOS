import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createContext, createElement, useContext, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeGraphNode, MistakeNotebookItem } from "@shared/types";

const {
  mockFetchStudentKnowledgeGraph,
  mockFetchStudentProgress,
  mockListStudentMistakes,
  mockListDueStudentMistakes,
  mockGetStudentMistakeReviewStats,
  mockCreateStudentMistake,
  mockUpdateStudentMistake,
  mockFetchWorkbenchTextbooks,
  mockFetchTextbooks,
  mockFetchTextbookDetail,
  passthrough,
} = vi.hoisted(() => {
  const makePassthrough = (tag = "div") => {
    const Comp = ({
      children,
      onClick,
      onChange,
      onSubmit,
      value,
      disabled,
      type,
      placeholder,
      id,
      className,
      title,
      role,
      ...props
    }: {
      children?: ReactNode;
      onClick?: (...args: unknown[]) => void;
      onChange?: (...args: unknown[]) => void;
      onSubmit?: (...args: unknown[]) => void;
      value?: string;
      disabled?: boolean;
      type?: string;
      placeholder?: string;
      id?: string;
      className?: string;
      title?: string;
      role?: string;
      [key: string]: unknown;
    }) => {
      const domProps: Record<string, unknown> = {};
      if (id !== undefined) domProps.id = id;
      if (className !== undefined) domProps.className = className;
      if (value !== undefined) domProps.value = value;
      if (disabled !== undefined) domProps.disabled = disabled;
      if (type !== undefined) domProps.type = type;
      if (placeholder !== undefined) domProps.placeholder = placeholder;
      if (title !== undefined) domProps.title = title;
      if (role !== undefined) domProps.role = role;
      if (onClick) domProps.onClick = onClick;
      if (onChange) domProps.onChange = onChange;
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
    mockFetchStudentKnowledgeGraph: vi.fn(),
    mockFetchStudentProgress: vi.fn(),
    mockListStudentMistakes: vi.fn(),
    mockListDueStudentMistakes: vi.fn(),
    mockGetStudentMistakeReviewStats: vi.fn(),
    mockCreateStudentMistake: vi.fn(),
    mockUpdateStudentMistake: vi.fn(),
    mockFetchWorkbenchTextbooks: vi.fn(),
    mockFetchTextbooks: vi.fn(),
    mockFetchTextbookDetail: vi.fn(),
    passthrough: makePassthrough,
  };
});

vi.mock("@/api", async () => {
  const actual = await vi.importActual<typeof import("../src/client/lib/api")>(
    "../src/client/lib/api",
  );
  return {
    ...actual,
    fetchStudentKnowledgeGraph: (...args: unknown[]) => mockFetchStudentKnowledgeGraph(...args),
    fetchStudentProgress: (...args: unknown[]) => mockFetchStudentProgress(...args),
    listStudentMistakes: (...args: unknown[]) => mockListStudentMistakes(...args),
    listDueStudentMistakes: (...args: unknown[]) => mockListDueStudentMistakes(...args),
    getStudentMistakeReviewStats: (...args: unknown[]) => mockGetStudentMistakeReviewStats(...args),
    createStudentMistake: (...args: unknown[]) => mockCreateStudentMistake(...args),
    updateStudentMistake: (...args: unknown[]) => mockUpdateStudentMistake(...args),
    fetchWorkbenchTextbooks: (...args: unknown[]) => mockFetchWorkbenchTextbooks(...args),
    fetchTextbooks: (...args: unknown[]) => mockFetchTextbooks(...args),
    fetchTextbookDetail: (...args: unknown[]) => mockFetchTextbookDetail(...args),
  };
});

vi.mock("@/core", () => ({
  useI18nNamespace: () => ({
    locale: "zh-CN",
    tn: (_key: string, fallback: string, params?: Record<string, string | number>) => {
      if (!params) return fallback;
      return Object.entries(params).reduce(
        (acc, [k, v]) => acc.replaceAll(`{${k}}`, String(v)),
        fallback,
      );
    },
  }),
}));

vi.mock("@/i18n/context", () => ({
  useI18n: () => ({ locale: "zh-CN" }),
}));

vi.mock("@/features/agent/GlobalAssistantContext", () => ({
  useGlobalAssistantExamLocked: () => false,
  useRegisterAssistantContext: () => undefined,
  openGlobalAssistant: () => undefined,
}));

vi.mock("@/features/shared/workbench-primitives", () => ({
  useRoleSandboxWriteGuard: () => ({ guardWrite: () => true }),
  WorkbenchSectionSkeleton: passthrough("div"),
}));

vi.mock("@/lib/use-agent-workspace-refresh", () => ({
  useAgentWorkspaceRefresh: () => undefined,
}));

vi.mock("@/components/ui/alert", () => ({
  Alert: passthrough("div"),
  AlertDescription: passthrough("div"),
  AlertTitle: passthrough("div"),
}));
vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-testid": "mock-alert-dialog" }, children) : null,
  AlertDialogAction: passthrough("button"),
  AlertDialogCancel: passthrough("button"),
  AlertDialogContent: passthrough("div"),
  AlertDialogDescription: passthrough("div"),
  AlertDialogFooter: passthrough("div"),
  AlertDialogHeader: passthrough("div"),
  AlertDialogTitle: passthrough("div"),
}));
vi.mock("@/components/ui/badge", () => ({ Badge: passthrough("span") }));
vi.mock("@/components/ui/button", () => ({ Button: passthrough("button") }));
vi.mock("@/components/ui/chart", () => ({
  AreaChart: () => createElement("div", { "data-testid": "mock-area-chart" }),
  BarChart: () => createElement("div", { "data-testid": "mock-bar-chart" }),
  ChartContainer: passthrough("div"),
}));
vi.mock("@/components/ui/collapsible", () => ({
  Collapsible: passthrough("div"),
  CollapsibleContent: passthrough("div"),
  CollapsibleTrigger: passthrough("div"),
}));
vi.mock("@/components/ui/empty", () => ({
  Empty: passthrough("div"),
  EmptyDescription: passthrough("div"),
  EmptyHeader: passthrough("div"),
  EmptyMedia: passthrough("div"),
  EmptyTitle: passthrough("div"),
}));
vi.mock("@/components/ui/flip-card", () => ({
  FlipCard: passthrough("div"),
  FlipCardBack: passthrough("div"),
  FlipCardFront: passthrough("div"),
  FlipCardTrigger: passthrough("button"),
}));
vi.mock("@/components/ui/index-card", () => ({
  IndexCard: passthrough("div"),
  IndexCardContent: passthrough("div"),
  IndexCardFooter: passthrough("div"),
  IndexCardHeader: passthrough("div"),
  IndexCardTitle: passthrough("h3"),
}));
vi.mock("@/components/ui/input", () => ({ Input: passthrough("input") }));
vi.mock("@/components/ui/label", () => ({ Label: passthrough("label") }));
vi.mock("@/components/ui/paper", () => ({ Paper: passthrough("div") }));
vi.mock("@/components/ui/progress", () => ({ Progress: passthrough("div") }));
vi.mock("@/components/ui/rich-markdown-math", () => ({
  RichMarkdownMath: ({ content }: { content: string }) => createElement("span", null, content),
}));
vi.mock("@/components/ui/scroll-cue-container", () => ({
  ScrollCueContainer: passthrough("div"),
}));
vi.mock("@/components/ui/seal", () => ({ Seal: passthrough("span") }));
vi.mock("@/components/ui/separator", () => ({ Separator: passthrough("hr") }));
vi.mock("@/components/ui/sheet", () => ({
  Sheet: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-testid": "mock-sheet" }, children) : null,
  SheetContent: passthrough("div"),
  SheetDescription: passthrough("p"),
  SheetHeader: passthrough("div"),
  SheetTitle: passthrough("h2"),
}));
vi.mock("@/components/ui/sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/components/ui/stamp", () => ({ Stamp: passthrough("span") }));
vi.mock("@/components/ui/sticky-note", () => ({
  StickyNote: passthrough("div"),
  StickyNoteContent: passthrough("div"),
  StickyNoteTitle: passthrough("div"),
}));
vi.mock("@/components/ui/tally", () => ({ Tally: passthrough("span") }));
vi.mock("@/components/ui/textarea", () => ({ Textarea: passthrough("textarea") }));
vi.mock("@/components/ui/select", () => {
  const SelectCtx = createContext<{
    value?: string;
    onValueChange?: (v: string) => void;
    disabled?: boolean;
  }>({});
  return {
    Select: ({
      value,
      onValueChange,
      disabled,
      children,
    }: {
      value?: string;
      onValueChange?: (v: string) => void;
      disabled?: boolean;
      children?: ReactNode;
    }) =>
      createElement(SelectCtx.Provider, { value: { value, onValueChange, disabled } }, children),
    SelectTrigger: ({
      children,
      ...props
    }: {
      children?: ReactNode;
      [key: string]: unknown;
    }) => {
      const ctx = useContext(SelectCtx);
      return createElement(
        "div",
        {
          "data-testid": props["data-testid"],
          "data-value": ctx.value,
          "data-disabled": ctx.disabled ? "true" : "false",
        },
        children,
      );
    },
    SelectValue: ({ placeholder }: { placeholder?: string }) =>
      createElement("span", null, placeholder ?? ""),
    SelectContent: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
    SelectItem: ({ value, children }: { value: string; children?: ReactNode }) => {
      const ctx = useContext(SelectCtx);
      return createElement(
        "button",
        {
          type: "button",
          "data-select-item-value": value,
          disabled: ctx.disabled,
          onClick: () => ctx.onValueChange?.(value),
        },
        children,
      );
    },
  };
});
vi.mock("@/components/ui/tabs", () => {
  const TabsCtx = createContext<{ value: string; onValueChange?: (v: string) => void }>({
    value: "catalog",
  });
  return {
    Tabs: ({
      value,
      onValueChange,
      children,
    }: {
      value: string;
      onValueChange?: (v: string) => void;
      children?: ReactNode;
    }) => createElement(TabsCtx.Provider, { value: { value, onValueChange } }, children),
    TabsList: passthrough("div"),
    TabsTrigger: ({
      value,
      children,
      ...props
    }: {
      value: string;
      children?: ReactNode;
      [key: string]: unknown;
    }) => {
      const ctx = useContext(TabsCtx);
      return createElement(
        "button",
        {
          type: "button",
          "data-testid": props["data-testid"],
          onClick: () => ctx.onValueChange?.(value),
        },
        children,
      );
    },
    TabsContent: ({ value, children }: { value: string; children?: ReactNode }) => {
      const ctx = useContext(TabsCtx);
      return ctx.value === value ? createElement("div", null, children) : null;
    },
  };
});
vi.mock("@/features/agent/InlineStructuredDraftShell", () => ({
  InlineStructuredDraftShell: () => null,
}));

// Lightweight DOM shim for React 19 in Node Vitest
class FakeNode {
  nodeType: number;
  nodeName: string;
  tagName: string;
  ownerDocument: unknown = null;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  attributes = new Map<string, string>();
  listeners = new Map<string, Set<(e: unknown) => void>>();
  value = "";
  checked = false;
  disabled = false;
  style: Record<string, string> = {};
  textData = "";

  constructor(nodeName: string, nodeType = 1) {
    this.nodeName = nodeName.toUpperCase();
    this.tagName = this.nodeName;
    this.nodeType = nodeType;
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.textData;
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    if (this.nodeType === 3) {
      this.textData = String(v ?? "");
    } else {
      this.childNodes = [];
      if (v) {
        const tn = new FakeNode("#text", 3);
        tn.textData = String(v);
        tn.parentNode = this;
        this.childNodes.push(tn);
      }
    }
  }
  get nodeValue(): string {
    return this.textData;
  }
  set nodeValue(v: string) {
    this.textData = String(v ?? "");
  }
  appendChild(child: FakeNode) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child: FakeNode, ref: FakeNode | null) {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx === -1) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  removeChild(child: FakeNode) {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, String(value));
    if (name === "value") this.value = String(value);
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(event: { type: string; target?: unknown; currentTarget?: unknown; bubbles?: boolean }) {
    event.target = event.target ?? this;
    const visit = (node: FakeNode | null) => {
      if (!node) return;
      event.currentTarget = node;
      const fns = node.listeners.get(event.type);
      if (fns) {
        for (const fn of Array.from(fns)) fn(event);
      }
      if (event.bubbles) {
        visit(node.parentNode);
      }
    };
    visit(this);
    return true;
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? this.parentNode.childNodes[idx + 1] ?? null : null;
  }
  contains(other: FakeNode | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  querySelectorAll(selector: string): FakeNode[] {
    const out: FakeNode[] = [];
    const visit = (n: FakeNode) => {
      for (const c of n.childNodes) {
        if (matchesSimpleSelector(c, selector)) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }
  querySelector(selector: string): FakeNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  focus() {}
  scrollIntoView() {}
}

function matchesSimpleSelector(node: FakeNode, selector: string): boolean {
  if (node.nodeType !== 1) return false;
  const trimmed = selector.trim();
  const attrMatch = /^\[([a-zA-Z0-9_-]+)="([^"]+)"\]$/.exec(trimmed);
  if (attrMatch) {
    return node.getAttribute(attrMatch[1]) === attrMatch[2];
  }
  return node.tagName === trimmed.toUpperCase();
}

function installFakeDom() {
  const rootBody = new FakeNode("body");
  const docEl = new FakeNode("html");
  docEl.appendChild(rootBody);
  const fakeDoc: Record<string, unknown> = {
    nodeType: 9,
    documentElement: docEl,
    body: rootBody,
    activeElement: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    getElementById: () => null,
    querySelector: (sel: string) => rootBody.querySelector(sel),
    querySelectorAll: (sel: string) => rootBody.querySelectorAll(sel),
  };
  fakeDoc.createElement = (tag: string) => {
    const n = new FakeNode(tag, 1);
    n.ownerDocument = fakeDoc;
    return n;
  };
  fakeDoc.createElementNS = (_ns: string, tag: string) => {
    const n = new FakeNode(tag, 1);
    n.ownerDocument = fakeDoc;
    return n;
  };
  fakeDoc.createTextNode = (text: string) => {
    const n = new FakeNode("#text", 3);
    n.ownerDocument = fakeDoc;
    n.textData = String(text ?? "");
    return n;
  };
  rootBody.ownerDocument = fakeDoc;
  docEl.ownerDocument = fakeDoc;
  class FakeHTMLIFrameElement {}
  class FakeShadowRoot {}
  const fakeWin = {
    document: fakeDoc,
    HTMLElement: FakeNode,
    Element: FakeNode,
    Node: FakeNode,
    HTMLIFrameElement: FakeHTMLIFrameElement,
    ShadowRoot: FakeShadowRoot,
    location: { hash: "", pathname: "/", search: "", href: "http://localhost/" },
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    getSelection: () => null,
  };
  fakeDoc.defaultView = fakeWin;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).HTMLElement = FakeNode;
  (globalThis as Record<string, unknown>).Element = FakeNode;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = FakeHTMLIFrameElement;
  (globalThis as Record<string, unknown>).ShadowRoot = FakeShadowRoot;
  (globalThis as Record<string, unknown>).Node = FakeNode;
  return { rootBody, fakeDoc };
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

function clickNode(node: FakeNode | null) {
  if (!node) throw new Error("Expected node to click");
  node.dispatchEvent({ type: "click", bubbles: true });
}

function makeMistake(overrides: Partial<MistakeNotebookItem> = {}): MistakeNotebookItem {
  return {
    id: "mst_1",
    studentUserId: "stu_1",
    classId: null,
    courseId: null,
    assignmentId: null,
    submissionId: null,
    subject: "数学",
    knowledgePoint: "配方法解一元二次方程",
    questionText: "用配方法解方程 x^2 - 6x + 5 = 0",
    studentAnswer: "x = 2",
    correctAnswer: "x1 = 1, x2 = 5",
    errorReason: "配方常数项漏加",
    difficulty: "medium",
    masteryStatus: "unmastered",
    notes: "两边同时加一次项系数一半的平方",
    sourceType: "manual",
    practiceCount: 0,
    lastPracticedAt: null,
    textbookId: "tb_math_9a",
    chapterId: "ch_21_1",
    sourcePage: 28,
    textbookTitle: "九年级数学上册",
    chapterTitle: "第21章 一元二次方程",
    createdAt: "2027-01-01T00:00:00Z",
    updatedAt: "2027-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("Textbook deep-link, mistake source capsule, and KG chapter linkage", () => {
  let root: Root | null = null;
  let container: FakeNode | null = null;

  beforeEach(() => {
    const { rootBody, fakeDoc } = installFakeDom();
    container = new FakeNode("div");
    container.ownerDocument = fakeDoc;
    rootBody.appendChild(container);
    vi.clearAllMocks();
    mockListDueStudentMistakes.mockResolvedValue({ items: [] });
    mockGetStudentMistakeReviewStats.mockResolvedValue({
      reviewedToday: 0,
      streakDays: 0,
      last7Days: [],
    });
    mockFetchWorkbenchTextbooks.mockResolvedValue({
      items: [
        {
          id: "wb_1",
          textbook: {
            id: "tb_math_9a",
            titleZh: "九年级数学上册",
            titleEn: "Grade 9 Math",
          },
        },
      ],
      total: 1,
    });
    mockFetchTextbooks.mockResolvedValue({ textbooks: [] });
    mockFetchTextbookDetail.mockResolvedValue({
      textbook: { id: "tb_math_9a", titleZh: "九年级数学上册" },
      chapters: [
        {
          id: "ch_21_1",
          code: "第21章",
          titleZh: "一元二次方程",
          startPage: 24,
          children: [],
        },
      ],
    });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container = null;
  });

  it("formats textbook source labels and parses positive page numbers", async () => {
    const {
      formatMistakeTextbookSourceLabel,
      parseOptionalPositivePage,
      flattenTextbookChapterOptions,
    } = await import("../src/client/features/student/StudentMistakesView");

    expect(
      formatMistakeTextbookSourceLabel(
        {
          textbookId: "tb_1",
          chapterId: "ch_1",
          sourcePage: 28,
          textbookTitle: "九年级数学上册",
          chapterTitle: "一元二次方程",
        },
        "zh-CN",
      ),
    ).toBe("九年级数学上册 · 一元二次方程 · 第 28 页");

    expect(formatMistakeTextbookSourceLabel({}, "zh-CN")).toBeNull();
    expect(parseOptionalPositivePage("42")).toBe(42);
    expect(parseOptionalPositivePage("0")).toBeNull();
    expect(parseOptionalPositivePage("-3")).toBeNull();
    expect(parseOptionalPositivePage("")).toBeNull();

    const flat = flattenTextbookChapterOptions([
      {
        id: "ch_1",
        textbookId: "tb_1",
        parentId: null,
        sortOrder: 1,
        nodeType: "unit",
        code: "第21章",
        titleZh: "一元二次方程",
        titleEn: "Quadratic",
        curriculumStandard: "",
        learningObjectives: "",
        keyPoints: [],
        startPage: 24,
        endPage: 40,
        children: [],
      },
    ]);
    expect(flat[0]?.label).toContain("第21章 一元二次方程");
    expect(flat[0]?.startPage).toBe(24);
  });

  it("renders textbook source capsule and triggers in-app jump with textbookId/chapterId/pageNumber", async () => {
    const { StudentMistakesView } = await import(
      "../src/client/features/student/StudentMistakesView"
    );
    const onOpenTextbook = vi.fn();
    mockListStudentMistakes.mockResolvedValue({
      mistakes: [makeMistake()],
    });

    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(
        createElement(StudentMistakesView, {
          userId: "stu_1",
          onOpenTextbook,
        }),
      );
      await flushMicrotasks();
    });

    const capsule = container!.querySelector('[data-testid="mistake-textbook-source-mst_1"]');
    expect(capsule).not.toBeNull();
    expect(capsule?.textContent).toContain("九年级数学上册 · 第21章 一元二次方程 · 第 28 页");

    const jumpBtn = container!.querySelector('[data-testid="mistake-open-textbook-btn-mst_1"]');
    expect(jumpBtn).not.toBeNull();
    expect(jumpBtn?.textContent).toContain("翻回教材原页");

    await act(async () => {
      clickNode(jumpBtn);
    });

    expect(onOpenTextbook).toHaveBeenCalledTimes(1);
    expect(onOpenTextbook).toHaveBeenCalledWith(
      expect.objectContaining({
        textbookId: "tb_math_9a",
        chapterId: "ch_21_1",
        pageNumber: 28,
      }),
    );
  });

  it("filters sub-skill mistakes when navigated from Knowledge Graph with chapterId", async () => {
    const { StudentMistakesView } = await import(
      "../src/client/features/student/StudentMistakesView"
    );
    mockListStudentMistakes.mockResolvedValue({
      mistakes: [
        makeMistake({
          id: "mst_subskill",
          knowledgePoint: "配方法解一元二次方程",
          chapterId: "ch_21_1",
        }),
        makeMistake({
          id: "mst_other",
          knowledgePoint: "圆周角定理",
          textbookId: "tb_math_9a",
          chapterId: "ch_24_1",
        }),
      ],
    });

    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(
        createElement(StudentMistakesView, {
          userId: "stu_1",
          initialFilter: {
            subject: "数学",
            knowledgePoint: "一元二次方程",
            nodeId: "kn_ch21",
            textbookId: "tb_math_9a",
            chapterId: "ch_21_1",
            chapterTitle: "一元二次方程",
          },
        }),
      );
      await flushMicrotasks();
    });

    expect(container!.querySelector('[data-testid="mistake-catalog-card-mst_subskill"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="mistake-catalog-card-mst_other"]')).toBeNull();
  });

  it("exposes textbook/chapter/page controls in inline draft card in main workspace", async () => {
    const { StudentMistakesView } = await import(
      "../src/client/features/student/StudentMistakesView"
    );
    mockListStudentMistakes.mockResolvedValue({ mistakes: [] });

    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(createElement(StudentMistakesView, { userId: "stu_1" }));
      await flushMicrotasks();
    });

    const newCardBtn = container!.querySelector('[data-testid="mistakes-new-card-btn"]');
    await act(async () => {
      clickNode(newCardBtn);
      await flushMicrotasks();
    });

    expect(container!.querySelector('[data-testid="inline-draft-textbook-select"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="inline-draft-chapter-select"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="inline-draft-source-page-input"]')).not.toBeNull();
  });

  it("renders read-only '翻回教材章节' button in StudentKnowledgeGraphView sheet with zero inputs", async () => {
    const { StudentKnowledgeGraphView } = await import(
      "../src/client/features/student/StudentKnowledgeGraphView"
    );
    const onOpenTextbook = vi.fn();
    const node: KnowledgeGraphNode = {
      id: "kn_21",
      subjectCode: "math",
      subjectZh: "数学",
      subjectEn: "Mathematics",
      nameZh: "一元二次方程",
      nameEn: "Quadratic Equations",
      stage: "middle",
      gradeLevel: 9,
      textbookId: "tb_math_9a",
      chapterId: "ch_21_1",
      difficulty: "medium",
      description: "掌握一元二次方程解法",
      pKnow: 0.42,
      attempts: 3,
      correctCount: 1,
      mistakeCount: 2,
      masteryBand: "weak",
    };

    mockFetchStudentKnowledgeGraph.mockResolvedValue({
      nodes: [node],
      edges: [],
      summary: { total: 1, mastered: 0, developing: 0, weak: 1, avgPKnow: 0.42 },
    });
    mockFetchStudentProgress.mockResolvedValue({
      scoreTrend: [],
      subjectMastery: [],
      weakNodes: [node],
    });

    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(
        createElement(StudentKnowledgeGraphView, {
          embedded: true,
          onOpenTextbook,
        }),
      );
      await flushMicrotasks();
    });

    const buttons = container!.querySelectorAll("button");
    const nodeCardBtn = buttons.find((b) => b.textContent.includes("一元二次方程"));
    expect(nodeCardBtn).toBeDefined();

    await act(async () => {
      clickNode(nodeCardBtn ?? null);
      await flushMicrotasks();
    });

    const sheet = container!.querySelector('[data-testid="mock-sheet"]');
    expect(sheet).not.toBeNull();
    // Enforce zero input forms inside right-side sheet
    expect(sheet!.querySelectorAll("input").length).toBe(0);
    expect(sheet!.querySelectorAll("textarea").length).toBe(0);
    expect(sheet!.querySelectorAll("select").length).toBe(0);

    const openTbBtn = sheet!.querySelector('[data-testid="kg-sheet-open-textbook-btn"]');
    expect(openTbBtn).not.toBeNull();
    expect(openTbBtn?.textContent).toContain("翻回教材章节");

    await act(async () => {
      clickNode(openTbBtn);
    });

    expect(onOpenTextbook).toHaveBeenCalledWith({
      textbookId: "tb_math_9a",
      chapterId: "ch_21_1",
      entityLabel: "一元二次方程",
    });
  });

  it("wires StudentWorkbench handleOpenTextbookFocus to PendingEntityFocus without external tabs", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/client/features/workspaces/StudentWorkbench.tsx"),
      "utf8",
    );
    expect(src).toContain("handleOpenTextbookFocus");
    expect(src).toContain('tab: "textbooks"');
    expect(src).toContain("onOpenTextbook={handleOpenTextbookFocus}");
    expect(src).not.toContain("window.open");
    expect(src).not.toContain('target="_blank"');
  });
});
