import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AnnouncementItem,
  ClassMistakesAnalyticsResponse,
  HomeSchoolContactParent,
  HomeSchoolThreadMessage,
  LessonPlanItem,
  SchoolClassSummary,
  TutorMessageItem,
  TutorSessionItem,
  WorkbenchTextbookItem,
} from "@shared/types";

const {
  // TeacherLessonPrepView API mocks
  mockListLessonPlans,
  mockFetchWorkbenchTextbooks,
  mockFetchClassMistakesAnalyticsApi,
  mockCreateLessonPlan,
  mockUpdateLessonPlan,
  mockDeleteLessonPlan,
  mockGenerateLessonPlanAI,
  // TeacherMessagesView API mocks
  mockFetchTeacherMessageThreads,
  mockListAnnouncements,
  mockFetchTeacherThreadMessages,
  mockSendTeacherThreadMessageApi,
  mockRecallMessageApi,
  mockSendTeacherBatchMessagesApi,
  mockCreateAnnouncement,
  mockUpdateAnnouncement,
  mockToggleAnnouncementPin,
  mockDeleteAnnouncement,
  mockFetchAnnouncementReceipts,
  mockRemindAnnouncementUnread,
  // StudentTutorView API mocks
  mockListTutorSessions,
  mockFetchTutorSessionDetail,
  mockCreateTutorSession,
  mockDeleteTutorSession,
  mockStreamTutorMessage,
  mockCreateStudentMistake,
  // Shared mocks
  mockToastSuccess,
  mockToastError,
  mockToastWarning,
  mockGuardWrite,
  mockRegisterAssistantContext,
  passthrough,
} = vi.hoisted(() => {
  const makePassthrough = (tag = "div") => {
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
    mockListLessonPlans: vi.fn(),
    mockFetchWorkbenchTextbooks: vi.fn(),
    mockFetchClassMistakesAnalyticsApi: vi.fn(),
    mockCreateLessonPlan: vi.fn(),
    mockUpdateLessonPlan: vi.fn(),
    mockDeleteLessonPlan: vi.fn(),
    mockGenerateLessonPlanAI: vi.fn(),

    mockFetchTeacherMessageThreads: vi.fn(),
    mockListAnnouncements: vi.fn(),
    mockFetchTeacherThreadMessages: vi.fn(),
    mockSendTeacherThreadMessageApi: vi.fn(),
    mockRecallMessageApi: vi.fn(),
    mockSendTeacherBatchMessagesApi: vi.fn(),
    mockCreateAnnouncement: vi.fn(),
    mockUpdateAnnouncement: vi.fn(),
    mockToggleAnnouncementPin: vi.fn(),
    mockDeleteAnnouncement: vi.fn(),
    mockFetchAnnouncementReceipts: vi.fn(),
    mockRemindAnnouncementUnread: vi.fn(),

    mockListTutorSessions: vi.fn(),
    mockFetchTutorSessionDetail: vi.fn(),
    mockCreateTutorSession: vi.fn(),
    mockDeleteTutorSession: vi.fn(),
    mockStreamTutorMessage: vi.fn(),
    mockCreateStudentMistake: vi.fn(),

    mockToastSuccess: vi.fn(),
    mockToastError: vi.fn(),
    mockToastWarning: vi.fn(),
    mockGuardWrite: vi.fn(() => true),
    mockRegisterAssistantContext: vi.fn(),
    passthrough: makePassthrough,
  };
});

vi.mock("@/api", () => ({
  listLessonPlans: mockListLessonPlans,
  fetchWorkbenchTextbooks: mockFetchWorkbenchTextbooks,
  fetchClassMistakesAnalyticsApi: mockFetchClassMistakesAnalyticsApi,
  createLessonPlan: mockCreateLessonPlan,
  updateLessonPlan: mockUpdateLessonPlan,
  deleteLessonPlan: mockDeleteLessonPlan,
  generateLessonPlanAI: mockGenerateLessonPlanAI,

  fetchTeacherMessageThreads: mockFetchTeacherMessageThreads,
  listAnnouncements: mockListAnnouncements,
  fetchTeacherThreadMessages: mockFetchTeacherThreadMessages,
  sendTeacherThreadMessageApi: mockSendTeacherThreadMessageApi,
  recallMessageApi: mockRecallMessageApi,
  sendTeacherBatchMessagesApi: mockSendTeacherBatchMessagesApi,
  createBatchIdempotencyKey: () => "idem-test",
  createAnnouncement: mockCreateAnnouncement,
  updateAnnouncement: mockUpdateAnnouncement,
  toggleAnnouncementPin: mockToggleAnnouncementPin,
  deleteAnnouncement: mockDeleteAnnouncement,
  fetchAnnouncementReceipts: mockFetchAnnouncementReceipts,
  remindAnnouncementUnread: mockRemindAnnouncementUnread,

  listTutorSessions: mockListTutorSessions,
  fetchTutorSessionDetail: mockFetchTutorSessionDetail,
  createTutorSession: mockCreateTutorSession,
  deleteTutorSession: mockDeleteTutorSession,
  streamTutorMessage: mockStreamTutorMessage,
  createStudentMistake: mockCreateStudentMistake,
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: mockToastSuccess,
    error: mockToastError,
    warning: mockToastWarning,
  },
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: passthrough("div"),
  DropdownMenuTrigger: passthrough("div"),
  DropdownMenuContent: passthrough("div"),
  DropdownMenuItem: passthrough("button"),
  DropdownMenuSeparator: passthrough("hr"),
}));

