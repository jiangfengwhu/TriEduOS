import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ClassMistakesAnalyticsResponse,
  SchoolClassSummary,
  TextbookChapterNode,
  TextbookSummary,
  WorkbenchTextbookItem,
} from "@shared/types";

const {
  mockListLessonPlans,
  mockFetchWorkbenchTextbooks,
  mockFetchClassMistakesAnalyticsApi,
  mockFetchTextbooks,
  mockFetchTextbookDetail,
  mockOpenBuiltinTextbookReaderLightApi,
  mockFetchDocumentChunksApi,
  mockToastSuccess,
  mockToastError,
  mockGuardWrite,
  mockRegisterAssistantContext,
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
      [key: string]: unknown;
    }) => {
      const domProps: Record<string, unknown> = {};
      if (id !== undefined) domProps.id = id;
      if (className !== undefined) domProps.className = className;
      if (value !== undefined) domProps.value = value;
      if (disabled !== undefined) domProps.disabled = disabled;
      if (type !== undefined) domProps.type = type;
      if (placeholder !== undefined) domProps.placeholder = placeholder;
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
    mockListLessonPlans: vi.fn(),
    mockFetchWorkbenchTextbooks: vi.fn(),
    mockFetchClassMistakesAnalyticsApi: vi.fn(),
    mockFetchTextbooks: vi.fn(),
    mockFetchTextbookDetail: vi.fn(),
    mockOpenBuiltinTextbookReaderLightApi: vi.fn(),
    mockFetchDocumentChunksApi: vi.fn(),
    mockToastSuccess: vi.fn(),
    mockToastError: vi.fn(),
    mockGuardWrite: vi.fn(() => true),
    mockRegisterAssistantContext: vi.fn(),
    passthrough: makePassthrough,
  };
});

vi.mock("@/api", () => ({
  listLessonPlans: mockListLessonPlans,
  fetchWorkbenchTextbooks: mockFetchWorkbenchTextbooks,
  fetchClassMistakesAnalyticsApi: mockFetchClassMistakesAnalyticsApi,
  fetchTextbooks: mockFetchTextbooks,
  fetchTextbookDetail: mockFetchTextbookDetail,
  createLessonPlan: vi.fn(),
  updateLessonPlan: vi.fn(),
  deleteLessonPlan: vi.fn(),
  generateLessonPlanAI: vi.fn(),
}));

vi.mock("@/lib/textbook-chunks-api", () => ({
  openBuiltinTextbookReaderLightApi: mockOpenBuiltinTextbookReaderLightApi,
  fetchDocumentChunksApi: mockFetchDocumentChunksApi,
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: mockToastSuccess,
    error: mockToastError,
    warning: vi.fn(),
  },
}));

vi.mock("@/features/agent/GlobalAssistantContext", () => ({
  useRegisterAssistantContext: mockRegisterAssistantContext,
}));

vi.mock("@/features/teacher/LessonInlineEditor", () => ({
  LessonInlineEditor: passthrough("div"),
}));

vi.mock("@/features/agent/InlineTextAssistTrigger", () => ({
  InlineTextAssistTrigger: () => null,
}));

vi.mock("@/features/teacher/TeacherRecycleBinSheet", () => ({
  TeacherRecycleBinSheet: () => null,
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: passthrough("div"),
  DropdownMenuTrigger: passthrough("div"),
  DropdownMenuContent: passthrough("div"),
  DropdownMenuItem: passthrough("button"),
  DropdownMenuSeparator: passthrough("hr"),
}));

vi.mock("@/lib/datetime", async () => {
  const actual = await vi.importActual<typeof import("@/lib/datetime")>("@/lib/datetime");
  return {
    ...actual,
    formatShortMonthDayTime: (v?: string | null) => v || "",
  };
});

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

