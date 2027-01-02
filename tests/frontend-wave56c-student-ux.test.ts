import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  MistakeNotebookItem,
  StudentAssignmentDetail,
  TextbookAnnotationItem,
  TextbookSummary,
} from "@shared/types";

const {
  // Mistakes API mocks
  mockListStudentMistakes,
  mockListDueStudentMistakes,
  mockGetStudentMistakeReviewStats,
  mockUpdateStudentMistake,
  mockCreateStudentMistake,
  mockDeleteStudentMistake,
  mockReviewStudentMistake,
  mockUndoStudentMistakeReview,
  // Assignments API mocks
  mockSubmitStudentAssignment,
  mockStartStudentAssignment,
  mockSaveAssignmentDraft,
  mockUnsubmitStudentAssignment,
  mockUploadStorageFile,
  mockImportMistakeFromSubmission,
  // Textbooks API mocks
  mockFetchWorkbenchTextbooks,
  mockFetchTextbookDetail,
  mockFetchStudentTextbookProgress,
  mockOpenBuiltinTextbookReaderLightApi,
  mockFetchDocumentChunksApi,
  mockCreateDocumentAnnotationApi,
  mockDeleteDocumentAnnotationApi,
  // Shared / Toast mocks
  mockToastSuccess,
  mockToastError,
  mockToastWarning,
  mockGuardWrite,
  mockUseStudentSandboxWriteGuard,
  passthrough,
} = vi.hoisted(() => {
  const makePassthrough = (tag = "div") => {
    const Comp = ({
      children,
      onClick,
      onChange,
      onBlur,
      onKeyDown,
      onPaste,
      onSubmit,
      onMouseUp,
      onFocus,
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
      onBlur?: (...args: unknown[]) => void;
      onKeyDown?: (...args: unknown[]) => void;
      onPaste?: (...args: unknown[]) => void;
      onSubmit?: (...args: unknown[]) => void;
      onMouseUp?: (...args: unknown[]) => void;
      onFocus?: (...args: unknown[]) => void;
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
      if (onBlur) domProps.onBlur = onBlur;
      if (onKeyDown) domProps.onKeyDown = onKeyDown;
      if (onPaste) domProps.onPaste = onPaste;
      if (onSubmit) domProps.onSubmit = onSubmit;
      if (onMouseUp) domProps.onMouseUp = onMouseUp;
      if (onFocus) domProps.onFocus = onFocus;
      for (const [k, v] of Object.entries(props)) {
        if (k.startsWith("data-") || k.startsWith("aria-")) {
          domProps[k] = v;
        }
      }
      return createElement(tag, domProps, children);
    };
    return Comp;
  };

  const guardWrite = vi.fn(() => true);

  return {
    mockListStudentMistakes: vi.fn().mockResolvedValue({ mistakes: [] }),
    mockListDueStudentMistakes: vi.fn().mockResolvedValue({ items: [] }),
    mockGetStudentMistakeReviewStats: vi.fn().mockResolvedValue({
      reviewedToday: 0,
      dueCount: 0,
      masteredCount: 0,
    }),
    mockUpdateStudentMistake: vi.fn(),
    mockCreateStudentMistake: vi.fn(),
    mockDeleteStudentMistake: vi.fn().mockResolvedValue({ ok: true }),
    mockReviewStudentMistake: vi.fn(),
    mockUndoStudentMistakeReview: vi.fn().mockResolvedValue({ ok: true }),

    mockSubmitStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockStartStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockSaveAssignmentDraft: vi.fn().mockResolvedValue({
      draftUpdatedAt: "2026-12-27T01:02:03.000Z",
    }),
    mockUnsubmitStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockUploadStorageFile: vi.fn().mockResolvedValue({ object: { key: "mock/hw.png" } }),
    mockImportMistakeFromSubmission: vi
      .fn()
      .mockResolvedValue({ alreadyImported: false, createdCount: 1 }),

    mockFetchWorkbenchTextbooks: vi.fn().mockResolvedValue({ items: [] }),
    mockFetchTextbookDetail: vi.fn().mockResolvedValue({ chapters: [] }),
    mockFetchStudentTextbookProgress: vi.fn().mockResolvedValue({ chapters: {} }),
    mockOpenBuiltinTextbookReaderLightApi: vi.fn().mockResolvedValue({
      document: { id: "doc-1", pageCount: 12 },
      annotations: [],
      chunks: [],
      chunkCount: 12,
    }),
    mockFetchDocumentChunksApi: vi.fn().mockResolvedValue({ chunks: [], chunkCount: 12 }),
    mockCreateDocumentAnnotationApi: vi.fn(),
    mockDeleteDocumentAnnotationApi: vi.fn().mockResolvedValue({ ok: true }),

    mockToastSuccess: vi.fn(),
    mockToastError: vi.fn(),
    mockToastWarning: vi.fn(),
    mockGuardWrite: guardWrite,
    mockUseStudentSandboxWriteGuard: vi.fn(() => ({
      isSandbox: false,
      guardWrite,
    })),
    passthrough: makePassthrough,
  };
});

vi.mock("@/api", () => ({
  listStudentMistakes: (...args: unknown[]) => mockListStudentMistakes(...args),
  listDueStudentMistakes: (...args: unknown[]) => mockListDueStudentMistakes(...args),
  getStudentMistakeReviewStats: (...args: unknown[]) => mockGetStudentMistakeReviewStats(...args),
  updateStudentMistake: (...args: unknown[]) => mockUpdateStudentMistake(...args),
  createStudentMistake: (...args: unknown[]) => mockCreateStudentMistake(...args),
  deleteStudentMistake: (...args: unknown[]) => mockDeleteStudentMistake(...args),
  reviewStudentMistake: (...args: unknown[]) => mockReviewStudentMistake(...args),
  undoStudentMistakeReview: (...args: unknown[]) => mockUndoStudentMistakeReview(...args),

  submitStudentAssignment: (...args: unknown[]) => mockSubmitStudentAssignment(...args),
  startStudentAssignment: (...args: unknown[]) => mockStartStudentAssignment(...args),
  saveAssignmentDraft: (...args: unknown[]) => mockSaveAssignmentDraft(...args),
  unsubmitStudentAssignment: (...args: unknown[]) => mockUnsubmitStudentAssignment(...args),
  uploadStorageFile: (...args: unknown[]) => mockUploadStorageFile(...args),
  importMistakeFromSubmission: (...args: unknown[]) => mockImportMistakeFromSubmission(...args),

  fetchWorkbenchTextbooks: (...args: unknown[]) => mockFetchWorkbenchTextbooks(...args),
  fetchTextbooks: vi.fn().mockResolvedValue({ textbooks: [] }),
  addWorkbenchTextbooks: vi.fn().mockResolvedValue({ ok: true }),
  removeWorkbenchTextbook: vi.fn().mockResolvedValue({ ok: true }),
  registerAndParseDocumentApi: vi.fn().mockResolvedValue({ ok: true }),
  fetchTextbookDetail: (...args: unknown[]) => mockFetchTextbookDetail(...args),
  fetchStudentTextbookProgress: (...args: unknown[]) => mockFetchStudentTextbookProgress(...args),
  updateStudentChapterProgress: vi.fn().mockResolvedValue({ progress: { isBookmarked: true } }),
  createDocumentAnnotationApi: (...args: unknown[]) => mockCreateDocumentAnnotationApi(...args),
  deleteDocumentAnnotationApi: (...args: unknown[]) => mockDeleteDocumentAnnotationApi(...args),
}));

vi.mock("@/lib/textbook-chunks-api", () => ({
  openBuiltinTextbookReaderLightApi: (...args: unknown[]) =>
    mockOpenBuiltinTextbookReaderLightApi(...args),
  fetchDocumentChunksApi: (...args: unknown[]) => mockFetchDocumentChunksApi(...args),
  isAbortError: () => false,
  mergeChunksIntoPageCache: (prev: Record<number, unknown>) => prev,
  mergeOcrResponseIntoPageCache: (prev: Record<number, unknown>) => prev,
}));

vi.mock("@/core", () => ({
  streamContextualAIChat: vi.fn(),
}));

vi.mock("@/features/shared/InAppPdfViewer", () => ({
  default: ({ url, page }: { url?: string; page?: number }) =>
    createElement("div", {
      "data-testid": "mock-in-app-pdf-viewer",
      "data-url": url ?? "",
      "data-page": String(page ?? 1),
    }),
}));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: vi.fn(() => ({
    promise: new Promise(() => {}),
    destroy: vi.fn().mockResolvedValue(undefined),
  })),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
    warning: (...args: unknown[]) => mockToastWarning(...args),
    info: vi.fn(),
  },
}));

