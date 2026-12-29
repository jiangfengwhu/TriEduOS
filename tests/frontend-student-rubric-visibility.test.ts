import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssignmentRubricItem, StudentAssignmentDetail } from "@shared/types";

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
      ...props
    }: {
      children?: ReactNode;
      id?: string;
      className?: string;
      disabled?: boolean;
      type?: string;
      onClick?: (...args: unknown[]) => void;
      [key: string]: unknown;
    }) => {
      const domProps: Record<string, unknown> = {};
      if (id !== undefined) domProps.id = id;
      if (className !== undefined) domProps.className = className;
      if (disabled !== undefined) domProps.disabled = disabled;
      if (type !== undefined) domProps.type = type;
      if (onClick) domProps.onClick = onClick;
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
      draftUpdatedAt: "2026-12-28T08:00:00.000Z",
    }),
    mockUnsubmitStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockUploadStorageFile: vi.fn().mockResolvedValue({ object: { key: "homework/photo-1.png" } }),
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

  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, ownerDocument);
    this.tagName = tagName.toUpperCase();
    this.nodeName = this.tagName;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }
  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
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

function installMiniDom() {
  const doc = new MiniDocument();
  const win = {
    document: doc,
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

const sampleRubric: AssignmentRubricItem[] = [
  {
    criterion: "解题步骤完整性",
    maxPoints: 60,
    description: "需写出关键推导过程与辅助线说明",
    levels: [
      { label: "优秀", points: 60, description: "推导严密且书写规范" },
      { label: "良好", points: 45, description: "思路正确但缺少少量步骤" },
    ],
  },
  {
    criterion: "结论准确性",
    maxPoints: 40,
    description: "最终数值与单位正确",
  },
];

function makeAssignment(overrides: Partial<StudentAssignmentDetail> = {}): StudentAssignmentDetail {
  return {
    id: "asg-rubric-1",
    courseId: "crs-1",
    classId: "cls-1",
    className: "初二(1)班",
    classNameEn: "Grade 8 Class 1",
    courseNameZh: "数学",
    courseNameEn: "Math",
    titleZh: "勾股定理综合练习",
    titleEn: "Pythagorean Theorem Practice",
    descriptionZh: "请写出完整证明与计算过程",
    descriptionEn: "Write complete proof and steps",
    dueAt: "2026-12-30T12:00:00.000Z",
    maxScore: 100,
    status: "published",
    assignmentType: "homework",
    questions: [],
    rubric: sampleRubric,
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

describe("StudentAssignmentsView 交卷前评分量规卡片", () => {
  let root: Root;
  let container: MiniElement;
  let restoreDom: () => void;

  beforeEach(() => {
    vi.clearAllMocks();
    const dom = installMiniDom();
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

  it("1. 待提交与退回订正态（维度 <= 4）默认展开并完整展示维度、分值、说明与分档", async () => {
    const pendingAsg = makeAssignment({ id: "asg-pending", submissionStatus: "pending" });
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [pendingAsg],
          userId: "stu-1",
          initialAssignmentId: "asg-pending",
        }),
      );
    });

    const card = container.findByTestId("student-rubric-preview-card");
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain("2 个维度");
    expect(card?.textContent).toContain("共 100 分");
    const toggleBtn = container.findByTestId("student-rubric-toggle-btn");
    expect(toggleBtn?.getAttribute("aria-expanded")).toBe("true");
    const list = container.findByTestId("student-rubric-preview-list");
    expect(list).not.toBeNull();
    expect(list?.textContent).toContain("解题步骤完整性");
    expect(list?.textContent).toContain("满分 60 分");
    expect(list?.textContent).toContain("推导严密且书写规范");
    expect(list?.textContent).toContain("结论准确性");

    // 点击收起再展开
    await act(async () => {
      fireClick(toggleBtn);
    });
    expect(container.findByTestId("student-rubric-preview-list")).toBeNull();
    expect(container.findByTestId("student-rubric-toggle-btn")?.getAttribute("aria-expanded")).toBe(
      "false",
    );

    // 切换到退回订正态也默认展开
    const returnedAsg = makeAssignment({ id: "asg-returned", submissionStatus: "returned" });
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [returnedAsg],
          userId: "stu-1",
          initialAssignmentId: "asg-returned",
        }),
      );
    });
    expect(container.findByTestId("student-rubric-preview-list")).not.toBeNull();
    expect(container.findByTestId("student-rubric-toggle-btn")?.getAttribute("aria-expanded")).toBe(
      "true",
    );
  });

  it("2. 无 rubric 时不渲染任何占位卡片", async () => {
    const noRubricAsg = makeAssignment({ id: "asg-empty-rubric", rubric: [] });
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [noRubricAsg],
          userId: "stu-1",
          initialAssignmentId: "asg-empty-rubric",
        }),
      );
    });
    expect(container.findByTestId("student-rubric-preview-card")).toBeNull();
  });

  it("3. 维度超过 4 项时默认收起，点击可展开", async () => {
    const fiveItems: AssignmentRubricItem[] = Array.from({ length: 5 }, (_, i) => ({
      criterion: `维度 ${i + 1}`,
      maxPoints: 20,
      description: "",
    }));
    const asg = makeAssignment({ id: "asg-5-rubric", rubric: fiveItems });
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [asg],
          userId: "stu-1",
          initialAssignmentId: "asg-5-rubric",
        }),
      );
    });
    expect(container.findByTestId("student-rubric-preview-card")).not.toBeNull();
    expect(container.findByTestId("student-rubric-preview-list")).toBeNull();
    expect(container.findByTestId("student-rubric-toggle-btn")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
    await act(async () => {
      fireClick(container.findByTestId("student-rubric-toggle-btn"));
    });
    expect(container.findByTestId("student-rubric-preview-list")).not.toBeNull();
  });

  it("4. 已批改且存在 rubricScores 时默认收起量规卡片并完整保留 teacher-rubric-scores-table", async () => {
    const gradedAsg = makeAssignment({
      id: "asg-graded",
      submissionId: "sub-graded-1",
      submissionStatus: "graded",
      score: 92,
      feedback: "步骤清晰",
      rubricScores: [
        { criterion: "解题步骤完整性", score: 56, maxPoints: 60, selectedLevelLabel: "优秀" },
        { criterion: "结论准确性", score: 36, maxPoints: 40, selectedLevelLabel: "达标" },
      ],
    });
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [gradedAsg],
          userId: "stu-1",
          initialAssignmentId: "asg-graded",
        }),
      );
    });

    expect(container.findByTestId("student-rubric-preview-card")).not.toBeNull();
    expect(container.findByTestId("student-rubric-preview-list")).toBeNull();
    expect(container.findByTestId("student-rubric-toggle-btn")?.getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(container.findByTestId("teacher-rubric-scores-table")).not.toBeNull();
  });

  it("5. 限时测验未开考门禁前可见评分量规卡片且不触发开考计时", async () => {
    const quizAsg = makeAssignment({
      id: "asg-quiz-gate",
      assignmentType: "quiz",
      submissionStatus: "pending",
      startedAt: null,
      timeLimitMinutes: 30,
    });
    await act(async () => {
      root.render(
        createElement(StudentAssignmentsView, {
          assignments: [quizAsg],
          userId: "stu-1",
          initialAssignmentId: "asg-quiz-gate",
        }),
      );
    });
    expect(container.findByTestId("student-rubric-preview-card")).not.toBeNull();
    expect(container.findByTestId("student-rubric-preview-list")).not.toBeNull();
    expect(mockStartStudentAssignment).not.toHaveBeenCalled();
  });
});
