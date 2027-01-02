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
const mockCancelFamilyAIPack = vi.fn();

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

vi.mock("@/features/agent/family-ai-pack-api", () => ({
  cancelFamilyAIPack: (...args: unknown[]) => mockCancelFamilyAIPack(...args),
}));

import {
  FamilyAIPackPanel,
  familyPackStatusLabel,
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
    this.tagName = ns === "http://www.w3.org/1999/xhtml" ? tag.toUpperCase() : tag;
    this.nodeName = this.tagName;
    this.namespaceURI = ns;
  }

  get textContent(): string {
    return this.childNodes.map((n) => (n as MiniElement | MiniText).textContent ?? "").join("");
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

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(): void {}
  removeEventListener(): void {}

  getBoundingClientRect() {
    return { top: 0, left: 0, bottom: 32, right: 120, width: 120, height: 32 };
  }

  contains(other: MiniNode | null): boolean {
    if (!other) return false;
    if (other === this) return true;
    return this.childNodes.some((c) => c === other || (c instanceof MiniElement && c.contains(other)));
  }

  querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const matchTestId = selector.match(/^\[data-testid="([^"]+)"\]$/);
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (matchTestId && child.getAttribute("data-testid") === matchTestId[1]) {
            out.push(child);
          }
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  closest(): MiniElement | null {
    return null;
  }
}

class MiniDocument extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown;

  constructor() {
    super(9, null as unknown as MiniDocument);
    this.ownerDocument = this;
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
    const n = new MiniText(text, this);
    n.nodeType = 8;
    return n;
  }

  getElementById(id: string): MiniElement | null {
    const walk = (node: MiniNode): MiniElement | null => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (child.getAttribute("id") === id) return child;
          const found = walk(child);
          if (found) return found;
        }
      }
      return null;
    };
    return walk(this.body);
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

function findByTestId(root: MiniElement, testId: string): MiniElement | null {
  return root.querySelector(`[data-testid="${testId}"]`);
}

function triggerReactClick(el: MiniElement): void {
  const propsKey = Object.keys(el as unknown as Record<string, unknown>).find((k) =>
    k.startsWith("__reactProps$"),
  );
  if (!propsKey) {
    throw new Error(`No React props found on element ${el.tagName} (${el.getAttribute("data-testid")})`);
  }
  const props = (el as unknown as Record<string, { onClick?: (e: unknown) => void }>)[propsKey];
  if (typeof props?.onClick !== "function") {
    throw new Error(`Element ${el.getAttribute("data-testid")} has no onClick handler`);
  }
  props.onClick({
    preventDefault: () => {},
    stopPropagation: () => {},
    currentTarget: el,
    target: el,
  });
}

function installMiniBrowser() {
  const doc = new MiniDocument();
  const container = doc.createElement("div");
  doc.body.appendChild(container);
  const windowOpenMock = vi.fn();

  const win = {
    document: doc,
    location: { href: "http://localhost/#/parent/overview", hash: "#/parent/overview" },
    open: windowOpenMock,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
    HTMLElement: MiniElement,
    HTMLIFrameElement: MiniElement,
    SVGElement: MiniElement,
    Element: MiniElement,
    Node: MiniNode,
  };
  doc.defaultView = win;

  const g = globalThis as Record<string, unknown>;
  const prev = {
    window: g.window,
    document: g.document,
    HTMLElement: g.HTMLElement,
    HTMLIFrameElement: g.HTMLIFrameElement,
    SVGElement: g.SVGElement,
    Element: g.Element,
    Node: g.Node,
    ResizeObserver: g.ResizeObserver,
    IS_REACT_ACT_ENVIRONMENT: g.IS_REACT_ACT_ENVIRONMENT,
  };

  g.window = win;
  g.document = doc;
  g.HTMLElement = MiniElement;
  g.HTMLIFrameElement = MiniElement;
  g.SVGElement = MiniElement;
  g.Element = MiniElement;
  g.Node = MiniNode;
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  g.IS_REACT_ACT_ENVIRONMENT = true;

  return {
    container,
    windowOpenMock,
    cleanup() {
      g.window = prev.window;
      g.document = prev.document;
      g.HTMLElement = prev.HTMLElement;
      g.HTMLIFrameElement = prev.HTMLIFrameElement;
      g.SVGElement = prev.SVGElement;
      g.Element = prev.Element;
      g.Node = prev.Node;
      g.ResizeObserver = prev.ResizeObserver;
      g.IS_REACT_ACT_ENVIRONMENT = prev.IS_REACT_ACT_ENVIRONMENT;
    },
  };
}

