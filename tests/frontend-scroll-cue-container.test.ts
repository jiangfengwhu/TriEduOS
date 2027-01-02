import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RichMarkdownMathCore } from "@/components/ui/rich-markdown-math-core";
import {
  ScrollCueContainer,
  attachScrollCueToElement,
  useScrollCue,
  type ScrollCueDirection,
  type ScrollCueState,
} from "@/components/ui/scroll-cue-container";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open?: boolean; children?: React.ReactNode }) =>
    open ? createElement("div", { "data-slot": "dialog-mock" }, children) : null,
  DialogContent: ({
    children,
    ...props
  }: React.ComponentProps<"div">) =>
    createElement("div", { "data-slot": "dialog-content", ...props }, children),
  DialogHeader: ({
    children,
    ...props
  }: React.ComponentProps<"div">) =>
    createElement("div", { "data-slot": "dialog-header", ...props }, children),
  DialogTitle: ({
    children,
    ...props
  }: React.ComponentProps<"h2">) =>
    createElement("h2", { "data-slot": "dialog-title", ...props }, children),
  DialogDescription: ({
    children,
    ...props
  }: React.ComponentProps<"p">) =>
    createElement("p", { "data-slot": "dialog-description", ...props }, children),
  DialogFooter: ({
    children,
    ...props
  }: React.ComponentProps<"div">) =>
    createElement("div", { "data-slot": "dialog-footer", ...props }, children),
  DialogBody: ({
    children,
    ...props
  }: React.ComponentProps<"div">) =>
    createElement("div", { "data-slot": "dialog-body", ...props }, children),
}));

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
    setProperty(key: string, val: string) {
      this[key] = val;
    },
    removeProperty(key: string) {
      delete this[key];
    },
  };
  scrollLeft = 0;
  scrollTop = 0;
  clientWidth = 400;
  scrollWidth = 400;
  clientHeight = 300;
  scrollHeight = 300;
  scrollByCalls: Array<ScrollToOptions> = [];
  listenerOptions: Array<{ type: string; options?: AddEventListenerOptions | boolean }> = [];
  private listeners = new Map<string, Set<Listener>>();

  scrollBy(options: ScrollToOptions): void {
    this.scrollByCalls.push(options);
    const deltaX = typeof options.left === "number" ? options.left : 0;
    const maxScrollLeft = Math.max(0, this.scrollWidth - this.clientWidth);
    this.scrollLeft = Math.max(0, Math.min(maxScrollLeft, this.scrollLeft + deltaX));
    this.dispatchEvent({ type: "scroll" });
  }

  constructor(tag: string, ownerDocument: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ownerDocument);
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.namespaceURI = ns;
  }

  get firstElementChild(): MiniElement | null {
    for (const c of this.childNodes) {
      if (c instanceof MiniElement) return c;
    }
    return null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  get className(): string {
    return this.attributes.get("class") ?? "";
  }

  set className(val: string) {
    this.attributes.set("class", String(val ?? ""));
  }

  get classList() {
    return {
      add: (...tokens: string[]) => {
        const set = new Set((this.getAttribute("class") ?? "").split(/\s+/).filter(Boolean));
        for (const t of tokens) {
          if (t) set.add(t);
        }
        this.setAttribute("class", Array.from(set).join(" "));
      },
      remove: (...tokens: string[]) => {
        const set = new Set((this.getAttribute("class") ?? "").split(/\s+/).filter(Boolean));
        for (const t of tokens) {
          set.delete(t);
        }
        this.setAttribute("class", Array.from(set).join(" "));
      },
      contains: (token: string) => {
        return (this.getAttribute("class") ?? "").split(/\s+/).includes(token);
      },
    };
  }

  getBoundingClientRect() {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: this.clientHeight,
      right: this.clientWidth,
      width: this.clientWidth,
      height: this.clientHeight,
      toJSON() {
        return this;
      },
    };
  }

  contains(target: MiniNode | null): boolean {
    let cur: MiniNode | null = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  focus(): void {}

  closest(selector: string): MiniElement | null {
    const matchesSelector = (node: MiniElement): boolean => {
      if (selector === "[dir]" && node.hasAttribute("dir")) return true;
      if (selector.startsWith(".") && node.classList.contains(selector.slice(1))) return true;
      const attrMatch = selector.match(/^\[([^=\]]+)="([^"]+)"\]$/);
      if (attrMatch && node.getAttribute(attrMatch[1]) === attrMatch[2]) return true;
      return false;
    };
    if (matchesSelector(this)) return this;
    let cur: MiniNode | null = this.parentNode;
    while (cur) {
      if (cur instanceof MiniElement && matchesSelector(cur)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): MiniElement[] {
    const results: MiniElement[] = [];
    const match = (el: MiniElement): boolean => {
      if (selector.startsWith(".")) {
        return el.classList.contains(selector.slice(1));
      }
      const attrMatch = selector.match(/^\[([^=\]]+)="([^"]+)"\]$/);
      if (attrMatch) {
        return el.getAttribute(attrMatch[1]) === attrMatch[2];
      }
      return el.tagName.toLowerCase() === selector.toLowerCase();
    };
    const walk = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (match(child)) results.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return results;
  }

  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  getListenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  addEventListener(
    type: string,
    fn: Listener,
    options?: AddEventListenerOptions | boolean,
  ): void {
    this.listenerOptions.push({ type, options });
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

  createComment(_data: string): MiniNode {
    return new MiniNode(8, this);
  }

  addEventListener(): void {}
  removeEventListener(): void {}

  querySelectorAll(selector: string): MiniElement[] {
    return this.documentElement.querySelectorAll(selector);
  }

  querySelector(selector: string): MiniElement | null {
    return this.documentElement.querySelector(selector);
  }

  getElementById(id: string): MiniElement | null {
    return this.documentElement.findByAttr("id", id);
  }
}

describe("ScrollCueContainer 溢出状态检测与边缘渐隐切换", () => {
  let miniDoc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;
  let resizeCallbacks: Array<(entries?: unknown[]) => void> = [];
  let mutationCallbacks: Array<() => void> = [];
  let resizeObserveCalls: Array<unknown> = [];
  let resizeUnobserveCalls: Array<unknown> = [];
  let resizeObserverConstructCount = 0;
  let mutationObserverConstructCount = 0;
  let mutationObserveCalls: Array<{ target: unknown; options?: MutationObserverInit }> = [];
  let windowResizeListeners: Set<() => void> = new Set();
  let windowResizeAddCount = 0;
  let rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  let cancelledRafIds: Array<number> = [];
  let rafNextId = 1;

  const flushRaf = () => {
    const entries = rafQueue.splice(0, rafQueue.length);
    for (const entry of entries) {
      entry.cb(16);
    }
  };

  beforeEach(() => {
    resizeCallbacks = [];
    mutationCallbacks = [];
    resizeObserveCalls = [];
    resizeUnobserveCalls = [];
    resizeObserverConstructCount = 0;
    mutationObserverConstructCount = 0;
    mutationObserveCalls = [];
    windowResizeListeners = new Set();
    windowResizeAddCount = 0;
    rafQueue = [];
    cancelledRafIds = [];
    rafNextId = 1;

    miniDoc = new MiniDocument();
    const miniWindow = {
      document: miniDoc,
      navigator: { userAgent: "node-vitest" },
      HTMLIFrameElement: class {},
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: (type: string, fn: () => void) => {
        if (type === "resize") {
          windowResizeAddCount += 1;
          windowResizeListeners.add(fn);
        }
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === "resize") windowResizeListeners.delete(fn);
      },
    };
    miniDoc.defaultView = miniWindow;

    class MockResizeObserver {
      private cb: (entries?: unknown[]) => void;
      constructor(cb: (entries?: unknown[]) => void) {
        this.cb = cb;
        resizeObserverConstructCount += 1;
        resizeCallbacks.push(cb);
      }
      observe(target: unknown) {
        resizeObserveCalls.push(target);
      }
      unobserve(target: unknown) {
        resizeUnobserveCalls.push(target);
      }
      disconnect() {
        resizeCallbacks = resizeCallbacks.filter((fn) => fn !== this.cb);
      }
    }

    class MockMutationObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
        mutationObserverConstructCount += 1;
        mutationCallbacks.push(cb);
      }
      observe(target: unknown, options?: MutationObserverInit) {
        mutationObserveCalls.push({ target, options });
      }
      disconnect() {
        mutationCallbacks = mutationCallbacks.filter((fn) => fn !== this.cb);
      }
    }

    const g = globalThis as unknown as Record<string, unknown>;
    g.window = miniWindow;
    g.document = miniDoc;
    g.Node = MiniNode;
    g.Element = MiniElement;
    g.HTMLElement = MiniElement;
    g.HTMLIFrameElement = class {};
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.ResizeObserver = MockResizeObserver;
    g.MutationObserver = MockMutationObserver;
    g.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = rafNextId++;
      rafQueue.push({ id, cb });
      return id;
    };
    g.cancelAnimationFrame = (id: number) => {
      cancelledRafIds.push(id);
    };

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
    const g = globalThis as unknown as Record<string, unknown>;
    delete g.window;
    delete g.document;
    delete g.Node;
    delete g.Element;
    delete g.HTMLElement;
    delete g.HTMLIFrameElement;
    delete g.IS_REACT_ACT_ENVIRONMENT;
    delete g.ResizeObserver;
    delete g.MutationObserver;
    delete g.requestAnimationFrame;
    delete g.cancelAnimationFrame;
  });

  it("横向滚动容器在无溢出、起点溢出、中间位置与滚动末端正确切换渐隐状态，并在首次滚动后淡出徽标", async () => {
    const onState = vi.fn<(s: ScrollCueState) => void>();

    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          {
            direction: "horizontal",
            showHorizontalHint: true,
            hintLabel: "左右滑动查看全部列",
            onScrollStateChange: onState,
          },
          createElement("div", null, "宽表内容"),
        ),
      );
    });

    const viewport = container.findByAttr("data-slot", "scroll-cue-viewport")!;
    const hint = container.findByAttr("data-slot", "scroll-cue-hint")!;

    // 确认使用被动 scroll 监听
    expect(
      viewport.listenerOptions.some(
        (item) =>
          item.type === "scroll" &&
          typeof item.options === "object" &&
          item.options?.passive === true,
      ),
    ).toBe(true);

    // 初始无溢出：左右均为 false，不开启 mask，徽标隐藏
    expect(viewport.getAttribute("data-can-scroll-left")).toBe("false");
    expect(viewport.getAttribute("data-can-scroll-right")).toBe("false");
    expect(viewport.getAttribute("data-has-x-mask")).toBe("false");
    expect(hint.getAttribute("data-visible")).toBe("false");

    // 模拟 ResizeObserver 检测到内容宽于视口（起点溢出）
    viewport.clientWidth = 400;
    viewport.scrollWidth = 900;
    viewport.scrollLeft = 0;
    await act(async () => {
      for (const cb of resizeCallbacks) cb();
      flushRaf();
    });

    expect(viewport.getAttribute("data-can-scroll-left")).toBe("false");
    expect(viewport.getAttribute("data-can-scroll-right")).toBe("true");
    expect(viewport.getAttribute("data-has-x-mask")).toBe("true");
    expect(hint.getAttribute("data-visible")).toBe("true");

    // 横向滚动到中间位置：左右同时开启渐隐，首次滚动后徽标淡出
    viewport.scrollLeft = 220;
    await act(async () => {
      viewport.dispatchEvent({ type: "scroll" });
      flushRaf();
    });

    expect(viewport.getAttribute("data-can-scroll-left")).toBe("true");
    expect(viewport.getAttribute("data-can-scroll-right")).toBe("true");
    expect(hint.getAttribute("data-visible")).toBe("false");

    // 滚动到最右末端：仅左侧保留渐隐，右侧自动消隐
    viewport.scrollLeft = 500;
    await act(async () => {
      viewport.dispatchEvent({ type: "scroll" });
      flushRaf();
    });

    expect(viewport.getAttribute("data-can-scroll-left")).toBe("true");
    expect(viewport.getAttribute("data-can-scroll-right")).toBe("false");
    expect(onState).toHaveBeenLastCalledWith({
      left: true,
      right: false,
      top: false,
      bottom: false,
    });
  });

  it("纵向与双向滚动容器能独立追踪上下与左右边界状态", async () => {
    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          { direction: "both" },
          createElement("div", null, "双向内容"),
        ),
      );
    });

    const viewport = container.findByAttr("data-slot", "scroll-cue-viewport")!;
    viewport.clientWidth = 300;
    viewport.scrollWidth = 700;
    viewport.clientHeight = 200;
    viewport.scrollHeight = 600;
    viewport.scrollLeft = 0;
    viewport.scrollTop = 100;

    await act(async () => {
      for (const cb of resizeCallbacks) cb();
      flushRaf();
    });

    expect(viewport.getAttribute("data-can-scroll-left")).toBe("false");
    expect(viewport.getAttribute("data-can-scroll-right")).toBe("true");
    expect(viewport.getAttribute("data-can-scroll-top")).toBe("true");
    expect(viewport.getAttribute("data-can-scroll-bottom")).toBe("true");
    expect(viewport.getAttribute("data-has-x-mask")).toBe("true");
    expect(viewport.getAttribute("data-has-y-mask")).toBe("true");

    // 纵向滚动到底部
    viewport.scrollTop = 400;
    await act(async () => {
      viewport.dispatchEvent({ type: "scroll" });
      flushRaf();
    });

    expect(viewport.getAttribute("data-can-scroll-top")).toBe("true");
    expect(viewport.getAttribute("data-can-scroll-bottom")).toBe("false");
  });

  it("动态追加与删除多个子元素后实时刷新 data-can-scroll-right 与 data-can-scroll-bottom", async () => {
    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          { direction: "both" },
          createElement("div", { key: "1" }, "条目 1"),
        ),
      );
    });

    const viewport = container.findByAttr("data-slot", "scroll-cue-viewport")!;
    expect(viewport.getAttribute("data-can-scroll-right")).toBe("false");
    expect(viewport.getAttribute("data-can-scroll-bottom")).toBe("false");

    // 模拟异步加载追加多个子项导致横向与纵向同时溢出
    viewport.clientWidth = 320;
    viewport.scrollWidth = 840;
    viewport.clientHeight = 200;
    viewport.scrollHeight = 520;
    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          { direction: "both" },
          createElement("div", { key: "1" }, "条目 1"),
          createElement("div", { key: "2" }, "条目 2"),
          createElement("div", { key: "3" }, "条目 3"),
        ),
      );
      for (const cb of mutationCallbacks) cb();
      flushRaf();
    });

    expect(viewport.getAttribute("data-can-scroll-right")).toBe("true");
    expect(viewport.getAttribute("data-can-scroll-bottom")).toBe("true");

    // 模拟筛选删除子项后不再溢出
    viewport.scrollWidth = 320;
    viewport.scrollHeight = 180;
    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          { direction: "both" },
          createElement("div", { key: "1" }, "条目 1"),
        ),
      );
      for (const cb of mutationCallbacks) cb();
      flushRaf();
    });

    expect(viewport.getAttribute("data-can-scroll-right")).toBe("false");
    expect(viewport.getAttribute("data-can-scroll-bottom")).toBe("false");
  });

  it("点击左右翻页按钮可平滑滚动 scrollLeft 并按边界显隐按钮", async () => {
    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          { direction: "horizontal" },
          createElement("div", null, "宽卡片条"),
        ),
      );
    });

    const viewport = container.findByAttr("data-slot", "scroll-cue-viewport")!;
    viewport.clientWidth = 300;
    viewport.scrollWidth = 760;
    viewport.scrollLeft = 0;

    await act(async () => {
      for (const cb of resizeCallbacks) cb();
      flushRaf();
    });

    // 起点仅显示右翻按钮
    expect(container.findByAttr("data-slot", "scroll-cue-prev")).toBeNull();
    const nextBtn = container.findByAttr("data-slot", "scroll-cue-next");
    expect(nextBtn).not.toBeNull();
    expect(nextBtn?.getAttribute("aria-label")).toBe("向右滚动查看更多");

    // 通过 React props 触发点击右翻按钮
    const clickPropKey = Object.keys(nextBtn as unknown as Record<string, unknown>).find((k) =>
      k.startsWith("__reactProps$"),
    );
    const nextProps = clickPropKey
      ? ((nextBtn as unknown as Record<string, { onClick?: () => void }>)[clickPropKey])
      : undefined;

    await act(async () => {
      nextProps?.onClick?.();
      flushRaf();
    });

    expect(viewport.scrollByCalls.length).toBe(1);
    expect(viewport.scrollByCalls[0]).toEqual({ left: 216, behavior: "smooth" });
    expect(viewport.scrollLeft).toBe(216);
    expect(viewport.getAttribute("data-can-scroll-left")).toBe("true");
    expect(viewport.getAttribute("data-can-scroll-right")).toBe("true");

    // 中间位置同时显示左翻与右翻按钮
    const prevBtn = container.findByAttr("data-slot", "scroll-cue-prev");
    expect(prevBtn).not.toBeNull();
    expect(prevBtn?.getAttribute("aria-label")).toBe("向左滚动查看更多");

    const prevPropKey = Object.keys(prevBtn as unknown as Record<string, unknown>).find((k) =>
      k.startsWith("__reactProps$"),
    );
    const prevProps = prevPropKey
      ? ((prevBtn as unknown as Record<string, { onClick?: () => void }>)[prevPropKey])
      : undefined;

    await act(async () => {
      prevProps?.onClick?.();
      flushRaf();
    });

    expect(viewport.scrollByCalls[1]).toEqual({ left: -216, behavior: "smooth" });
    expect(viewport.scrollLeft).toBe(0);
    expect(container.findByAttr("data-slot", "scroll-cue-prev")).toBeNull();
  });

  it("微小 8px 以内横向溢出容差不误触发右翻箭头，且翻页按钮采用非绝对定位防压字", async () => {
    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          { direction: "horizontal" },
          createElement("div", null, "多子女标签条"),
        ),
      );
    });

    const viewport = container.findByAttr("data-slot", "scroll-cue-viewport")!;
    viewport.clientWidth = 360;
    viewport.scrollWidth = 366; // 仅 6px 抖动，不应误触发箭头
    viewport.scrollLeft = 0;

    await act(async () => {
      for (const cb of resizeCallbacks) cb();
      flushRaf();
    });

    expect(viewport.getAttribute("data-can-scroll-right")).toBe("false");
    expect(container.findByAttr("data-slot", "scroll-cue-next")).toBeNull();

    // 真实溢出（> 8px）时显示非覆盖式按钮
    viewport.scrollWidth = 480;
    await act(async () => {
      for (const cb of resizeCallbacks) cb();
      flushRaf();
    });

    const nextBtn = container.findByAttr("data-slot", "scroll-cue-next");
    expect(nextBtn).not.toBeNull();
    expect(nextBtn?.getAttribute("class")).not.toContain("absolute");
    expect(nextBtn?.getAttribute("class")).toContain("shrink-0");
  });

  it("高频父组件重渲染与单帧内多次触发 scroll/ResizeObserver/resize 时，提交阶段 0 次同步布局读取且每帧最多测量 1 次", async () => {
    const spyGeometryReads = (el: MiniElement) => {
      let scrollWidthValue = el.scrollWidth;
      let readCount = 0;
      Object.defineProperty(el, "scrollWidth", {
        configurable: true,
        get() {
          readCount += 1;
          return scrollWidthValue;
        },
        set(val: number) {
          scrollWidthValue = val;
        },
      });
      return {
        get count() {
          return readCount;
        },
        reset() {
          readCount = 0;
        },
      };
    };

    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          { direction: "horizontal" },
          createElement("div", null, "初始内容"),
        ),
      );
    });

    const viewport = container.findByAttr("data-slot", "scroll-cue-viewport")!;
    // 挂载阶段仅排队 RAF，尚未 flush 前不应执行同步布局读取
    expect(rafQueue.length).toBe(1);

    const readSpy = spyGeometryReads(viewport);
    await act(async () => {
      flushRaf();
    });
    expect(readSpy.count).toBe(1);
    readSpy.reset();

    // 连续 5 次父组件重渲染（模拟输入打字或 AI 流式输出）：
    // React 提交阶段同步读取次数必须为 0，且在具备 RO/MO 时不额外排队 RAF
    for (let i = 1; i <= 5; i += 1) {
      await act(async () => {
        root?.render(
          createElement(
            ScrollCueContainer,
            { direction: "horizontal" },
            createElement("div", null, `流式片段 ${i}`),
          ),
        );
      });
    }
    expect(readSpy.count).toBe(0);
    expect(rafQueue.length).toBe(0);

    // 同一帧内高频触发 scroll、ResizeObserver 与 window.resize
    viewport.clientWidth = 300;
    viewport.scrollWidth = 900;
    viewport.scrollLeft = 100;

    await act(async () => {
      viewport.dispatchEvent({ type: "scroll" });
      viewport.dispatchEvent({ type: "scroll" });
      viewport.dispatchEvent({ type: "scroll" });
      for (const cb of resizeCallbacks) {
        cb();
        cb();
      }
      for (const fn of windowResizeListeners) {
        fn();
        fn();
      }
    });

    // flush 前仍为 0 次读取，且仅排队 1 个 RAF 帧任务
    expect(readSpy.count).toBe(0);
    expect(rafQueue.length).toBe(1);

    await act(async () => {
      flushRaf();
    });

    // 整个帧内合并为恰好 1 次几何测量
    expect(readSpy.count).toBe(1);
    expect(viewport.getAttribute("data-can-scroll-left")).toBe("true");
    expect(viewport.getAttribute("data-can-scroll-right")).toBe("true");
  });

  it("不再创建逐实例 MutationObserver，单一内容包装节点最多额外观察 1 个子节点且批量插入 200 子节点不触发 O(N) ro.observe", async () => {
    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          { direction: "vertical" },
          createElement(
            "div",
            { key: "msg-1" },
            createElement("span", null, "初始流式文本"),
          ),
        ),
      );
      flushRaf();
    });

    expect(mutationObserverConstructCount).toBe(0);
    expect(mutationObserveCalls.length).toBe(0);
    // 仅观察视口自身 + 单一内容包装子节点（共 2 次 observe）
    expect(resizeObserverConstructCount).toBe(1);
    expect(resizeObserveCalls.length).toBe(2);

    const initialObserveCount = resizeObserveCalls.length;
    const initialUnobserveCount = resizeUnobserveCalls.length;

    // 深层文本节点更新不触发任何 ResizeObserver 集合重建
    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          { direction: "vertical" },
          createElement(
            "div",
            { key: "msg-1" },
            createElement("span", null, "初始流式文本 + 追加第 1 段 + 追加第 2 段"),
          ),
        ),
      );
    });

    expect(resizeObserveCalls.length).toBe(initialObserveCount);
    expect(resizeUnobserveCalls.length).toBe(initialUnobserveCount);

    // 批量插入 200 个直接子节点：不创建 MutationObserver，也不对 200 个子节点调用 ro.observe
    const manyChildren = Array.from({ length: 200 }, (_, idx) =>
      createElement("div", { key: `row-${idx}` }, `条目 ${idx}`),
    );
    await act(async () => {
      root?.render(
        createElement(ScrollCueContainer, { direction: "vertical" }, ...manyChildren),
      );
      flushRaf();
    });

    expect(mutationObserverConstructCount).toBe(0);
    expect(resizeObserveCalls.length).toBe(initialObserveCount);
    // 原单一包装子节点被退订，仅保留对滚动视口自身的观察
    expect(resizeUnobserveCalls.length).toBe(initialUnobserveCount + 1);
  });

  it("多实例同帧请求同步时模块级调度器先集中读取再集中写入，卸载后无残留回调执行", async () => {
    const executionOrder: string[] = [];
    const onStateA = vi.fn<(s: ScrollCueState) => void>(() => {
      executionOrder.push("write:A");
    });
    const onStateB = vi.fn<(s: ScrollCueState) => void>(() => {
      executionOrder.push("write:B");
    });

    const renderTwo = (showB: boolean) =>
      createElement(
        "div",
        null,
        createElement(
          ScrollCueContainer,
          {
            direction: "horizontal",
            id: "inst-a",
            onScrollStateChange: onStateA,
          },
          createElement("div", null, "实例 A"),
        ),
        showB
          ? createElement(
              ScrollCueContainer,
              {
                direction: "horizontal",
                id: "inst-b",
                onScrollStateChange: onStateB,
              },
              createElement("div", null, "实例 B"),
            )
          : null,
      );

    await act(async () => {
      root?.render(renderTwo(true));
      flushRaf();
    });

    const instA = container.findByAttr("id", "inst-a")!;
    const instB = container.findByAttr("id", "inst-b")!;
    const viewportA = instA.findByAttr("data-slot", "scroll-cue-viewport")!;
    const viewportB = instB.findByAttr("data-slot", "scroll-cue-viewport")!;

    const hookRead = (el: MiniElement, label: string) => {
      let widthVal = el.scrollWidth;
      Object.defineProperty(el, "scrollWidth", {
        configurable: true,
        get() {
          executionOrder.push(`read:${label}`);
          return widthVal;
        },
        set(val: number) {
          widthVal = val;
        },
      });
    };

    hookRead(viewportA, "A");
    hookRead(viewportB, "B");
    executionOrder.length = 0;

    viewportA.clientWidth = 300;
    viewportA.scrollWidth = 800;
    viewportB.clientWidth = 300;
    viewportB.scrollWidth = 900;

    await act(async () => {
      viewportA.dispatchEvent({ type: "scroll" });
      viewportB.dispatchEvent({ type: "scroll" });
    });

    // 两个实例共享同一个模块级 RAF 调度
    expect(rafQueue.length).toBe(1);

    await act(async () => {
      flushRaf();
    });

    // 严格先完成所有实例读操作，再执行所有实例写操作
    expect(executionOrder).toEqual(["read:A", "read:B", "write:A", "write:B"]);
    expect(onStateA).toHaveBeenCalledTimes(1);
    expect(onStateB).toHaveBeenCalledTimes(1);

    // 同帧内两个实例排队同步后，在 RAF 执行前卸载实例 B
    executionOrder.length = 0;
    viewportA.scrollLeft = 120;
    viewportB.scrollLeft = 120;

    await act(async () => {
      viewportA.dispatchEvent({ type: "scroll" });
      viewportB.dispatchEvent({ type: "scroll" });
    });

    await act(async () => {
      root?.render(renderTwo(false));
    });

    await act(async () => {
      flushRaf();
    });

    // 实例 B 已卸载，不得再触发读或写回调；实例 A 正常更新
    expect(executionOrder).toEqual(["read:A", "write:A"]);
    expect(onStateB).toHaveBeenCalledTimes(1);

    // 当最后一个实例也卸载时，挂起的共享 RAF 应被取消
    viewportA.scrollLeft = 200;
    await act(async () => {
      viewportA.dispatchEvent({ type: "scroll" });
    });
    const pendingRafId = rafQueue[0]?.id;
    expect(pendingRafId).toBeDefined();

    await act(async () => {
      root?.unmount();
      root = null;
    });

    expect(cancelledRafIds).toContain(pendingRafId);
  });

  it("在缺少 requestAnimationFrame 或 ResizeObserver/MutationObserver 的降级环境下仍能正确更新状态", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const savedRaf = g.requestAnimationFrame;
    const savedCancelRaf = g.cancelAnimationFrame;
    const savedRO = g.ResizeObserver;
    const savedMO = g.MutationObserver;

    // 1. 无 ResizeObserver / MutationObserver 时，children 变化通过 RAF 合批更新
    delete g.ResizeObserver;
    delete g.MutationObserver;

    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          { direction: "horizontal" },
          createElement("div", { key: "1" }, "项 1"),
        ),
      );
      flushRaf();
    });

    const viewport = container.findByAttr("data-slot", "scroll-cue-viewport")!;
    viewport.clientWidth = 300;
    viewport.scrollWidth = 750;

    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          { direction: "horizontal" },
          createElement("div", { key: "1" }, "项 1"),
          createElement("div", { key: "2" }, "项 2"),
        ),
      );
    });

    // 尚未 flush 前处于排队状态，flush 后正确更新
    expect(rafQueue.length).toBe(1);
    expect(viewport.getAttribute("data-can-scroll-right")).toBe("false");

    await act(async () => {
      flushRaf();
    });
    expect(viewport.getAttribute("data-can-scroll-right")).toBe("true");

    // 2. 无 requestAnimationFrame 时同步回退
    delete g.requestAnimationFrame;
    delete g.cancelAnimationFrame;

    viewport.scrollLeft = 200;
    await act(async () => {
      viewport.dispatchEvent({ type: "scroll" });
    });
    expect(viewport.getAttribute("data-can-scroll-left")).toBe("true");

    // 恢复全局 mock
    g.requestAnimationFrame = savedRaf;
    g.cancelAnimationFrame = savedCancelRaf;
    g.ResizeObserver = savedRO;
    g.MutationObserver = savedMO;
  });

  it("useScrollCue 直接绑定现有滚动节点，支持横纵方向检测、enabled 开关与卸载清理", async () => {
    function DemoScrollHost({
      direction = "horizontal",
      enabled = true,
      onChange,
    }: {
      direction?: ScrollCueDirection;
      enabled?: boolean;
      onChange?: (state: ScrollCueState) => void;
    }) {
      const scrollCue = useScrollCue<HTMLDivElement>(direction, {
        enabled,
        onScrollStateChange: onChange,
      });
      return createElement(
        "div",
        {
          ref: scrollCue.ref,
          "data-slot": "hook-host",
          ...scrollCue.scrollCueProps,
        },
        "内容",
      );
    }

    const onChange = vi.fn<(s: ScrollCueState) => void>();
    await act(async () => {
      root?.render(
        createElement(DemoScrollHost, {
          direction: "horizontal",
          enabled: true,
          onChange,
        }),
      );
      flushRaf();
    });

    const host = container.findByAttr("data-slot", "hook-host")!;
    expect(host.classList.contains("ll-scroll-cue-viewport")).toBe(true);
    expect(host.getAttribute("data-has-x-mask")).toBe("false");
    expect(host.getListenerCount("scroll")).toBe(1);

    host.clientWidth = 300;
    host.scrollWidth = 720;
    host.scrollLeft = 0;
    await act(async () => {
      for (const cb of resizeCallbacks) cb();
      flushRaf();
    });
    expect(host.getAttribute("data-can-scroll-right")).toBe("true");
    expect(host.getAttribute("data-has-x-mask")).toBe("true");

    // 切换 enabled=false 时清空状态并移除监听
    await act(async () => {
      root?.render(
        createElement(DemoScrollHost, {
          direction: "horizontal",
          enabled: false,
          onChange,
        }),
      );
      flushRaf();
    });
    expect(host.classList.contains("ll-scroll-cue-viewport")).toBe(false);
    expect(host.getAttribute("data-can-scroll-right")).toBe("false");
    expect(host.getAttribute("data-has-x-mask")).toBe("false");
    expect(host.getListenerCount("scroll")).toBe(0);

    // 切换为 vertical + enabled=true 时正确追踪纵向边界
    host.clientHeight = 200;
    host.scrollHeight = 560;
    host.scrollTop = 40;
    await act(async () => {
      root?.render(
        createElement(DemoScrollHost, {
          direction: "vertical",
          enabled: true,
          onChange,
        }),
      );
    });
    await act(async () => {
      flushRaf();
    });
    expect(host.classList.contains("ll-scroll-cue-viewport")).toBe(true);
    expect(host.getAttribute("data-can-scroll-top")).toBe("true");
    expect(host.getAttribute("data-can-scroll-bottom")).toBe("true");
    expect(host.getAttribute("data-has-y-mask")).toBe("true");
    expect(host.getAttribute("data-has-x-mask")).toBe("false");
  });

  it("Table 容器内置横向 ScrollCue，保留负边距 -m-3 p-3 与 sticky 表头且起点不遮挡首列", async () => {
    await act(async () => {
      root?.render(
        createElement(
          Table,
          { sticky: true },
          createElement(
            TableHeader,
            null,
            createElement(
              TableRow,
              null,
              createElement(TableHead, null, "姓名"),
              createElement(TableHead, null, "语文"),
              createElement(TableHead, null, "数学"),
            ),
          ),
          createElement(
            TableBody,
            null,
            createElement(
              TableRow,
              null,
              createElement(TableCell, null, "林同学"),
              createElement(TableCell, null, "95"),
              createElement(TableCell, null, "98"),
            ),
          ),
        ),
      );
      flushRaf();
    });

    const tableContainer = container.findByAttr("data-slot", "table-container")!;
    const tableEl = container.findByAttr("data-slot", "table")!;
    expect(tableContainer.classList.contains("ll-scroll-cue-viewport")).toBe(true);
    expect(tableContainer.className).toContain("-m-3");
    expect(tableContainer.className).toContain("p-3");
    expect(tableEl.hasAttribute("data-sticky")).toBe(true);

    tableContainer.clientWidth = 360;
    tableContainer.scrollWidth = 760;
    tableContainer.scrollLeft = 0;
    await act(async () => {
      for (const cb of resizeCallbacks) cb();
      flushRaf();
    });

    // 起点仅右侧渐隐，左侧为 false 不吞掉首列
    expect(tableContainer.getAttribute("data-can-scroll-left")).toBe("false");
    expect(tableContainer.getAttribute("data-can-scroll-right")).toBe("true");
    expect(tableContainer.getAttribute("data-has-x-mask")).toBe("true");

    tableContainer.scrollLeft = 180;
    await act(async () => {
      tableContainer.dispatchEvent({ type: "scroll" });
      flushRaf();
    });
    expect(tableContainer.getAttribute("data-can-scroll-left")).toBe("true");
    expect(tableContainer.getAttribute("data-can-scroll-right")).toBe("true");
  });

  it("TabsList 仅在 layout='scroll' 且 orientation='horizontal' 时启用横向 ScrollCue", async () => {
    const { Tabs, TabsList, TabsTrigger } = await import("@/components/ui/tabs");
    await act(async () => {
      root?.render(
        createElement(
          Tabs,
          { defaultValue: "a", orientation: "horizontal" },
          createElement(
            TabsList,
            { layout: "scroll" },
            createElement(TabsTrigger, { value: "a" }, "标签 A"),
            createElement(TabsTrigger, { value: "b" }, "标签 B"),
          ),
        ),
      );
      flushRaf();
    });

    const scrollList = container.findByAttr("data-slot", "tabs-list")!;
    expect(scrollList.classList.contains("ll-scroll-cue-viewport")).toBe(true);
    scrollList.clientWidth = 240;
    scrollList.scrollWidth = 520;
    await act(async () => {
      for (const cb of resizeCallbacks) cb([]);
      flushRaf();
    });
    expect(scrollList.getAttribute("data-can-scroll-right")).toBe("true");
    expect(scrollList.getAttribute("data-has-x-mask")).toBe("true");

    // layout="wrap" 时不启用横向滚动提示
    await act(async () => {
      root?.render(
        createElement(
          Tabs,
          { defaultValue: "a", orientation: "horizontal" },
          createElement(
            TabsList,
            { layout: "wrap" },
            createElement(TabsTrigger, { value: "a" }, "标签 A"),
            createElement(TabsTrigger, { value: "b" }, "标签 B"),
          ),
        ),
      );
      flushRaf();
    });
    const wrapList = container.findByAttr("data-slot", "tabs-list")!;
    expect(wrapList.classList.contains("ll-scroll-cue-viewport")).toBe(false);
    expect(wrapList.getAttribute("data-has-x-mask")).toBe("false");

    // orientation="vertical" 时不启用横向滚动提示
    await act(async () => {
      root?.render(
        createElement(
          Tabs,
          { defaultValue: "a", orientation: "vertical" },
          createElement(
            TabsList,
            { layout: "scroll" },
            createElement(TabsTrigger, { value: "a" }, "标签 A"),
            createElement(TabsTrigger, { value: "b" }, "标签 B"),
          ),
        ),
      );
      flushRaf();
    });
    const verticalList = container.findByAttr("data-slot", "tabs-list")!;
    expect(verticalList.classList.contains("ll-scroll-cue-viewport")).toBe(false);
    expect(verticalList.getAttribute("data-has-x-mask")).toBe("false");
  });

  it("CodeBlock 仅在未开启 wrap 时为 code-block-pre 启用横向 ScrollCue", async () => {
    const { CodeBlock } = await import("@/components/ui/code-block");
    const longCode = "const result = computeSomethingVeryLong(alpha, beta, gamma, delta);";
    await act(async () => {
      root?.render(
        createElement(CodeBlock, {
          code: longCode,
          language: "ts",
          wrap: false,
          seed: "cb-test",
        }),
      );
      flushRaf();
    });

    const pre = container.findByAttr("data-slot", "code-block-pre")!;
    expect(pre.classList.contains("ll-scroll-cue-viewport")).toBe(true);
    pre.clientWidth = 280;
    pre.scrollWidth = 640;
    await act(async () => {
      for (const cb of resizeCallbacks) cb([]);
      flushRaf();
    });
    expect(pre.getAttribute("data-can-scroll-right")).toBe("true");
    expect(pre.getAttribute("data-has-x-mask")).toBe("true");

    // 开启 wrap=true 后自动关闭横向滚动提示
    await act(async () => {
      root?.render(
        createElement(CodeBlock, {
          code: longCode,
          language: "ts",
          wrap: true,
          seed: "cb-test",
        }),
      );
      flushRaf();
    });
    const wrappedPre = container.findByAttr("data-slot", "code-block-pre")!;
    expect(wrappedPre.classList.contains("ll-scroll-cue-viewport")).toBe(false);
    expect(wrappedPre.getAttribute("data-has-x-mask")).toBe("false");
  });

  it("RichMarkdownMathCore 为 pre、table 与动态 .katex-display 绑定横向 ScrollCue 并在卸载时彻底清理", async () => {
    const md = [
      "```ts",
      "const veryLongLine = 1 + 2 + 3 + 4 + 5 + 6 + 7 + 8 + 9;",
      "```",
      "",
      "| 列1 | 列2 | 列3 | 列4 |",
      "| --- | --- | --- | --- |",
      "| A | B | C | D |",
      "",
      "$$",
      "\\sum_{i=1}^{n} x_i^2 = \\frac{n(n+1)(2n+1)}{6}",
      "$$",
    ].join("\n");

    await act(async () => {
      root?.render(createElement(RichMarkdownMathCore, { content: md }));
      flushRaf();
    });

    const pre = container.findByAttr("data-slot", "markdown-pre")!;
    const tableWrap = container.findByAttr("data-slot", "markdown-table-container")!;
    const katexBlocks = container.querySelectorAll(".katex-display");
    expect(pre).not.toBeNull();
    expect(tableWrap).not.toBeNull();
    expect(katexBlocks.length).toBeGreaterThan(0);

    const katexEl = katexBlocks[0]!;
    expect(pre.classList.contains("ll-scroll-cue-viewport")).toBe(true);
    expect(tableWrap.classList.contains("ll-scroll-cue-viewport")).toBe(true);
    expect(katexEl.classList.contains("ll-scroll-cue-viewport")).toBe(true);
    expect(katexEl.getListenerCount("scroll")).toBe(1);

    pre.clientWidth = 240;
    pre.scrollWidth = 580;
    tableWrap.clientWidth = 240;
    tableWrap.scrollWidth = 600;
    katexEl.clientWidth = 240;
    katexEl.scrollWidth = 620;

    await act(async () => {
      for (const cb of resizeCallbacks) cb([]);
      flushRaf();
    });

    expect(pre.getAttribute("data-can-scroll-right")).toBe("true");
    expect(pre.getAttribute("data-has-x-mask")).toBe("true");
    expect(tableWrap.getAttribute("data-can-scroll-right")).toBe("true");
    expect(tableWrap.getAttribute("data-has-x-mask")).toBe("true");
    expect(katexEl.getAttribute("data-can-scroll-right")).toBe("true");
    expect(katexEl.getAttribute("data-has-x-mask")).toBe("true");

    // 卸载组件后，.katex-display 监听器与 ResizeObserver 必须全部清理
    await act(async () => {
      root?.unmount();
      root = null;
    });
    expect(katexEl.getListenerCount("scroll")).toBe(0);
    expect(resizeCallbacks.length).toBe(0);
  });

  it("attachScrollCueToElement 可直接挂载到原生 DOM 节点并在 cleanup 后零残留", () => {
    const el = miniDoc.createElement("div");
    el.clientWidth = 200;
    el.scrollWidth = 500;
    el.scrollLeft = 0;

    const cleanup = attachScrollCueToElement(el as unknown as HTMLElement, "horizontal");
    flushRaf();

    expect(el.classList.contains("ll-scroll-cue-viewport")).toBe(true);
    expect(el.getAttribute("data-can-scroll-right")).toBe("true");
    expect(el.getAttribute("data-has-x-mask")).toBe("true");
    expect(el.getListenerCount("scroll")).toBe(1);

    cleanup();
    expect(el.getListenerCount("scroll")).toBe(0);

    // 清理后再触发滚动不会更新属性
    el.scrollLeft = 200;
    el.dispatchEvent({ type: "scroll" });
    flushRaf();
    expect(el.getAttribute("data-can-scroll-left")).toBe("false");
  });

  it("并发挂载 30 个含 20 个子节点的滚动容器与命令式挂载时，共享观察器池恒定为 1 RO / 0 MO / <=60 observe / 1 window.resize，定向分发且卸载归零完整回收", async () => {
    const instances = Array.from({ length: 30 }, (_, idx) =>
      createElement(
        ScrollCueContainer,
        {
          key: `sc-${idx}`,
          id: `pool-sc-${idx}`,
          direction: "horizontal",
        },
        ...Array.from({ length: 20 }, (_, cIdx) =>
          createElement("span", { key: `c-${cIdx}` }, `单元格 ${cIdx}`),
        ),
      ),
    );

    await act(async () => {
      root?.render(createElement("div", null, ...instances));
      flushRaf();
    });

    // 30 个容器 × 20 子节点：从改造前 30 RO / 30 MO / 630+ observe / 30 window.resize 降至 1 / 0 / 30 (<=60) / 1
    expect(resizeObserverConstructCount).toBe(1);
    expect(mutationObserverConstructCount).toBe(0);
    expect(resizeObserveCalls.length).toBe(30);
    expect(resizeObserveCalls.length).toBeLessThanOrEqual(60);
    expect(windowResizeAddCount).toBe(1);
    expect(windowResizeListeners.size).toBe(1);

    // 叠加命令式 attachScrollCueToElement（含 1 个内容包装子节点）仍复用同一共享池
    const imperativeHost = miniDoc.createElement("div");
    const imperativeWrapper = miniDoc.createElement("table");
    imperativeHost.appendChild(imperativeWrapper);
    const cleanupImperative = attachScrollCueToElement(
      imperativeHost as unknown as HTMLElement,
      "horizontal",
    );
    flushRaf();

    expect(resizeObserverConstructCount).toBe(1);
    expect(mutationObserverConstructCount).toBe(0);
    expect(windowResizeAddCount).toBe(1);
    expect(windowResizeListeners.size).toBe(1);
    expect(resizeObserveCalls.length).toBe(32);

    // 验证共享 ResizeObserver 按 WeakMap<Element, Set<ScrollCueSyncTask>> 仅定向调度受影响实例
    const firstContainer = container.findByAttr("id", "pool-sc-0")!;
    const secondContainer = container.findByAttr("id", "pool-sc-1")!;
    const firstViewport = firstContainer.findByAttr("data-slot", "scroll-cue-viewport")!;
    const secondViewport = secondContainer.findByAttr("data-slot", "scroll-cue-viewport")!;

    firstViewport.clientWidth = 300;
    firstViewport.scrollWidth = 900;
    secondViewport.clientWidth = 300;
    secondViewport.scrollWidth = 900;

    await act(async () => {
      for (const cb of resizeCallbacks) {
        cb([{ target: firstViewport }]);
      }
      flushRaf();
    });

    expect(firstViewport.getAttribute("data-can-scroll-right")).toBe("true");
    expect(secondViewport.getAttribute("data-can-scroll-right")).toBe("false");

    // 验证共享 window.resize 会统一刷新全部活跃实例
    await act(async () => {
      for (const fn of windowResizeListeners) fn();
      flushRaf();
    });
    expect(secondViewport.getAttribute("data-can-scroll-right")).toBe("true");

    // 全部实例卸载与命令式 cleanup 后，共享池完整断开 ResizeObserver 并移除 window.resize 监听
    cleanupImperative();
    await act(async () => {
      root?.unmount();
      root = null;
    });

    expect(resizeCallbacks.length).toBe(0);
    expect(windowResizeListeners.size).toBe(0);
  });

  it("SubjectToolWorkspaceModal 学科筛选栏与教具切换栏挂载横向 ScrollCueContainer 且保留无障碍角色与 data-testid", async () => {
    const { SubjectToolWorkspaceModal } = await import(
      "@/features/subject-tools/SubjectToolWorkspaceModal"
    );

    await act(async () => {
      root?.render(
        createElement(SubjectToolWorkspaceModal, {
          activeToolId: "math-function-grapher",
          onSelectToolId: () => {},
          role: "teacher",
        }),
      );
      flushRaf();
    });

    const modalEl = container.findByAttr("data-testid", "subject-tool-workspace-modal");
    expect(modalEl).not.toBeNull();

    const filterBar = container.findByAttr("data-testid", "workspace-subject-filter-bar");
    expect(filterBar).not.toBeNull();
    expect(filterBar?.getAttribute("data-slot")).toBe("scroll-cue-container");
    expect(filterBar?.getAttribute("data-scroll-direction")).toBe("horizontal");
    const filterTablist = filterBar?.findByAttr("role", "tablist");
    expect(filterTablist).not.toBeNull();
    expect(filterTablist?.getAttribute("aria-label")).toBe("按学科筛选教具");
    expect(filterBar?.findByAttr("data-testid", "workspace-subject-filter-all")).not.toBeNull();

    const toolBar = container.findByAttr("data-testid", "workspace-tool-switcher-bar");
    expect(toolBar).not.toBeNull();
    expect(toolBar?.getAttribute("data-slot")).toBe("scroll-cue-container");
    expect(toolBar?.getAttribute("data-scroll-direction")).toBe("horizontal");
    const toolGroup = toolBar?.findByAttr("role", "group");
    expect(toolGroup).not.toBeNull();
    expect(toolGroup?.getAttribute("aria-label")).toBe("切换学科教具");
    expect(
      toolBar?.findByAttr("data-testid", "workbench-switch-tool-math-function-grapher"),
    ).not.toBeNull();

    // 模拟窄屏下学科筛选栏内容横向溢出，确认显示右侧渐隐与向右翻页按钮
    const filterViewport = filterBar?.findByAttr("data-slot", "scroll-cue-viewport");
    expect(filterViewport).not.toBeNull();
    if (filterViewport) {
      filterViewport.clientWidth = 240;
      filterViewport.scrollWidth = 640;
      await act(async () => {
        for (const cb of resizeCallbacks) {
          cb([{ target: filterViewport }]);
        }
        flushRaf();
      });
      expect(filterBar?.getAttribute("data-can-scroll-right")).toBe("true");
      expect(filterBar?.findByAttr("data-slot", "scroll-cue-next")).not.toBeNull();
    }
  });

  it("InAppPdfViewer 检索命中摘要横向条与目录大纲纵向列表接入 ScrollCueContainer 且保留既有 data-testid", async () => {
    const pdfViewerSrc = readFileSync(
      resolve(process.cwd(), "src/client/features/shared/InAppPdfViewer.tsx"),
      "utf8",
    );
    expect(pdfViewerSrc).toContain("ScrollCueContainer");
    expect(pdfViewerSrc).toMatch(
      /<ScrollCueContainer[\s\S]*?direction="horizontal"[\s\S]*?data-testid="in-app-pdf-search-summary-list"/,
    );
    expect(pdfViewerSrc).toMatch(
      /data-testid="in-app-pdf-outline-panel"[\s\S]*?<ScrollCueContainer[\s\S]*?direction="vertical"[\s\S]*?showScrollButtons=\{false\}[\s\S]*?min-h-0 flex-1/,
    );

    // 验证同等结构的横向检索命中摘要容器挂载 data-slot="scroll-cue-container" 并正确响应溢出提示
    await act(async () => {
      root?.render(
        createElement(
          ScrollCueContainer,
          {
            direction: "horizontal",
            className: "min-w-0 flex-1",
            viewportClassName: "flex items-center gap-2 py-0.5",
            ...({ "data-testid": "in-app-pdf-search-summary-list" } as Record<string, string>),
          },
          createElement(
            "button",
            { type: "button", ...({ "data-testid": "in-app-pdf-search-match-0" } as Record<string, string>) },
            "第 1 页：勾股定理",
          ),
          createElement(
            "button",
            { type: "button", ...({ "data-testid": "in-app-pdf-search-match-1" } as Record<string, string>) },
            "第 3 页：勾股定理应用",
          ),
        ),
      );
      flushRaf();
    });

    const summaryBar = container.findByAttr("data-testid", "in-app-pdf-search-summary-list");
    expect(summaryBar).not.toBeNull();
    expect(summaryBar?.getAttribute("data-slot")).toBe("scroll-cue-container");
    expect(summaryBar?.getAttribute("data-scroll-direction")).toBe("horizontal");
    expect(summaryBar?.findByAttr("data-testid", "in-app-pdf-search-match-0")).not.toBeNull();

    const summaryViewport = summaryBar?.findByAttr("data-slot", "scroll-cue-viewport");
    expect(summaryViewport).not.toBeNull();
    if (summaryViewport) {
      summaryViewport.clientWidth = 260;
      summaryViewport.scrollWidth = 720;
      await act(async () => {
        for (const cb of resizeCallbacks) {
          cb([{ target: summaryViewport }]);
        }
        flushRaf();
      });
      expect(summaryBar?.getAttribute("data-can-scroll-right")).toBe("true");
      expect(summaryBar?.findByAttr("data-slot", "scroll-cue-next")).not.toBeNull();
    }
  });
});

