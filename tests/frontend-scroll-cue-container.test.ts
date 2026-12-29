import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ScrollCueContainer,
  type ScrollCueState,
} from "@/components/ui/scroll-cue-container";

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

  removeAttribute(name: string): void {
    this.attributes.delete(name);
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
}

describe("ScrollCueContainer 溢出状态检测与边缘渐隐切换", () => {
  let miniDoc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;
  let resizeCallbacks: Array<() => void> = [];
  let mutationCallbacks: Array<() => void> = [];
  let resizeObserveCalls: Array<unknown> = [];
  let resizeUnobserveCalls: Array<unknown> = [];
  let mutationObserveCalls: Array<{ target: unknown; options?: MutationObserverInit }> = [];
  let windowResizeListeners: Set<() => void> = new Set();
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
    mutationObserveCalls = [];
    windowResizeListeners = new Set();
    rafQueue = [];
    cancelledRafIds = [];
    rafNextId = 1;

    miniDoc = new MiniDocument();
    const miniWindow = {
      document: miniDoc,
      navigator: { userAgent: "node-vitest" },
      HTMLIFrameElement: class {},
      addEventListener: (type: string, fn: () => void) => {
        if (type === "resize") windowResizeListeners.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === "resize") windowResizeListeners.delete(fn);
      },
    };
    miniDoc.defaultView = miniWindow;

    class MockResizeObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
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

  it("MutationObserver 仅监听视口直接子元素（subtree: false），深层子树文本变更不重建观察集合", async () => {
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

    const viewport = container.findByAttr("data-slot", "scroll-cue-viewport")!;
    expect(mutationObserveCalls.length).toBe(1);
    expect(mutationObserveCalls[0]?.target).toBe(viewport);
    expect(mutationObserveCalls[0]?.options).toEqual({
      childList: true,
      subtree: false,
    });

    const initialObserveCount = resizeObserveCalls.length;
    const initialUnobserveCount = resizeUnobserveCalls.length;

    // 深层文本节点更新：因为 subtree: false，MutationObserver 不会触发，也不会重建 ResizeObserver 观察集合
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

    // 直接子元素增删时，shallow MutationObserver 触发并增量更新 ResizeObserver 观察集合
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
          createElement("div", { key: "msg-2" }, "新增直接子项"),
        ),
      );
    });
    await act(async () => {
      for (const cb of mutationCallbacks) cb();
      flushRaf();
    });

    expect(resizeObserveCalls.length).toBe(initialObserveCount + 1);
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
});
