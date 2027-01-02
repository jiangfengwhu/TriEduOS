import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createContext, createElement, Profiler, useContext, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MistakeNotebookItem } from "@shared/types";

const {
  mockListStudentMistakes,
  mockListDueStudentMistakes,
  mockGetStudentMistakeReviewStats,
  mockUpdateStudentMistake,
  mockToastSuccess,
  mockToastError,
  mockGuardWrite,
  cardRenderCounts,
  headerRenderCounter,
  badgeCallsInsideCard,
  buttonCallsInsideCard,
  capturedWorksheetItems,
  passthrough,
} = vi.hoisted(() => {
  const counts: Record<string, number> = {};
  const headerCounter = { count: 0 };
  const worksheetState: { latestItems: unknown[]; mountCount: number } = {
    latestItems: [],
    mountCount: 0,
  };
  const inkCounters = {
    inCardDepth: 0,
    badgeInCard: 0,
    buttonInCard: 0,
  };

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
    mockToastSuccess: vi.fn(),
    mockToastError: vi.fn(),
    mockGuardWrite: vi.fn(() => true),
    cardRenderCounts: counts,
    headerRenderCounter: headerCounter,
    badgeCallsInsideCard: inkCounters,
    buttonCallsInsideCard: inkCounters,
    capturedWorksheetItems: worksheetState,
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
    createStudentMistake: vi.fn(),
    deleteStudentMistake: vi.fn().mockResolvedValue({ deleted: true }),
    reviewStudentMistake: vi.fn(),
    undoStudentMistakeReview: vi.fn().mockResolvedValue({ undone: true }),
    recognizeStudentMistakePhoto: vi.fn(),
    generateStudentMistakePractice: vi.fn(),
    submitStudentPracticeSession: vi.fn(),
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
  PrintableWorksheetDialog: ({ items }: { items?: unknown[] }) => {
    capturedWorksheetItems.mountCount += 1;
    capturedWorksheetItems.latestItems = Array.isArray(items) ? items : [];
    return null;
  },
}));

vi.mock("@/features/shared/WorksheetBackfillDialog", () => ({
  WorksheetBackfillDialog: () => null,
}));

