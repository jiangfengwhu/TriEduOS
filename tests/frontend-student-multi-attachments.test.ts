import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudentAssignmentDetail } from "@shared/types";
import {
  normalizeDraftAttachmentKeys,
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
      disabled,
      type,
      onClick,
      onChange,
      ...props
    }: {
      children?: ReactNode;
      id?: string;
      className?: string;
      disabled?: boolean;
      type?: string;
      onClick?: (...args: unknown[]) => void;
      onChange?: (...args: unknown[]) => void;
      [key: string]: unknown;
    }) => {
      const domProps: Record<string, unknown> = {};
      if (id !== undefined) domProps.id = id;
      if (className !== undefined) domProps.className = className;
      if (disabled !== undefined) domProps.disabled = disabled;
      if (type !== undefined) domProps.type = type;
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
    mockSubmitStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockStartStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockSaveAssignmentDraft: vi.fn().mockResolvedValue({
      draftUpdatedAt: "2026-12-28T09:00:00.000Z",
    }),
    mockUnsubmitStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockUploadStorageFile: vi.fn(),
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
vi.mock("@/features/shared/ClassCommentThread", () => ({ ClassCommentThread: () => null }));
vi.mock("@/features/shared/ReadAloudButton", () => ({ ReadAloudButton: () => null }));
vi.mock("@/features/shared/VoiceAudioBubble", () => ({ VoiceAudioBubble: () => null }));
vi.mock("@/components/ui/rich-markdown-math", () => ({
  RichMarkdownMath: ({ content }: { content: string }) => createElement("div", {}, content),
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
    asChild
      ? createElement("span", { "data-as-child": "true" }, children)
      : passthrough("button")({ children, ...props }),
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

import { StudentAssignmentsView } from "@/features/student/StudentAssignmentsView";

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
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  listeners = new Map<string, Set<Listener>>();
  value = "";
  disabled = false;
  multiple = false;
  files: File[] | null = null;

  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.nodeName = this.tagName;
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === "multiple") this.multiple = true;
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "multiple") this.multiple = false;
  }
  getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }
  toggleAttribute(name: string, force?: boolean): boolean {
    if (force === false) {
      this.attributes.delete(name);
      return false;
    }
    this.attributes.set(name, "");
    return true;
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
  dispatchEvent(event: { type: string; target?: unknown; currentTarget?: unknown; bubbles?: boolean }): boolean {
    if (!event.target) event.target = this;
    const dispatchOn = (node: MiniElement) => {
      event.currentTarget = node;
      const set = node.listeners.get(event.type);
      if (set) {
        for (const fn of Array.from(set)) fn(event);
      }
    };
    dispatchOn(this);
    if (!event.bubbles) return true;
    let cur: MiniNode | null = this.parentNode;
    while (cur) {
      if (cur instanceof MiniElement) {
        dispatchOn(cur);
      }
      cur = cur.parentNode;
    }
    return true;
  }
  get children(): MiniElement[] {
    return this.childNodes.filter((n): n is MiniElement => n instanceof MiniElement);
  }
  get textContent(): string {
    return this.childNodes
      .map((n) => (n instanceof MiniText || n instanceof MiniElement ? n.textContent : ""))
      .join("");
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val) this.appendChild(new MiniText(String(val), this.ownerDocument));
  }
  findByTestId(testId: string): MiniElement | null {
    if (this.attributes.get("data-testid") === testId) return this;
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
  documentElement: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown;
  hidden = false;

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
  addEventListener(): void {}
  removeEventListener(): void {}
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

function installMiniDom(storage: Storage) {
  const doc = new MiniDocument();
  const win = {
    document: doc,
    localStorage: storage,
    HTMLIFrameElement: class HTMLIFrameElement {},
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    location: { href: "http://localhost/" },
  };
  doc.defaultView = win;
  const g = globalThis as Record<string, unknown>;
  const prev = {
    window: g.window,
    document: g.document,
    Node: g.Node,
    Element: g.Element,
    HTMLElement: g.HTMLElement,
    Document: g.Document,
    HTMLIFrameElement: g.HTMLIFrameElement,
    IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
  };
  g.window = win;
  g.document = doc;
  g.Node = MiniNode;
  g.Element = MiniElement;
  g.HTMLElement = MiniElement;
  g.Document = MiniDocument;
  g.HTMLIFrameElement = win.HTMLIFrameElement;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  return {
    doc,
    cleanup: () => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete g[k];
        else g[k] = v;
      }
    },
  };
}

function fireClick(el: MiniElement | null) {
  if (!el) throw new Error("Expected element to click");
  el.dispatchEvent({ type: "click", bubbles: true });
}

