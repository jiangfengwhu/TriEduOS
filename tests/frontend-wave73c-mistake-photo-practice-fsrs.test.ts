import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MistakeNotebookItem } from "@shared/types";

const {
  mockListStudentMistakes,
  mockListDueStudentMistakes,
  mockGetStudentMistakeReviewStats,
  mockUpdateStudentMistake,
  mockCreateStudentMistake,
  mockDeleteStudentMistake,
  mockReviewStudentMistake,
  mockUndoStudentMistakeReview,
  mockRecognizeStudentMistakePhoto,
  mockGenerateStudentMistakePractice,
  mockSubmitStudentPracticeSession,
  mockProcessCapturedPhoto,
  mockToastSuccess,
  mockToastError,
  mockGuardWrite,
  passthrough,
} = vi.hoisted(() => {
  const makePassthrough = (tag = "div") => {
    const Comp = ({
      children,
      onClick,
      onChange,
      onBlur,
      onKeyDown,
      onPaste,
      onSubmit,
      value,
      disabled,
      type,
      placeholder,
      id,
      className,
      title,
      role,
      ...props
    }: {
      children?: ReactNode;
      onClick?: (...args: unknown[]) => void;
      onChange?: (...args: unknown[]) => void;
      onBlur?: (...args: unknown[]) => void;
      onKeyDown?: (...args: unknown[]) => void;
      onPaste?: (...args: unknown[]) => void;
      onSubmit?: (...args: unknown[]) => void;
      value?: string;
      disabled?: boolean;
      type?: string;
      placeholder?: string;
      id?: string;
      className?: string;
      title?: string;
      role?: string;
      [key: string]: unknown;
    }) => {
      const domProps: Record<string, unknown> = {};
      if (id !== undefined) domProps.id = id;
      if (className !== undefined) domProps.className = className;
      if (value !== undefined) domProps.value = value;
      if (disabled !== undefined) domProps.disabled = disabled;
      if (type !== undefined) domProps.type = type;
      if (placeholder !== undefined) domProps.placeholder = placeholder;
      if (title !== undefined) domProps.title = title;
      if (role !== undefined) domProps.role = role;
      if (onClick) domProps.onClick = onClick;
      if (onChange) domProps.onChange = onChange;
      if (onBlur) domProps.onBlur = onBlur;
      if (onKeyDown) domProps.onKeyDown = onKeyDown;
      if (onPaste) domProps.onPaste = onPaste;
      if (onSubmit) domProps.onSubmit = onSubmit;
      for (const [k, v] of Object.entries(props)) {
        if (k.startsWith("data-") || k.startsWith("aria-")) {
          domProps[k] = v;
        }
      }
      return createElement(tag, domProps, children);
    };
    return Comp;
  };

  return {
    mockListStudentMistakes: vi.fn().mockResolvedValue({ mistakes: [] }),
    mockListDueStudentMistakes: vi.fn().mockResolvedValue({ items: [] }),
    mockGetStudentMistakeReviewStats: vi.fn().mockResolvedValue({
      reviewedToday: 0,
      dueCount: 0,
      masteredCount: 0,
    }),
    mockUpdateStudentMistake: vi.fn(),
    mockCreateStudentMistake: vi.fn(),
    mockDeleteStudentMistake: vi.fn().mockResolvedValue({ deleted: true }),
    mockReviewStudentMistake: vi.fn(),
    mockUndoStudentMistakeReview: vi.fn().mockResolvedValue({ undone: true }),
    mockRecognizeStudentMistakePhoto: vi.fn(),
    mockGenerateStudentMistakePractice: vi.fn(),
    mockSubmitStudentPracticeSession: vi.fn(),
    mockProcessCapturedPhoto: vi.fn(),
    mockToastSuccess: vi.fn(),
    mockToastError: vi.fn(),
    mockGuardWrite: vi.fn(() => true),
    passthrough: makePassthrough,
  };
});

vi.mock("@/api", async () => {
  const actual = await vi.importActual<typeof import("../src/client/lib/api")>(
    "../src/client/lib/api",
  );
  return {
    ...actual,
    listStudentMistakes: (...args: unknown[]) => mockListStudentMistakes(...args),
    listDueStudentMistakes: (...args: unknown[]) => mockListDueStudentMistakes(...args),
    getStudentMistakeReviewStats: (...args: unknown[]) => mockGetStudentMistakeReviewStats(...args),
    updateStudentMistake: (...args: unknown[]) => mockUpdateStudentMistake(...args),
    createStudentMistake: (...args: unknown[]) => mockCreateStudentMistake(...args),
    deleteStudentMistake: (...args: unknown[]) => mockDeleteStudentMistake(...args),
    reviewStudentMistake: (...args: unknown[]) => mockReviewStudentMistake(...args),
    undoStudentMistakeReview: (...args: unknown[]) => mockUndoStudentMistakeReview(...args),
    recognizeStudentMistakePhoto: (...args: unknown[]) => mockRecognizeStudentMistakePhoto(...args),
    generateStudentMistakePractice: (...args: unknown[]) =>
      mockGenerateStudentMistakePractice(...args),
    submitStudentPracticeSession: (...args: unknown[]) => mockSubmitStudentPracticeSession(...args),
    loadClientAISettings: () => ({
      activeProvider: "openai",
      providers: {
        openai: { apiKey: "", model: "gpt-4o-mini", baseUrl: "" },
        gemini: { apiKey: "", model: "gemini-2.5-flash", baseUrl: "" },
        anthropic: { apiKey: "", model: "claude-3-5-sonnet-latest", baseUrl: "" },
        custom: { apiKey: "", model: "deepseek-chat", baseUrl: "" },
      },
    }),
    getActiveProviderRequestConfig: () => ({ provider: "openai", model: "gpt-4o-mini" }),
  };
});