vi.mock("@/components/ui/paper", () => {
  const BasePaper = passthrough("div");
  return {
    Paper: ({ seed, ...props }: { seed?: string; [key: string]: unknown }) => {
      if (seed === "student-mistakes-header") {
        headerRenderCounter.count += 1;
      }
      return createElement(BasePaper, { ...props, "data-paper-seed": seed ?? "" });
    },
  };
});
vi.mock("@/components/ui/button", () => {
  const BaseButton = passthrough("button");
  return {
    Button: (props: Record<string, unknown>) => {
      if (buttonCallsInsideCard.inCardDepth > 0) {
        buttonCallsInsideCard.buttonInCard += 1;
      }
      return createElement(BaseButton, { ...props, "data-ink-button": "true" });
    },
  };
});
vi.mock("@/components/ui/badge", () => {
  const BaseBadge = passthrough("span");
  return {
    Badge: (props: Record<string, unknown>) => {
      if (badgeCallsInsideCard.inCardDepth > 0) {
        badgeCallsInsideCard.badgeInCard += 1;
      }
      return createElement(BaseBadge, { ...props, "data-ink-badge": "true" });
    },
  };
});
vi.mock("@/components/ui/input", () => ({ Input: passthrough("input") }));
vi.mock("@/components/ui/textarea", () => ({ Textarea: passthrough("textarea") }));
vi.mock("@/components/ui/label", () => ({ Label: passthrough("label") }));
vi.mock("@/components/ui/progress", () => ({ Progress: passthrough("div") }));
vi.mock("@/components/ui/separator", () => ({ Separator: () => createElement("hr") }));
vi.mock("@/components/ui/seal", () => ({ Seal: () => createElement("span") }));
vi.mock("@/components/ui/stamp", () => ({
  Stamp: ({ seed }: { seed?: string }) =>
    createElement("span", { "data-ink": "stamp", "data-seed": seed ?? "" }),
}));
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
vi.mock("@/components/ui/index-card", () => {
  const BaseCard = passthrough("article");
  return {
    IndexCard: ({
      seed,
      children,
      ...rest
    }: {
      seed?: string;
      children?: ReactNode;
      [key: string]: unknown;
    }) => {
      const cardId = String(rest["data-mistake-id"] ?? seed ?? "unknown");
      const seedKey = String(seed ?? "unknown");
      cardRenderCounts[cardId] = (cardRenderCounts[cardId] ?? 0) + 1;
      return createElement(
        BaseCard,
        { ...rest, "data-ink": "index-card", "data-card-seed": seedKey },
        children,
      );
    },
    IndexCardHeader: passthrough("header"),
    IndexCardTitle: passthrough("h3"),
    IndexCardContent: passthrough("div"),
    IndexCardFooter: passthrough("footer"),
  };
});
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
  FlipCard: passthrough("div"),
  FlipCardFront: passthrough("div"),
  FlipCardBack: passthrough("div"),
  FlipCardTrigger: passthrough("button"),
}));
vi.mock("@/components/ui/tabs", () => {
  const TabsValueContext = createContext<string | undefined>(undefined);
  const BaseTabsContent = passthrough("div");
  return {
    Tabs: ({ value, children }: { value?: string; children?: ReactNode }) =>
      createElement(TabsValueContext.Provider, { value }, createElement("div", null, children)),
    TabsList: passthrough("div"),
    TabsTrigger: passthrough("button"),
    TabsContent: ({ value, children, ...rest }: { value?: string; children?: ReactNode; [key: string]: unknown }) => {
      const activeValue = useContext(TabsValueContext);
      if (activeValue !== undefined && value !== undefined && activeValue !== value) {
        return null;
      }
      return createElement(BaseTabsContent, rest, children);
    },
  };
});

import {
  CATALOG_PAGE_SIZE,
  StudentMistakesView,
} from "../src/client/features/student/StudentMistakesView";

class MiniNode {
  nodeType: number;
  parentNode: MiniElement | null = null;
  childNodes: MiniNode[] = [];
  nodeValue: string | null = null;

  constructor(nodeType: number) {
    this.nodeType = nodeType;
  }

  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? "";
    return this.childNodes.map((c) => c.textContent).join("");
  }

  set textContent(v: string) {
    if (this.nodeType === 3) {
      this.nodeValue = v;
    } else {
      this.childNodes = [];
      if (v) {
        const t = new MiniText(v);
        t.parentNode = this as unknown as MiniElement;
        this.childNodes.push(t);
      }
    }
  }
}

class MiniText extends MiniNode {
  constructor(text: string) {
    super(3);
    this.nodeValue = text;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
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
  ownerDocument: MiniDocument;

  constructor(tag: string, ownerDocument: MiniDocument) {
    super(1);
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  get children(): MiniElement[] {
    return this.childNodes.filter((n): n is MiniElement => n instanceof MiniElement);
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }

  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v));
    if (k === "value") this.value = String(v);
    if (k === "disabled") this.disabled = true;
  }

  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.setAttribute(k, v);
  }

  removeAttribute(k: string) {
    this.attributes.delete(k);
    if (k === "disabled") this.disabled = false;
  }

  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  addEventListener() {}
  removeEventListener() {}
  focus() {}

  findAll(predicate: (el: MiniElement) => boolean, acc: MiniElement[] = []): MiniElement[] {
    if (predicate(this)) acc.push(this);
    for (const child of this.childNodes) {
      if (child instanceof MiniElement) child.findAll(predicate, acc);
    }
    return acc;
  }

  findByAttr(attr: string, val: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute(attr) === val)[0] ?? null;
  }
}

