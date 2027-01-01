import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudentAssignmentDetail, TutorSessionItem } from "@shared/types";
import { sealArt } from "@/lib/ink/recipes/seal-ink";
import { svgMaskDefs } from "@/lib/ink/textures";

const {
  mockStartStudentAssignment,
  mockSaveAssignmentDraft,
  mockSubmitStudentAssignment,
  mockFetchStudentKnowledgeGraph,
  mockFetchStudentProgress,
  mockFetchWorkbenchTextbooks,
  mockFetchTextbooks,
  mockCreateCustomTextbookApi,
  mockDeleteCustomTextbookApi,
  mockUploadStorageFile,
  mockRegisterAndParseDocumentApi,
  mockUpdateTextbookChaptersApi,
  mockFetchTextbookDetail,
  mockListTutorSessions,
  mockFetchTutorSessionDetail,
  mockCreateTutorSession,
  mockStreamTutorMessage,
  mockToastError,
  mockToastSuccess,
  passthrough,
} = vi.hoisted(() => {
  const makePassthrough = (tag = "div") => {
    const Comp = ({
      children,
      onClick,
      onSubmit,
      onChange,
      value,
      disabled,
      type,
      ...props
    }: {
      children?: ReactNode;
      onClick?: (...args: unknown[]) => void;
      onSubmit?: (...args: unknown[]) => void;
      onChange?: (...args: unknown[]) => void;
      value?: string;
      disabled?: boolean;
      type?: string;
      [key: string]: unknown;
    }) => {
      const domProps: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props)) {
        if (k.startsWith("data-") || k === "id" || k === "className" || k === "aria-label") {
          domProps[k] = v;
        }
      }
      if (onClick) domProps.onClick = onClick;
      if (onSubmit) domProps.onSubmit = onSubmit;
      if (onChange) domProps.onChange = onChange;
      if (value !== undefined) domProps.value = value;
      if (disabled !== undefined) domProps.disabled = disabled;
      if (type !== undefined) domProps.type = type;
      return createElement(tag, domProps, children);
    };
    return Comp;
  };

  return {
    mockStartStudentAssignment: vi.fn(),
    mockSaveAssignmentDraft: vi.fn().mockResolvedValue({
      draftUpdatedAt: "2026-12-27T00:00:00.000Z",
    }),
    mockSubmitStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockFetchStudentKnowledgeGraph: vi.fn(),
    mockFetchStudentProgress: vi.fn(),
    mockFetchWorkbenchTextbooks: vi.fn().mockResolvedValue({ items: [] }),
    mockFetchTextbooks: vi.fn().mockResolvedValue({ textbooks: [] }),
    mockCreateCustomTextbookApi: vi.fn(),
    mockDeleteCustomTextbookApi: vi.fn().mockResolvedValue({ deleted: true, id: "tb_custom_1" }),
    mockUploadStorageFile: vi.fn(),
    mockRegisterAndParseDocumentApi: vi.fn(),
    mockUpdateTextbookChaptersApi: vi.fn(),
    mockFetchTextbookDetail: vi.fn().mockResolvedValue({ chapters: [] }),
    mockListTutorSessions: vi.fn(),
    mockFetchTutorSessionDetail: vi.fn(),
    mockCreateTutorSession: vi.fn(),
    mockStreamTutorMessage: vi.fn(),
    mockToastError: vi.fn(),
    mockToastSuccess: vi.fn(),
    passthrough: makePassthrough,
  };
});

