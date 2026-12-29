import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudentAssignmentDetail, StudentHubResponse, WorkspaceDashboardResponse } from "@shared/types";

const {
  mockFetchStudentHub,
  mockFetchStudentEncouragements,
  mockFetchNotificationsApi,
  mockStreamAIStructuredDraft,
  mockCreateStudentMistake,
  mockOpenGlobalAssistant,
  refreshHubRef,
  passthrough,
} = vi.hoisted(() => {
  const makePassthrough = (tag = "div") => {
    const Comp = ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) => {
      const domProps: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props)) {
        if (
          k.startsWith("data-") ||
          k === "id" ||
          k === "className" ||
          k === "disabled" ||
          k === "type" ||
          k === "onClick"
        ) {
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
    mockStreamAIStructuredDraft: vi.fn(),
    mockCreateStudentMistake: vi.fn().mockResolvedValue({ id: "m-1" }),
    mockOpenGlobalAssistant: vi.fn(),
    refreshHubRef: { current: null as (() => void) | null },
    passthrough: makePassthrough,
  };
});

vi.mock("@/api", () => ({
  fetchStudentHub: (...args: unknown[]) => mockFetchStudentHub(...(args as [])),
  fetchStudentEncouragements: (...args: unknown[]) => mockFetchStudentEncouragements(...args),
  fetchNotificationsApi: (...args: unknown[]) => mockFetchNotificationsApi(...args),
  markNotificationReadApi: vi.fn().mockResolvedValue({ ok: true }),
  openAISettingsModal: vi.fn(),
  streamAIStructuredDraft: (...args: unknown[]) => mockStreamAIStructuredDraft(...args),
  createStudentMistake: (...args: unknown[]) => mockCreateStudentMistake(...args),
  getActiveProviderRequestConfig: () => ({}),
  loadClientAISettings: () => ({}),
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

vi.mock("@/components/ui/badge", () => ({ Badge: passthrough("span") }));
vi.mock("@/components/ui/button", () => ({ Button: passthrough("button") }));
vi.mock("@/components/ui/paper", () => ({ Paper: passthrough("div") }));
vi.mock("@/components/ui/reveal", () => ({ Reveal: passthrough("div") }));
vi.mock("@/components/ui/separator", () => ({ Separator: passthrough("hr") }));
vi.mock("@/components/ui/skeleton", () => ({ Skeleton: passthrough("div") }));
vi.mock("@/components/ui/read-aloud-button", () => ({ ReadAloudButton: passthrough("button") }));
vi.mock("@/components/ui/rich-markdown-math", () => ({
  RichMarkdownMath: ({ content }: { content: string }) => createElement("div", null, content),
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
    useRoleSandboxWriteGuard: () => ({
      isSandbox: false,
      guardWrite: () => true,
    }),
  };
});

vi.mock("@/features/student/StudentOverviewView", () => ({
  StudentOverviewView: () => createElement("div", { "data-testid": "mock-overview-view" }),
}));
vi.mock("@/features/student/StudentAssignmentsView", () => ({
  StudentAssignmentsView: ({
    onExamLockChange,
  }: {
    onExamLockChange?: (locked: boolean) => void;
  }) => {
    void onExamLockChange;
    return createElement("div", { "data-testid": "mock-assignments-view" });
  },
}));
vi.mock("@/features/student/StudentMistakesView", () => ({
  StudentMistakesView: ({
    isExamLocked,
    onRefreshHub,
  }: {
    isExamLocked?: boolean;
    onRefreshHub?: () => void;
  }) => {
    refreshHubRef.current = onRefreshHub ?? null;
    return createElement("div", {
      "data-testid": "mock-mistakes-view",
      "data-exam-locked": String(Boolean(isExamLocked)),
    });
  },
}));
vi.mock("@/features/student/StudentTextbooksView", () => ({
  StudentTextbooksView: () => createElement("div", { "data-testid": "mock-textbooks-view" }),
}));
vi.mock("@/features/student/StudentScheduleNoticesView", () => ({
  StudentScheduleNoticesView: () => createElement("div", { "data-testid": "mock-schedule-view" }),
}));

import {
  GlobalAssistantProvider,
  useGlobalAssistantExamLocked,
  useRegisterAssistantContext,
} from "@/features/agent/GlobalAssistantContext";
import { TextbookInlineAnalysisCard } from "@/features/student/TextbookInlineAnalysisCard";
import { StudentWorkbench } from "@/features/workspaces/StudentWorkbench";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

// 轻量级内存 DOM 垫片（Node 环境运行 React 19 createRoot）
type MiniListener = (event: { type: string }) => void;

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
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(newNode: T, refNode: MiniNode | null): T {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentNode) {
      newNode.parentNode.removeChild(newNode);
    }
    const idx = this.childNodes.indexOf(refNode);
    if (idx === -1) return this.appendChild(newNode);
    newNode.parentNode = this;
    this.childNodes.splice(idx, 0, newNode);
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

  set textContent(value: string) {
    this.childNodes = [];
    if (value) {
      this.appendChild(new MiniText(value, this.ownerDocument));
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
    this.data = v;
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(v: string) {
    this.data = v;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  disabled = false;
  private listeners = new Map<string, Set<MiniListener>>();

  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, ownerDocument);
    this.tagName = tagName.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === "disabled") {
      this.disabled = true;
    }
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") {
      this.disabled = false;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type: string, fn: MiniListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: MiniListener): void {
    this.listeners.get(type)?.delete(fn);
  }

  click(): void {
    if (this.disabled) return;
    const evt = {
      type: "click",
      target: this,
      currentTarget: this,
      bubbles: true,
      cancelable: true,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    const bubble = (start: MiniNode | null) => {
      let cur = start;
      while (cur) {
        if (cur instanceof MiniElement) {
          const list = cur.listeners.get("click");
          if (list) {
            for (const fn of [...list]) {
              fn(evt);
            }
          }
        }
        cur = cur.parentNode;
      }
    };
    bubble(this);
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
  activeElement: MiniElement | null = null;
  body: MiniElement;
  documentElement: MiniElement;
  defaultView: unknown = null;
  private listeners = new Map<string, Set<MiniListener>>();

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

  addEventListener(type: string, fn: MiniListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: MiniListener): void {
    this.listeners.get(type)?.delete(fn);
  }
}

function makeTimedQuizAssignment(overrides: Partial<StudentAssignmentDetail> = {}): StudentAssignmentDetail {
  return {
    id: "asg-timed-73b",
    courseId: "course-math-10",
    courseNameZh: "高一数学",
    courseNameEn: "Grade 10 Math",
    classId: "cls-1",
    className: "高一(2)班",
    classNameEn: "Grade 10 Class 2",
    titleZh: "期中限时数学测验",
    titleEn: "Midterm Timed Math Quiz",
    descriptionZh: "请在规定时间内完成。",
    descriptionEn: "Finish within time limit.",
    dueAt: "2026-12-30T12:00:00.000Z",
    status: "published",
    maxScore: 100,
    assignmentType: "quiz",
    questions: [],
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
    timeLimitMinutes: 1,
    startedAt: "2026-12-27T10:00:00.000Z",
    serverNow: "2026-12-27T10:00:55.000Z",
    ...overrides,
  };
}

function makeWorkspace(assignments: StudentAssignmentDetail[]): WorkspaceDashboardResponse {
  return {
    currentUser: {
      id: "stu-73b",
      displayName: "林同学",
      displayNameEn: "Lin",
      role: "student",
      schoolId: "sch-1",
      classId: "cls-1",
      className: "高一(2)班",
      classNameEn: "Grade 10 Class 2",
    },
    assignments,
    announcements: [],
  } as unknown as WorkspaceDashboardResponse;
}

function ExamLockObserver({ registerFalseViewPatch = false }: { registerFalseViewPatch?: boolean }) {
  const locked = useGlobalAssistantExamLocked();
  useRegisterAssistantContext(
    registerFalseViewPatch ? { isExamLocked: false } : null,
    "view",
  );
  return createElement("span", {
    "data-testid": "exam-lock-observer",
    "data-locked": String(locked),
  });
}

describe("学生端工作台（StudentWorkbench）5 大核心场景与统一右侧全局助手架构", () => {
  it("App.tsx 与 StudentWorkbench.tsx 对齐 5 个学生端顶层导航入口（裁撤独立 tutor）与语义标识", () => {
    const appSrc = readClient("App.tsx");
    const wbSrc = readClient("features/workspaces/StudentWorkbench.tsx");

    const expectedTabs = ["overview", "assignments", "mistakes", "textbooks", "schedule"];
    for (const tab of expectedTabs) {
      expect(appSrc, `App.tsx 学生导航缺少入口: ${tab}`).toContain(`id: "${tab}"`);
    }

    expect(wbSrc).toContain('data-testid="student-workbench"');
    expect(wbSrc).toContain("StudentOverviewView");
    expect(wbSrc).toContain("StudentAssignmentsView");
    expect(wbSrc).toContain("StudentMistakesView");
    expect(wbSrc).not.toContain("StudentTutorView");
    expect(wbSrc).not.toContain("StudentTutorDrawer");
    expect(wbSrc).toContain("StudentTextbooksView");
    expect(wbSrc).toContain("StudentScheduleNoticesView");
  });

  it("各子视图具备语义 data-student-view 标记，且教材阅读器保留 .pdf-page-surface 纯白纸面", () => {
    const viewFiles: Array<[string, string]> = [
      ["features/student/StudentOverviewView.tsx", 'data-student-view="overview"'],
      ["features/student/StudentAssignmentsView.tsx", 'data-student-view="assignments"'],
      ["features/student/StudentMistakesView.tsx", 'data-student-view="mistakes"'],
      ["features/student/StudentKnowledgeGraphView.tsx", 'data-student-view="knowledge-graph"'],
      ["features/student/StudentTextbooksView.tsx", 'data-student-view="textbooks"'],
      ["features/student/StudentScheduleNoticesView.tsx", 'data-student-view="schedule"'],
    ];

    for (const [file, marker] of viewFiles) {
      const src = readClient(file);
      expect(src, `${file} 缺少语义标记 ${marker}`).toContain(marker);
    }

    const textbooksSrc = readClient("features/student/StudentTextbooksView.tsx");
    expect(textbooksSrc).toContain("pdf-page-surface");
    expect(textbooksSrc).toContain('data-student-view="textbook-reader"');
  });

  it("学生端学习视图零残留 InlineContextualAgentBar，统一接入全局个人助手苏格拉底模式上下文与考试锁定", () => {
    const studentViews = [
      "features/student/StudentOverviewView.tsx",
      "features/student/StudentAssignmentsView.tsx",
      "features/student/StudentMistakesView.tsx",
      "features/student/StudentKnowledgeGraphView.tsx",
      "features/student/StudentTextbooksView.tsx",
      "features/student/StudentScheduleNoticesView.tsx",
    ];
    for (const file of studentViews) {
      const src = readClient(file);
      expect(src, `${file} 不应残留 InlineContextualAgentBar`).not.toContain("<InlineContextualAgentBar");
      expect(src, `${file} 不应残留 data-inline-contextual-ai`).not.toContain("data-inline-contextual-ai");
    }

    const wbSrc = readClient("features/workspaces/StudentWorkbench.tsx");
    expect(wbSrc).toContain("useRegisterAssistantContext");
    expect(wbSrc).toContain("handleStudentAgentCardAction");
    expect(wbSrc).toContain('mode: "socratic"');
    expect(wbSrc).not.toContain("<StudentTutorView");
    expect(wbSrc).not.toContain("StudentTutorDrawer");

    const assignmentsSrc = readClient("features/student/StudentAssignmentsView.tsx");
    expect(assignmentsSrc).toContain("useRegisterAssistantContext");
    expect(assignmentsSrc).toContain("isExamLocked");

    const sharedSrc = readClient("features/student/shared.tsx");
    expect(sharedSrc).toContain("useRoleSandboxWriteGuard");
    expect(sharedSrc).toContain("guardWrite");

    const primitivesSrc = readClient("features/shared/workbench-primitives.tsx");
    expect(primitivesSrc).toContain("useIsSandbox");
    expect(primitivesSrc).toContain("只读体验模式");
    expect(primitivesSrc).toContain("guardWrite");

    // Wave 73B：工作台级跨页签考试锁真源 + GlobalAssistantContext 或合并 + 教材原位解析门禁
    expect(wbSrc).toContain("collectActiveTimedQuizzes");
    expect(wbSrc).toContain("deriveClockOffsetFromAssignments");
    expect(wbSrc).toContain("isExamLocked: examLocked");
    expect(wbSrc).not.toContain('if (activeTab !== "assignments" && examLocked)');

    const ctxSrc = readClient("features/agent/GlobalAssistantContext.tsx");
    expect(ctxSrc).toContain("Boolean(workbenchPatch?.isExamLocked || viewPatch?.isExamLocked)");

    const textbookCardSrc = readClient("features/student/TextbookInlineAnalysisCard.tsx");
    expect(textbookCardSrc).toContain("useGlobalAssistantExamLocked");
    expect(textbookCardSrc).toContain("textbook-inline-exam-lock-notice");
  });
});

describe("Wave 73B：工作台级跨页签考试锁、上下文防覆盖与教材原位解析门禁", () => {
  let miniDoc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origActFlag = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockOpenGlobalAssistant.mockReset();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    miniDoc = new MiniDocument();
    container = miniDoc.createElement("div");
    miniDoc.body.appendChild(container);
    const mockWindow = {
      document: miniDoc,
      navigator: { userAgent: "node-vitest" },
      HTMLIFrameElement: class {},
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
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
    miniDoc.defaultView = mockWindow;
    const g = globalThis as unknown as Record<string, unknown>;
    g.window = mockWindow;
    g.document = miniDoc;
    g.Node = MiniNode;
    g.Element = MiniElement;
    g.HTMLElement = MiniElement;
    g.HTMLIFrameElement = mockWindow.HTMLIFrameElement;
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
    if (origWindow === undefined) {
      delete g.window;
    } else {
      g.window = origWindow;
    }
    if (origDocument === undefined) {
      delete g.document;
    } else {
      g.document = origDocument;
    }
    delete g.Node;
    delete g.Element;
    delete g.HTMLElement;
    delete g.HTMLIFrameElement;
    g.IS_REACT_ACT_ENVIRONMENT = origActFlag;
  });

  it("活跃限时测验期间切换至教材/错题/导学页签时，工作台徽章、全局上下文与教材原位解析均保持锁定，且倒计时归零后自动解锁", async () => {
    const nowMs = Date.UTC(2026, 11, 27, 10, 0, 55);
    vi.setSystemTime(nowMs);

    const activeQuiz = makeTimedQuizAssignment({
      startedAt: new Date(nowMs - 55_000).toISOString(),
      serverNow: new Date(nowMs).toISOString(),
      timeLimitMinutes: 1,
    });
    const workspace = makeWorkspace([activeQuiz]);
    mockFetchStudentHub.mockResolvedValue({
      assignments: [activeQuiz],
      announcements: [],
      enrolledClasses: [{ id: "cls-1", className: "高一(2)班", classNameEn: "Grade 10 Class 2" }],
      timetable: [],
    } as unknown as StudentHubResponse);

    const renderWorkbench = async (activeTab: string, registerFalseViewPatch = false) => {
      await act(async () => {
        root?.render(
          createElement(GlobalAssistantProvider, {
            role: "student",
            activeTab,
            sectionLabel: activeTab,
            userId: "stu-73b",
            locale: "zh-CN",
            children: [
              createElement(StudentWorkbench, {
                key: "wb",
                workspace,
                activeTab,
                onSelectTab: () => {},
              }),
              createElement(ExamLockObserver, { key: "obs", registerFalseViewPatch }),
              createElement(TextbookInlineAnalysisCard, {
                key: "card",
                textbookId: "tb-1",
                textbookTitle: "高中数学必修一",
                subject: "数学",
                currentPage: 12,
                selectedExcerpt: "二次函数顶点式",
                pageContent: "二次函数 y=a(x-h)^2+k 的对称轴为 x=h。",
              }),
            ],
          }),
        );
        await Promise.resolve();
      });
    };

    // 1. 作业页签进入锁态
    await renderWorkbench("assignments", false);
    expect(container.textContent).toContain("测验防作弊锁已开启");
    expect(container.findByTestId("exam-lock-observer")?.getAttribute("data-locked")).toBe("true");

    // 2. 切换至教材页签（并模拟子视图显式注册 isExamLocked: false）：工作台级锁态不可被覆盖
    await renderWorkbench("textbooks", true);
    expect(container.textContent).toContain("测验防作弊锁已开启");
    expect(container.findByTestId("exam-lock-observer")?.getAttribute("data-locked")).toBe("true");

    // 教材原位解析浮卡展示锁定提示、禁用 AI 按钮且点击不触发 streamAIStructuredDraft
    expect(container.findByTestId("textbook-inline-exam-lock-notice")).not.toBeNull();
    const conceptBtn = container.findByTestId("textbook-action-concept");
    const examBtn = container.findByTestId("textbook-action-exam");
    const handoffBtn = container.findByTestId("textbook-handoff-global-assistant-btn");
    expect(conceptBtn?.disabled).toBe(true);
    expect(examBtn?.disabled).toBe(true);
    expect(handoffBtn?.disabled).toBe(true);
    conceptBtn?.click();
    examBtn?.click();
    expect(mockStreamAIStructuredDraft).not.toHaveBeenCalled();

    // 3. 切换至错题页与旧 tutor 路由回退：锁态持续透传且不渲染独立 tutor 视图
    await renderWorkbench("mistakes", true);
    expect(container.findByTestId("mock-mistakes-view")?.getAttribute("data-exam-locked")).toBe("true");
    expect(container.findByTestId("exam-lock-observer")?.getAttribute("data-locked")).toBe("true");

    await renderWorkbench("tutor", true);
    expect(container.findByTestId("mock-overview-view")).not.toBeNull();
    expect(container.findByTestId("exam-lock-observer")?.getAttribute("data-locked")).toBe("true");

    // 4. 倒计时自然归零（推进 6 秒）：工作台自动解除锁定，教材原位解析按钮恢复可用
    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });
    expect(container.textContent).not.toContain("测验防作弊锁已开启");
    expect(container.findByTestId("exam-lock-observer")?.getAttribute("data-locked")).toBe("false");
    expect(container.findByTestId("textbook-inline-exam-lock-notice")).toBeNull();
    expect(container.findByTestId("textbook-action-concept")?.disabled).toBe(false);
    expect(container.findByTestId("textbook-action-exam")?.disabled).toBe(false);
    expect(container.findByTestId("textbook-handoff-global-assistant-btn")?.disabled).toBe(false);
  });

  it("教材原位解析进行中进入考试锁态时自动中止在途流式请求，交卷刷新后自动解锁", async () => {
    const nowMs = Date.UTC(2026, 11, 27, 10, 0, 0);
    vi.setSystemTime(nowMs);

    let capturedSignal: AbortSignal | undefined;
    mockStreamAIStructuredDraft.mockImplementation(
      (_payload: unknown, opts?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          capturedSignal = opts?.signal;
          opts?.signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    );

    const pendingHomework = makeTimedQuizAssignment({
      id: "asg-hw-1",
      assignmentType: "homework",
      timeLimitMinutes: null,
      startedAt: null,
    });
    const activeQuiz = makeTimedQuizAssignment({
      id: "asg-quiz-2",
      startedAt: new Date(nowMs - 10_000).toISOString(),
      serverNow: new Date(nowMs).toISOString(),
      timeLimitMinutes: 10,
    });
    const submittedQuiz = makeTimedQuizAssignment({
      id: "asg-quiz-2",
      startedAt: new Date(nowMs - 10_000).toISOString(),
      serverNow: new Date(nowMs).toISOString(),
      timeLimitMinutes: 10,
      submissionStatus: "submitted",
      submittedAt: new Date(nowMs).toISOString(),
    });

    const renderWithAssignments = async (assignments: StudentAssignmentDetail[], triggerRefresh = false) => {
      mockFetchStudentHub.mockResolvedValue({
        assignments,
        announcements: [],
        enrolledClasses: [{ id: "cls-1", className: "高一(2)班", classNameEn: "Grade 10 Class 2" }],
        timetable: [],
      } as unknown as StudentHubResponse);

      await act(async () => {
        if (triggerRefresh && refreshHubRef.current) {
          refreshHubRef.current();
          await Promise.resolve();
          await Promise.resolve();
          return;
        }
        root?.render(
          createElement(GlobalAssistantProvider, {
            role: "student",
            activeTab: "mistakes",
            sectionLabel: "错题与学情",
            userId: "stu-73b",
            locale: "zh-CN",
            children: [
              createElement(StudentWorkbench, {
                key: "wb",
                workspace: makeWorkspace(assignments),
                activeTab: "mistakes",
                onSelectTab: () => {},
              }),
              createElement(ExamLockObserver, { key: "obs" }),
              createElement(TextbookInlineAnalysisCard, {
                key: "card",
                textbookId: "tb-1",
                textbookTitle: "高中数学必修一",
                subject: "数学",
                currentPage: 12,
                selectedExcerpt: "二次函数顶点式",
                pageContent: "二次函数 y=a(x-h)^2+k 的对称轴为 x=h。",
              }),
            ],
          }),
        );
        await Promise.resolve();
        await Promise.resolve();
      });
    };

    // 1. 未锁定时触发教材原位流式解析
    await renderWithAssignments([pendingHomework]);
    expect(container.findByTestId("exam-lock-observer")?.getAttribute("data-locked")).toBe("false");
    const conceptBtn = container.findByTestId("textbook-action-concept");
    expect(conceptBtn?.disabled).toBe(false);

    await act(async () => {
      conceptBtn?.click();
      await Promise.resolve();
    });
    expect(mockStreamAIStructuredDraft).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);

    // 2. 刷新工作台数据后检测到进行中的限时测验：自动中止在途流式请求并进入锁态
    await renderWithAssignments([activeQuiz], true);
    expect(container.findByTestId("exam-lock-observer")?.getAttribute("data-locked")).toBe("true");
    expect(capturedSignal?.aborted).toBe(true);
    expect(container.findByTestId("textbook-action-concept")?.disabled).toBe(true);

    // 3. 测验提交完成后刷新工作台（submissionStatus === "submitted"）：自动解除锁定
    await renderWithAssignments([submittedQuiz], true);
    expect(container.findByTestId("exam-lock-observer")?.getAttribute("data-locked")).toBe("false");
    expect(container.findByTestId("textbook-action-concept")?.disabled).toBe(false);
  });
});