function makePendingPack(overrides: Partial<FamilyAIPackRecord> = {}): FamilyAIPackRecord {
  const nowIso = new Date().toISOString();
  return {
    id: "pack-pending-live-1",
    schoolId: "sch-1",
    parentUserId: "par-1",
    orderNo: "FAM-20270101-9999",
    packCode: "family_boost_600k",
    packName: "家庭学期主力包",
    totalTokens: 600000,
    usedTokens: 0,
    remainingTokens: 600000,
    priceCents: 4900,
    currency: "CNY",
    paymentProvider: "stripe",
    checkoutUrl: "https://checkout.stripe.com/c/pay/cs_live_resume_9999",
    status: "pending",
    paidAt: null,
    expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString(),
    createdAt: nowIso,
    updatedAt: nowIso,
    ...overrides,
  };
}

describe("家庭 AI 加量包待支付订单续付、轮询超时刷新与服务端取消闭环", () => {
  let browser: ReturnType<typeof installMiniBrowser> | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchFamilyAIPackCatalog.mockResolvedValue({
      packs: [
        {
          packCode: "family_boost_600k",
          packName: "家庭学期主力包",
          totalTokens: 600000,
          priceCents: 4900,
          currency: "CNY",
          validDays: 90,
          recommended: true,
          description: "适合一学期家庭 AI 辅导",
          highlights: [],
        },
      ],
      gateway: { provider: "stripe", isSandbox: false, onlineCheckoutEnabled: true },
    });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    browser?.cleanup();
    browser = null;
  });

  it("familyPackStatusLabel 正确映射 cancelled 与 refund_pending 状态文案", () => {
    expect(familyPackStatusLabel("cancelled")).toBe("已取消");
    expect(familyPackStatusLabel("refund_pending")).toBe("退款处理中");
    expect(familyPackStatusLabel("pending")).toBe("待支付确认");
    expect(familyPackStatusLabel("active")).toBe("生效中");
  });

  it("正式环境下待支付订单支持列表行内站内续付、轮询 40 次超时显式提示与手动刷新激活", async () => {
    const pendingPack = makePendingPack();
    const activePack: FamilyAIPackRecord = {
      ...pendingPack,
      status: "active",
      paidAt: new Date().toISOString(),
    };
    mockFetchMyFamilyAIPacks.mockResolvedValue({ packs: [pendingPack] });

    const onPurchased = vi.fn();
    browser = installMiniBrowser();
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

    // 预热懒加载 InAppWebPreviewDialog
    await import("@/features/shared/InAppWebPreviewDialog");

    // 1. 列表行内展示「前往收银台」「刷新状态」「取消订单」
    const resumeBtn = findByTestId(
      browser.container,
      `resume-family-pack-checkout-btn-${pendingPack.id}`,
    );
    const rowRefreshBtn = findByTestId(browser.container, `refresh-family-pack-btn-${pendingPack.id}`);
    const cancelBtn = findByTestId(browser.container, `cancel-family-pack-btn-${pendingPack.id}`);
    expect(resumeBtn).not.toBeNull();
    expect(rowRefreshBtn).not.toBeNull();
    expect(cancelBtn).not.toBeNull();

    vi.useFakeTimers();
    try {
      // 2. 点击行内「前往收银台」在站内打开 InAppWebPreviewDialog 且不调用 window.open
      await act(async () => {
        triggerReactClick(resumeBtn!);
        await Promise.resolve();
      });
      for (let i = 0; i < 6; i += 1) {
        if (findByTestId(browser.container, "family-ai-pack-checkout-dialog")) break;
        await act(async () => {
          await Promise.resolve();
        });
      }

      expect(browser.windowOpenMock).not.toHaveBeenCalled();
      const checkoutDialog = findByTestId(browser.container, "family-ai-pack-checkout-dialog");
      expect(checkoutDialog).not.toBeNull();
      const iframe = findByTestId(browser.container, "family-ai-pack-checkout-dialog-iframe");
      expect(iframe?.getAttribute("src")).toBe(pendingPack.checkoutUrl);

      // 3. 推进超过 40 次轮询（41 * 3000ms），触发超时提示且停止自动轮询
      await act(async () => {
        await vi.advanceTimersByTimeAsync(41 * 3000);
        await Promise.resolve();
      });

      const timeoutHint = findByTestId(browser.container, "family-pack-poll-timeout-hint");
      expect(timeoutHint).not.toBeNull();
      expect(timeoutHint?.textContent).toContain("支付结果确认较慢，如已完成付款请点击刷新状态");

      const callsAtTimeout = mockFetchMyFamilyAIPacks.mock.calls.length;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9000);
      });
      expect(mockFetchMyFamilyAIPacks.mock.calls.length).toBe(callsAtTimeout);

      // 4. 点击横幅「刷新状态」拉取最新状态并激活订单
      mockFetchMyFamilyAIPacks.mockResolvedValueOnce({ packs: [activePack] });
      const bannerRefreshBtn = findByTestId(browser.container, "refresh-pending-family-pack-btn");
      expect(bannerRefreshBtn).not.toBeNull();
      await act(async () => {
        triggerReactClick(bannerRefreshBtn!);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(findByTestId(browser.container, "family-pack-pending-banner")).toBeNull();
      expect(findByTestId(browser.container, "family-ai-pack-checkout-dialog")).toBeNull();
      const rowAfter = findByTestId(browser.container, `family-pack-receipt-${pendingPack.id}`);
      expect(rowAfter?.textContent).toContain("生效中");
      expect(onPurchased).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("待支付订单经居中 AlertDialog 二次确认后调用 cancelFamilyAIPack 并更新为「已取消」", async () => {
    const pendingPack = makePendingPack({ id: "pack-cancel-ui-1", orderNo: "FAM-20270101-7777" });
    const cancelledPack: FamilyAIPackRecord = {
      ...pendingPack,
      status: "cancelled",
    };
    mockFetchMyFamilyAIPacks.mockResolvedValue({ packs: [pendingPack] });
    mockCancelFamilyAIPack.mockResolvedValue({ pack: cancelledPack });

    browser = installMiniBrowser();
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

    // 1. 点击「取消订单」弹出居中二次确认框，不立即发起请求
    const cancelBtn = findByTestId(browser.container, `cancel-family-pack-btn-${pendingPack.id}`);
    expect(cancelBtn).not.toBeNull();
    await act(async () => {
      triggerReactClick(cancelBtn!);
    });
    expect(mockCancelFamilyAIPack).not.toHaveBeenCalled();
    const confirmDialog = findByTestId(browser.container, "family-pack-cancel-confirm-dialog");
    expect(confirmDialog).not.toBeNull();
    expect(confirmDialog?.textContent).toContain("FAM-20270101-7777");

    // 2. 点击「暂不取消」关闭弹窗且不发请求
    const dismissBtn = findByTestId(browser.container, "family-pack-cancel-dismiss-btn");
    await act(async () => {
      triggerReactClick(dismissBtn!);
    });
    expect(findByTestId(browser.container, "family-pack-cancel-confirm-dialog")).toBeNull();
    expect(mockCancelFamilyAIPack).not.toHaveBeenCalled();

    // 3. 再次点击「取消订单」并点击「确认取消」
    await act(async () => {
      triggerReactClick(cancelBtn!);
    });
    const confirmBtn = findByTestId(browser.container, "family-pack-cancel-confirm-btn");
    expect(confirmBtn).not.toBeNull();
    await act(async () => {
      triggerReactClick(confirmBtn!);
      await new Promise((r) => setTimeout(r, 0));
    });

    expect(mockCancelFamilyAIPack).toHaveBeenCalledTimes(1);
    expect(mockCancelFamilyAIPack).toHaveBeenCalledWith(pendingPack.id);
    const rowAfter = findByTestId(browser.container, `family-pack-receipt-${pendingPack.id}`);
    expect(rowAfter?.textContent).toContain("已取消");
    expect(
      findByTestId(browser.container, `resume-family-pack-checkout-btn-${pendingPack.id}`),
    ).toBeNull();
    expect(findByTestId(browser.container, `cancel-family-pack-btn-${pendingPack.id}`)).toBeNull();
  });

  it("非家长角色严禁渲染家庭 AI 加量包面板，且源码不包含 window.open 或 target=_blank", async () => {
    browser = installMiniBrowser();
    root = createRoot(browser.container as unknown as HTMLElement);

    for (const forbiddenRole of ["student", "teacher"] as const) {
      await act(async () => {
        root!.render(
          createElement(FamilyAIPackPanel, {
            active: true,
            role: forbiddenRole,
            isSandbox: false,
          }),
        );
      });
      expect(findByTestId(browser.container, "family-ai-pack-panel")).toBeNull();
    }

    const src = readFileSync(
      resolve(process.cwd(), "src/client/features/agent/FamilyAIPackDialog.tsx"),
      "utf8",
    );
    expect(src).not.toContain("window.open");
    expect(src).not.toContain('target="_blank"');
  });
});