vi.mock("@/features/shared/workbench-primitives", async () => {
  const actual = await vi.importActual<typeof import("@/features/shared/workbench-primitives")>(
    "@/features/shared/workbench-primitives",
  );
  return {
    ...actual,
    useRoleSandboxWriteGuard: () => mockUseStudentSandboxWriteGuard(),
  };
});

vi.mock("@/components/ui/alert", () => ({
  Alert: passthrough("div"),
  AlertDescription: passthrough("div"),
  AlertTitle: passthrough("div"),
}));
vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-alert-dialog": "open" }, children) : null,
  AlertDialogAction: passthrough("button"),
  AlertDialogCancel: passthrough("button"),
  AlertDialogContent: passthrough("div"),
  AlertDialogDescription: passthrough("div"),
  AlertDialogFooter: passthrough("div"),
  AlertDialogHeader: passthrough("div"),
  AlertDialogTitle: passthrough("div"),
}));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-dialog": "open" }, children) : null,
  DialogContent: passthrough("div"),
  DialogDescription: passthrough("div"),
  DialogFooter: passthrough("div"),
  DialogHeader: passthrough("div"),
  DialogTitle: passthrough("div"),
}));
vi.mock("@/components/ui/sheet", () => ({
  Sheet: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-sheet": "open" }, children) : null,
  SheetContent: passthrough("div"),
  SheetDescription: passthrough("div"),
  SheetHeader: passthrough("div"),
  SheetTitle: passthrough("div"),
}));
vi.mock("@/components/ui/flip-card", () => ({
  FlipCard: ({
    flipped,
    children,
  }: {
    flipped?: boolean;
    children?: ReactNode;
  }) =>
    createElement(
      "div",
      { "data-testid": "flip-card", "data-flipped": flipped ? "true" : "false" },
      children,
    ),
  FlipCardFront: passthrough("div"),
  FlipCardBack: passthrough("div"),
  FlipCardTrigger: passthrough("button"),
}));
vi.mock("@/components/ui/tabs", () => {
  let currentOnValueChange: ((val: string) => void) | undefined;
  return {
    Tabs: ({
      value,
      onValueChange,
      children,
    }: {
      value?: string;
      onValueChange?: (val: string) => void;
      children?: ReactNode;
    }) => {
      currentOnValueChange = onValueChange;
      return createElement("div", { "data-tabs-value": value ?? "" }, children);
    },
    TabsList: passthrough("div"),
    TabsTrigger: ({
      value,
      children,
      ...rest
    }: {
      value: string;
      children?: ReactNode;
      [key: string]: unknown;
    }) => {
      const handler = currentOnValueChange;
      return createElement(
        "button",
        {
          type: "button",
          "data-tab-trigger": value,
          "data-testid": rest["data-testid"],
          onClick: () => handler?.(value),
        },
        children,
      );
    },
    TabsContent: passthrough("div"),
  };
});
vi.mock("@/components/ui/collapsible", () => ({
  Collapsible: passthrough("div"),
  CollapsibleContent: passthrough("div"),
  CollapsibleTrigger: passthrough("div"),
}));
vi.mock("@/components/ui/popover", () => ({
  Popover: passthrough("div"),
  PopoverContent: passthrough("div"),
  PopoverTrigger: passthrough("div"),
}));
vi.mock("@/components/ui/select", () => ({
  Select: passthrough("div"),
  SelectContent: passthrough("div"),
  SelectItem: passthrough("div"),
  SelectTrigger: passthrough("button"),
  SelectValue: passthrough("span"),
}));
vi.mock("@/components/ui/badge", () => ({ Badge: passthrough("span") }));
vi.mock("@/components/ui/breadcrumb", () => ({
  Breadcrumb: passthrough("nav"),
  BreadcrumbItem: passthrough("li"),
  BreadcrumbLink: passthrough("a"),
  BreadcrumbList: passthrough("ol"),
  BreadcrumbPage: passthrough("span"),
  BreadcrumbSeparator: passthrough("span"),
}));
vi.mock("@/components/ui/bubble", () => ({
  Bubble: passthrough("div"),
  BubbleContent: passthrough("div"),
}));
vi.mock("@/components/ui/button", () => ({ Button: passthrough("button") }));
vi.mock("@/components/ui/checkbox", () => ({ Checkbox: passthrough("input") }));
vi.mock("@/components/ui/empty", () => ({
  Empty: passthrough("div"),
  EmptyDescription: passthrough("div"),
  EmptyHeader: passthrough("div"),
  EmptyMedia: passthrough("div"),
  EmptyTitle: passthrough("div"),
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
vi.mock("@/components/ui/radio-group", () => ({
  RadioGroup: passthrough("div"),
  RadioGroupItem: passthrough("input"),
}));
vi.mock("@/components/ui/seal", () => ({ Seal: passthrough("span") }));
vi.mock("@/components/ui/separator", () => ({ Separator: passthrough("hr") }));
vi.mock("@/components/ui/stamp", () => ({ Stamp: passthrough("span") }));
vi.mock("@/components/ui/sticky-note", () => ({
  StickyNote: passthrough("div"),
  StickyNoteContent: passthrough("div"),
  StickyNoteFooter: passthrough("div"),
  StickyNoteTitle: passthrough("div"),
}));
vi.mock("@/components/ui/table", () => ({
  Table: passthrough("table"),
  TableBody: passthrough("tbody"),
  TableCell: passthrough("td"),
  TableHead: passthrough("th"),
  TableHeader: passthrough("thead"),
  TableRow: passthrough("tr"),
}));
vi.mock("@/components/ui/tally", () => ({ Tally: passthrough("span") }));
vi.mock("@/components/ui/textarea", () => ({ Textarea: passthrough("textarea") }));

import {
  inferMistakeFieldsFromStem,
  StudentMistakesView,
} from "@/features/student/StudentMistakesView";
import {
  isStemAssignment,
  StudentAssignmentsView,
} from "@/features/student/StudentAssignmentsView";
import { StudentTextbooksView } from "@/features/student/StudentTextbooksView";

// =================== 轻量级内存 DOM 垫片 ===================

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
    setProperty(name: string, val: string) {
      this[name] = val;
    },
    removeProperty(name: string) {
      delete this[name];
    },
  };
  value = "";
  checked = false;
  disabled = false;
  private listeners = new Map<string, Set<Listener>>();

  constructor(tag: string, ownerDocument: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ownerDocument);
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.namespaceURI = ns;
  }

  get children(): MiniElement[] {
    return this.childNodes.filter((c): c is MiniElement => c instanceof MiniElement);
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

  getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  querySelector(_selector: string): MiniElement | null {
    return null;
  }

  querySelectorAll(_selector: string): MiniElement[] {
    return [];
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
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
    const type = String(event.type);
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

  findByTag(tag: string): MiniElement | null {
    if (this.tagName === tag.toUpperCase()) return this;
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        const found = child.findByTag(tag);
        if (found) return found;
      }
    }
    return null;
  }

  findAllByTag(tag: string): MiniElement[] {
    const out: MiniElement[] = [];
    if (this.tagName === tag.toUpperCase()) out.push(this);
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        out.push(...child.findAllByTag(tag));
      }
    }
    return out;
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
  private listeners = new Map<string, Set<Listener>>();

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

  createComment(_data: string): MiniNode {
    return new MiniNode(8, this);
  }

  querySelector(_selector: string): MiniElement | null {
    return null;
  }

  querySelectorAll(_selector: string): MiniElement[] {
    return [];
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
    const set = this.listeners.get(String(event.type));
    if (set) {
      for (const fn of Array.from(set)) {
        fn(event);
      }
    }
    return true;
  }
}

