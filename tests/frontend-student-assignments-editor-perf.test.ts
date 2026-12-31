import { act, createElement, memo, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudentAssignmentDetail } from "@shared/types";
import type { SubjectToolBlockMatch } from "@/features/subject-tools/block-codec";
import {
  clearStudentAssignmentDraft,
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
  mockArtDrawStampSpy,
  mockArtDrawMemoSpy,
  assignmentsViewRenderCounter,
  subjectToolMountCounter,
  capturedBlockCallbacks,
  capturedIndexCardSeeds,
  capturedStampProps,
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
    mockArtDrawStampSpy: vi.fn(),
    mockArtDrawMemoSpy: vi.fn(),
    assignmentsViewRenderCounter: { count: 0 },
    subjectToolMountCounter: { count: 0 },
    capturedBlockCallbacks: {
      onBlockStateChangeList: [] as Array<
        ((match: SubjectToolBlockMatch, nextState: unknown) => void) | undefined
      >,
      onRemoveBlockList: [] as Array<((match: SubjectToolBlockMatch) => void) | undefined>,
    },
    capturedIndexCardSeeds: [] as string[],
    capturedStampProps: [] as Array<{ text?: string; seed?: string | number }>,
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
  isOfflineQueuedError: () => false,
}));

vi.mock("@/lib/ink/art-draw", async () => {
  const actual = await vi.importActual<typeof import("@/lib/ink/art-draw")>("@/lib/ink/art-draw");
  return {
    ...actual,
    memo: <T,>(key: string, fn: () => T): T => {
      mockArtDrawMemoSpy(key);
      return actual.memo(key, fn);
    },
    stamp: (...args: Parameters<typeof actual.stamp>) => {
      mockArtDrawStampSpy(...args);
      return actual.stamp(...args);
    },
  };
});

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
    className?: string;
  }) {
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
      mode,
      onBlockStateChange,
      onRemoveBlock,
    }: {
      content: string;
      mode?: string;
      onBlockStateChange?: (match: SubjectToolBlockMatch, nextState: unknown) => void;
      onRemoveBlock?: (match: SubjectToolBlockMatch) => void;
    }) {
      subjectToolMountCounter.count += 1;
      if (mode === "interactive") {
        capturedBlockCallbacks.onBlockStateChangeList.push(onBlockStateChange);
        capturedBlockCallbacks.onRemoveBlockList.push(onRemoveBlock);
      }
      return createElement(
        "div",
        { "data-testid": "subject-tool-content-renderer", "data-mode": mode ?? "readonly" },
        content,
      );
    }),
  };
});

vi.mock("@/features/shared/ClassCommentThread", () => ({ ClassCommentThread: () => null }));
vi.mock("@/features/shared/ReadAloudButton", () => ({ ReadAloudButton: () => null }));
vi.mock("@/features/shared/VoiceAudioBubble", () => ({ VoiceAudioBubble: () => null }));

vi.mock("@/components/ui/stamp", () => ({
  Stamp: ({
    text,
    seed,
    ...rest
  }: {
    text?: string;
    seed?: string | number;
    [key: string]: unknown;
  }) => {
    capturedStampProps.push({ text, seed });
    return createElement(
      "span",
      { "data-slot": "stamp", "data-text": text ?? "", "data-seed": String(seed ?? ""), ...rest },
      text ?? "",
    );
  },
}));

