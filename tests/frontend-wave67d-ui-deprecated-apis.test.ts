import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactNode, type Ref, type SubmitEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ink/react", () => ({
  useInk: () => ({
    hostRef: { current: null },
    hostProps: {},
    node: null,
  }),
  useMergedRef:
    <T,>(...refs: Array<Ref<T> | undefined>) =>
    (value: T | null) => {
      for (const r of refs) {
        if (!r) continue;
        if (typeof r === "function") {
          r(value);
        } else {
          (r as { current: T | null }).current = value;
        }
      }
    },
}));

vi.mock("@/components/ui/paper", () => ({
  Paper: ({
    as = "div",
    children,
    ref,
    onSubmit,
    ...props
  }: {
    as?: string;
    children?: ReactNode;
    ref?: Ref<HTMLElement>;
    onSubmit?: (event: SubmitEvent<HTMLFormElement>) => void;
    [key: string]: unknown;
  }) => {
    const domProps: Record<string, unknown> = { ref };
    if (onSubmit) domProps.onSubmit = onSubmit;
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith("data-") || k.startsWith("aria-") || k === "className" || k === "id" || k === "role") {
        domProps[k] = v;
      }
    }
    return createElement(as, domProps, children);
  },
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    ref,
    onClick,
    type,
    disabled,
    ...props
  }: {
    children?: ReactNode;
    ref?: Ref<HTMLButtonElement>;
    onClick?: (event: unknown) => void;
    type?: string;
    disabled?: boolean;
    [key: string]: unknown;
  }) => {
    const domProps: Record<string, unknown> = { ref, onClick, type, disabled };
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith("data-") || k.startsWith("aria-") || k === "className") {
        domProps[k] = v;
      }
    }
    return createElement("button", domProps, children);
  },
}));

vi.mock("@/components/ui/icon", () => ({
  Icon: ({ name }: { name: string }) => createElement("span", { "data-icon": name }),
}));

vi.mock("@/components/ui/textarea", () => ({
  TextareaControl: ({
    ref,
    ...props
  }: {
    ref?: Ref<HTMLTextAreaElement>;
    [key: string]: unknown;
  }) => createElement("textarea", { ref, ...props }),
}));

import { CodeBlock } from "@/components/ui/code-block";
import {
  PromptInput,
  PromptInputBody,
  PromptInputTextarea,
  type PromptInputProps,
} from "@/components/ui/prompt-input";

class MiniNode {
  nodeType: number;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument;

  constructor(nodeType: number, doc: MiniDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = doc;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(val: string) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (val) this.appendChild(new MiniText(val, this.ownerDocument));
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, refNode: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (!refNode) {
      this.childNodes.push(child);
    } else {
      const idx = this.childNodes.indexOf(refNode);
      if (idx >= 0) this.childNodes.splice(idx, 0, child);
      else this.childNodes.push(child);
    }
    return child;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
}

class MiniText extends MiniNode {
  private _data: string;

  constructor(data: string, doc: MiniDocument) {
    super(3, doc);
    this._data = data;
  }

  get nodeValue(): string {
    return this._data;
  }

  set nodeValue(val: string) {
    this._data = String(val ?? "");
  }

  get textContent(): string {
    return this._data;
  }

  set textContent(val: string) {
    this._data = String(val ?? "");
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  nodeName: string;
  namespaceURI: string;
  attributes = new Map<string, string>();
  style: Record<string, string> = {};
  value = "";
  disabled = false;
  readOnly = false;
  scrollHeight = 40;
  selectionStart = 0;

  constructor(tag: string, doc: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, doc);
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.namespaceURI = ns;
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

  addEventListener(): void {}
  removeEventListener(): void {}
  focus(): void {}
  setSelectionRange(_start: number, _end: number): void {}

  matchesAttrSelector(selector: string): boolean {
    const match = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/);
    if (!match) return false;
    return this.getAttribute(match[1]) === match[2];
  }