vi.mock("@/features/agent/GlobalAssistantContext", () => ({
  useRegisterAssistantContext: mockRegisterAssistantContext,
}));

vi.mock("@/features/agent/InlineTextAssistTrigger", () => ({
  InlineTextAssistTrigger: passthrough("div"),
}));

vi.mock("@/features/teacher/LessonInlineEditor", () => ({
  LessonInlineEditor: passthrough("div"),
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

vi.mock("@/features/teacher/shared", () => ({
  ClassContextBar: ({ children, extra }: { children?: ReactNode; extra?: ReactNode }) =>
    createElement("div", { "data-class-context-bar": "true" }, children, extra),
}));

vi.mock("@/components/ui/alert", () => ({
  Alert: passthrough("div"),
  AlertDescription: passthrough("div"),
  AlertTitle: passthrough("div"),
}));
vi.mock("@/components/ui/avatar", () => ({
  Avatar: passthrough("div"),
  AvatarFallback: passthrough("span"),
}));
vi.mock("@/components/ui/badge", () => ({ Badge: passthrough("span") }));
vi.mock("@/components/ui/bubble", () => ({
  Bubble: passthrough("div"),
  BubbleContent: passthrough("div"),
  BubbleGroup: passthrough("div"),
}));
vi.mock("@/components/ui/button", () => ({ Button: passthrough("button") }));
vi.mock("@/components/ui/collapsible", () => ({
  Collapsible: passthrough("div"),
  CollapsibleContent: passthrough("div"),
  CollapsibleTrigger: passthrough("div"),
}));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-dialog": "open" }, children) : null,
  DialogContent: passthrough("div"),
  DialogDescription: passthrough("p"),
  DialogFooter: passthrough("div"),
  DialogHeader: passthrough("div"),
  DialogTitle: passthrough("h2"),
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
vi.mock("@/components/ui/message-scroller", () => ({
  MessageScroller: passthrough("div"),
  MessageScrollerButton: passthrough("button"),
  MessageScrollerContent: passthrough("div"),
  MessageScrollerItem: passthrough("div"),
  MessageScrollerProvider: passthrough("div"),
  MessageScrollerViewport: passthrough("div"),
}));
vi.mock("@/components/ui/notebook", () => ({
  Notebook: passthrough("div"),
  NotebookTitle: passthrough("div"),
}));
vi.mock("@/components/ui/paper", () => ({ Paper: passthrough("div") }));
vi.mock("@/components/ui/prompt-input", () => ({
  PromptInput: passthrough("form"),
  PromptInputBody: passthrough("div"),
  PromptInputFooter: passthrough("div"),
  PromptInputSubmit: passthrough("button"),
  PromptInputTextarea: passthrough("textarea"),
  PromptInputTools: passthrough("div"),
}));
vi.mock("@/components/ui/scroll-area", () => ({ ScrollArea: passthrough("div") }));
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

import { TeacherLessonPrepView } from "@/features/teacher/TeacherLessonPrepView";
import { TeacherMessagesView } from "@/features/teacher/TeacherMessagesView";
import { useStudentSocraticTutor } from "@/features/agent/useStudentSocraticTutor";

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

  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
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

  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (!ref) {
      this.childNodes.push(child);
      return child;
    }
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, ownerDocument: MiniDocument) {
    super(3, ownerDocument);
    this.data = text;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(val: string) {
    this.data = val;
  }
  get textContent(): string {
    return this.data;
  }
  set textContent(val: string) {
    this.data = val;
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
    const set = this.listeners.get(String(event.type));
    if (set) {
      for (const fn of Array.from(set)) fn(event);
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

function createDeferred<T>() {
  let resolveFn!: (value: T) => void;
  let rejectFn!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolveFn = res;
    rejectFn = rej;
  });
  return { promise, resolve: resolveFn, reject: rejectFn };
}

async function flushMicrotasks(rounds = 4): Promise<void> {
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
  {
    id: "cls-phys-9b",
    className: "初三物理二班",
    classNameEn: "Physics 9B",
    stage: "middle",
    gradeLevel: 9,
    subject: "物理",
    academicYear: "2026-2027",
    inviteCode: "P9B002",
    studentCount: 34,
  },
];

function makeLessonPlan(overrides: Partial<LessonPlanItem> = {}): LessonPlanItem {
  return {
    id: "lp-1",
    teacherUserId: "t-1",
    classId: "cls-math-9a",
    stage: "middle",
    gradeLevel: 9,
    subject: "数学",
    topic: "二次函数顶点式精讲",
    durationMinutes: 45,
    objectives: ["掌握配方法求顶点"],
    keyPoints: ["顶点式配方"],
    difficultPoints: ["符号易错点"],
    teachingFlow: [{ phase: "新授", durationMinutes: 20, activity: "板书配方法" }],
    differentiatedExercises: [
      { level: "foundation", prompt: "基础练习" },
      { level: "standard", prompt: "进阶练习" },
      { level: "challenge", prompt: "挑战练习" },
    ],
    attachmentKeys: [],
    notes: "第一份教案正文",
    textbookId: null,
    createdAt: "2026-12-20T08:00:00.000Z",
    updatedAt: "2026-12-21T08:00:00.000Z",
    ...overrides,
  };
}

function makeContact(overrides: Partial<HomeSchoolContactParent> = {}): HomeSchoolContactParent {
  return {
    parentId: "p-1",
    parentName: "陈妈妈",
    parentNameEn: "Mrs. Chen",
    parentEmail: "chen@example.com",
    relationship: "mother",
    studentId: "stu-1",
    studentName: "陈明",
    studentNameEn: "Chen Ming",
    classId: "cls-math-9a",
    className: "初三数学一班",
    classNameEn: "Math 9A",
    unreadCount: 1,
    lastMessagePreview: "老师您好，请问孩子最近状态如何？",
    lastMessageAt: "2026-12-26T09:00:00.000Z",
    ...overrides,
  };
}

function makeAnnouncement(overrides: Partial<AnnouncementItem> = {}): AnnouncementItem {
  return {
    id: "ann-1",
    classId: "cls-math-9a",
    authorId: "t-1",
    authorName: "王老师",
    authorNameEn: "Mr. Wang",
    titleZh: "周五家长开放日通知",
    titleEn: "Parent Open Day",
    bodyZh: "请家长周五下午两点准时到校。",
    bodyEn: "Please arrive on time.",
    audience: "parents",
    priority: "normal",
    isPinned: false,
    publishedAt: "2026-12-25T08:00:00.000Z",
    updatedAt: "2026-12-25T08:00:00.000Z",
    ...overrides,
  };
}

function makeTutorSession(overrides: Partial<TutorSessionItem> = {}): TutorSessionItem {
  return {
    id: "sess-1",
    studentUserId: "stu-1",
    title: "数学 · 二次函数最值",
    subject: "数学",
    classId: null,
    assignmentId: null,
    mistakeId: null,
    knowledgePoint: "二次函数",
    locale: "zh-CN",
    aiProvider: "mock",
    aiModel: "mock-model",
    messageCount: 2,
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-26T10:00:00.000Z",
    ...overrides,
  };
}

function makeTutorMessage(overrides: Partial<TutorMessageItem> = {}): TutorMessageItem {
  return {
    id: "tm-1",
    sessionId: "sess-1",
    role: "assistant",
    content: "我们先看看题目里给了哪些已知条件？",
    hintLevel: 1,
    aiProvider: "mock",
    aiModel: "mock-model",
    createdAt: "2026-12-26T10:01:00.000Z",
    ...overrides,
  };
}

describe("Wave 58G：解除三个工作台视图的 useCallback/useEffect 选中态依赖环", () => {
  let miniDoc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGuardWrite.mockReturnValue(true);

    miniDoc = new MiniDocument();
    const miniWindow = {
      document: miniDoc,
      navigator: { userAgent: "node-vitest" },
      HTMLIFrameElement: class {},
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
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
    const g = globalThis as unknown as Record<string, unknown>;
    delete g.window;
    delete g.document;
    delete g.Node;
    delete g.Element;
    delete g.HTMLElement;
    delete g.HTMLIFrameElement;
    delete g.IS_REACT_ACT_ENVIRONMENT;
  });

  describe("1. TeacherLessonPrepView：首屏仅请求 1 轮，切换教案零重载，切换班级防竞态", () => {
    it("首屏挂载三个接口各严格调用 1 次，切换教案与保存教案不再触发列表重载", async () => {
      const plan1 = makeLessonPlan({ id: "lp-1", topic: "二次函数第一课时" });
      const plan2 = makeLessonPlan({ id: "lp-2", topic: "二次函数第二课时" });
      const textbooks: WorkbenchTextbookItem[] = [];
      const mistakes: ClassMistakesAnalyticsResponse = {
        classId: "cls-math-9a",
        className: "初三数学一班",
        classNameEn: "Math 9A",
        classSubject: "数学",
        totalStudents: 36,
        totalUnmasteredMistakes: 2,
        affectedStudents: 2,
        knowledgeGroups: [
          {
            knowledgePoint: "配方法符号",
            subject: "数学",
            mistakeCount: 2,
            studentCount: 2,
            studentRatio: 0.06,
            topErrorReasons: ["漏乘系数"],
            sampleQuestion: "求 y=2x^2-4x+1 的顶点",
            studentIds: ["stu-1", "stu-2"],
          },
        ],
        frequentMistakes: [],
        weakNodes: [],
        generatedAt: "2026-12-26T08:00:00.000Z",
      };

      mockListLessonPlans.mockResolvedValue({ lessonPlans: [plan1, plan2] });
      mockFetchWorkbenchTextbooks.mockResolvedValue({ items: textbooks });
      mockFetchClassMistakesAnalyticsApi.mockResolvedValue(mistakes);
      mockUpdateLessonPlan.mockResolvedValue({ lessonPlan: { ...plan2, topic: "二次函数第二课时（已改）" } });

      await act(async () => {
        root?.render(
          createElement(TeacherLessonPrepView, {
            classes: CLASSES,
            selectedClassId: "cls-math-9a",
            onSelectClassId: vi.fn(),
          }),
        );
        await flushMicrotasks();
      });

      // 首屏挂载各严格 1 次（总计 3 次而非 6 次）
      expect(mockListLessonPlans).toHaveBeenCalledTimes(1);
      expect(mockFetchWorkbenchTextbooks).toHaveBeenCalledTimes(1);
      expect(mockFetchClassMistakesAnalyticsApi).toHaveBeenCalledTimes(1);
      expect(container.textContent).toContain("已保存教案");

      // 打开历史教案库并切换到第二份教案
      const openLibraryBtn = container
        .findAllByTag("button")
        .find((b) => b.textContent.includes("教案库与教材"));
      expect(openLibraryBtn).toBeDefined();

      await act(async () => {
        getReactProps(openLibraryBtn ?? null).onClick?.({});
      });

      const plan2Btn = container
        .findAllByTag("button")
        .find((b) => b.textContent.includes("二次函数第二课时"));
      expect(plan2Btn).toBeDefined();

      await act(async () => {
        getReactProps(plan2Btn ?? null).onClick?.({});
        await flushMicrotasks();
      });

      // 切换教案后三个列表接口调用次数保持严格为 1
      expect(mockListLessonPlans).toHaveBeenCalledTimes(1);
      expect(mockFetchWorkbenchTextbooks).toHaveBeenCalledTimes(1);
      expect(mockFetchClassMistakesAnalyticsApi).toHaveBeenCalledTimes(1);
      expect(mockToastSuccess).toHaveBeenCalledWith("已载入教案《二次函数第二课时》");

      // 点击保存教案后仍不触发冗余列表重载
      const saveBtn = container.findAllByTag("button").find((b) => b.textContent.includes("保存活页"));
      expect(saveBtn).toBeDefined();

      await act(async () => {
        getReactProps(saveBtn ?? null).onClick?.({});
        await flushMicrotasks();
      });

      expect(mockUpdateLessonPlan).toHaveBeenCalledTimes(1);
      expect(mockListLessonPlans).toHaveBeenCalledTimes(1);
      expect(mockFetchWorkbenchTextbooks).toHaveBeenCalledTimes(1);
      expect(mockFetchClassMistakesAnalyticsApi).toHaveBeenCalledTimes(1);
    });

    it("切换班级时清空旧选中态并按请求序号忽略旧班级过期响应", async () => {
      const classADeferred = createDeferred<{ lessonPlans: LessonPlanItem[] }>();
      const classBPlan = makeLessonPlan({
        id: "lp-phys-1",
        classId: "cls-phys-9b",
        subject: "物理",
        topic: "欧姆定律实验探究",
      });

      mockListLessonPlans.mockImplementation((classId?: string) => {
        if (classId === "cls-math-9a") return classADeferred.promise;
        return Promise.resolve({ lessonPlans: [classBPlan] });
      });
      mockFetchWorkbenchTextbooks.mockResolvedValue({ items: [] });
      mockFetchClassMistakesAnalyticsApi.mockResolvedValue({
        classId: "cls-phys-9b",
        totalMistakes: 0,
        knowledgeGroups: [],
      });

      await act(async () => {
        root?.render(
          createElement(TeacherLessonPrepView, {
            classes: CLASSES,
            selectedClassId: "cls-math-9a",
            onSelectClassId: vi.fn(),
          }),
        );
        await flushMicrotasks();
      });

      expect(mockListLessonPlans).toHaveBeenCalledTimes(1);

      // 切换到物理班（此时数学班请求尚未返回）
      await act(async () => {
        root?.render(
          createElement(TeacherLessonPrepView, {
            classes: CLASSES,
            selectedClassId: "cls-phys-9b",
            onSelectClassId: vi.fn(),
          }),
        );
        await flushMicrotasks();
      });

      expect(mockListLessonPlans).toHaveBeenCalledTimes(2);
      expect(container.textContent).toContain("欧姆定律实验探究");

      // 旧数学班请求迟到返回，应被请求序号丢弃，绝不覆盖物理班教案
      await act(async () => {
        classADeferred.resolve({
          lessonPlans: [makeLessonPlan({ id: "lp-stale", topic: "过期数学教案" })],
        });
        await flushMicrotasks();
      });

      expect(container.textContent).toContain("欧姆定律实验探究");
      expect(container.textContent).not.toContain("过期数学教案");
      expect(mockListLessonPlans).toHaveBeenCalledTimes(2);
    });
  });

  describe("2. TeacherMessagesView：首屏仅请求 1 轮，切换家长只拉消息，公告写后刷新不覆盖选中项", () => {
    it("首屏挂载列表与公告各 1 次，切换联系人仅拉取线程消息，置顶公告后刷新保留当前选中联系人", async () => {
      const contact1 = makeContact({ parentId: "p-1", parentName: "陈妈妈", studentId: "stu-1", studentName: "陈明" });
      const contact2 = makeContact({ parentId: "p-2", parentName: "李爸爸", studentId: "stu-2", studentName: "李华" });
      const ann1 = makeAnnouncement({ id: "ann-1", isPinned: false });
      const msg1: HomeSchoolThreadMessage = {
        id: "m-1",
        classId: "cls-math-9a",
        studentUserId: "stu-1",
        senderId: "p-1",
        senderRole: "parent",
        senderName: "陈妈妈",
        senderNameEn: "Mrs. Chen",
        recipientId: "t-1",
        recipientName: "王老师",
        recipientNameEn: "Mr. Wang",
        subject: "家校沟通",
        body: "陈明昨晚复习得很认真",
        readAt: null,
        isRecalled: false,
        createdAt: "2026-12-26T09:00:00.000Z",
      };
      const msg2: HomeSchoolThreadMessage = {
        id: "m-2",
        classId: "cls-math-9a",
        studentUserId: "stu-2",
        senderId: "p-2",
        senderRole: "parent",
        senderName: "李爸爸",
        senderNameEn: "Mr. Li",
        recipientId: "t-1",
        recipientName: "王老师",
        recipientNameEn: "Mr. Wang",
        subject: "家校沟通",
        body: "李华今天请假半天",
        readAt: null,
        isRecalled: false,
        createdAt: "2026-12-26T09:10:00.000Z",
      };

      mockFetchTeacherMessageThreads.mockResolvedValue({ contacts: [contact1, contact2] });
      mockListAnnouncements.mockResolvedValue({ announcements: [ann1] });
      mockFetchTeacherThreadMessages.mockImplementation((studentId: string) =>
        Promise.resolve({ messages: studentId === "stu-1" ? [msg1] : [msg2] }),
      );
      mockToggleAnnouncementPin.mockResolvedValue({ announcement: { ...ann1, isPinned: true } });

      await act(async () => {
        root?.render(
          createElement(TeacherMessagesView, {
            classes: CLASSES,
            initialAnnouncements: [ann1],
            currentUserId: "t-1",
            selectedClassId: "cls-math-9a",
            onSelectClassId: vi.fn(),
          }),
        );
        await flushMicrotasks();
      });

      // 首屏挂载各严格 1 次（总计 2 次而非 4 次），且自动拉取首条联系人线程
      expect(mockFetchTeacherMessageThreads).toHaveBeenCalledTimes(1);
      expect(mockListAnnouncements).toHaveBeenCalledTimes(1);
      expect(mockFetchTeacherThreadMessages).toHaveBeenCalledTimes(1);
      expect(mockFetchTeacherThreadMessages).toHaveBeenCalledWith("stu-1", "p-1");
      expect(container.textContent).toContain("致 陈妈妈（陈明家长）");

      // 点击切换到第二个家长联系人
      const contact2Btn = container
        .findAllByTag("button")
        .find((b) => b.textContent.includes("李爸爸"));
      expect(contact2Btn).toBeDefined();

      await act(async () => {
        getReactProps(contact2Btn ?? null).onClick?.({});
        await flushMicrotasks();
      });

      // 切换联系人仅拉取线程消息，全量联系人列表与公告保持 1 次
      expect(mockFetchTeacherMessageThreads).toHaveBeenCalledTimes(1);
      expect(mockListAnnouncements).toHaveBeenCalledTimes(1);
      expect(mockFetchTeacherThreadMessages).toHaveBeenCalledTimes(2);
      expect(mockFetchTeacherThreadMessages).toHaveBeenLastCalledWith("stu-2", "p-2");
      expect(container.textContent).toContain("致 李爸爸（李华家长）");

      // 触发公告置顶操作：显式调用 loadData() 刷新列表，但不应把当前选中的「李爸爸」重置回「陈妈妈」
      const pinBtn = container
        .findAllByTag("button")
        .find((b) => {
          const onClick = getReactProps(b).onClick;
          return (
            typeof onClick === "function" &&
            !b.textContent.includes("李爸爸") &&
            !b.textContent.includes("陈妈妈") &&
            b.textContent.trim() === "" &&
            b.getAttribute("class")?.includes("text-red") !== true
          );
        });
      expect(pinBtn).toBeDefined();

      await act(async () => {
        getReactProps(pinBtn ?? null).onClick?.({});
        await flushMicrotasks();
      });

      expect(mockToggleAnnouncementPin).toHaveBeenCalledTimes(1);
      expect(mockFetchTeacherMessageThreads).toHaveBeenCalledTimes(2);
      expect(mockListAnnouncements).toHaveBeenCalledTimes(2);
      expect(container.textContent).toContain("致 李爸爸（李华家长）");
    });

    it("切换班级时清空旧联系人并忽略旧班级过期列表响应", async () => {
      const classADeferred = createDeferred<{ contacts: HomeSchoolContactParent[] }>();
      const classBContact = makeContact({
        parentId: "p-b1",
        parentName: "赵妈妈",
        studentId: "stu-b1",
        studentName: "赵宇",
        classId: "cls-phys-9b",
        className: "初三物理二班",
      });

      mockFetchTeacherMessageThreads.mockImplementation((classId?: string) => {
        if (classId === "cls-math-9a") return classADeferred.promise;
        return Promise.resolve({ contacts: [classBContact] });
      });
      mockListAnnouncements.mockResolvedValue({ announcements: [] });
      mockFetchTeacherThreadMessages.mockResolvedValue({ messages: [] });

      await act(async () => {
        root?.render(
          createElement(TeacherMessagesView, {
            classes: CLASSES,
            initialAnnouncements: [],
            currentUserId: "t-1",
            selectedClassId: "cls-math-9a",
            onSelectClassId: vi.fn(),
          }),
        );
        await flushMicrotasks();
      });

      await act(async () => {
        root?.render(
          createElement(TeacherMessagesView, {
            classes: CLASSES,
            initialAnnouncements: [],
            currentUserId: "t-1",
            selectedClassId: "cls-phys-9b",
            onSelectClassId: vi.fn(),
          }),
        );
        await flushMicrotasks();
      });

      expect(container.textContent).toContain("致 赵妈妈（赵宇家长）");

      // 旧班级请求迟到返回，应被丢弃
      await act(async () => {
        classADeferred.resolve({
          contacts: [makeContact({ parentId: "p-stale", parentName: "过期家长", studentName: "过期学生" })],
        });
        await flushMicrotasks();
      });

      expect(container.textContent).toContain("致 赵妈妈（赵宇家长）");
      expect(container.textContent).not.toContain("过期家长");
    });
  });

  describe("3. useStudentSocraticTutor：首屏仅请求 1 次列表，切换/新建/删除会话零重载，详情防竞态", () => {
    function SocraticHookHarness({ enabled = true }: { enabled?: boolean }) {
      const socratic = useStudentSocraticTutor({ enabled, examLocked: false });
      const [historyOpen, setHistoryOpen] = useState(false);
      return createElement(
        "div",
        null,
        createElement(
          "button",
          {
            type: "button",
            "data-testid": "tutor-history-btn",
            onClick: () => setHistoryOpen((v) => !v),
          },
          "历史会话",
        ),
        createElement(
          "button",
          {
            type: "button",
            "data-testid": "tutor-new-session-btn",
            onClick: () => void socratic.handleCreateSession(),
          },
          "新话题",
        ),
        historyOpen
          ? createElement(
              "div",
              { "data-testid": "socratic-history-list" },
              socratic.sessions.map((sess) =>
                createElement(
                  "div",
                  { key: sess.id },
                  createElement(
                    "button",
                    {
                      type: "button",
                      onClick: () => void socratic.handleSelectSession(sess),
                    },
                    sess.title,
                  ),
                  createElement(
                    "button",
                    {
                      type: "button",
                      "aria-label": `删除对话 ${sess.title}`,
                      onClick: () => void socratic.handleDeleteSession(sess.id),
                    },
                    "删除",
                  ),
                ),
              ),
            )
          : null,
        createElement(
          "div",
          { "data-testid": "socratic-messages" },
          socratic.messages.map((m) => createElement("p", { key: m.id }, m.content)),
        ),
      );
    }

    it("挂载仅拉 1 次列表，切换、新建与删除会话均不重拉 listTutorSessions", async () => {
      const sess1 = makeTutorSession({ id: "sess-1", title: "数学 · 二次函数最值" });
      const sess2 = makeTutorSession({ id: "sess-2", title: "物理 · 欧姆定律分压", subject: "物理" });
      const sess3 = makeTutorSession({ id: "sess-3", title: "数学启发自习" });

      mockListTutorSessions.mockResolvedValue({ sessions: [sess1, sess2] });
      mockFetchTutorSessionDetail.mockImplementation((id: string) =>
        Promise.resolve({
          session: id === "sess-1" ? sess1 : sess2,
          messages: [
            makeTutorMessage({
              id: `msg-${id}`,
              sessionId: id,
              content: id === "sess-1" ? "首条会话引导内容" : "第二条会话引导内容",
            }),
          ],
          scaffoldStage: "plan",
        }),
      );
      mockCreateTutorSession.mockResolvedValue({
        session: sess3,
        messages: [],
        scaffoldStage: "understand",
      });
      mockDeleteTutorSession.mockResolvedValue({ ok: true });

      await act(async () => {
        root?.render(createElement(SocraticHookHarness));
        await flushMicrotasks();
      });

      // 首屏挂载严格 1 次 listTutorSessions + 1 次首条详情
      expect(mockListTutorSessions).toHaveBeenCalledTimes(1);
      expect(mockFetchTutorSessionDetail).toHaveBeenCalledTimes(1);
      expect(mockFetchTutorSessionDetail).toHaveBeenCalledWith("sess-1");
      expect(container.textContent).toContain("首条会话引导内容");

      // 打开历史会话并切换到 sess-2
      const historyBtn = container.findByAttr("data-testid", "tutor-history-btn");
      expect(historyBtn).not.toBeNull();
      await act(async () => {
        getReactProps(historyBtn).onClick?.({});
      });

      const sess2Btn = container
        .findAllByTag("button")
        .find((b) => b.textContent.includes("物理 · 欧姆定律分压"));
      expect(sess2Btn).toBeDefined();

      await act(async () => {
        getReactProps(sess2Btn ?? null).onClick?.({});
        await flushMicrotasks();
      });

      // 切换会话仅拉取目标详情，listTutorSessions 仍严格为 1
      expect(mockListTutorSessions).toHaveBeenCalledTimes(1);
      expect(mockFetchTutorSessionDetail).toHaveBeenCalledTimes(2);
      expect(mockFetchTutorSessionDetail).toHaveBeenLastCalledWith("sess-2");
      expect(container.textContent).toContain("第二条会话引导内容");

      // 新建会话：listTutorSessions 仍严格为 1
      const newSessionBtn = container.findByAttr("data-testid", "tutor-new-session-btn");
      expect(newSessionBtn).not.toBeNull();
      await act(async () => {
        getReactProps(newSessionBtn).onClick?.({});
        await flushMicrotasks();
      });

      expect(mockCreateTutorSession).toHaveBeenCalledTimes(1);
      expect(mockListTutorSessions).toHaveBeenCalledTimes(1);

      // 删除当前会话 sess-3：listTutorSessions 仍严格为 1
      const deleteSess3Btn = container.findByAttr("aria-label", "删除对话 数学启发自习");
      expect(deleteSess3Btn).not.toBeNull();

      await act(async () => {
        getReactProps(deleteSess3Btn).onClick?.({});
        await flushMicrotasks();
      });

      expect(mockDeleteTutorSession).toHaveBeenCalledWith("sess-3");
      expect(mockListTutorSessions).toHaveBeenCalledTimes(1);
    });

    it("快速切换会话时按详情请求序号忽略较慢的旧会话详情响应", async () => {
      const sess1 = makeTutorSession({ id: "sess-1", title: "会话一" });
      const sess2 = makeTutorSession({ id: "sess-2", title: "会话二" });
      const sess1DetailDeferred = createDeferred<{
        session: TutorSessionItem;
        messages: TutorMessageItem[];
        scaffoldStage: "understand";
      }>();

      mockListTutorSessions.mockResolvedValue({ sessions: [sess1, sess2] });
      mockFetchTutorSessionDetail.mockImplementation((id: string) => {
        if (id === "sess-1") return sess1DetailDeferred.promise;
        return Promise.resolve({
          session: sess2,
          messages: [makeTutorMessage({ id: "m-2", sessionId: "sess-2", content: "最新会话二内容" })],
          scaffoldStage: "derive",
        });
      });

      await act(async () => {
        root?.render(createElement(SocraticHookHarness));
        await flushMicrotasks();
      });

      // 首条详情尚未返回前，用户打开历史并切换到会话二
      await act(async () => {
        getReactProps(container.findByAttr("data-testid", "tutor-history-btn")).onClick?.({});
      });
      const sess2Btn = container.findAllByTag("button").find((b) => b.textContent.includes("会话二"));
      expect(sess2Btn).toBeDefined();

      await act(async () => {
        getReactProps(sess2Btn ?? null).onClick?.({});
        await flushMicrotasks();
      });

      expect(container.textContent).toContain("最新会话二内容");

      // 迟到的会话一详情返回，应被丢弃
      await act(async () => {
        sess1DetailDeferred.resolve({
          session: sess1,
          messages: [makeTutorMessage({ id: "m-1", sessionId: "sess-1", content: "过期会话一内容" })],
          scaffoldStage: "understand",
        });
        await flushMicrotasks();
      });

      expect(container.textContent).toContain("最新会话二内容");
      expect(container.textContent).not.toContain("过期会话一内容");
      expect(mockListTutorSessions).toHaveBeenCalledTimes(1);
    });
  });

  describe("4. 静态依赖契约防回归", () => {
    const ROOT = resolve(process.cwd());
    const readClient = (relPath: string) => readFileSync(resolve(ROOT, "src/client", relPath), "utf8");

    it("三个工作台模块的 loadData/loadSessions 依赖数组中不包含选中态", () => {
      const lessonPrepSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
      const lessonPrepLoadMatch = lessonPrepSrc.match(
        /const loadData = useCallback\(async \(\) => \{[\s\S]*?\}, \[([^\]]*)\]\);/,
      );
      expect(lessonPrepLoadMatch).not.toBeNull();
      expect(lessonPrepLoadMatch?.[1]).not.toContain("activePlanId");

      const messagesSrc = readClient("features/teacher/TeacherMessagesView.tsx");
      const messagesLoadMatch = messagesSrc.match(
        /const loadData = useCallback\(async \(\) => \{[\s\S]*?\}, \[([^\]]*)\]\);/,
      );
      expect(messagesLoadMatch).not.toBeNull();
      expect(messagesLoadMatch?.[1]).not.toContain("activeContact");

      const tutorHookSrc = readClient("features/agent/useStudentSocraticTutor.ts");
      const tutorLoadMatch = tutorHookSrc.match(
        /const loadSessions = useCallback\(async \([^)]*\) => \{[\s\S]*?\}, \[([^\]]*)\]\);/,
      );
      expect(tutorLoadMatch).not.toBeNull();
      expect(tutorLoadMatch?.[1]).not.toContain("activeSession");
    });
  });
});
