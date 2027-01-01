import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeGraphNode, MistakeNotebookItem } from "@shared/types";

const {
  mockFetchStudentKnowledgeGraph,
  mockFetchStudentProgress,
  mockListStudentMistakes,
  mockListDueStudentMistakes,
  mockGetStudentMistakeReviewStats,
  passthrough,
} = vi.hoisted(() => {
  const makePassthrough = (tag = "div") => {
    const Comp = ({
      children,
      onClick,
      onChange,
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
  IndexCardTitle: passthrough("div"),
}));
vi.mock("@/components/ui/input", () => ({ Input: passthrough("input") }));
vi.mock("@/components/ui/label", () => ({ Label: passthrough("label") }));
vi.mock("@/components/ui/paper", () => ({ Paper: passthrough("div") }));
vi.mock("@/components/ui/progress", () => ({ Progress: passthrough("div") }));
vi.mock("@/components/ui/rich-markdown-math", () => ({
  RichMarkdownMath: ({ content }: { content?: string }) => createElement("span", null, content),
}));
vi.mock("@/components/ui/scroll-cue-container", () => ({
  ScrollCueContainer: passthrough("div"),
}));
vi.mock("@/components/ui/seal", () => ({ Seal: passthrough("span") }));
vi.mock("@/components/ui/select", () => ({
  Select: passthrough("div"),
  SelectContent: passthrough("div"),
  SelectItem: passthrough("div"),
  SelectTrigger: passthrough("button"),
  SelectValue: passthrough("span"),
}));
vi.mock("@/components/ui/separator", () => ({ Separator: passthrough("hr") }));
vi.mock("@/components/ui/sheet", () => ({
  Sheet: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-testid": "mock-kg-sheet" }, children) : null,
  SheetContent: passthrough("div"),
  SheetDescription: passthrough("div"),
  SheetHeader: passthrough("div"),
  SheetTitle: passthrough("div"),
}));
vi.mock("@/components/ui/sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("@/components/ui/stamp", () => ({ Stamp: passthrough("span") }));
vi.mock("@/components/ui/sticky-note", () => ({
  StickyNote: passthrough("div"),
  StickyNoteContent: passthrough("div"),
  StickyNoteTitle: passthrough("div"),
}));
vi.mock("@/components/ui/tabs", () => ({
  Tabs: passthrough("div"),
  TabsContent: passthrough("div"),
  TabsList: passthrough("div"),
  TabsTrigger: passthrough("button"),
}));
vi.mock("@/components/ui/tally", () => ({ Tally: passthrough("span") }));
vi.mock("@/components/ui/textarea", () => ({ Textarea: passthrough("textarea") }));

import { StudentKnowledgeGraphView } from "@/features/student/StudentKnowledgeGraphView";
import {
  matchesBilingualSubject,
  matchesKnowledgePointFilter,
  StudentMistakesView,
} from "@/features/student/StudentMistakesView";

// Minimal Node DOM shim for React 19 createRoot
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
    return idx >= 0 ? this.parentNode.childNodes[idx + 1] ?? null : null;
  }
  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child: MiniNode, ref: MiniNode | null): MiniNode {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val) this.appendChild(this.ownerDocument.createTextNode(val));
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
  attributes = new Map<string, string>();
  listeners = new Map<string, Set<(event: unknown) => void>>();
  style: Record<string, string> & { setProperty: (k: string, v: string) => void };
  classList = { add: () => undefined, remove: () => undefined, toggle: () => false, contains: () => false };
  value = "";
  disabled = false;
  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.style = Object.assign({} as Record<string, string>, {
      setProperty: (k: string, v: string) => {
        this.style[k] = v;
      },
    });
  }
  get children(): MiniElement[] {
    return this.childNodes.filter((n): n is MiniElement => n instanceof MiniElement);
  }
  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(val: string) {
    this.attributes.set("class", val);
  }
  setAttribute(name: string, val: string): void {
    this.attributes.set(name, String(val));
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  addEventListener(type: string, fn: (event: unknown) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)?.add(fn);
  }
  removeEventListener(type: string, fn: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(event: { type: string; target?: unknown; currentTarget?: unknown; bubbles?: boolean }): boolean {
    event.target ??= this;
    event.currentTarget = this;
    for (const fn of this.listeners.get(event.type) ?? []) {
      fn(event);
    }
    if (!event.bubbles) return true;
    let cur: MiniNode | null = this.parentNode;
    while (cur) {
      if (cur instanceof MiniElement) {
        event.currentTarget = cur;
        for (const fn of cur.listeners.get(event.type) ?? []) {
          fn(event);
        }
      }
      cur = cur.parentNode;
    }
    return true;
  }
  findByAttr(name: string, val: string): MiniElement | null {
    if (this.getAttribute(name) === val) return this;
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        const hit = child.findByAttr(name, val);
        if (hit) return hit;
      }
    }
    return null;
  }
  findAllByTag(tag: string): MiniElement[] {
    const out: MiniElement[] = [];
    const target = tag.toUpperCase();
    const walk = (node: MiniElement) => {
      if (node.tagName === target) out.push(node);
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelectorAll(): MiniElement[] {
    return [];
  }
  querySelector(): MiniElement | null {
    return null;
  }
  closest(): MiniElement | null {
    return null;
  }
}

class MiniDocument extends MiniNode {
  body: MiniElement;
  documentElement: MiniElement;
  activeElement: MiniElement | null = null;
  constructor() {
    super(9, null as unknown as MiniDocument);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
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
  createComment(text: string): MiniText {
    return new MiniText(text, this);
  }
  addEventListener(): void {
    // no-op for React 19 root listener registration
  }
  removeEventListener(): void {
    // no-op for React 19 root listener registration
  }
}

function clickEl(el: MiniElement | null): void {
  if (!el) throw new Error("target element not found for click");
  el.dispatchEvent({ type: "click", bubbles: true });
}

function makeMistake(overrides: Partial<MistakeNotebookItem>): MistakeNotebookItem {
  return {
    id: overrides.id ?? "mst_1",
    studentUserId: overrides.studentUserId ?? "usr_student_01",
    classId: overrides.classId ?? "cls_mid_8a",
    courseId: overrides.courseId ?? "crs_math_8a",
    assignmentId: overrides.assignmentId ?? "asg_01",
    submissionId: overrides.submissionId ?? "sub_01",
    subject: overrides.subject ?? "数学 / Mathematics",
    knowledgePoint: overrides.knowledgePoint ?? "一次函数斜率与象限判断",
    questionText: overrides.questionText ?? "已知一次函数 y = kx + b 经过第二、三、四象限，判断 k 与 b 的符号。",
    studentAnswer: overrides.studentAnswer ?? "k > 0, b < 0",
    correctAnswer: overrides.correctAnswer ?? "k < 0, b < 0",
    errorReason: overrides.errorReason ?? "混淆斜率正负与增减性",
    difficulty: overrides.difficulty ?? "medium",
    masteryStatus: overrides.masteryStatus ?? "reviewing",
    notes: overrides.notes ?? "",
    sourceType: overrides.sourceType ?? "submission",
    practiceCount: overrides.practiceCount ?? 1,
    lastPracticedAt: overrides.lastPracticedAt ?? null,
    createdAt: overrides.createdAt ?? "2026-12-01T00:00:00Z",
    updatedAt: overrides.updatedAt ?? "2026-12-01T00:00:00Z",
  };
}

describe("知识图谱错题数聚合展示与跨视图筛选上下文透传", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;
  let prevGlobals: Record<string, unknown>;

  beforeEach(() => {
    vi.clearAllMocks();
    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    prevGlobals = {
      document: globalThis.document,
      window: globalThis.window,
      Node: globalThis.Node,
      Element: globalThis.Element,
      HTMLElement: globalThis.HTMLElement,
      HTMLIFrameElement: globalThis.HTMLIFrameElement,
      IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    };
    const fakeWin = {
      document: doc,
      Node: MiniNode,
      Element: MiniElement,
      HTMLElement: MiniElement,
      HTMLIFrameElement: MiniElement,
      Document: MiniDocument,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      getComputedStyle: () => ({ getPropertyValue: () => "" }),
      matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        cb(0);
        return 1;
      },
      cancelAnimationFrame: () => undefined,
    };
    Object.assign(globalThis, {
      document: doc,
      window: fakeWin,
      Node: MiniNode,
      Element: MiniElement,
      HTMLElement: MiniElement,
      HTMLIFrameElement: MiniElement,
      Document: MiniDocument,
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    root = createRoot(container as unknown as Element);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    Object.assign(globalThis, prevGlobals);
  });

  it("matchesBilingualSubject 与 matchesKnowledgePointFilter 正确兼容双语学科与去空白归一化", () => {
    expect(matchesBilingualSubject("数学 / Mathematics", "数学")).toBe(true);
    expect(matchesBilingualSubject("数学 / Mathematics", "Mathematics")).toBe(true);
    expect(matchesBilingualSubject("数学 / Mathematics", "math")).toBe(true);
    expect(matchesBilingualSubject("物理 / Physics", "物理")).toBe(true);
    expect(matchesBilingualSubject("物理 / Physics", "数学")).toBe(false);
    expect(matchesBilingualSubject("数学 / Mathematics", "all")).toBe(true);

    expect(matchesKnowledgePointFilter(" 一次函数斜率与象限判断 ", "一次函数斜率与象限判断")).toBe(true);
    expect(
      matchesKnowledgePointFilter("Linear Function Slope / 一次函数斜率与象限判断", "linear function slope"),
    ).toBe(true);
    expect(matchesKnowledgePointFilter("阿基米德原理与排开液体体积", "一次函数斜率与象限判断")).toBe(false);
  });

  it("StudentKnowledgeGraphView 渲染真实 mistakeCount，并在只读详情抽屉点击「去错题本巩固」时透传结构化筛选参数", async () => {
    const nodes: KnowledgeGraphNode[] = [
      {
        id: "kn_math_linear_func",
        subjectCode: "math",
        subjectZh: "数学",
        subjectEn: "Mathematics",
        nameZh: "一次函数斜率与象限判断",
        nameEn: "Linear Function Slope & Quadrants",
        stage: "middle",
        gradeLevel: 8,
        difficulty: "medium",
        description: "理解 y=kx+b 中 k 与 b 对图像走向和象限分布的影响。",
        pKnow: 0.38,
        attempts: 3,
        correctCount: 1,
        mistakeCount: 1,
        masteryBand: "weak",
      },
      {
        id: "kn_math_coord_plane",
        subjectCode: "math",
        subjectZh: "数学",
        subjectEn: "Mathematics",
        nameZh: "平面直角坐标系",
        nameEn: "Cartesian Coordinate Plane",
        stage: "middle",
        gradeLevel: 8,
        difficulty: "easy",
        description: "理解象限划分。",
        pKnow: 0.42,
        attempts: 2,
        correctCount: 1,
        mistakeCount: 0,
        masteryBand: "weak",
      },
    ];
    mockFetchStudentKnowledgeGraph.mockResolvedValueOnce({
      nodes,
      edges: [],
      availableSubjects: [{ code: "math", nameZh: "数学", nameEn: "Mathematics", count: 2 }],
      summary: { totalNodes: 2, mastered: 0, developing: 0, weak: 2 },
    });
    mockFetchStudentProgress.mockResolvedValueOnce({
      scoreTrend: [],
      subjectMastery: [],
    });

    const onNavigateMistakes = vi.fn();
    await act(async () => {
      root?.render(
        createElement(StudentKnowledgeGraphView, {
          onNavigateMistakes,
        }),
      );
      await Promise.resolve();
    });

    const cardCount = container.findByAttr("data-testid", "kg-node-mistake-count-kn_math_linear_func");
    expect(cardCount?.textContent).toBe("关联错题 1 道");
    expect(cardCount?.className).toContain("text-red");

    const zeroCount = container.findByAttr("data-testid", "kg-node-mistake-count-kn_math_coord_plane");
    expect(zeroCount?.textContent).toBe("关联错题 0 道");
    expect(zeroCount?.className ?? "").not.toContain("text-red");

    // 点击节点打开右侧只读详情抽屉
    await act(async () => {
      clickEl(container.findByAttr("data-testid", "kg-node-card-kn_math_linear_func"));
    });

    const sheet = container.findByAttr("data-testid", "mock-kg-sheet");
    expect(sheet).not.toBeNull();
    // 抽屉严格纯只读，无任何输入控件
    expect(sheet?.findAllByTag("input")).toHaveLength(0);
    expect(sheet?.findAllByTag("textarea")).toHaveLength(0);
    expect(sheet?.findAllByTag("select")).toHaveLength(0);

    const sheetMistakeCount = sheet?.findByAttr("data-testid", "kg-sheet-mistake-count");
    expect(sheetMistakeCount?.textContent).toBe("关联错题 1 道");
    expect(sheetMistakeCount?.className).toContain("text-red");

    const goBtn = sheet?.findByAttr("data-testid", "kg-sheet-go-mistakes-btn");
    expect(goBtn?.textContent).toContain("去错题本巩固 (1)");

    await act(async () => {
      clickEl(goBtn ?? null);
    });

    expect(onNavigateMistakes).toHaveBeenCalledTimes(1);
    expect(onNavigateMistakes).toHaveBeenCalledWith({
      subject: "数学",
      knowledgePoint: "一次函数斜率与象限判断",
      nodeId: "kn_math_linear_func",
    });
  });

  it("StudentMistakesView 接收 initialFilter 自动按双语学科与知识点筛选，渲染可清除胶囊并支持一键清除", async () => {
    mockListStudentMistakes.mockResolvedValue({
      mistakes: [
        makeMistake({
          id: "mst_math_1",
          subject: "数学 / Mathematics",
          knowledgePoint: "一次函数斜率与象限判断",
          questionText: "数学一次函数测试题",
        }),
        makeMistake({
          id: "mst_phy_1",
          subject: "物理 / Physics",
          knowledgePoint: "阿基米德原理与排开液体体积",
          questionText: "物理阿基米德测试题",
        }),
      ],
    });
    mockListDueStudentMistakes.mockResolvedValue({ items: [] });
    mockGetStudentMistakeReviewStats.mockResolvedValue({
      reviewedToday: 0,
      dueCount: 0,
      masteredCount: 0,
    });

    const onClearInitialFilter = vi.fn();
    await act(async () => {
      root?.render(
        createElement(StudentMistakesView, {
          initialFilter: {
            subject: "数学",
            knowledgePoint: "一次函数斜率与象限判断",
            nodeId: "kn_math_linear_func",
          },
          onClearInitialFilter,
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onClearInitialFilter).toHaveBeenCalledTimes(1);

    const pill = container.findByAttr("data-testid", "mistakes-knowledge-filter-pill");
    expect(pill).not.toBeNull();
    expect(pill?.textContent).toContain("数学");
    expect(pill?.textContent).toContain("一次函数斜率与象限判断");
    expect(pill?.textContent).toContain("命中 1 道错题");

    expect(container.textContent).toContain("数学一次函数测试题");
    expect(container.textContent).not.toContain("物理阿基米德测试题");

    // 点击清除筛选后恢复全部错题并隐藏筛选胶囊
    await act(async () => {
      clickEl(container.findByAttr("data-testid", "mistakes-clear-knowledge-filter-btn"));
    });

    expect(container.findByAttr("data-testid", "mistakes-knowledge-filter-pill")).toBeNull();
    expect(container.textContent).toContain("数学一次函数测试题");
    expect(container.textContent).toContain("物理阿基米德测试题");
  });

  it("StudentMistakesView 目标知识点暂无匹配错题时展示筛选胶囊与友好空态清除按钮", async () => {
    mockListStudentMistakes.mockResolvedValue({
      mistakes: [
        makeMistake({
          id: "mst_phy_1",
          subject: "物理 / Physics",
          knowledgePoint: "阿基米德原理与排开液体体积",
          questionText: "物理阿基米德测试题",
        }),
      ],
    });
    mockListDueStudentMistakes.mockResolvedValue({ items: [] });
    mockGetStudentMistakeReviewStats.mockResolvedValue({
      reviewedToday: 0,
      dueCount: 0,
      masteredCount: 0,
    });

    await act(async () => {
      root?.render(
        createElement(StudentMistakesView, {
          initialFilter: {
            subject: "数学",
            knowledgePoint: "平面直角坐标系",
            nodeId: "kn_math_coord_plane",
          },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const pill = container.findByAttr("data-testid", "mistakes-knowledge-filter-pill");
    expect(pill).not.toBeNull();
    expect(pill?.textContent).toContain("命中 0 道错题");
    expect(container.textContent).toContain("「平面直角坐标系」暂无匹配错题");

    const emptyClearBtn = container.findByAttr("data-testid", "mistakes-empty-clear-filter-btn");
    expect(emptyClearBtn).not.toBeNull();

    await act(async () => {
      clickEl(emptyClearBtn);
    });

    expect(container.findByAttr("data-testid", "mistakes-knowledge-filter-pill")).toBeNull();
    expect(container.textContent).toContain("物理阿基米德测试题");
  });
});