vi.mock("@/api", () => ({
  startStudentAssignment: (...args: unknown[]) => mockStartStudentAssignment(...args),
  saveAssignmentDraft: (...args: unknown[]) => mockSaveAssignmentDraft(...args),
  submitStudentAssignment: (...args: unknown[]) => mockSubmitStudentAssignment(...args),
  unsubmitStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
  uploadStorageFile: (...args: unknown[]) => mockUploadStorageFile(...args),
  importMistakeFromSubmission: vi.fn().mockResolvedValue({ alreadyImported: false, createdCount: 0 }),
  buildStorageDownloadUrl: (key: string) => `/api/storage/${key}`,
  fetchStudentKnowledgeGraph: (...args: unknown[]) => mockFetchStudentKnowledgeGraph(...args),
  fetchStudentProgress: (...args: unknown[]) => mockFetchStudentProgress(...args),
  fetchWorkbenchTextbooks: (...args: unknown[]) => mockFetchWorkbenchTextbooks(...args),
  fetchTextbooks: (...args: unknown[]) => mockFetchTextbooks(...args),
  addWorkbenchTextbooks: vi.fn().mockResolvedValue({ ok: true }),
  removeWorkbenchTextbook: vi.fn().mockResolvedValue({ ok: true }),
  createDocumentAnnotationApi: vi.fn(),
  deleteDocumentAnnotationApi: vi.fn(),
  fetchStudentTextbookProgress: vi.fn().mockResolvedValue({ chapters: {} }),
  fetchTextbookDetail: (...args: unknown[]) => mockFetchTextbookDetail(...args),
  registerAndParseDocumentApi: (...args: unknown[]) => mockRegisterAndParseDocumentApi(...args),
  updateStudentChapterProgress: vi.fn(),
  createCustomTextbookApi: (...args: unknown[]) => mockCreateCustomTextbookApi(...args),
  deleteCustomTextbookApi: (...args: unknown[]) => mockDeleteCustomTextbookApi(...args),
  updateTextbookChaptersApi: (...args: unknown[]) => mockUpdateTextbookChaptersApi(...args),
  listTutorSessions: (...args: unknown[]) => mockListTutorSessions(...args),
  fetchTutorSessionDetail: (...args: unknown[]) => mockFetchTutorSessionDetail(...args),
  createTutorSession: (...args: unknown[]) => mockCreateTutorSession(...args),
  deleteTutorSession: vi.fn().mockResolvedValue({ ok: true }),
  streamTutorMessage: (...args: unknown[]) => mockStreamTutorMessage(...args),
  createStudentMistake: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
    warning: vi.fn(),
    info: vi.fn(),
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
      guardWrite: () => true,
    }),
  };
});

vi.mock("@/features/agent/GlobalAssistantContext", () => ({
  useRegisterAssistantContext: () => {},
  useGlobalAssistantExamLocked: () => false,
  useGlobalAssistantState: () => ({ context: { userId: "stu-1" } }),
}));

vi.mock("@/features/shared/ClassCommentThread", () => ({
  ClassCommentThread: () => null,
}));

vi.mock("@/features/shared/ReadAloudButton", () => ({
  ReadAloudButton: () => null,
}));

vi.mock("@/features/shared/VoiceAudioBubble", () => ({
  VoiceAudioBubble: () => null,
}));

vi.mock("@/features/subject-tools", () => ({
  stripSubjectToolBlocksForSpeech: (s: string) => s ?? "",
  SubjectToolContentRenderer: ({ content }: { content: string }) => createElement("p", null, content),
}));

vi.mock("@/features/agent/AgentGenUICards", () => ({
  AgentGenUICards: () => null,
}));

vi.mock("@/components/ui/rich-markdown-math", () => ({
  RichMarkdownMath: ({ content }: { content: string }) => createElement("div", null, content),
}));

vi.mock("@/components/ui/stamp", () => ({
  Stamp: ({ text, ...rest }: { text?: string; [key: string]: unknown }) =>
    createElement("span", { "data-slot": "stamp", "data-text": text ?? "", ...rest }, text ?? ""),
}));

vi.mock("@/components/ui/seal", () => ({
  Seal: ({ text }: { text?: string }) => createElement("span", { "data-slot": "seal" }, text ?? ""),
}));

vi.mock("@/components/ui/tally", () => ({
  Tally: ({ count, maxCount }: { count: number; maxCount?: number }) =>
    createElement(
      "span",
      {
        "data-slot": "tally",
        "data-count": String(count),
        ...(maxCount !== undefined ? { "data-max-count": String(maxCount) } : {}),
      },
      `tally:${count}`,
    ),
}));

vi.mock("@/components/ui/chart", () => ({
  ChartContainer: passthrough("div"),
  AreaChart: ({ data }: { data: unknown[] }) =>
    createElement("div", { "data-testid": "mock-area-chart" }, JSON.stringify(data)),
  BarChart: ({ data }: { data: unknown[] }) =>
    createElement("div", { "data-testid": "mock-bar-chart" }, JSON.stringify(data)),
}));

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

vi.mock("@/components/ui/select", () => ({
  Select: ({ value, children }: { value?: string; children?: ReactNode }) =>
    createElement("div", { "data-select-value": value ?? "" }, children),
  SelectTrigger: passthrough("button"),
  SelectValue: ({ placeholder }: { placeholder?: string }) =>
    createElement("span", null, placeholder ?? ""),
  SelectContent: passthrough("div"),
  SelectItem: ({ value, children }: { value: string; children?: ReactNode }) =>
    createElement("div", { "data-select-item": value }, children),
}));