vi.mock("@/components/ui/badge", () => ({ Badge: passthrough("span") }));
vi.mock("@/components/ui/button", () => ({ Button: passthrough("button") }));
vi.mock("@/components/ui/collapsible", () => ({
  Collapsible: passthrough("div"),
  CollapsibleContent: passthrough("div"),
  CollapsibleTrigger: passthrough("div"),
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
  NotebookTitle: passthrough("div"),
}));
vi.mock("@/components/ui/paper", () => ({ Paper: passthrough("div") }));
vi.mock("@/components/ui/scroll-area", () => ({ ScrollArea: passthrough("div") }));
vi.mock("@/components/ui/scroll-cue-container", () => ({
  ScrollCueContainer: passthrough("div"),
}));
vi.mock("@/components/ui/select", () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value?: string;
    onValueChange?: (val: string) => void;
    children?: ReactNode;
  }) =>
    createElement(
      "div",
      {
        "data-testid": "mock-select-root",
        "data-value": value ?? "",
        onClick: onValueChange,
      },
      children,
    ),
  SelectContent: passthrough("div"),
  SelectItem: ({ value, children }: { value: string; children?: ReactNode }) =>
    createElement("div", { "data-select-item": value }, children),
  SelectTrigger: passthrough("button"),
  SelectValue: passthrough("span"),
}));
vi.mock("@/components/ui/separator", () => ({ Separator: passthrough("hr") }));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-dialog": "open" }, children) : null,
  DialogContent: passthrough("div"),
  DialogDescription: passthrough("p"),
  DialogFooter: passthrough("div"),
  DialogHeader: passthrough("div"),
  DialogTitle: passthrough("h2"),
}));
vi.mock("@/components/ui/sheet", () => ({
  Sheet: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-sheet": "open" }, children) : null,
  SheetContent: passthrough("div"),
  SheetDescription: passthrough("p"),
  SheetHeader: passthrough("div"),
  SheetTitle: passthrough("h2"),
}));
vi.mock("@/components/ui/stamp", () => ({
  Stamp: ({ text }: { text?: string }) => createElement("span", { "data-stamp": text }, text),
}));
vi.mock("@/components/ui/sticky-note", () => ({
  StickyNote: passthrough("div"),
  StickyNoteContent: passthrough("div"),
  StickyNoteFooter: passthrough("div"),
  StickyNoteTitle: passthrough("div"),
}));
vi.mock("@/components/ui/tabs", () => ({
  Tabs: passthrough("div"),
  TabsContent: passthrough("div"),
  TabsList: passthrough("div"),
  TabsTrigger: passthrough("button"),
}));
vi.mock("@/components/ui/textarea", () => ({ Textarea: passthrough("textarea") }));

import {
  hasTextbookPdf,
  TeacherLessonPrepView,
} from "@/features/teacher/TeacherLessonPrepView";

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
    child.parentNode = this;
    if (idx === -1) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild(child: MiniNode): MiniNode {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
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

  set textContent(v: string) {
    this.childNodes = [];
    if (v) {
      const textNode = new MiniText(v, this.ownerDocument);
      textNode.parentNode = this;
      this.childNodes.push(textNode);
    }
  }
}

class MiniText extends MiniNode {
  data: string;

  constructor(data: string, ownerDocument: MiniDocument) {
    super(3, ownerDocument);
    this.data = data;
  }

  get nodeValue(): string {
    return this.data;
  }

  set nodeValue(v: string) {
    this.data = String(v);
  }

  override get textContent(): string {
    return this.data;
  }

  override set textContent(v: string) {
    this.data = String(v);
  }
}

class MiniComment extends MiniNode {
  data: string;

  constructor(data: string, ownerDocument: MiniDocument) {
    super(8, ownerDocument);
    this.data = data;
  }

  override get textContent(): string {
    return "";
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, Set<Listener>>();
  value = "";
  checked = false;
  disabled = false;
  type = "";

  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, ownerDocument);
    this.tagName = tagName.toUpperCase();
  }

  get nodeName(): string {
    return this.tagName;
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(v: string) {
    this.attributes.set("class", String(v));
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

  findByTestId(testId: string): MiniElement | null {
    if (this.getAttribute("data-testid") === testId) return this;
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        const hit = child.findByTestId(testId);
        if (hit) return hit;
      }
    }
    return null;
  }
}

class MiniDocument extends MiniNode {
  body: MiniElement;
  documentElement: MiniElement;
  defaultView: Record<string, unknown> | null = null;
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
    return new MiniText(String(text), this);
  }

  createComment(text: string): MiniComment {
    return new MiniComment(String(text), this);
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

function getReactProps(el: MiniElement | null): Record<string, (...args: unknown[]) => unknown> {
  if (!el) return {};
  const key = Object.keys(el as unknown as Record<string, unknown>).find((k) =>
    k.startsWith("__reactProps$"),
  );
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key] ?? {};
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
}

function makeTextbook(overrides: Partial<TextbookSummary>): TextbookSummary {
  return {
    id: "tb_base",
    regionCode: "national",
    regionNameZh: "全国统编",
    regionNameEn: "National",
    stage: "middle",
    schoolSystem: "6-3",
    gradeLevel: 8,
    semester: "上册",
    semesterEn: "Semester 1",
    subjectCode: "math",
    subjectZh: "数学",
    subjectEn: "Math",
    titleZh: "义务教育教科书·数学八年级上册",
    titleEn: "Math Grade 8A",
    editionName: "人教版",
    publisher: "人民教育出版社",
    revisionYear: 2024,
    curriculumStandardZh: "新课标",
    curriculumStandardEn: "Standard",
    chapterCount: 2,
    hasPdf: false,
    ...overrides,
  };
}

