import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LessonPlanItem, SchoolClassSummary } from "@shared/types";

const {
  mockListLessonPlans,
  mockFetchWorkbenchTextbooks,
  mockFetchClassMistakesAnalyticsApi,
  mockUseInkFaces,
  mockUseInk,
  planCardRenderCounts,
  dialogMountCounts,
  passthrough,
} = vi.hoisted(() => {
  const counts = {
    planCards: 0,
  };
  const dialogs = {
    printableWorksheet: 0,
    customTextbookWizard: 0,
    pacingPanel: 0,
  };

  const makePassthrough = (
    tag = "div",
    options?: { trackPlanCard?: boolean; emitInkDisabled?: boolean },
  ) => {
    const Comp = ({
      children,
      onClick,
      onChange,
      onBlur,
      onKeyDown,
      onSubmit,
      value,
      disabled,
      type,
      placeholder,
      id,
      className,
      disableInk,
      ...props
    }: {
      children?: ReactNode;
      onClick?: (...args: unknown[]) => void;
      onChange?: (...args: unknown[]) => void;
      onBlur?: (...args: unknown[]) => void;
      onKeyDown?: (...args: unknown[]) => void;
      onSubmit?: (...args: unknown[]) => void;
      value?: string;
      disabled?: boolean;
      type?: string;
      placeholder?: string;
      id?: string;
      className?: string;
      disableInk?: boolean;
      [key: string]: unknown;
    }) => {
      const testId = typeof props["data-testid"] === "string" ? props["data-testid"] : "";
      if (options?.trackPlanCard && testId.startsWith("lesson-plan-card-")) {
        counts.planCards += 1;
      }
      const domProps: Record<string, unknown> = {};
      if (id !== undefined) domProps.id = id;
      if (className !== undefined) domProps.className = className;
      if (value !== undefined) domProps.value = value;
      if (disabled !== undefined) domProps.disabled = disabled;
      if (type !== undefined) domProps.type = type;
      if (placeholder !== undefined) domProps.placeholder = placeholder;
      if (onClick) domProps.onClick = onClick;
      if (onChange) domProps.onChange = onChange;
      if (onBlur) domProps.onBlur = onBlur;
      if (onKeyDown) domProps.onKeyDown = onKeyDown;
      if (onSubmit) domProps.onSubmit = onSubmit;
      if (options?.emitInkDisabled && disableInk) {
        domProps["data-ink-disabled"] = "true";
      }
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
    mockListLessonPlans: vi.fn(),
    mockFetchWorkbenchTextbooks: vi.fn(),
    mockFetchClassMistakesAnalyticsApi: vi.fn(),
    mockUseInkFaces: vi.fn((..._args: unknown[]) => ({
      hostRef: { current: null },
      hostProps: {},
      node: null,
      seed: "mock-seed",
    })),
    mockUseInk: vi.fn((..._args: unknown[]) => ({
      hostRef: { current: null },
      hostProps: {},
      node: null,
      seed: "mock-seed",
    })),
    planCardRenderCounts: counts,
    dialogMountCounts: dialogs,
    passthrough: makePassthrough,
  };
});

vi.mock("@/lib/ink/paper/sheet-layers", () => ({
  useInkFaces: (...args: unknown[]) => mockUseInkFaces(...args),
}));

vi.mock("@/lib/ink/react", () => ({
  InkTiles: () => null,
  useDensity: () => "default",
  useInk: (...args: unknown[]) => mockUseInk(...args),
  useInkContext: () => ({ hasTextures: false }),
  useInkSeed: (s?: string | number) => String(s ?? "seed"),
  useInkTier: () => "high",
  useMergedRef: () => () => {},
  IconSizeContext: ({ children }: { children?: ReactNode }) => children,
}));

vi.mock("@/api", () => ({
  cloneLessonPlan: vi.fn(async () => ({})),
  createLessonPlan: vi.fn(async () => ({})),
  deleteLessonPlan: vi.fn(async () => ({})),
  fetchClassMistakesAnalyticsApi: mockFetchClassMistakesAnalyticsApi,
  fetchTextbookDetail: vi.fn(async () => ({ chapters: [] })),
  fetchTextbooks: vi.fn(async () => ({ textbooks: [] })),
  fetchWorkbenchTextbooks: mockFetchWorkbenchTextbooks,
  generateLessonPlanAI: vi.fn(async () => ({})),
  listLessonPlans: mockListLessonPlans,
  restoreRecycleBinItem: vi.fn(async () => ({})),
  updateLessonPlan: vi.fn(async () => ({})),
}));

vi.mock("@/lib/textbook-chunks-api", () => ({
  deleteTextbookBindingApi: vi.fn(async () => ({})),
  fetchDocumentChunksApi: vi.fn(async () => ({ chunks: [] })),
  fetchTextbookBindingsApi: vi.fn(async () => ({ bindings: [] })),
  openBuiltinTextbookReaderLightApi: vi.fn(async () => ({ document: null })),
  upsertTextbookBindingApi: vi.fn(async () => ({})),
}));

vi.mock("@/features/teacher/useTeacherViewAssistantContext", () => ({
  TEACHER_VIEW_CONTEXT_DEBOUNCE_MS: 300,
  useTeacherViewAssistantContext: vi.fn(),
}));

vi.mock("@/lib/use-agent-workspace-refresh", () => ({
  useAgentWorkspaceRefresh: vi.fn(),
}));

const stableGuardWrite = () => true;

vi.mock("@/features/shared/workbench-primitives", () => ({
  useRoleSandboxWriteGuard: () => ({ isSandbox: false, guardWrite: stableGuardWrite }),
}));

vi.mock("@/features/agent/InlineTextAssistTrigger", () => ({
  InlineTextAssistTrigger: () => null,
}));

vi.mock("@/features/teacher/LessonInlineEditor", () => ({
  LessonInlineEditor: ({
    value,
    onChange,
    testIdPrefix,
  }: {
    value: string;
    onChange: (next: string) => void;
    testIdPrefix?: string;
  }) =>
    createElement("textarea", {
      "data-testid": `${testIdPrefix ?? "lesson-inline-editor"}-textarea`,
      value,
      onChange: (e: { target: { value: string } }) => onChange(e.target.value),
    }),
}));

vi.mock("@/features/shared/PrintableWorksheetDialog", () => ({
  PrintableWorksheetDialog: ({
    open,
    onOpenChange,
  }: {
    open: boolean;
    onOpenChange: (next: boolean) => void;
  }) => {
    dialogMountCounts.printableWorksheet += 1;
    return createElement(
      "div",
      {
        "data-testid": "mock-printable-worksheet-dialog",
        "data-open": String(open),
      },
      createElement(
        "button",
        {
          type: "button",
          "data-testid": "mock-close-printable-worksheet-btn",
          onClick: () => onOpenChange(false),
        },
        "关闭",
      ),
    );
  },
}));

vi.mock("@/features/shared/CustomTextbookWizardDialog", () => ({
  CustomTextbookWizardDialog: ({
    open,
    onOpenChange,
  }: {
    open: boolean;
    onOpenChange: (next: boolean) => void;
  }) => {
    dialogMountCounts.customTextbookWizard += 1;
    return createElement(
      "div",
      {
        "data-testid": "mock-custom-textbook-wizard-dialog",
        "data-open": String(open),
      },
      createElement(
        "button",
        {
          type: "button",
          "data-testid": "mock-close-custom-wizard-btn",
          onClick: () => onOpenChange(false),
        },
        "关闭",
      ),
    );
  },
}));

vi.mock("@/features/teacher/TeacherLessonPacingPanel", () => ({
  TeacherLessonPacingPanel: () => {
    dialogMountCounts.pacingPanel += 1;
    return createElement("div", { "data-testid": "mock-pacing-panel" }, "pacing");
  },
}));

vi.mock("@/components/ui/badge", () => ({
  Badge: passthrough("span", { emitInkDisabled: true }),
}));
vi.mock("@/components/ui/button", () => ({
  Button: passthrough("button", { emitInkDisabled: true }),
}));
vi.mock("@/components/ui/paper", () => ({
  Paper: passthrough("div", { trackPlanCard: true, emitInkDisabled: true }),
}));
vi.mock("@/components/ui/collapsible", () => ({
  Collapsible: passthrough("div"),
  CollapsibleContent: passthrough("div"),
  CollapsibleTrigger: passthrough("div"),
}));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: passthrough("div"),
  DropdownMenuTrigger: passthrough("div"),
  DropdownMenuContent: passthrough("div"),
  DropdownMenuItem: passthrough("button"),
}));
vi.mock("@/components/ui/empty", () => ({
  Empty: passthrough("div"),
  EmptyDescription: passthrough("p"),
  EmptyHeader: passthrough("div"),
  EmptyMedia: passthrough("div"),
  EmptyTitle: passthrough("h3"),
}));
vi.mock("@/components/ui/input", () => ({ Input: passthrough("input") }));
vi.mock("@/components/ui/label", () => ({ Label: passthrough("label") }));
vi.mock("@/components/ui/notebook", () => ({
  Notebook: passthrough("div"),
  NotebookTitle: passthrough("h2"),
}));
vi.mock("@/components/ui/scroll-area", () => ({ ScrollArea: passthrough("div") }));
vi.mock("@/components/ui/scroll-cue-container", () => ({
  ScrollCueContainer: passthrough("div"),
}));
vi.mock("@/components/ui/select", () => ({
  Select: passthrough("div"),
  SelectContent: passthrough("div"),
  SelectItem: passthrough("div"),
  SelectTrigger: passthrough("button"),
  SelectValue: passthrough("span"),
}));
vi.mock("@/components/ui/separator", () => ({ Separator: () => createElement("hr") }));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", null, children) : null,
  DialogContent: passthrough("div"),
  DialogDescription: passthrough("p"),
  DialogHeader: passthrough("div"),
  DialogTitle: passthrough("h3"),
}));
vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", null, children) : null,
  AlertDialogAction: passthrough("button"),
  AlertDialogCancel: passthrough("button"),
  AlertDialogContent: passthrough("div"),
  AlertDialogDescription: passthrough("p"),
  AlertDialogFooter: passthrough("div"),
  AlertDialogHeader: passthrough("div"),
  AlertDialogTitle: passthrough("h3"),
}));
vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));
vi.mock("@/components/ui/stamp", () => ({
  Stamp: ({ text }: { text: string }) => createElement("span", null, text),
}));
vi.mock("@/components/ui/sticky-note", () => ({
  StickyNote: passthrough("div"),
  StickyNoteContent: passthrough("div"),
  StickyNoteFooter: passthrough("div"),
  StickyNoteTitle: passthrough("h3"),
}));
vi.mock("@/components/ui/tabs", () => ({
  Tabs: passthrough("div"),
  TabsContent: passthrough("div"),
  TabsList: passthrough("div"),
  TabsTrigger: passthrough("button"),
}));
vi.mock("@/components/ui/textarea", () => ({ Textarea: passthrough("textarea") }));