vi.mock("@/lib/image-preprocess", () => ({
  enhanceDocumentImageData: (img: ImageData) => img,
  processCapturedPhoto: (...args: unknown[]) => mockProcessCapturedPhoto(...args),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
    warning: vi.fn(),
  },
}));

vi.mock("@/lib/datetime", async () => {
  const actual = await vi.importActual<typeof import("@/lib/datetime")>("@/lib/datetime");
  return {
    ...actual,
    formatShortMonthDayTime: (iso?: string | null) => (iso ? iso.slice(0, 10) : "今日"),
  };
});

vi.mock("@/features/shared/workbench-primitives", async () => {
  const actual = await vi.importActual<typeof import("@/features/shared/workbench-primitives")>(
    "@/features/shared/workbench-primitives",
  );
  return {
    ...actual,
    WorkbenchSectionSkeleton: () => createElement("div", { "data-testid": "skeleton" }),
    useRoleSandboxWriteGuard: () => ({ isSandbox: false, guardWrite: mockGuardWrite }),
  };
});

vi.mock("@/features/agent/GlobalAssistantContext", () => ({
  useGlobalAssistantExamLocked: () => false,
  useRegisterAssistantContext: () => {},
}));

vi.mock("@/features/agent/InlineStructuredDraftShell", () => ({
  InlineStructuredDraftShell: () => null,
}));

vi.mock("@/features/shared/PrintableWorksheetDialog", () => ({
  PrintableWorksheetDialog: () => null,
}));

vi.mock("@/features/shared/WorksheetBackfillDialog", () => ({
  WorksheetBackfillDialog: () => null,
}));

vi.mock("@/components/ui/paper", () => ({ Paper: passthrough("div") }));
vi.mock("@/components/ui/button", () => ({ Button: passthrough("button") }));
vi.mock("@/components/ui/badge", () => ({ Badge: passthrough("span") }));
vi.mock("@/components/ui/input", () => ({ Input: passthrough("input") }));
vi.mock("@/components/ui/textarea", () => ({ Textarea: passthrough("textarea") }));
vi.mock("@/components/ui/label", () => ({ Label: passthrough("label") }));
vi.mock("@/components/ui/progress", () => ({ Progress: passthrough("div") }));
vi.mock("@/components/ui/separator", () => ({ Separator: () => createElement("hr") }));
vi.mock("@/components/ui/seal", () => ({ Seal: () => createElement("span") }));
vi.mock("@/components/ui/stamp", () => ({ Stamp: () => createElement("span") }));
vi.mock("@/components/ui/tally", () => ({ Tally: () => createElement("span") }));
vi.mock("@/components/ui/rich-markdown-math", () => ({
  RichMarkdownMath: ({ content }: { content: string }) => createElement("div", null, content),
}));
vi.mock("@/components/ui/sticky-note", () => ({
  StickyNote: passthrough("div"),
  StickyNoteTitle: passthrough("div"),
  StickyNoteContent: passthrough("div"),
}));
vi.mock("@/components/ui/empty", () => ({
  Empty: passthrough("div"),
  EmptyHeader: passthrough("div"),
  EmptyTitle: passthrough("div"),
  EmptyDescription: passthrough("div"),
  EmptyMedia: () => createElement("div"),
}));
vi.mock("@/components/ui/index-card", () => ({
  IndexCard: passthrough("article"),
  IndexCardHeader: passthrough("header"),
  IndexCardTitle: passthrough("h3"),
  IndexCardContent: passthrough("div"),
  IndexCardFooter: passthrough("footer"),
}));
vi.mock("@/components/ui/collapsible", () => ({
  Collapsible: passthrough("div"),
  CollapsibleTrigger: passthrough("div"),
  CollapsibleContent: passthrough("div"),
}));
vi.mock("@/components/ui/select", () => ({
  Select: passthrough("div"),
  SelectTrigger: passthrough("button"),
  SelectValue: () => createElement("span"),
  SelectContent: passthrough("div"),
  SelectItem: passthrough("div"),
}));
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-dialog": "open" }, children) : null,
  DialogContent: passthrough("div"),
  DialogHeader: passthrough("div"),
  DialogTitle: passthrough("h2"),
  DialogDescription: passthrough("p"),
  DialogFooter: passthrough("div"),
}));
vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-alert-dialog": "open" }, children) : null,
  AlertDialogContent: passthrough("div"),
  AlertDialogHeader: passthrough("div"),
  AlertDialogTitle: passthrough("h2"),
  AlertDialogDescription: passthrough("p"),
  AlertDialogFooter: passthrough("div"),
  AlertDialogCancel: passthrough("button"),
  AlertDialogAction: passthrough("button"),
}));
vi.mock("@/components/ui/flip-card", () => ({
  FlipCard: ({ flipped, children }: { flipped?: boolean; children?: ReactNode }) =>
    createElement("div", { "data-testid": "flip-card", "data-flipped": String(Boolean(flipped)) }, children),
  FlipCardFront: passthrough("div"),
  FlipCardBack: passthrough("div"),
  FlipCardTrigger: passthrough("button"),
}));
vi.mock("@/components/ui/tabs", () => ({
  Tabs: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  TabsList: passthrough("div"),
  TabsTrigger: passthrough("button"),
  TabsContent: passthrough("div"),
}));

