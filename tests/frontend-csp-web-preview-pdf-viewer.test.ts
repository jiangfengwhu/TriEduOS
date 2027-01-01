import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computePdfTextHighlightRects,
  computeScaledImageLayoutSize,
  findAllPdfPageMatches,
} from "@/features/shared/document-preview-utils";

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-mock-dialog": "open" }, children) : null,
  DialogContent: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement("div", { role: "dialog", ...rest }, children),
  DialogHeader: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement("div", rest, children),
  DialogTitle: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement("h2", rest, children),
  DialogDescription: ({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) =>
    createElement("p", rest, children),
}));

import {
  InAppWebPreviewDialog,
  WEB_PREVIEW_LOAD_TIMEOUT_MS,
} from "@/features/shared/InAppWebPreviewDialog";
import {
  evaluateInAppWebPreviewUrl,
  resetTrustedPreviewDomains,
  setTrustedPreviewDomains,
} from "@/features/shared/web-preview-security";

const ROOT = resolve(import.meta.dirname, "..");

function readRepo(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

describe("放宽 HTTPS 内嵌策略并全面加固站内预览与 PDF 阅读器", () => {
  describe("1. PDF 多命中检索、高亮坐标与图片真实布局缩放纯函数", () => {
    it("findAllPdfPageMatches 在单页内收集全部命中项与上下文摘要（忽略大小写）", () => {
      const text =
        "第十章 分式与分式方程。掌握可化为一元一次方程的分式方程并验根，强化分式方程应用题。";
      const matches = findAllPdfPageMatches(1, text, "分式方程");
      expect(matches).toHaveLength(3);
      expect(matches.map((m) => m.matchIndexInPage)).toEqual([0, 1, 2]);
      expect(matches[0]!.pageNumber).toBe(1);
      expect(matches[0]!.snippetMatch).toBe("分式方程");
      expect(matches[1]!.snippet).toContain("一元一次方程的分式方程并验根");
      expect(matches[2]!.snippetAfter).not.toBe("");

      const caseMatches = findAllPdfPageMatches(2, "Hello PDF and pdf reader", "PDF");
      expect(caseMatches).toHaveLength(2);
      expect(caseMatches[0]!.snippetMatch).toBe("PDF");
      expect(caseMatches[1]!.snippetMatch).toBe("pdf");
      expect(findAllPdfPageMatches(1, text, "   ")).toEqual([]);
    });

    it("computePdfTextHighlightRects 支持单项与跨 TextItem 拼接命中计算", () => {
      const rects = computePdfTextHighlightRects({
        items: [
          { str: "分式与分式方程", transform: [14, 0, 0, 14, 40, 700], width: 98, height: 14 },
          { str: "分式", transform: [12, 0, 0, 12, 40, 660], width: 24, height: 12 },
          { str: "方程验根", transform: [12, 0, 0, 12, 70, 660], width: 48, height: 12 },
        ],
        query: "分式方程",
        viewportTransform: [1, 0, 0, -1, 0, 800],
        viewportScale: 1,
        viewportWidth: 600,
        viewportHeight: 800,
      });

      // 第一项内部命中 1 次
      expect(rects.length).toBeGreaterThanOrEqual(1);
      expect(rects[0]!.matchIndexInPage).toBe(0);
      expect(rects[0]!.left).toBeGreaterThan(40);
      expect(rects[0]!.top).toBeGreaterThan(0);
      expect(rects[0]!.width).toBeGreaterThan(10);
      expect(rects[0]!.height).toBeGreaterThan(10);

      // 跨空格拼接匹配也应生成两段高亮矩形
      const crossRects = computePdfTextHighlightRects({
        items: [
          { str: "linear", transform: [12, 0, 0, 12, 20, 700], width: 40, height: 12 },
          { str: "equation", transform: [12, 0, 0, 12, 70, 700], width: 55, height: 12 },
        ],
        query: "linear equation",
        viewportTransform: [1, 0, 0, -1, 0, 800],
        viewportScale: 1,
        viewportWidth: 600,
        viewportHeight: 800,
      });
      expect(crossRects).toHaveLength(2);
      expect(crossRects[0]!.matchIndexInPage).toBe(0);
      expect(crossRects[1]!.matchIndexInPage).toBe(0);
    });

    it("computeScaledImageLayoutSize 基于自然尺寸与缩放比例计算真实布局宽高并在 90°/270° 旋转时交换外框尺寸", () => {
      const normal = computeScaledImageLayoutSize({
        naturalWidth: 1600,
        naturalHeight: 800,
        stageWidth: 800,
        stageHeight: 600,
        zoomPercent: 100,
        rotationDeg: 0,
      });
      expect(normal).toEqual({
        imageWidth: 800,
        imageHeight: 400,
        wrapperWidth: 800,
        wrapperHeight: 400,
      });

      const zoomed = computeScaledImageLayoutSize({
        naturalWidth: 1600,
        naturalHeight: 800,
        stageWidth: 800,
        stageHeight: 600,
        zoomPercent: 250,
        rotationDeg: 0,
      });
      expect(zoomed.imageWidth).toBe(2000);
      expect(zoomed.imageHeight).toBe(1000);
      expect(zoomed.wrapperWidth).toBe(2000);
      expect(zoomed.wrapperHeight).toBe(1000);

      const rotated = computeScaledImageLayoutSize({
        naturalWidth: 1600,
        naturalHeight: 800,
        stageWidth: 800,
        stageHeight: 600,
        zoomPercent: 200,
        rotationDeg: 90,
      });
      expect(rotated.imageWidth).toBe(1600);
      expect(rotated.imageHeight).toBe(800);
      expect(rotated.wrapperWidth).toBe(800);
      expect(rotated.wrapperHeight).toBe(1600);
    });
  });

  describe("2. 站内网页预览弹窗 8 秒超时诊断与零外跳守卫", () => {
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
      style: Record<string, unknown> = { setProperty: () => {}, removeProperty: () => {} };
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

    let root: Root | null = null;
    let restoreGlobals: (() => void) | null = null;

    function mountMiniDom(): MiniElement {
      const keys = [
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
      const g = globalThis as Record<string, unknown>;
      const saved: Record<string, unknown> = {};
      for (const k of keys) saved[k] = g[k];

      const doc = new MiniDocument();
      const container = doc.createElement("div");
      doc.body.appendChild(container);
      const FakeIFrame = class {};
      const fakeWindow = {
        document: doc,
        location: { origin: "http://localhost", pathname: "/", search: "", hash: "" },
        Node: MiniNode,
        Element: MiniElement,
        HTMLElement: MiniElement,
        HTMLIFrameElement: FakeIFrame,
        setTimeout: (...args: Parameters<typeof setTimeout>) => globalThis.setTimeout(...args),
        clearTimeout: (...args: Parameters<typeof clearTimeout>) => globalThis.clearTimeout(...args),
        requestAnimationFrame: (cb: () => void) => {
          cb();
          return 1;
        },
        cancelAnimationFrame: () => {},
        matchMedia: () => ({
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
        addEventListener: () => {},
        removeEventListener: () => {},
        getComputedStyle: () => ({ getPropertyValue: () => "" }),
      };
      doc.defaultView = fakeWindow;
      g.window = fakeWindow;
      g.document = doc;
      g.Node = MiniNode;
      g.Element = MiniElement;
      g.HTMLElement = MiniElement;
      g.Document = MiniDocument;
      g.HTMLIFrameElement = FakeIFrame;
      g.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
      g.IS_REACT_ACT_ENVIRONMENT = true;

      restoreGlobals = () => {
        for (const k of keys) {
          if (saved[k] === undefined) delete g[k];
          else g[k] = saved[k];
        }
      };
      return container;
    }

    afterEach(() => {
      if (root) {
        act(() => {
          root?.unmount();
        });
        root = null;
      }
      restoreGlobals?.();
      restoreGlobals = null;
      resetTrustedPreviewDomains();
      vi.useRealTimers();
    });

    it("InAppWebPreviewDialog 配置 8000ms 超时检测、onError 诊断降级卡片与重试/复制按钮", () => {
      expect(WEB_PREVIEW_LOAD_TIMEOUT_MS).toBe(8000);
      const src = readRepo("src/client/features/shared/InAppWebPreviewDialog.tsx");
      expect(src).toContain("WEB_PREVIEW_LOAD_TIMEOUT_MS");
      expect(src).toContain('setLoadState("timeout")');
      expect(src).toContain('onError={() => setLoadState("error")}');
      expect(src).toContain('data-testid={`${testId}-fallback`}');
      expect(src).toContain('data-testid={`${testId}-fallback-reload-btn`}');
      expect(src).toContain('data-testid={`${testId}-fallback-copy-btn`}');
      expect(src).toContain("刷新重试");
      expect(src).toContain("一键复制链接");
      expect(src).toContain("一键复制支付链接");
      expect(src).toContain("PCI-DSS");
      expect(src).not.toContain('target="_blank"');
      expect(src).not.toContain("window.open(");
    });

    it("checkout 模式支持站内支付徽章、sandbox 权限、8 秒超时与 onError 的 PCI-DSS 降级卡片", async () => {
      vi.useFakeTimers();
      const container = mountMiniDom();
      root = createRoot(container as unknown as HTMLElement);

      await act(async () => {
        root!.render(
          createElement(InAppWebPreviewDialog, {
            open: true,
            onOpenChange: () => {},
            url: "https://checkout.stripe.com/c/pay/cs_live_123",
            mode: "checkout",
            testId: "checkout-preview-test",
          }),
        );
      });

      const dialog = findByTestId(container, "checkout-preview-test");
      expect(dialog).not.toBeNull();
      expect(dialog?.textContent).toContain("站内安全收银台");
      expect(dialog?.textContent).toContain("站内支付");
      expect(dialog?.textContent).toContain("正在站内加载安全收银台...");

      const iframe = findByTestId(container, "checkout-preview-test-iframe");
      expect(iframe).not.toBeNull();
      expect(iframe?.getAttribute("sandbox")).toBe(
        "allow-scripts allow-same-origin allow-forms allow-modals",
      );

      // 8000ms 超时后渲染 PCI-DSS 降级卡片
      await act(async () => {
        await vi.advanceTimersByTimeAsync(WEB_PREVIEW_LOAD_TIMEOUT_MS);
      });

      const timeoutFallback = findByTestId(container, "checkout-preview-test-fallback");
      expect(timeoutFallback).not.toBeNull();
      expect(timeoutFallback?.getAttribute("data-fallback-reason")).toBe("timeout");
      expect(timeoutFallback?.textContent).toContain("PCI-DSS");
      expect(timeoutFallback?.textContent).toContain("刷新重试");
      expect(timeoutFallback?.textContent).toContain("一键复制支付链接");

      // 点击刷新重试恢复加载状态，随后触发 iframe onError 渲染 error 降级卡片
      const reloadBtn = findByTestId(container, "checkout-preview-test-fallback-reload-btn");
      expect(reloadBtn).not.toBeNull();
      const reloadPropsKey = Object.keys(reloadBtn!).find((k) => k.startsWith("__reactProps$"));
      const reloadProps = (reloadBtn as unknown as Record<string, { onClick?: () => void }>)[
        reloadPropsKey!
      ];
      await act(async () => {
        reloadProps?.onClick?.();
      });
      expect(findByTestId(container, "checkout-preview-test-fallback")).toBeNull();

      const reloadedIframe = findByTestId(container, "checkout-preview-test-iframe");
      const iframePropsKey = Object.keys(reloadedIframe!).find((k) => k.startsWith("__reactProps$"));
      const iframeProps = (reloadedIframe as unknown as Record<string, { onError?: () => void }>)[
        iframePropsKey!
      ];
      await act(async () => {
        iframeProps?.onError?.();
      });

      const errorFallback = findByTestId(container, "checkout-preview-test-fallback");
      expect(errorFallback).not.toBeNull();
      expect(errorFallback?.getAttribute("data-fallback-reason")).toBe("error");
      expect(errorFallback?.textContent).toContain("PCI-DSS");
      expect(errorFallback?.textContent).toContain("一键复制支付链接");
    });

    it("checkout 模式遇到非 http/https 协议地址时拦截 iframe 内嵌并仅提供复制链接", async () => {
      const container = mountMiniDom();
      root = createRoot(container as unknown as HTMLElement);

      await act(async () => {
        root!.render(
          createElement(InAppWebPreviewDialog, {
            open: true,
            onOpenChange: () => {},
            url: "javascript:alert(1)",
            mode: "checkout",
            testId: "checkout-unsafe-url-test",
          }),
        );
      });

      expect(findByTestId(container, "checkout-unsafe-url-test-iframe")).toBeNull();
      const dialog = findByTestId(container, "checkout-unsafe-url-test");
      expect(dialog?.textContent).toContain("暂不支持直接内嵌该协议地址");
    });

    it("reference 模式移除 allow-same-origin 仅留最小沙箱与 fullscreen，并拦截同源 URL", async () => {
      const container = mountMiniDom();
      root = createRoot(container as unknown as HTMLElement);

      await act(async () => {
        root!.render(
          createElement(InAppWebPreviewDialog, {
            open: true,
            onOpenChange: () => {},
            url: "https://example.org/docs/algebra",
            mode: "reference",
            testId: "ref-preview-test",
          }),
        );
      });

      const iframe = findByTestId(container, "ref-preview-test-iframe");
      expect(iframe).not.toBeNull();
      expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
      expect(iframe?.getAttribute("sandbox")).not.toContain("allow-same-origin");
      expect(iframe?.getAttribute("allow")).toBe("fullscreen");

      // 同源相对路径或同源完整 URL 必须被站内拦截，绝不渲染 iframe
      await act(async () => {
        root!.render(
          createElement(InAppWebPreviewDialog, {
            open: true,
            onOpenChange: () => {},
            url: "/teacher/settings",
            mode: "reference",
            testId: "ref-same-origin-test",
          }),
        );
      });
      expect(findByTestId(container, "ref-same-origin-test-iframe")).toBeNull();
      const blocked = findByTestId(container, "ref-same-origin-test-security-blocked");
      expect(blocked).not.toBeNull();
      expect(blocked?.getAttribute("data-block-reason")).toBe("same_origin");
      expect(blocked?.textContent).toContain("禁止同源嵌入");
    });

    it("conference 模式移除 display-capture、仅放行受信任 HTTPS 会议域名并拦截未授权/HTTP/同源链接", async () => {
      const container = mountMiniDom();
      root = createRoot(container as unknown as HTMLElement);

      // 1. 受信任 HTTPS 会议域名允许渲染，且移除 display-capture，音视频权限绑定目标源
      await act(async () => {
        root!.render(
          createElement(InAppWebPreviewDialog, {
            open: true,
            onOpenChange: () => {},
            url: "https://meeting.tencent.com/dm/abc123",
            mode: "conference",
            testId: "conf-trusted-test",
          }),
        );
      });

      const iframe = findByTestId(container, "conf-trusted-test-iframe");
      expect(iframe).not.toBeNull();
      const allowAttr = iframe?.getAttribute("allow") ?? "";
      expect(allowAttr).not.toContain("display-capture");
      expect(allowAttr).toBe(
        "camera https://meeting.tencent.com; microphone https://meeting.tencent.com; fullscreen https://meeting.tencent.com; autoplay https://meeting.tencent.com",
      );
      expect(iframe?.getAttribute("sandbox")).toBe(
        "allow-scripts allow-same-origin allow-forms allow-modals",
      );

      // 2. 未授权外部域名被站内安全提示拦截，不渲染 iframe
      await act(async () => {
        root!.render(
          createElement(InAppWebPreviewDialog, {
            open: true,
            onOpenChange: () => {},
            url: "https://evil.example.com/fake-meeting",
            mode: "conference",
            testId: "conf-untrusted-test",
          }),
        );
      });
      expect(findByTestId(container, "conf-untrusted-test-iframe")).toBeNull();
      const untrustedBlocked = findByTestId(container, "conf-untrusted-test-security-blocked");
      expect(untrustedBlocked?.getAttribute("data-block-reason")).toBe(
        "untrusted_conference_domain",
      );
      expect(untrustedBlocked?.textContent).toContain("非受信任会议域名");

      // 3. 纯 HTTP 会议链接被拦截
      await act(async () => {
        root!.render(
          createElement(InAppWebPreviewDialog, {
            open: true,
            onOpenChange: () => {},
            url: "http://meeting.tencent.com/dm/abc123",
            mode: "conference",
            testId: "conf-http-test",
          }),
        );
      });
      expect(findByTestId(container, "conf-http-test-iframe")).toBeNull();
      expect(
        findByTestId(container, "conf-http-test-security-blocked")?.getAttribute("data-block-reason"),
      ).toBe("unsupported_protocol");

      // 4. 运行时下发学校自定义白名单后放行对应子域
      setTrustedPreviewDomains({
        trustedConferenceDomains: ["meet.campus.edu.cn"],
      });
      await act(async () => {
        root!.render(
          createElement(InAppWebPreviewDialog, {
            open: true,
            onOpenChange: () => {},
            url: "https://room1.meet.campus.edu.cn/join/888",
            mode: "conference",
            testId: "conf-custom-test",
          }),
        );
      });
      const customIframe = findByTestId(container, "conf-custom-test-iframe");
      expect(customIframe).not.toBeNull();
      expect(customIframe?.getAttribute("allow")).not.toContain("display-capture");
      expect(customIframe?.getAttribute("allow")).toContain("https://room1.meet.campus.edu.cn");
    });

    it("checkout 模式仅放行受信任支付网关且移除媒体权限，拦截非白名单域名与凭据段/IP", () => {
      const trusted = evaluateInAppWebPreviewUrl(
        "https://openapi.alipay.com/gateway.do?order=1",
        "checkout",
        { currentOrigin: "https://eduos.297782.xyz" },
      );
      expect(trusted.allowed).toBe(true);
      expect(trusted.allow).toBe("fullscreen");
      expect(trusted.allow).not.toContain("camera");
      expect(trusted.allow).not.toContain("microphone");
      expect(trusted.allow).not.toContain("display-capture");

      const untrusted = evaluateInAppWebPreviewUrl(
        "https://phish-pay.example.com/checkout",
        "checkout",
        { currentOrigin: "https://eduos.297782.xyz" },
      );
      expect(untrusted.allowed).toBe(false);
      expect(untrusted.blockReason).toBe("untrusted_checkout_domain");

      const withCreds = evaluateInAppWebPreviewUrl(
        "https://user:pass@checkout.stripe.com/c/pay/123",
        "checkout",
        { currentOrigin: "https://eduos.297782.xyz" },
      );
      expect(withCreds.allowed).toBe(false);
      expect(withCreds.blockReason).toBe("credentials_not_allowed");

      const sameOrigin = evaluateInAppWebPreviewUrl(
        "https://eduos.297782.xyz/api/auth/me",
        "checkout",
        { currentOrigin: "https://eduos.297782.xyz" },
      );
      expect(sameOrigin.allowed).toBe(false);
      expect(sameOrigin.blockReason).toBe("same_origin");

      const privateIp = evaluateInAppWebPreviewUrl(
        "https://192.168.1.10/pay",
        "checkout",
        { currentOrigin: "https://eduos.297782.xyz" },
      );
      expect(privateIp.allowed).toBe(false);
      expect(privateIp.blockReason).toBe("private_or_ip_host");
    });
  });

  describe("3. PDF 阅读器切页解耦、单页容错、摘要高亮与移动端覆盖式目录守卫", () => {
    it("InAppPdfViewer 将 initialPage 移出 loadDocument 依赖并具备多命中摘要条、画布高亮层与移动端浮层目录", () => {
      const src = readRepo("src/client/features/shared/InAppPdfViewer.tsx");
      // loadDocument 仅依赖 [url, reloadNonce]，不因 initialPage 变化销毁文档
      expect(src).toContain("initialPageRef.current");
      expect(src).toContain("}, [url, reloadNonce]);");
      expect(src).not.toContain("}, [url, reloadNonce, initialPage]);");

      // 单页错误局部重试 + 下载原文件兜底
      expect(src).toContain('data-testid="in-app-pdf-page-render-error"');
      expect(src).toContain('data-testid="in-app-pdf-page-retry-btn"');
      expect(src).toContain('data-testid="in-app-pdf-page-error-download-btn"');

      // 多命中检索摘要条与轻量画布高亮层
      expect(src).toContain("findAllPdfPageMatches");
      expect(src).toContain("computePdfTextHighlightRects");
      expect(src).toContain('data-testid="in-app-pdf-search-summary-bar"');
      expect(src).toContain('data-testid="in-app-pdf-search-summary-toggle"');
      expect(src).toContain('data-testid="in-app-pdf-highlight-layer"');

      // 移动端覆盖式目录（< md 绝对定位浮层 + 遮罩 + 选章自动关闭）
      expect(src).toContain('data-testid="in-app-pdf-outline-backdrop"');
      expect(src).toContain('data-testid="in-app-pdf-outline-close-btn"');
      expect(src).toContain("absolute inset-y-0 left-0 z-30");
      expect(src).toContain('window.matchMedia("(max-width: 767px)").matches');
    });
  });

  describe("4. 图片缩放裁切修复与遗留文案清理守卫", () => {
    it("InAppDocumentPreviewDialog 改用真实布局宽高缩放且不再叠加 transform: scale", () => {
      const src = readRepo("src/client/features/shared/InAppDocumentPreviewDialog.tsx");
      expect(src).toContain("computeScaledImageLayoutSize");
      expect(src).toContain('data-testid="in-app-image-stage"');
      expect(src).toContain('data-testid="in-app-image-layout-box"');
      expect(src).not.toContain("scale(${imgZoom");
    });

    it("ParentTextbooksView 与 PhotoAnnotationCanvas 不再残留「新窗口/新标签页」旧文案", () => {
      const parentTextbooks = readRepo("src/client/features/parent/ParentTextbooksView.tsx");
      const photoCanvas = readRepo("src/client/components/assignments/PhotoAnnotationCanvas.tsx");
      expect(parentTextbooks).not.toContain("新窗口");
      expect(parentTextbooks).not.toContain("新标签页");
      expect(photoCanvas).not.toContain("新窗口");
      expect(photoCanvas).not.toContain("新标签页");
    });
  });
});
