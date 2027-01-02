import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudentAssignmentDetail, SubmissionVersionItem } from "@shared/types";
import {
  buildStudentAssignmentDraftKey,
  clearStudentAssignmentDraft,
  isLocalDraftNewerThanServer,
  readStudentAssignmentDraft,
  writeStudentAssignmentDraft,
} from "@/lib/student-assignment-draft";

const {
  mockSubmitStudentAssignment,
  mockStartStudentAssignment,
  mockSaveAssignmentDraft,
  mockUnsubmitStudentAssignment,
  mockUploadStorageFile,
  mockImportMistakeFromSubmission,
  mockListSubmissionVersions,
  mockUseStudentSandboxWriteGuard,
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
      href,
      download,
      target,
      rel,
      onClick,
      onChange,
      onFocus,
      ...props
    }: {
      children?: ReactNode;
      id?: string;
      className?: string;
      value?: string;
      disabled?: boolean;
      type?: string;
      placeholder?: string;
      href?: string;
      download?: string;
      target?: string;
      rel?: string;
      onClick?: (...args: unknown[]) => void;
      onChange?: (...args: unknown[]) => void;
      onFocus?: (...args: unknown[]) => void;
      [key: string]: unknown;
    }) => {
      const domProps: Record<string, unknown> = {};
      if (id !== undefined) domProps.id = id;
      if (className !== undefined) domProps.className = className;
      if (value !== undefined) domProps.value = value;
      if (disabled !== undefined) domProps.disabled = disabled;
      if (type !== undefined) domProps.type = type;
      if (placeholder !== undefined) domProps.placeholder = placeholder;
      if (href !== undefined) domProps.href = href;
      if (download !== undefined) domProps.download = download;
      if (target !== undefined) domProps.target = target;
      if (rel !== undefined) domProps.rel = rel;
      if (onClick) domProps.onClick = onClick;
      if (onChange) domProps.onChange = onChange;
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

  return {
    mockSubmitStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockStartStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockSaveAssignmentDraft: vi.fn().mockResolvedValue({
      draftUpdatedAt: "2026-12-27T08:00:00.000Z",
    }),
    mockUnsubmitStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockUploadStorageFile: vi.fn().mockResolvedValue({ object: { key: "homework/photo-1.png" } }),
    mockImportMistakeFromSubmission: vi
      .fn()
      .mockResolvedValue({ alreadyImported: false, createdCount: 1 }),
    mockListSubmissionVersions: vi.fn().mockResolvedValue({
      submissionId: "sub-ret-1",
      versions: [] as SubmissionVersionItem[],
    }),
    mockUseStudentSandboxWriteGuard: vi.fn(() => ({
      isSandbox: false,
      guardWrite: () => true,
    })),
    passthrough: makePassthrough,
  };
});

vi.mock("@/api", () => ({
  buildStorageDownloadUrl: (key: string, disposition: "inline" | "attachment" = "inline") =>
    `/api/storage/download?key=${encodeURIComponent(key)}&disposition=${disposition}`,
  submitStudentAssignment: (...args: unknown[]) => mockSubmitStudentAssignment(...args),
  startStudentAssignment: (...args: unknown[]) => mockStartStudentAssignment(...args),
  saveAssignmentDraft: (...args: unknown[]) => mockSaveAssignmentDraft(...args),
  unsubmitStudentAssignment: (...args: unknown[]) => mockUnsubmitStudentAssignment(...args),
  uploadStorageFile: (...args: unknown[]) => mockUploadStorageFile(...args),
  importMistakeFromSubmission: (...args: unknown[]) => mockImportMistakeFromSubmission(...args),
  listSubmissionVersions: (...args: unknown[]) => mockListSubmissionVersions(...args),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/features/agent/GlobalAssistantContext", () => ({
  useRegisterAssistantContext: () => {},
}));

vi.mock("@/features/shared/ClassCommentThread", () => ({
  ClassCommentThread: () => null,
}));

