import fs from "node:fs";
import path from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParentConferenceEventView } from "@shared/types";

const {
  mockListParentConferencesForChild,
  mockBookSlot,
  mockRescheduleBooking,
  mockCancelBooking,
  mockGuardWrite,
  mockToastSuccess,
  mockToastError,
} = vi.hoisted(() => ({
  mockListParentConferencesForChild: vi.fn(),
  mockBookSlot: vi.fn(),
  mockRescheduleBooking: vi.fn(),
  mockCancelBooking: vi.fn(),
  mockGuardWrite: vi.fn(() => true),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
}));

vi.mock("@/api", () => ({
  listParentConferencesForChildApi: mockListParentConferencesForChild,
  bookParentConferenceSlotApi: mockBookSlot,
  rescheduleParentConferenceBookingApi: mockRescheduleBooking,
  cancelParentConferenceBookingApi: mockCancelBooking,
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: mockToastSuccess,
    error: mockToastError,
  },
}));

vi.mock("@/features/shared/workbench-primitives", async () => {
  const actual = await vi.importActual<typeof import("@/features/shared/workbench-primitives")>(
    "@/features/shared/workbench-primitives",
  );
  return {
    ...actual,
    useRoleSandboxWriteGuard: () => ({
      isSandbox: false,
      guardWrite: mockGuardWrite,
    }),
  };
});

import {
  resolveNotificationNavigation,
  normalizeTabAliasForRole,
} from "../src/client/lib/notification-router";
import {
  NOTIFICATION_CATEGORY_LABELS,
  resolveAppNotificationNavigation,
} from "../src/client/features/shell/NotificationInboxDrawer";
import { I18nProvider } from "../src/client/i18n/context";
import { ParentConferenceSection } from "../src/client/features/parent/ParentConferenceSection";

