import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { renderAnnotatedImageToBlob } from "@/components/assignments/PhotoAnnotationCanvas";
import { GradingContentErrorBoundary } from "@/features/teacher/TeacherAssignmentsView";
import {
  __resetErrorReporterForTests,
  flushErrorReports,
  initErrorReporter,
  isErrorReportedByBoundary,
  sanitizeUrl,
  type ClientErrorEvent,
} from "@/lib/errorReporter";
import { createAbortError } from "@/lib/abort";
import {
  MAX_OFFLINE_AUTO_RETRIES,
  MemoryOfflineQueueStorage,
  OfflineWriteQueueManager,
} from "@/lib/offline-queue";
import {
  fetchPublicShareApi,
  submitPublicAnnouncementReceiptApi,
} from "@/lib/wechat-share";
import { createTinyAsrClient, type TinyAsrWorkerLike } from "@/lib/tinyasr/engine";
import {
  clearTinyAsrCache,
  getCachedBuffer,
  getTinyAsrCacheStatus,
  putCachedBuffer,
} from "@/lib/tinyasr/cache";
import { TinyAsrError } from "@/lib/tinyasr/types";
import {
  TtsService,
  clearCachedPiperModel,
  fetchPiperAssetWithCache,
  getCachedPiperModelStatus,
  type PiperWorkerLike,
} from "@/lib/tts";
import { useSpeechRecognition } from "@/hooks/useSpeechRecognition";
import InAppPdfViewer from "@/features/shared/InAppPdfViewer";
import { InAppDocumentPreviewDialog } from "@/features/shared/InAppDocumentPreviewDialog";

const ROOT = resolve(process.cwd());

const pdfjsMocks = vi.hoisted(() => ({
  getDocument: vi.fn(),
}));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: pdfjsMocks.getDocument,
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-testid": "mock-dialog" }, children) : null,
  DialogContent: ({ children, ...props }: { children?: ReactNode; [k: string]: unknown }) =>
    createElement("div", props, children),
  DialogHeader: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  DialogTitle: ({ children }: { children?: ReactNode }) => createElement("h2", null, children),
  DialogDescription: ({ children }: { children?: ReactNode }) => createElement("p", null, children),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    asChild,
    onClick,
    disabled,
    type,
    ...props
  }: {
    children?: ReactNode;
    asChild?: boolean;
    onClick?: (e: unknown) => void;
    disabled?: boolean;
    type?: string;
    [k: string]: unknown;
  }) => {
    if (asChild) return createElement("span", null, children);
    const domProps: Record<string, unknown> = { type: type ?? "button", disabled, onClick };
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith("data-") || k.startsWith("aria-")) domProps[k] = v;
    }
    return createElement("button", domProps, children);
  },
}));

vi.mock("@/components/ui/paper", () => ({
  Paper: ({ children, ...props }: { children?: ReactNode; [k: string]: unknown }) => {
    const domProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith("data-") || k.startsWith("aria-") || k === "role") domProps[k] = v;
    }
    return createElement("div", domProps, children);
  },
}));

vi.mock("@/components/ui/input", () => ({
  Input: ({
    value,
    onChange,
    disabled,
    placeholder,
    ...props
  }: {
    value?: string;
    onChange?: (e: unknown) => void;
    disabled?: boolean;
    placeholder?: string;
    [k: string]: unknown;
  }) => {
    const domProps: Record<string, unknown> = { value, onChange, disabled, placeholder };
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith("data-") || k.startsWith("aria-")) domProps[k] = v;
    }
    return createElement("input", domProps);
  },
}));

vi.mock("@/components/ui/badge", () => ({
  Badge: ({ children, ...props }: { children?: ReactNode; [k: string]: unknown }) => {
    const domProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith("data-") || k.startsWith("aria-")) domProps[k] = v;
    }
    return createElement("span", domProps, children);
  },
}));

interface MockElement {
  nodeType: number;
  tagName: string;
  attrs: Map<string, string>;
  style: Record<string, string> & { setProperty: (k: string, v: string) => void };
  childNodes: MockNode[];
  parentNode: MockElement | null;
  ownerDocument: unknown;
  listeners: Map<string, Set<(e: unknown) => void>>;
  value?: string;
  disabled?: boolean;
  width?: number;
  height?: number;
  clientWidth?: number;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  appendChild: <T extends MockNode>(child: T) => T;
  removeChild: <T extends MockNode>(child: T) => T;
  insertBefore: <T extends MockNode>(child: T, ref?: MockNode | null) => T;
  addEventListener: (type: string, fn: (e: unknown) => void) => void;
  removeEventListener: (type: string, fn: (e: unknown) => void) => void;
  dispatchEvent: (event: { type: string; preventDefault?: () => void }) => boolean;
  getContext: (type: string) => Record<string, unknown> | null;
  classList: {
    add: () => void;
    remove: () => void;
    contains: () => boolean;
    toggle: () => boolean;
  };
  contains: (other: unknown) => boolean;
  focus: () => void;
  getBoundingClientRect: () => { width: number; height: number; top: number; left: number; right: number; bottom: number };
  querySelector: () => null;
  querySelectorAll: () => never[];
  closest: () => null;
}

type MockNode =
  | MockElement
  | { nodeType: 3; nodeValue: string; ownerDocument: unknown; parentNode: MockElement | null }
  | { nodeType: 8; nodeValue: string; ownerDocument: unknown; parentNode: MockElement | null };

function findByTestId(node: MockNode, testId: string): MockElement | null {
  if (node.nodeType === 1) {
    const el = node as MockElement;
    if (el.attrs.get("data-testid") === testId) return el;
    for (const child of el.childNodes) {
      const hit = findByTestId(child, testId);
      if (hit) return hit;
    }
  }
  return null;
}