vi.mock("@/components/ui/prompt-input", () => ({
  PromptInput: ({
    value,
    onSubmit,
    children,
  }: {
    value: string;
    onSubmit?: (val: string) => void;
    children?: ReactNode;
  }) =>
    createElement(
      "form",
      {
        "data-testid": "mock-prompt-form",
        "data-draft": value,
        onSubmit: (e: { preventDefault?: () => void }) => {
          e.preventDefault?.();
          onSubmit?.(value);
        },
      },
      children,
    ),
  PromptInputBody: passthrough("div"),
  PromptInputFooter: passthrough("div"),
  PromptInputTextarea: passthrough("textarea"),
  PromptInputTools: passthrough("div"),
  PromptInputSubmit: ({ disabled }: { disabled?: boolean }) =>
    createElement(
      "button",
      { type: "submit", disabled, "data-testid": "mock-prompt-submit" },
      "发送",
    ),
}));

vi.mock("@/components/ui/message-scroller", () => ({
  MessageScrollerProvider: passthrough("div"),
  MessageScroller: passthrough("div"),
  MessageScrollerViewport: passthrough("div"),
  MessageScrollerContent: passthrough("div"),
  MessageScrollerItem: passthrough("div"),
  MessageScrollerButton: () => null,
}));

vi.mock("@/components/ui/bubble", () => ({
  BubbleGroup: passthrough("div"),
  Bubble: passthrough("div"),
  BubbleContent: passthrough("div"),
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
vi.mock("@/components/ui/scroll-cue-container", () => ({
  ScrollCueContainer: passthrough("div"),
}));
vi.mock("@/components/ui/separator", () => ({ Separator: passthrough("hr") }));
vi.mock("@/components/ui/skeleton", () => ({ Skeleton: passthrough("div") }));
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
vi.mock("@/components/ui/tabs", () => ({
  Tabs: passthrough("div"),
  TabsList: passthrough("div"),
  TabsTrigger: passthrough("button"),
}));
vi.mock("@/components/ui/textarea", () => ({ Textarea: passthrough("textarea") }));

import { StudentAssignmentsView } from "@/features/student/StudentAssignmentsView";
import { StudentKnowledgeGraphView } from "@/features/student/StudentKnowledgeGraphView";
import { StudentTextbooksView } from "@/features/student/StudentTextbooksView";
import { CustomTextbookWizardDialog } from "@/features/shared/CustomTextbookWizardDialog";
import { normalizeTutorSubject } from "@/features/student/socraticTutorUtils";
import { useStudentSocraticTutor } from "@/features/agent/useStudentSocraticTutor";
import type { TutorLaunchContext } from "@/features/student/shared";

// 轻量级内存 DOM 垫片（与现有 countdown 测试一致）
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
  files: File[] | null = null;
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

  findAllByAttr(attr: string, value: string, out: MiniElement[] = []): MiniElement[] {
    if (this.getAttribute(attr) === value) out.push(this);
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        child.findAllByAttr(attr, value, out);
      }
    }
    return out;
  }

  findReactProps(): Record<string, unknown> | null {
    for (const key of Object.keys(this)) {
      if (key.startsWith("__reactProps$")) {
        return (this as unknown as Record<string, Record<string, unknown>>)[key] ?? null;
      }
    }
    return null;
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
    const type = String(event.type ?? "");
    const set = this.listeners.get(type);
    if (set) {
      for (const fn of Array.from(set)) {
        fn(event);
      }
    }
    return true;
  }
}

function clickElement(el: MiniElement | null): void {
  expect(el, "待点击元素不存在").not.toBeNull();
  const props = el?.findReactProps();
  const onClick = props?.onClick as ((e: Record<string, unknown>) => void) | undefined;
  expect(typeof onClick, "元素未绑定 onClick").toBe("function");
  onClick?.({ preventDefault: () => {}, stopPropagation: () => {} });
}