import { TeacherLessonPrepView } from "@/features/teacher/TeacherLessonPrepView";

type Listener = (ev: unknown) => void;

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
  namespaceURI: string;
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  value = "";
  disabled = false;
  type = "";
  private listeners = new Map<string, Set<Listener>>();

  constructor(tag: string, doc: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, doc);
    this.tagName = tag.toUpperCase();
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

  findAll(predicate: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      if (node instanceof MiniElement && predicate(node)) {
        out.push(node);
      }
      for (const child of node.childNodes) walk(child);
    };
    walk(this);
    return out;
  }

  findByTestId(testId: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === testId)[0] ?? null;
  }
}

class MiniDocument extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  defaultView: unknown;
  activeElement: MiniElement | null = null;
  hidden = false;
  private listeners = new Map<string, Set<Listener>>();

  constructor() {
    super(9, null as unknown as MiniDocument);
    this.ownerDocument = this;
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

  createComment(_data: string): MiniNode {
    return new MiniNode(8, this);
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
}

function getReactProps(el: MiniElement | null): Record<string, (...args: unknown[]) => unknown> {
  if (!el) return {};
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key] ?? {};
}

async function flushMicrotasks(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

const CLASSES: SchoolClassSummary[] = [
  {
    id: "cls-math-9a",
    className: "初三数学一班",
    classNameEn: "Math 9A",
    stage: "middle",
    gradeLevel: 9,
    subject: "数学",
    academicYear: "2026-2027",
    inviteCode: "M9A001",
    studentCount: 36,
  },
];

function makeLessonPlans(count: number): LessonPlanItem[] {
  return Array.from({ length: count }, (_, idx) => ({
    id: `lp-${idx + 1}`,
    teacherUserId: "t-1",
    classId: "cls-math-9a",
    stage: "middle",
    gradeLevel: 9,
    subject: "数学",
    topic: `二次函数第 ${idx + 1} 课时`,
    durationMinutes: 45,
    objectives: ["掌握二次函数顶点式"],
    keyPoints: ["顶点坐标与对称轴"],
    difficultPoints: ["配方法符号"],
    teachingFlow: [],
    differentiatedExercises: [],
    attachmentKeys: [],
    notes: `第 ${idx + 1} 课时正文`,
    visibility: idx % 2 === 0 ? "private" : "school",
    pacingStatus: "ready",
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
  }));
}

describe("TeacherLessonPrepView 性能优化：参考栏 memo 隔离、密集列表 disableInk 与重型弹窗懒加载", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    planCardRenderCounts.planCards = 0;
    dialogMountCounts.printableWorksheet = 0;
    dialogMountCounts.customTextbookWizard = 0;
    dialogMountCounts.pacingPanel = 0;

    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);

    const win = {
      document: doc,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      HTMLElement: MiniElement,
      HTMLIFrameElement: class HTMLIFrameElement extends MiniElement {},
      Node: MiniNode,
    };
    doc.defaultView = win;

    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    (globalThis as Record<string, unknown>).window = win;
    (globalThis as Record<string, unknown>).document = doc;
    (globalThis as Record<string, unknown>).HTMLElement = MiniElement;
    (globalThis as Record<string, unknown>).HTMLIFrameElement = win.HTMLIFrameElement;
    (globalThis as Record<string, unknown>).Node = MiniNode;

    mockListLessonPlans.mockResolvedValue({ lessonPlans: makeLessonPlans(24) });
    mockFetchWorkbenchTextbooks.mockResolvedValue({ items: [] });
    mockFetchClassMistakesAnalyticsApi.mockResolvedValue({
      knowledgeGroups: [
        { knowledgePoint: "二次函数顶点式", mistakeCount: 12 },
        { knowledgePoint: "闭区间最值讨论", mistakeCount: 9 },
      ],
      frequentMistakes: [],
    });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).document;
    delete (globalThis as Record<string, unknown>).HTMLElement;
    delete (globalThis as Record<string, unknown>).Node;
  });

  it("1. 真实 Paper 组件传入 disableInk 时设置 data-ink-disabled=true 并关闭 useInkFaces 与 useInk", async () => {
    const { Paper: RealPaper } = await vi.importActual<typeof import("@/components/ui/paper")>(
      "@/components/ui/paper",
    );

    root = createRoot(container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(
          RealPaper,
          {
            disableInk: true,
            stock: "slip",
            edge: "cut",
            tilt: false,
            ...({ "data-testid": "real-paper-disabled-ink" } as Record<string, string>),
          },
          "静态纸张卡片",
        ),
      );
    });

    const card = container.findByTestId("real-paper-disabled-ink");
    expect(card).not.toBeNull();
    expect(card?.getAttribute("data-ink-disabled")).toBe("true");
    expect(mockUseInkFaces).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
    expect(mockUseInk).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
    expect(container.findAll((el) => el.tagName === "SVG" && el.getAttribute("data-ink") !== null)).toHaveLength(0);
  });

  it("2. 7:5 打开 24 份历史教案库后连续键入正文，右侧参考栏 0 次多余重渲染且全部卡片/徽章/按钮携带 data-ink-disabled", async () => {
    root = createRoot(container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(TeacherLessonPrepView, {
          classes: CLASSES,
          selectedClassId: "cls-math-9a",
          onSelectClassId: vi.fn(),
          currentUserId: "t-1",
        }),
      );
      await flushMicrotasks();
    });

    // 切换到历史教案库（7:5 分栏）
    const plansTabBtn = container.findByTestId("lesson-drawer-tab-plans");
    expect(plansTabBtn).not.toBeNull();
    await act(async () => {
      getReactProps(plansTabBtn).onClick?.();
      await flushMicrotasks();
    });

    const cards = container.findAll((el) =>
      (el.getAttribute("data-testid") ?? "").startsWith("lesson-plan-card-"),
    );
    expect(cards).toHaveLength(24);

    // 验证每张卡片、徽章与操作按钮均设置 data-ink-disabled="true" 且无 <svg data-ink>
    for (const card of cards) {
      expect(card.getAttribute("data-ink-disabled")).toBe("true");
      const badges = card.findAll((el) => el.tagName === "SPAN" && el.getAttribute("data-ink-disabled") === "true");
      expect(badges.length).toBeGreaterThanOrEqual(2);
      const buttons = card.findAll((el) => el.tagName === "BUTTON");
      expect(buttons.length).toBeGreaterThanOrEqual(3);
      for (const btn of buttons) {
        expect(btn.getAttribute("data-ink-disabled")).toBe("true");
      }
    }
    expect(
      container.findAll((el) => el.tagName === "SVG" && el.getAttribute("data-ink") !== null),
    ).toHaveLength(0);

    // 记录进入稳定态后的卡片渲染次数，随后在 LessonInlineEditor 中连续快速键入 10 次
    const rendersBeforeTyping = planCardRenderCounts.planCards;
    expect(rendersBeforeTyping).toBeGreaterThanOrEqual(24);

    const editorTextarea = container.findByTestId("lesson-inline-editor-general-textarea");
    expect(editorTextarea).not.toBeNull();

    for (let i = 1; i <= 10; i += 1) {
      await act(async () => {
        getReactProps(editorTextarea).onChange?.({
          target: { value: `连续键入测试第 ${i} 次内容更新` },
        });
      });
    }

    // 右侧参考栏完全被 React.memo 隔离，24 张教案卡片均未触发任何重渲染
    expect(planCardRenderCounts.planCards).toBe(rendersBeforeTyping);
  });

  it("3. 默认进入备课页不挂载重型弹窗与教学进度面板，按需打开后懒加载并在关闭后保留 Radix 退场根壳", async () => {
    root = createRoot(container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(TeacherLessonPrepView, {
          classes: CLASSES,
          selectedClassId: "cls-math-9a",
          onSelectClassId: vi.fn(),
          currentUserId: "t-1",
        }),
      );
      await flushMicrotasks();
    });

    // 默认态：两套重型弹窗与教学进度面板均未挂载
    expect(dialogMountCounts.printableWorksheet).toBe(0);
    expect(dialogMountCounts.customTextbookWizard).toBe(0);
    expect(dialogMountCounts.pacingPanel).toBe(0);
    expect(container.findByTestId("mock-printable-worksheet-dialog")).toBeNull();
    expect(container.findByTestId("mock-custom-textbook-wizard-dialog")).toBeNull();
    expect(container.findByTestId("mock-pacing-panel")).toBeNull();

    // 点击「打印全班讲评卷」按需挂载，关闭后保持挂载并切回 open=false 以播放退场动画
    const printBtn = container.findByTestId("lesson-print-class-worksheet-btn");
    expect(printBtn).not.toBeNull();
    await act(async () => {
      getReactProps(printBtn).onClick?.();
      await flushMicrotasks();
    });
    expect(
      container.findByTestId("mock-printable-worksheet-dialog")?.getAttribute("data-open"),
    ).toBe("true");
    expect(dialogMountCounts.printableWorksheet).toBeGreaterThanOrEqual(1);

    const closeWorksheetBtn = container.findByTestId("mock-close-printable-worksheet-btn");
    await act(async () => {
      getReactProps(closeWorksheetBtn).onClick?.();
      await flushMicrotasks();
    });
    expect(
      container.findByTestId("mock-printable-worksheet-dialog")?.getAttribute("data-open"),
    ).toBe("false");

    // 点击「上传校本 PDF」按需挂载建书向导，关闭后保持挂载并切回 open=false 以播放退场动画
    const uploadBtn = container.findByTestId("lesson-textbook-upload-btn");
    expect(uploadBtn).not.toBeNull();
    await act(async () => {
      getReactProps(uploadBtn).onClick?.();
      await flushMicrotasks();
    });
    expect(
      container.findByTestId("mock-custom-textbook-wizard-dialog")?.getAttribute("data-open"),
    ).toBe("true");
    expect(dialogMountCounts.customTextbookWizard).toBeGreaterThanOrEqual(1);

    const closeWizardBtn = container.findByTestId("mock-close-custom-wizard-btn");
    await act(async () => {
      getReactProps(closeWizardBtn).onClick?.();
      await flushMicrotasks();
    });
    expect(
      container.findByTestId("mock-custom-textbook-wizard-dialog")?.getAttribute("data-open"),
    ).toBe("false");

    // 切换至教学进度表子视图时按需懒加载 TeacherLessonPacingPanel
    const pacingBtn = container.findByTestId("lesson-prep-subview-pacing");
    expect(pacingBtn).not.toBeNull();
    await act(async () => {
      getReactProps(pacingBtn).onClick?.();
      await flushMicrotasks();
    });
    expect(container.findByTestId("mock-pacing-panel")).not.toBeNull();
    expect(dialogMountCounts.pacingPanel).toBeGreaterThanOrEqual(1);
  });

  it("4. 源码守卫：确认 lazy/Suspense、React.memo、context 记忆化与密集列表 disableInk 全部就位", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/client/features/teacher/TeacherLessonPrepView.tsx"),
      "utf8",
    );
    expect(src).toContain("const CustomTextbookWizardDialog = lazy(");
    expect(src).toContain("const PrintableWorksheetDialog = lazy(");
    expect(src).toContain("const TeacherLessonPacingPanel = lazy(");
    expect(src).toContain("export const LessonReferencePane = memo(");
    expect(src).toContain("const lessonEditorContext = useMemo(");
    expect(src).toContain("const tierOnChangeHandlers = useMemo");
    expect(src).toContain("useLazyOverlayMount");
    expect(src).toContain("classWorksheetMounted ?");
    expect(src).toContain("customWizardMounted ?");
    expect(src).toContain("<Suspense fallback=");
    expect((src.match(/\bdisableInk\b/g) ?? []).length).toBeGreaterThanOrEqual(15);
  });
});