class MiniDocument {
  nodeType = 9;
  body: MiniElement;
  documentElement: MiniElement;
  defaultView: unknown;

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string) {
    return new MiniElement(tag, this);
  }

  createElementNS(_ns: string, tag: string) {
    return new MiniElement(tag, this);
  }

  createTextNode(text: string) {
    return new MiniText(text);
  }

  createComment() {
    return new MiniNode(8);
  }

  addEventListener() {}
  removeEventListener() {}
}

function getReactProps(el: MiniElement | null): Record<string, (...args: unknown[]) => unknown> {
  if (!el) return {};
  const key = Object.keys(el).find((k) => k.startsWith("__reactProps$"));
  if (!key) return {};
  return (el as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key] ?? {};
}

function makeMistakeFixtures(count: number): MistakeNotebookItem[] {
  const subjects = ["数学", "物理", "化学", "英语"];
  const difficulties: Array<"easy" | "medium" | "hard"> = ["easy", "medium", "hard"];
  const statuses: Array<"unmastered" | "reviewing" | "mastered"> = [
    "unmastered",
    "reviewing",
    "mastered",
  ];
  return Array.from({ length: count }, (_, idx) => {
    const n = idx + 1;
    return {
      id: `m-${n}`,
      studentUserId: "stu-1",
      classId: null,
      courseId: null,
      assignmentId: null,
      submissionId: null,
      subject: subjects[idx % subjects.length],
      knowledgePoint: n === 150 ? "欧姆定律特殊考点150" : `知识点-${n}`,
      questionText: `第 ${n} 道错题题干内容：请分析关键条件并给出推导步骤。`,
      studentAnswer: "x = 1",
      correctAnswer: "x = 2",
      errorReason: `错因-${n}`,
      difficulty: difficulties[idx % difficulties.length],
      masteryStatus: statuses[idx % statuses.length],
      notes: `反思-${n}`,
      sourceType: "manual",
      practiceCount: idx % 4,
      lastPracticedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      dueAt: "2026-12-28T00:00:00.000Z",
    };
  });
}

