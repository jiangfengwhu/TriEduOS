import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mockSetViewContext, mockOpenWithPrompt, mockSetWorkbenchContext } = vi.hoisted(() => ({
  mockSetViewContext: vi.fn(),
  mockOpenWithPrompt: vi.fn(),
  mockSetWorkbenchContext: vi.fn(),
}));

vi.mock("@/features/agent/GlobalAssistantContext", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../src/client/features/agent/GlobalAssistantContext")
  >();
  return {
    ...actual,
    useGlobalAssistantActions: () => ({
      open: vi.fn(),
      close: vi.fn(),
      toggle: vi.fn(),
      openWithPrompt: mockOpenWithPrompt,
      clearPendingPrompt: vi.fn(),
      setWorkbenchContext: mockSetWorkbenchContext,
      setViewContext: mockSetViewContext,
      triggerRefresh: vi.fn(),
      markCompletedRunsRead: vi.fn(),
    }),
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

import { I18nProvider, detectInitialLocale } from "../src/client/i18n/context";
import { SandboxProvider } from "../src/client/context/SandboxContext";
import { ParentOverviewView } from "../src/client/features/parent/ParentOverviewView";
import { ParentTimetableNoticesView } from "../src/client/features/parent/ParentTimetableNoticesView";
import { ParentWeeklyReportView } from "../src/client/features/parent/ParentWeeklyReportView";
import {
  ALL_CHILDREN_TAB_VALUE,
  ParentWorkbench,
} from "../src/client/features/workspaces/ParentWorkbench";
import { buildParentDynamicQuickPrompts } from "../src/client/lib/parent-hub";
import type { ParentWeeklyReportWithChecklist } from "../src/client/api";
import type {
  LinkedChildSummary,
  ParentChildHubResponse,
  WorkspaceDashboardResponse,
} from "../src/shared/types";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

function makeChild(overrides?: Partial<LinkedChildSummary>): LinkedChildSummary {
  return {
    studentId: "stu-1",
    displayName: "张宇涵",
    displayNameEn: "Yuhan Zhang",
    relationship: "mother",
    className: "初一(2)班",
    classNameEn: "Grade 7 Class 2",
    attendanceRate: 96,
    completedAssignments: 4,
    totalAssignments: 6,
    averageScore: 91,
    ...overrides,
  };
}

function makeHub(overrides?: Partial<ParentChildHubResponse>): ParentChildHubResponse {
  return {
    child: makeChild(),
    enrolledClasses: [],
    todayDateKey: "2026-12-23",
    assignmentSummary: {
      total: 4,
      completed: 1,
      graded: 1,
      pending: 2,
      averageScore: 92,
    },
    attendanceSummary: {
      total: 10,
      present: 9,
      late: 1,
      absent: 0,
      excused: 0,
      rate: 90,
    },
    mistakesSummary: {
      total: 5,
      mastered: 3,
      reviewing: 1,
      unmastered: 1,
      masteryRate: 60,
      bySubject: [],
    },
    assignments: [
      {
        id: "asg-overdue",
        classId: "cls-1",
        className: "初一(2)班",
        classNameEn: "Grade 7 Class 2",
        courseId: "crs-math",
        courseNameZh: "数学",
        courseNameEn: "Math",
        titleZh: "一元一次方程专项练习",
        titleEn: "Linear Equations Practice",
        assignmentType: "homework",
        status: "published",
        dueAt: "2026-12-20T18:00:00Z",
        maxScore: 100,
        submissionStatus: "pending",
        score: null,
        aiSuggestedScore: null,
        aiFeedback: null,
        feedback: "",
        submittedAt: null,
        gradedAt: null,
      },
      {
        id: "asg-returned",
        classId: "cls-1",
        className: "初一(2)班",
        classNameEn: "Grade 7 Class 2",
        courseId: "crs-cn",
        courseNameZh: "语文",
        courseNameEn: "Chinese",
        titleZh: "古诗词赏析订正",
        titleEn: "Poetry Revision",
        assignmentType: "homework",
        status: "published",
        dueAt: "2026-12-24T18:00:00Z",
        maxScore: 100,
        submissionStatus: "returned",
        score: 78,
        aiSuggestedScore: 78,
        aiFeedback: null,
        feedback: "请补充第二段意象赏析",
        submittedAt: "2026-12-22T12:00:00Z",
        gradedAt: "2026-12-22T15:00:00Z",
      },
      {
        id: "asg-done",
        classId: "cls-1",
        className: "初一(2)班",
        classNameEn: "Grade 7 Class 2",
        courseId: "crs-en",
        courseNameZh: "英语",
        courseNameEn: "English",
        titleZh: "Unit 5 词汇听写",
        titleEn: "Unit 5 Dictation",
        assignmentType: "homework",
        status: "published",
        dueAt: "2026-12-22T18:00:00Z",
        maxScore: 100,
        submissionStatus: "graded",
        score: 95,
        aiSuggestedScore: 95,
        aiFeedback: null,
        feedback: "发音清晰，拼写工整",
        submittedAt: "2026-12-22T10:00:00Z",
        gradedAt: "2026-12-22T14:00:00Z",
      },
    ],
    attendanceRecords: [
      {
        id: "att-1",
        studentId: "stu-1",
        studentName: "张宇涵",
        studentNameEn: "Yuhan Zhang",
        classId: "cls-1",
        recordDate: "2026-12-23",
        status: "late",
        noteZh: "早自习迟到 5 分钟",
        noteEn: "5 minutes late",
      },
    ],
    timetable: [
      {
        id: "slot-1",
        classId: "cls-1",
        className: "初一(2)班",
        classNameEn: "Grade 7 Class 2",
        teacherUserId: "t-1",
        teacherName: "王老师",
        dayOfWeek: "Wed",
        periodLabel: "第 1 节",
        startTime: "08:00",
        endTime: "08:45",
        subject: "数学",
        room: "教学楼 201",
        note: "",
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      },
      {
        id: "slot-2",
        classId: "cls-1",
        className: "初一(2)班",
        classNameEn: "Grade 7 Class 2",
        teacherUserId: "t-2",
        teacherName: "李老师",
        dayOfWeek: "Wed",
        periodLabel: "第 7 节",
        startTime: "16:30",
        endTime: "17:15",
        subject: "物理实验",
        room: "Lab-302",
        note: "",
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      },
      {
        id: "slot-3",
        classId: "cls-1",
        className: "初一(2)班",
        classNameEn: "Grade 7 Class 2",
        teacherUserId: "t-3",
        teacherName: "赵老师",
        dayOfWeek: "Wed",
        periodLabel: "第 8 节",
        startTime: "17:25",
        endTime: "18:10",
        subject: "社团活动",
        room: "操场",
        note: "",
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      },
    ],
    timetableOverrides: [
      {
        id: "ovr-1",
        schoolId: "sch-1",
        classId: "cls-1",
        baseSlotId: "slot-3",
        overrideDate: "2026-12-23",
        overrideType: "cancelled",
        teacherUserId: "t-3",
        teacherName: "赵老师",
        periodLabel: "第 8 节",
        startTime: "17:25",
        endTime: "18:10",
        subject: "社团活动",
        room: "操场",
        reason: "雨天取消",
        createdBy: "t-3",
        createdAt: "2026-12-22T00:00:00Z",
        updatedAt: "2026-12-22T00:00:00Z",
      },
    ],
    announcements: [
      {
        id: "ann-1",
        classId: "cls-1",
        audience: "all",
        priority: "normal",
        authorId: "t-1",
        authorName: "王老师",
        authorNameEn: "Teacher Wang",
        titleZh: "本周五家长开放日提醒",
        titleEn: "Open Day",
        bodyZh: "请家长于周五下午 14:00 到校参加开放日。",
        bodyEn: "Open day",
        isPinned: true,
        publishedAt: "2026-12-23T08:00:00Z",
        acknowledgedByMe: false,
      },
    ],
    classroomHighlights: {
      weeklyPraiseCount: 2,
      todayPraiseCount: 1,
      totalFlowerCount: 4,
      items: [],
    },
    timeline: [],
    ...overrides,
  };
}

describe("Wave 73A: 家长端周报首屏瘦身、中文化回退、响应式容器与今日伴学一屏看", () => {
  beforeEach(() => {
    mockSetViewContext.mockReset();
    mockOpenWithPrompt.mockReset();
    mockSetWorkbenchContext.mockReset();
  });

  afterEach(() => {
    const g = globalThis as unknown as Record<string, unknown>;
    delete g.window;
  });

  it("detectInitialLocale 在非中文浏览器且 localStorage 为空时默认回退 zh-CN，仅显式存储 en 时返回 en", () => {
    const store = new Map<string, string>();
    const g = globalThis as unknown as Record<string, unknown>;
    g.window = {
      navigator: { language: "en-US" },
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, val: string) => store.set(key, val),
      },
    };

    expect(detectInitialLocale()).toBe("zh-CN");

    store.set("trieduos.locale", "en");
    expect(detectInitialLocale()).toBe("en");

    store.set("trieduos.locale", "zh-CN");
    expect(detectInitialLocale()).toBe("zh-CN");
  });

  it("buildParentDynamicQuickPrompts 按当前页签与实时学情生成 3 条中文伴学推荐词", () => {
    const child = makeChild();
    const hub = makeHub();
    const now = new Date("2026-12-23T12:00:00Z");

    const overviewPrompts = buildParentDynamicQuickPrompts({
      activeChild: child,
      tab: "overview",
      hub,
      now,
    });
    expect(overviewPrompts).toHaveLength(3);
    expect(overviewPrompts[0]).toContain("一元一次方程专项练习");
    expect(overviewPrompts[1]).toContain("考勤异常");
    expect(overviewPrompts[2]).toContain("2 次老师表扬");

    const reportPrompts = buildParentDynamicQuickPrompts({
      activeChild: child,
      tab: "weekly-report",
      hub,
      now,
    });
    expect(reportPrompts).toHaveLength(3);
    expect(reportPrompts[0]).toContain("张宇涵");
    expect(reportPrompts[1]).toContain("待巩固错题");

    const timetablePrompts = buildParentDynamicQuickPrompts({
      activeChild: child,
      tab: "timetable",
      hub,
      now,
    });
    expect(timetablePrompts).toHaveLength(3);
    expect(timetablePrompts[0]).toContain("考勤异常");
    expect(timetablePrompts[2]).toContain("1 条待回执通知");

    const messagesPrompts = buildParentDynamicQuickPrompts({
      activeChild: child,
      tab: "messages",
      hub,
      now,
    });
    expect(messagesPrompts).toHaveLength(3);
    expect(messagesPrompts[0]).toContain("一元一次方程专项练习");

    // hub 未加载时的稳定降级推荐词
    const loadingPrompts = buildParentDynamicQuickPrompts({
      activeChild: child,
      tab: "overview",
      hub: null,
      now,
    });
    expect(loadingPrompts).toHaveLength(3);
    expect(loadingPrompts.every((p) => p.includes("张宇涵"))).toBe(true);

    // 全部孩子聚合视角（activeChild = null）
    const allChildrenPrompts = buildParentDynamicQuickPrompts({
      activeChild: null,
      tab: "overview",
      hub: null,
      now,
    });
    expect(allChildrenPrompts).toHaveLength(3);
    expect(allChildrenPrompts[0]).toContain("几位孩子");
  });

  it("ParentOverviewView 渲染今日伴学一屏看（含放学时间、停课过滤、补办请假与错题快捷按钮）与三组作业伴学清单", () => {
    const child = makeChild();
    const hub = makeHub();
    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentOverviewView, {
            workspace: null,
            activeChild: child,
            hub,
            onNavigateTab: () => {},
          }),
        }),
      }),
    );

    // 容器查询与防折断（不再渲染重复的顶部三张 KPI 卡片）
    expect(html).toContain("@container");
    expect(html).toContain("@[760px]:grid-cols-12");
    expect(html).toContain("whitespace-nowrap");
    expect(html).not.toContain('data-testid="parent-overview-kpi-grid"');

    // 今日伴学一屏看：预计放学时间已排除取消的 18:10 社团课，显示 17:15
    expect(html).toContain('data-testid="parent-today-companion-section"');
    expect(html).toContain("预计放学 17:15");
    expect(html).toContain("今日迟到提醒");
    expect(html).toContain('data-testid="parent-today-attendance-leave-btn"');
    expect(html).toContain("补办请假");
    expect(html).toContain('data-testid="parent-print-mistakes-worksheet-btn"');
    expect(html).toContain('data-testid="parent-backfill-worksheet-btn"');
    expect(html).toContain("停课");

    // 作业伴学清单：三组分区与学科筛选
    expect(html).toContain('data-testid="parent-homework-subject-filters"');
    expect(html).toContain('data-testid="parent-homework-group-pending"');
    expect(html).toContain('data-testid="parent-homework-group-returned"');
    expect(html).toContain('data-testid="parent-homework-group-completed"');
    expect(html).toContain("一元一次方程专项练习");
    expect(html).toContain("古诗词赏析订正");
    expect(html).toContain("AI 伴学辅导");
  });

  it("ParentOverviewView 点击单条作业「AI 伴学辅导」同时注入 student 与 assignment 双实体，切换子女或卸载时彻底清理", async () => {
    const domNodes: Array<{
      attrs: Map<string, string>;
      props?: Record<string, unknown>;
    }> = [];
    void domNodes;

    // 使用最小化 DOM 验证交互回调
    class MiniNode {
      nodeType: number;
      parentNode: MiniNode | null = null;
      childNodes: MiniNode[] = [];
      ownerDocument: MiniDocument;
      constructor(nodeType: number, ownerDocument: MiniDocument) {
        this.nodeType = nodeType;
        this.ownerDocument = ownerDocument;
      }
      get firstChild() {
        return this.childNodes[0] ?? null;
      }
      get nextSibling(): MiniNode | null {
        if (!this.parentNode) return null;
        const idx = this.parentNode.childNodes.indexOf(this);
        return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
          ? this.parentNode.childNodes[idx + 1]
          : null;
      }
      appendChild(child: MiniNode) {
        if (child.parentNode) child.parentNode.removeChild(child);
        child.parentNode = this;
        this.childNodes.push(child);
        return child;
      }
      insertBefore(newNode: MiniNode, refNode: MiniNode | null) {
        if (!refNode) return this.appendChild(newNode);
        if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
        const idx = this.childNodes.indexOf(refNode);
        newNode.parentNode = this;
        if (idx === -1) this.childNodes.push(newNode);
        else this.childNodes.splice(idx, 0, newNode);
        return newNode;
      }
      removeChild(child: MiniNode) {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) {
          this.childNodes.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      }
    }
    class MiniText extends MiniNode {
      private _t: string;
      constructor(t: string, doc: MiniDocument) {
        super(3, doc);
        this._t = t;
      }
      get nodeValue() {
        return this._t;
      }
      set nodeValue(v: string) {
        this._t = String(v ?? "");
      }
      get textContent() {
        return this._t;
      }
      set textContent(v: string) {
        this._t = String(v ?? "");
      }
    }
    class MiniElement extends MiniNode {
      tagName: string;
      nodeName: string;
      namespaceURI: string;
      attributes = new Map<string, string>();
      style: Record<string, unknown> = {
        setProperty(k: string, v: string) {
          (this as Record<string, unknown>)[k] = v;
        },
        removeProperty(k: string) {
          delete (this as Record<string, unknown>)[k];
        },
      };
      constructor(tag: string, doc: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
        super(1, doc);
        this.tagName = tag.toUpperCase();
        this.nodeName = this.tagName;
        this.namespaceURI = ns;
      }
      setAttribute(k: string, v: string) {
        this.attributes.set(k, String(v));
      }
      getAttribute(k: string) {
        return this.attributes.get(k) ?? null;
      }
      removeAttribute(k: string) {
        this.attributes.delete(k);
      }
      addEventListener() {}
      removeEventListener() {}
      querySelector() {
        return null;
      }
      querySelectorAll() {
        return [];
      }
      getBoundingClientRect() {
        return { width: 200, height: 40, top: 0, left: 0, right: 200, bottom: 40, x: 0, y: 0 };
      }
      closest() {
        return null;
      }
      contains() {
        return false;
      }
      findByAttr(attr: string, val: string): MiniElement | null {
        if (this.getAttribute(attr) === val) return this;
        for (const c of this.childNodes) {
          if (c instanceof MiniElement) {
            const found = c.findByAttr(attr, val);
            if (found) return found;
          }
        }
        return null;
      }
    }
    class MiniDocument {
      nodeType = 9;
      documentElement: MiniElement;
      body: MiniElement;
      head: MiniElement;
      defaultView: unknown;
      constructor() {
        this.documentElement = new MiniElement("html", this);
        this.head = new MiniElement("head", this);
        this.body = new MiniElement("body", this);
        this.documentElement.appendChild(this.head);
        this.documentElement.appendChild(this.body);
      }
      createElement(tag: string) {
        return new MiniElement(tag, this);
      }
      createElementNS(ns: string, tag: string) {
        return new MiniElement(tag, this, ns);
      }
      createTextNode(t: string) {
        return new MiniText(t, this);
      }
      createComment() {
        return new MiniNode(8, this);
      }
      querySelector() {
        return null;
      }
      querySelectorAll() {
        return [];
      }
      getElementById() {
        return null;
      }
      addEventListener() {}
      removeEventListener() {}
    }

    const doc = new MiniDocument();
    const store = new Map<string, string>();
    const win = {
      document: doc,
      navigator: { language: "zh-CN", userAgent: "vitest" },
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
      },
      HTMLIFrameElement: class {},
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    doc.defaultView = win;

    const g = globalThis as unknown as Record<string, unknown>;
    g.window = win;
    g.document = doc;
    g.Node = MiniNode;
    g.Element = MiniElement;
    g.HTMLElement = MiniElement;
    g.HTMLIFrameElement = class {};
    g.getComputedStyle = () => ({
      display: "block",
      direction: "ltr",
      getPropertyValue: () => "",
    });
    g.IS_REACT_ACT_ENVIRONMENT = true;

    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const root: Root = createRoot(container as unknown as Element);

    try {
      const child1 = makeChild({ studentId: "stu-1", displayName: "张宇涵" });
      const hub1 = makeHub({ child: child1 });

      await act(async () => {
        root.render(
          createElement(I18nProvider, {
            initialLocale: "zh-CN",
            children: createElement(SandboxProvider, {
              isSandbox: false,
              onUpgradeToAuth: () => {},
              children: createElement(ParentOverviewView, {
                workspace: null,
                activeChild: child1,
                hub: hub1,
                onNavigateTab: () => {},
              }),
            }),
          }),
        );
      });

      const tutorBtn = container.findByAttr("data-testid", "parent-homework-ai-tutor-asg-overdue");
      expect(tutorBtn).not.toBeNull();
      const reactPropsKey = Object.keys(tutorBtn as unknown as Record<string, unknown>).find((k) =>
        k.startsWith("__reactProps$"),
      );
      const onClick = reactPropsKey
        ? ((tutorBtn as unknown as Record<string, { onClick?: () => void }>)[reactPropsKey]
            ?.onClick)
        : undefined;

      mockSetViewContext.mockClear();
      await act(async () => {
        onClick?.();
      });

      expect(mockSetViewContext).toHaveBeenCalledTimes(1);
      const injectedPatch = mockSetViewContext.mock.calls[0][0];
      expect(injectedPatch.entities).toHaveLength(2);
      expect(injectedPatch.entities[0]).toMatchObject({
        type: "student",
        id: "stu-1",
        label: "张宇涵",
      });
      expect(injectedPatch.entities[1]).toMatchObject({
        type: "assignment",
        id: "asg-overdue",
        label: "一元一次方程专项练习",
      });
      expect(mockOpenWithPrompt).toHaveBeenCalledTimes(1);
      expect(mockOpenWithPrompt.mock.calls[0][0]).toContain("一元一次方程专项练习");
      expect(mockOpenWithPrompt.mock.calls[0][1]).toEqual({ autoSend: false });

      // 切换子女时清理 viewContext
      mockSetViewContext.mockClear();
      const child2 = makeChild({ studentId: "stu-2", displayName: "张明轩" });
      await act(async () => {
        root.render(
          createElement(I18nProvider, {
            initialLocale: "zh-CN",
            children: createElement(SandboxProvider, {
              isSandbox: false,
              onUpgradeToAuth: () => {},
              children: createElement(ParentOverviewView, {
                workspace: null,
                activeChild: child2,
                hub: null,
                onNavigateTab: () => {},
              }),
            }),
          }),
        );
      });
      expect(mockSetViewContext).toHaveBeenCalledWith(null);
    } finally {
      await act(async () => {
        root.unmount();
      });
      delete g.document;
      delete g.Node;
      delete g.Element;
      delete g.HTMLElement;
      delete g.HTMLIFrameElement;
      delete g.getComputedStyle;
      delete g.IS_REACT_ACT_ENVIRONMENT;
    }
  });

  it("ParentWorkbench 在多子女场景渲染「全部孩子」入口且注册动态 AI 快捷推荐词", () => {
    const multiChildWorkspace = {
      role: "parent",
      currentUser: {
        id: "p-1",
        role: "parent",
        displayName: "张妈妈",
        displayNameEn: "Mom Zhang",
        email: "parent@test.local",
      },
      school: { id: "sch-1", name: "三元示范学校", nameEn: "TriEdu" },
      linkedChildren: [
        makeChild({ studentId: "stu-1", displayName: "张宇涵" }),
        makeChild({ studentId: "stu-2", displayName: "张明轩", className: "四年级(1)班" }),
      ],
    } as unknown as WorkspaceDashboardResponse;

    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWorkbench, {
            workspace: multiChildWorkspace,
            activeTab: "overview",
            onSelectTab: () => {},
          }),
        }),
      }),
    );

    expect(ALL_CHILDREN_TAB_VALUE).toBe("__all__");
    expect(html).toContain('data-testid="parent-child-tab-all"');
    expect(html).toContain("全部孩子");
    expect(html).toContain("张宇涵");
    expect(html).toContain("张明轩");

    const wbSrc = readClient("features/workspaces/ParentWorkbench.tsx");
    expect(wbSrc).toContain("buildParentDynamicQuickPrompts");
    expect(wbSrc).not.toContain("quickPrompts: !activeChild ? [...PARENT_COLD_START_QUICK_PROMPTS] : undefined");
  });

  it("ParentWeeklyReportView 渲染 390px 紧凑实用条、统一 ~ 日期防断行、且默认中文", () => {
    const child = makeChild();
    const report = {
      id: "rep-1",
      weekStart: "2026-12-17",
      weekEnd: "2026-12-23",
      title: "张宇涵 本周学情周报",
      summary: "本周出勤稳定，语文与数学作业按时提交。",
      highlights: ["主动举手发言"],
      weakPoints: ["应用题审题速度"],
      studyHabits: ["每日复盘 10 分钟"],
      parentTips: ["多肯定解题思路"],
      metricsSnapshot: {
        attendanceRate: 96,
        presentCount: 5,
        lateCount: 0,
        absentCount: 0,
        excusedCount: 0,
        completedAssignments: 4,
        totalAssignments: 5,
        gradedAssignments: 4,
        averageScore: 92,
        masteredMistakes: 3,
        reviewingMistakes: 1,
        unmasteredMistakes: 1,
        totalMistakes: 5,
      },
      createdAt: "2026-12-23T12:00:00Z",
      checklistState: [],
    } as unknown as ParentWeeklyReportWithChecklist;

    const html = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentWeeklyReportView, {
            activeChild: child,
            reports: [report],
          }),
        }),
      }),
    );

    expect(html).toContain('data-testid="weekly-report-auto-settings-trigger"');
    expect(html).toContain("自动周报：");
    expect(html).toContain('data-testid="weekly-report-generate-btn"');
    expect(html).toContain("生成本周周报");
    expect(html).toContain('data-testid="parent-ai-weekly-draft-btn"');
    expect(html).toContain("微调编辑");
    expect(html).not.toContain('data-testid="parent-mistake-worksheet-card"');
    expect(html).toContain("2026-12-17 ~ 2026-12-23");
    expect(html).not.toContain("2026-12-17 至 2026-12-23");
    expect(html).not.toContain("Automatic Weekly Growth Report");
  });

  it("ParentTimetableNoticesView 教室号不拼接孤立中点且 NotificationInboxDrawer 使用紧凑图标按钮防裁切", () => {
    const child = makeChild();
    const hub = makeHub();
    const ttHtml = renderToStaticMarkup(
      createElement(I18nProvider, {
        initialLocale: "zh-CN",
        children: createElement(SandboxProvider, {
          isSandbox: false,
          onUpgradeToAuth: () => {},
          children: createElement(ParentTimetableNoticesView, {
            activeChild: child,
            hub,
            leaveRequests: [],
          }),
        }),
      }),
    );

    expect(ttHtml).toContain("Lab-302");
    expect(ttHtml).not.toContain("李老师 · Lab-302");

    const drawerSrc = readClient("features/shell/NotificationInboxDrawer.tsx");
    expect(drawerSrc).toContain('size="icon-sm"');
    expect(drawerSrc).toContain("overflow-x-hidden");
  });
});
