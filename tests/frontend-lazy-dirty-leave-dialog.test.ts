import {
  act,
  createContext,
  createElement,
  useContext,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const AlertDialogMockCtx = createContext<{ onOpenChange?: (open: boolean) => void }>({});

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
    ...rest
  }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement("div", { role: "alertdialog", ...rest }, children),
  AlertDialogHeader: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
  AlertDialogTitle: ({ children }: { children?: ReactNode }) =>
    createElement("h2", null, children),
  AlertDialogDescription: ({ children }: { children?: ReactNode }) =>
    createElement("p", null, children),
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

import {
  useWorkspaceRouteActionsOptional,
  useWorkspaceRouteOptional,
  WorkspacePageView,
  WorkspaceRouteProvider,
  type WorkspaceRouteActionsValue,
} from "@/features/shell/WorkspaceRouteContext";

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

function findByTestId(rootNode: MiniElement, testId: string): MiniElement | null {
  if (rootNode.getAttribute("data-testid") === testId) return rootNode;
  for (const child of rootNode.children) {
    const found = findByTestId(child, testId);
    if (found) return found;
  }
  return null;
}

function invokeReactClick(el: MiniElement | null): void {
  if (!el) throw new Error("Expected element to exist for click");
  const propsKey = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  const props = propsKey
    ? ((el as unknown as Record<string, unknown>)[propsKey] as { onClick?: (e: unknown) => void })
    : undefined;
  expect(typeof props?.onClick).toBe("function");
  props?.onClick?.({
    preventDefault: () => {},
    stopPropagation: () => {},
    defaultPrevented: false,
    currentTarget: el,
    target: el,
  });
}

describe("WorkspaceDirtyLeaveDialog 按需懒加载与防重复回调回归测试", () => {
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

  beforeEach(() => {
    for (const key of globalKeys) {
      savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
    }
    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);

    const fakeWindow = {
      document: doc,
      location: { pathname: "/", search: "", hash: "" },
      Node: MiniNode,
      Element: MiniElement,
      HTMLElement: MiniElement,
      HTMLIFrameElement: class {},
      history: {
        pushState: () => {},
        replaceState: () => {},
      },
      addEventListener: () => {},
      removeEventListener: () => {},
      getComputedStyle: () => ({ getPropertyValue: () => "" }),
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

  afterEach(async () => {
    if (root) {
      await act(async () => {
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

  it("WorkspaceRouteProvider 仅在触发离开确认时挂载懒加载弹窗，支持取消与防重复确认", async () => {
    const onCloseSpy = vi.fn();
    const onClearedSpy = vi.fn();
    let actionsRef: WorkspaceRouteActionsValue | null = null;
    let capturedInstanceId = "";

    function ActionsProbe() {
      actionsRef = useWorkspaceRouteActionsOptional();
      const route = useWorkspaceRouteOptional();
      capturedInstanceId = route?.mountedStack[0]?.instanceId ?? "";
      return null;
    }

    function DirtyHarness() {
      return createElement(WorkspaceRouteProvider, {
        role: "teacher",
        userRole: "teacher",
        activeTab: "assignments",
        activeTabLabel: "作业与成绩",
        children: [
          createElement(ActionsProbe, { key: "probe" }),
          createElement(WorkspacePageView, {
            key: "dirty-page",
            open: true,
            onClose: onCloseSpy,
            subviewId: "assignment-editor",
            breadcrumbLabel: "布置新作业",
            title: "布置新作业",
            isDirty: true,
            dirtyConfirmTitle: "自定义离开标题",
            dirtyConfirmDescription: "自定义未保存草稿提示",
            children: createElement("div", null, "表单内容"),
          }),
        ],
      });
    }

    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(createElement(DirtyHarness));
    });

    expect(findByTestId(doc.body, "workspace-dirty-leave-dialog")).toBeNull();
    expect(capturedInstanceId).not.toBe("");

    // 连续快速触发两次关闭请求
    await act(async () => {
      actionsRef?.requestCloseSubView(capturedInstanceId);
      actionsRef?.requestCloseSubView(capturedInstanceId);
      await import("@/features/shell/WorkspaceDirtyLeaveDialog");
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const dialogEl = findByTestId(doc.body, "workspace-dirty-leave-dialog");
    expect(dialogEl).not.toBeNull();
    expect(dialogEl?.textContent).toContain("自定义离开标题");
    expect(dialogEl?.textContent).toContain("自定义未保存草稿提示");

    // 取消离开
    const cancelBtn = findByTestId(doc.body, "workspace-dirty-leave-cancel");
    await act(async () => {
      invokeReactClick(cancelBtn);
    });
    expect(onCloseSpy).not.toHaveBeenCalled();
    expect(findByTestId(doc.body, "workspace-dirty-leave-dialog")).toBeNull();

    // 连续触发 requestLeaveAllSubViews 并连续点击两次确认离开，回调仅执行一次
    await act(async () => {
      actionsRef?.requestLeaveAllSubViews(onClearedSpy);
      actionsRef?.requestLeaveAllSubViews(onClearedSpy);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const confirmBtn = findByTestId(doc.body, "workspace-dirty-leave-confirm");
    expect(confirmBtn).not.toBeNull();
    await act(async () => {
      invokeReactClick(confirmBtn);
      invokeReactClick(confirmBtn);
    });
    expect(onCloseSpy).toHaveBeenCalledTimes(1);
    expect(onClearedSpy).toHaveBeenCalledTimes(1);
    expect(findByTestId(doc.body, "workspace-dirty-leave-dialog")).toBeNull();
  });

  it("独立渲染模式（无 WorkspaceRouteProvider）下按需懒加载离开确认弹窗并防止重复触发 onClose", async () => {
    const onCloseSpy = vi.fn();

    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(
        createElement(WorkspacePageView, {
          open: true,
          onClose: onCloseSpy,
          subviewId: "help-feedback",
          breadcrumbLabel: "帮助与反馈",
          title: "帮助与反馈",
          isDirty: true,
          dirtyConfirmTitle: "独立模式离开确认",
          children: createElement("div", null, "草稿内容"),
        }),
      );
    });

    expect(findByTestId(doc.body, "workspace-dirty-leave-dialog")).toBeNull();

    const backBtn = findByTestId(doc.body, "workspace-page-back-btn");
    await act(async () => {
      invokeReactClick(backBtn);
      await import("@/features/shell/WorkspaceDirtyLeaveDialog");
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    const dialogEl = findByTestId(doc.body, "workspace-dirty-leave-dialog");
    expect(dialogEl).not.toBeNull();
    expect(dialogEl?.textContent).toContain("独立模式离开确认");

    const confirmBtn = findByTestId(doc.body, "workspace-dirty-leave-confirm");
    await act(async () => {
      invokeReactClick(confirmBtn);
      invokeReactClick(confirmBtn);
    });
    expect(onCloseSpy).toHaveBeenCalledTimes(1);
    expect(findByTestId(doc.body, "workspace-dirty-leave-dialog")).toBeNull();
  });
});