  closest(selector: string): MiniElement | null {
    if (this.matchesAttrSelector(selector)) return this;
    let cur: MiniNode | null = this.parentNode;
    while (cur) {
      if (cur instanceof MiniElement && cur.matchesAttrSelector(selector)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector(selector: string): MiniElement | null {
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        if (child.matchesAttrSelector(selector)) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
    }
    return null;
  }

  requestSubmit(): void {
    const props = getReactProps(this);
    const onSubmit = props.onSubmit;
    if (typeof onSubmit === "function") {
      onSubmit({
        preventDefault: vi.fn(),
        currentTarget: this,
        target: this,
      });
    }
  }
}

interface MockRange {
  selectedNode: MiniNode | null;
  selectNodeContents: (node: MiniNode) => void;
}

class MiniDocument extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  defaultView: unknown;
  activeElement: MiniElement | null = null;
  createdRanges: MockRange[] = [];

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

  createComment(_data: string): MiniNode {
    return new MiniNode(8, this);
  }

  createRange(): MockRange {
    const range: MockRange = {
      selectedNode: null,
      selectNodeContents: (node: MiniNode) => {
        range.selectedNode = node;
      },
    };
    this.createdRanges.push(range);
    return range;
  }

  querySelector(selector: string): MiniElement | null {
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(_selector: string): MiniElement[] {
    return [];
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

function getReactProps(el: MiniElement | null): Record<string, (...args: unknown[]) => unknown> {
  if (!el) return {};
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key] ?? {};
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

const ROOT = resolve(process.cwd());

describe("Wave 67D：核心 UI 弃用 API 迁移与前端 Lint 门禁收紧", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;
  let removeAllRanges: ReturnType<typeof vi.fn>;
  let addRange: ReturnType<typeof vi.fn>;
  let originalNavigatorDescriptor: PropertyDescriptor | undefined;

  const setMockNavigator = (value: unknown) => {
    Object.defineProperty(globalThis, "navigator", {
      value,
      configurable: true,
      writable: true,
    });
  };

  beforeEach(() => {
    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    removeAllRanges = vi.fn();
    addRange = vi.fn();
    originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");

    const miniWindow = {
      document: doc,
      getSelection: () => ({
        removeAllRanges,
        addRange,
      }),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: () => {},
      removeEventListener: () => {},
      HTMLIFrameElement: class {},
      HTMLElement: MiniElement,
      Node: MiniNode,
    };
    doc.defaultView = miniWindow;

    const g = globalThis as unknown as Record<string, unknown>;
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.window = miniWindow;
    g.document = doc;
    g.Node = MiniNode;
    g.Element = MiniElement;
    g.HTMLElement = MiniElement;
    g.HTMLIFrameElement = miniWindow.HTMLIFrameElement;

    root = createRoot(container as unknown as Element);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    if (originalNavigatorDescriptor) {
      Object.defineProperty(globalThis, "navigator", originalNavigatorDescriptor);
    } else {
      delete (globalThis as unknown as Record<string, unknown>).navigator;
    }
    const g = globalThis as unknown as Record<string, unknown>;
    delete g.IS_REACT_ACT_ENVIRONMENT;
    delete g.window;
    delete g.document;
    delete g.Node;
    delete g.Element;
    delete g.HTMLElement;
    delete g.HTMLIFrameElement;
  });

  it("CodeBlock 在 navigator.clipboard.writeText 成功时展示 copied 状态且不触发选区回退", async () => {
    const writeText = vi.fn(async () => {});
    setMockNavigator({ clipboard: { writeText } });

    await act(async () => {
      root?.render(createElement(CodeBlock, { code: "const answer = 42;\n", language: "ts" }));
    });

    const copyBtn = container.querySelector('[data-slot="code-block-copy"]');
    const status = container.querySelector('[data-slot="code-block-status"]');
    expect(copyBtn).not.toBeNull();
    expect(copyBtn?.textContent).toContain("copy");

    await act(async () => {
      getReactProps(copyBtn).onClick?.({
        defaultPrevented: false,
        currentTarget: copyBtn,
      });
      await flushMicrotasks();
    });

    expect(writeText).toHaveBeenCalledWith("const answer = 42;");
    expect(copyBtn?.textContent).toContain("copied");
    expect(status?.textContent).toBe("Copied");
    expect(removeAllRanges).not.toHaveBeenCalled();
    expect(addRange).not.toHaveBeenCalled();
  });

  it("CodeBlock 在 navigator.clipboard.writeText 拒绝时回退至 selectCodeOf 并提示 press Ctrl+C", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("Permission denied");
    });
    setMockNavigator({ clipboard: { writeText } });

    await act(async () => {
      root?.render(createElement(CodeBlock, { code: "echo hello", language: "bash" }));
    });

    const copyBtn = container.querySelector('[data-slot="code-block-copy"]');
    const codeEl = container.querySelector('[data-slot="code-block-code"]');
    const status = container.querySelector('[data-slot="code-block-status"]');

    await act(async () => {
      getReactProps(copyBtn).onClick?.({
        defaultPrevented: false,
        currentTarget: copyBtn,
      });
      await flushMicrotasks();
    });

    expect(writeText).toHaveBeenCalledWith("echo hello");
    expect(copyBtn?.textContent).toContain("press Ctrl+C");
    expect(status?.textContent).toBe("Could not copy");
    expect(removeAllRanges).toHaveBeenCalledTimes(1);
    expect(addRange).toHaveBeenCalledTimes(1);
    expect(doc.createdRanges[0]?.selectedNode).toBe(codeEl);
  });

  it("CodeBlock 在 navigator.clipboard 不可用时优雅返回 false 并执行选区回退", async () => {
    setMockNavigator({});

    await act(async () => {
      root?.render(createElement(CodeBlock, { code: "print(1)", language: "python" }));
    });

    const copyBtn = container.querySelector('[data-slot="code-block-copy"]');
    const codeEl = container.querySelector('[data-slot="code-block-code"]');
    const status = container.querySelector('[data-slot="code-block-status"]');

    await act(async () => {
      getReactProps(copyBtn).onClick?.({
        defaultPrevented: false,
        currentTarget: copyBtn,
      });
      await flushMicrotasks();
    });

    expect(copyBtn?.textContent).toContain("press Ctrl+C");
    expect(status?.textContent).toBe("Could not copy");
    expect(removeAllRanges).toHaveBeenCalledTimes(1);
    expect(addRange).toHaveBeenCalledTimes(1);
    expect(doc.createdRanges[0]?.selectedNode).toBe(codeEl);
  });

  it("PromptInput 在 isComposing、key === 'Process' 与组合事件期间阻止误提交，退出组合态后回车正常提交", async () => {
    const received: Array<{ value: string; event: SubmitEvent<HTMLFormElement> }> = [];
    const handleSubmit: NonNullable<PromptInputProps["onSubmit"]> = (value, event) => {
      received.push({ value, event });
    };

    await act(async () => {
      root?.render(
        createElement(
          PromptInput,
          { defaultValue: "请帮我讲解二次函数", onSubmit: handleSubmit },
          createElement(PromptInputBody, null, createElement(PromptInputTextarea)),
        ),
      );
    });

    const textarea = container.querySelector('[data-slot="prompt-input-textarea"]');
    expect(textarea).not.toBeNull();

    const dispatchKeyDown = (overrides: {
      key?: string;
      isComposing?: boolean;
      shiftKey?: boolean;
      ctrlKey?: boolean;
      metaKey?: boolean;
      altKey?: boolean;
      repeat?: boolean;
    }) => {
      const preventDefault = vi.fn();
      getReactProps(textarea).onKeyDown?.({
        key: overrides.key ?? "Enter",
        shiftKey: overrides.shiftKey ?? false,
        ctrlKey: overrides.ctrlKey ?? false,
        metaKey: overrides.metaKey ?? false,
        altKey: overrides.altKey ?? false,
        repeat: overrides.repeat ?? false,
        defaultPrevented: false,
        nativeEvent: { isComposing: overrides.isComposing ?? false },
        preventDefault,
      });
      return preventDefault;
    };

    // 1. nativeEvent.isComposing === true 时不触发提交
    await act(async () => {
      const preventDefault = dispatchKeyDown({ key: "Enter", isComposing: true });
      expect(preventDefault).not.toHaveBeenCalled();
    });
    expect(received).toHaveLength(0);

    // 2. W3C 标准 key === "Process" 时不触发提交
    await act(async () => {
      const preventDefault = dispatchKeyDown({ key: "Process", isComposing: false });
      expect(preventDefault).not.toHaveBeenCalled();
    });
    expect(received).toHaveLength(0);

    // 3. onCompositionStart ~ onCompositionEnd 期间不触发提交
    await act(async () => {
      getReactProps(textarea).onCompositionStart?.({});
      const preventDefault = dispatchKeyDown({ key: "Enter", isComposing: false });
      expect(preventDefault).not.toHaveBeenCalled();
    });
    expect(received).toHaveLength(0);

    // 4. onCompositionEnd 之后正常按 Enter 触发提交
    await act(async () => {
      getReactProps(textarea).onCompositionEnd?.({});
      const preventDefault = dispatchKeyDown({ key: "Enter", isComposing: false });
      expect(preventDefault).toHaveBeenCalledTimes(1);
    });
    expect(received).toHaveLength(1);
    expect(received[0]?.value).toBe("请帮我讲解二次函数");
    expect(received[0]?.event).toBeDefined();
  });

  it("静态契约守卫：eslint.config.js 移除 UI/Ink 弃用规则豁免且目标组件不再包含已弃用 API", () => {
    const eslintConfig = readFileSync(resolve(ROOT, "eslint.config.js"), "utf8");
    const deprecatedBlockStart = eslintConfig.indexOf('"@typescript-eslint/no-deprecated": "error"');
    expect(deprecatedBlockStart).toBeGreaterThan(-1);
    const clientBlockStart = eslintConfig.indexOf(
      'files: ["src/client/**/*.{ts,tsx}", "src/shared/**/*.{ts,tsx}"]',
    );
    expect(clientBlockStart).toBeGreaterThan(-1);
    const clientDeprecatedBlock = eslintConfig.slice(clientBlockStart, deprecatedBlockStart + 60);
    expect(clientDeprecatedBlock).not.toContain("src/client/components/ui");
    expect(clientDeprecatedBlock).not.toContain("src/client/lib/ink");

    const codeBlockSource = readFileSync(
      resolve(ROOT, "src/client/components/ui/code-block.tsx"),
      "utf8",
    );
    expect(codeBlockSource).not.toContain("execCommand");

    const promptInputSource = readFileSync(
      resolve(ROOT, "src/client/components/ui/prompt-input.tsx"),
      "utf8",
    );
    expect(promptInputSource).not.toContain("React.FormEvent");
    expect(promptInputSource).not.toContain(".keyCode");
    expect(promptInputSource).toContain("React.SubmitEvent<HTMLFormElement>");
    expect(promptInputSource).toContain('e.key === "Process"');
  });
});