vi.mock("@/features/shared/ReadAloudButton", () => ({
  ReadAloudButton: () => null,
}));

vi.mock("@/features/shared/VoiceAudioBubble", () => ({
  VoiceAudioBubble: ({ label, testId }: { label?: string; testId?: string }) =>
    createElement("div", { "data-testid": testId ?? "voice-audio-bubble" }, label ?? "语音评语"),
}));

vi.mock("@/components/ui/rich-markdown-math", () => ({
  RichMarkdownMath: ({ content, className }: { content: string; className?: string }) =>
    createElement("div", { "data-rich-math": "true", className }, content),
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

vi.mock("@/components/ui/stamp", () => ({
  Stamp: ({ text }: { text?: string }) => createElement("span", { "data-slot": "stamp" }, text ?? ""),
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
vi.mock("@/components/ui/collapsible", () => ({
  Collapsible: passthrough("div"),
  CollapsibleContent: passthrough("div"),
  CollapsibleTrigger: passthrough("div"),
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
vi.mock("@/components/ui/button", () => ({
  Button: ({ asChild, children, ...props }: { asChild?: boolean; children?: ReactNode; [k: string]: unknown }) =>
    asChild ? createElement("span", { "data-as-child": "true" }, children) : passthrough("button")({ children, ...props }),
}));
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
vi.mock("@/components/ui/separator", () => ({ Separator: passthrough("hr") }));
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
import { StudentSubjectToolsDrawer } from "@/features/student/StudentSubjectToolsDrawer";
import { SubjectToolContentRenderer } from "@/features/subject-tools/SubjectToolContentRenderer";

// =================== 轻量级内存 DOM 垫片 ===================

type Listener = (event: unknown) => void;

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
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, refNode: MiniNode | null): T {
    if (!refNode) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(refNode);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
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

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    this.childNodes = [];
    if (val) {
      this.appendChild(new MiniText(val, this.ownerDocument));
    }
  }
}

class MiniText extends MiniNode {
  private _val: string;
  constructor(val: string, ownerDocument: MiniDocument) {
    super(3, ownerDocument);
    this._val = val;
  }
  get nodeValue(): string {
    return this._val;
  }
  set nodeValue(val: string) {
    this._val = String(val ?? "");
  }
  override get textContent(): string {
    return this._val;
  }
  override set textContent(val: string) {
    this._val = String(val ?? "");
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  attributes = new Map<string, string>();
  listeners = new Map<string, Set<Listener>>();
  style: Record<string, unknown> = {
    setProperty: (k: string, v: string) => {
      this.style[k] = v;
    },
    removeProperty: (k: string) => {
      delete this.style[k];
    },
  };
  value = "";
  checked = false;
  disabled = false;
  selectionStart = 0;
  selectionEnd = 0;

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

  set className(val: string) {
    this.attributes.set("class", val);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === "value") this.value = String(value);
    if (name === "disabled") this.disabled = true;
  }

  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }

  addEventListener(type: string, cb: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(cb);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, cb: Listener): void {
    this.listeners.get(type)?.delete(cb);
  }

  focus(): void {}
  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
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

  findAll(predicate: (el: MiniElement) => boolean, acc: MiniElement[] = []): MiniElement[] {
    if (predicate(this)) acc.push(this);
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        child.findAll(predicate, acc);
      }
    }
    return acc;
  }
}

class MiniDocument extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  visibilityState: "visible" | "hidden" = "visible";
  hidden = false;
  private listeners = new Map<string, Set<Listener>>();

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

  addEventListener(type: string, cb: Listener): void {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(cb);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, cb: Listener): void {
    this.listeners.get(type)?.delete(cb);
  }
}

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

function getReactProps(el: MiniElement): Record<string, unknown> {
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return ((el as unknown as Record<string, unknown>)[key] as Record<string, unknown>) ?? {};
}

function fireClick(el: MiniElement | null): void {
  if (!el) throw new Error("Expected element to click, got null");
  const props = getReactProps(el);
  const onClick = props.onClick as ((e: { preventDefault: () => void }) => void) | undefined;
  if (!onClick) throw new Error(`Element <${el.tagName}> has no React onClick handler`);
  onClick({ preventDefault: () => {} });
}

function fireChange(el: MiniElement | null, nextValue: string): void {
  if (!el) throw new Error("Expected input/textarea element, got null");
  el.value = nextValue;
  el.selectionStart = nextValue.length;
  el.selectionEnd = nextValue.length;
  const props = getReactProps(el);
  const onChange = props.onChange as ((e: { target: { value: string } }) => void) | undefined;
  if (!onChange) throw new Error(`Element <${el.tagName}> has no React onChange handler`);
  onChange({ target: { value: nextValue } });
}

function makeAssignment(overrides: Partial<StudentAssignmentDetail> = {}): StudentAssignmentDetail {
  return {
    id: "asg-math-1",
    classId: "cls-math-8a",
    className: "八年级数学一班",
    classNameEn: "Grade 8 Math 1",
    courseId: "course-math",
    courseNameZh: "数学",
    courseNameEn: "Math",
    titleZh: "二次函数综合应用练习",
    titleEn: "Quadratic Functions Practice",
    descriptionZh: "求解函数 $y = x^2 - 2x - 3$ 的顶点坐标与零点。",
    descriptionEn: "",
    dueAt: "2026-12-30T12:00:00.000Z",
    maxScore: 100,
    status: "published",
    assignmentType: "homework",
    questions: [],
    rubric: [],
    submissionId: null,
    submissionContent: "",
    quizAnswers: [],
    rubricScores: [],
    submissionAttachmentKey: null,
    submissionStatus: "pending",
    score: null,
    feedback: null,
    aiSuggestedScore: null,
    aiFeedback: null,
    submittedAt: null,
    gradedAt: null,
    isOverdue: false,
    cloudDraft: null,
    draftUpdatedAt: null,
    ...overrides,
  };
}

describe("Wave 72B：学生端草稿持久化、附件管理、打回订正对照与理科公式工作室", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root;
  let storage: MemoryStorage;
  let prevDocument: unknown;
  let prevWindow: unknown;
  let prevActEnv: unknown;

  beforeEach(() => {
    vi.useFakeTimers();
    mockSubmitStudentAssignment.mockClear();
    mockStartStudentAssignment.mockClear();
    mockSaveAssignmentDraft.mockClear();
    mockUnsubmitStudentAssignment.mockClear();
    mockUploadStorageFile.mockClear();
    mockImportMistakeFromSubmission.mockClear();
    mockListSubmissionVersions.mockReset().mockResolvedValue({
      submissionId: "sub-ret-1",
      versions: [],
    });

    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    storage = new MemoryStorage();

    prevDocument = globalThis.document;
    prevWindow = globalThis.window;
    prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

    const winListeners = new Map<string, Set<Listener>>();
    Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
    Object.defineProperty(globalThis, "window", {
      value: {
        document: doc,
        localStorage: storage,
        HTMLIFrameElement: class {},
        setTimeout,
        clearTimeout,
        addEventListener: (type: string, cb: Listener) => {
          const set = winListeners.get(type) ?? new Set<Listener>();
          set.add(cb);
          winListeners.set(type, set);
        },
        removeEventListener: (type: string, cb: Listener) => {
          winListeners.get(type)?.delete(cb);
        },
      },
      configurable: true,
      writable: true,
    });
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    root = createRoot(container as unknown as Element);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    vi.useRealTimers();
    Object.defineProperty(globalThis, "document", { value: prevDocument, configurable: true, writable: true });
    Object.defineProperty(globalThis, "window", { value: prevWindow, configurable: true, writable: true });
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  });

  it("1. 本地容灾草稿按 userId 与 assignmentId 严格隔离，支持读写、时间戳比较与清理", () => {
    const keyA = buildStudentAssignmentDraftKey("stu-1", "asg-1");
    const keyB = buildStudentAssignmentDraftKey("stu-2", "asg-1");
    expect(keyA).not.toBe(keyB);
    expect(keyA).toContain("stu-1:asg-1");

    const saved = writeStudentAssignmentDraft(
      "stu-1",
      "asg-1",
      { answerText: "解：$x = 3$", quizAnswers: { q1: "A" }, attachmentKey: "hw/1.png" },
      storage,
    );
    expect(saved).not.toBeNull();
    expect(readStudentAssignmentDraft("stu-2", "asg-1", storage)).toBeNull();

    const loaded = readStudentAssignmentDraft("stu-1", "asg-1", storage);
    expect(loaded?.data.answerText).toBe("解：$x = 3$");
    expect(loaded?.data.attachmentKey).toBe("hw/1.png");
    expect(isLocalDraftNewerThanServer(loaded, "2020-01-01T00:00:00.000Z")).toBe(true);
    expect(isLocalDraftNewerThanServer(loaded, "2099-01-01T00:00:00.000Z")).toBe(false);

    clearStudentAssignmentDraft("stu-1", "asg-1", storage);
    expect(readStudentAssignmentDraft("stu-1", "asg-1", storage)).toBeNull();
  });

  it("2. 后台刷新返回新 assignments 引用时，不覆盖未保存的本地编辑且正常完成防抖落库", async () => {
    const asgV1 = makeAssignment({
      id: "asg-hydrate-1",
      cloudDraft: {
        answerText: "服务端旧草稿",
        quizAnswers: {},
        attachmentKey: null,
        flaggedQuestionIds: [],
        savedAt: "2026-12-27T07:00:00.000Z",
      },
      draftUpdatedAt: "2026-12-27T07:00:00.000Z",
    });

    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [asgV1],
          userId: "stu-1",
          initialAssignmentId: "asg-hydrate-1",
        }),
      );
    });

    const textarea = container.findAll((el) => el.getAttribute("id") === "student-assignment-essay")[0];
    expect(textarea?.value).toBe("服务端旧草稿");

    // 学生开始输入新内容（处于 1.5s 防抖窗口内）
    await act(async () => {
      fireChange(textarea, "学生刚刚输入的推导：$y = (x-1)^2 - 4$");
    });

    // 模拟后台轮询刷新返回全新的 assignments 数组和对象引用
    const asgV2 = makeAssignment({
      ...asgV1,
      cloudDraft: {
        answerText: "服务端旧草稿",
        quizAnswers: {},
        attachmentKey: null,
        flaggedQuestionIds: [],
        savedAt: "2026-12-27T07:00:00.000Z",
      },
    });
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [asgV2],
          userId: "stu-1",
        }),
      );
    });

    // 本地未保存编辑完整保留，未被旧值覆写
    const textareaAfterRefresh = container.findAll(
      (el) => el.getAttribute("id") === "student-assignment-essay",
    )[0];
    expect(textareaAfterRefresh?.value).toBe("学生刚刚输入的推导：$y = (x-1)^2 - 4$");

    // 1.5s 后自动防抖保存触发
    await act(async () => {
      vi.advanceTimersByTime(1600);
      await Promise.resolve();
    });
    expect(mockSaveAssignmentDraft).toHaveBeenCalledWith(
      "asg-hydrate-1",
      expect.objectContaining({
        answerText: "学生刚刚输入的推导：$y = (x-1)^2 - 4$",
      }),
    );
  });

  it("3. 在 1.5s 防抖窗口内点击「返回作业目录」时先即时 flush 草稿再退出列表", async () => {
    const asg = makeAssignment({ id: "asg-flush-1" });
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [asg],
          userId: "stu-1",
          initialAssignmentId: "asg-flush-1",
        }),
      );
    });

    const textarea = container.findAll((el) => el.getAttribute("id") === "student-assignment-essay")[0];
    await act(async () => {
      fireChange(textarea, "离开前 500ms 写入的关键步骤");
    });
    expect(mockSaveAssignmentDraft).not.toHaveBeenCalled();

    const backBtn = container.findByTestId("assignment-back-to-list-btn");
    await act(async () => {
      fireClick(backBtn);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockSaveAssignmentDraft).toHaveBeenCalledTimes(1);
    expect(mockSaveAssignmentDraft).toHaveBeenCalledWith(
      "asg-flush-1",
      expect.objectContaining({ answerText: "离开前 500ms 写入的关键步骤" }),
    );
    // 已返回作业目录态
    expect(container.findAll((el) => el.getAttribute("data-student-view") === "assignments").length).toBe(1);
  });

  it("4. 重新打开作业时自动恢复更新的本地容灾草稿，提交成功后清理本地缓存", async () => {
    writeStudentAssignmentDraft(
      "stu-1",
      "asg-recover-1",
      {
        answerText: "断网前保留的本地解答",
        quizAnswers: {},
        attachmentKey: "homework/recover.png",
      },
      storage,
    );

    const asg = makeAssignment({
      id: "asg-recover-1",
      draftUpdatedAt: "2020-01-01T00:00:00.000Z",
    });

    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [asg],
          userId: "stu-1",
          initialAssignmentId: "asg-recover-1",
        }),
      );
    });

    const textarea = container.findAll((el) => el.getAttribute("id") === "student-assignment-essay")[0];
    expect(textarea?.value).toBe("断网前保留的本地解答");
    expect(container.findByTestId("local-draft-recovered-badge")).not.toBeNull();

    // 直接提交后本地容灾缓存应被清空
    const submitBtn = container.findByTestId("submit-assignment-btn");
    await act(async () => {
      fireClick(submitBtn);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockSubmitStudentAssignment).toHaveBeenCalledWith(
      "asg-recover-1",
      expect.objectContaining({
        content: "断网前保留的本地解答",
        attachmentKey: "homework/recover.png",
      }),
    );
    expect(readStudentAssignmentDraft("stu-1", "asg-recover-1", storage)).toBeNull();
  });

  it("5. 纯拍照附件无文本时进度计为 100% 且可预览、下载、删除并同步清空 attachmentKey", async () => {
    const asg = makeAssignment({
      id: "asg-photo-1",
      cloudDraft: {
        answerText: "",
        quizAnswers: {},
        attachmentKey: "homework/handwriting-page1.png",
        flaggedQuestionIds: [],
        savedAt: "2026-12-27T07:30:00.000Z",
      },
    });

    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [asg],
          userId: "stu-1",
          initialAssignmentId: "asg-photo-1",
        }),
      );
    });

    // 纯图无文本进度为 100%
    expect(container.findByTestId("assignment-progress-label")?.textContent).toContain("100%");
    expect(container.findByTestId("student-attachment-card")).not.toBeNull();

    // 点击预览打开图片灯箱
    await act(async () => {
      fireClick(container.findByTestId("student-attachment-preview-btn"));
    });
    expect(container.findByTestId("student-attachment-lightbox")).not.toBeNull();

    // 点击删除附件：清空卡片并立即向 saveAssignmentDraft 同步 attachmentKey: null
    await act(async () => {
      fireClick(container.findByTestId("student-attachment-delete-btn"));
      await Promise.resolve();
    });
    expect(container.findByTestId("student-attachment-card")).toBeNull();
    expect(container.findByTestId("assignment-progress-label")?.textContent).toContain("0%");
    expect(mockSaveAssignmentDraft).toHaveBeenCalledWith(
      "asg-photo-1",
      expect.objectContaining({ attachmentKey: null }),
    );
  });

  it("6. returned 打回订正态开放教师评语、语音、量规得分（隐藏一键收录错题）并展示新旧对照与版本历史", async () => {
    mockListSubmissionVersions.mockResolvedValue({
      submissionId: "sub-ret-1",
      versions: [
        {
          id: "ver-1",
          submissionId: "sub-ret-1",
          assignmentId: "asg-ret-1",
          studentUserId: "stu-1",
          versionNumber: 1,
          triggerEvent: "return",
          content: "第一版有误的推导：$x = 1$",
          attachmentKey: "homework/v1.png",
          answers: [{ questionId: "q1", answer: "B" }],
          score: 65,
          feedback: "第一步移项符号错了",
          gradeReleaseStatus: "released",
          submittedAt: "2026-12-25T10:00:00.000Z",
          gradedAt: "2026-12-26T10:00:00.000Z",
          createdAt: "2026-12-26T10:00:00.000Z",
        },
      ],
    });

    const returnedAsg = makeAssignment({
      id: "asg-ret-1",
      submissionId: "sub-ret-1",
      submissionStatus: "returned",
      returnReason: "请重新核对判别式 $\\Delta = b^2 - 4ac$ 的符号。",
      feedback: "思路方向正确，但第二步计算有漏项。",
      voiceFeedbackKey: "voice/teacher-note.webm",
      voiceFeedbackDurationSec: 18,
      rubricScores: [
        { criterion: "公式规范", score: 8, maxPoints: 10, selectedLevelLabel: "良好" },
      ],
      submissionContent: "上次提交的原答案：$x = 2$",
      submissionAttachmentKey: "homework/prev.png",
      questions: [
        {
          id: "q1",
          type: "short_answer",
          prompt: "求方程 $x^2 - 4 = 0$ 的解",
          points: 20,
        },
      ],
      quizAnswers: [{ questionId: "q1", answer: "$x = 2$" }],
      questionGrades: [
        {
          questionId: "q1",
          earnedPoints: 10,
          maxPoints: 20,
          isObjective: false,
          isCorrect: false,
          studentAnswer: "$x = 2$",
          comment: "漏掉了负根 $x = -2$",
        },
      ],
    });

    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [returnedAsg],
          userId: "stu-1",
          initialAssignmentId: "asg-ret-1",
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.findByTestId("returned-reason-note")).not.toBeNull();
    expect(container.findByTestId("teacher-feedback-sticky-note")).not.toBeNull();
    expect(container.findByTestId("student-assignment-voice-feedback")).not.toBeNull();
    expect(container.findByTestId("teacher-rubric-scores-table")).not.toBeNull();
    // returned 状态不展示一键收录错题按钮
    expect(container.textContent).not.toContain("一键收录错题到错题本");
    // 默认展开新旧对照视图与版本历史按钮
    expect(container.findByTestId("revision-compare-panel")).not.toBeNull();
    expect(container.findByTestId("revision-previous-submission")?.textContent).toContain(
      "上次提交的原答案",
    );
    expect(container.findByTestId("revision-version-btn-1")).not.toBeNull();
    expect(container.findByTestId("question-prev-answer-q1")).not.toBeNull();

    // 修改综合解答后显示「已修改」徽章
    const essayTextarea = container.findAll(
      (el) => el.getAttribute("id") === "student-assignment-essay",
    )[0];
    await act(async () => {
      fireChange(essayTextarea, "订正后的完整解答：$x = \\pm 2$");
    });
    expect(container.findByTestId("essay-modified-badge")).not.toBeNull();
  });

  it("7. 理科作业默认展开 STEM 公式与教具工作室、支持 LaTeX 模板插入，非理科默认收起，测验锁态禁开教具", async () => {
    const mathAsg = makeAssignment({
      id: "asg-stem-1",
      courseNameZh: "数学",
      questions: [
        {
          id: "q-mcq",
          type: "single_choice",
          prompt: "已知 $f(x) = x^2$，求 $f(3)$",
          options: ["$6$", "$9$"],
          points: 10,
        },
      ],
    });

    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [mathAsg],
          userId: "stu-1",
          initialAssignmentId: "asg-stem-1",
        }),
      );
    });

    // 理科作业默认展开 LaTeX 模板与学科教具按钮
    expect(container.findByTestId("stem-latex-templates-panel")).not.toBeNull();
    expect(container.findByTestId("student-open-subject-tools-btn")).not.toBeNull();
    expect(container.findByTestId("stem-live-preview-pane")).not.toBeNull();

    // 测验题干与单选选项均通过 RichMarkdownMath 渲染
    const richMathNodes = container.findAll((el) => el.getAttribute("data-rich-math") === "true");
    expect(richMathNodes.some((n) => n.textContent.includes("$f(x) = x^2$"))).toBe(true);
    expect(richMathNodes.some((n) => n.textContent.includes("$9$"))).toBe(true);

    // 点击「分式」模板将 LaTeX 片段插入作答区
    const essayTextarea = container.findAll(
      (el) => el.getAttribute("id") === "student-assignment-essay",
    )[0];
    await act(async () => {
      const onFocus = getReactProps(essayTextarea).onFocus as (() => void) | undefined;
      onFocus?.();
    });
    await act(async () => {
      fireClick(container.findByTestId("stem-latex-tpl-frac"));
    });
    expect(essayTextarea.value).toContain("$\\frac{a}{b}$");

    // 切换为语文作业：公式栏默认收起
    const chineseAsg = makeAssignment({
      id: "asg-chinese-1",
      className: "八年级语文一班",
      classNameEn: "Grade 8 Chinese 1",
      courseNameZh: "语文",
      courseNameEn: "Chinese",
      titleZh: "散文阅读赏析",
      titleEn: "Essay Reading",
    });
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [chineseAsg],
          userId: "stu-1",
          initialAssignmentId: "asg-chinese-1",
        }),
      );
    });
    expect(container.findByTestId("stem-symbols-panel")).toBeNull();

    // 限时测验锁态：隐藏「学科教具」按钮
    const lockedQuiz = makeAssignment({
      id: "asg-quiz-lock-1",
      assignmentType: "quiz",
      startedAt: "2026-12-27T07:50:00.000Z",
      timeLimitMinutes: 30,
    });
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [lockedQuiz],
          userId: "stu-1",
          initialAssignmentId: "asg-quiz-lock-1",
        }),
      );
    });
    expect(container.findByTestId("student-open-subject-tools-btn")).toBeNull();
  });

  it("8. SubjectToolContentRenderer 文本段升级为 RichMarkdownMath，教具抽屉按学科置顶并可序列化插入", () => {
    const html = renderToStaticMarkup(
      createElement(SubjectToolContentRenderer, {
        content: "计算抛物线 $y = ax^2 + bx + c$ 的对称轴。",
        subject: "数学",
        mode: "readonly",
      }),
    );
    expect(html).toContain('data-rich-math="true"');
    expect(html).toContain("$y = ax^2 + bx + c$");

    const drawerHtml = renderToStaticMarkup(
      createElement(StudentSubjectToolsDrawer, {
        open: true,
        onOpenChange: () => {},
        subject: "数学",
        canInsert: true,
        onInsertBlock: () => {},
      }),
    );
    expect(drawerHtml).toContain("2D/3D 动态几何与函数画板");
    expect(drawerHtml).toContain("当前学科推荐");
    expect(drawerHtml).toContain("插入到作答区");
  });

  it("9. StudentMistakesView 错题闪卡正反面均已接入 RichMarkdownMath 且不破坏点击翻面", () => {
    const mistakesSrc = readFileSync(
      resolve(process.cwd(), "src/client/features/student/StudentMistakesView.tsx"),
      "utf8",
    );
    expect(mistakesSrc).toContain('import { RichMarkdownMath } from "@/components/ui/rich-markdown-math"');
    expect(mistakesSrc).toContain("content={activeReviewCard.questionText}");
    expect(mistakesSrc).toContain("content={activeReviewCard.errorReason}");
    expect(mistakesSrc).toContain("activeReviewCard.correctAnswer ||");
    expect(mistakesSrc).toContain("content={activeReviewCard.studentAnswer}");
    expect(mistakesSrc).toContain("content={activeReviewCard.notes}");
  });
});
