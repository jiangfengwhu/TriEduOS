import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  act,
  createContext,
  createElement,
  useContext,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FamilyAIPackRecord } from "@/api";

const AlertDialogMockCtx = createContext<{ onOpenChange?: (open: boolean) => void }>({});
const DialogMockCtx = createContext<{ onOpenChange?: (open: boolean) => void }>({});

const mockFetchFamilyAIPackCatalog = vi.fn();
const mockFetchMyFamilyAIPacks = vi.fn();
const mockRefundFamilyAIPack = vi.fn();
const mockPurchaseFamilyAIPack = vi.fn();
const mockConfirmSandboxFamilyAIPack = vi.fn();

vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: ({
    open,
    onOpenChange,
    children,
  }: {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    children?: ReactNode;
  }) =>
    open
      ? createElement(AlertDialogMockCtx.Provider, { value: { onOpenChange } }, children)
      : null,
  AlertDialogContent: ({
    children,
    tone,
    ...rest
  }: Record<string, unknown> & { children?: ReactNode; tone?: string }) =>
    createElement("div", { role: "alertdialog", "data-tone": tone ?? "default", ...rest }, children),
  AlertDialogHeader: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
  AlertDialogTitle: ({ children }: { children?: ReactNode }) =>
    createElement("h2", null, children),
  AlertDialogDescription: ({
    children,
  }: {
    children?: ReactNode;
    asChild?: boolean;
  }) => createElement("div", null, children),
  AlertDialogFooter: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
  AlertDialogCancel: ({
    children,
    onClick,
    ...rest
  }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) => {
    const ctx = useContext(AlertDialogMockCtx);
    return createElement(
      "button",
      {
        type: "button",
        ...rest,
        onClick: () => {
          onClick?.();
          ctx.onOpenChange?.(false);
        },
      },
      children,
    );
  },
  AlertDialogAction: ({
    children,
    onClick,
    ...rest
  }: Record<string, unknown> & { children?: ReactNode; onClick?: () => void }) => {
    const ctx = useContext(AlertDialogMockCtx);
    return createElement(
      "button",
      {
        type: "button",
        ...rest,
        onClick: () => {
          onClick?.();
          ctx.onOpenChange?.(false);
        },
      },
      children,
    );
  },
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({
    open,
    onOpenChange,
    children,
  }: {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    children?: ReactNode;
  }) =>
    open
      ? createElement(DialogMockCtx.Provider, { value: { onOpenChange } }, children)
      : null,
  DialogContent: ({
    children,
    ...rest
  }: Record<string, unknown> & { children?: ReactNode }) => {
    const ctx = useContext(DialogMockCtx);
    const testId = typeof rest["data-testid"] === "string" ? rest["data-testid"] : "dialog";
    return createElement(
      "div",
      { role: "dialog", ...rest },
      createElement(
        "button",
        {
          type: "button",
          "data-testid": `${testId}-close-btn`,
          onClick: () => ctx.onOpenChange?.(false),
        },
        "关闭",
      ),
      children,
    );
  },
  DialogHeader: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement("div", rest, children),
  DialogTitle: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement("h2", rest, children),
  DialogDescription: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement("p", rest, children),
}));

vi.mock("@/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api")>();
  return {
    ...actual,
    fetchFamilyAIPackCatalog: (...args: unknown[]) => mockFetchFamilyAIPackCatalog(...args),
    fetchMyFamilyAIPacks: (...args: unknown[]) => mockFetchMyFamilyAIPacks(...args),
    refundFamilyAIPack: (...args: unknown[]) => mockRefundFamilyAIPack(...args),
    purchaseFamilyAIPack: (...args: unknown[]) => mockPurchaseFamilyAIPack(...args),
    confirmSandboxFamilyAIPack: (...args: unknown[]) => mockConfirmSandboxFamilyAIPack(...args),
  };
});

import { resolvePopStateUrlSyncMode } from "@/App";
import {
  WorkspacePageView,
  WorkspaceRouteProvider,
} from "@/features/shell/WorkspaceRouteContext";
import {
  evaluateFamilyPackRefundEligibility,
  FAMILY_PACK_REFUND_WINDOW_DAYS,
  FamilyAIPackPanel,
} from "@/features/agent/FamilyAIPackDialog";