const CLASSES: SchoolClassSummary[] = [
  {
    id: "cls-math-8a",
    className: "八年级(1)班",
    classNameEn: "Grade 8 Class 1",
    stage: "middle",
    gradeLevel: 8,
    subject: "数学",
    studentCount: 36,
    academicYear: "2026-2027",
  },
];

const EMPTY_MISTAKES: ClassMistakesAnalyticsResponse = {
  classId: "cls-math-8a",
  className: "八年级(1)班",
  classNameEn: "Grade 8 Class 1",
  classSubject: "数学",
  totalStudents: 36,
  totalUnmasteredMistakes: 0,
  affectedStudents: 0,
  knowledgeGroups: [],
  frequentMistakes: [],
  weakNodes: [],
  generatedAt: "2026-12-27T08:00:00.000Z",
};

const CHAPTERS_NO_PDF: TextbookChapterNode[] = [
  {
    id: "ch_nopdf_1",
    textbookId: "tb_catalog_only",
    parentId: null,
    sortOrder: 1,
    nodeType: "section",
    code: "11.1",
    titleZh: "与三角形有关的线段",
    titleEn: "Segments Related to Triangles",
    learningObjectives: "理解三角形三边关系与高、中线、角平分线。",
    keyPoints: ["三角形三边关系", "高与中线"],
    curriculumStandard: "课标要求",
    startPage: 2,
    endPage: 8,
    children: [],
  },
];

const CHAPTERS_WITH_PDF: TextbookChapterNode[] = [
  {
    id: "ch_pdf_1",
    textbookId: "tb_with_pdf",
    parentId: null,
    sortOrder: 1,
    nodeType: "section",
    code: "21.1",
    titleZh: "一元二次方程",
    titleEn: "Quadratic Equations",
    learningObjectives: "掌握一元二次方程的一般形式。",
    keyPoints: ["一元二次方程定义"],
    curriculumStandard: "课标要求",
    startPage: 1,
    endPage: 4,
    children: [],
  },
];

