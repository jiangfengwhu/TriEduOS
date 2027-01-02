import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Reveal } from "@/components/ui/reveal";
import { useLazyOverlayMount, useRetainedOverlayData } from "@/hooks/use-lazy-overlay-mount";
import { usePrefersReducedMotion } from "@/hooks/use-prefers-reduced-motion";
import { InkProvider } from "@/lib/ink/react";

const ROOT = resolve(__dirname, "..");
const SUBJECT_TOOLS_DIR = resolve(ROOT, "src/client/features/subject-tools");

function walkTsFiles(dir: string): string[] {
  const result: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const stat = statSync(fullPath);
    if (stat.isDirectory()) {
      result.push(...walkTsFiles(fullPath));
    } else if (fullPath.endsWith(".ts") || fullPath.endsWith(".tsx")) {
      result.push(fullPath);
    }
  }
  return result;
}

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

  closest(selector: string): MiniElement | null {
    if (selector !== '[data-motion="reduced"]') return null;
    if (this.getAttribute("data-motion") === "reduced") return this;
    let cur: MiniNode | null = this.parentNode;
    while (cur instanceof MiniElement) {
      if (cur.getAttribute("data-motion") === "reduced") {
        return cur;
      }
      cur = cur.parentNode;
    }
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

  querySelector(selector: string): MiniElement | null {
    if (selector === '[data-motion="reduced"]') {
      const findReduced = (node: MiniElement): MiniElement | null => {
        if (node.getAttribute("data-motion") === "reduced") return node;
        for (const child of node.children) {
          const hit = findReduced(child);
          if (hit) return hit;
        }
        return null;
      };
      return findReduced(this.documentElement);
    }
    return null;
  }

  querySelectorAll(): MiniElement[] {
    return [];
  }

  getElementById(): MiniElement | null {
    return null;
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

function findByAttr(rootNode: MiniElement, attr: string, value: string): MiniElement | null {
  if (rootNode.getAttribute(attr) === value) return rootNode;
  for (const child of rootNode.children) {
    const found = findByAttr(child, attr, value);
    if (found) return found;
  }
  return null;
}

describe("共享动效基元 <Reveal immediate>、延迟挂载退场钩子与学科教具减弱动效回归测试", () => {
  const savedGlobals: Record<string, unknown> = {};
  const globalKeys = [
    "window",
    "document",
    "Node",
    "Element",
    "HTMLElement",
    "Document",
    "HTMLIFrameElement",
    "getComputedStyle",
    "IntersectionObserver",
    "MutationObserver",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;

  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;
  let mediaReduced = false;
  let mediaListeners: Array<() => void> = [];
  let mutationCallbacks: Array<() => void> = [];
  let ioConstructCount = 0;

  beforeEach(() => {
    for (const key of globalKeys) {
      savedGlobals[key] = (globalThis as Record<string, unknown>)[key];
    }
    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    mediaReduced = false;
    mediaListeners = [];
    mutationCallbacks = [];
    ioConstructCount = 0;

    class FakeIntersectionObserver {
      constructor() {
        ioConstructCount += 1;
      }
      observe() {}
      disconnect() {}
    }

    class FakeMutationObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe() {
        mutationCallbacks.push(this.cb);
      }
      disconnect() {
        mutationCallbacks = mutationCallbacks.filter((fn) => fn !== this.cb);
      }
    }

    const fakeWindow = {
      document: doc,
      Node: MiniNode,
      Element: MiniElement,
      HTMLElement: MiniElement,
      HTMLIFrameElement: class {},
      innerHeight: 900,
      addEventListener: () => {},
      removeEventListener: () => {},
      getComputedStyle: () => ({ getPropertyValue: () => "" }),
      matchMedia: (query: string) => ({
        get matches() {
          return query.includes("prefers-reduced-motion: reduce") ? mediaReduced : false;
        },
        addEventListener: (_event: string, fn: () => void) => {
          mediaListeners.push(fn);
        },
        removeEventListener: (_event: string, fn: () => void) => {
          mediaListeners = mediaListeners.filter((item) => item !== fn);
        },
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
    g.getComputedStyle = fakeWindow.getComputedStyle;
    g.IntersectionObserver = FakeIntersectionObserver;
    g.MutationObserver = FakeMutationObserver;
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

  it("1. <Reveal immediate> 在正常动效下设置 data-armed 与 data-state=visible、跳过 IntersectionObserver 并触发 onReveal", async () => {
    const onReveal = vi.fn();

    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(
        createElement(
          Reveal,
          { effect: "soak", threshold: 0.01, immediate: true, onReveal },
          createElement("span", null, "工作台正文"),
        ),
      );
    });

    const el = findByAttr(doc.body, "data-slot", "reveal");
    expect(el).not.toBeNull();
    expect(el?.getAttribute("data-armed")).toBe("");
    expect(el?.getAttribute("data-state")).toBe("visible");
    expect(el?.getAttribute("data-effect")).toBe("soak");
    expect(ioConstructCount).toBe(0);
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it("2. <Reveal immediate> 在 [data-motion='reduced']、系统 prefers-reduced-motion 或 InkProvider motion='reduced' 时不设置 data-armed", async () => {
    // 场景 A: DOM 根节点 [data-motion="reduced"]
    doc.documentElement.setAttribute("data-motion", "reduced");
    const onRevealA = vi.fn();

    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(
        createElement(
          Reveal,
          { effect: "soak", immediate: true, onReveal: onRevealA },
          createElement("span", null, "正文 A"),
        ),
      );
    });

    let el = findByAttr(doc.body, "data-slot", "reveal");
    expect(el?.getAttribute("data-armed")).toBeNull();
    expect(el?.getAttribute("data-state")).toBe("visible");
    expect(onRevealA).toHaveBeenCalledTimes(1);

    // 场景 B: 系统 prefers-reduced-motion: reduce
    doc.documentElement.removeAttribute("data-motion");
    mediaReduced = true;
    const onRevealB = vi.fn();

    await act(async () => {
      root?.render(
        createElement(
          Reveal,
          { key: "b", effect: "soak", immediate: true, onReveal: onRevealB },
          createElement("span", null, "正文 B"),
        ),
      );
    });

    el = findByAttr(doc.body, "data-slot", "reveal");
    expect(el?.getAttribute("data-armed")).toBeNull();
    expect(el?.getAttribute("data-state")).toBe("visible");
    expect(onRevealB).toHaveBeenCalledTimes(1);

    // 场景 C: InkProvider motion="reduced"
    mediaReduced = false;
    const onRevealC = vi.fn();

    await act(async () => {
      root?.render(
        createElement(
          InkProvider,
          { motion: "reduced" },
          createElement(
            Reveal,
            { key: "c", effect: "soak", immediate: true, onReveal: onRevealC },
            createElement("span", null, "正文 C"),
          ),
        ),
      );
    });

    el = findByAttr(doc.body, "data-slot", "reveal");
    expect(el?.getAttribute("data-armed")).toBeNull();
    expect(el?.getAttribute("data-state")).toBe("visible");
    expect(onRevealC).toHaveBeenCalledTimes(1);
  });

  it("3. useLazyOverlayMount 首次打开前不挂载，首次打开后锁存挂载态；useRetainedOverlayData 在关闭时保留最后非空快照", async () => {
    const snapshots: Array<{ mounted: boolean; retained: { id: string } | null }> = [];

    function Probe({ open, payload }: { open: boolean; payload: { id: string } | null }) {
      const mounted = useLazyOverlayMount(open);
      const retained = useRetainedOverlayData(payload);
      snapshots.push({ mounted, retained });
      return createElement("div", {
        "data-testid": "overlay-probe",
        "data-mounted": String(mounted),
        "data-retained": retained?.id ?? "null",
      });
    }

    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(createElement(Probe, { open: false, payload: null }));
    });

    let probe = findByAttr(doc.body, "data-testid", "overlay-probe");
    expect(probe?.getAttribute("data-mounted")).toBe("false");
    expect(probe?.getAttribute("data-retained")).toBe("null");

    // 首次打开：立即返回 mounted=true 且保留 payload
    await act(async () => {
      root?.render(createElement(Probe, { open: true, payload: { id: "order-1" } }));
    });
    probe = findByAttr(doc.body, "data-testid", "overlay-probe");
    expect(probe?.getAttribute("data-mounted")).toBe("true");
    expect(probe?.getAttribute("data-retained")).toBe("order-1");

    // 关闭并置空 payload：mounted 保持 true（支持 Radix 退场动画），retained 保留最后非空快照
    await act(async () => {
      root?.render(createElement(Probe, { open: false, payload: null }));
    });
    probe = findByAttr(doc.body, "data-testid", "overlay-probe");
    expect(probe?.getAttribute("data-mounted")).toBe("true");
    expect(probe?.getAttribute("data-retained")).toBe("order-1");

    // 再次以新 payload 打开：更新快照
    await act(async () => {
      root?.render(createElement(Probe, { open: true, payload: { id: "order-2" } }));
    });
    probe = findByAttr(doc.body, "data-testid", "overlay-probe");
    expect(probe?.getAttribute("data-mounted")).toBe("true");
    expect(probe?.getAttribute("data-retained")).toBe("order-2");
    expect(snapshots.length).toBeGreaterThanOrEqual(4);
  });

  it("4. usePrefersReducedMotion 动态响应站内 [data-motion='reduced'] 与系统媒体查询切换", async () => {
    function MotionProbe() {
      const reduced = usePrefersReducedMotion();
      return createElement("div", {
        "data-testid": "motion-probe",
        "data-reduced": String(reduced),
      });
    }

    await act(async () => {
      root = createRoot(container as unknown as Element);
      root.render(createElement(MotionProbe));
    });

    let probe = findByAttr(doc.body, "data-testid", "motion-probe");
    expect(probe?.getAttribute("data-reduced")).toBe("false");

    // 站内开启 [data-motion="reduced"]
    await act(async () => {
      doc.documentElement.setAttribute("data-motion", "reduced");
      for (const cb of mutationCallbacks) cb();
    });
    probe = findByAttr(doc.body, "data-testid", "motion-probe");
    expect(probe?.getAttribute("data-reduced")).toBe("true");

    // 站内关闭 [data-motion="reduced"]
    await act(async () => {
      doc.documentElement.removeAttribute("data-motion");
      for (const cb of mutationCallbacks) cb();
    });
    probe = findByAttr(doc.body, "data-testid", "motion-probe");
    expect(probe?.getAttribute("data-reduced")).toBe("false");

    // 系统媒体查询切换为 reduce
    await act(async () => {
      mediaReduced = true;
      for (const fn of mediaListeners) fn();
    });
    probe = findByAttr(doc.body, "data-testid", "motion-probe");
    expect(probe?.getAttribute("data-reduced")).toBe("true");
  });

  it("5. 静态源码守卫：学科教具禁止裸调用 window.matchMedia('(prefers-reduced-motion: reduce)') 且所有 rAF 循环必须接入统一减弱动效检测", () => {
    const bareMatchMediaViolations: string[] = [];
    const unguardedRafViolations: string[] = [];

    for (const file of walkTsFiles(SUBJECT_TOOLS_DIR)) {
      const rel = relative(ROOT, file);
      const src = readFileSync(file, "utf8");

      if (/window\.matchMedia\(\s*["']\(prefers-reduced-motion:\s*reduce\)["']\s*\)/.test(src)) {
        bareMatchMediaViolations.push(rel);
      }

      if (/\bwindow\.requestAnimationFrame\s*\(/.test(src)) {
        const hasUnifiedReducedMotionGuard =
          src.includes("prefersReducedMotion") || src.includes("usePrefersReducedMotion");
        if (!hasUnifiedReducedMotionGuard) {
          unguardedRafViolations.push(rel);
        }
      }
    }

    expect(bareMatchMediaViolations).toEqual([]);
    expect(unguardedRafViolations).toEqual([]);
  });

  it("6. 静态源码守卫：4 处顶层工作台使用 <Reveal immediate> 且 22 处目标条件挂载弹层已接入 useLazyOverlayMount", () => {
    const workbenchFiles = [
      "src/client/App.tsx",
      "src/client/features/workspaces/TeacherWorkbench.tsx",
      "src/client/features/workspaces/StudentWorkbench.tsx",
      "src/client/features/workspaces/ParentWorkbench.tsx",
    ];
    for (const rel of workbenchFiles) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} 应保留 <Reveal ... immediate>`).toMatch(/<Reveal\b[^>]*\bimmediate\b/);
    }

    const migratedOverlayFiles = [
      "src/client/features/agent/AgentCardRegistry.tsx",
      "src/client/features/share/ShareLinkDialog.tsx",
      "src/client/features/student/StudentAssignmentsView.tsx",
      "src/client/features/teacher/TeacherMessagesView.tsx",
      "src/client/App.tsx",
      "src/client/components/ui/rich-markdown-math-core.tsx",
      "src/client/features/agent/FamilyAIPackDialog.tsx",
      "src/client/features/parent/ParentConferenceSection.tsx",
      "src/client/features/shell/WorkspaceRouteContext.tsx",
      "src/client/features/student/StudentMistakesView.tsx",
      "src/client/features/teacher/SchoolPlanAndQuotaPanel.tsx",
      "src/client/features/teacher/TeacherGradebookView.tsx",
      "src/client/features/teacher/TeacherLessonPrepView.tsx",
      "src/client/features/workspaces/StudentWorkbench.tsx",
      "src/client/features/workspaces/TeacherWorkbench.tsx",
    ];
    for (const rel of migratedOverlayFiles) {
      const src = readFileSync(resolve(ROOT, rel), "utf8");
      expect(src, `${rel} 应接入 useLazyOverlayMount`).toContain("useLazyOverlayMount");
    }
  });
});