describe("ScrollCue 主题边缘渐变覆盖层 CSS 回归守卫", () => {
  it("tri-edu-theme.css 不再对 .ll-scroll-cue-viewport 使用 mask-image / mask-composite，改用主题变量与 pointer-events: none 轻量边缘覆盖层并兼容无障碍模式", () => {
    const css = readFileSync(
      resolve(process.cwd(), "src/client/styles/tri-edu-theme.css"),
      "utf8",
    );

    expect(css).not.toContain("mask-composite: intersect");
    expect(css).not.toContain("-webkit-mask-image");
    expect(css).not.toMatch(/\.ll-scroll-cue-viewport[\s\S]*?mask-image:/);
    expect(css).toContain(".ll-scroll-cue-stage::before");
    expect(css).toContain(".ll-scroll-cue-stage::after");
    expect(css).toContain("pointer-events: none;");
    expect(css).toContain("var(--ll-stock, var(--ll-paper");
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toContain('[data-motion="reduced"] .ll-scroll-cue-stage::before');
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
  });
});

describe("共享 UI 组件与高频业务滚动容器 ScrollCue 静态守卫", () => {
  const ROOT = resolve(process.cwd());
  const UI_DIR = resolve(ROOT, "src/client/components/ui");
  const FEATURES_DIR = resolve(ROOT, "src/client/features");

  function collectTsFiles(dir: string): string[] {
    const out: string[] = [];
    if (!existsSync(dir)) return out;
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        out.push(...collectTsFiles(full));
      } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
        out.push(full);
      }
    }
    return out;
  }

  it("禁止 src/client/components/ui/ 中出现未接入 ScrollCueContainer 或 useScrollCue 的裸 overflow-x-auto 容器", () => {
    const files = collectTsFiles(UI_DIR);
    const violations: string[] = [];

    for (const file of files) {
      const rel = file.slice(ROOT.length + 1);
      if (rel === "src/client/components/ui/scroll-cue-container.tsx") {
        continue;
      }
      const content = readFileSync(file, "utf8");
      if (content.includes("overflow-x-auto")) {
        const hasScrollCue =
          content.includes("useScrollCue") ||
          content.includes("ScrollCueContainer") ||
          content.includes("attachScrollCueToElement");
        if (!hasScrollCue) {
          violations.push(`${rel} 包含裸 overflow-x-auto 但未接入 ScrollCueContainer/useScrollCue`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("禁止 src/client/features/ 全目录中出现未绑定 ScrollCueContainer / useScrollCue / attachScrollCueToElement 的裸 overflow-x-auto 或 overflow-y-auto 容器", () => {
    const files = collectTsFiles(FEATURES_DIR);
    const violations: string[] = [];

    for (const file of files) {
      const rel = file.slice(ROOT.length + 1);
      const content = readFileSync(file, "utf8");
      if (!/overflow-[xy]-auto/.test(content)) {
        continue;
      }

      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (!/overflow-[xy]-auto/.test(line)) continue;

        // 检查同一 JSX 元素上下文窗口（前后 12 行）是否绑定了 scrollCueProps 或 attachScrollCueToElement
        const start = Math.max(0, i - 12);
        const end = Math.min(lines.length, i + 6);
        const windowText = lines.slice(start, end).join("\n");
        const isBoundToScrollCue =
          windowText.includes("scrollCueProps") ||
          windowText.includes("attachScrollCueToElement");

        if (!isBoundToScrollCue) {
          violations.push(
            `${rel}:${i + 1} 存在未绑定 ScrollCue 的裸滚动容器: ${line.trim()}`,
          );
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it("UnifiedPreferencesDrawer 导航与高频业务滚动视图均已接入 ScrollCue 提示", () => {
    const prefsSrc = readFileSync(
      resolve(ROOT, "src/client/features/shell/UnifiedPreferencesDrawer.tsx"),
      "utf8",
    );
    expect(prefsSrc).toContain("useScrollCue");
    expect(prefsSrc).toContain('data-testid="preferences-section-nav"');
    expect(prefsSrc).toContain("navScrollCue.scrollCueProps");

    const coveredFeatureFiles = [
      "src/client/features/parent/ParentTextbooksView.tsx",
      "src/client/features/agent/InlineTextAssistTrigger.tsx",
      "src/client/features/agent/FamilyAIPackDialog.tsx",
      "src/client/features/parent/ParentTermReportCardSection.tsx",
      "src/client/features/student/StudentSubjectToolsDrawer.tsx",
      "src/client/features/student/StudentWorkflowsSheet.tsx",
      "src/client/features/subject-tools/SubjectToolWorkspaceModal.tsx",
      "src/client/features/teacher/TeacherClassroomToolkit.tsx",
      "src/client/features/teacher/TeacherAssignmentsView.tsx",
      "src/client/features/shared/InAppPdfViewer.tsx",
      "src/client/features/subject-tools/plugins/biology-lab/BiologyLabPlugin.tsx",
      "src/client/features/tutor-review/TutorReviewGuardrailWorkspace.tsx",
      "src/client/features/teacher/GradebookBatchMessageDialog.tsx",
      "src/client/features/teacher/AssignmentExtensionsDialog.tsx",
      "src/client/features/teacher/SeatLimitUpgradeDialog.tsx",
      "src/client/features/parent/ParentCompanionAutomationPanel.tsx",
      "src/client/features/parent/shared.tsx",
      "src/client/features/shared/InAppDocumentPreviewDialog.tsx",
      "src/client/features/share/ShareLinkDialog.tsx",
      "src/client/features/teacher/TeacherConferencePanel.tsx",
      "src/client/features/teacher/TermReportCardDrawer.tsx",
      "src/client/features/shell/OfflineStatusBar.tsx",
      "src/client/features/auth/AccountSwitchOfflineGuardDialog.tsx",
      "src/client/features/subject-tools/plugins/function-grapher/MathToolsPanels.tsx",
      "src/client/features/subject-tools/plugins/function-grapher/FunctionGrapherPlugin.tsx",
      "src/client/features/subject-tools/plugins/geometry-function-board/GeometryFunctionBoardPlugin.tsx",
      "src/client/features/subject-tools/plugins/geography-astronomy-lab/GeographyAstronomyLabPlugin.tsx",
      "src/client/features/subject-tools/plugins/circuit-lab/CircuitExtendedView.tsx",
    ];

    for (const rel of coveredFeatureFiles) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} 应接入 ScrollCueContainer 或 useScrollCue`).toMatch(
        /ScrollCueContainer|useScrollCue/,
      );
    }
  });
});