// ============================================================================
// 轻量 MiniDOM 宿主（用于 Node Vitest 环境下挂载 React 19 DOM 与事件交互测试）
// ============================================================================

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
  scrollHeight = 100;
  clientHeight = 100;
  scrollWidth = 100;
  clientWidth = 100;
  scrollTop = 0;
  scrollLeft = 0;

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

  getBoundingClientRect() {
    return { width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0 };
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

  addEventListener(): void {}
  removeEventListener(): void {}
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

function findByTestId(root: MiniElement, testId: string): MiniElement | null {
  if (root.getAttribute("data-testid") === testId) return root;
  for (const child of root.children) {
    const found = findByTestId(child, testId);
    if (found) return found;
  }
  return null;
}

async function waitForTestId(
  root: MiniElement,
  testId: string,
  maxAttempts = 40,
): Promise<MiniElement | null> {
  for (let i = 0; i < maxAttempts; i += 1) {
    const found = findByTestId(root, testId);
    if (found) return found;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
  return findByTestId(root, testId);
}

function triggerReactClick(el: MiniElement): void {
  const propsKey = Object.keys(el).find((key) => key.startsWith("__reactProps$"));
  if (!propsKey) {
    throw new Error("React props not found on element");
  }
  const props = (el as unknown as Record<string, { onClick?: (e?: unknown) => void }>)[propsKey];
  if (typeof props?.onClick !== "function") {
    throw new Error("onClick handler not found on element");
  }
  props.onClick({ preventDefault: () => {}, stopPropagation: () => {} });
}

interface MiniBrowserEnv {
  doc: MiniDocument;
  container: MiniElement;
  location: { origin: string; pathname: string; search: string; hash: string };
  pushStateMock: ReturnType<typeof vi.fn>;
  replaceStateMock: ReturnType<typeof vi.fn>;
  windowOpenMock: ReturnType<typeof vi.fn>;
  setUrl: (fullUrl: string) => void;
  getUrl: () => string;
  dispatchWindowEvent: (type: "popstate" | "hashchange") => void;
  cleanup: () => void;
}

function parseFullUrl(fullUrl: string): { pathname: string; search: string; hash: string } {
  const hashIdx = fullUrl.indexOf("#");
  const hash = hashIdx >= 0 ? fullUrl.slice(hashIdx) : "";
  const beforeHash = hashIdx >= 0 ? fullUrl.slice(0, hashIdx) : fullUrl;
  const searchIdx = beforeHash.indexOf("?");
  const search = searchIdx >= 0 ? beforeHash.slice(searchIdx) : "";
  const pathname = searchIdx >= 0 ? beforeHash.slice(0, searchIdx) : beforeHash;
  return { pathname: pathname || "/", search, hash };
}

function installMiniBrowser(initialUrl: string): MiniBrowserEnv {
  const globalKeys = [
    "window",
    "document",
    "Node",
    "Element",
    "HTMLElement",
    "Document",
    "HTMLIFrameElement",
    "ResizeObserver",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;
  const savedGlobals: Record<string, unknown> = {};
  const g = globalThis as Record<string, unknown>;
  for (const key of globalKeys) {
    savedGlobals[key] = g[key];
  }

  const doc = new MiniDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);

  const parsedInitial = parseFullUrl(initialUrl);
  const location = { origin: "http://localhost", ...parsedInitial };
  const listeners = new Map<string, Set<() => void>>();

  const setUrl = (fullUrl: string) => {
    const parsed = parseFullUrl(fullUrl);
    location.pathname = parsed.pathname;
    location.search = parsed.search;
    location.hash = parsed.hash;
  };

  const pushStateMock = vi.fn((_state: unknown, _title: string, url?: string | URL | null) => {
    if (typeof url === "string") setUrl(url);
  });
  const replaceStateMock = vi.fn((_state: unknown, _title: string, url?: string | URL | null) => {
    if (typeof url === "string") setUrl(url);
  });

  const FakeIFrameElement = class {};
  const windowOpenMock = vi.fn();
  const fakeWindow = {
    document: doc,
    location,
    Node: MiniNode,
    Element: MiniElement,
    HTMLElement: MiniElement,
    HTMLIFrameElement: FakeIFrameElement,
    history: {
      pushState: pushStateMock,
      replaceState: replaceStateMock,
    },
    addEventListener: (type: string, fn: () => void) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: () => void) => {
      listeners.get(type)?.delete(fn);
    },
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    navigator: {
      userAgent: "vitest",
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    },
    open: windowOpenMock,
  };

  doc.defaultView = fakeWindow;
  g.window = fakeWindow;
  g.document = doc;
  g.Node = MiniNode;
  g.Element = MiniElement;
  g.HTMLElement = MiniElement;
  g.Document = MiniDocument;
  g.HTMLIFrameElement = FakeIFrameElement;
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  g.IS_REACT_ACT_ENVIRONMENT = true;

  return {
    doc,
    container,
    location,
    pushStateMock,
    replaceStateMock,
    windowOpenMock,
    setUrl,
    getUrl: () => `${location.pathname}${location.search}${location.hash}`,
    dispatchWindowEvent: (type) => {
      for (const fn of Array.from(listeners.get(type) ?? [])) {
        fn();
      }
    },
    cleanup: () => {
      for (const key of globalKeys) {
        if (savedGlobals[key] === undefined) {
          delete g[key];
        } else {
          g[key] = savedGlobals[key];
        }
      }
    },
  };
}

const ROOT = resolve(process.cwd());
const appSrc = readFileSync(resolve(ROOT, "src/client/App.tsx"), "utf8");

describe("壳层路由守卫与会话重置定点加固及退款确认弹窗", () => {
  describe("1. 壳层路由同步跳过标志不卡死（App.tsx）", () => {
    it("resolvePopStateUrlSyncMode 仅在目标页签与当前页签不同时返回 skip，同页签返回 push", () => {
      expect(resolvePopStateUrlSyncMode("overview", "overview")).toBe("push");
      expect(resolvePopStateUrlSyncMode("assignments", "assignments")).toBe("push");
      expect(resolvePopStateUrlSyncMode("classes", "overview")).toBe("skip");
      expect(resolvePopStateUrlSyncMode("overview", "assignments")).toBe("skip");
    });

    it("模拟三端触发无效哈希、跨角色深链与同页签作业深链后，紧接着主动切页地址栏哈希 100% 同步", () => {
      const simulateSequence = (
        initialTab: string,
        popStateNextTab: string,
        userClickTab: string,
      ) => {
        let activeTab = initialTab;
        let urlSyncMode: "push" | "replace" | "skip" = "push";
        const pushedTabs: string[] = [];

        const runSyncEffect = () => {
          const mode = urlSyncMode;
          urlSyncMode = "push";
          if (mode === "skip") return;
          pushedTabs.push(activeTab);
        };

        // 1. 触发 popstate/hashchange
        urlSyncMode = resolvePopStateUrlSyncMode(popStateNextTab, activeTab);
        if (popStateNextTab !== activeTab) {
          activeTab = popStateNextTab;
          runSyncEffect();
        }

        // 2. 紧接着用户主动点击侧边栏切换页签
        if (userClickTab !== activeTab) {
          activeTab = userClickTab;
          runSyncEffect();
        }

        return { activeTab, urlSyncMode, pushedTabs };
      };

      // 教师在 overview 触发无效哈希 #/teacher/invalid -> 回退 overview，随后点击 classes
      const teacherInvalid = simulateSequence("overview", "overview", "classes");
      expect(teacherInvalid.pushedTabs).toEqual(["classes"]);
      expect(teacherInvalid.urlSyncMode).toBe("push");

      // 学生在 assignments 触发同页签作业深链 #/student/assignments/asg-123 -> 留在 assignments，随后点击 mistakes
      const studentDeepLink = simulateSequence("assignments", "assignments", "mistakes");
      expect(studentDeepLink.pushedTabs).toEqual(["mistakes"]);
      expect(studentDeepLink.urlSyncMode).toBe("push");

      // 家长在 overview 触发跨角色深链 #/teacher/classes -> 回退 overview，随后点击 weekly-report
      const parentCrossRole = simulateSequence("overview", "overview", "weekly-report");
      expect(parentCrossRole.pushedTabs).toEqual(["weekly-report"]);
      expect(parentCrossRole.urlSyncMode).toBe("push");

      // 跨页签 popstate（overview -> classes）仍跳过当次 pushState，但下一次主动切页正常写入
      const crossTabPop = simulateSequence("overview", "classes", "assignments");
      expect(crossTabPop.pushedTabs).toEqual(["assignments"]);
      expect(crossTabPop.urlSyncMode).toBe("push");
    });

    it("handleUrlPopStateTabChange 不再无条件置 skip，而是按目标页签动态计算同步模式", () => {
      const fnStart = appSrc.indexOf("const handleUrlPopStateTabChange = useCallback");
      const fnEnd = appSrc.indexOf("const handleInvalidSubView = useCallback", fnStart);
      expect(fnStart).toBeGreaterThan(-1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const block = appSrc.slice(fnStart, fnEnd);

      expect(block).not.toContain('urlSyncModeRef.current = "skip"');
      expect(block).toContain("resolvePopStateUrlSyncMode(nextTab, activeTab)");
      expect(block).toContain("resolvePopStateUrlSyncMode(resolved.tab, activeTab)");
      expect(block).toContain("[activeTab, replaceWorkspaceHashUrl, role, user]");
    });
  });

  describe("2. 浏览器后退未保存草稿守卫（WorkspaceRouteContext.tsx）", () => {
    let browser: MiniBrowserEnv | null = null;
    let root: Root | null = null;

    afterEach(() => {
      if (root) {
        act(() => {
          root?.unmount();
        });
        root = null;
      }
      browser?.cleanup();
      browser = null;
    });

    it("标准 app-shell 模式：isDirty=true 时浏览器后退先恢复原 URL 并弹出确认窗，取消保留草稿，确认后关闭并应用目标导航", async () => {
      browser = installMiniBrowser("/#/teacher/assignments?subview=help-feedback");
      root = createRoot(browser.container as unknown as HTMLElement);

      const onClose = vi.fn();
      const onUrlTabChange = vi.fn();

      await act(async () => {
        root!.render(
          createElement(WorkspaceRouteProvider, {
            mode: "app-shell",
            role: "teacher",
            userRole: "teacher",
            activeTab: "assignments",
            activeTabLabel: "作业与成绩",
            onUrlTabChange,
            children: createElement(WorkspacePageView, {
              open: true,
              onClose,
              subviewId: "help-feedback",
              breadcrumbLabel: "问题反馈",
              title: "问题反馈",
              isDirty: true,
              dirtyConfirmTitle: "反馈草稿尚未提交，确认离开？",
              children: createElement("textarea", { defaultValue: "未提交反馈内容" }),
            }),
          }),
        );
      });

      expect(browser.getUrl()).toBe("/#/teacher/assignments?subview=help-feedback");

      // 1. 模拟点击浏览器后退按钮返回主标签页
      await act(async () => {
        browser!.setUrl("/#/teacher/assignments");
        browser!.dispatchWindowEvent("popstate");
        await new Promise((r) => setTimeout(r, 0));
      });

      // 立即恢复原 URL 且弹出确认窗，未静默关闭子视图
      expect(browser.getUrl()).toBe("/#/teacher/assignments?subview=help-feedback");
      expect(browser.pushStateMock).toHaveBeenCalledWith(
        null,
        "",
        "/#/teacher/assignments?subview=help-feedback",
      );
      expect(onClose).not.toHaveBeenCalled();

      const dialog = await waitForTestId(browser.container, "workspace-dirty-leave-dialog");
      expect(dialog).not.toBeNull();
      expect(dialog?.textContent).toContain("反馈草稿尚未提交，确认离开？");

      // 2. 点击取消（继续编辑）：保留视图、草稿与原 URL
      const cancelBtn = findByTestId(browser.container, "workspace-dirty-leave-cancel");
      expect(cancelBtn).not.toBeNull();
      await act(async () => {
        triggerReactClick(cancelBtn!);
      });
      expect(findByTestId(browser.container, "workspace-dirty-leave-dialog")).toBeNull();
      expect(onClose).not.toHaveBeenCalled();
      expect(browser.getUrl()).toBe("/#/teacher/assignments?subview=help-feedback");

      // 3. 再次点击浏览器后退跳转至另一页签（含同时触发 popstate + hashchange）
      await act(async () => {
        browser!.setUrl("/#/teacher/classes");
        browser!.dispatchWindowEvent("popstate");
        browser!.dispatchWindowEvent("hashchange");
        await Promise.resolve();
      });
      expect(browser.getUrl()).toBe("/#/teacher/assignments?subview=help-feedback");
      expect(onUrlTabChange).not.toHaveBeenCalled();

      const confirmBtn = await waitForTestId(browser.container, "workspace-dirty-leave-confirm");
      expect(confirmBtn).not.toBeNull();
      await act(async () => {
        triggerReactClick(confirmBtn!);
      });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onUrlTabChange).toHaveBeenCalledTimes(1);
      expect(onUrlTabChange.mock.calls[0]?.[0]).toBe("classes");
      expect(browser.getUrl()).toBe("/#/teacher/classes");
    });

    it("standalone 模式：isDirty=true 时浏览器后退同样拦截并支持取消/确认离开", async () => {
      browser = installMiniBrowser("/ops/observability#subview=obs-feedback&entityId=fb_42");
      root = createRoot(browser.container as unknown as HTMLElement);

      const onClose = vi.fn();

      await act(async () => {
        root!.render(
          createElement(WorkspaceRouteProvider, {
            mode: "standalone",
            role: "teacher",
            userRole: "admin",
            activeTab: "system",
            activeTabLabel: "运维大盘",
            children: createElement(WorkspacePageView, {
              open: true,
              onClose,
              subviewId: "obs-feedback",
              entityId: "fb_42",
              breadcrumbLabel: "工单详情",
              title: "工单详情",
              isDirty: true,
              children: createElement("div", null, "处理意见草稿"),
            }),
          }),
        );
      });

      // 模拟 hashchange 后退回 /ops/observability
      await act(async () => {
        browser!.setUrl("/ops/observability");
        browser!.dispatchWindowEvent("hashchange");
        await Promise.resolve();
      });

      expect(browser.getUrl()).toBe("/ops/observability#subview=obs-feedback&entityId=fb_42");
      expect(onClose).not.toHaveBeenCalled();
      expect(await waitForTestId(browser.container, "workspace-dirty-leave-dialog")).not.toBeNull();

      // 确认离开后关闭子视图并应用目标 URL
      const confirmBtn = await waitForTestId(browser.container, "workspace-dirty-leave-confirm");
      await act(async () => {
        triggerReactClick(confirmBtn!);
      });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(browser.getUrl()).toBe("/ops/observability");
    });

    it("isDirty=false 时浏览器后退直接关闭子视图，不弹出未保存确认窗", async () => {
      browser = installMiniBrowser("/#/student/overview?subview=preferences");
      root = createRoot(browser.container as unknown as HTMLElement);
      const onClose = vi.fn();

      await act(async () => {
        root!.render(
          createElement(WorkspaceRouteProvider, {
            mode: "app-shell",
            role: "student",
            userRole: "student",
            activeTab: "overview",
            activeTabLabel: "学习书桌",
            children: createElement(WorkspacePageView, {
              open: true,
              onClose,
              subviewId: "preferences",
              breadcrumbLabel: "偏好设置",
              title: "偏好设置",
              isDirty: false,
              children: createElement("div", null, "无未保存修改"),
            }),
          }),
        );
      });

      await act(async () => {
        browser!.setUrl("/#/student/overview");
        browser!.dispatchWindowEvent("popstate");
        await Promise.resolve();
      });

      expect(onClose).toHaveBeenCalledTimes(1);
      expect(findByTestId(browser.container, "workspace-dirty-leave-dialog")).toBeNull();
      expect(browser.getUrl()).toBe("/#/student/overview");
    });
  });

  describe("3. 退出登录与切号统一会话状态清理（App.tsx）", () => {
    it("resetSessionContext 原子清空全部跨会话上下文与 initialDeepLinkHandledRef", () => {
      const resetStart = appSrc.indexOf("const resetSessionContext = useCallback(");
      const resetEnd = appSrc.indexOf("}, []);", resetStart);
      expect(resetStart).toBeGreaterThan(-1);
      expect(resetEnd).toBeGreaterThan(resetStart);
      const resetBlock = appSrc.slice(resetStart, resetEnd);

      expect(resetBlock).toContain("setNotificationFocus(null)");
      expect(resetBlock).toContain("setParentFocusedChild(null)");
      expect(resetBlock).toContain("setPendingAgentPrefill(null)");
      expect(resetBlock).toContain("setPendingEntityFocus(null)");
      expect(resetBlock).toContain("setActiveTeacherClassRole(null)");
      expect(resetBlock).toContain("setWorkbenchCommandGroups([])");
      expect(resetBlock).toContain("setToolkitTriggerNonce(0)");
      expect(resetBlock).toContain("initialDeepLinkHandledRef.current = false");
    });

    it("handleLogout / handleLogoutAll / handleAuthenticated / handleRemoveSavedAccount 统一调用 resetSessionContext，且同账号原位重登不调用", () => {
      const sliceBlock = (startMarker: string, endMarker: string) => {
        const s = appSrc.indexOf(startMarker);
        const e = appSrc.indexOf(endMarker, s);
        expect(s, `missing ${startMarker}`).toBeGreaterThan(-1);
        expect(e, `missing ${endMarker}`).toBeGreaterThan(s);
        return appSrc.slice(s, e);
      };

      const authBlock = sliceBlock(
        "const handleAuthenticated = useCallback(",
        "const handleSwitchAccount = useCallback(",
      );
      expect(authBlock).toContain("resetSessionContext()");

      const removeBlock = sliceBlock(
        "const handleRemoveSavedAccount = useCallback(",
        "const handleSwitchSandboxRole = useCallback(",
      );
      const switchedIdx = removeBlock.indexOf("if (res?.switchedToUser)");
      const activeRemovedIdx = removeBlock.indexOf("else if (activeUserIdRef.current === userId)");
      const otherRemovedIdx = removeBlock.indexOf("} else {", activeRemovedIdx);
      expect(removeBlock.slice(switchedIdx, activeRemovedIdx)).toContain("resetSessionContext()");
      expect(removeBlock.slice(activeRemovedIdx, otherRemovedIdx)).toContain("resetSessionContext()");
      expect(removeBlock.slice(otherRemovedIdx)).not.toContain("resetSessionContext()");

      const logoutBlock = sliceBlock(
        "const handleLogout = useCallback(",
        "const handleLogoutAll = useCallback(",
      );
      expect(logoutBlock).toContain("resetSessionContext()");

      const logoutAllBlock = sliceBlock(
        "const handleLogoutAll = useCallback(",
        "const handleInPlaceReauthenticated = useCallback(",
      );
      expect(logoutAllBlock).toContain("resetSessionContext()");

      // 严格保留同账号无感续期不清空页签与未保存表单上下文
      const reauthBlock = sliceBlock(
        "const handleInPlaceReauthenticated = useCallback(",
        "const handleReauthSignOut = useCallback(",
      );
      const sameAccountReturnIdx = reauthBlock.indexOf("return;", reauthBlock.indexOf("if (isSameAccount)"));
      const sameAccountBranch = reauthBlock.slice(
        reauthBlock.indexOf("if (isSameAccount)"),
        sameAccountReturnIdx,
      );
      expect(sameAccountBranch).not.toContain("resetSessionContext()");
      expect(reauthBlock.slice(sameAccountReturnIdx)).toContain("handleAuthenticated(nextUser)");
    });
  });

  describe("4. 家庭 AI 加量包退款二次确认弹窗与 7 天窗口校验（FamilyAIPackDialog.tsx）", () => {
    let browser: MiniBrowserEnv | null = null;
    let root: Root | null = null;

    beforeEach(() => {
      mockFetchFamilyAIPackCatalog.mockReset();
      mockFetchMyFamilyAIPacks.mockReset();
      mockRefundFamilyAIPack.mockReset();
      mockPurchaseFamilyAIPack.mockReset();
      mockConfirmSandboxFamilyAIPack.mockReset();
    });

    afterEach(() => {
      if (root) {
        act(() => {
          root?.unmount();
        });
        root = null;
      }
      browser?.cleanup();
      browser = null;
    });

    it("evaluateFamilyPackRefundEligibility 准确校验状态、消耗量与 7 天窗口（优先 paidAt 回退 createdAt）", () => {
      const now = Date.parse("2026-12-20T12:00:00Z");
      const dayMs = 24 * 60 * 60 * 1000;

      expect(FAMILY_PACK_REFUND_WINDOW_DAYS).toBe(7);

      // 7 天内且未消耗 -> 可退款
      expect(
        evaluateFamilyPackRefundEligibility(
          {
            status: "active",
            usedTokens: 0,
            paidAt: new Date(now - 2 * dayMs).toISOString(),
            createdAt: new Date(now - 10 * dayMs).toISOString(),
          },
          now,
        ),
      ).toEqual({ canRefund: true, expiredWindow: false });

      // 恰好 7 天边界 -> 可退款
      expect(
        evaluateFamilyPackRefundEligibility(
          {
            status: "active",
            usedTokens: 0,
            paidAt: new Date(now - 7 * dayMs).toISOString(),
            createdAt: new Date(now - 8 * dayMs).toISOString(),
          },
          now,
        ),
      ).toEqual({ canRefund: true, expiredWindow: false });

      // 超过 7 天且未消耗 -> 不可退款并标记超期
      expect(
        evaluateFamilyPackRefundEligibility(
          {
            status: "active",
            usedTokens: 0,
            paidAt: new Date(now - 7 * dayMs - 1000).toISOString(),
            createdAt: new Date(now - 8 * dayMs).toISOString(),
          },
          now,
        ),
      ).toEqual({ canRefund: false, expiredWindow: true });

      // 缺失 paidAt 时回退 createdAt 判断
      expect(
        evaluateFamilyPackRefundEligibility(
          {
            status: "active",
            usedTokens: 0,
            paidAt: null,
            createdAt: new Date(now - 9 * dayMs).toISOString(),
          },
          now,
        ),
      ).toEqual({ canRefund: false, expiredWindow: true });

      expect(
        evaluateFamilyPackRefundEligibility(
          {
            status: "active",
            usedTokens: 0,
            paidAt: null,
            createdAt: new Date(now - 3 * dayMs).toISOString(),
          },
          now,
        ),
      ).toEqual({ canRefund: true, expiredWindow: false });

      // 已消耗或非生效状态 -> 不可退款且不展示超期提示
      expect(
        evaluateFamilyPackRefundEligibility(
          {
            status: "active",
            usedTokens: 50,
            paidAt: new Date(now - 1 * dayMs).toISOString(),
            createdAt: new Date(now - 1 * dayMs).toISOString(),
          },
          now,
        ),
      ).toEqual({ canRefund: false, expiredWindow: false });

      expect(
        evaluateFamilyPackRefundEligibility(
          {
            status: "refunded",
            usedTokens: 0,
            paidAt: new Date(now - 1 * dayMs).toISOString(),
            createdAt: new Date(now - 1 * dayMs).toISOString(),
          },
          now,
        ),
      ).toEqual({ canRefund: false, expiredWindow: false });
    });

    it("DOM 交互：点击申请退款弹出 danger AlertDialog 展示订单与金额，取消不发请求，确认后才调用退款接口；超期未消耗订单仅展示不可点击标签", async () => {
      const now = Date.now();
      const dayMs = 24 * 60 * 60 * 1000;

      const recentPack: FamilyAIPackRecord = {
        id: "pack-recent",
        schoolId: "sch-1",
        parentUserId: "par-1",
        orderNo: "FP-20261230-001",
        packCode: "family_boost_200k",
        packName: "家庭轻享加量包",
        totalTokens: 200000,
        usedTokens: 0,
        remainingTokens: 200000,
        priceCents: 1990,
        currency: "CNY",
        paymentProvider: "sandbox",
        status: "active",
        paidAt: new Date(now - 2 * dayMs).toISOString(),
        expiresAt: new Date(now + 28 * dayMs).toISOString(),
        createdAt: new Date(now - 2 * dayMs).toISOString(),
        updatedAt: new Date(now - 2 * dayMs).toISOString(),
      };

      const expiredUnusedPack: FamilyAIPackRecord = {
        id: "pack-expired",
        schoolId: "sch-1",
        parentUserId: "par-1",
        orderNo: "FP-20261215-002",
        packCode: "family_boost_600k",
        packName: "家庭学期主力包",
        totalTokens: 600000,
        usedTokens: 0,
        remainingTokens: 600000,
        priceCents: 4900,
        currency: "CNY",
        paymentProvider: "sandbox",
        status: "active",
        paidAt: new Date(now - 10 * dayMs).toISOString(),
        expiresAt: new Date(now + 20 * dayMs).toISOString(),
        createdAt: new Date(now - 10 * dayMs).toISOString(),
        updatedAt: new Date(now - 10 * dayMs).toISOString(),
      };

      mockFetchFamilyAIPackCatalog.mockResolvedValue({
        packs: [],
        gateway: { provider: "sandbox", isSandbox: true, onlineCheckoutEnabled: true },
      });
      mockFetchMyFamilyAIPacks.mockResolvedValue({
        packs: [recentPack, expiredUnusedPack],
      });
      mockRefundFamilyAIPack.mockResolvedValue({
        pack: {
          ...recentPack,
          status: "refunded",
          remainingTokens: 0,
          refundedAt: new Date(now).toISOString(),
        },
      });

      browser = installMiniBrowser("/#/parent/overview");
      root = createRoot(browser.container as unknown as HTMLElement);

      await act(async () => {
        root!.render(
          createElement(FamilyAIPackPanel, {
            active: true,
            role: "parent",
            isSandbox: false,
          }),
        );
        await new Promise((r) => setTimeout(r, 0));
      });

      // 1. 超期未消耗订单不展示可点击退款按钮，而是展示不可点击的已超期提示标签
      expect(findByTestId(browser.container, "refund-family-pack-btn-pack-expired")).toBeNull();
      const expiredTag = findByTestId(browser.container, "refund-window-expired-tag-pack-expired");
      expect(expiredTag).not.toBeNull();
      expect(expiredTag?.tagName).toBe("SPAN");
      expect(expiredTag?.textContent).toContain("已超 7 天自助退款窗口");

      // 2. 7 天内未消耗订单点击申请退款 -> 不立即请求，弹出 danger AlertDialog
      const refundBtn = findByTestId(browser.container, "refund-family-pack-btn-pack-recent");
      expect(refundBtn).not.toBeNull();

      await act(async () => {
        triggerReactClick(refundBtn!);
      });

      expect(mockRefundFamilyAIPack).not.toHaveBeenCalled();
      const confirmDialog = findByTestId(browser.container, "family-pack-refund-confirm-dialog");
      expect(confirmDialog).not.toBeNull();
      expect(confirmDialog?.getAttribute("data-tone")).toBe("danger");
      expect(confirmDialog?.textContent).toContain("家庭轻享加量包");
      expect(confirmDialog?.textContent).toContain("FP-20261230-001");
      expect(confirmDialog?.textContent).toContain("¥19.90");
      expect(confirmDialog?.textContent).toContain("立即作废");

      // 3. 点击取消 -> 关闭弹窗且仍无退款请求
      const cancelBtn = findByTestId(browser.container, "family-pack-refund-cancel-btn");
      expect(cancelBtn).not.toBeNull();
      await act(async () => {
        triggerReactClick(cancelBtn!);
      });
      expect(findByTestId(browser.container, "family-pack-refund-confirm-dialog")).toBeNull();
      expect(mockRefundFamilyAIPack).not.toHaveBeenCalled();

      // 4. 再次点击申请退款并确认 -> 发起退款请求并更新收据状态为已退款
      await act(async () => {
        triggerReactClick(refundBtn!);
      });
      const confirmBtn = findByTestId(browser.container, "family-pack-refund-confirm-btn");
      expect(confirmBtn).not.toBeNull();
      await act(async () => {
        triggerReactClick(confirmBtn!);
        await new Promise((r) => setTimeout(r, 0));
      });

      expect(mockRefundFamilyAIPack).toHaveBeenCalledTimes(1);
      expect(mockRefundFamilyAIPack.mock.calls[0]?.[0]).toBe("pack-recent");
      const receiptRow = findByTestId(browser.container, "family-pack-receipt-pack-recent");
      expect(receiptRow?.textContent).toContain("已退款");
      expect(findByTestId(browser.container, "refund-family-pack-btn-pack-recent")).toBeNull();
    });

    it("非沙盒下单与待支付横幅在站内收银台打开且不调用 window.open，手动关闭不中断轮询，轮询激活后自动关闭弹窗", async () => {
      const nowIso = new Date().toISOString();
      const pendingPack: FamilyAIPackRecord = {
        id: "pack-live-1",
        schoolId: "sch-1",
        parentUserId: "par-1",
        orderNo: "FP-20261231-888",
        packCode: "family_boost_600k",
        packName: "家庭学期主力包",
        totalTokens: 600000,
        usedTokens: 0,
        remainingTokens: 600000,
        priceCents: 4900,
        currency: "CNY",
        paymentProvider: "stripe",
        status: "pending",
        checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_family_888",
        paidAt: null,
        expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString(),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const activePack: FamilyAIPackRecord = {
        ...pendingPack,
        status: "active",
        paidAt: nowIso,
      };

      mockFetchFamilyAIPackCatalog.mockResolvedValue({
        packs: [
          {
            packCode: "family_boost_600k",
            packName: "家庭学期主力包",
            totalTokens: 600000,
            priceCents: 4900,
            validDays: 90,
            recommended: true,
            description: "适合一学期家庭 AI 辅导",
          },
        ],
        gateway: { provider: "stripe", isSandbox: false, onlineCheckoutEnabled: true },
      });
      mockFetchMyFamilyAIPacks.mockResolvedValue({ packs: [] });
      mockPurchaseFamilyAIPack.mockResolvedValue({
        pack: pendingPack,
        session: {
          mode: "live",
          checkoutUrl: pendingPack.checkoutUrl,
        },
      });

      const onPurchased = vi.fn();
      browser = installMiniBrowser("/#/parent/overview");
      root = createRoot(browser.container as unknown as HTMLElement);

      await act(async () => {
        root!.render(
          createElement(FamilyAIPackPanel, {
            active: true,
            role: "parent",
            isSandbox: false,
            onPurchased,
          }),
        );
        await new Promise((r) => setTimeout(r, 0));
      });

      // 预热懒加载模块后再启用 fake timers，以便精确控制 3 秒轮询节奏
      await import("@/features/shared/InAppWebPreviewDialog");
      const buyBtn = findByTestId(browser.container, "buy-family-pack-family_boost_600k");
      expect(buyBtn).not.toBeNull();

      vi.useFakeTimers();
      try {
        await act(async () => {
          triggerReactClick(buyBtn!);
          await Promise.resolve();
          await Promise.resolve();
        });
        // 等待 React.lazy(InAppWebPreviewDialog) 解析完成
        for (let i = 0; i < 6; i += 1) {
          if (findByTestId(browser.container, "family-ai-pack-checkout-dialog")) break;
          await act(async () => {
            await Promise.resolve();
          });
        }

        // 1. 绝不调用 window.open，站内收银台弹窗已渲染且含套餐名、订单号、站内支付徽章与 sandbox
        expect(browser.windowOpenMock).not.toHaveBeenCalled();
        const checkoutDialog = findByTestId(browser.container, "family-ai-pack-checkout-dialog");
        expect(checkoutDialog).not.toBeNull();
        expect(checkoutDialog?.textContent).toContain("家庭 AI 加量包收银台 · 家庭学期主力包");
        expect(checkoutDialog?.textContent).toContain("订单号 FP-20261231-888");
        expect(checkoutDialog?.textContent).toContain("站内支付");
        const iframe = findByTestId(browser.container, "family-ai-pack-checkout-dialog-iframe");
        expect(iframe).not.toBeNull();
        expect(iframe?.getAttribute("src")).toBe(pendingPack.checkoutUrl);
        expect(iframe?.getAttribute("sandbox")).toBe(
          "allow-scripts allow-same-origin allow-forms allow-modals",
        );

        // 2. 手动关闭站内收银台弹窗，不停止轮询且保留待支付横幅
        const closeBtn = findByTestId(browser.container, "family-ai-pack-checkout-dialog-close-btn");
        expect(closeBtn).not.toBeNull();
        await act(async () => {
          triggerReactClick(closeBtn!);
        });
        expect(findByTestId(browser.container, "family-ai-pack-checkout-dialog")).toBeNull();
        expect(findByTestId(browser.container, "family-pack-pending-banner")).not.toBeNull();

        // 3. 验证手动关闭后 3 秒轮询仍在持续执行
        const callsBeforePoll = mockFetchMyFamilyAIPacks.mock.calls.length;
        mockFetchMyFamilyAIPacks.mockResolvedValueOnce({ packs: [pendingPack] });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(mockFetchMyFamilyAIPacks.mock.calls.length).toBeGreaterThan(callsBeforePoll);

        // 4. 点击待支付横幅「前往收银台」再次打开站内弹窗且仍不调用 window.open
        const reopenBtn = findByTestId(browser.container, "open-family-pack-checkout-btn");
        expect(reopenBtn).not.toBeNull();
        await act(async () => {
          triggerReactClick(reopenBtn!);
          await Promise.resolve();
        });
        expect(browser.windowOpenMock).not.toHaveBeenCalled();
        expect(findByTestId(browser.container, "family-ai-pack-checkout-dialog")).not.toBeNull();

        // 5. 下一次 3 秒轮询检测到订单 active 后自动关闭站内收银台弹窗并清除待支付横幅
        mockFetchMyFamilyAIPacks.mockResolvedValueOnce({ packs: [activePack] });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
          await Promise.resolve();
        });

        expect(findByTestId(browser.container, "family-ai-pack-checkout-dialog")).toBeNull();
        expect(findByTestId(browser.container, "family-pack-pending-banner")).toBeNull();
        expect(onPurchased).toHaveBeenCalledTimes(1);
        expect(onPurchased).toHaveBeenCalledWith(expect.objectContaining({ id: "pack-live-1", status: "active" }));
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