function triggerFileInputChange(input: MiniElement | null, files: File[]) {
  if (!input) throw new Error("Expected file input");
  input.files = files;
  const propsKey = Object.keys(input).find((k) => k.startsWith("__reactProps$"));
  const reactProps = propsKey
    ? (input as unknown as Record<string, { onChange?: (e: unknown) => void }>)[propsKey]
    : null;
  if (reactProps?.onChange) {
    reactProps.onChange({ target: { files } });
  } else {
    input.dispatchEvent({ type: "change", bubbles: true, target: { files } });
  }
}

function makeAssignment(overrides: Partial<StudentAssignmentDetail> = {}): StudentAssignmentDetail {
  return {
    id: "asg-multi-1",
    courseId: "crs-1",
    classId: "cls-1",
    className: "初二(1)班",
    classNameEn: "Grade 8 Class 1",
    courseNameZh: "数学",
    courseNameEn: "Math",
    titleZh: "多页手写作业提交测试",
    titleEn: "Multi-Page Homework Test",
    descriptionZh: "请拍照上传全部解题页",
    descriptionEn: "Upload all pages",
    dueAt: "2026-12-30T12:00:00.000Z",
    maxScore: 100,
    status: "published",
    assignmentType: "homework",
    questions: [],
    rubric: [],
    submissionId: null,
    submissionContent: "",
    quizAnswers: [],
    submissionAttachmentKey: null,
    submissionAttachmentKeys: [],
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

describe("StudentAssignmentsView 多页附件队列与草稿/交卷协议", () => {
  let root: Root;
  let container: MiniElement;
  let storage: MemoryStorage;
  let restoreDom: () => void;

  beforeEach(() => {
    vi.clearAllMocks();
    storage = new MemoryStorage();
    const dom = installMiniDom(storage);
    restoreDom = dom.cleanup;
    container = dom.doc.createElement("div");
    dom.doc.body.appendChild(container);
    root = createRoot(container as unknown as HTMLElement);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    restoreDom();
  });

  it("1. 支持多选批量上传与连续追加，展示页码徽标、支持排序、单删与交卷同步 attachmentKeys", async () => {
    mockUploadStorageFile
      .mockResolvedValueOnce({ object: { key: "schools/sch_a/homework/stu_1/page1.png" } })
      .mockResolvedValueOnce({ object: { key: "schools/sch_a/homework/stu_1/page2.png" } })
      .mockResolvedValueOnce({ object: { key: "schools/sch_a/homework/stu_1/page3.png" } })
      .mockResolvedValueOnce({ object: { key: "schools/sch_a/homework/stu_1/page4.png" } });

    const asg = makeAssignment();
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [asg],
          userId: "stu-1",
          initialAssignmentId: asg.id,
        }),
      );
    });

    const input = container.findByTestId("upload-attachment-input");
    expect(input).not.toBeNull();
    expect(input?.multiple).toBe(true);
    expect(container.findByTestId("upload-attachment-btn")?.textContent).toContain("上传拍照/手写附件");

    // 一次选择 3 张图片
    const batch1 = [
      new File(["p1"], "page1.png", { type: "image/png" }),
      new File(["p2"], "page2.png", { type: "image/png" }),
      new File(["p3"], "page3.png", { type: "image/png" }),
    ];
    await act(async () => {
      triggerFileInputChange(input, batch1);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.findByTestId("student-attachment-queue")).not.toBeNull();
    expect(container.findByTestId("student-attachment-page-badge-0")?.textContent).toContain("第 1 页");
    expect(container.findByTestId("student-attachment-page-badge-1")?.textContent).toContain("第 2 页");
    expect(container.findByTestId("student-attachment-page-badge-2")?.textContent).toContain("第 3 页");
    expect(container.findByTestId("upload-attachment-btn")?.textContent).toContain("继续添加附件");

    // 再次选择 1 张图片 -> 追加为第 4 页，不覆盖前 3 页
    const batch2 = [new File(["p4"], "page4.png", { type: "image/png" })];
    await act(async () => {
      triggerFileInputChange(container.findByTestId("upload-attachment-input"), batch2);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.findByTestId("student-attachment-page-badge-3")?.textContent).toContain("第 4 页");

    // 将第 3 页（index 2）上移两次到第 1 页（index 0）
    await act(async () => {
      fireClick(container.findByTestId("student-attachment-move-up-2"));
      await Promise.resolve();
    });
    await act(async () => {
      fireClick(container.findByTestId("student-attachment-move-up-1"));
      await Promise.resolve();
    });
    expect(container.findByTestId("student-attachment-card")?.textContent).toContain("page3.png");

    // 删除第 2 页（index 1，即 page1.png）
    await act(async () => {
      fireClick(container.findByTestId("student-attachment-1-delete-btn"));
      await Promise.resolve();
    });

    const expectedOrder = [
      "schools/sch_a/homework/stu_1/page3.png",
      "schools/sch_a/homework/stu_1/page2.png",
      "schools/sch_a/homework/stu_1/page4.png",
    ];
    expect(mockSaveAssignmentDraft).toHaveBeenLastCalledWith(
      asg.id,
      expect.objectContaining({
        attachmentKey: expectedOrder[0],
        attachmentKeys: expectedOrder,
      }),
    );

    // 直接交卷（完成度 100% 且无题组）
    await act(async () => {
      fireClick(container.findByTestId("submit-assignment-btn"));
      await Promise.resolve();
    });
    expect(mockSubmitStudentAssignment).toHaveBeenCalledWith(
      asg.id,
      expect.objectContaining({
        attachmentKey: expectedOrder[0],
        attachmentKeys: expectedOrder,
      }),
    );
  });

  it("2. 批量上传中单文件失败不清空其他已上传附件，并支持单独重试", async () => {
    mockUploadStorageFile
      .mockResolvedValueOnce({ object: { key: "schools/sch_a/homework/stu_1/ok1.png" } })
      .mockRejectedValueOnce(new Error("网络超时"))
      .mockResolvedValueOnce({ object: { key: "schools/sch_a/homework/stu_1/ok2.png" } })
      .mockResolvedValueOnce({ object: { key: "schools/sch_a/homework/stu_1/retry-ok.png" } });

    const asg = makeAssignment({ id: "asg-partial-fail" });
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [asg],
          userId: "stu-1",
          initialAssignmentId: asg.id,
        }),
      );
    });

    const batch = [
      new File(["1"], "ok1.png", { type: "image/png" }),
      new File(["2"], "bad.png", { type: "image/png" }),
      new File(["3"], "ok2.png", { type: "image/png" }),
    ];
    await act(async () => {
      triggerFileInputChange(container.findByTestId("upload-attachment-input"), batch);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.findByTestId("student-attachment-card")?.textContent).toContain("ok1.png");
    expect(container.findByTestId("student-attachment-1-card")?.textContent).toContain("ok2.png");
    expect(container.findByTestId("student-attachment-failed-list")?.textContent).toContain("bad.png");

    // 点击重试
    await act(async () => {
      fireClick(container.findByTestId("student-attachment-retry-btn"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.findByTestId("student-attachment-failed-list")).toBeNull();
    expect(container.findByTestId("student-attachment-2-card")?.textContent).toContain("retry-ok.png");
  });

  it("3. 撤回提交后完整回填原有全部页码到可编辑队列，且本地防丢草稿保序恢复", async () => {
    // 验证本地草稿多页读写与旧单字段兼容
    expect(normalizeDraftAttachmentKeys(undefined, "homework/legacy.png")).toEqual([
      "homework/legacy.png",
    ]);
    writeStudentAssignmentDraft(
      "stu-1",
      "asg-local-multi",
      {
        answerText: "草稿正文",
        quizAnswers: {},
        attachmentKey: "homework/p2.png",
        attachmentKeys: ["homework/p2.png", "homework/p1.png", "homework/p3.png"],
      },
      storage,
    );
    const loaded = readStudentAssignmentDraft("stu-1", "asg-local-multi", storage);
    expect(loaded?.data.attachmentKeys).toEqual([
      "homework/p2.png",
      "homework/p1.png",
      "homework/p3.png",
    ]);
    expect(loaded?.data.attachmentKey).toBe("homework/p2.png");

    // 模拟已提交作业撤回后（状态变为 pending，cloudDraft 为 null，submissionAttachmentKeys 含 3 页）
    const unsubmittedAsg = makeAssignment({
      id: "asg-unsubmitted",
      submissionStatus: "pending",
      cloudDraft: null,
      submissionAttachmentKey: "schools/sch_a/homework/stu_1/a1.png",
      submissionAttachmentKeys: [
        "schools/sch_a/homework/stu_1/a1.png",
        "schools/sch_a/homework/stu_1/a2.png",
        "schools/sch_a/homework/stu_1/a3.png",
      ],
    });
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [unsubmittedAsg],
          userId: "stu-1",
          initialAssignmentId: unsubmittedAsg.id,
        }),
      );
    });

    expect(container.findByTestId("student-attachment-card")?.textContent).toContain("a1.png");
    expect(container.findByTestId("student-attachment-1-card")?.textContent).toContain("a2.png");
    expect(container.findByTestId("student-attachment-2-card")?.textContent).toContain("a3.png");
  });
});