vi.mock("@/components/ui/index-card", () => ({
  IndexCard: ({
    seed,
    children,
  }: {
    seed?: string | number;
    children?: ReactNode;
    [key: string]: unknown;
  }) => {
    if (seed !== undefined) capturedIndexCardSeeds.push(String(seed));
    return createElement("div", { "data-slot": "index-card", "data-seed": String(seed ?? "") }, children);
  },
  IndexCardContent: passthrough("div"),
  IndexCardFooter: passthrough("div"),
  IndexCardHeader: passthrough("div"),
  IndexCardTitle: passthrough("div"),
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
vi.mock("@/components/ui/input", () => ({ Input: passthrough("input") }));
vi.mock("@/components/ui/label", () => ({ Label: passthrough("label") }));
vi.mock("@/components/ui/paper", () => ({ Paper: passthrough("div") }));
vi.mock("@/components/ui/progress", () => ({ Progress: passthrough("div") }));
vi.mock("@/components/ui/radio-group", () => ({
  RadioGroup: passthrough("div"),
  RadioGroupItem: passthrough("span"),
}));
vi.mock("@/components/ui/scroll-cue-container", () => ({
  ScrollCueContainer: passthrough("div"),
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
vi.mock("@/components/ui/textarea", () => ({ Textarea: passthrough("textarea") }));

import {
  ExamCountdownBadge,
  StudentAssignmentsView,
  getAssignmentCardPoolSeed,
} from "@/features/student/StudentAssignmentsView";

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
    if (val) this.appendChild(new MiniText(String(val), this.ownerDocument));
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
  style: Record<string, string> = {};
  value = "";
  selectionStart = 0;
  selectionEnd = 0;

  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, ownerDocument);
    this.tagName = tagName.toUpperCase();
  }

  get nodeName(): string {
    return this.tagName;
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

  createComment(_data: string): MiniNode {
    return new MiniNode(8, this);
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

function getReactProps(el: MiniElement | null): Record<string, unknown> {
  if (!el) return {};
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  return key ? ((el as unknown as Record<string, Record<string, unknown>>)[key] ?? {}) : {};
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

function fireFocus(el: MiniElement | null): void {
  if (!el) throw new Error("Expected element to focus, got null");
  const props = getReactProps(el);
  const onFocus = props.onFocus as (() => void) | undefined;
  onFocus?.();
}

function makeAssignment(overrides: Partial<StudentAssignmentDetail> = {}): StudentAssignmentDetail {
  return {
    id: "asg-perf-1",
    classId: "cls-1",
    className: "八年级语文一班",
    classNameEn: "Grade 8 Chinese 1",
    courseId: "course-chinese",
    courseNameZh: "语文",
    courseNameEn: "Chinese",
    titleZh: "现代文阅读理解练习",
    titleEn: "Reading Comprehension",
    descriptionZh: "请认真阅读文章并回答问题。",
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

describe("StudentAssignmentsView 倒计时轻量徽章、预览按需挂载、编辑区隔离与卡片种子池化", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root;
  let storage: MemoryStorage;
  let prevDocument: unknown;
  let prevWindow: unknown;
  let prevActEnv: unknown;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T10:00:00.000Z"));
    vi.clearAllMocks();
    assignmentsViewRenderCounter.count = 0;
    subjectToolMountCounter.count = 0;
    capturedBlockCallbacks.onBlockStateChangeList.length = 0;
    capturedBlockCallbacks.onRemoveBlockList.length = 0;
    capturedIndexCardSeeds.length = 0;
    capturedStampProps.length = 0;

    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    storage = new MemoryStorage();

    prevDocument = globalThis.document;
    prevWindow = globalThis.window;
    prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

    Object.defineProperty(globalThis, "document", { value: doc, configurable: true, writable: true });
    Object.defineProperty(globalThis, "window", {
      value: {
        document: doc,
        localStorage: storage,
        HTMLIFrameElement: class {},
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        addEventListener: () => {},
        removeEventListener: () => {},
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

  it("1. ExamCountdownBadge 使用纯 CSS 徽章，每秒更新且触发 0 次 Stamp/stamp() 几何重建并保留无障碍 aria-label", async () => {
    const baseMs = Date.now();
    await act(async () => {
      root.render(createElement(ExamCountdownBadge, { deadlineMs: baseMs + 302_000 }));
    });

    const getBadge = () => container.findByTestId("exam-countdown-badge");
    expect(getBadge()?.tagName).toBe("SPAN");
    expect(getBadge()?.getAttribute("data-urgent")).toBe("false");
    expect(getBadge()?.getAttribute("aria-label")).toContain("05:02");
    expect(capturedStampProps).toHaveLength(0);
    expect(mockArtDrawStampSpy).not.toHaveBeenCalled();
    expect(mockArtDrawMemoSpy).not.toHaveBeenCalled();

    // 推进 5 秒跨过 300s 阈值
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
    }

    expect(getBadge()?.textContent).toBe("04:57");
    expect(getBadge()?.getAttribute("data-urgent")).toBe("true");
    expect(getBadge()?.getAttribute("data-ink")).toBe("red");
    expect(getBadge()?.getAttribute("aria-label")).toContain("04:57");
    expect(capturedStampProps).toHaveLength(0);
    expect(mockArtDrawStampSpy).not.toHaveBeenCalled();
    expect(mockArtDrawMemoSpy).not.toHaveBeenCalled();
  });

  it("2. 桌面端默认 edit 模式下不挂载 SubjectToolContentRenderer；切换至 split/preview 或移动端 preview 后立即挂载", async () => {
    const chineseAsg = makeAssignment({
      id: "asg-edit-mode-1",
      cloudDraft: {
        answerText: "初始内容 $y = x^2$",
        quizAnswers: {},
        attachmentKey: null,
        flaggedQuestionIds: [],
        savedAt: "2026-12-27T09:00:00.000Z",
      },
      draftUpdatedAt: "2026-12-27T09:00:00.000Z",
    });

    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [chineseAsg],
          userId: "stu-1",
          initialAssignmentId: chineseAsg.id,
        }),
      );
    });

    // 非理科作业默认 stemEditorMode === "edit"，不挂载 SubjectToolContentRenderer
    const previewPane = container.findByTestId("stem-live-preview-pane");
    expect(previewPane).not.toBeNull();
    expect(previewPane?.findByTestId("subject-tool-content-renderer")).toBeNull();
    const mountsInEditMode = subjectToolMountCounter.count;

    // 在 edit 模式下继续键入公式内容：依然不挂载、不触发预览解析
    const textarea = container.findAll((el) => el.getAttribute("id") === "student-assignment-essay")[0];
    await act(async () => {
      fireChange(textarea, "初始内容 $y = x^2 + 2x + 1$");
    });
    expect(previewPane?.findByTestId("subject-tool-content-renderer")).toBeNull();
    expect(subjectToolMountCounter.count).toBe(mountsInEditMode);

    // 切换至 split 模式：立即挂载并渲染最新内容
    await act(async () => {
      fireClick(container.findByTestId("stem-mode-split"));
    });
    expect(
      container.findByTestId("stem-live-preview-pane")?.findByTestId("subject-tool-content-renderer")
        ?.textContent,
    ).toContain("$y = x^2 + 2x + 1$");

    // 切回 edit 模式：再次卸载
    await act(async () => {
      fireClick(container.findByTestId("stem-mode-edit"));
    });
    expect(
      container.findByTestId("stem-live-preview-pane")?.findByTestId("subject-tool-content-renderer"),
    ).toBeNull();

    // 移动端切换至「实时预览」页签：立即挂载
    const mobileToggle = container.findByTestId("stem-mobile-tab-toggle");
    const mobilePreviewBtn = mobileToggle?.findAll((el) => el.tagName === "BUTTON")[1] ?? null;
    await act(async () => {
      fireClick(mobilePreviewBtn);
    });
    expect(
      container.findByTestId("stem-live-preview-pane")?.findByTestId("subject-tool-content-renderer")
        ?.textContent,
    ).toContain("$y = x^2 + 2x + 1$");
  });

  it("3. 主观题正常编辑与退回订正模式连续快速输入时根组件零重渲染，且公式插入、1.5s 自动保存与本地草稿恢复正常", async () => {
    const mathAsg = makeAssignment({
      id: "asg-essay-iso-1",
      courseNameZh: "数学",
      className: "八年级数学一班",
      titleZh: "函数解答题",
      cloudDraft: {
        answerText: "解：",
        quizAnswers: {},
        attachmentKey: null,
        flaggedQuestionIds: [],
        savedAt: "2026-12-27T09:00:00.000Z",
      },
      draftUpdatedAt: "2026-12-27T09:00:00.000Z",
    });

    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [mathAsg],
          userId: "stu-1",
          initialAssignmentId: mathAsg.id,
        }),
      );
    });

    const textarea = container.findAll((el) => el.getAttribute("id") === "student-assignment-essay")[0];
    const baselineParentRenders = assignmentsViewRenderCounter.count;
    expect(baselineParentRenders).toBeGreaterThan(0);

    // 连续快速输入 30+ 字符（每 50ms 一键）
    const typedText = "解：由配方法可得 $y=(x-1)^2-4$，顶点坐标为 $(1,-4)$。";
    let current = "解：";
    for (const ch of typedText.slice(2)) {
      current += ch;
      await act(async () => {
        fireChange(textarea, current);
        vi.advanceTimersByTime(50);
      });
    }

    // 逐键输入期间根组件重渲染次数为 0
    expect(assignmentsViewRenderCounter.count).toBe(baselineParentRenders);

    // 下游传给 SubjectToolContentRenderer 的回调引用保持稳定
    const stateCallbacks = capturedBlockCallbacks.onBlockStateChangeList.filter(Boolean);
    expect(stateCallbacks.length).toBeGreaterThan(1);
    expect(new Set(stateCallbacks).size).toBe(1);

    // 点击公式模板插入依然准确回写编辑器
    await act(async () => {
      fireFocus(textarea);
      fireClick(container.findByTestId("stem-latex-tpl-frac"));
    });
    expect(textarea.value).toContain("$\\frac{a}{b}$");

    // 1.5s 防抖自动保存包含最新输入与公式模板内容
    await act(async () => {
      vi.advanceTimersByTime(1600);
      await Promise.resolve();
    });
    expect(mockSaveAssignmentDraft).toHaveBeenCalledWith(
      mathAsg.id,
      expect.objectContaining({
        answerText: expect.stringContaining("$\\frac{a}{b}$"),
      }),
    );
    clearStudentAssignmentDraft("stu-1", mathAsg.id, storage);

    // 退回订正模式：连续输入同样零根组件重渲染且立即展示「已修改」徽章
    const returnedAsg = makeAssignment({
      id: "asg-returned-iso-2",
      submissionId: "sub-ret-2",
      submissionStatus: "returned",
      submissionContent: "旧答案",
      courseNameZh: "数学",
      className: "八年级数学一班",
    });

    writeStudentAssignmentDraft(
      "stu-1",
      returnedAsg.id,
      { answerText: "本地恢复的订正草稿", quizAnswers: {}, attachmentKey: null },
      storage,
    );

    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [returnedAsg],
          userId: "stu-1",
          initialAssignmentId: returnedAsg.id,
        }),
      );
      await Promise.resolve();
    });

    const retTextarea = container.findAll((el) => el.getAttribute("id") === "student-assignment-essay")[0];
    expect(retTextarea.value).toBe("本地恢复的订正草稿");
    expect(container.findByTestId("essay-modified-badge")).not.toBeNull();

    const retBaselineRenders = assignmentsViewRenderCounter.count;
    await act(async () => {
      fireChange(retTextarea, "本地恢复的订正草稿，补充最终步骤 $x=2$");
    });
    expect(assignmentsViewRenderCounter.count).toBe(retBaselineRenders);
    expect(readStudentAssignmentDraft("stu-1", returnedAsg.id, storage)?.data.answerText).toContain(
      "补充最终步骤 $x=2$",
    );
  });

  it("4. 作业列表渲染多张卡片时 IndexCard 复用有限种子池，同状态 Stamp 共享固定种子", async () => {
    const manyAssignments: StudentAssignmentDetail[] = Array.from({ length: 12 }, (_, idx) =>
      makeAssignment({
        id: `asg-list-${idx + 1}`,
        titleZh: `第 ${idx + 1} 份练习`,
        assignmentType: idx % 2 === 0 ? "homework" : "quiz",
        submissionStatus: "pending",
      }),
    );

    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: manyAssignments,
          userId: "stu-1",
        }),
      );
    });

    expect(capturedIndexCardSeeds).toHaveLength(12);
    const uniqueCardSeeds = new Set(capturedIndexCardSeeds);
    expect(uniqueCardSeeds.size).toBeLessThanOrEqual(6);
    for (const asg of manyAssignments) {
      expect(uniqueCardSeeds.has(getAssignmentCardPoolSeed(asg.id))).toBe(true);
    }

    // 过滤掉顶部计数印章，只检查列表状态印章（TODO / QUIZ）
    const cardStamps = capturedStampProps.filter(
      (s) => s.text === "TODO" || s.text === "QUIZ",
    );
    expect(cardStamps).toHaveLength(12);
    for (const s of cardStamps) {
      expect(s.seed).toBe(`card-stamp-${s.text}`);
    }
    expect(new Set(cardStamps.map((s) => s.seed)).size).toBe(2);
  });
});