import {
  applyCropPointerDelta,
  clampNormalizedCrop,
  computeRotatedDimensions,
  normalizedCropToPixels,
} from "../src/client/features/student/MistakePhotoCropper";
import {
  computeReviewedTodayCount,
  formatStudentAIErrorMessage,
  StudentMistakesView,
} from "../src/client/features/student/StudentMistakesView";
import {
  ApiError,
  generateStudentMistakePractice,
  recognizeStudentMistakePhoto,
  submitStudentPracticeSession,
} from "../src/client/lib/api";

// Lightweight Node DOM harness (same pattern as frontend-wave56c-student-ux.test.ts)
class MiniNode {
  nodeType: number;
  parentNode: MiniElement | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument;

  constructor(nodeType: number, ownerDocument: MiniDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
  }

  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(v: string) {
    this.childNodes = v ? [new MiniText(String(v), this.ownerDocument)] : [];
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this as unknown as MiniElement;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this as unknown as MiniElement;
    if (!ref) {
      this.childNodes.push(child);
      return child;
    }
    const idx = this.childNodes.indexOf(ref);
    if (idx === -1) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
}

class MiniText extends MiniNode {
  nodeValue: string;
  constructor(value: string, ownerDocument: MiniDocument) {
    super(3, ownerDocument);
    this.nodeValue = value;
  }
  override get textContent(): string {
    return this.nodeValue;
  }
  override set textContent(v: string) {
    this.nodeValue = String(v);
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  attributes = new Map<string, string>();
  style: Record<string, unknown> = {
    setProperty: (k: string, v: string) => {
      this.style[k] = v;
    },
    removeProperty: (k: string) => {
      delete this.style[k];
    },
  };
  value = "";
  disabled = false;
  listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, ownerDocument);
    this.tagName = tagName.toUpperCase();
  }