function createUnstartedQuiz(overrides: Partial<StudentAssignmentDetail> = {}): StudentAssignmentDetail {
  return {
    id: "quiz-unstarted-1",
    courseId: "course-math-9",
    courseNameZh: "九年级数学",
    courseNameEn: "Grade 9 Mathematics",
    classId: "class-math-9a",
    className: "初三数学一班",
    classNameEn: "Math 9A",
    titleZh: "一元二次方程限时测验",
    titleEn: "Quadratic Equations Timed Quiz",
    descriptionZh: "请独立完成所有题目。",
    descriptionEn: "Complete independently.",
    dueAt: "2026-12-28T12:00:00.000Z",
    maxScore: 100,
    status: "published",
    assignmentType: "quiz",
    timeLimitMinutes: 30,
    questions: [
      {
        id: "q1",
        type: "single_choice",
        prompt: "方程 x^2 - 4 = 0 的解是？",
        options: ["x = ±2", "x = 2", "x = -2", "x = 4"],
        points: 100,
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

describe("Wave 70A：学生端 4 项核心体验与数据一致性修复回归测试", () => {
  let miniDoc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    miniDoc = new MiniDocument();
    const miniWindow = {
      document: miniDoc,
      navigator: { userAgent: "node-vitest" },
      HTMLIFrameElement: class {},
      addEventListener: () => {},
      removeEventListener: () => {},
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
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
    const g = globalThis as unknown as Record<string, unknown>;
    delete g.window;
    delete g.document;
    delete g.Node;
    delete g.Element;
    delete g.HTMLElement;
    delete g.HTMLIFrameElement;
    delete g.IS_REACT_ACT_ENVIRONMENT;
  });

  describe("1. 限时测验开考门禁（StudentAssignmentsView）", () => {
    it("深链进入未开考限时测验时展示开考确认门禁、不启动假倒计时，支持失败重试与开考后解锁作答", async () => {
      const quiz = createUnstartedQuiz();
      const onRefreshHub = vi.fn();

      // 第一次开考失败，第二次开考成功返回服务端 startedAt
      mockStartStudentAssignment
        .mockRejectedValueOnce(new Error("网络波动，开考请求失败"))
        .mockResolvedValueOnce({
          submissionId: "sub_quiz_1",
          assignmentId: quiz.id,
          startedAt: new Date().toISOString(),
          timeLimitMinutes: 30,
          deadlineAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
          serverNow: new Date().toISOString(),
          flaggedQuestionIds: [],
        });

      await act(async () => {
        root?.render(
          createElement(StudentAssignmentsView, {
            assignments: [quiz],
            initialAssignmentId: quiz.id,
            onRefreshHub,
          }),
        );
      });

      // 未确认开考前：展示门禁卡片，保持防作弊锁，但不渲染倒计时与提交按钮，不自动调用 startStudentAssignment
      expect(container.findByAttr("data-testid", "quiz-start-gate-card")).not.toBeNull();
      expect(container.findByAttr("data-exam-lock", "true")).not.toBeNull();
      expect(container.findByAttr("data-testid", "exam-countdown-badge")).toBeNull();
      expect(container.findByAttr("data-testid", "submit-assignment-btn")).toBeNull();
      expect(mockStartStudentAssignment).not.toHaveBeenCalled();

      // 点击「确认开始测验」-> 第一次模拟失败 -> 显示错误提示与重试按钮，仍留在门禁
      await act(async () => {
        clickElement(container.findByAttr("data-testid", "confirm-start-quiz-btn"));
        await Promise.resolve();
      });

      expect(mockStartStudentAssignment).toHaveBeenCalledTimes(1);
      expect(container.findByAttr("data-testid", "start-quiz-error-alert")).not.toBeNull();
      expect(container.findByAttr("data-testid", "retry-start-quiz-btn")).not.toBeNull();
      expect(container.findByAttr("data-testid", "quiz-start-gate-card")).not.toBeNull();
      expect(container.findByAttr("data-testid", "exam-countdown-badge")).toBeNull();

      // 点击「重试开考」-> 成功同步服务端 startedAt -> 解除门禁、显示倒计时与提交按钮
      await act(async () => {
        clickElement(container.findByAttr("data-testid", "retry-start-quiz-btn"));
        await Promise.resolve();
      });

      expect(mockStartStudentAssignment).toHaveBeenCalledTimes(2);
      expect(onRefreshHub).toHaveBeenCalledTimes(1);
      expect(container.findByAttr("data-testid", "quiz-start-gate-card")).toBeNull();
      expect(container.findByAttr("data-testid", "exam-countdown-badge")).not.toBeNull();
      expect(container.findByAttr("data-testid", "submit-assignment-btn")).not.toBeNull();
    });

    it("源码守卫：移除 fallbackQuizStartRef 伪造倒计时逻辑", () => {
      const src = readFileSync(
        resolve(process.cwd(), "src/client/features/student/StudentAssignmentsView.tsx"),
        "utf8",
      );
      expect(src).not.toContain("fallbackQuizStartRef");
    });
  });

  describe("2. 知识图谱真实空态、显式报错与零值 Tally 修复（StudentKnowledgeGraphView）", () => {
    it("空数据时展示真实空态引导、不出现任何硬编码假数据，且零值不绘制 1 划 Tally", async () => {
      mockFetchStudentKnowledgeGraph.mockResolvedValueOnce({
        nodes: [],
        edges: [],
        availableSubjects: [],
        summary: { totalNodes: 0, mastered: 0, developing: 0, weak: 0 },
      });
      mockFetchStudentProgress.mockResolvedValueOnce({
        scoreTrend: [],
        subjectMastery: [],
      });

      await act(async () => {
        root?.render(createElement(StudentKnowledgeGraphView, {}));
        await Promise.resolve();
      });

      expect(container.findByAttr("data-testid", "kg-trend-empty")).not.toBeNull();
      expect(container.findByAttr("data-testid", "kg-subject-mastery-empty")).not.toBeNull();
      expect(container.findByAttr("data-testid", "mock-area-chart")).toBeNull();
      expect(container.findByAttr("data-testid", "mock-bar-chart")).toBeNull();

      // 零值计数不渲染 Tally，仅渲染零值占位
      expect(container.findAllByAttr("data-slot", "tally")).toHaveLength(0);
      expect(container.findByAttr("data-testid", "kg-kpi-mastered-zero")?.textContent).toBe("0");
      expect(container.findByAttr("data-testid", "kg-kpi-developing-zero")?.textContent).toBe("0");
      expect(container.findByAttr("data-testid", "kg-kpi-weak-zero")?.textContent).toBe("0");

      const text = container.textContent;
      expect(text).not.toContain("76");
      expect(text).not.toContain("89");
      expect(text).not.toContain("82");
      expect(text).not.toContain("88");
    });

    it("接口返回 500 时展示局部错误提示与重新加载按钮，点击重试可恢复", async () => {
      mockFetchStudentKnowledgeGraph
        .mockRejectedValueOnce(new Error("图谱服务 500 异常"))
        .mockResolvedValueOnce({
          nodes: [],
          edges: [],
          availableSubjects: [],
          summary: { totalNodes: 0, mastered: 0, developing: 0, weak: 0 },
        });
      mockFetchStudentProgress
        .mockRejectedValueOnce(new Error("学情进度 500 异常"))
        .mockResolvedValueOnce({
          scoreTrend: [],
          subjectMastery: [],
        });

      await act(async () => {
        root?.render(createElement(StudentKnowledgeGraphView, {}));
        await Promise.resolve();
      });

      expect(container.findByAttr("data-testid", "kg-graph-error-alert")).not.toBeNull();
      expect(container.findByAttr("data-testid", "kg-progress-error-alert")).not.toBeNull();
      expect(container.textContent).toContain("图谱服务 500 异常");
      expect(container.textContent).toContain("学情进度 500 异常");

      await act(async () => {
        clickElement(container.findByAttr("data-testid", "kg-graph-retry-btn"));
        await Promise.resolve();
      });

      expect(mockFetchStudentKnowledgeGraph).toHaveBeenCalledTimes(2);
      expect(mockFetchStudentProgress).toHaveBeenCalledTimes(2);
      expect(container.findByAttr("data-testid", "kg-graph-error-alert")).toBeNull();
      expect(container.findByAttr("data-testid", "kg-progress-error-alert")).toBeNull();
    });
  });

  describe("3. 课本管理角色入口裁剪与建书向导失败复用/取消清理", () => {
    it("学生端书架不再残留无效的教师校本建书按钮，主按钮文案为「添加教材」", async () => {
      await act(async () => {
        root?.render(createElement(StudentTextbooksView, { userRole: "student" }));
        await Promise.resolve();
      });

      expect(container.findByAttr("data-testid", "open-custom-textbook-wizard-btn")).toBeNull();
      expect(
        container.findByAttr("data-testid", "open-add-textbook-dialog-btn")?.textContent,
      ).toContain("添加教材");
      expect(
        container.findByAttr("data-testid", "open-add-textbook-dialog-btn")?.textContent,
      ).not.toContain("上传教材");

      // 打开添加教材弹窗，确认弹窗底部同样不展示校本建书按钮
      await act(async () => {
        clickElement(container.findByAttr("data-testid", "open-add-textbook-dialog-btn"));
        await Promise.resolve();
      });
      expect(container.findByAttr("data-testid", "dialog-open-custom-textbook-wizard-btn")).toBeNull();
    });

    it("CustomTextbookWizardDialog 上传失败后重试复用已建 book.id 不重复建书，取消时调用 deleteCustomTextbookApi 清理空书", async () => {
      const onOpenChange = vi.fn();
      mockCreateCustomTextbookApi.mockResolvedValue({
        textbook: {
          id: "tb_custom_reuse_1",
          titleZh: "高二数学导学案",
          subjectCode: "math",
          subjectZh: "数学",
          gradeLevel: 11,
          stage: "high",
          semester: "选择性必修第一册",
          publisher: "本校教研组",
          editionName: "校本版",
          isCustom: true,
        },
      });
      mockUploadStorageFile.mockRejectedValue(new Error("对象存储上传超时"));

      await act(async () => {
        root?.render(
          createElement(CustomTextbookWizardDialog, {
            open: true,
            onOpenChange,
          }),
        );
      });

      // 填写书名并选择一个 PDF 文件
      const titleInput = container.findByAttr("id", "custom-tb-title");
      const titleProps = titleInput?.findReactProps();
      await act(async () => {
        (titleProps?.onChange as (e: { target: { value: string } }) => void)?.({
          target: { value: "高二数学导学案" },
        });
      });

      const fileInputs = container.findAllByAttr("accept", "application/pdf");
      expect(fileInputs.length).toBeGreaterThan(0);
      const fileProps = fileInputs[0].findReactProps();
      const mockPdf = new File(["%PDF-1.4"], "guide.pdf", { type: "application/pdf" });
      await act(async () => {
        (fileProps?.onChange as (e: { target: { files: File[] } }) => void)?.({
          target: { files: [mockPdf] },
        });
      });

      // 第一次提交：建书成功，上传失败
      const formEl = container.findByAttr("data-testid", "custom-tb-submit-btn")?.parentNode
        ?.parentNode as MiniElement | null;
      const formProps = formEl?.findReactProps();
      await act(async () => {
        await (formProps?.onSubmit as (e: { preventDefault: () => void }) => Promise<void>)?.({
          preventDefault: () => {},
        });
      });

      expect(mockCreateCustomTextbookApi).toHaveBeenCalledTimes(1);
      expect(mockUploadStorageFile).toHaveBeenCalledTimes(1);
      expect(container.findByAttr("data-testid", "custom-tb-error-alert")).not.toBeNull();
      expect(container.findByAttr("data-testid", "custom-tb-submit-btn")?.textContent).toContain(
        "重试上传并解析章节",
      );

      // 第二次提交（重试）：重新读取最新表单 onSubmit 处理器，不得再次调用 createCustomTextbookApi，仅复用 tb_custom_reuse_1 重试上传
      const freshFormProps = formEl?.findReactProps();
      await act(async () => {
        await (
          freshFormProps?.onSubmit as (e: { preventDefault: () => void }) => Promise<void>
        )?.({
          preventDefault: () => {},
        });
      });

      expect(mockCreateCustomTextbookApi).toHaveBeenCalledTimes(1);
      expect(mockUploadStorageFile).toHaveBeenCalledTimes(2);
      expect(mockUploadStorageFile).toHaveBeenLastCalledWith(
        expect.objectContaining({ scopeId: "tb_custom_reuse_1" }),
      );

      // 点击取消：调用 deleteCustomTextbookApi 清理未完成的空书
      await act(async () => {
        clickElement(container.findByAttr("data-testid", "custom-tb-cancel-btn"));
        await Promise.resolve();
      });

      expect(mockDeleteCustomTextbookApi).toHaveBeenCalledTimes(1);
      expect(mockDeleteCustomTextbookApi).toHaveBeenCalledWith("tb_custom_reuse_1");
      expect(onOpenChange).toHaveBeenCalledWith(false);
    });
  });

  describe("4. 苏格拉底 AI 助教状态回滚、跨页隔离与学科规范化（StudentTutorView）", () => {
    it("normalizeTutorSubject 规范化英文编码、课程名并保留未知学科避免下拉空白", () => {
      expect(normalizeTutorSubject("math")).toBe("数学");
      expect(normalizeTutorSubject("Physics")).toBe("物理");
      expect(normalizeTutorSubject("九年级英语")).toBe("英语");
      expect(normalizeTutorSubject("生物学")).toBe("生物");
      expect(normalizeTutorSubject("道德与法治")).toBe("道德与法治");
      expect(normalizeTutorSubject("")).toBe("数学");
      expect(normalizeTutorSubject(null)).toBe("数学");
    });

    it("跨页 launchContext 触发时隔离旧会话并规范化学科，流式出错时清理空气泡并恢复草稿与摘录", async () => {
      const oldMathSession: TutorSessionItem = {
        id: "sess_math_old",
        studentUserId: "stu_1",
        title: "数学 · 二次函数",
        subject: "数学",
        classId: null,
        assignmentId: null,
        mistakeId: null,
        knowledgePoint: "二次函数",
        locale: "zh-CN",
        aiProvider: null,
        aiModel: null,
        messageCount: 2,
        updatedAt: "2026-12-27T00:00:00.000Z",
        createdAt: "2026-12-27T00:00:00.000Z",
      };
      mockListTutorSessions.mockResolvedValue({ sessions: [oldMathSession] });
      mockFetchTutorSessionDetail.mockResolvedValue({
        session: oldMathSession,
        scaffoldStage: "plan",
        messages: [
          {
            id: "old_msg_1",
            sessionId: oldMathSession.id,
            role: "user",
            content: "旧数学问题：配方法怎么做？",
            hintLevel: 0,
            aiProvider: null,
            aiModel: null,
            createdAt: "2026-12-27T00:00:00.000Z",
          },
        ],
      });
      mockCreateTutorSession.mockResolvedValue({
        session: {
          id: "sess_physics_new",
          title: "物理 · 欧姆定律",
          subject: "物理",
          knowledgePoint: "欧姆定律",
          messageCount: 0,
          updatedAt: "2026-12-27T00:01:00.000Z",
          createdAt: "2026-12-27T00:01:00.000Z",
        },
        messages: [],
        scaffoldStage: "understand",
      });
      mockStreamTutorMessage.mockRejectedValueOnce(new Error("模型网关 502 异常"));

      const hookRef: { current: ReturnType<typeof useStudentSocraticTutor> | null } = {
        current: null,
      };
      let restoredDraftValue = "";
      const draftToSend = "为什么串联分压与电阻成正比？";

      function SocraticFlowHarness() {
        const socratic = useStudentSocraticTutor({
          enabled: true,
          examLocked: false,
          onRestoreDraft: (restoredText) => {
            restoredDraftValue = restoredText;
          },
        });
        hookRef.current = socratic;
        return createElement(
          "div",
          null,
          createElement("div", { "data-select-value": socratic.subject }, socratic.subject),
          socratic.contextExcerpt
            ? createElement("div", { "data-testid": "tutor-context-excerpt" }, socratic.contextExcerpt)
            : null,
          socratic.lastStreamError
            ? createElement(
                "div",
                { "data-testid": "tutor-stream-error-alert" },
                socratic.lastStreamError,
                createElement("button", { "data-testid": "tutor-retry-send-btn" }, "重试"),
              )
            : null,
          createElement(
            "div",
            { "data-testid": "socratic-msg-list" },
            socratic.messages.map((m) => createElement("p", { key: m.id }, m.content)),
          ),
        );
      }

      // 1. 初始挂载加载旧数学会话
      await act(async () => {
        root?.render(createElement(SocraticFlowHarness));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(container.textContent).toContain("旧数学问题：配方法怎么做？");

      // 2. 跨页携带英文学科编码 physics 的 launchContext 唤起助教
      const launchCtx: TutorLaunchContext = {
        subject: "physics",
        knowledgePoint: "欧姆定律",
        sourceLabel: "知识掌握 · 欧姆定律",
        excerpt: "串联电路中总电阻等于各电阻之和",
        prompt: "为什么串联分压与电阻成正比？",
      };
      await act(async () => {
        hookRef.current?.applyLaunchContext(launchCtx);
        await Promise.resolve();
      });

      // 旧数学会话消息已清空隔离，且学科规范化为「物理」，摘录已填充
      expect(container.textContent).not.toContain("旧数学问题：配方法怎么做？");
      expect(hookRef.current?.activeSession).toBeNull();
      const selectWrapper = container.findByAttr("data-select-value", "物理");
      expect(selectWrapper).not.toBeNull();
      expect(container.findByAttr("data-testid", "tutor-context-excerpt")).not.toBeNull();

      // 3. 提交发送 -> 流式接口失败 -> 清理空白助手气泡，完整恢复草稿与摘录，并展示可重试错误条
      await act(async () => {
        await hookRef.current?.handleSend(draftToSend, false);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(mockCreateTutorSession).toHaveBeenCalledTimes(1);
      expect(mockStreamTutorMessage).toHaveBeenCalledTimes(1);
      expect(restoredDraftValue).toBe("为什么串联分压与电阻成正比？");
      // 不残留空白助手占位文案
      expect(container.textContent).not.toContain("正在整理启发问题，请稍候...");
      // 摘录完整恢复
      expect(container.findByAttr("data-testid", "tutor-context-excerpt")).not.toBeNull();
      // 展示错误提示与重试按钮
      expect(container.findByAttr("data-testid", "tutor-stream-error-alert")).not.toBeNull();
      expect(container.findByAttr("data-testid", "tutor-retry-send-btn")).not.toBeNull();
    });
  });

  describe("5. 学生端正字计数溢出、移动端页签滚动、蜡封蒙版对比度与助教输入字号修复", () => {
    it("Tally 在超出 maxCount 时截断绘制笔数并附带 +N 溢出标识，同时在 aria-label 中保留完整原始数值", async () => {
      const { Tally: RealTally } = await vi.importActual<typeof import("@/components/ui/tally")>(
        "@/components/ui/tally",
      );

      const overflowHtml = renderToStaticMarkup(
        createElement(RealTally, { count: 126, maxCount: 15, size: "sm", tone: "red" }),
      );
      expect(overflowHtml).toContain('data-count="126"');
      expect(overflowHtml).toContain('data-rendered-count="15"');
      expect(overflowHtml).toContain('data-overflow="111"');
      expect(overflowHtml).toContain('aria-label="126"');
      expect(overflowHtml).toContain('data-slot="tally-overflow"');
      expect(overflowHtml).toContain("+111");

      const normalHtml = renderToStaticMarkup(
        createElement(RealTally, { count: 12, maxCount: 15, size: "sm", tone: "green" }),
      );
      expect(normalHtml).toContain('data-count="12"');
      expect(normalHtml).toContain('aria-label="12"');
      expect(normalHtml).not.toContain('data-slot="tally-overflow"');
    });

    it("StudentKnowledgeGraphView KPI 卡片限制溢出并统一为 Tally 传入 maxCount=15", async () => {
      mockFetchStudentKnowledgeGraph.mockResolvedValueOnce({
        nodes: [],
        edges: [],
        availableSubjects: ["数学"],
        summary: { totalNodes: 150, mastered: 12, developing: 12, weak: 126 },
      });
      mockFetchStudentProgress.mockResolvedValueOnce({
        scoreTrend: [],
        subjectMastery: [],
      });

      await act(async () => {
        root?.render(createElement(StudentKnowledgeGraphView, {}));
        await Promise.resolve();
      });

      const tallies = container.findAllByAttr("data-slot", "tally");
      expect(tallies).toHaveLength(3);
      for (const el of tallies) {
        expect(el.getAttribute("data-max-count")).toBe("15");
      }
      expect(tallies[2]?.getAttribute("data-count")).toBe("126");

      const kgSrc = readFileSync(
        resolve(process.cwd(), "src/client/features/student/StudentKnowledgeGraphView.tsx"),
        "utf8",
      );
      expect(kgSrc).toContain("min-w-0 items-center justify-between gap-2 overflow-hidden");
    });

    it("TabsList 水平方向具备 max-w-full 与横向滚动约束，学生端作业与错题页签包裹 ScrollCueContainer", async () => {
      const { tabsListVariants } = await vi.importActual<typeof import("@/components/ui/tabs")>(
        "@/components/ui/tabs",
      );
      const classes = tabsListVariants();
      expect(classes).toContain("max-w-full");
      expect(classes).toContain("aria-[orientation=horizontal]:justify-start");
      expect(classes).toContain("aria-[orientation=horizontal]:overflow-x-auto");
      expect(classes).toContain("aria-[orientation=horizontal]:overscroll-x-contain");

      const tabsSrc = readFileSync(
        resolve(process.cwd(), "src/client/components/ui/tabs.tsx"),
        "utf8",
      );
      expect(tabsSrc).toContain("shrink-0");

      const assignmentsSrc = readFileSync(
        resolve(process.cwd(), "src/client/features/student/StudentAssignmentsView.tsx"),
        "utf8",
      );
      expect(assignmentsSrc).toContain('<ScrollCueContainer direction="horizontal" className="max-w-full">');

      const mistakesSrc = readFileSync(
        resolve(process.cwd(), "src/client/features/student/StudentMistakesView.tsx"),
        "utf8",
      );
      expect(mistakesSrc).toContain('<ScrollCueContainer direction="horizontal" className="max-w-full">');
    });

    it("svgMaskDefs 输出显式数值用户空间 <rect> 避免 0x0 蒙版塌陷，且 sealArt 对 tone=marker 默认使用 paper 文字色", () => {
      const defs = svgMaskDefs({ kinds: ["stamp", "felt"] });
      expect(defs).toContain('x="-0.15" y="-0.15" width="1.3" height="1.3"');
      expect(defs).toContain('<rect x="-512" y="-512" width="4096" height="4096" fill="url(#ll-stamp-pat-0)"/>');
      expect(defs).not.toContain('width="130%"');
      expect(defs).not.toContain('height="130%"');

      const studySeal = sealArt(
        { variant: "scallop", text: "STUDY", tone: "marker" },
        58,
        "student-desk-seal",
      );
      expect(studySeal.svg).toContain('fill="var(--ll-paper)"');

      const dueSeal = sealArt(
        { variant: "scallop", text: "DUE 2", tone: "marker" },
        54,
        "mistakes-due-seal",
      );
      expect(dueSeal.svg).toContain('fill="var(--ll-paper)"');

      const customTextSeal = sealArt(
        { variant: "scallop", text: "STUDY", tone: "marker", textColor: "ink" },
        58,
        "student-desk-seal-ink",
      );
      expect(customTextSeal.svg).not.toContain('fill="var(--ll-paper)"');
    });

    it("GlobalPersonalAssistant 输入框覆写为可读中文字号（font-sans text-sm sm:text-[15px]）", () => {
      const gpaSrc = readFileSync(
        resolve(process.cwd(), "src/client/features/agent/GlobalPersonalAssistant.tsx"),
        "utf8",
      );
      expect(gpaSrc).toContain("font-sans");
      expect(gpaSrc).toContain("text-sm");
      expect(gpaSrc).toContain("leading-6");
      expect(gpaSrc).toContain("sm:text-[15px]");
      expect(gpaSrc).toContain("compact:text-sm");
      expect(gpaSrc).toContain("calm:text-sm");
    });
  });
});