describe("StudentMistakesView 渲染性能优化（React.memo 卡片、编辑态下沉、墨线降载与增量分页）", () => {
  let miniDoc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const origReactAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
    .IS_REACT_ACT_ENVIRONMENT;

  beforeEach(() => {
    vi.clearAllMocks();
    for (const k of Object.keys(cardRenderCounts)) delete cardRenderCounts[k];
    headerRenderCounter.count = 0;
    capturedWorksheetItems.latestItems = [];
    capturedWorksheetItems.mountCount = 0;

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
      sessionStorage: { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() },
      localStorage: { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() },
    };
    miniDoc.defaultView = miniWindow;

    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal("document", miniDoc);
    vi.stubGlobal("window", miniWindow);
    vi.stubGlobal("HTMLElement", MiniElement);
    vi.stubGlobal("Element", MiniElement);
    vi.stubGlobal("Node", MiniNode);
    vi.stubGlobal("HTMLIFrameElement", MockHTMLIFrameElement);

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
    vi.unstubAllGlobals();
    vi.stubGlobal("document", origDocument);
    vi.stubGlobal("window", origWindow);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = origReactAct;
  });

  it("200 道错题首屏默认仅挂载 24 张卡片，支持加载更多（不重置已展开卡片状态）、显示全部、搜索重置与全量工作表导出", async () => {
    const items = makeMistakeFixtures(200);
    mockListStudentMistakes.mockResolvedValue({ mistakes: items });
    mockListDueStudentMistakes.mockResolvedValue({ items: [] });

    await act(async () => {
      root?.render(createElement(StudentMistakesView, {}));
      await Promise.resolve();
    });

    const getMountedCards = () =>
      container.findAll((el) => (el.getAttribute("data-testid") ?? "").startsWith("mistake-catalog-card-"));

    // 1. 首屏仅挂载 24 张卡片
    expect(CATALOG_PAGE_SIZE).toBe(24);
    expect(getMountedCards()).toHaveLength(24);

    // 2. 分页提示展示「已显示 24 / 共 200 题」
    const pagination = container.findByAttr("data-testid", "mistakes-catalog-pagination");
    expect(pagination).not.toBeNull();
    expect(pagination?.textContent).toContain("已显示 24 / 共 200 题");

    // 3. 弹窗关闭态不挂载 PrintableWorksheetDialog 且不计算打印快照；打开打印弹窗后覆盖全部匹配错题（不受 24 张切片截断）
    expect(capturedWorksheetItems.mountCount).toBe(0);
    expect(capturedWorksheetItems.latestItems).toHaveLength(0);

    const printBtn = container.findByAttr("data-testid", "student-print-worksheet-btn");
    expect(printBtn).not.toBeNull();
    await act(async () => {
      getReactProps(printBtn).onClick?.({});
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(capturedWorksheetItems.mountCount).toBeGreaterThan(0);
    expect(capturedWorksheetItems.latestItems.length).toBeGreaterThan(24);
    expect(capturedWorksheetItems.latestItems.length).toBe(
      items.filter((m) => m.masteryStatus !== "mastered").length,
    );

    // 4. 在第 1 张卡片进入行内编辑态后点击「加载更多」，追加到 48 张且不重置第 1 张卡片编辑态
    const kpTrigger1 = container.findByAttr("data-testid", "inline-kp-trigger-m-1");
    await act(async () => {
      getReactProps(kpTrigger1).onClick?.({});
    });
    expect(container.findByAttr("data-testid", "inline-kp-input-m-1")).not.toBeNull();

    const loadMoreBtn = container.findByAttr("data-testid", "mistakes-load-more-btn");
    expect(loadMoreBtn).not.toBeNull();
    await act(async () => {
      getReactProps(loadMoreBtn).onClick?.({});
    });

    expect(getMountedCards()).toHaveLength(48);
    expect(pagination?.textContent).toContain("已显示 48 / 共 200 题");
    // 已展开的行内编辑态保持不丢失
    expect(container.findByAttr("data-testid", "inline-kp-input-m-1")).not.toBeNull();

    // 5. 搜索关键词收敛到第 150 题，清空搜索词后自动恢复首批 24 张切片
    const searchInput = container.findByAttr("aria-label", "搜索错题");
    expect(searchInput).not.toBeNull();
    await act(async () => {
      getReactProps(searchInput).onChange?.({ target: { value: "欧姆定律特殊考点150" } });
    });
    expect(getMountedCards()).toHaveLength(1);
    expect(container.findByAttr("data-testid", "mistake-catalog-card-m-150")).not.toBeNull();

    await act(async () => {
      getReactProps(searchInput).onChange?.({ target: { value: "" } });
    });
    expect(getMountedCards()).toHaveLength(24);

    // 6. 点击「显示全部」展开全部 200 张
    const showAllBtn = container.findByAttr("data-testid", "mistakes-show-all-btn");
    expect(showAllBtn).not.toBeNull();
    await act(async () => {
      getReactProps(showAllBtn).onClick?.({});
    });
    expect(getMountedCards()).toHaveLength(200);
    expect(
      container.findByAttr("data-testid", "mistakes-catalog-pagination")?.textContent,
    ).toContain("已显示 200 / 共 200 题");
  });

  it("单卡行内编辑知识点、错因归类与个人反思连续输入时，顶层 StudentMistakesView 与其余 23 张未编辑卡片重渲染次数为 0", async () => {
    const items = makeMistakeFixtures(30);
    mockListStudentMistakes.mockResolvedValue({ mistakes: items });
    mockListDueStudentMistakes.mockResolvedValue({ items: [] });
    mockUpdateStudentMistake.mockImplementation(async (id: string, patch: Partial<MistakeNotebookItem>) => {
      const target = items.find((m) => m.id === id) ?? items[0];
      return { mistake: { ...target, ...patch } };
    });

    let parentRenders = 0;
    const onProfile = () => {
      parentRenders += 1;
    };

    await act(async () => {
      root?.render(
        createElement(
          Profiler,
          { id: "StudentMistakesView", onRender: onProfile },
          createElement(StudentMistakesView, {}),
        ),
      );
      await Promise.resolve();
    });

    // 重置计数器，仅观测行内输入阶段
    const topLevelBeforeTyping = headerRenderCounter.count;
    const baselineCardCounts = { ...cardRenderCounts };

    // 1. 连续输入知识点
    const kpTrigger = container.findByAttr("data-testid", "inline-kp-trigger-m-1");
    await act(async () => {
      getReactProps(kpTrigger).onClick?.({});
    });
    const kpInput = container.findByAttr("data-testid", "inline-kp-input-m-1");
    for (const draft of ["二", "二次", "二次函", "二次函数顶点式"]) {
      await act(async () => {
        getReactProps(kpInput).onChange?.({ target: { value: draft } });
      });
    }

    // 2. 连续输入错因归类
    const reasonTrigger = container.findByAttr("data-testid", "inline-error-reason-trigger-m-1");
    await act(async () => {
      getReactProps(reasonTrigger).onClick?.({});
    });
    const reasonInput = container.findByAttr("data-testid", "inline-error-reason-input-m-1");
    for (const draft of ["符", "符号", "符号漏写"]) {
      await act(async () => {
        getReactProps(reasonInput).onChange?.({ target: { value: draft } });
      });
    }

    // 3. 连续输入个人反思
    const noteTrigger = container.findByAttr("data-testid", "inline-reflection-trigger-m-1");
    await act(async () => {
      getReactProps(noteTrigger).onClick?.({});
    });
    const noteInput = container.findByAttr("data-testid", "inline-reflection-input-m-1");
    for (const draft of ["检", "检查", "检查负号"]) {
      await act(async () => {
        getReactProps(noteInput).onChange?.({ target: { value: draft } });
      });
    }

    // 核心断言：输入期间顶层 StudentMistakesView 重渲染次数为 0，且 m-2..m-24 重渲染次数为 0
    expect(parentRenders).toBeGreaterThan(0);
    expect(headerRenderCounter.count).toBe(topLevelBeforeTyping);
    expect(cardRenderCounts["m-1"]).toBeGreaterThan(baselineCardCounts["m-1"]);
    for (let i = 2; i <= 24; i += 1) {
      expect(cardRenderCounts[`m-${i}`]).toBe(baselineCardCounts[`m-${i}`]);
    }

    // 按 Enter 保存个人反思后，仅更新目标卡片 m-1，其余 23 张卡片仍保持 0 次额外重渲染
    const card1BeforeSave = cardRenderCounts["m-1"];
    await act(async () => {
      getReactProps(noteInput).onKeyDown?.({
        key: "Enter",
        nativeEvent: { isComposing: false },
        preventDefault: vi.fn(),
      });
      await Promise.resolve();
    });
    expect(mockUpdateStudentMistake).toHaveBeenCalledWith("m-1", { notes: "检查负号" });
    expect(cardRenderCounts["m-1"]).toBeGreaterThan(card1BeforeSave);
    for (let i = 2; i <= 24; i += 1) {
      expect(cardRenderCounts[`m-${i}`]).toBe(baselineCardCounts[`m-${i}`]);
    }
  });

  it("单张错题卡片实施次级控件墨线降载：默认态不含 Badge/Button 墨线组件，墨线节点仅保留 IndexCard 与 Stamp（<= 2 个）", async () => {
    const items = makeMistakeFixtures(2);
    mockListStudentMistakes.mockResolvedValue({ mistakes: items });
    mockListDueStudentMistakes.mockResolvedValue({ items: [] });

    await act(async () => {
      root?.render(createElement(StudentMistakesView, {}));
      await Promise.resolve();
    });

    const card1 = container.findByAttr("data-testid", "mistake-catalog-card-m-1");
    expect(card1).not.toBeNull();

    // 卡内墨线节点仅包含 IndexCard 与 Stamp（2 个，远低于原先的 7~9 个）
    const inkNodes = card1?.findAll((el) => el.getAttribute("data-ink") !== null) ?? [];
    expect(inkNodes).toHaveLength(2);
    expect(card1?.findAll((el) => el.getAttribute("data-ink-badge") === "true")).toHaveLength(0);
    expect(card1?.findAll((el) => el.getAttribute("data-ink-button") === "true")).toHaveLength(0);
  });

  it("首屏 24 张错题卡片实施有界手绘种子池化：Stamp 仅复用 <= 3 个掌握状态种子，IndexCard 仅复用 <= 8 个槽位池种子", async () => {
    const items = makeMistakeFixtures(24);
    mockListStudentMistakes.mockResolvedValue({ mistakes: items });
    mockListDueStudentMistakes.mockResolvedValue({ items: [] });

    await act(async () => {
      root?.render(createElement(StudentMistakesView, {}));
      await Promise.resolve();
    });

    const stamps = container.findAll((el) => el.getAttribute("data-ink") === "stamp");
    expect(stamps).toHaveLength(24);
    const stampSeeds = new Set(stamps.map((el) => el.getAttribute("data-seed")));
    expect(stampSeeds.size).toBeLessThanOrEqual(3);
    expect(stampSeeds).toEqual(new Set(["m-stamp-unmastered", "m-stamp-reviewing", "m-stamp-mastered"]));

    const cards = container.findAll((el) => el.getAttribute("data-ink") === "index-card");
    expect(cards).toHaveLength(24);
    const cardSeeds = new Set(cards.map((el) => el.getAttribute("data-card-seed")));
    expect(cardSeeds.size).toBeLessThanOrEqual(8);
    for (const s of cardSeeds) {
      expect(s).toMatch(/^mistake-card-pool-[0-7]$/);
    }
  });

  it("顶部快捷粘贴栏 QuickPasteStemBar 状态隔离：逐键输入不触发根组件与 24 张卡片重渲染，保留粘贴 >= 6 自动建卡与提交建卡", async () => {
    const items = makeMistakeFixtures(24);
    mockListStudentMistakes.mockResolvedValue({ mistakes: items });
    mockListDueStudentMistakes.mockResolvedValue({ items: [] });

    await act(async () => {
      root?.render(createElement(StudentMistakesView, {}));
      await Promise.resolve();
      await Promise.resolve();
    });

    const headerBefore = headerRenderCounter.count;
    const baselineCardCounts = { ...cardRenderCounts };

    const quickInput = container.findByAttr("data-testid", "quick-paste-stem-input");
    expect(quickInput).not.toBeNull();

    // 连续逐键输入
    for (const val of ["已", "已知", "已知抛物", "已知抛物线 y=x^2-4x+3"]) {
      await act(async () => {
        getReactProps(quickInput).onChange?.({ target: { value: val } });
      });
    }

    // 根组件与 24 张目录卡片零重渲染
    expect(headerRenderCounter.count).toBe(headerBefore);
    for (let i = 1; i <= 24; i += 1) {
      expect(cardRenderCounts[`m-${i}`]).toBe(baselineCardCounts[`m-${i}`]);
    }

    // 提交按钮建卡
    const submitBtn = container.findByAttr("data-testid", "quick-paste-stem-submit");
    expect(submitBtn).not.toBeNull();
    expect(submitBtn?.disabled).toBe(false);
    const formEl = submitBtn?.parentNode as MiniElement | null;
    await act(async () => {
      getReactProps(formEl).onSubmit?.({ preventDefault: vi.fn() });
    });
    expect(container.findByAttr("data-testid", "inline-mistake-draft-card")).not.toBeNull();

    // 取消草稿后，粘贴长度 >= 6 自动触发建卡
    const cancelBtn = container.findByAttr("data-testid", "inline-draft-cancel-btn");
    await act(async () => {
      getReactProps(cancelBtn).onClick?.({});
    });
    expect(container.findByAttr("data-testid", "inline-mistake-draft-card")).toBeNull();

    const preventDefault = vi.fn();
    await act(async () => {
      getReactProps(quickInput).onPaste?.({
        clipboardData: { getData: () => "求二次函数 y = x^2 - 4x + 3 的顶点坐标" },
        preventDefault,
      });
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(container.findByAttr("data-testid", "inline-mistake-draft-card")).not.toBeNull();
  });

  it("重型裁剪与打印回填弹窗改为 React.lazy 动态导入、条件挂载并守卫关闭态 studentWorksheetItems 计算", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/client/features/student/StudentMistakesView.tsx"),
      "utf8",
    );
    expect(src).not.toMatch(/import\s+\{[^}]*MistakePhotoCropper[^}]*\}\s+from/);
    expect(src).not.toMatch(/import\s+\{[^}]*PrintableWorksheetDialog[^}]*\}\s+from/);
    expect(src).not.toMatch(/import\s+\{[^}]*WorksheetBackfillDialog[^}]*\}\s+from/);
    expect(src).toContain('import("./MistakePhotoCropper")');
    expect(src).toContain('import("@/features/shared/PrintableWorksheetDialog")');
    expect(src).toContain('import("@/features/shared/WorksheetBackfillDialog")');
    expect(src).toContain("if (!worksheetDialogOpen) return [];");
    expect(src).toContain("useLazyOverlayMount");
    expect(src).toContain("{worksheetDialogMounted ? (");
    expect(src).toContain("{backfillDialogMounted ? (");
  });

  it("390px 移动端下错题页签采用三列等分紧凑布局与防折行短文案，且快速粘贴占位文案精简至 15 字以内", async () => {
    const items = makeMistakeFixtures(128);
    mockListStudentMistakes.mockResolvedValue({ mistakes: items });
    mockListDueStudentMistakes.mockResolvedValue({ items: items.slice(0, 105) });

    await act(async () => {
      root?.render(createElement(StudentMistakesView, {}));
      await Promise.resolve();
      await Promise.resolve();
    });

    const catalogTab = container.findByAttr("data-testid", "mistakes-tab-catalog");
    const reviewTab = container.findByAttr("data-testid", "mistakes-tab-review");
    const knowledgeTab = container.findByAttr("data-testid", "mistakes-tab-knowledge");
    expect(catalogTab).not.toBeNull();
    expect(reviewTab).not.toBeNull();
    expect(knowledgeTab).not.toBeNull();

    const tabsList = catalogTab?.parentNode as MiniElement | null;
    const tabsListClass = tabsList?.getAttribute("class") ?? "";
    expect(tabsListClass).toContain("grid");
    expect(tabsListClass).toContain("w-full");
    expect(tabsListClass).toContain("grid-cols-3");
    expect(tabsListClass).toContain("sm:inline-flex");
    expect(tabsListClass).toContain("sm:w-fit");

    for (const tab of [catalogTab, reviewTab, knowledgeTab]) {
      const cls = tab?.getAttribute("class") ?? "";
      expect(cls).toContain("min-w-0");
      expect(cls).toContain("whitespace-nowrap");
    }

    expect(catalogTab?.textContent).toContain("错题(128)");
    expect(catalogTab?.textContent).toContain("错题本 (128)");
    expect(reviewTab?.textContent).toContain("复习(105)");
    expect(reviewTab?.textContent).toContain("间隔复习 (105 道到期)");
    expect(knowledgeTab?.textContent).toContain("掌握");
    expect(knowledgeTab?.textContent).toContain("知识掌握");

    const quickInput = container.findByAttr("data-testid", "quick-paste-stem-input");
    const placeholder = quickInput?.getAttribute("placeholder") ?? "";
    expect(placeholder).toBe("粘贴或输入题干，快速生成草稿卡");
    expect(placeholder.length).toBeLessThanOrEqual(15);
  });
});