  get nodeName(): string {
    return this.tagName;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  setAttribute(name: string, val: string): void {
    this.attributes.set(name, String(val));
    if (name === "value") this.value = String(val);
    if (name === "disabled") this.disabled = true;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === "disabled") this.disabled = false;
  }
  addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)?.add(fn);
  }
  removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  focus(): void {}
  getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 400, height: 300 };
  }
  getContext(): null {
    return null;
  }
  findByAttr(attr: string, expected: string): MiniElement | null {
    if (this.getAttribute(attr) === expected) return this;
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        const hit = child.findByAttr(attr, expected);
        if (hit) return hit;
      }
    }
    return null;
  }
  findByText(text: string): MiniElement | null {
    if (this.tagName === "BUTTON" && this.textContent.includes(text)) return this;
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) {
        const hit = child.findByText(text);
        if (hit) return hit;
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
  defaultView: unknown = null;
  activeElement: MiniElement | null = null;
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
  createElementNS(_ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this);
  }
  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }
  createComment(): MiniText {
    return new MiniText("", this);
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

function getReactProps(
  el: MiniElement | null,
): Record<string, ((...args: unknown[]) => unknown) | undefined> {
  if (!el) return {};
  const rec = el as unknown as Record<string, unknown>;
  const propKey = Object.keys(rec).find((k) => k.startsWith("__reactProps$"));
  return (
    (propKey
      ? (rec[propKey] as Record<string, ((...args: unknown[]) => unknown) | undefined>)
      : {}) ?? {}
  );
}

function makeMistakeFixture(overrides: Partial<MistakeNotebookItem> = {}): MistakeNotebookItem {
  return {
    id: "m-1",
    studentUserId: "stu-1",
    classId: null,
    courseId: null,
    assignmentId: null,
    submissionId: null,
    subject: "数学",
    knowledgePoint: "二次函数顶点式",
    questionText: "已知二次函数 y = x² - 4x + 3，求顶点坐标。",
    studentAnswer: "(-2, 15)",
    correctAnswer: "(2, -1)",
    errorReason: "对称轴公式负号写错",
    difficulty: "medium",
    masteryStatus: "reviewing",
    notes: "先配方再核对符号",
    sourceType: "manual",
    practiceCount: 0,
    lastPracticedAt: null,
    dueAt: "2026-12-27T00:00:00.000Z",
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-26T00:00:00.000Z",
    ...overrides,
  };
}

describe("Wave 73C：错题本拍照裁剪识题、卡内变式巩固与 FSRS 状态同步", () => {
  describe("1. 前端 API 契约（时区透传与 AbortSignal）", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("recognizeStudentMistakePhoto / generateStudentMistakePractice / submitStudentPracticeSession 正确拼装路径、时区与取消信号", async () => {
      const fetchMock = vi.fn().mockImplementation(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          json: () => Promise.resolve({ ok: true }),
        }),
      );
      vi.stubGlobal("fetch", fetchMock);

      const ctrl = new AbortController();

      await recognizeStudentMistakePhoto(
        { imageDataUrl: "data:image/webp;base64,AAA", subject: "数学" },
        { signal: ctrl.signal },
      );
      await generateStudentMistakePractice(
        "m-42",
        { knowledgePoint: "二次函数", questionCount: 2 },
        { signal: ctrl.signal },
      );
      await submitStudentPracticeSession(
        "ps-99",
        { answers: [{ questionId: "q1", answer: "A" }] },
        { signal: ctrl.signal },
      );

      expect(fetchMock).toHaveBeenCalledTimes(3);

      const [url1, init1] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url1).toContain("/api/student/mistakes/recognize-photo?tz=");
      expect(init1.method).toBe("POST");
      expect((init1.headers as Record<string, string>)["X-Timezone"]).toBeTruthy();
      expect(init1.signal).toBeDefined();

      const [url2, init2] = fetchMock.mock.calls[1] as [string, RequestInit];
      expect(url2).toContain("/api/student/mistakes/m-42/practice?tz=");
      expect(init2.method).toBe("POST");
      expect((init2.headers as Record<string, string>)["X-Timezone"]).toBeTruthy();

      const [url3, init3] = fetchMock.mock.calls[2] as [string, RequestInit];
      expect(url3).toContain("/api/student/practice/ps-99/submit?tz=");
      expect(init3.method).toBe("POST");
      expect((init3.headers as Record<string, string>)["X-Timezone"]).toBeTruthy();
    });
  });

  describe("2. 轻量 Canvas 裁剪与旋转像素坐标换算", () => {
    it("clampNormalizedCrop / applyCropPointerDelta / computeRotatedDimensions / normalizedCropToPixels 精确换算", () => {
      const clamped = clampNormalizedCrop({ x: -0.2, y: 0.95, width: 0.01, height: 0.5 }, 0.1);
      expect(clamped.x).toBe(0);
      expect(clamped.width).toBe(0.1);
      expect(clamped.y + clamped.height).toBeLessThanOrEqual(1);

      const moved = applyCropPointerDelta(
        { x: 0.2, y: 0.2, width: 0.4, height: 0.4 },
        "move",
        0.5,
        -0.5,
      );
      expect(moved).toEqual({ x: 0.6, y: 0, width: 0.4, height: 0.4 });

      const resizedSE = applyCropPointerDelta(
        { x: 0.1, y: 0.1, width: 0.4, height: 0.4 },
        "se",
        0.2,
        -0.1,
      );
      expect(resizedSE.width).toBeCloseTo(0.6, 5);
      expect(resizedSE.height).toBeCloseTo(0.3, 5);

      const rot90 = computeRotatedDimensions(1200, 800, 90);
      expect(rot90).toEqual({ width: 800, height: 1200 });

      const px = normalizedCropToPixels({ x: 0.25, y: 0.5, width: 0.5, height: 0.25 }, 800, 1200);
      expect(px).toEqual({ x: 200, y: 600, width: 400, height: 300 });
    });

    it("computeReviewedTodayCount 与 formatStudentAIErrorMessage 覆盖边界条件与安全护栏错误", () => {
      expect(computeReviewedTodayCount(2, 0)).toBe(2);
      expect(computeReviewedTodayCount(undefined, 3)).toBe(3);
      expect(
        formatStudentAIErrorMessage(
          new ApiError(400, "已触发安全拦截", "CONTENT_SAFETY_BLOCKED"),
          "默认错误",
        ),
      ).toContain("安全拦截");
      expect(
        formatStudentAIErrorMessage(new ApiError(423, "", "EXAM_LOCKED"), "默认错误"),
      ).toContain("考试锁定");
    });
  });

  describe("3. StudentMistakesView 拍照识题预填、卡内变式巩固、撤销计数修复与 onRefreshHub 同步", () => {
    let miniDoc: MiniDocument;
    let container: MiniElement;
    let root: Root | null = null;
    const origDocument = globalThis.document;
    const origWindow = globalThis.window;
    const origReactAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
      .IS_REACT_ACT_ENVIRONMENT;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;

    beforeEach(() => {
      vi.clearAllMocks();
      miniDoc = new MiniDocument();
      container = miniDoc.createElement("div");
      miniDoc.body.appendChild(container);
      class MockHTMLIFrameElement {}
      const miniWindow = {
        document: miniDoc,
        HTMLElement: MiniElement,
        Element: MiniElement,
        Node: MiniNode,
        HTMLIFrameElement: MockHTMLIFrameElement,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
        sessionStorage: {
          getItem: vi.fn(() => null),
          setItem: vi.fn(),
          removeItem: vi.fn(),
        },
        localStorage: {
          getItem: vi.fn(() => null),
          setItem: vi.fn(),
          removeItem: vi.fn(),
        },
      };
      miniDoc.defaultView = miniWindow;

      class MockImage {
        naturalWidth = 1000;
        naturalHeight = 800;
        crossOrigin = "";
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_v: string) {
          queueMicrotask(() => this.onload?.());
        }
      }

      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      vi.stubGlobal("document", miniDoc);
      vi.stubGlobal("window", miniWindow);
      vi.stubGlobal("HTMLElement", MiniElement);
      vi.stubGlobal("Element", MiniElement);
      vi.stubGlobal("Node", MiniNode);
      vi.stubGlobal("HTMLIFrameElement", MockHTMLIFrameElement);
      vi.stubGlobal("Image", MockImage);
      URL.createObjectURL = vi.fn(() => "blob:mock-mistake-photo");
      URL.revokeObjectURL = vi.fn();

      mockListStudentMistakes.mockResolvedValue({ mistakes: [] });
      mockListDueStudentMistakes.mockResolvedValue({ items: [] });
      mockGetStudentMistakeReviewStats.mockResolvedValue({
        reviewedToday: 0,
        dueCount: 0,
        masteredCount: 0,
      });

      root = createRoot(container as unknown as Element);
    });

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
      vi.unstubAllGlobals();
      vi.stubGlobal("document", origDocument);
      vi.stubGlobal("window", origWindow);
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
        origReactAct;
    });

    it("拍照选图 -> processCapturedPhoto -> recognizeStudentMistakePhoto 自动预填原位草稿卡并展示空白题防抄作业引导条", async () => {
      const onRefreshHub = vi.fn();
      mockProcessCapturedPhoto.mockResolvedValue({
        file: new File(["mock"], "q.webp", { type: "image/webp" }),
        dataUrl: "data:image/webp;base64,MOCK_COMPRESSED",
        width: 1200,
        height: 800,
        originalBytes: 300_000,
        compressedBytes: 120_000,
      });
      mockRecognizeStudentMistakePhoto.mockResolvedValue({
        recognized: true,
        draft: {
          subject: "数学",
          knowledgePoint: "二次函数顶点式与图像性质",
          questionText: "已知二次函数 y = x² - 4x + 3，求顶点坐标与对称轴。",
          studentAnswer: "",
          correctAnswer: "",
          errorReason: "",
          isBlankQuestion: true,
          answerGuardTriggered: true,
          guidanceMode: "socratic_only",
        },
      });
      mockCreateStudentMistake.mockResolvedValue({
        mistake: makeMistakeFixture({ id: "m-new-1" }),
      });

      await act(async () => {
        root?.render(createElement(StudentMistakesView, { onRefreshHub }));
        await Promise.resolve();
      });

      // 点击顶部「新增错题卡」直接原位展开草稿卡，不再打开旧版八字段弹窗
      const addBtn = container.findByAttr("data-testid", "mistakes-new-card-btn");
      expect(addBtn).not.toBeNull();
      await act(async () => {
        getReactProps(addBtn).onClick?.({});
      });

      expect(container.findByAttr("data-testid", "inline-mistake-draft-card")).not.toBeNull();
      expect(container.findByAttr("data-testid", "inline-draft-expand-btn")).toBeNull();
      expect(container.findByAttr("data-dialog", "open")).toBeNull();

      // 在原位草稿卡内展开拍照识题裁剪器
      const photoToggleBtn = container.findByAttr("data-testid", "inline-draft-photo-toggle-btn");
      expect(photoToggleBtn).not.toBeNull();
      await act(async () => {
        getReactProps(photoToggleBtn).onClick?.({});
      });

      expect(container.findByAttr("data-testid", "mistake-photo-cropper")).not.toBeNull();

      // 模拟选择本地错题图片
      const fileInput = container.findByAttr("data-testid", "mistake-photo-file-input");
      expect(fileInput).not.toBeNull();
      const fakeFile = new File(["img"], "math-page.jpg", { type: "image/jpeg" });
      await act(async () => {
        getReactProps(fileInput).onChange?.({
          target: { files: [fakeFile], value: "math-page.jpg" },
        });
      });

      // 点击「AI 识题预填」
      const recognizeBtn = container.findByAttr("data-testid", "mistake-photo-recognize-btn");
      expect(recognizeBtn).not.toBeNull();
      await act(async () => {
        await (getReactProps(recognizeBtn).onClick as (() => Promise<void>) | undefined)?.();
        await Promise.resolve();
      });

      expect(mockProcessCapturedPhoto).toHaveBeenCalledTimes(1);
      expect(mockRecognizeStudentMistakePhoto).toHaveBeenCalledWith(
        expect.objectContaining({
          imageDataUrl: "data:image/webp;base64,MOCK_COMPRESSED",
        }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );

      // 验证原位草稿卡已自动预填，且展示防抄作业引导条
      const qInput = container.findByAttr("data-testid", "inline-draft-question-input");
      const kpInput = container.findByAttr("data-testid", "inline-draft-kp-input");
      expect(qInput?.value).toContain("y = x² - 4x + 3");
      expect(kpInput?.value).toBe("二次函数顶点式与图像性质");
      expect(container.findByAttr("data-testid", "photo-answer-guard-banner")).not.toBeNull();

      // 展开「补充作答、正解与 AI 错因诊断」并补充作答与正解
      const advToggle = container.findByAttr("data-testid", "inline-draft-advanced-toggle-btn");
      expect(advToggle).not.toBeNull();
      await act(async () => {
        getReactProps(advToggle).onClick?.({});
      });
      const stuAnsInput = container.findByAttr("data-testid", "inline-draft-student-answer-input");
      const corrAnsInput = container.findByAttr("data-testid", "inline-draft-correct-answer-input");
      expect(stuAnsInput).not.toBeNull();
      expect(corrAnsInput).not.toBeNull();
      await act(async () => {
        getReactProps(stuAnsInput).onChange?.({ target: { value: "顶点 (2, 1)" } });
        getReactProps(corrAnsInput).onChange?.({ target: { value: "顶点 (2, -1)，对称轴 x = 2" } });
      });

      // 点击保存按钮落库并验证调用 onRefreshHub
      const saveBtn = container.findByAttr("data-testid", "inline-draft-save-btn");
      expect(saveBtn).not.toBeNull();
      await act(async () => {
        getReactProps(saveBtn).onClick?.({});
        await Promise.resolve();
      });

      expect(mockCreateStudentMistake).toHaveBeenCalledWith(
        expect.objectContaining({
          knowledgePoint: "二次函数顶点式与图像性质",
          studentAnswer: "顶点 (2, 1)",
          correctAnswer: "顶点 (2, -1)，对称轴 x = 2",
        }),
      );
      expect(onRefreshHub).toHaveBeenCalledTimes(1);
    });

    it("卡内「变式巩固」生成、作答提交批改、即时刷新下次复习时间并调用 onRefreshHub", async () => {
      const item = makeMistakeFixture({ id: "m-1", dueAt: "2026-12-27T00:00:00.000Z" });
      const onRefreshHub = vi.fn();
      mockListStudentMistakes.mockResolvedValue({ mistakes: [item] });
      mockListDueStudentMistakes.mockResolvedValue({ items: [item] });

      mockGenerateStudentMistakePractice.mockResolvedValue({
        session: {
          id: "ps-1",
          schoolId: "sch-1",
          studentUserId: "stu-1",
          mistakeId: "m-1",
          subject: "数学",
          knowledgePoint: "二次函数顶点式",
          title: "二次函数顶点式 · 变式巩固",
          questions: [
            {
              id: "q1",
              prompt: "抛物线 y = (x - 3)² + 2 的顶点坐标是？",
              type: "multiple-choice",
              options: ["A. (3, 2)", "B. (-3, 2)"],
              hint: "顶点式 y = a(x-h)² + k 的顶点为 (h, k)",
              referenceAnswer: "A. (3, 2)",
              explanation: "h = 3, k = 2",
              points: 50,
            },
            {
              id: "q2",
              prompt: "将 y = x² - 6x + 5 化为顶点式。",
              type: "short-answer",
              hint: "加上并减去一次项系数一半的平方",
              referenceAnswer: "y = (x - 3)² - 4",
              explanation: "x² - 6x + 9 - 4 = (x - 3)² - 4",
              points: 50,
            },
          ],
          answers: [],
          score: null,
          maxScore: 100,
          status: "in_progress",
          createdAt: "2026-12-27T00:00:00.000Z",
          completedAt: null,
        },
      });

      mockSubmitStudentPracticeSession.mockResolvedValue({
        session: {
          id: "ps-1",
          schoolId: "sch-1",
          studentUserId: "stu-1",
          mistakeId: "m-1",
          subject: "数学",
          knowledgePoint: "二次函数顶点式",
          title: "二次函数顶点式 · 变式巩固",
          questions: [],
          answers: [
            {
              questionId: "q1",
              studentAnswer: "A. (3, 2)",
              isCorrect: true,
              earnedPoints: 50,
              maxPoints: 50,
              feedback: "回答正确！",
            },
            {
              questionId: "q2",
              studentAnswer: "y = (x - 3)² - 4",
              isCorrect: true,
              earnedPoints: 50,
              maxPoints: 50,
              feedback: "配方步骤完整准确！",
            },
          ],
          score: 100,
          maxScore: 100,
          status: "completed",
          createdAt: "2026-12-27T00:00:00.000Z",
          completedAt: "2026-12-27T00:05:00.000Z",
        },
        updatedMistake: {
          ...item,
          dueAt: "2027-01-03T00:00:00.000Z",
          masteryStatus: "mastered",
        },
      });

      await act(async () => {
        root?.render(createElement(StudentMistakesView, { onRefreshHub }));
        await Promise.resolve();
      });

      const practiceBtn = container.findByAttr("data-testid", "mistake-practice-btn-m-1");
      expect(practiceBtn).not.toBeNull();
      await act(async () => {
        getReactProps(practiceBtn).onClick?.({});
        await Promise.resolve();
      });

      expect(mockGenerateStudentMistakePractice).toHaveBeenCalledWith(
        "m-1",
        expect.objectContaining({ knowledgePoint: "二次函数顶点式", questionCount: 2 }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
      expect(container.findByAttr("data-testid", "mistake-practice-panel-m-1")).not.toBeNull();

      // 客观题选 A，主观题填答案
      const optA = container.findByAttr("data-testid", "practice-opt-m-1-q1-0");
      const subjInput = container.findByAttr("data-testid", "practice-input-m-1-q2");
      await act(async () => {
        getReactProps(optA).onClick?.({});
        getReactProps(subjInput).onChange?.({ target: { value: "y = (x - 3)² - 4" } });
      });

      // 提交批改
      const submitBtn = container.findByAttr("data-testid", "mistake-practice-submit-m-1");
      await act(async () => {
        getReactProps(submitBtn).onClick?.({});
        await Promise.resolve();
      });

      expect(mockSubmitStudentPracticeSession).toHaveBeenCalledWith(
        "ps-1",
        expect.objectContaining({
          answers: [
            { questionId: "q1", answer: "A. (3, 2)" },
            { questionId: "q2", answer: "y = (x - 3)² - 4" },
          ],
        }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );

      // 批改摘要与下次复习时间即时刷新，且调用 onRefreshHub
      const summary = container.findByAttr("data-testid", "mistake-practice-summary-m-1");
      expect(summary?.textContent).toContain("100 / 100");
      expect(summary?.textContent).toContain("2027-01-03");
      const nextReviewEl = container.findByAttr("data-testid", "mistake-next-review-m-1");
      expect(nextReviewEl?.textContent).toContain("2027-01-03");
      expect(onRefreshHub).toHaveBeenCalledTimes(1);
    });

    it("连续评分 3 题后撤销最后 1 题，今日已复习计数准确回退为 2 题且无双倍虚增，并持续调用 onRefreshHub", async () => {
      const c1 = makeMistakeFixture({ id: "m-1", knowledgePoint: "二次函数" });
      const c2 = makeMistakeFixture({ id: "m-2", knowledgePoint: "欧姆定律" });
      const c3 = makeMistakeFixture({ id: "m-3", knowledgePoint: "定语从句" });
      const onRefreshHub = vi.fn();

      let serverReviewedToday = 0;
      let serverDueQueue = [c1, c2, c3];

      mockListStudentMistakes.mockImplementation(async () => ({ mistakes: [c1, c2, c3] }));
      mockListDueStudentMistakes.mockImplementation(async () => ({ items: [...serverDueQueue] }));
      mockGetStudentMistakeReviewStats.mockImplementation(async () => ({
        reviewedToday: serverReviewedToday,
        dueCount: serverDueQueue.length,
        masteredCount: 0,
      }));
      mockReviewStudentMistake.mockImplementation(async (id: string) => {
        serverReviewedToday += 1;
        serverDueQueue = serverDueQueue.filter((item) => item.id !== id);
        return {
          mistake: [c1, c2, c3].find((m) => m.id === id) ?? c1,
          reviewLog: { id: `log-${id}` },
          previousSnapshot: { stability: 1, difficulty: 5, dueAt: "2026-12-27T00:00:00.000Z" },
        };
      });
      mockUndoStudentMistakeReview.mockImplementation(async () => {
        serverReviewedToday = Math.max(0, serverReviewedToday - 1);
        serverDueQueue = [c3];
        return { undone: true, mistake: c3 };
      });

      await act(async () => {
        root?.render(
          createElement(StudentMistakesView, {
            initialMode: "review",
            onRefreshHub,
          }),
        );
        await Promise.resolve();
      });

      expect(container.textContent).toContain("今日复习进度：已完成 0 题");

      // 连续评分 3 题
      for (let i = 0; i < 3; i++) {
        const rateBtn = container.findByAttr("data-testid", "review-rate-btn-3");
        expect(rateBtn).not.toBeNull();
        await act(async () => {
          getReactProps(rateBtn).onClick?.({});
          await Promise.resolve();
        });
      }

      expect(container.textContent).toContain("今日复习进度：已完成 3 题");
      expect(onRefreshHub).toHaveBeenCalledTimes(3);

      // 撤销第 3 题评分：loadData 拉回服务端 reviewedToday=2 并归零 reviewedInSession
      const undoBtn = container.findByText("撤销上次评分");
      expect(undoBtn).not.toBeNull();
      await act(async () => {
        getReactProps(undoBtn).onClick?.({});
        await Promise.resolve();
        await Promise.resolve();
      });

      // 关键断言：今日已完成必须准确为 2 题，绝非 4 题或 5 题
      expect(container.textContent).toContain("今日复习进度：已完成 2 题");
      expect(container.textContent).not.toContain("已完成 4 题");
      expect(container.textContent).not.toContain("已完成 5 题");
      expect(onRefreshHub).toHaveBeenCalledTimes(4);

      // 再次评分恢复为 3 题，无计数漂移
      const rateAgainBtn = container.findByAttr("data-testid", "review-rate-btn-3");
      expect(rateAgainBtn).not.toBeNull();
      await act(async () => {
        getReactProps(rateAgainBtn).onClick?.({});
        await Promise.resolve();
      });
      expect(container.textContent).toContain("今日复习进度：已完成 3 题");
      expect(onRefreshHub).toHaveBeenCalledTimes(5);
    });

    it("考试锁定态（isExamLocked=true）禁用拍照识题与变式巩固入口，切换掌握状态与删除错题均触发 onRefreshHub", async () => {
      const item = makeMistakeFixture({ id: "m-lock-1", masteryStatus: "reviewing" });
      const onRefreshHub = vi.fn();
      mockListStudentMistakes.mockResolvedValue({ mistakes: [item] });
      mockListDueStudentMistakes.mockResolvedValue({ items: [item] });
      mockUpdateStudentMistake.mockResolvedValue({
        mistake: { ...item, masteryStatus: "mastered" },
      });

      await act(async () => {
        root?.render(createElement(StudentMistakesView, { isExamLocked: true, onRefreshHub }));
        await Promise.resolve();
      });

      // 变式巩固按钮在考试锁定态下禁用
      const practiceBtn = container.findByAttr("data-testid", "mistake-practice-btn-m-lock-1");
      expect(practiceBtn?.disabled).toBe(true);

      // 点击「新增错题卡」展开原位草稿卡，拍照识题按钮禁用且无旧版弹窗入口
      const addBtn = container.findByAttr("data-testid", "mistakes-new-card-btn");
      await act(async () => {
        getReactProps(addBtn).onClick?.({});
      });
      expect(container.findByAttr("data-testid", "inline-mistake-draft-card")).not.toBeNull();
      expect(container.findByAttr("data-testid", "inline-draft-expand-btn")).toBeNull();
      expect(container.findByAttr("data-testid", "mistake-mode-photo")).toBeNull();
      const quickPhotoBtn = container.findByAttr("data-testid", "quick-photo-mistake-btn");
      expect(quickPhotoBtn?.disabled).toBe(true);
      const inlinePhotoBtn = container.findByAttr("data-testid", "inline-draft-photo-toggle-btn");
      expect(inlinePhotoBtn?.disabled).toBe(true);

      // 切换掌握状态触发 onRefreshHub
      const masteryBtn = container.findByText("标为掌握");
      await act(async () => {
        getReactProps(masteryBtn).onClick?.({});
        await Promise.resolve();
      });
      expect(mockUpdateStudentMistake).toHaveBeenCalledWith("m-lock-1", {
        masteryStatus: "mastered",
      });
      expect(onRefreshHub).toHaveBeenCalledTimes(1);

      // 删除错题触发 onRefreshHub
      const deleteTrigger = container.findByAttr("aria-label", `删除错题 ${item.knowledgePoint}`);
      await act(async () => {
        getReactProps(deleteTrigger).onClick?.({});
      });
      const confirmDeleteBtn = container.findByText("确认删除");
      await act(async () => {
        getReactProps(confirmDeleteBtn).onClick?.({});
        await Promise.resolve();
      });
      expect(mockDeleteStudentMistake).toHaveBeenCalledWith("m-lock-1");
      expect(onRefreshHub).toHaveBeenCalledTimes(2);
    });

    it("单卡菜单「编辑详情」与 pendingAgentPrefill 均在原位草稿卡打开，编辑保存调用 updateStudentMistake", async () => {
      const item = makeMistakeFixture({
        id: "m-edit-1",
        subject: "物理",
        knowledgePoint: "牛顿第二定律",
        questionText: "质量为 2kg 的物体受 6N 合力，求加速度。",
        studentAnswer: "a = 12 m/s²",
        correctAnswer: "a = F/m = 3 m/s²",
      });
      const onRefreshHub = vi.fn();
      const onClearPendingPrefill = vi.fn();
      mockListStudentMistakes.mockResolvedValue({ mistakes: [item] });
      mockListDueStudentMistakes.mockResolvedValue({ items: [] });
      mockUpdateStudentMistake.mockResolvedValue({
        mistake: { ...item, errorReason: "混淆乘除关系" },
      });

      await act(async () => {
        root?.render(createElement(StudentMistakesView, { onRefreshHub }));
        await Promise.resolve();
      });

      // 点击单卡菜单「编辑详情」：应在当前卡片内部展开 8 字段表单，不打开顶部草稿卡
      const editDetailBtn = container.findByAttr("data-testid", "mistake-edit-detail-btn-m-edit-1");
      expect(editDetailBtn).not.toBeNull();
      await act(async () => {
        getReactProps(editDetailBtn).onClick?.({});
      });

      expect(container.findByAttr("data-testid", "inline-mistake-draft-card")).toBeNull();
      const cardEditForm = container.findByAttr("data-testid", "mistake-card-full-edit-form-m-edit-1");
      expect(cardEditForm).not.toBeNull();
      expect(
        getReactProps(container.findByAttr("data-testid", "mistake-card-edit-kp-m-edit-1")).value,
      ).toBe("牛顿第二定律");
      expect(
        getReactProps(
          container.findByAttr("data-testid", "mistake-card-edit-student-answer-m-edit-1"),
        ).value,
      ).toBe("a = 12 m/s²");

      // 修改错因并在卡内提交保存，应调用 updateStudentMistake
      const reasonInput = container.findByAttr(
        "data-testid",
        "mistake-card-edit-error-reason-m-edit-1",
      );
      await act(async () => {
        getReactProps(reasonInput).onChange?.({ target: { value: "混淆乘除关系" } });
      });
      await act(async () => {
        getReactProps(cardEditForm).onSubmit?.({ preventDefault: () => {} });
        await Promise.resolve();
      });

      expect(mockUpdateStudentMistake).toHaveBeenCalledWith(
        "m-edit-1",
        expect.objectContaining({
          subject: "物理",
          knowledgePoint: "牛顿第二定律",
          errorReason: "混淆乘除关系",
          studentAnswer: "a = 12 m/s²",
          correctAnswer: "a = F/m = 3 m/s²",
        }),
      );
      expect(onRefreshHub).toHaveBeenCalledTimes(1);

      // pendingAgentPrefill 也应直接填充原位草稿卡
      await act(async () => {
        root?.render(
          createElement(StudentMistakesView, {
            onRefreshHub,
            pendingAgentPrefill: {
              role: "student",
              tab: "mistakes",
              formKey: "student_mistake",
              nonce: 1001,
              draftParams: {
                subject: "英语",
                knowledgePoint: "定语从句",
                questionText: "The book ___ I bought yesterday is great.",
                studentAnswer: "who",
                correctAnswer: "which / that",
              },
            },
            onClearPendingPrefill,
          }),
        );
        await Promise.resolve();
      });

      expect(onClearPendingPrefill).toHaveBeenCalledTimes(1);
      expect(container.findByAttr("data-testid", "inline-mistake-draft-card")).not.toBeNull();
      expect(container.findByAttr("data-testid", "inline-draft-subject-input")?.value).toBe("英语");
      expect(container.findByAttr("data-testid", "inline-draft-kp-input")?.value).toBe("定语从句");
      expect(
        getReactProps(container.findByAttr("data-testid", "inline-draft-student-answer-input")).value,
      ).toBe("who");
    });
  });
});
