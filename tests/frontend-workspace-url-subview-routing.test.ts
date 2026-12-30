import {
  act,
  createElement,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildStandaloneHashSubView,
  buildWorkspaceHashUrl,
  buildWorkspaceUrl,
  isSubViewAllowedForRole,
  normalizeTabForRole,
  parseStandaloneHashSubView,
  parseWorkspaceUrl,
} from "@/lib/url-routing";
import {
  useWorkspaceHasActiveSubView,
  useWorkspaceRouteActionsOptional,
  useWorkspaceRouteOptional,
  useWorkspaceUrlSubView,
  WorkspacePageView,
  WorkspaceRouteProvider,
  type WorkspaceRouteActionsValue,
} from "@/features/shell/WorkspaceRouteContext";

describe("轻量零依赖 URL 子视图路由与四端主工作区二级视图回归测试", () => {
  describe("1. 四端 URL Hash 序列化与深链解析（含实体 ID、子页签与上级子视图）", () => {
    it("教师端主标签页与二级工作区子视图双向序列化与解析", () => {
      const url = buildWorkspaceHashUrl(
        {
          role: "teacher",
          tab: "assignments",
          subview: "assignment-editor",
          entityId: "asg_2026_01",
          subtab: "bank",
        },
        "/",
        "?joinCode=CLASS8A",
      );
      expect(url).toBe(
        "/?joinCode=CLASS8A#/teacher/assignments?subview=assignment-editor&subtab=bank&entityId=asg_2026_01",
      );

      const parsed = parseWorkspaceUrl("/", "?joinCode=CLASS8A", url.slice(url.indexOf("#")));
      expect(parsed.roleHint).toBe("teacher");
      expect(parsed.tab).toBe("assignments");
      expect(parsed.subview).toBe("assignment-editor");
      expect(parsed.subtab).toBe("bank");
      expect(parsed.entityId).toBe("asg_2026_01");
      expect(parsed.joinCode).toBe("CLASS8A");
    });

    it("教师端多级栈式子视图（学生 360° 画像 -> 学期报告单）完整保留 parentSubview", () => {
      const url = buildWorkspaceHashUrl({
        role: "teacher",
        tab: "classes",
        subview: "term-report-card",
        parentSubview: "student-360",
        entityId: "stu_1001",
      });
      expect(url).toBe(
        "/#/teacher/classes?subview=term-report-card&parentSubview=student-360&entityId=stu_1001",
      );
      const parsed = parseWorkspaceUrl("/", "", url.slice(url.indexOf("#")));
      expect(parsed.roleHint).toBe("teacher");
      expect(parsed.tab).toBe("classes");
      expect(parsed.subview).toBe("term-report-card");
      expect(parsed.parentSubview).toBe("student-360");
      expect(parsed.entityId).toBe("stu_1001");
    });

    it("学生端与家长端 URL 路由同步与刷新恢复参数解析", () => {
      const studentUrl = buildWorkspaceHashUrl({
        role: "student",
        tab: "mistakes",
        subview: "preferences",
        subtab: "appearance",
      });
      const parsedStudent = parseWorkspaceUrl("/", "", studentUrl.slice(studentUrl.indexOf("#")));
      expect(parsedStudent.roleHint).toBe("student");
      expect(parsedStudent.tab).toBe("mistakes");
      expect(parsedStudent.subview).toBe("preferences");
      expect(parsedStudent.subtab).toBe("appearance");

      const parentUrl = buildWorkspaceHashUrl({
        role: "parent",
        tab: "weekly-report",
        subview: "ai-automation-hub",
        subtab: "parent-companion",
        childId: "stu_child_99",
      });
      const parsedParent = parseWorkspaceUrl("/", "", parentUrl.slice(parentUrl.indexOf("#")));
      expect(parsedParent.roleHint).toBe("parent");
      expect(parsedParent.tab).toBe("weekly-report");
      expect(parsedParent.subview).toBe("ai-automation-hub");
      expect(parsedParent.subtab).toBe("parent-companion");
      expect(parsedParent.childId).toBe("stu_child_99");
    });

    it("运维独立路径 /ops/observability 保留 pathname 并通过 Hash 承载工单与错误分组子视图", () => {
      const feedbackUrl = buildStandaloneHashSubView(
        { subview: "obs-feedback", entityId: "fb_42" },
        "/ops/observability",
        "",
      );
      expect(feedbackUrl).toBe("/ops/observability#subview=obs-feedback&entityId=fb_42");
      const parsedFeedback = parseStandaloneHashSubView(feedbackUrl.slice(feedbackUrl.indexOf("#")));
      expect(parsedFeedback).toEqual({
        subview: "obs-feedback",
        entityId: "fb_42",
        subtab: undefined,
      });

      const clearedUrl = buildStandaloneHashSubView(null, "/ops/observability", "");
      expect(clearedUrl).toBe("/ops/observability");
      expect(parseStandaloneHashSubView("")).toBeNull();
    });

    it("向后兼容旧 buildWorkspaceUrl 契约且不破坏 /share/... 路径解析", () => {
      expect(buildWorkspaceUrl({ role: "teacher", tab: "assignments" })).toBe("/teacher/assignments");
      expect(buildWorkspaceUrl({ role: "student", tab: "textbooks" })).toBe("/student/textbooks");
      expect(buildWorkspaceUrl({ role: "parent", tab: "messages" })).toBe("/parent/messages");
    });
  });

  describe("2. 四端权限守卫与未授权/失效深链优雅回退", () => {
    it("isSubViewAllowedForRole 严格隔离角色与管理员专属子视图", () => {
      // 教师端教学子视图仅教师/管理员可见
      expect(isSubViewAllowedForRole("teacher", "assignment-editor", "teacher")).toBe(true);
      expect(isSubViewAllowedForRole("teacher", "student-360", "teacher")).toBe(true);
      expect(isSubViewAllowedForRole("teacher", "conference-detail", "teacher")).toBe(true);
      expect(isSubViewAllowedForRole("student", "assignment-editor", "student")).toBe(false);
      expect(isSubViewAllowedForRole("parent", "student-360", "parent")).toBe(false);

      // 运维工单与错误分组详情仅 admin 角色可见
      expect(isSubViewAllowedForRole("teacher", "obs-feedback", "admin")).toBe(true);
      expect(isSubViewAllowedForRole("teacher", "obs-error-group", "admin")).toBe(true);
      expect(isSubViewAllowedForRole("teacher", "obs-feedback", "teacher")).toBe(false);
      expect(isSubViewAllowedForRole("student", "obs-error-group", "student")).toBe(false);

      // 三端通用二级工作区（帮助反馈、偏好设置、AI 自动化中心）放行
      for (const role of ["teacher", "student", "parent"] as const) {
        expect(isSubViewAllowedForRole(role, "help-feedback", role)).toBe(true);
        expect(isSubViewAllowedForRole(role, "preferences", role)).toBe(true);
        expect(isSubViewAllowedForRole(role, "ai-automation-hub", role)).toBe(true);
      }

      // 未知或失效 subview 一律拒绝
      expect(isSubViewAllowedForRole("teacher", "nonexistent-subview", "admin")).toBe(false);
      expect(isSubViewAllowedForRole("student", "", "student")).toBe(false);
    });

    it("无效或跨角色页签均通过 normalizeTabForRole 安全回退至 overview", () => {
      expect(normalizeTabForRole("teacher", "system", { userRole: "teacher" })).toBe("overview");
      expect(normalizeTabForRole("teacher", "system", { userRole: "admin" })).toBe("system");
      expect(normalizeTabForRole("student", "classes", { userRole: "student" })).toBe("overview");
      expect(normalizeTabForRole("parent", "lesson-prep", { userRole: "parent" })).toBe("overview");
      expect(normalizeTabForRole("teacher", "invalid-tab-xyz", { userRole: "teacher" })).toBe(
        "overview",
      );
    });
  });

  describe("3. WorkspacePageView 渲染契约（面包屑返回栏 + workspace-page 标识 + SSR 降级兼容）", () => {
    it("在 WorkspaceRouteProvider 内正确渲染 data-layout-mode=\"workspace-page\"、面包屑与返回按钮", () => {
      const html = renderToStaticMarkup(
        createElement(WorkspaceRouteProvider, {
          role: "teacher",
          userRole: "teacher",
          activeTab: "assignments",
          activeTabLabel: "作业与成绩",
          children: createElement(WorkspacePageView, {
            open: true,
            onClose: () => {},
            subviewId: "assignment-editor",
            testId: "teacher-assignment-unified-drawer",
            breadcrumbLabel: "布置新作业",
            title: "布置新作业",
            description: "支持校本题库与量规资源库联动",
            isDirty: true,
            children: createElement("div", null, "作业编辑主体表单"),
          }),
        }),
      );

      expect(html).toContain('data-testid="teacher-assignment-unified-drawer"');
      expect(html).toContain('data-layout-mode="workspace-page"');
      expect(html).toContain('data-subview-id="assignment-editor"');
      expect(html).toContain('data-testid="workspace-page-breadcrumb"');
      expect(html).toContain('data-testid="workspace-page-back-btn"');
      expect(html).toContain("作业与成绩");
      expect(html).toContain("布置新作业");
      expect(html).toContain("作业编辑主体表单");
    });

    it("在无 WorkspaceRouteProvider 的独立单测环境下仍可降级渲染不报错", () => {
      const html = renderToStaticMarkup(
        createElement(WorkspacePageView, {
          open: true,
          onClose: () => {},
          subviewId: "help-feedback",
          testId: "help-feedback-drawer",
          breadcrumbLabel: "帮助中心与问题反馈",
          title: "帮助中心与问题反馈",
          children: createElement("p", null, "帮助内容"),
        }),
      );

      expect(html).toContain('data-testid="help-feedback-drawer"');
      expect(html).toContain('data-layout-mode="workspace-page"');
      expect(html).toContain("帮助内容");
    });

    it("open=false 时不渲染二级工作区内容", () => {
      const html = renderToStaticMarkup(
        createElement(WorkspacePageView, {
          open: false,
          onClose: () => {},
          subviewId: "student-360",
          testId: "student-profile360-sheet",
          breadcrumbLabel: "360° 学情画像",
          title: "360° 学情画像",
          children: createElement("p", null, "不可见内容"),
        }),
      );
      expect(html).toBe("");
    });
  });

  describe("4. 浏览器前进/后退（popstate）与刷新恢复契约验证", () => {
    it("模拟连续进入多级子视图并后退时，Hash URL 轨迹可被无损回溯与刷新恢复", () => {
      const historyStack: string[] = [];
      const push = (url: string) => historyStack.push(url);
      const back = () => {
        if (historyStack.length > 1) historyStack.pop();
        return historyStack[historyStack.length - 1];
      };

      // 1. 教师进入教学书桌 -> 班级花名册 -> 学生 360° 画像 -> 学期报告单
      push(buildWorkspaceHashUrl({ role: "teacher", tab: "overview" }));
      push(buildWorkspaceHashUrl({ role: "teacher", tab: "classes" }));
      push(
        buildWorkspaceHashUrl({
          role: "teacher",
          tab: "classes",
          subview: "student-360",
          entityId: "stu_8a_01",
        }),
      );
      push(
        buildWorkspaceHashUrl({
          role: "teacher",
          tab: "classes",
          subview: "term-report-card",
          parentSubview: "student-360",
          entityId: "stu_8a_01",
        }),
      );

      // 刷新恢复：当前 URL 直接解析到学期报告单及上级 student-360
      const refreshed = parseWorkspaceUrl(
        "/",
        "",
        historyStack[historyStack.length - 1].slice(historyStack[historyStack.length - 1].indexOf("#")),
      );
      expect(refreshed.roleHint).toBe("teacher");
      expect(refreshed.tab).toBe("classes");
      expect(refreshed.subview).toBe("term-report-card");
      expect(refreshed.parentSubview).toBe("student-360");
      expect(refreshed.entityId).toBe("stu_8a_01");

      // 第 1 次浏览器后退：回到学生 360° 画像
      const afterBack1 = back();
      const parsed1 = parseWorkspaceUrl("/", "", afterBack1.slice(afterBack1.indexOf("#")));
      expect(parsed1.tab).toBe("classes");
      expect(parsed1.subview).toBe("student-360");
      expect(parsed1.entityId).toBe("stu_8a_01");

      // 第 2 次浏览器后退：回到班级花名册列表（不退出应用）
      const afterBack2 = back();
      const parsed2 = parseWorkspaceUrl("/", "", afterBack2.slice(afterBack2.indexOf("#")));
      expect(parsed2.tab).toBe("classes");
      expect(parsed2.subview).toBeUndefined();

      // 第 3 次浏览器后退：回到教学书桌 overview
      const afterBack3 = back();
      const parsed3 = parseWorkspaceUrl("/", "", afterBack3.slice(afterBack3.indexOf("#")));
      expect(parsed3.tab).toBe("overview");
      expect(parsed3.subview).toBeUndefined();
    });

    it("公开分享路径 /share/... 与平台运维路径 /ops/observability 不受 Hash 子视图污染", () => {
      // /ops/observability 进出二级详情时 pathname 始终保持 /ops/observability
      const opsDetailUrl = buildStandaloneHashSubView(
        { subview: "obs-error-group", entityId: "grp_500" },
        "/ops/observability",
        "?scope=system",
      );
      expect(opsDetailUrl.startsWith("/ops/observability?scope=system#")).toBe(true);
      const parsedOps = parseStandaloneHashSubView(opsDetailUrl.slice(opsDetailUrl.indexOf("#")));
      expect(parsedOps?.subview).toBe("obs-error-group");
      expect(parsedOps?.entityId).toBe("grp_500");

      // /share/abc123 不含 role 段，parseWorkspaceUrl 不会误判为业务页签
      const shareParsed = parseWorkspaceUrl("/share/abc123", "", "");
      expect(shareParsed.roleHint).toBeUndefined();
      expect(shareParsed.tab).toBeUndefined();
      expect(shareParsed.subview).toBeUndefined();
    });
  });

  describe("5. 路由上下文拆分、渲染收敛与扇出隔离回归测试", () => {
    type DomListener = (event: Record<string, unknown>) => void;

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
      classList = {
        add: () => {},
        remove: () => {},
        toggle: () => false,
        contains: () => false,
      };
      private listeners = new Map<string, Set<DomListener>>();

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

      removeAttribute(name: string): void {
        this.attributes.delete(name);
      }

      addEventListener(type: string, fn: DomListener): void {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(fn);
      }

      removeEventListener(type: string, fn: DomListener): void {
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

      closest(): MiniElement | null {
        return null;
      }

      contains(other: MiniNode | null): boolean {
        let cur = other;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      }

      getBoundingClientRect() {
        return { width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0 };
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

      createComment(text: string): MiniText {
        const node = new MiniText(text, this);
        node.nodeType = 8;
        return node;
      }

      addEventListener(): void {}
      removeEventListener(): void {}
      querySelector(): MiniElement | null {
        return null;
      }
      querySelectorAll(): MiniElement[] {
        return [];
      }
      getElementById(): MiniElement | null {
        return null;
      }
    }

    const savedGlobals: Record<string, unknown> = {};
    const globalKeys = [
      "window",
      "document",
      "Node",
      "Element",
      "HTMLElement",
      "Document",
      "HTMLIFrameElement",
      "IS_REACT_ACT_ENVIRONMENT",
    ] as const;

    let doc: MiniDocument;
    let container: MiniElement;
    let root: Root | null = null;
    let locationState: { pathname: string; search: string; hash: string };
    let windowListeners: Map<string, Set<DomListener>>;

    function syncLocationFromUrl(url: string) {
      const hashIdx = url.indexOf("#");
      const beforeHash = hashIdx >= 0 ? url.slice(0, hashIdx) : url;
      const hash = hashIdx >= 0 ? url.slice(hashIdx) : "";
      const queryIdx = beforeHash.indexOf("?");
      locationState.pathname = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash || "/";
      locationState.search = queryIdx >= 0 ? beforeHash.slice(queryIdx) : "";
      locationState.hash = hash;
    }

    beforeEach(() => {
      for (const key of globalKeys) {
        savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
      }
      doc = new MiniDocument();
      container = doc.createElement("div");
      doc.body.appendChild(container);
      locationState = { pathname: "/", search: "", hash: "" };
      windowListeners = new Map();

      const FakeIFrame = class {};
      const fakeWindow = {
        document: doc,
        location: locationState,
        Node: MiniNode,
        Element: MiniElement,
        HTMLElement: MiniElement,
        HTMLIFrameElement: FakeIFrame,
        history: {
          pushState: (_data: unknown, _title: string, url?: string | null) => {
            if (typeof url === "string") syncLocationFromUrl(url);
          },
          replaceState: (_data: unknown, _title: string, url?: string | null) => {
            if (typeof url === "string") syncLocationFromUrl(url);
          },
        },
        addEventListener: (type: string, fn: DomListener) => {
          let set = windowListeners.get(type);
          if (!set) {
            set = new Set();
            windowListeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener: (type: string, fn: DomListener) => {
          windowListeners.get(type)?.delete(fn);
        },
        getComputedStyle: () => ({
          getPropertyValue: () => "",
        }),
        matchMedia: () => ({
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      };

      doc.defaultView = fakeWindow;
      const g = globalThis as Record<string, unknown>;
      g.window = fakeWindow;
      g.document = doc;
      g.Node = MiniNode;
      g.Element = MiniElement;
      g.HTMLElement = MiniElement;
      g.Document = MiniDocument;
      g.HTMLIFrameElement = class {};
      g.IS_REACT_ACT_ENVIRONMENT = true;
    });

    afterEach(() => {
      if (root) {
        act(() => {
          root?.unmount();
        });
        root = null;
      }
      for (const key of globalKeys) {
        const g = globalThis as Record<string, unknown>;
        if (savedGlobals[key] === undefined) {
          delete g[key];
        } else {
          g[key] = savedGlobals[key];
        }
      }
      vi.restoreAllMocks();
    });

    it("打开单层与多层 WorkspacePageView 后渲染次数收敛（<= 3 次）且无最大更新深度告警", () => {
      const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      let pageRenderCount = 0;
      let secondPageRenderCount = 0;
      const seenActionRefs: Array<WorkspaceRouteActionsValue | null> = [];
      let latestStackLength = 0;
      let setSecondOpenRef: ((next: boolean) => void) | null = null;

      function StackProbe() {
        const route = useWorkspaceRouteOptional();
        const actions = useWorkspaceRouteActionsOptional();
        seenActionRefs.push(actions);
        latestStackLength = route?.mountedStack.length ?? 0;
        return null;
      }

      function PageBody({ label, onRender }: { label: string; onRender: () => void }) {
        onRender();
        return createElement("div", null, label);
      }

      function Harness() {
        const [secondOpen, setSecondOpen] = useState(false);
        setSecondOpenRef = setSecondOpen;
        return createElement(
          WorkspaceRouteProvider,
          {
            role: "teacher",
            userRole: "teacher",
            activeTab: "assignments",
            activeTabLabel: "作业与成绩",
            children: [
              createElement(StackProbe, { key: "probe" }),
              createElement(WorkspacePageView, {
                key: "primary",
                open: true,
                onClose: () => {},
                subviewId: "assignment-editor",
                breadcrumbLabel: "布置新作业",
                title: "布置新作业",
                children: createElement(PageBody, {
                  label: "一级二级视图",
                  onRender: () => {
                    pageRenderCount += 1;
                  },
                }),
              }),
              createElement(WorkspacePageView, {
                key: "secondary",
                open: secondOpen,
                onClose: () => setSecondOpen(false),
                subviewId: "rubric-manager",
                breadcrumbLabel: "量规资源库",
                title: "量规资源库",
                children: createElement(PageBody, {
                  label: "二级嵌套视图",
                  onRender: () => {
                    secondPageRenderCount += 1;
                  },
                }),
              }),
            ],
          },
        );
      }

      act(() => {
        root = createRoot(container as unknown as Element);
        root.render(createElement(Harness));
      });

      // 单层打开后：初始挂载 + 注册完成即收敛，渲染次数 <= 3，无循环
      expect(pageRenderCount).toBeGreaterThanOrEqual(1);
      expect(pageRenderCount).toBeLessThanOrEqual(3);
      expect(latestStackLength).toBe(1);
      expect(consoleErrorSpy).not.toHaveBeenCalled();

      // 稳定操作上下文引用在整个过程中保持恒定
      const firstActionRef = seenActionRefs[0];
      expect(firstActionRef).not.toBeNull();
      for (const ref of seenActionRefs) {
        expect(ref).toBe(firstActionRef);
      }

      // 推入第二层 WorkspacePageView 后同样迅速收敛
      const countBeforeSecond = pageRenderCount;
      act(() => {
        setSecondOpenRef?.(true);
      });

      expect(latestStackLength).toBe(2);
      expect(secondPageRenderCount).toBeGreaterThanOrEqual(1);
      expect(secondPageRenderCount).toBeLessThanOrEqual(3);
      expect(pageRenderCount - countBeforeSecond).toBeLessThanOrEqual(3);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      for (const ref of seenActionRefs) {
        expect(ref).toBe(firstActionRef);
      }
    });

    it("二级工作区更新 title、isDirty 或 subtab 时，仅订阅 urlSubView 与 hasActiveSubView 的顶层视图零额外重渲染", () => {
      let urlSubscriberRenders = 0;
      let shellFlagSubscriberRenders = 0;
      let latestHasActive = false;
      const actionRefs = new Set<WorkspaceRouteActionsValue | null>();

      let updateMetaRef:
        | ((next: { title: string; isDirty: boolean; subtab: string }) => void)
        | null = null;
      let setOpenRef: ((next: boolean) => void) | null = null;

      function UrlSubViewConsumer() {
        urlSubscriberRenders += 1;
        const urlSubView = useWorkspaceUrlSubView();
        const actions = useWorkspaceRouteActionsOptional();
        actionRefs.add(actions);
        return createElement("div", { "data-url-subview": urlSubView?.subview ?? "" });
      }

      function ShellFlagConsumer() {
        shellFlagSubscriberRenders += 1;
        const hasActive = useWorkspaceHasActiveSubView();
        const actions = useWorkspaceRouteActionsOptional();
        actionRefs.add(actions);
        latestHasActive = hasActive;
        return createElement("div", { "data-has-active": String(hasActive) });
      }

      function ActivePageController() {
        const [open, setOpen] = useState(true);
        const [meta, setMeta] = useState({
          title: "布置新作业",
          isDirty: false,
          subtab: "basic",
        });
        setOpenRef = setOpen;
        updateMetaRef = setMeta;
        return createElement(WorkspacePageView, {
          open,
          onClose: () => setOpen(false),
          subviewId: "assignment-editor",
          breadcrumbLabel: meta.title,
          title: meta.title,
          isDirty: meta.isDirty,
          subtab: meta.subtab,
          children: createElement("div", null, "表单主体"),
        });
      }

      function StaticTree() {
        const treeRef = useRef<ReactNode | null>(null);
        if (!treeRef.current) {
          treeRef.current = createElement(
            WorkspaceRouteProvider,
            {
              role: "teacher",
              userRole: "teacher",
              activeTab: "assignments",
              activeTabLabel: "作业与成绩",
              children: [
                createElement(UrlSubViewConsumer, { key: "url-consumer" }),
                createElement(ShellFlagConsumer, { key: "shell-consumer" }),
                createElement(ActivePageController, { key: "page-controller" }),
              ],
            },
          );
        }
        return treeRef.current;
      }

      act(() => {
        root = createRoot(container as unknown as Element);
        root.render(createElement(StaticTree));
      });

      expect(latestHasActive).toBe(true);
      const urlRendersAfterOpen = urlSubscriberRenders;
      const shellRendersAfterOpen = shellFlagSubscriberRenders;

      // 连续更新 title、isDirty、subtab
      act(() => {
        updateMetaRef?.({ title: "期中测验布置", isDirty: true, subtab: "basic" });
      });
      act(() => {
        updateMetaRef?.({ title: "期中测验布置（草稿）", isDirty: true, subtab: "bank" });
      });
      act(() => {
        updateMetaRef?.({ title: "期中测验布置（草稿）", isDirty: false, subtab: "rubric" });
      });

      // 仅消费 urlSubView 的顶层业务视图与仅消费 hasActiveSubView 的壳层均零额外重渲染
      expect(urlSubscriberRenders).toBe(urlRendersAfterOpen);
      expect(shellFlagSubscriberRenders).toBe(shellRendersAfterOpen);
      // URL Hash 仍正确同步最新 subtab
      expect(locationState.hash).toContain("subview=assignment-editor");
      expect(locationState.hash).toContain("subtab=rubric");
      // 操作上下文引用始终唯一恒定
      expect(actionRefs.size).toBe(1);

      // 关闭二级工作区后 hasActiveSubView 正确回到 false，且操作引用仍恒定
      act(() => {
        setOpenRef?.(false);
      });
      expect(latestHasActive).toBe(false);
      expect(actionRefs.size).toBe(1);
    });

    it("从 URL Hash 恢复二级视图后更新元信息不触发 urlSubView 重渲染，关闭后 urlSubView 清空避免重开", () => {
      locationState.hash = "#/teacher/classes?subview=student-360&entityId=stu_1";
      let urlConsumerRenders = 0;
      let latestUrlSubView: ReturnType<typeof useWorkspaceUrlSubView> = null;
      let setOpenRef: ((next: boolean) => void) | null = null;
      let setSubtabRef: ((next: string) => void) | null = null;

      function UrlConsumer() {
        urlConsumerRenders += 1;
        latestUrlSubView = useWorkspaceUrlSubView();
        return null;
      }

      function RestoredPage() {
        const [open, setOpen] = useState(true);
        const [subtab, setSubtab] = useState("overview");
        setOpenRef = setOpen;
        setSubtabRef = setSubtab;
        return createElement(WorkspacePageView, {
          open,
          onClose: () => setOpen(false),
          subviewId: "student-360",
          entityId: "stu_1",
          subtab,
          breadcrumbLabel: "学生 360° 画像",
          title: "学生 360° 画像",
          children: createElement("div", null, "画像内容"),
        });
      }

      function StaticRestoredTree() {
        const treeRef = useRef<ReactNode | null>(null);
        if (!treeRef.current) {
          treeRef.current = createElement(WorkspaceRouteProvider, {
            role: "teacher",
            userRole: "teacher",
            activeTab: "classes",
            activeTabLabel: "班级与学情",
            children: [
              createElement(UrlConsumer, { key: "url" }),
              createElement(RestoredPage, { key: "page" }),
            ],
          });
        }
        return treeRef.current;
      }

      act(() => {
        root = createRoot(container as unknown as Element);
        root.render(createElement(StaticRestoredTree));
      });

      expect(latestUrlSubView).toEqual({
        subview: "student-360",
        entityId: "stu_1",
        subtab: undefined,
        parentSubview: undefined,
      });
      const rendersAfterRestore = urlConsumerRenders;

      // 切换子页签仅同步 URL Hash，不触发 urlSubView 订阅者重渲染
      act(() => {
        setSubtabRef?.("mistakes");
      });
      expect(urlConsumerRenders).toBe(rendersAfterRestore);
      expect(locationState.hash).toContain("subtab=mistakes");

      // 关闭视图后 urlSubView 清空为 null，防止父视图恢复副作用将其重新打开
      act(() => {
        setOpenRef?.(false);
      });
      expect(latestUrlSubView).toBeNull();
      expect(locationState.hash).not.toContain("subview=student-360");
    });
  });
});