function findFirstByTag(node: MockNode, tagName: string): MockElement | null {
  const upper = tagName.toUpperCase();
  if (node.nodeType === 1) {
    const el = node as MockElement;
    if (el.tagName === upper) return el;
    for (const child of el.childNodes) {
      const hit = findFirstByTag(child, upper);
      if (hit) return hit;
    }
  }
  return null;
}

function getTextContent(node: MockNode): string {
  if (node.nodeType === 3 && "nodeValue" in node) return node.nodeValue;
  if (node.nodeType === 1) {
    const el = node as MockElement & { textContent?: string };
    if (typeof el.textContent === "string" && el.textContent.length > 0) {
      return el.textContent;
    }
    return el.childNodes.map(getTextContent).join("");
  }
  return "";
}

function triggerClick(el: MockElement): void {
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      const props = (el as unknown as Record<string, { onClick?: (e: unknown) => void }>)[key];
      props?.onClick?.({ preventDefault() {}, stopPropagation() {} });
      return;
    }
  }
  el.dispatchEvent({ type: "click" });
}

function triggerInputChange(el: MockElement, value: string): void {
  el.value = value;
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      const props = (el as unknown as Record<string, { onChange?: (e: unknown) => void }>)[key];
      props?.onChange?.({ target: { value }, currentTarget: { value } });
      return;
    }
  }
}

function triggerFormSubmit(el: MockElement): void {
  for (const key of Object.keys(el)) {
    if (key.startsWith("__reactProps$")) {
      const props = (el as unknown as Record<string, { onSubmit?: (e: unknown) => void }>)[key];
      props?.onSubmit?.({ preventDefault() {}, stopPropagation() {} });
      return;
    }
  }
}

