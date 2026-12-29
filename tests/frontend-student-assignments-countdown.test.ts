import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudentAssignmentDetail } from "@shared/types";

const {
  mockSubmitStudentAssignment,
  mockStartStudentAssignment,
  mockSaveAssignmentDraft,
  mockUnsubmitStudentAssignment,
  mockUploadStorageFile,
  mockImportMistakeFromSubmission,
  mockUseStudentSandboxWriteGuard,
  passthrough,
} = vi.hoisted(() => {
  const makePassthrough = (tag = "div") => {
    const Comp = ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => {
      const domProps: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props)) {
        if (k.startsWith("data-") || k === "id" || k === "className") {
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
      draftUpdatedAt: "2026-12-27T00:00:00.000Z",
    }),
    mockUnsubmitStudentAssignment: vi.fn().mockResolvedValue({ ok: true }),
    mockUploadStorageFile: vi.fn().mockResolvedValue({ object: { key: "mock/key.png" } }),
    mockImportMistakeFromSubmission: vi
      .fn()
      .mockResolvedValue({ alreadyImported: false, createdCount: 1 }),
    mockUseStudentSandboxWriteGuard: vi.fn(() => ({
      isSandbox: false,
      guardWrite: () => true,
    })),
    passthrough: makePassthrough,
  };
});

vi.mock("@/api", () => ({
  submitStudentAssignment: (...args: unknown[]) => mockSubmitStudentAssignment(...args),
  startStudentAssignment: (...args: unknown[]) => mockStartStudentAssignment(...args),
  saveAssignmentDraft: (...args: unknown[]) => mockSaveAssignmentDraft(...args),
  unsubmitStudentAssignment: (...args: unknown[]) => mockUnsubmitStudentAssignment(...args),
  uploadStorageFile: (...args: unknown[]) => mockUploadStorageFile(...args),
  importMistakeFromSubmission: (...args: unknown[]) => mockImportMistakeFromSubmission(...args),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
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
    useRoleSandboxWriteGuard: () => mockUseStudentSandboxWriteGuard(),
  };
});