describe("TeacherLessonPrepView：无 PDF 教材前置拦截，杜绝 404 请求", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    const g = globalThis as unknown as Record<string, unknown>;
    const win = {
      document: doc,
      navigator: { userAgent: "vitest-mini-dom" },
      HTMLElement: MiniElement,
      HTMLIFrameElement: class MiniIFrame extends MiniElement {},
      Element: MiniElement,
      Node: MiniNode,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    doc.defaultView = win;
    g.window = win;
    g.document = doc;
    g.Node = MiniNode;
    g.Element = MiniElement;
    g.HTMLElement = MiniElement;
    g.HTMLIFrameElement = win.HTMLIFrameElement;
    g.IS_REACT_ACT_ENVIRONMENT = true;
    root = createRoot(container as unknown as HTMLElement);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    const g = globalThis as unknown as Record<string, unknown>;
    delete g.window;
    delete g.document;
    delete g.Node;
    delete g.Element;
    delete g.HTMLElement;
    delete g.HTMLIFrameElement;
    delete g.IS_REACT_ACT_ENVIRONMENT;
  });

  it("hasTextbookPdf 工具函数正确识别有/无 PDF 教材", () => {
    expect(hasTextbookPdf(null)).toBe(false);
    expect(hasTextbookPdf(undefined)).toBe(false);
    expect(hasTextbookPdf(makeTextbook({ hasPdf: false }))).toBe(false);
    expect(hasTextbookPdf(makeTextbook({ hasPdf: true }))).toBe(true);
    expect(hasTextbookPdf(makeTextbook({ hasPdf: undefined, pdfUrl: "" }))).toBe(false);
    expect(
      hasTextbookPdf(makeTextbook({ hasPdf: undefined, pdfUrl: "/api/textbooks/tb_1/pdf" })),
    ).toBe(true);
    expect(
      hasTextbookPdf(makeTextbook({ hasPdf: undefined, pdfFilename: "math_9a.pdf" })),
    ).toBe(true);
  });

  it("切换到无 PDF 教材时不发起 openBuiltinTextbookReaderLightApi 请求，切换到有 PDF 教材时正常加载正文", async () => {
    const noPdfBook = makeTextbook({
      id: "tb_catalog_only",
      titleZh: "八年级数学目录版（无 PDF）",
      hasPdf: false,
      pdfUrl: "",
    });
    const pdfBook = makeTextbook({
      id: "tb_with_pdf",
      titleZh: "九年级数学电子书（含 PDF）",
      hasPdf: true,
      pdfUrl: "/api/textbooks/tb_with_pdf/pdf",
    });

    const workbenchItems: WorkbenchTextbookItem[] = [
      {
        textbook: noPdfBook,
        sources: ["class_binding"],
        bindings: [],
        uploadedDocCount: 0,
        updatedAt: "2026-12-27T08:00:00.000Z",
      },
      {
        textbook: pdfBook,
        sources: ["class_binding"],
        bindings: [],
        uploadedDocCount: 1,
        updatedAt: "2026-12-27T08:00:00.000Z",
      },
    ];

    mockListLessonPlans.mockResolvedValue({ lessonPlans: [] });
    mockFetchWorkbenchTextbooks.mockResolvedValue({ items: workbenchItems });
    mockFetchClassMistakesAnalyticsApi.mockResolvedValue(EMPTY_MISTAKES);
    mockFetchTextbooks.mockResolvedValue({ textbooks: [noPdfBook, pdfBook] });
    mockFetchTextbookDetail.mockImplementation((tbId: string) => {
      if (tbId === "tb_catalog_only") {
        return Promise.resolve({ textbook: noPdfBook, chapters: CHAPTERS_NO_PDF });
      }
      return Promise.resolve({ textbook: pdfBook, chapters: CHAPTERS_WITH_PDF });
    });
    mockOpenBuiltinTextbookReaderLightApi.mockResolvedValue({
      document: { id: "doc_pdf_1", filename: "math_9a.pdf", totalPages: 120 },
      chunks: [],
      annotations: [],
    });
    mockFetchDocumentChunksApi.mockResolvedValue({
      chunks: [
        {
          id: "chunk_1",
          documentId: "doc_pdf_1",
          pageNumber: 2,
          heading: "一元二次方程的概念",
          content: "只含有一个未知数，并且未知数的最高次数是 2 的整式方程叫做一元二次方程。",
        },
      ],
    });

    await act(async () => {
      root?.render(
        createElement(TeacherLessonPrepView, {
          classes: CLASSES,
          selectedClassId: "cls-math-8a",
          onSelectClassId: vi.fn(),
        }),
      );
      await flushMicrotasks();
    });

    // 1. 点击打开教材章节阅读（默认选中首本无 PDF 教材）
    const openReaderBtn = container.findByTestId("lesson-open-textbook-reader-btn");
    expect(openReaderBtn).not.toBeNull();

    await act(async () => {
      getReactProps(openReaderBtn).onClick?.({});
      await flushMicrotasks();
    });

    // 应展示章节大纲与无 PDF 友好提示，且严格 0 次调用 openBuiltinTextbookReaderLightApi / fetchDocumentChunksApi
    expect(mockFetchTextbookDetail).toHaveBeenCalledWith("tb_catalog_only");
    expect(mockOpenBuiltinTextbookReaderLightApi).not.toHaveBeenCalled();
    expect(mockFetchDocumentChunksApi).not.toHaveBeenCalled();
    expect(container.textContent).toContain("与三角形有关的线段");
    expect(container.findByTestId("lesson-textbook-no-pdf-hint")).not.toBeNull();

    // 2. 切换到含 PDF 教材，应正常调用阅读器与正文分块接口
    const pdfTextbookBtn = container.findByTestId("lesson-textbook-option-tb_with_pdf");
    expect(pdfTextbookBtn).not.toBeNull();

    await act(async () => {
      getReactProps(pdfTextbookBtn).onClick?.({});
      await flushMicrotasks();
    });

    expect(mockFetchTextbookDetail).toHaveBeenCalledWith("tb_with_pdf");
    expect(mockOpenBuiltinTextbookReaderLightApi).toHaveBeenCalledTimes(1);
    expect(mockOpenBuiltinTextbookReaderLightApi).toHaveBeenCalledWith(
      "tb_with_pdf",
      { includeChunks: false },
      expect.any(AbortSignal),
    );
    expect(mockFetchDocumentChunksApi).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("只含有一个未知数");
    expect(container.findByTestId("lesson-textbook-no-pdf-hint")).toBeNull();

    // 3. 切回无 PDF 教材，应清空旧正文且不再发起任何阅读器请求
    const catalogOnlyBtn = container.findByTestId("lesson-textbook-option-tb_catalog_only");
    expect(catalogOnlyBtn).not.toBeNull();

    await act(async () => {
      getReactProps(catalogOnlyBtn).onClick?.({});
      await flushMicrotasks();
    });

    expect(mockOpenBuiltinTextbookReaderLightApi).toHaveBeenCalledTimes(1);
    expect(mockFetchDocumentChunksApi).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("只含有一个未知数");
    expect(container.findByTestId("lesson-textbook-no-pdf-hint")).not.toBeNull();
  });
});
