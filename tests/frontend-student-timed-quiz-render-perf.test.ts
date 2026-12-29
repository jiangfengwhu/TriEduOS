import { act, createElement, memo, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AssignmentQuestion,
  StudentAssignmentDetail,
  StudentHubResponse,
  WorkspaceDashboardResponse,
} from "@shared/types";

const {
  mockFetchStudentHub,
  mockFetchStudentEncouragements,
  mockFetchNotificationsApi,
  mockSubmitStudentAssignment,
  mockStartStudentAssignment,
  mockSaveAssignmentDraft,
  mockUnsubmitStudentAssignment,
  mockUploadStorageFile,
  mockImportMistakeFromSubmission,
  mockListSubmissionVersions,
  mockUseStudentSandboxWriteGuard,
  richMathRenderCounts,
  subjectToolPreviewRenderCounts,
  assignmentsViewRenderCounter,
  passthrough,
} = vi.hoisted(() => {
  const makePassthrough = (tag = "div") => {
    const Comp = ({
      children,
      id,
      className,
      value,
      disabled,
      type,
      placeholder,
      onClick,
      onChange,
      onFocus,
      onBlur,
      ref,
      ...props
    }: {
      children?: ReactNode;
      id?: string;
      className?: string;
      value?: string;
      disabled?: boolean;
      type?: string;
      placeholder?: string;
      onClick?: (...args: unknown[]) => void;
      onChange?: (...args: unknown[]) => void;
      onFocus?: (...args: unknown[]) => void;
      onBlur?: (...args: unknown[]) => void;
      ref?: unknown;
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
      if (onFocus) domProps.onFocus = onFocus;
      if (onBlur) domProps.onBlur = onBlur;
      if (ref !== undefined) domProps.ref = ref;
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
    mockFetchStudentHub: vi.fn<() => Promise<StudentHubResponse>>(),
    mockFetchStudentEncouragements: vi.fn().mockResolvedValue({ encouragements: [] }),
    mockFetchNotificationsApi: vi.fn().mockResolvedValue({ notifications: [] }),
    mockSubmitStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockStartStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockSaveAssignmentDraft: vi.fn().mockResolvedValue({
      draftUpdatedAt: "2026-12-27T10:00:00.000Z",
    }),
    mockUnsubmitStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockUploadStorageFile: vi.fn().mockResolvedValue({ object: { key: "mock/key.png" } }),
    mockImportMistakeFromSubmission: vi
      .fn()
      .mockResolvedValue({ alreadyImported: false, createdCount: 1 }),
    mockListSubmissionVersions: vi.fn().mockResolvedValue({
      submissionId: "sub-1",
      versions: [],
    }),
    mockUseStudentSandboxWriteGuard: vi.fn(() => ({
      isSandbox: false,
      guardWrite: () => true,
    })),
    richMathRenderCounts: new Map<string, number>(),
    subjectToolPreviewRenderCounts: new Map<string, number>(),
    assignmentsViewRenderCounter: { count: 0 },
    passthrough: makePassthrough,
  };
});

vi.mock("@/api", () => ({
  fetchStudentHub: (...args: unknown[]) => mockFetchStudentHub(...(args as [])),
  fetchStudentEncouragements: (...args: unknown[]) => mockFetchStudentEncouragements(...args),
  fetchNotificationsApi: (...args: unknown[]) => mockFetchNotificationsApi(...args),
  markNotificationReadApi: vi.fn().mockResolvedValue({ ok: true }),
  buildStorageDownloadUrl: (key: string, disposition: "inline" | "attachment" = "inline") =>
    `/api/storage/download?key=${encodeURIComponent(key)}&disposition=${disposition}`,
  submitStudentAssignment: (...args: unknown[]) => mockSubmitStudentAssignment(...args),
  startStudentAssignment: (...args: unknown[]) => mockStartStudentAssignment(...args),
  saveAssignmentDraft: (...args: unknown[]) => mockSaveAssignmentDraft(...args),
  unsubmitStudentAssignment: (...args: unknown[]) => mockUnsubmitStudentAssignment(...args),
  uploadStorageFile: (...args: unknown[]) => mockUploadStorageFile(...args),
  importMistakeFromSubmission: (...args: unknown[]) => mockImportMistakeFromSubmission(...args),
  listSubmissionVersions: (...args: unknown[]) => mockListSubmissionVersions(...args),
  isOfflineQueuedError: () => false,
  listAgentSessions: vi.fn().mockResolvedValue({ sessions: [] }),
  listAgentActions: vi.fn().mockResolvedValue({ actions: [] }),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/features/student/shared", async () => {
  const actual = await vi.importActual<typeof import("@/features/student/shared")>(
    "@/features/student/shared",
  );
  return {
    ...actual,
    JoinClassDialog: () => null,
  };
});

vi.mock("@/features/shared/workbench-primitives", async () => {
  const actual = await vi.importActual<typeof import("@/features/shared/workbench-primitives")>(
    "@/features/shared/workbench-primitives",
  );
  return {
    ...actual,
    useRoleSandboxWriteGuard: () => {
      assignmentsViewRenderCounter.count += 1;
      return mockUseStudentSandboxWriteGuard();
    },
  };
});

vi.mock("@/components/ui/rich-markdown-math", () => ({
  RichMarkdownMath: memo(function MockRichMarkdownMath({
    content,
    className,
  }: {
    content: string;
    compact?: boolean;
    className?: string;
  }) {
    richMathRenderCounts.set(content, (richMathRenderCounts.get(content) ?? 0) + 1);
    return createElement("div", { "data-rich-math": "true", className }, content);
  }),
}));

vi.mock("@/features/subject-tools", async () => {
  const actual = await vi.importActual<typeof import("@/features/subject-tools")>(
    "@/features/subject-tools",
  );
  return {
    ...actual,
    SubjectToolContentRenderer: memo(function MockSubjectToolContentRenderer({
      content,
    }: {
      content: string;
    }) {
      subjectToolPreviewRenderCounts.set(
        content,
        (subjectToolPreviewRenderCounts.get(content) ?? 0) + 1,
      );
      return createElement("div", { "data-testid": "subject-tool-content-renderer" }, content);
    }),
  };
});

vi.mock("@/features/shared/ClassCommentThread", () => ({
  ClassCommentThread: () => null,
}));
vi.mock("@/features/shared/ReadAloudButton", () => ({
  ReadAloudButton: () => null,
}));
vi.mock("@/features/shared/VoiceAudioBubble", () => ({
  VoiceAudioBubble: () => null,
}));
vi.mock("@/features/student/StudentOverviewView", () => ({
  StudentOverviewView: () => createElement("div", { "data-testid": "mock-overview-view" }),
}));
vi.mock("@/features/student/StudentWorkflowsSheet", () => ({
  StudentWorkflowsSheet: () => null,
}));
vi.mock("@/components/ui/stamp", () => ({
  Stamp: ({ text, ...rest }: { text?: string; [key: string]: unknown }) =>
    createElement("span", { "data-slot": "stamp", "data-text": text ?? "", ...rest }, text ?? ""),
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
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-dialog": "open" }, children) : null,
  DialogContent: passthrough("div"),
  DialogDescription: passthrough("div"),
  DialogHeader: passthrough("div"),
  DialogTitle: passthrough("div"),
}));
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
  RadioGroupItem: passthrough("span"),
}));
vi.mock("@/components/ui/reveal", () => ({ Reveal: passthrough("div") }));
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
vi.mock("@/components/ui/textarea", () => ({ Textarea: passthrough("textarea") }));