vi.mock("@/components/ui/stamp", () => ({
  Stamp: ({
    text,
    ink,
    seed,
    ...rest
  }: {
    text?: string;
    ink?: string;
    seed?: string;
    [key: string]: unknown;
  }) =>
    createElement(
      "span",
      {
        "data-slot": "stamp",
        "data-text": text ?? "",
        "data-ink": ink ?? "",
        "data-seed": seed ?? "",
        ...rest,
      },
      text ?? "",
    ),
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

import {
  ExamCountdownBadge,
  StudentAssignmentsView,
} from "@/features/student/StudentAssignmentsView";

// =================== 轻量级内存 DOM 垫片（供 React 19 createRoot 在 Node 环境运行） ===================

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

  appendChild(child: MiniNode): MiniNode {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore(newNode: MiniNode, refNode: MiniNode | null): MiniNode {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentNode) {
      newNode.parentNode.removeChild(newNode);
    }
    const idx = this.childNodes.indexOf(refNode);
    newNode.parentNode = this;
    if (idx === -1) {
      this.childNodes.push(newNode);
    } else {
      this.childNodes.splice(idx, 0, newNode);
    }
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
  style: Record<string, string> = {};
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
    if (val) {
      this.appendChild(new MiniText(String(val), this.ownerDocument));
    }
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

  dispatchEvent(event: { type: string }): boolean {
    const set = this.listeners.get(event.type);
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

  dispatchEvent(event: { type: string }): boolean {
    const set = this.listeners.get(event.type);
    if (set) {
      for (const fn of Array.from(set)) {
        fn(event);
      }
    }
    return true;
  }
}

function createTimedQuizFixture(overrides: Partial<StudentAssignmentDetail> = {}): StudentAssignmentDetail {
  return {
    id: "quiz-timed-001",
    courseId: "course-math-9",
    courseNameZh: "九年级数学",
    courseNameEn: "Grade 9 Mathematics",
    classId: "class-math-9a",
    className: "初三数学一班",
    classNameEn: "Math 9A",
    titleZh: "二次函数限时小测",
    titleEn: "Quadratic Functions Timed Quiz",
    descriptionZh: "请在规定时间内独立完成所有题目。",
    descriptionEn: "Complete all questions independently within the time limit.",
    dueAt: "2026-12-28T12:00:00.000Z",
    maxScore: 100,
    status: "published",
    assignmentType: "quiz",
    timeLimitMinutes: 1,
    questions: [
      {
        id: "q1",
        type: "single_choice",
        prompt: "抛物线 y = x^2 的顶点坐标是？",
        options: ["(0, 0)", "(1, 0)", "(0, 1)", "(1, 1)"],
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
    startedAt: "2026-12-27T00:00:00.000Z",
    isOverdue: false,
    ...overrides,
  };
}

describe("StudentAssignmentsView 限时测验倒计时叶子隔离与防重入交卷", () => {
  let miniDoc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-27T00:00:00.000Z"));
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

  it("ExamCountdownBadge 每秒准确更新文本、在 5 分钟内切换红印紧急态并支持 clockOffsetMs", async () => {
    const baseMs = Date.now();
    // 距离截止 302 秒（05:02）
    const deadlineMs = baseMs + 302_000;

    await act(async () => {
      root?.render(createElement(ExamCountdownBadge, { deadlineMs }));
    });

    const getBadge = () => container.findByAttr("data-testid", "exam-countdown-badge");
    expect(getBadge()?.getAttribute("data-text")).toBe("05:02");
    expect(getBadge()?.getAttribute("data-ink")).toBe("ink-you");
    expect(getBadge()?.getAttribute("data-urgent")).toBe("false");

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(getBadge()?.getAttribute("data-text")).toBe("05:01");
    expect(getBadge()?.getAttribute("data-urgent")).toBe("false");

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(getBadge()?.getAttribute("data-text")).toBe("05:00");
    expect(getBadge()?.getAttribute("data-urgent")).toBe("false");

    // 跨过 300 秒阈值进入紧急红印态
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(getBadge()?.getAttribute("data-text")).toBe("04:59");
    expect(getBadge()?.getAttribute("data-ink")).toBe("red");
    expect(getBadge()?.getAttribute("data-urgent")).toBe("true");

    // 验证服务端时钟偏移（服务端快 10 秒 -> 剩余时间减少 10 秒）
    await act(async () => {
      root?.render(
        createElement(ExamCountdownBadge, {
          deadlineMs,
          clockOffsetMs: 10_000,
        }),
      );
    });
    expect(getBadge()?.getAttribute("data-text")).toBe("04:49");
  });

  it("ExamCountdownBadge 到期时准确触发且仅触发一次 onExpire", async () => {
    const baseMs = Date.now();
    const onExpire = vi.fn();

    await act(async () => {
      root?.render(
        createElement(ExamCountdownBadge, {
          deadlineMs: baseMs + 3_000,
          onExpire,
        }),
      );
    });

    const getBadge = () => container.findByAttr("data-testid", "exam-countdown-badge");
    expect(getBadge()?.getAttribute("data-text")).toBe("00:03");
    expect(onExpire).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(getBadge()?.getAttribute("data-text")).toBe("00:01");
    expect(onExpire).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(getBadge()?.getAttribute("data-text")).toBe("00:00");
    expect(onExpire).toHaveBeenCalledTimes(1);

    // 后续时钟推进与可见性事件均不可重复触发 onExpire
    await act(async () => {
      vi.advanceTimersByTime(5000);
      miniDoc.hidden = false;
      miniDoc.visibilityState = "visible";
      miniDoc.dispatchEvent({ type: "visibilitychange" });
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("浏览器后台节流后切回前台（visibilitychange）立即补检到期且仅触发一次 onExpire", async () => {
    const baseMs = Date.now();
    const onExpire = vi.fn();

    await act(async () => {
      root?.render(
        createElement(ExamCountdownBadge, {
          deadlineMs: baseMs + 10_000,
          onExpire,
        }),
      );
    });

    const getBadge = () => container.findByAttr("data-testid", "exam-countdown-badge");
    expect(getBadge()?.getAttribute("data-text")).toBe("00:10");

    // 模拟浏览器切至后台且定时器被节流：系统时间越过截止时间，但 interval 未执行
    miniDoc.hidden = true;
    miniDoc.visibilityState = "hidden";
    vi.setSystemTime(baseMs + 15_000);
    expect(onExpire).not.toHaveBeenCalled();

    // 切回前台触发 visibilitychange，立即补检到期
    await act(async () => {
      miniDoc.hidden = false;
      miniDoc.visibilityState = "visible";
      miniDoc.dispatchEvent({ type: "visibilitychange" });
    });

    expect(getBadge()?.getAttribute("data-text")).toBe("00:00");
    expect(onExpire).toHaveBeenCalledTimes(1);

    // 再次触发 visibilitychange 或定时器推进也不会重入
    await act(async () => {
      miniDoc.dispatchEvent({ type: "visibilitychange" });
      vi.advanceTimersByTime(3000);
    });
    expect(onExpire).toHaveBeenCalledTimes(1);
  });

  it("父组件 StudentAssignmentsView 不随每秒倒计时滴答重渲染，且到期仅触发一次自动交卷", async () => {
    const nowMs = Date.now();
    // 1 分钟限时测验已开始 55 秒 -> 剩余 5 秒
    const assignment = createTimedQuizFixture({
      timeLimitMinutes: 1,
      startedAt: new Date(nowMs - 55_000).toISOString(),
    });
    const assignments = [assignment];

    await act(async () => {
      root?.render(
        createElement(StudentAssignmentsView, {
          assignments,
          initialAssignmentId: assignment.id,
        }),
      );
    });

    const getBadge = () => container.findByAttr("data-testid", "exam-countdown-badge");
    expect(container.findByAttr("data-exam-lock", "true")).not.toBeNull();
    expect(getBadge()?.getAttribute("data-text")).toBe("00:05");

    // useRoleSandboxWriteGuard 在 StudentAssignmentsView 函数体顶层调用，其调用次数精确反映父组件渲染次数
    const rendersAfterHydration = mockUseStudentSandboxWriteGuard.mock.calls.length;
    expect(rendersAfterHydration).toBeGreaterThan(0);

    // 连续推进 4 秒：叶子组件每秒更新，父组件零重渲染
    for (const expectedText of ["00:04", "00:03", "00:02", "00:01"]) {
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(getBadge()?.getAttribute("data-text")).toBe(expectedText);
      expect(mockUseStudentSandboxWriteGuard).toHaveBeenCalledTimes(rendersAfterHydration);
    }

    expect(mockSubmitStudentAssignment).not.toHaveBeenCalled();

    // 第 5 秒到期：自动交卷仅调用一次
    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    expect(getBadge()?.getAttribute("data-text")).toBe("00:00");
    expect(mockSubmitStudentAssignment).toHaveBeenCalledTimes(1);
    expect(mockSubmitStudentAssignment).toHaveBeenCalledWith(
      assignment.id,
      expect.objectContaining({
        content: "",
        attachmentKey: null,
      }),
    );

    // 到期后继续推进时间与切回前台，防重入锁确保不再重复提交
    await act(async () => {
      vi.advanceTimersByTime(5000);
      miniDoc.hidden = false;
      miniDoc.visibilityState = "visible";
      miniDoc.dispatchEvent({ type: "visibilitychange" });
      await Promise.resolve();
    });
    expect(mockSubmitStudentAssignment).toHaveBeenCalledTimes(1);
  });

  it("卸载 StudentAssignmentsView（切离作业页签）时不再无条件回调 onExamLockChange(false)", async () => {
    const nowMs = Date.UTC(2026, 11, 27, 10, 0, 0);
    vi.setSystemTime(nowMs);
    const assignment = createTimedQuizFixture({
      startedAt: new Date(nowMs - 60_000).toISOString(),
      serverNow: new Date(nowMs).toISOString(),
      timeLimitMinutes: 10,
    });
    const onExamLockChange = vi.fn();

    await act(async () => {
      root?.render(
        createElement(StudentAssignmentsView, {
          assignments: [assignment],
          initialAssignmentId: assignment.id,
          onExamLockChange,
        }),
      );
    });

    expect(onExamLockChange).toHaveBeenCalledWith(true);
    onExamLockChange.mockClear();

    await act(async () => {
      root?.unmount();
    });
    root = null;

    expect(onExamLockChange).not.toHaveBeenCalledWith(false);
  });

  it("架构守卫：StudentAssignmentsView 顶层不含每秒倒计时状态与定时器，保留核心语义标记", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/client/features/student/StudentAssignmentsView.tsx"),
      "utf8",
    );
    const parentStart = src.indexOf("export const StudentAssignmentsView = memo(");
    expect(parentStart).toBeGreaterThan(0);

    const leafSection = src.slice(0, parentStart);
    const parentSection = src.slice(parentStart);

    // 叶子组件独立承接 setInterval 与 visibilitychange
    expect(leafSection).toContain("export const ExamCountdownBadge = memo(");
    expect(leafSection).toContain("setInterval(");
    expect(leafSection).toContain("visibilitychange");

    // 父组件顶层移除每秒 remainingSeconds 状态与每秒定时器
    expect(parentSection).not.toContain("setRemainingSeconds");
    expect(parentSection).not.toContain("setInterval(");
    expect(parentSection).toContain("<ExamCountdownBadge");

    // 保留既有考试锁定标记与视图语义标记
    expect(parentSection).toContain('data-exam-lock="true"');
    expect(parentSection).toContain('data-student-view="assignment-sheet"');
    expect(parentSection).toContain('data-student-view="assignments"');
  });
});