function installMiniDom() {
  const windowListeners = new Map<string, Set<(e: unknown) => void>>();
  const docListeners = new Map<string, Set<(e: unknown) => void>>();

  const makeElement = (tag: string): MockElement => {
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Set<(e: unknown) => void>>();
    const styleObj = {
      setProperty(k: string, v: string) {
        (styleObj as unknown as Record<string, string>)[k] = v;
      },
    } as Record<string, string> & { setProperty: (k: string, v: string) => void };

    const el: MockElement = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      attrs,
      style: styleObj,
      childNodes: [],
      parentNode: null,
      ownerDocument: miniDoc,
      listeners,
      clientWidth: 800,
      setAttribute(k: string, v: string) {
        attrs.set(k, String(v));
      },
      getAttribute(k: string) {
        return attrs.get(k) ?? null;
      },
      removeAttribute(k: string) {
        attrs.delete(k);
      },
      appendChild<T extends MockNode>(child: T): T {
        if (child.parentNode) {
          const prevIdx = child.parentNode.childNodes.indexOf(child);
          if (prevIdx >= 0) child.parentNode.childNodes.splice(prevIdx, 1);
        }
        child.parentNode = el;
        el.childNodes.push(child);
        return child;
      },
      removeChild<T extends MockNode>(child: T): T {
        const idx = el.childNodes.indexOf(child);
        if (idx >= 0) el.childNodes.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      insertBefore<T extends MockNode>(child: T, ref?: MockNode | null): T {
        if (child.parentNode) {
          const prevIdx = child.parentNode.childNodes.indexOf(child);
          if (prevIdx >= 0) child.parentNode.childNodes.splice(prevIdx, 1);
        }
        child.parentNode = el;
        if (ref) {
          const idx = el.childNodes.indexOf(ref);
          if (idx >= 0) {
            el.childNodes.splice(idx, 0, child);
            return child;
          }
        }
        el.childNodes.push(child);
        return child;
      },
      addEventListener(type: string, fn: (e: unknown) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (e: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent(event: { type: string }) {
        for (const fn of listeners.get(event.type) ?? []) {
          fn(event);
        }
        return true;
      },
      getContext(type: string) {
        return type === "2d" ? {} : null;
      },
      classList: {
        add() {},
        remove() {},
        contains: () => false,
        toggle: () => false,
      },
      contains(other: unknown) {
        if (other === el) return true;
        return el.childNodes.some((c) => (c.nodeType === 1 ? (c as MockElement).contains(other) : c === other));
      },
      focus() {},
      getBoundingClientRect() {
        return { width: 240, height: 48, top: 0, left: 0, right: 240, bottom: 48 };
      },
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      closest() {
        return null;
      },
    };
    return el;
  };

  const miniDoc: Record<string, unknown> = {
    nodeType: 9,
    visibilityState: "visible",
    activeElement: null,
    documentElement: null as unknown,
    body: null as unknown,
    head: null as unknown,
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    createElement(tag: string) {
      return makeElement(tag);
    },
    createElementNS(_ns: string, tag: string) {
      return makeElement(tag);
    },
    createTextNode(text: string) {
      return { nodeType: 3, nodeValue: text, ownerDocument: miniDoc, parentNode: null };
    },
    createComment(text: string) {
      return { nodeType: 8, nodeValue: text, ownerDocument: miniDoc, parentNode: null };
    },
    addEventListener(type: string, fn: (e: unknown) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
  };
  const htmlEl = Object.assign(makeElement("html"), { lang: "zh-CN" });
  miniDoc.documentElement = htmlEl;
  miniDoc.body = makeElement("body");
  miniDoc.head = makeElement("head");

  class DummyIFrameElement {}
  const miniWin: Record<string, unknown> = {
    document: miniDoc,
    location: { origin: "https://eduos.297782.xyz", pathname: "/teacher/assignments", search: "", hash: "" },
    devicePixelRatio: 1,
    HTMLIFrameElement: DummyIFrameElement,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener(type: string, fn: (e: unknown) => void) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      windowListeners.get(type)?.delete(fn);
    },
  };

  vi.stubGlobal("window", miniWin);
  vi.stubGlobal("document", miniDoc);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("HTMLIFrameElement", DummyIFrameElement);

  const container = makeElement("div");
  return { container, miniWin, miniDoc };
}

function captureTelemetryEvents(
  passthroughFetch?: (url: string, init?: RequestInit) => Promise<Response>,
): ClientErrorEvent[] {
  const sent: ClientErrorEvent[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.includes("/telemetry/client-errors")) {
      if (typeof init?.body === "string") {
        const parsed = JSON.parse(init.body) as { events?: ClientErrorEvent[] };
        if (Array.isArray(parsed.events)) {
          sent.push(...parsed.events);
        }
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (passthroughFetch) {
      return passthroughFetch(url, init);
    }
    return new Response("{}", { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  initErrorReporter({
    flushIntervalMs: 60_000,
    dedupWindowMs: 0,
    maxEventsPerMinute: 100,
  });
  return sent;
}

describe("高危端侧模块遥测、局部错误边界与路径 Token 脱敏", () => {
  beforeEach(() => {
    __resetErrorReporterForTests();
    pdfjsMocks.getDocument.mockReset();
  });

  afterEach(() => {
    __resetErrorReporterForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("1. TinyASR 端侧语音遥测补齐", () => {
    it("Worker 初始化失败、错误消息与 worker.onerror 均上报脱敏遥测事件", async () => {
      const sent = captureTelemetryEvents();

      // 1) Worker init failure
      const failingInitClient = createTinyAsrClient({
        createWorker: () => {
          throw new Error("Worker spawn blocked by CSP");
        },
      });
      await expect(failingInitClient.ensureLoaded("zh-CN")).rejects.toThrow("Worker spawn blocked by CSP");

      // 2) Worker error message & worker.onerror
      let workerInstance: TinyAsrWorkerLike | null = null;
      const onErrorCb = vi.fn();
      const client = createTinyAsrClient({
        createWorker: () => {
          workerInstance = {
            onmessage: null,
            onerror: null,
            postMessage: vi.fn(),
            terminate: vi.fn(),
          };
          return workerInstance;
        },
      });

      const loadPromise = client.ensureLoaded("zh-CN");
      // Emit error message for pending init request
      workerInstance!.onmessage?.({
        data: {
          type: "error",
          requestId: 1,
          code: "model-load-failed",
          message: "ONNX model download failed with token=secret_123",
        },
      } as MessageEvent);
      await expect(loadPromise).rejects.toThrow("ONNX model download failed");

      // Emit worker.onerror
      workerInstance!.onerror?.({
        message: "Uncaught WASM trap in TinyASR worker",
      } as ErrorEvent);

      flushErrorReports(false);

      expect(sent.some((e) => e.errorType === "TinyAsrWorkerInitError" && e.metadata?.scope === "tinyasr" && e.metadata?.stage === "worker-init")).toBe(true);
      const workerMsgEvt = sent.find((e) => e.errorType === "TinyAsrWorkerError");
      expect(workerMsgEvt?.metadata).toMatchObject({
        scope: "tinyasr",
        stage: "worker-message",
        code: "model-load-failed",
        fallback: "browser-speech",
      });
      expect(workerMsgEvt?.message).not.toContain("secret_123");
      expect(sent.some((e) => e.errorType === "TinyAsrWorkerRuntimeError" && e.metadata?.stage === "worker-runtime")).toBe(true);
      expect(onErrorCb).not.toHaveBeenCalled();
    });

    it("TinyASR Cache API / OPFS / IndexedDB 缓存异常均上报遥测，且忽略 OPFS 正常 NotFoundError", async () => {
      const sent = captureTelemetryEvents();

      // Cache API failure
      vi.stubGlobal("caches", {
        open: vi.fn().mockRejectedValue(new Error("QuotaExceededError: cache full")),
        delete: vi.fn().mockRejectedValue(new Error("Cache delete denied")),
      });
      // OPFS normal NotFoundError on read (should NOT report), write failure (SHOULD report)
      const notFoundErr = Object.assign(new Error("File not found"), { name: "NotFoundError" });
      vi.stubGlobal("navigator", {
        storage: {
          getDirectory: vi.fn().mockResolvedValue({
            getDirectoryHandle: vi.fn().mockImplementation(async (_name: string, opts?: { create?: boolean }) => {
              if (!opts?.create) throw notFoundErr;
              throw new Error("OPFS quota exceeded");
            }),
            removeEntry: vi.fn().mockRejectedValue(notFoundErr),
          }),
        },
      });
      vi.stubGlobal("indexedDB", {
        open: vi.fn(() => {
          const req: Record<string, unknown> = {};
          queueMicrotask(() => {
            req.error = new Error("IDB open failed");
            (req.onerror as (() => void) | undefined)?.();
          });
          return req;
        }),
      });

      expect(await getCachedBuffer("model-zh")).toBeNull();
      expect(await putCachedBuffer("model-zh", new ArrayBuffer(16))).toBe(false);
      await getTinyAsrCacheStatus();
      await clearTinyAsrCache();

      flushErrorReports(false);

      expect(sent.some((e) => e.metadata?.scope === "tinyasr" && e.metadata?.backend === "cache-api" && e.metadata?.stage === "cache-read")).toBe(true);
      expect(sent.some((e) => e.metadata?.scope === "tinyasr" && e.metadata?.backend === "cache-api" && e.metadata?.stage === "cache-write")).toBe(true);
      expect(sent.some((e) => e.metadata?.scope === "tinyasr" && e.metadata?.backend === "opfs" && e.metadata?.stage === "cache-write")).toBe(true);
      expect(sent.some((e) => e.metadata?.scope === "tinyasr" && e.metadata?.backend === "indexeddb" && e.metadata?.stage === "cache-write")).toBe(true);
      // NotFoundError on OPFS read must not be reported
      expect(sent.some((e) => e.metadata?.backend === "opfs" && e.metadata?.stage === "cache-read")).toBe(false);
    });

    it("useSpeechRecognition 在 TinyASR 启动失败降级至浏览器原生语音前上报遥测且不阻塞降级", async () => {
      const sent = captureTelemetryEvents();
      const { container, miniWin } = installMiniDom();

      const browserStartSpy = vi.fn();
      class MockBrowserSpeechRecognition {
        lang = "";
        continuous = false;
        interimResults = false;
        maxAlternatives = 1;
        onstart: (() => void) | null = null;
        onresult: ((e: unknown) => void) | null = null;
        onerror: ((e: unknown) => void) | null = null;
        onend: (() => void) | null = null;
        start() {
          browserStartSpy();
          this.onstart?.();
        }
        stop() {}
        abort() {}
      }
      miniWin.SpeechRecognition = MockBrowserSpeechRecognition;
      vi.stubGlobal("SpeechRecognition", MockBrowserSpeechRecognition);
      vi.stubGlobal("Worker", class {});
      vi.stubGlobal("navigator", {
        mediaDevices: { getUserMedia: vi.fn() },
      });

      let hookRef: ReturnType<typeof useSpeechRecognition> | null = null;
      function Harness() {
        hookRef = useSpeechRecognition({
          locale: "zh-CN",
          loadTinyAsrModule: async () => ({
            getSharedTinyAsrClient: () =>
              ({
                start: async () => {
                  throw new TinyAsrError("model-download-failed", "WASM model 404", true);
                },
                stop: async () => "",
                cancel: async () => {},
              }) as never,
          }),
        });
        return createElement("div", null, hookRef.status);
      }

      const root: Root = createRoot(container as unknown as Element);
      await act(async () => {
        root.render(createElement(Harness));
      });
      await act(async () => {
        hookRef!.start();
        await Promise.resolve();
        await Promise.resolve();
      });

      flushErrorReports(false);

      expect(browserStartSpy).toHaveBeenCalledTimes(1);
      expect(hookRef!.activeEngine).toBe("browser");
      expect(hookRef!.status).toBe("listening");
      const fallbackEvt = sent.find((e) => e.errorType === "TinyAsrFallbackError");
      expect(fallbackEvt?.metadata).toMatchObject({
        scope: "tinyasr",
        stage: "start-fallback",
        code: "model-download-failed",
        fallback: "browser-speech",
      });

      await act(async () => {
        root.unmount();
      });
    });
  });

  describe("2. Piper TTS 端侧语音与缓存遥测补齐", () => {
    it("AudioContext 播放异常、Worker 异常、handlePiperFailure 与 SpeechSynthesisUtterance.onerror 均上报遥测并平滑降级", () => {
      const sent = captureTelemetryEvents();

      const spokenUtterances: Array<{ onerror?: ((e: unknown) => void) | null }> = [];
      class MockUtterance {
        text: string;
        lang = "";
        rate = 1;
        voice: unknown = null;
        onstart: (() => void) | null = null;
        onpause: (() => void) | null = null;
        onresume: (() => void) | null = null;
        onend: (() => void) | null = null;
        onerror: ((e: unknown) => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      }
      class BrokenAudioContext {
        state = "running";
        destination = {};
        createBuffer() {
          throw new Error("AudioContext decode buffer failed");
        }
        close() {
          return Promise.resolve();
        }
      }

      vi.stubGlobal("SpeechSynthesisUtterance", MockUtterance);
      vi.stubGlobal("window", {
        AudioContext: BrokenAudioContext,
        speechSynthesis: {
          speak: vi.fn((u: MockUtterance) => {
            spokenUtterances.push(u);
            u.onstart?.();
          }),
          cancel: vi.fn(),
          getVoices: () => [],
        },
      });

      let worker: PiperWorkerLike | null = null;
      const service = new TtsService({
        isPiperSupported: () => true,
        isBrowserSpeechSupported: () => true,
        getEnginePreference: () => "piper",
        createWorker: () => {
          worker = {
            postMessage: vi.fn(),
            terminate: vi.fn(),
            onmessage: null,
            onerror: null,
          };
          return worker;
        },
      });

      // 1) AudioContext playback error -> triggers PiperAudioDecodeError + PiperFallbackError + browser fallback
      service.speak("你好同学", 1.0);
      worker!.onmessage?.({
        data: { type: "chunk", requestId: 1, audio: new Float32Array([0.1, 0.2]), sampleRate: 22050 },
      } as MessageEvent);
      expect(spokenUtterances).toHaveLength(1);

      // 2) Browser utterance onerror with "canceled" (ignored) vs "synthesis-failed" (reported)
      spokenUtterances[0]!.onerror?.({ error: "canceled" });

      service.speak("第二句朗读", 1.0);
      worker!.onerror?.({ message: "Piper worker crashed" } as ErrorEvent);
      expect(spokenUtterances).toHaveLength(2);
      spokenUtterances[1]!.onerror?.({ error: "synthesis-failed" });

      flushErrorReports(false);

      expect(sent.some((e) => e.errorType === "PiperAudioDecodeError" && e.metadata?.scope === "piper-tts" && e.metadata?.stage === "audio-playback")).toBe(true);
      expect(sent.some((e) => e.errorType === "PiperWorkerError" && e.metadata?.scope === "piper-tts" && e.metadata?.stage === "worker-runtime")).toBe(true);
      expect(sent.some((e) => e.errorType === "PiperFallbackError" && e.metadata?.scope === "piper-tts" && e.metadata?.fallback === "browser-speech")).toBe(true);
      const browserErrs = sent.filter((e) => e.errorType === "BrowserSpeechSynthesisError");
      expect(browserErrs).toHaveLength(1);
      expect(browserErrs[0]?.metadata).toMatchObject({
        scope: "piper-tts",
        stage: "browser-speech",
        errorCode: "synthesis-failed",
      });
    });

    it("Piper model-cache 缓存读写/状态/清理与下载失败均上报遥测且不阻塞内存返回", async () => {
      const sent = captureTelemetryEvents();

      const brokenCacheStorage = {
        open: vi.fn().mockRejectedValue(new Error("CacheStorage quota exceeded")),
        delete: vi.fn().mockRejectedValue(new Error("CacheStorage delete error")),
      } as unknown as CacheStorage;

      const bytes = await fetchPiperAssetWithCache("model.onnx", {
        asset: "model",
        cacheStorage: brokenCacheStorage,
        fetchImpl: vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })),
      });
      expect(bytes.byteLength).toBe(3);

      await expect(
        fetchPiperAssetWithCache("missing.onnx", {
          asset: "model",
          cacheStorage: null,
          fetchImpl: vi.fn(async () => new Response("Not found", { status: 503 })),
        }),
      ).rejects.toThrow("HTTP 503");

      await getCachedPiperModelStatus(brokenCacheStorage);
      await clearCachedPiperModel(brokenCacheStorage);

      flushErrorReports(false);

      expect(sent.some((e) => e.errorType === "PiperCacheError" && e.metadata?.stage === "cache-read")).toBe(true);
      expect(sent.some((e) => e.errorType === "PiperCacheError" && e.metadata?.stage === "cache-write")).toBe(true);
      expect(sent.some((e) => e.errorType === "PiperModelFetchError" && e.metadata?.stage === "model-download")).toBe(true);
      expect(sent.some((e) => e.errorType === "PiperCacheError" && e.metadata?.stage === "cache-status")).toBe(true);
      expect(sent.some((e) => e.errorType === "PiperCacheError" && e.metadata?.stage === "cache-clear")).toBe(true);
    });
  });

  describe("3. InAppPdfViewer 异常上报、过滤取消异常与可见错误态", () => {
    it("loadDocument 失败上报 PdfLoadError 并渲染可见错误态与重试入口", async () => {
      const sent = captureTelemetryEvents();
      const { container } = installMiniDom();

      pdfjsMocks.getDocument.mockImplementation(() => ({
        promise: Promise.reject(new Error("Invalid PDF structure")),
        destroy: vi.fn().mockResolvedValue(undefined),
      }));

      const root = createRoot(container as unknown as Element);
      await act(async () => {
        root.render(createElement(InAppPdfViewer, { url: "/api/textbooks/t1/pdf" }));
        await Promise.resolve();
        await Promise.resolve();
      });

      flushErrorReports(false);

      expect(findByTestId(container, "in-app-pdf-error")).not.toBeNull();
      expect(findByTestId(container, "in-app-pdf-retry-btn")).not.toBeNull();
      expect(sent.some((e) => e.errorType === "PdfLoadError" && e.metadata?.scope === "in-app-pdf-viewer" && e.metadata?.stage === "load-document")).toBe(true);

      await act(async () => {
        root.unmount();
      });
    });

    it("renderPage 过滤 RenderingCancelledException，非取消渲染失败上报并展示可见重试态，搜索异常展示提示并上报", async () => {
      const sent = captureTelemetryEvents();
      const { container } = installMiniDom();

      let renderAttempt = 0;
      const mockPage = {
        getViewport: () => ({ width: 600, height: 800 }),
        render: vi.fn(() => {
          renderAttempt += 1;
          if (renderAttempt === 1) {
            const cancelErr = new Error("Rendering cancelled");
            cancelErr.name = "RenderingCancelledException";
            return { cancel: vi.fn(), promise: Promise.reject(cancelErr) };
          }
          if (renderAttempt === 2) {
            return { cancel: vi.fn(), promise: Promise.reject(new Error("Canvas GPU context lost")) };
          }
          return { cancel: vi.fn(), promise: Promise.resolve() };
        }),
        getTextContent: vi.fn().mockRejectedValue(new Error("Corrupted font stream")),
      };

      pdfjsMocks.getDocument.mockReturnValue({
        promise: Promise.resolve({
          numPages: 2,
          getPage: vi.fn().mockResolvedValue(mockPage),
          getOutline: vi.fn().mockResolvedValue(null),
        }),
        destroy: vi.fn().mockResolvedValue(undefined),
      });

      const waitUntil = async (predicate: () => boolean, timeoutMs = 1000) => {
        const deadline = Date.now() + timeoutMs;
        while (!predicate() && Date.now() < deadline) {
          await act(async () => {
            await new Promise((r) => setTimeout(r, 5));
          });
        }
      };

      const root = createRoot(container as unknown as Element);
      // Attempt 1: RenderingCancelledException -> must NOT report or show error
      await act(async () => {
        root.render(createElement(InAppPdfViewer, { url: "/api/textbooks/t2/pdf" }));
      });
      await waitUntil(() => renderAttempt >= 1 && findByTestId(container, "in-app-pdf-next-btn") !== null);
      flushErrorReports(false);
      expect(sent.filter((e) => e.errorType === "PdfRenderPageError")).toHaveLength(0);
      expect(findByTestId(container, "in-app-pdf-page-render-error")).toBeNull();

      // Trigger page change -> Attempt 2: real render error -> reports & shows visible retry UI
      const nextBtn = findByTestId(container, "in-app-pdf-next-btn");
      expect(nextBtn).not.toBeNull();
      await act(async () => {
        triggerClick(nextBtn!);
      });
      await waitUntil(() => findByTestId(container, "in-app-pdf-page-render-error") !== null);
      flushErrorReports(false);
      expect(sent.some((e) => e.errorType === "PdfRenderPageError" && e.metadata?.scope === "in-app-pdf-viewer" && e.metadata?.stage === "render-page")).toBe(true);
      const retryBtn = findByTestId(container, "in-app-pdf-page-retry-btn");
      expect(findByTestId(container, "in-app-pdf-page-render-error")).not.toBeNull();
      expect(retryBtn).not.toBeNull();

      // Click retry -> Attempt 3 succeeds and clears visible page render error
      await act(async () => {
        triggerClick(retryBtn!);
      });
      await waitUntil(() => findByTestId(container, "in-app-pdf-page-render-error") === null);
      expect(findByTestId(container, "in-app-pdf-page-render-error")).toBeNull();

      // Trigger search -> getTextContent rejects -> reports PdfSearchError and renders in-app search error
      const searchInput = findByTestId(container, "in-app-pdf-search-input");
      expect(searchInput).not.toBeNull();
      await act(async () => {
        triggerInputChange(searchInput!, "勾股定理");
      });
      const searchForm = searchInput!.parentNode!;
      await act(async () => {
        triggerFormSubmit(searchForm);
      });
      await waitUntil(() => findByTestId(container, "in-app-pdf-search-error") !== null);
      flushErrorReports(false);
      expect(sent.some((e) => e.errorType === "PdfSearchError" && e.metadata?.scope === "in-app-pdf-viewer" && e.metadata?.stage === "search")).toBe(true);
      const searchErrorEl = findByTestId(container, "in-app-pdf-search-error");
      expect(searchErrorEl).not.toBeNull();
      expect(getTextContent(searchErrorEl!)).toContain("全文检索失败");

      await act(async () => {
        root.unmount();
      });
    });
  });

  describe("4. 局部 ErrorBoundary 隔离恢复与 GradingContentErrorBoundary 去重上报", () => {
    it("ErrorBoundary 在子组件抛错时局部兜底，切换 resetKeys 后自动恢复", async () => {
      const sent = captureTelemetryEvents();
      const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { container } = installMiniDom();

      function MaybeCrash({ tab }: { tab: string }) {
        if (tab === "broken") {
          throw new Error("Simulated tab crash");
        }
        return createElement("div", { "data-testid": `healthy-${tab}` }, `Tab: ${tab}`);
      }

      let setTabFn: ((next: string) => void) | null = null;
      function WorkbenchShell() {
        const [tab, setTab] = useState("broken");
        setTabFn = setTab;
        return createElement(
          "div",
          null,
          createElement("nav", { "data-testid": "workbench-nav" }, "导航栏保持正常"),
          createElement(ErrorBoundary, {
            variant: "section",
            scope: "teacher-tab",
            resetKeys: [tab],
            children: createElement(MaybeCrash, { tab }),
          }),
        );
      }

      const root = createRoot(container as unknown as Element);
      await act(async () => {
        root.render(createElement(WorkbenchShell));
      });

      flushErrorReports(false);
      // 外层导航不受影响，局部边界兜底生效
      expect(findByTestId(container, "workbench-nav")).not.toBeNull();
      expect(findByTestId(container, "error-boundary-teacher-tab")).not.toBeNull();
      expect(sent.some((e) => e.errorType === "ReactErrorBoundary" && e.metadata?.scope === "teacher-tab")).toBe(true);

      // 切换标签页（修改 resetKeys）后自动恢复
      await act(async () => {
        setTabFn!("overview");
      });
      expect(findByTestId(container, "error-boundary-teacher-tab")).toBeNull();
      expect(findByTestId(container, "healthy-overview")).not.toBeNull();

      consoleErrorSpy.mockRestore();
      await act(async () => {
        root.unmount();
      });
    });

    it("预览弹窗、批注画布、教具渲染器与三端工作台均在 Suspense 外层配置局部 ErrorBoundary 与 resetKeys", () => {
      const checks: Array<{ file: string; scope: string; resetKeyToken: string }> = [
        {
          file: "src/client/features/shared/InAppDocumentPreviewDialog.tsx",
          scope: 'scope="in-app-document-preview-pdf"',
          resetKeyToken: "resetKeys={[resolvedUrl, initialPage, open]}",
        },
        {
          file: "src/client/components/assignments/PhotoAnnotationCanvas.tsx",
          scope: 'scope="photo-annotation-pdf"',
          resetKeyToken: "resetKeys={[currentKey, safePageIndex, inFullscreen]}",
        },
        {
          file: "src/client/features/subject-tools/SubjectToolContentRenderer.tsx",
          scope: "scope={`subject-tool-${match.block.toolId}`}",
          resetKeyToken: "resetKeys={[match.block.toolId, match.index, mode, content]}",
        },
        {
          file: "src/client/features/workspaces/StudentWorkbench.tsx",
          scope: 'scope="student-tab"',
          resetKeyToken: "resetKeys={[normalizedTab]}",
        },
        {
          file: "src/client/features/workspaces/TeacherWorkbench.tsx",
          scope: 'scope="teacher-tab"',
          resetKeyToken: "resetKeys={[activeTab]}",
        },
        {
          file: "src/client/features/workspaces/ParentWorkbench.tsx",
          scope: 'scope="parent-tab"',
          resetKeyToken: "resetKeys={[safeTab, activeChild.studentId]}",
        },
      ];

      for (const item of checks) {
        const src = readFileSync(resolve(ROOT, item.file), "utf8");
        expect(src).toContain('variant="section"');
        expect(src).toContain(item.scope);
        expect(src).toContain(item.resetKeyToken);
      }
    });

    it("GradingContentErrorBoundary 接入 markErrorReportedByBoundary 与 reportClientError、不调用 console.error 并展示脱敏 eventId", () => {
      const sent = captureTelemetryEvents();
      const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      const props = {
        resetKey: "sub-99",
        fallbackText: "学生纯文本答案：x = 3",
        children: createElement("div", null, "broken"),
      };
      const boundary = new GradingContentErrorBoundary(props);
      boundary.setState = ((partial: Partial<typeof boundary.state>) => {
        boundary.state = { ...boundary.state, ...partial };
      }) as typeof boundary.setState;

      const err = new Error("KaTeX crash with phone 13812345678");
      const derived = GradingContentErrorBoundary.getDerivedStateFromError(err);
      expect(derived).toEqual({ hasError: true });
      expect(isErrorReportedByBoundary(err)).toBe(true);

      boundary.state = derived;
      boundary.componentDidCatch(err, { componentStack: "\n    at RichMarkdownMath" });

      flushErrorReports(false);

      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(sent).toHaveLength(1);
      expect(sent[0]?.errorType).toBe("ReactErrorBoundary");
      expect(sent[0]?.metadata).toMatchObject({ scope: "grading-content", resetKey: "sub-99" });
      expect(sent[0]?.message).not.toContain("13812345678");
      expect(boundary.state.eventId).toBe(sent[0]?.eventId);

      const html = renderToStaticMarkup(boundary.render() as React.ReactElement);
      expect(html).toContain('data-testid="grading-content-error-event-id"');
      expect(html).toContain(sent[0]!.eventId);
      expect(html).toContain("学生纯文本答案：x = 3");
    });
  });

  describe("5. 5 处直连 fetch 接入 reportApiError 与 sanitizeUrl 分享路径 Token 脱敏", () => {
    it("sanitizeUrl 将 /share/<token> 与 /api/public/share/<token> 脱敏为 [REDACTED] 并保留其余路径段", () => {
      expect(sanitizeUrl("/share/tok_secret_abc123")).toBe("/share/[REDACTED]");
      expect(sanitizeUrl("/api/public/share/tok_secret_abc123")).toBe("/api/public/share/[REDACTED]");
      expect(sanitizeUrl("https://eduos.297782.xyz/api/public/share/tok_secret_abc123/receipt?token=xyz&tab=1")).toBe(
        "/api/public/share/[REDACTED]/receipt?token=%5BREDACTED%5D&tab=1",
      );
      // 常规非 Token 路由保持可读
      expect(sanitizeUrl("/api/share-links?type=announcement")).toBe("/api/share-links?type=announcement");
    });

    it("offline-queue.ts 在服务端 5xx 与重试耗尽转入 failed 时上报 reportApiError，且忽略 AbortError", async () => {
      const sent = captureTelemetryEvents();
      vi.stubGlobal("navigator", { onLine: true });

      const storage = new MemoryOfflineQueueStorage();
      let callCount = 0;
      const manager = new OfflineWriteQueueManager({
        storage,
        sleepFn: async () => {},
        fetcher: async () => {
          callCount += 1;
          if (callCount === 1) {
            return new Response(JSON.stringify({ error: "DB down" }), {
              status: 503,
              headers: { "Content-Type": "application/json", "x-request-id": "req-oq-503" },
            });
          }
          throw new TypeError("Failed to fetch");
        },
      });

      await manager.setScope({ userId: "t1", schoolId: "s1" });
      const item = await manager.enqueue({
        path: "/teacher/submissions/s1/grade",
        method: "POST",
        body: JSON.stringify({ score: 90 }),
        label: "批改作业",
        category: "grading",
      });

      // 1st attempt: 503 -> reported immediately as ApiServerError
      await manager.replayQueue();
      // Exhaust remaining attempts with network failure -> reported on exhaustion
      for (let i = 1; i < MAX_OFFLINE_AUTO_RETRIES; i += 1) {
        await manager.replayQueue();
      }

      const snap = manager.getSnapshot();
      expect(snap.items.find((i) => i.id === item.id)?.status).toBe("failed");

      flushErrorReports(false);
      expect(sent.some((e) => e.errorType === "ApiServerError" && e.httpStatus === 503 && e.requestId === "req-oq-503")).toBe(true);
      expect(sent.some((e) => e.errorType === "ApiNetworkError" && e.metadata?.code === "OFFLINE_REPLAY_EXHAUSTED")).toBe(true);

      // AbortError on exhaustion should NOT be reported
      const abortStorage = new MemoryOfflineQueueStorage();
      const abortManager = new OfflineWriteQueueManager({
        storage: abortStorage,
        sleepFn: async () => {},
        fetcher: async () => {
          throw createAbortError();
        },
      });
      await abortManager.setScope({ userId: "t2", schoolId: "s1" });
      await abortManager.enqueue({
        path: "/teacher/submissions/s2/grade",
        method: "POST",
        body: "{}",
        label: "批改作业2",
        category: "grading",
      });
      const beforeCount = sent.length;
      for (let i = 0; i < MAX_OFFLINE_AUTO_RETRIES; i += 1) {
        await abortManager.replayQueue();
      }
      flushErrorReports(false);
      expect(sent.length).toBe(beforeCount);
    });

    it("wechat-share.ts 2 处公开分享 fetch 在 5xx / 网络异常时上报 reportApiError 且路径 Token 脱敏", async () => {
      const secretToken = "share_tok_super_secret_987654";
      let mode: "500" | "net" | "abort" = "500";
      const sent = captureTelemetryEvents(async () => {
        if (mode === "500") {
          return new Response(JSON.stringify({ message: "Gateway error", code: "UPSTREAM_502" }), {
            status: 502,
            headers: { "Content-Type": "application/json", "x-request-id": "req-share-502" },
          });
        }
        if (mode === "net") {
          throw new TypeError("Network unreachable");
        }
        throw createAbortError();
      });

      await expect(fetchPublicShareApi(secretToken)).rejects.toThrow("Gateway error");
      await expect(
        submitPublicAnnouncementReceiptApi(secretToken, { studentName: "小明" }),
      ).rejects.toThrow("Gateway error");

      mode = "net";
      await expect(fetchPublicShareApi(secretToken)).rejects.toThrow("Network unreachable");
      await expect(
        submitPublicAnnouncementReceiptApi(secretToken, { studentName: "小明" }),
      ).rejects.toThrow("Network unreachable");

      mode = "abort";
      await expect(fetchPublicShareApi(secretToken)).rejects.toThrow();

      flushErrorReports(false);

      expect(sent).toHaveLength(4);
      for (const evt of sent) {
        expect(evt.route).not.toContain(secretToken);
        expect(evt.route).toContain("/api/public/share/[REDACTED]");
      }
      expect(sent.some((e) => e.route === "/api/public/share/[REDACTED]" && e.httpStatus === 502)).toBe(true);
      expect(sent.some((e) => e.route === "/api/public/share/[REDACTED]/receipt" && e.httpStatus === 502)).toBe(true);
      expect(sent.some((e) => e.route === "/api/public/share/[REDACTED]" && e.errorType === "ApiNetworkError")).toBe(true);
      expect(sent.some((e) => e.route === "/api/public/share/[REDACTED]/receipt" && e.errorType === "ApiNetworkError")).toBe(true);
    });

    it("InAppDocumentPreviewDialog 文本附件直连 fetch 5xx/网络异常上报 reportApiError 且忽略 AbortError", async () => {
      let mode: "500" | "abort" = "500";
      let fetchCalls = 0;
      const sent = captureTelemetryEvents(async () => {
        fetchCalls += 1;
        if (mode === "500") {
          return new Response("Server failure", {
            status: 500,
            headers: { "x-request-id": "req-doc-500" },
          });
        }
        throw createAbortError();
      });
      const { container } = installMiniDom();

      const waitUntil = async (predicate: () => boolean, timeoutMs = 1000) => {
        const deadline = Date.now() + timeoutMs;
        while (!predicate() && Date.now() < deadline) {
          await act(async () => {
            await new Promise((r) => setTimeout(r, 5));
          });
        }
      };

      const root = createRoot(container as unknown as Element);
      await act(async () => {
        root.render(
          createElement(InAppDocumentPreviewDialog, {
            open: true,
            onOpenChange: () => {},
            url: "/api/storage/download?key=notes/readme.md",
            filename: "readme.md",
          }),
        );
      });
      await waitUntil(() => {
        flushErrorReports(false);
        return sent.length >= 1;
      });

      expect(sent).toHaveLength(1);
      expect(sent[0]?.errorType).toBe("ApiServerError");
      expect(sent[0]?.httpStatus).toBe(500);
      expect(sent[0]?.requestId).toBe("req-doc-500");

      mode = "abort";
      const callsBeforeAbort = fetchCalls;
      await act(async () => {
        root.render(
          createElement(InAppDocumentPreviewDialog, {
            open: true,
            onOpenChange: () => {},
            url: "/api/storage/download?key=notes/readme2.md",
            filename: "readme2.md",
          }),
        );
      });
      await waitUntil(() => fetchCalls > callsBeforeAbort);
      await act(async () => {
        await Promise.resolve();
      });
      flushErrorReports(false);
      expect(sent).toHaveLength(1);

      await act(async () => {
        root.unmount();
      });
    });

    it("PhotoAnnotationCanvas.renderAnnotatedImageToBlob 直连 fetch 5xx/网络异常上报 reportApiError 且忽略 AbortError", async () => {
      let mode: "500" | "net" | "abort" = "500";
      const sent = captureTelemetryEvents(async () => {
        if (mode === "500") {
          return new Response("Storage error", {
            status: 502,
            headers: { "x-request-id": "req-photo-502" },
          });
        }
        if (mode === "net") {
          throw new TypeError("Failed to fetch image");
        }
        throw createAbortError();
      });

      await expect(
        renderAnnotatedImageToBlob("/api/storage/download?key=hw/page1.png", [], 0),
      ).rejects.toThrow("加载原始答卷图片失败");

      mode = "net";
      await expect(
        renderAnnotatedImageToBlob("/api/storage/download?key=hw/page1.png", [], 0),
      ).rejects.toThrow("Failed to fetch image");

      mode = "abort";
      await expect(
        renderAnnotatedImageToBlob("/api/storage/download?key=hw/page1.png", [], 0),
      ).rejects.toThrow();

      flushErrorReports(false);
      expect(sent).toHaveLength(2);
      expect(sent[0]?.errorType).toBe("ApiServerError");
      expect(sent[0]?.httpStatus).toBe(502);
      expect(sent[0]?.requestId).toBe("req-photo-502");
      expect(sent[1]?.errorType).toBe("ApiNetworkError");
    });
  });

  // Keep unused helper quiet if needed
  it("MiniDOM helper smoke check", () => {
    const { container } = installMiniDom();
    expect(findFirstByTag(container, "div")).toBe(container);
  });
});