import { GlobalAssistantProvider } from "@/features/agent/GlobalAssistantContext";
import { StudentAssignmentsView } from "@/features/student/StudentAssignmentsView";
import { StudentWorkbench } from "@/features/workspaces/StudentWorkbench";

// =================== 轻量级内存 DOM 垫片 ===================
type Listener = (event: { type: string }) => void;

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

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(newNode: T, refNode: MiniNode | null): T {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    const idx = this.childNodes.indexOf(refNode);
    newNode.parentNode = this;
    if (idx === -1) this.childNodes.push(newNode);
    else this.childNodes.splice(idx, 0, newNode);
    return newNode;
  }

  removeChild<T extends MiniNode>(child: T): T {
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
    if (val) this.appendChild(new MiniText(String(val), this.ownerDocument));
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
  override get textContent(): string {
    return this._text;
  }
  override set textContent(val: string) {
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
  selectionStart = 0;
  selectionEnd = 0;
  private listeners = new Map<string, Set<Listener>>();

  constructor(tag: string, ownerDocument: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ownerDocument);
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.namespaceURI = ns;
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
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
        const found = child.findByTestId(testId);
        if (found) return found;
      }
    }
    return null;
  }
}

class MiniDocument extends MiniNode {
  hidden = false;
  visibilityState: "visible" | "hidden" = "visible";
  activeElement: MiniElement | null = null;
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  defaultView: unknown;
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

function getReactProps(el: MiniElement | null): Record<string, unknown> {
  if (!el) return {};
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return key ? ((el as unknown as Record<string, Record<string, unknown>>)[key] ?? {}) : {};
}

function fireChange(el: MiniElement | null, value: string): void {
  if (!el) throw new Error("target element not found for change");
  el.value = value;
  const props = getReactProps(el);
  const onChange = props.onChange as ((evt: { target: MiniElement }) => void) | undefined;
  onChange?.({ target: el });
}

function fireFocus(el: MiniElement | null): void {
  if (!el) throw new Error("target element not found for focus");
  const props = getReactProps(el);
  const onFocus = props.onFocus as (() => void) | undefined;
  onFocus?.();
}

function fireClick(el: MiniElement | null): void {
  if (!el) throw new Error("target element not found for click");
  const props = getReactProps(el);
  const onClick = props.onClick as (() => void) | undefined;
  onClick?.();
}

function buildTwentyFormulaQuestions(): AssignmentQuestion[] {
  const list: AssignmentQuestion[] = [];
  for (let i = 1; i <= 20; i += 1) {
    if (i === 1) {
      list.push({
        id: "q-1",
        type: "short_answer",
        prompt: "第 1 题主观推导：求函数 $f_1(x) = x^2 - 4x + 3$ 的最小值。",
        points: 10,
      });
    } else if (i % 2 === 0) {
      list.push({
        id: `q-${i}`,
        type: "single_choice",
        prompt: `第 ${i} 题选择：计算 $\\frac{${i}x}{2}$ 在 $x=2$ 时的值`,
        options: [`$${i}$`, `$${i + 1}$`, `$${i + 2}$`, `$${i + 3}$`],
        points: 5,
      });
    } else {
      list.push({
        id: `q-${i}`,
        type: "short_answer",
        prompt: `第 ${i} 题主观：化简表达式 $\\sqrt{${i}^2 + 1}$`,
        points: 5,
      });
    }
  }
  return list;
}

function makeTimedMathQuiz(overrides: Partial<StudentAssignmentDetail> = {}): StudentAssignmentDetail {
  return {
    id: "quiz-perf-20q",
    courseId: "course-math-9",
    courseNameZh: "九年级数学",
    courseNameEn: "Grade 9 Mathematics",
    classId: "class-9a",
    className: "初三数学一班",
    classNameEn: "Math 9A",
    titleZh: "20 题含公式限时测验",
    titleEn: "20-Question Formula Timed Quiz",
    descriptionZh: "请在限时内完成所有含公式题目。",
    descriptionEn: "Finish all formula questions within the time limit.",
    dueAt: "2026-12-30T12:00:00.000Z",
    maxScore: 100,
    status: "published",
    assignmentType: "quiz",
    timeLimitMinutes: 30,
    startedAt: "2026-12-27T10:00:00.000Z",
    serverNow: "2026-12-27T10:00:00.000Z",
    questions: buildTwentyFormulaQuestions(),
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
    isOverdue: false,
    ...overrides,
  };
}

function makeWorkspace(assignments: StudentAssignmentDetail[]): WorkspaceDashboardResponse {
  return {
    currentUser: {
      id: "stu-perf-1",
      displayName: "陈同学",
      displayNameEn: "Chen",
      role: "student",
      schoolId: "sch-1",
      classId: "class-9a",
      className: "初三数学一班",
      classNameEn: "Math 9A",
    },
    assignments,
    announcements: [],
  } as unknown as WorkspaceDashboardResponse;
}

describe("学生限时测验渲染性能优化（计时器下沉 + 单题隔离 + 延迟公式预览）", () => {
  let miniDoc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T10:00:00.000Z"));
    vi.clearAllMocks();
    richMathRenderCounts.clear();
    subjectToolPreviewRenderCounts.clear();
    assignmentsViewRenderCounter.count = 0;

    miniDoc = new MiniDocument();
    const miniWindow = {
      document: miniDoc,
      navigator: { userAgent: "node-vitest" },
      HTMLIFrameElement: class {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      localStorage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      sessionStorage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
    };
    miniDoc.defaultView = miniWindow;

    const g = globalThis as unknown as Record<string, unknown>;
    g.window = miniWindow;
    g.document = miniDoc;
    g.Node = MiniNode;
    g.Element = MiniElement;
    g.HTMLElement = MiniElement;
    g.HTMLIFrameElement = miniWindow.HTMLIFrameElement;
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

  it("1. 限时测验静置 10 秒期间 StudentWorkbench 与 StudentAssignmentsView 重渲染次数为 0，仅 ExamCountdownBadge 更新，且到期自动解锁", async () => {
    const nowMs = Date.UTC(2026, 11, 27, 10, 0, 0);
    vi.setSystemTime(nowMs);
    // 1 分钟测验已进行 45 秒 -> 剩余 15 秒
    const quiz = makeTimedMathQuiz({
      timeLimitMinutes: 1,
      startedAt: new Date(nowMs - 45_000).toISOString(),
      serverNow: new Date(nowMs).toISOString(),
    });
    const workspace = makeWorkspace([quiz]);
    mockFetchStudentHub.mockResolvedValue({
      assignments: [quiz],
      announcements: [],
      enrolledClasses: [{ id: "class-9a", className: "初三数学一班", classNameEn: "Math 9A" }],
      timetable: [],
    } as unknown as StudentHubResponse);

    await act(async () => {
      root?.render(
        createElement(GlobalAssistantProvider, {
          role: "student",
          activeTab: "assignments",
          sectionLabel: "活页作业",
          userId: "stu-perf-1",
          locale: "zh-CN",
          children: createElement(StudentWorkbench, {
            workspace,
            activeTab: "assignments",
            onSelectTab: () => {},
          }),
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    // 等待 lazy StudentAssignmentsView 解析
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.findByTestId("student-exam-lock-banner")).not.toBeNull();
    const stableRenderCount = assignmentsViewRenderCounter.count;
    expect(stableRenderCount).toBeGreaterThan(0);

    // 静置推进 10 秒：工作台与 StudentAssignmentsView 均不应产生 1Hz 重渲染
    for (let sec = 0; sec < 10; sec += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
    }
    expect(assignmentsViewRenderCounter.count).toBe(stableRenderCount);
    expect(container.findByTestId("student-exam-lock-banner")).not.toBeNull();

    // 再推进 6 秒越过 15 秒截止时刻：TimedQuizLockMonitor 通知工作台自动解锁
    await act(async () => {
      vi.advanceTimersByTime(6000);
      await Promise.resolve();
    });
    expect(container.findByTestId("student-exam-lock-banner")).toBeNull();
  });

  it("2. 20 题含公式试卷中单道主观题连续输入 30 字符：其余 19 题 RichMarkdownMath 重渲染次数为 0，且未失焦立即交卷/到期交卷包含全部最新字符", async () => {
    const nowMs = Date.UTC(2026, 11, 27, 10, 0, 0);
    vi.setSystemTime(nowMs);
    const quiz = makeTimedMathQuiz({
      timeLimitMinutes: 1,
      startedAt: new Date(nowMs - 55_000).toISOString(),
      serverNow: new Date(nowMs).toISOString(),
    });

    await act(async () => {
      root?.render(
        createElement(StudentAssignmentsView, {
          assignments: [quiz],
          userId: "stu-perf-1",
          initialAssignmentId: quiz.id,
        }),
      );
    });

    const q1Textarea = container.findByTestId("question-textarea-q-1");
    expect(q1Textarea).not.toBeNull();

    // 记录水合稳定后所有题目 RichMarkdownMath 的渲染次数
    const baselineParentRenders = assignmentsViewRenderCounter.count;
    const baselineMathCounts = new Map(richMathRenderCounts);

    // 聚焦第 1 题并连续输入 30 个字符（模拟高频打字，每次间隔 50ms < 300ms 节流窗口）
    await act(async () => {
      fireFocus(q1Textarea);
    });
    const fullAnswer = "由配方法得 $f_1(x)=(x-2)^2-1$ 最小值为-1";
    expect(fullAnswer.length).toBeGreaterThanOrEqual(30);

    let typed = "";
    for (const ch of fullAnswer) {
      typed += ch;
      await act(async () => {
        fireChange(q1Textarea, typed);
        vi.advanceTimersByTime(50);
      });
    }

    // 连续高频输入期间：父组件未因每次按键重渲染，所有非当前题的 RichMarkdownMath 重渲染次数为 0
    expect(assignmentsViewRenderCounter.count).toBe(baselineParentRenders);
    for (const q of quiz.questions ?? []) {
      if (q.id === "q-1") continue;
      expect(richMathRenderCounts.get(q.prompt)).toBe(baselineMathCounts.get(q.prompt));
      for (const opt of q.options ?? []) {
        expect(richMathRenderCounts.get(opt)).toBe(baselineMathCounts.get(opt));
      }
    }
    // 即使第 1 题自身题干也因 RichMarkdownMath memo 保持 0 次额外重渲染
    const q1Prompt = quiz.questions?.[0]?.prompt ?? "";
    expect(richMathRenderCounts.get(q1Prompt)).toBe(baselineMathCounts.get(q1Prompt));

    // 当前题实时预览区渲染最新公式内容
    const livePreview = container.findByTestId("question-live-preview-q-1");
    expect(livePreview).not.toBeNull();
    expect(livePreview?.textContent).toContain(fullAnswer);

    // 不触发 onBlur，直接触发倒计时归零自动交卷（再推进 4 秒超过剩余 5 秒）
    await act(async () => {
      vi.advanceTimersByTime(4000);
      await Promise.resolve();
    });

    expect(mockSubmitStudentAssignment).toHaveBeenCalledTimes(1);
    expect(mockSubmitStudentAssignment).toHaveBeenCalledWith(
      quiz.id,
      expect.objectContaining({
        quizAnswers: expect.arrayContaining([
          { questionId: "q-1", answer: fullAnswer },
        ]),
      }),
    );
  });

  it("3. 本地草稿架构下点击数理符号栏公式模板准确插入当前聚焦主观题光标处，且未失焦直接点击交卷包含完整作答", async () => {
    const homework = makeTimedMathQuiz({
      id: "hw-stem-2q",
      assignmentType: "homework",
      timeLimitMinutes: null,
      startedAt: null,
      questions: [
        {
          id: "q-subj-1",
          type: "short_answer",
          prompt: "求解一元二次方程 $x^2 - 2x - 3 = 0$",
          points: 50,
        },
      ],
    });

    await act(async () => {
      root?.render(
        createElement(StudentAssignmentsView, {
          assignments: [homework],
          userId: "stu-perf-1",
          initialAssignmentId: homework.id,
        }),
      );
    });

    const textarea = container.findByTestId("question-textarea-q-subj-1");
    expect(textarea).not.toBeNull();

    // 聚焦并在本地草稿输入前缀，将光标置于 "解：" 之后（未触发 300ms 提交与 blur）
    await act(async () => {
      fireFocus(textarea);
      fireChange(textarea, "解：结果");
      if (textarea) {
        textarea.selectionStart = 2;
        textarea.selectionEnd = 2;
      }
    });

    // 点击「分式」公式模板，准确插入光标处并同步预览
    await act(async () => {
      fireClick(container.findByTestId("stem-latex-tpl-frac"));
    });

    expect(textarea?.value).toBe("解：$\\frac{a}{b}$结果");
    expect(container.findByTestId("question-live-preview-q-subj-1")?.textContent).toContain(
      "解：$\\frac{a}{b}$结果",
    );

    // 继续追加字符后不失焦立即点击「提交活页答卷」
    await act(async () => {
      fireChange(textarea, "解：$\\frac{a}{b}$结果=3");
    });
    await act(async () => {
      fireClick(container.findByTestId("submit-assignment-btn"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockSubmitStudentAssignment).toHaveBeenCalledTimes(1);
    expect(mockSubmitStudentAssignment).toHaveBeenCalledWith(
      homework.id,
      expect.objectContaining({
        quizAnswers: [{ questionId: "q-subj-1", answer: "解：$\\frac{a}{b}$结果=3" }],
      }),
    );
  });

  it("4. 退回订正模式实时显示「已修改」徽章与原答案对照，切换作业时本地草稿正确重置无残留", async () => {
    const returnedAsg = makeTimedMathQuiz({
      id: "asg-ret-perf",
      assignmentType: "homework",
      timeLimitMinutes: null,
      startedAt: null,
      submissionId: "sub-ret-perf",
      submissionStatus: "returned",
      questions: [
        {
          id: "q-ret-1",
          type: "short_answer",
          prompt: "求方程 $x^2 = 9$ 的解",
          points: 20,
        },
      ],
      quizAnswers: [{ questionId: "q-ret-1", answer: "$x = 3$" }],
    });

    const secondAsg = makeTimedMathQuiz({
      id: "asg-next-perf",
      assignmentType: "homework",
      timeLimitMinutes: null,
      startedAt: null,
      questions: [
        {
          id: "q-ret-1",
          type: "short_answer",
          prompt: "另一份作业的新题目",
          points: 20,
        },
      ],
      quizAnswers: [{ questionId: "q-ret-1", answer: "新作业初始答案" }],
    });

    await act(async () => {
      root?.render(
        createElement(StudentAssignmentsView, {
          assignments: [returnedAsg, secondAsg],
          userId: "stu-perf-1",
          initialAssignmentId: returnedAsg.id,
        }),
      );
      await Promise.resolve();
    });

    expect(container.findByTestId("question-prev-answer-q-ret-1")?.textContent).toContain("$x = 3$");
    expect(container.findByTestId("question-modified-badge-q-ret-1")).toBeNull();

    const textarea = container.findByTestId("question-textarea-q-ret-1");
    await act(async () => {
      fireChange(textarea, "$x = \\pm 3$");
    });
    // 本地草稿修改后立即展示「已修改」徽章
    expect(container.findByTestId("question-modified-badge-q-ret-1")).not.toBeNull();

    // 切换至另一份包含同 questionId 的作业：本地草稿应正确重置为新作业答案，无旧内容残留
    await act(async () => {
      root?.render(
        createElement(StudentAssignmentsView, {
          assignments: [returnedAsg, secondAsg],
          userId: "stu-perf-1",
          initialAssignmentId: secondAsg.id,
        }),
      );
      await Promise.resolve();
    });
    expect(container.findByTestId("question-textarea-q-ret-1")?.value).toBe("新作业初始答案");
  });
});