function getReactProps(el: MiniElement | null): Record<string, (...args: unknown[]) => unknown> {
  if (!el) return {};
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key] ?? {};
}

function makeMistakeFixture(overrides: Partial<MistakeNotebookItem> = {}): MistakeNotebookItem {
  return {
    id: "m-1",
    studentUserId: "stu-1",
    classId: null,
    courseId: null,
    assignmentId: null,
    submissionId: null,
    subject: "数学",
    knowledgePoint: "二次函数顶点式",
    questionText: "求抛物线 y = 2x^2 - 4x + 5 的顶点坐标。",
    studentAnswer: "(1, 5)",
    correctAnswer: "(1, 3)",
    errorReason: "配方时漏乘二次项系数 2",
    difficulty: "medium",
    notes: "配方前先提系数",
    masteryStatus: "reviewing",
    sourceType: "manual",
    practiceCount: 1,
    lastPracticedAt: null,
    dueAt: "2026-12-27T00:00:00.000Z",
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

function makeAssignmentFixture(
  overrides: Partial<StudentAssignmentDetail> = {},
): StudentAssignmentDetail {
  return {
    id: "asg-1",
    courseId: "course-math-9",
    courseNameZh: "九年级数学",
    courseNameEn: "Grade 9 Mathematics",
    classId: "class-math-9a",
    className: "初三数学一班",
    classNameEn: "Math 9A",
    titleZh: "二次函数综合练习",
    titleEn: "Quadratic Practice",
    descriptionZh: "完成下列题目。",
    descriptionEn: "Finish all questions.",
    dueAt: "2026-12-28T12:00:00.000Z",
    maxScore: 100,
    status: "published",
    assignmentType: "homework",
    timeLimitMinutes: null,
    questions: [
      {
        id: "q1",
        type: "short_answer",
        prompt: "求 y = x^2 的顶点",
        points: 50,
      },
      {
        id: "q2",
        type: "short_answer",
        prompt: "求对称轴方程",
        points: 50,
      },
    ],
    rubric: [],
    submissionId: null,
    submissionContent: "",
    quizAnswers: [],
    submissionAttachmentKey: null,
    submissionStatus: "pending",
    score: null,
    feedback: null,
    aiSuggestedScore: null,
    aiFeedback: null,
    submittedAt: null,
    gradedAt: null,
    startedAt: null,
    isOverdue: false,
    ...overrides,
  };
}

function makeTextbookFixture(overrides: Partial<TextbookSummary> = {}): TextbookSummary {
  return {
    id: "tb-1",
    regionCode: "CN-ALL",
    regionNameZh: "全国通用",
    regionNameEn: "National",
    stage: "middle",
    schoolSystem: "6-3",
    gradeLevel: 9,
    semester: "上册",
    semesterEn: "Term 1",
    subjectCode: "math",
    subjectZh: "数学",
    subjectEn: "Mathematics",
    titleZh: "人教版九年级数学上册",
    titleEn: "Math G9",
    editionName: "2025 修订版",
    publisher: "人民教育出版社",
    revisionYear: 2025,
    curriculumStandardZh: "义务教育数学课程标准（2022年版）",
    curriculumStandardEn: "Compulsory Math Standard",
    chapterCount: 5,
    hasPdf: true,
    ...overrides,
  };
}

describe("Wave 56C：学生核心学习动线零点击与原位直编升级", () => {
  let miniDoc: MiniDocument;
  let miniWindow: {
    document: MiniDocument;
    navigator: { userAgent: string };
    HTMLIFrameElement: unknown;
    addEventListener: (type: string, fn: Listener) => void;
    removeEventListener: (type: string, fn: Listener) => void;
    dispatchEvent: (event: Record<string, unknown>) => void;
    getSelection: () => { toString: () => string };
    setInterval: typeof setInterval;
    clearInterval: typeof clearInterval;
    setTimeout: typeof setTimeout;
    clearTimeout: typeof clearTimeout;
  };
  let container: MiniElement;
  let root: Root | null = null;
  let windowListeners: Map<string, Set<Listener>>;
  let mockSelectionText = "";

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T00:00:00.000Z"));
    vi.clearAllMocks();
    mockSelectionText = "";
    mockGuardWrite.mockReturnValue(true);
    mockUseStudentSandboxWriteGuard.mockReturnValue({
      isSandbox: false,
      guardWrite: mockGuardWrite,
    });

    miniDoc = new MiniDocument();
    windowListeners = new Map();
    miniWindow = {
      document: miniDoc,
      navigator: { userAgent: "node-vitest" },
      HTMLIFrameElement: class {},
      addEventListener: (type: string, fn: Listener) => {
        let set = windowListeners.get(type);
        if (!set) {
          set = new Set();
          windowListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: Listener) => {
        windowListeners.get(type)?.delete(fn);
      },
      dispatchEvent: (event: Record<string, unknown>) => {
        const set = windowListeners.get(String(event.type));
        if (set) {
          for (const fn of Array.from(set)) {
            fn(event);
          }
        }
      },
      getSelection: () => ({ toString: () => mockSelectionText }),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
    miniDoc.defaultView = miniWindow;

    const g = globalThis as unknown as Record<string, unknown>;
    g.window = miniWindow;
    g.document = miniDoc;
    g.Node = MiniNode;
    g.Element = MiniElement;
    g.HTMLElement = MiniElement;
    g.HTMLIFrameElement = class {};
    g.IS_REACT_ACT_ENVIRONMENT = true;

    container = miniDoc.createElement("div");
    miniDoc.body.appendChild(container);
    root = createRoot(container as unknown as Element);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    vi.useRealTimers();
    const g = globalThis as unknown as Record<string, unknown>;
    delete g.window;
    delete g.document;
    delete g.Node;
    delete g.Element;
    delete g.HTMLElement;
    delete g.HTMLIFrameElement;
    delete g.IS_REACT_ACT_ENVIRONMENT;
  });

  // =================== 1. 错题本升级 ===================

  describe("1. 错题本：原位直编反思、粘贴题干智能预填与翻转复习全键盘流", () => {
    it("inferMistakeFieldsFromStem 准确识别显式标签与常见学科/知识点关键词", () => {
      const physics = inferMistakeFieldsFromStem(
        "【物理】质量为 2kg 的物体在水平拉力作用下做匀加速直线运动，求加速度。",
      );
      expect(physics.subject).toBe("物理");
      expect(physics.knowledgePoint).toBe("牛顿运动定律与受力分析");

      const math = inferMistakeFieldsFromStem("已知抛物线 y = x^2 - 2x + 3，求二次函数顶点式。");
      expect(math.subject).toBe("数学");
      expect(math.knowledgePoint).toBe("二次函数与抛物线");

      const english = inferMistakeFieldsFromStem(
        "Choose the best option for this relative clause sentence in the test.",
      );
      expect(english.subject).toBe("英语");
      expect(english.knowledgePoint).toBe("定语从句");

      const explicitKp = inferMistakeFieldsFromStem(
        "学科：化学 知识点：酸碱中和滴定 将 20mL NaOH 溶液滴入 HCl 中。",
      );
      expect(explicitKp.subject).toBe("化学");
      expect(explicitKp.knowledgePoint).toBe("酸碱中和滴定");
    });

    it("目录卡片原位直编个人反思：点击直编、Enter 保存、Esc 取消且不弹 8 字段弹窗", async () => {
      const item = makeMistakeFixture();
      mockListStudentMistakes.mockResolvedValue({ mistakes: [item] });
      mockListDueStudentMistakes.mockResolvedValue({ items: [item] });
      mockUpdateStudentMistake.mockResolvedValue({
        mistake: { ...item, notes: "先提公因式 2 再配方" },
      });

      await act(async () => {
        root?.render(createElement(StudentMistakesView, {}));
        await Promise.resolve();
      });

      // 点击卡片「个人反思」进入行内编辑，全程不弹 Dialog
      const trigger = container.findByAttr("data-testid", "inline-reflection-trigger-m-1");
      expect(trigger).not.toBeNull();
      expect(container.findByAttr("data-dialog", "open")).toBeNull();

      await act(async () => {
        getReactProps(trigger).onClick?.({});
      });

      const input = container.findByAttr("data-testid", "inline-reflection-input-m-1");
      expect(input).not.toBeNull();
      expect(container.findByAttr("data-dialog", "open")).toBeNull();

      // 先测试 Esc 取消：不调用 updateStudentMistake
      await act(async () => {
        getReactProps(input).onChange?.({ target: { value: "误操作草稿" } });
      });
      await act(async () => {
        getReactProps(input).onKeyDown?.({
          key: "Escape",
          preventDefault: vi.fn(),
        });
      });
      expect(mockUpdateStudentMistake).not.toHaveBeenCalled();
      expect(container.findByAttr("data-testid", "inline-reflection-input-m-1")).toBeNull();

      // 再次进入直编并按 Enter 保存
      const triggerAgain = container.findByAttr("data-testid", "inline-reflection-trigger-m-1");
      await act(async () => {
        getReactProps(triggerAgain).onClick?.({});
      });
      const inputAgain = container.findByAttr("data-testid", "inline-reflection-input-m-1");
      await act(async () => {
        getReactProps(inputAgain).onChange?.({ target: { value: "先提公因式 2 再配方" } });
      });
      await act(async () => {
        getReactProps(inputAgain).onKeyDown?.({
          key: "Enter",
          nativeEvent: { isComposing: false },
          preventDefault: vi.fn(),
        });
        await Promise.resolve();
      });

      expect(mockUpdateStudentMistake).toHaveBeenCalledTimes(1);
      expect(mockUpdateStudentMistake).toHaveBeenCalledWith("m-1", {
        notes: "先提公因式 2 再配方",
      });
      expect(container.findByAttr("data-dialog", "open")).toBeNull();
    });

    it("翻转复习全键盘流（Space 翻卡、1-4 评分、Ctrl+Z 撤销、输入焦点拦截）与正反面问助教", async () => {
      const card1 = makeMistakeFixture({ id: "m-due-1", knowledgePoint: "欧姆定律" });
      const card2 = makeMistakeFixture({ id: "m-due-2", knowledgePoint: "勾股定理" });
      const onLaunchTutor = vi.fn();

      mockListStudentMistakes.mockResolvedValue({ mistakes: [card1, card2] });
      mockListDueStudentMistakes.mockResolvedValue({ items: [card1, card2] });
      mockReviewStudentMistake.mockResolvedValue({
        mistake: card1,
        reviewLog: { id: "log-1" },
        previousSnapshot: { stability: 1, difficulty: 5, dueAt: "2026-12-27T00:00:00.000Z" },
      });

      await act(async () => {
        root?.render(
          createElement(StudentMistakesView, {
            initialMode: "review",
            onLaunchTutor,
          }),
        );
        await Promise.resolve();
      });

      const getFlipCard = () => container.findByAttr("data-testid", "flip-card");
      expect(getFlipCard()?.getAttribute("data-flipped")).toBe("false");

      // 正面与背面均提供「问助教」入口并带入当前错题上下文
      const frontTutorBtn = container.findByAttr("data-testid", "review-front-ask-tutor");
      const backTutorBtn = container.findByAttr("data-testid", "review-back-ask-tutor");
      expect(frontTutorBtn).not.toBeNull();
      expect(backTutorBtn).not.toBeNull();

      await act(async () => {
        getReactProps(frontTutorBtn).onClick?.({ stopPropagation: vi.fn() });
      });
      expect(onLaunchTutor).toHaveBeenCalledWith(
        expect.objectContaining({
          mistakeId: "m-due-1",
          subject: "数学",
          knowledgePoint: "欧姆定律",
        }),
      );

      // 输入框聚焦时忽略 Space 与 1-4 快捷键
      await act(async () => {
        miniWindow.dispatchEvent({
          type: "keydown",
          key: " ",
          code: "Space",
          target: { tagName: "INPUT" },
          preventDefault: vi.fn(),
        });
      });
      expect(getFlipCard()?.getAttribute("data-flipped")).toBe("false");

      // 正常按 Space 翻面
      await act(async () => {
        miniWindow.dispatchEvent({
          type: "keydown",
          key: " ",
          code: "Space",
          target: { tagName: "BODY" },
          preventDefault: vi.fn(),
        });
      });
      expect(getFlipCard()?.getAttribute("data-flipped")).toBe("true");

      // 按数字键 3 提交「良好」自评
      await act(async () => {
        miniWindow.dispatchEvent({
          type: "keydown",
          key: "3",
          code: "Digit3",
          target: { tagName: "BODY" },
          preventDefault: vi.fn(),
        });
        await Promise.resolve();
      });
      expect(mockReviewStudentMistake).toHaveBeenCalledWith(
        "m-due-1",
        expect.objectContaining({ rating: 3 }),
      );

      // 按 Ctrl+Z 撤销上次评分
      await act(async () => {
        miniWindow.dispatchEvent({
          type: "keydown",
          key: "z",
          ctrlKey: true,
          target: { tagName: "BODY" },
          preventDefault: vi.fn(),
        });
        await Promise.resolve();
      });
      expect(mockUndoStudentMistakeReview).toHaveBeenCalledWith(
        "m-due-1",
        expect.objectContaining({ reviewLogId: "log-1" }),
      );
    });
  });

  // =================== 2. 作业答题纸升级 ===================

  describe("2. 作业答题纸：1.5s 防抖自动保存、按学科 STEM 公式栏与满完成度免弹窗直交", () => {
    it("isStemAssignment 正确区分理科与非理科作业", () => {
      expect(
        isStemAssignment({
          courseNameZh: "九年级数学",
          courseNameEn: "Math",
          className: "初三数学一班",
          classNameEn: "Math 9A",
          titleZh: "周测",
          titleEn: "Quiz",
        }),
      ).toBe(true);
      expect(
        isStemAssignment({
          courseNameZh: "九年级物理",
          courseNameEn: "Physics",
          className: "初三物理班",
          classNameEn: "Physics",
          titleZh: "欧姆定律实验",
          titleEn: "Ohm",
        }),
      ).toBe(true);
      expect(
        isStemAssignment({
          courseNameZh: "九年级语文",
          courseNameEn: "Chinese",
          className: "初三语文一班",
          classNameEn: "Chinese 9A",
          titleZh: "现代文阅读理解",
          titleEn: "Reading",
        }),
      ).toBe(false);
      expect(
        isStemAssignment({
          courseNameZh: "九年级英语",
          courseNameEn: "English",
          className: "初三英语一班",
          classNameEn: "English 9A",
          titleZh: "Unit 5 作文",
          titleEn: "Writing",
        }),
      ).toBe(false);
    });

    it("打开作业 hydrate 不触发自动保存；用户编辑停顿 1.5s 后静默保存，沙箱只读态静默跳过", async () => {
      const assignment = makeAssignmentFixture({ questions: [] });

      await act(async () => {
        root?.render(
          createElement(StudentAssignmentsView, {
            assignments: [assignment],
            initialAssignmentId: assignment.id,
          }),
        );
      });

      // 打开作业后 3 秒内不得触发无意义写请求
      await act(async () => {
        vi.advanceTimersByTime(3000);
        await Promise.resolve();
      });
      expect(mockSaveAssignmentDraft).not.toHaveBeenCalled();

      // 用户修改主观作答
      const textarea = container.findByAttr("id", "student-assignment-essay");
      expect(textarea).not.toBeNull();
      await act(async () => {
        getReactProps(textarea).onChange?.({ target: { value: "第一步：提取公因式" } });
      });

      // 1400ms 时尚未到达 1.5s 防抖阈值
      await act(async () => {
        vi.advanceTimersByTime(1400);
      });
      expect(mockSaveAssignmentDraft).not.toHaveBeenCalled();

      // 到达 1500ms 静默自动保存，且不弹打断性 Toast
      await act(async () => {
        vi.advanceTimersByTime(100);
        await Promise.resolve();
      });
      expect(mockSaveAssignmentDraft).toHaveBeenCalledTimes(1);
      expect(mockSaveAssignmentDraft).toHaveBeenCalledWith(
        assignment.id,
        expect.objectContaining({ answerText: "第一步：提取公因式" }),
      );
      expect(mockToastSuccess).not.toHaveBeenCalled();

      // 沙箱只读态下：静默跳过自动保存且不弹 guardWrite 拦截提示
      mockSaveAssignmentDraft.mockClear();
      mockGuardWrite.mockClear();
      mockUseStudentSandboxWriteGuard.mockReturnValue({
        isSandbox: true,
        guardWrite: mockGuardWrite,
      });

      await act(async () => {
        root?.render(
          createElement(StudentAssignmentsView, {
            assignments: [assignment],
            initialAssignmentId: assignment.id,
          }),
        );
      });
      const sandboxTextarea = container.findByAttr("id", "student-assignment-essay");
      await act(async () => {
        getReactProps(sandboxTextarea).onChange?.({ target: { value: "沙箱输入内容" } });
      });
      await act(async () => {
        vi.advanceTimersByTime(2000);
        await Promise.resolve();
      });
      expect(mockSaveAssignmentDraft).not.toHaveBeenCalled();
      expect(mockGuardWrite).not.toHaveBeenCalled();
    });

    it("理科作业默认展开 STEM 公式栏，非理科默认收起并支持手动展开", async () => {
      const chineseAsg = makeAssignmentFixture({
        id: "asg-cn",
        courseNameZh: "九年级语文",
        courseNameEn: "Grade 9 Chinese",
        className: "初三语文一班",
        classNameEn: "Chinese 9A",
        titleZh: "古诗词默写与赏析",
        titleEn: "Classical Poetry Appreciation",
      });

      await act(async () => {
        root?.render(
          createElement(StudentAssignmentsView, {
            assignments: [chineseAsg],
            initialAssignmentId: chineseAsg.id,
          }),
        );
      });

      expect(container.findByAttr("data-testid", "stem-symbols-panel")).toBeNull();
      const toggleBtn = container.findByAttr("data-testid", "stem-toolbar-toggle");
      expect(toggleBtn).not.toBeNull();

      await act(async () => {
        getReactProps(toggleBtn).onClick?.({});
      });
      expect(container.findByAttr("data-testid", "stem-symbols-panel")).not.toBeNull();

      // 切换到数学作业默认展开
      const mathAsg = makeAssignmentFixture({ id: "asg-math" });
      await act(async () => {
        root?.render(
          createElement(StudentAssignmentsView, {
            assignments: [mathAsg],
            initialAssignmentId: mathAsg.id,
          }),
        );
      });
      expect(container.findByAttr("data-testid", "stem-symbols-panel")).not.toBeNull();
    });

    it("100% 完成度免弹窗直交并附带撤回 Toast；存在未作答题时弹出确认框并显示未作答题数", async () => {
      // 1) 存在 1 道未作答题 -> 弹确认框并展示未作答题数
      const partialAsg = makeAssignmentFixture({
        id: "asg-partial",
        quizAnswers: [{ questionId: "q1", answer: "(0, 0)" }],
      });

      await act(async () => {
        root?.render(
          createElement(StudentAssignmentsView, {
            assignments: [partialAsg],
            initialAssignmentId: partialAsg.id,
          }),
        );
      });

      const submitBtnPartial = container.findByAttr("data-testid", "submit-assignment-btn");
      await act(async () => {
        getReactProps(submitBtnPartial).onClick?.({});
      });

      const confirmDialog = container.findByAttr("data-alert-dialog", "open");
      expect(confirmDialog).not.toBeNull();
      expect(confirmDialog?.textContent).toContain("还有 1 道题未作答");
      expect(mockSubmitStudentAssignment).not.toHaveBeenCalled();

      // 2) 100% 完成度 -> 免弹窗直接交卷并在 Toast 提供「撤回修改」撤销动作
      const fullAsg = makeAssignmentFixture({
        id: "asg-full",
        quizAnswers: [
          { questionId: "q1", answer: "(0, 0)" },
          { questionId: "q2", answer: "x = 0" },
        ],
      });

      await act(async () => {
        root?.render(
          createElement(StudentAssignmentsView, {
            assignments: [fullAsg],
            initialAssignmentId: fullAsg.id,
          }),
        );
      });

      const submitBtnFull = container.findByAttr("data-testid", "submit-assignment-btn");
      await act(async () => {
        getReactProps(submitBtnFull).onClick?.({});
        await Promise.resolve();
      });

      expect(container.findByAttr("data-alert-dialog", "open")).toBeNull();
      expect(mockSubmitStudentAssignment).toHaveBeenCalledTimes(1);
      expect(mockSubmitStudentAssignment).toHaveBeenCalledWith(
        "asg-full",
        expect.any(Object),
      );

      // 验证 Toast 带有「撤回修改」action 且点击后调用 unsubmitStudentAssignment
      expect(mockToastSuccess).toHaveBeenCalledWith(
        expect.stringContaining("作业已成功提交"),
        expect.objectContaining({
          action: expect.objectContaining({
            label: "撤回修改",
            onClick: expect.any(Function),
          }),
        }),
      );
      const toastOptions = mockToastSuccess.mock.calls[0]?.[1] as {
        action?: { onClick?: () => void };
      };
      await act(async () => {
        toastOptions.action?.onClick?.();
        await Promise.resolve();
      });
      expect(mockUnsubmitStudentAssignment).toHaveBeenCalledWith("asg-full");
    });
  });

  // =================== 3. 教材阅读器升级 ===================

  describe("3. 教材阅读器：移除 highlightMode 伪开关与合并单侧栏笔记", () => {
    it("源码契约：移除 highlightMode 与独立右侧全书笔记 Sheet，保留划词摘录与纯白纸面", () => {
      const src = readFileSync(
        resolve(process.cwd(), "src/client/features/student/StudentTextbooksView.tsx"),
        "utf8",
      );
      expect(src).not.toContain("highlightMode");
      expect(src).not.toContain("notesSheetOpen");
      expect(src).not.toContain("批注高亮");
      expect(src).not.toContain("全书笔记抽屉");
      expect(src).toContain("onMouseUp");
      expect(src).toContain("pdf-page-surface");
      expect(src).toContain("本页批注");
      expect(src).toContain("全书笔记");
    });

    it("右侧单栏支持「本页批注 / 全书笔记」切换，全书视图点击任意批注一键跳页，且正文划词仍正常摘录", async () => {
      const book = makeTextbookFixture();
      const annPage1: TextbookAnnotationItem = {
        id: "ann-1",
        documentId: "doc-1",
        schoolId: "s-1",
        userId: "u-1",
        pageNumber: 1,
        highlightText: "第一页定义",
        noteContent: "理解二次函数开口方向",
        color: "yellow",
        rect: null,
        createdAt: "2026-12-27T00:00:00.000Z",
        updatedAt: "2026-12-27T00:00:00.000Z",
      };
      const annPage5: TextbookAnnotationItem = {
        id: "ann-5",
        documentId: "doc-1",
        schoolId: "s-1",
        userId: "u-1",
        pageNumber: 5,
        highlightText: "第五页例题",
        noteContent: "配方法易错符号",
        color: "blue",
        rect: null,
        createdAt: "2026-12-27T00:00:00.000Z",
        updatedAt: "2026-12-27T00:00:00.000Z",
      };

      mockFetchWorkbenchTextbooks.mockResolvedValue({
        items: [{ textbook: book }],
      });
      mockOpenBuiltinTextbookReaderLightApi.mockResolvedValue({
        document: { id: "doc-1", pageCount: 12 },
        annotations: [annPage1, annPage5],
        chunks: [],
        chunkCount: 12,
      });

      await act(async () => {
        root?.render(createElement(StudentTextbooksView, {}));
        await Promise.resolve();
      });

      // 点击「打开批注阅读」进入阅读器
      const buttons = container.findAllByTag("button");
      const openBtn = buttons.find((b) => b.textContent.includes("打开批注阅读")) ?? null;
      expect(openBtn).not.toBeNull();

      await act(async () => {
        getReactProps(openBtn).onClick?.({});
        await Promise.resolve();
      });

      expect(container.findByAttr("data-student-view", "textbook-reader")).not.toBeNull();

      // 验证正文默认划词即摘录
      mockSelectionText = "二次函数顶点式推导";
      const article = container.findByTag("article");
      expect(article).not.toBeNull();
      await act(async () => {
        getReactProps(article).onMouseUp?.({});
      });
      const excerptPreview = container.findByAttr("data-testid", "selected-excerpt-preview");
      expect(excerptPreview?.textContent).toContain("二次函数顶点式推导");

      // 切换右侧单栏至「全书笔记」并点击第 5 页批注实现一键跳页
      const allTab = container.findByAttr("data-testid", "notes-tab-all");
      expect(allTab).not.toBeNull();
      await act(async () => {
        getReactProps(allTab).onClick?.({});
      });

      const jumpBtn = container.findByAttr("data-testid", "all-note-jump-ann-5");
      expect(jumpBtn).not.toBeNull();
      await act(async () => {
        getReactProps(jumpBtn).onClick?.({});
      });

      // 页码输入框已跳转至第 5 页
      const pageInput = container.findByAttr("aria-label", "当前页码");
      expect(pageInput?.value).toBe("5");
    });
  });
});