type Listener = (event: Record<string, unknown>) => void;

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
  value = "";
  private listeners = new Map<string, Set<Listener>>();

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

  addEventListener(type: string, fn: Listener): void {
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

  dispatchEvent(event: Record<string, unknown>): boolean {
    const type = String(event.type ?? "");
    const enriched = {
      ...event,
      target: event.target ?? this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    const invokeListeners = (node: MiniElement) => {
      const set = node.listeners.get(type);
      if (set) {
        for (const fn of Array.from(set)) {
          fn(enriched);
        }
      }
    };
    invokeListeners(this);
    let cur: MiniNode | null = this.parentNode;
    while (cur) {
      if (cur instanceof MiniElement) {
        invokeListeners(cur);
      }
      cur = cur.parentNode;
    }
    return !enriched.defaultPrevented;
  }

  click(): void {
    this.dispatchEvent({ type: "click", bubbles: true });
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

  scrollIntoView(): void {}
}

class MiniDocument {
  nodeType = 9;
  hidden = false;
  visibilityState: "visible" | "hidden" = "visible";
  activeElement: MiniElement | null = null;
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
  getElementById(id: string): MiniElement | null {
    return this.documentElement.findByAttr("id", id);
  }
}

function makeConferenceEventView(
  id: string,
  title: string,
  className = "九年级一班",
): ParentConferenceEventView {
  return {
    event: {
      id,
      schoolId: "sch-1",
      classId: "cls-1",
      className,
      classNameEn: "Grade 9 Class 1",
      teacherUserId: "tch-1",
      teacherName: "王老师",
      teacherNameEn: "Teacher Wang",
      title,
      description: "请提前确认沟通重点",
      eventType: "conference",
      eventDate: "2026-05-15",
      startTime: "14:00",
      endTime: "15:00",
      slotDurationMinutes: 15,
      slotCapacity: 1,
      location: "301教室",
      meetingLink: "",
      changeDeadlineAt: null,
      remindBeforeMinutes: 120,
      status: "open",
      lastRemindedAt: null,
      totalSlots: 1,
      openSlots: 1,
      totalCapacity: 1,
      bookedCount: 0,
      createdByUserId: "tch-1",
      createdAt: "2026-05-10T08:00:00.000Z",
      updatedAt: "2026-05-10T08:00:00.000Z",
    },
    slots: [
      {
        id: `${id}-slot-1`,
        eventId: id,
        slotIndex: 0,
        startAt: "2026-05-15T06:00:00.000Z",
        endAt: "2026-05-15T06:15:00.000Z",
        startTime: "14:00",
        endTime: "14:15",
        capacity: 1,
        bookedCount: 0,
        remaining: 1,
        status: "open",
        availability: "available",
        isBookedByMe: false,
      },
    ],
    myBooking: null,
  };
}

function createDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("家长会通知深链路由对齐与多子女并发竞态防护", () => {
  describe("1. 通知路由契约与 ParentMessagesView 焦点保护", () => {
    it("notification-router 与 NotificationInboxDrawer 将 conference 准确路由至 messages 并保留旧 announcement 逻辑", () => {
      expect(NOTIFICATION_CATEGORY_LABELS.conference).toBe("家长会");
      expect(normalizeTabAliasForRole("parent", "conference")).toBe("messages");
      expect(normalizeTabAliasForRole("parent", "parent_conference")).toBe("messages");

      expect(
        resolveNotificationNavigation("parent", "messages", "stu-b", {
          category: "conference",
          targetEntityId: "pce-100",
          childStudentId: "stu-b",
        }),
      ).toEqual({
        tab: "messages",
        targetEntityId: "pce-100",
        childStudentId: "stu-b",
        category: "conference",
      });

      // 当 targetView 为空时，按 category === "conference" 兜底至 messages
      expect(
        resolveNotificationNavigation("parent", "", "stu-b", {
          category: "conference",
          targetEntityId: "pce-101",
          childStudentId: "stu-b",
        }),
      ).toEqual({
        tab: "messages",
        targetEntityId: "pce-101",
        childStudentId: "stu-b",
        category: "conference",
      });

      expect(
        resolveAppNotificationNavigation("parent", {
          category: "conference",
          targetView: "",
          targetEntityId: "pce-102",
          childStudentId: "stu-b",
        }),
      ).toEqual({
        tab: "messages",
        targetEntityId: "pce-102",
        childStudentId: "stu-b",
        category: "conference",
      });

      // 历史公告通知（targetView="attendance", category="announcement"）直接收敛至 messages 并透传 notices 分栏
      expect(
        resolveNotificationNavigation("parent", "attendance", "stu-a", {
          category: "announcement",
          targetEntityId: "ann-1",
          childStudentId: "stu-a",
        }),
      ).toEqual({
        tab: "messages",
        section: "notices",
        targetEntityId: "ann-1",
        childStudentId: "stu-a",
        category: "announcement",
      });
    });

    it("ParentMessagesView 同时识别 conference 与 parent_conference 并在通知触发子女切换时保留高亮", () => {
      const src = fs.readFileSync(
        path.resolve(process.cwd(), "src/client/features/parent/ParentMessagesView.tsx"),
        "utf8",
      );
      expect(src).toContain('category === "conference" || category === "parent_conference"');
      expect(src).toContain("preserveConferenceFocus");
      expect(src).toContain("notificationFocusRef");
    });
  });

  describe("2. ParentConferenceSection 并发竞态防护、显式加载态与错误重试", () => {
    let doc: MiniDocument;
    let container: MiniElement;
    let root: Root | null = null;

    beforeEach(() => {
      vi.clearAllMocks();
      (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
        true;

      doc = new MiniDocument();
      container = doc.createElement("div");
      doc.body.appendChild(container);

      class MiniIFrameElement extends MiniElement {}
      class MiniSVGElement extends MiniElement {}

      const win = {
        document: doc,
        navigator: { userAgent: "node", language: "zh-CN" },
        localStorage: {
          getItem: () => "zh-CN",
          setItem: vi.fn(),
          removeItem: vi.fn(),
        },
        HTMLElement: MiniElement,
        HTMLIFrameElement: MiniIFrameElement,
        SVGElement: MiniSVGElement,
        Node: MiniNode,
        Element: MiniElement,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
        setTimeout: globalThis.setTimeout.bind(globalThis),
        clearTimeout: globalThis.clearTimeout.bind(globalThis),
        getComputedStyle: () => ({ direction: "ltr", getPropertyValue: () => "" }),
        requestAnimationFrame: (cb: FrameRequestCallback) => {
          cb(0);
          return 1;
        },
        cancelAnimationFrame: vi.fn(),
      };
      doc.defaultView = win;

      vi.stubGlobal("window", win);
      vi.stubGlobal("document", doc);
      vi.stubGlobal("HTMLElement", MiniElement);
      vi.stubGlobal("Element", MiniElement);
      vi.stubGlobal("Node", MiniNode);
      vi.stubGlobal("HTMLIFrameElement", MiniIFrameElement);
      vi.stubGlobal("SVGElement", MiniSVGElement);
      vi.stubGlobal("requestAnimationFrame", win.requestAnimationFrame);
      vi.stubGlobal("cancelAnimationFrame", win.cancelAnimationFrame);

      root = createRoot(container as unknown as HTMLElement);
    });

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      vi.unstubAllGlobals();
    });

    it("加载期间展示显式 loading 占位而不闪烁空态，孩子 A 慢响应晚于孩子 B 快响应返回时稳定保留孩子 B 场次与角标", async () => {
      const deferredA = createDeferred<{ conferences: ParentConferenceEventView[] }>();
      const deferredB = createDeferred<{ conferences: ParentConferenceEventView[] }>();
      const capturedSignals = new Map<string, AbortSignal | undefined>();

      mockListParentConferencesForChild.mockImplementation(
        (studentId: string, signal?: AbortSignal) => {
          capturedSignals.set(studentId, signal);
          if (studentId === "stu-a") return deferredA.promise;
          return deferredB.promise;
        },
      );

      const onCountChange = vi.fn();

      // 1. 挂载孩子 A：请求尚未返回时展示 loading 占位，不得渲染空态文案
      await act(async () => {
        root?.render(
          createElement(
            I18nProvider,
            null,
            createElement(ParentConferenceSection, {
              studentId: "stu-a",
              studentName: "张小明",
              onOpenConferenceCountChange: onCountChange,
            }),
          ),
        );
      });

      expect(container.findByAttr("data-testid", "parent-conference-loading")).not.toBeNull();
      expect(container.textContent).not.toContain("当前暂无开放预约的家长会或答疑");
      const signalA = capturedSignals.get("stu-a");
      expect(signalA).toBeDefined();
      expect(signalA?.aborted).toBe(false);

      // 2. 快速切换至孩子 B：孩子 A 的在途请求被立即中止
      await act(async () => {
        root?.render(
          createElement(
            I18nProvider,
            null,
            createElement(ParentConferenceSection, {
              studentId: "stu-b",
              studentName: "张小红",
              onOpenConferenceCountChange: onCountChange,
            }),
          ),
        );
      });

      expect(signalA?.aborted).toBe(true);
      expect(container.findByAttr("data-testid", "parent-conference-loading")).not.toBeNull();

      // 3. 孩子 B 快响应先返回
      await act(async () => {
        deferredB.resolve({
          conferences: [makeConferenceEventView("pce-b", "七年级二班期中家长会", "七年级二班")],
        });
        await Promise.resolve();
      });

      expect(container.findByAttr("data-testid", "parent-conference-event-pce-b")).not.toBeNull();
      expect(container.textContent).toContain("七年级二班期中家长会");
      expect(onCountChange).toHaveBeenLastCalledWith(1);

      // 4. 孩子 A 慢响应晚到：即使底层未因 abort 抛错而是 resolve 了旧数据，也必须被序号/子女校验丢弃
      await act(async () => {
        deferredA.resolve({
          conferences: [
            makeConferenceEventView("pce-a1", "九年级一班家长会（旧响应）"),
            makeConferenceEventView("pce-a2", "九年级一班数学答疑（旧响应）"),
          ],
        });
        await Promise.resolve();
      });

      expect(container.findByAttr("data-testid", "parent-conference-event-pce-b")).not.toBeNull();
      expect(container.findByAttr("data-testid", "parent-conference-event-pce-a1")).toBeNull();
      expect(container.textContent).not.toContain("九年级一班家长会（旧响应）");
      expect(onCountChange).toHaveBeenLastCalledWith(1);
    });

    it("接口报错时展示显式错误态与重新加载按钮（不伪装为空态），点击重试后恢复场次列表", async () => {
      mockListParentConferencesForChild
        .mockRejectedValueOnce(new Error("网络连接超时，请稍后重试"))
        .mockResolvedValueOnce({
          conferences: [makeConferenceEventView("pce-retry-ok", "重试恢复后的家长会")],
        });

      const onCountChange = vi.fn();

      await act(async () => {
        root?.render(
          createElement(
            I18nProvider,
            null,
            createElement(ParentConferenceSection, {
              studentId: "stu-retry",
              studentName: "李小宁",
              onOpenConferenceCountChange: onCountChange,
            }),
          ),
        );
      });

      const errorBox = container.findByAttr("data-testid", "parent-conference-error");
      expect(errorBox).not.toBeNull();
      expect(container.textContent).toContain("网络连接超时，请稍后重试");
      expect(container.textContent).not.toContain("当前暂无开放预约的家长会或答疑");

      const retryBtn = container.findByAttr("data-testid", "parent-conference-retry-btn");
      expect(retryBtn).not.toBeNull();

      await act(async () => {
        retryBtn?.click();
        await Promise.resolve();
      });

      expect(container.findByAttr("data-testid", "parent-conference-error")).toBeNull();
      expect(
        container.findByAttr("data-testid", "parent-conference-event-pce-retry-ok"),
      ).not.toBeNull();
      expect(container.textContent).toContain("重试恢复后的家长会");
      expect(onCountChange).toHaveBeenLastCalledWith(1);
    });
  });
});
