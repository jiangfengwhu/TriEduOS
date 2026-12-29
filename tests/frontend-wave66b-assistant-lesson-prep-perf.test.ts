import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  act,
  createElement,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentPendingActionItem,
  AgentResultCard,
  LessonPlanItem,
  SchoolClassSummary,
} from "@shared/types";

const {
  mockListLessonPlans,
  mockFetchWorkbenchTextbooks,
  mockFetchClassMistakesAnalyticsApi,
  mockBuildLessonPlanPrintModel,
  mockCreateAgentRunApi,
  mockStreamAgentRunEventsApi,
  mockStreamContextualAIChat,
  mockFetchAIPromptTemplates,
  mockConfirmAgentActionApi,
  mockCancelAgentActionApi,
  mockListAgentRunsApi,
  mockListAgentPendingActionsApi,
  passthrough,
} = vi.hoisted(() => {
  const makePassthrough = (tag = "div") => {
    const Comp = ({
      children,
      onClick,
      onChange,
      onBlur,
      onKeyDown,
      onSubmit,
      value,
      disabled,
      type,
      placeholder,
      id,
      className,
      ...props
    }: {
      children?: ReactNode;
      onClick?: (...args: unknown[]) => void;
      onChange?: (...args: unknown[]) => void;
      onBlur?: (...args: unknown[]) => void;
      onKeyDown?: (...args: unknown[]) => void;
      onSubmit?: (...args: unknown[]) => void;
      value?: string;
      disabled?: boolean;
      type?: string;
      placeholder?: string;
      id?: string;
      className?: string;
      [key: string]: unknown;
    }) => {
      const domProps: Record<string, unknown> = {};
      if (id !== undefined) domProps.id = id;
      if (className !== undefined) domProps.className = className;
      if (value !== undefined) domProps.value = value;
      if (disabled !== undefined) domProps.disabled = disabled;
      if (type !== undefined) domProps.type = type;
      if (placeholder !== undefined) domProps.placeholder = placeholder;
      if (onClick) domProps.onClick = onClick;
      if (onChange) domProps.onChange = onChange;
      if (onBlur) domProps.onBlur = onBlur;
      if (onKeyDown) domProps.onKeyDown = onKeyDown;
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
    mockListLessonPlans: vi.fn(),
    mockFetchWorkbenchTextbooks: vi.fn(),
    mockFetchClassMistakesAnalyticsApi: vi.fn(),
    mockBuildLessonPlanPrintModel: vi.fn(),
    mockCreateAgentRunApi: vi.fn(),
    mockStreamAgentRunEventsApi: vi.fn(),
    mockStreamContextualAIChat: vi.fn(),
    mockFetchAIPromptTemplates: vi.fn(),
    mockConfirmAgentActionApi: vi.fn(),
    mockCancelAgentActionApi: vi.fn(),
    mockListAgentRunsApi: vi.fn(),
    mockListAgentPendingActionsApi: vi.fn(),
    passthrough: makePassthrough,
  };
});

vi.mock("@/api", () => ({
  AI_CUSTOM_PROMPTS_UPDATED_EVENT: "trieduos:ai-custom-prompts-updated",
  cancelAgentActionApi: mockCancelAgentActionApi,
  cancelAgentRunApi: vi.fn(async () => ({})),
  confirmAgentActionApi: mockConfirmAgentActionApi,
  createAgentRunApi: mockCreateAgentRunApi,
  createAgentSessionApi: vi.fn(async () => ({ session: { id: "ses-1" } })),
  createLessonPlan: vi.fn(async () => ({})),
  deleteLessonPlan: vi.fn(async () => ({})),
  fetchAIPromptTemplates: mockFetchAIPromptTemplates,
  fetchAgentRunDetailApi: vi.fn(async () => ({ run: { id: "r1", status: "completed" }, steps: [] })),
  fetchAgentSessionDetailApi: vi.fn(async () => ({ session: { id: "ses-1" }, runs: [], steps: [] })),
  fetchClassMistakesAnalyticsApi: mockFetchClassMistakesAnalyticsApi,
  fetchTextbookChapters: vi.fn(async () => ({ chapters: [] })),
  fetchWorkbenchTextbooks: mockFetchWorkbenchTextbooks,
  generateLessonPlanAI: vi.fn(async () => ({})),
  getActiveProviderRequestConfig: vi.fn(() => ({ provider: "mock", model: "mock", apiKey: "" })),
  invokeAgentCardToolApi: vi.fn(async () => ({ status: "completed" })),
  listAgentPendingActionsApi: mockListAgentPendingActionsApi,
  listAgentRunsApi: mockListAgentRunsApi,
  listAgentSessionsApi: vi.fn(async () => ({ sessions: [] })),
  listLessonPlans: mockListLessonPlans,
  loadClientAISettings: vi.fn(() => ({})),
  openAISettingsModal: vi.fn(),
  recordAIPromptTemplateUse: vi.fn(async () => ({})),
  streamAgentRunEventsApi: mockStreamAgentRunEventsApi,
  submitQuotaExpansionRequest: vi.fn(async () => ({ deduplicated: false })),
  updateLessonPlan: vi.fn(async () => ({})),
}));

vi.mock("@/lib/textbook-chunks-api", () => ({
  fetchDocumentChunksApi: vi.fn(async () => ({ chunks: [] })),
  openBuiltinTextbookReaderLightApi: vi.fn(async () => ({ documentId: null })),
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: passthrough("div"),
  DropdownMenuTrigger: passthrough("div"),
  DropdownMenuContent: passthrough("div"),
  DropdownMenuItem: passthrough("button"),
  DropdownMenuSeparator: passthrough("hr"),
}));

vi.mock("@/lib/lesson-plan-document", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/lesson-plan-document")>();
  return {
    ...actual,
    buildLessonPlanPrintModel: (...args: Parameters<typeof actual.buildLessonPlanPrintModel>) => {
      mockBuildLessonPlanPrintModel(...args);
      return actual.buildLessonPlanPrintModel(...args);
    },
  };
});

vi.mock("@/core", () => ({
  StreamAIChatError: class StreamAIChatError extends Error {},
  streamContextualAIChat: mockStreamContextualAIChat,
  useIsSandbox: () => false,
  useSandbox: () => ({ onUpgradeToAuth: vi.fn() }),
  useTheme: () => ({
    theme: "light" as const,
    setTheme: vi.fn(),
    density: "default" as const,
    setDensity: vi.fn(),
  }),
}));

vi.mock("@/lib/datetime", async () => {
  const actual = await vi.importActual<typeof import("@/lib/datetime")>("@/lib/datetime");
  return {
    ...actual,
    formatShortMonthDayTime: (val?: string | null) => (val ? String(val).slice(0, 10) : ""),
  };
});

vi.mock("@/features/shared/workbench-primitives", async () => {
  const actual = await vi.importActual<typeof import("@/features/shared/workbench-primitives")>(
    "@/features/shared/workbench-primitives",
  );
  return {
    ...actual,
    useRoleSandboxWriteGuard: () => ({ isSandbox: false, guardWrite: () => true }),
  };
});

vi.mock("@/features/teacher/TeacherRecycleBinSheet", () => ({
  TeacherRecycleBinSheet: () => null,
}));

vi.mock("@/features/shared/PrintableWorksheetDialog", () => ({
  PrintableWorksheetDialog: () => null,
}));

vi.mock("@/components/editor/LessonPlanRichEditor", () => ({
  LessonPlanRichEditor: ({ value }: { value: string }) => createElement("div", null, value),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/components/ui/badge", () => ({ Badge: passthrough("span") }));
vi.mock("@/components/ui/button", () => ({ Button: passthrough("button") }));
vi.mock("@/components/ui/collapsible", () => ({
  Collapsible: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  CollapsibleContent: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  CollapsibleTrigger: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
}));
vi.mock("@/components/ui/empty", () => ({
  Empty: passthrough("div"),
  EmptyDescription: passthrough("p"),
  EmptyHeader: passthrough("div"),
  EmptyMedia: passthrough("div"),
  EmptyTitle: passthrough("h3"),
}));
vi.mock("@/components/ui/input", () => ({ Input: passthrough("input") }));
vi.mock("@/components/ui/label", () => ({ Label: passthrough("label") }));
vi.mock("@/components/ui/notebook", () => ({
  Notebook: passthrough("div"),
  NotebookTitle: passthrough("h2"),
}));
vi.mock("@/components/ui/paper", () => ({ Paper: passthrough("div") }));
vi.mock("@/components/ui/scroll-area", () => ({ ScrollArea: passthrough("div") }));
vi.mock("@/components/ui/scroll-cue-container", () => ({ ScrollCueContainer: passthrough("div") }));
vi.mock("@/components/ui/select", () => ({
  Select: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  SelectContent: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  SelectItem: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  SelectTrigger: ({ children }: { children?: ReactNode }) => createElement("button", null, children),
  SelectValue: ({ placeholder }: { placeholder?: string }) => createElement("span", null, placeholder ?? ""),
}));
vi.mock("@/components/ui/separator", () => ({ Separator: () => createElement("hr") }));
vi.mock("@/components/ui/sheet", () => ({
  Sheet: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", null, children) : null,
  SheetContent: passthrough("div"),
  SheetDescription: passthrough("p"),
  SheetHeader: passthrough("div"),
  SheetTitle: passthrough("h3"),
}));
vi.mock("@/components/ui/stamp", () => ({
  Stamp: ({ text }: { text: string }) => createElement("span", null, text),
}));
vi.mock("@/components/ui/sticky-note", () => ({
  StickyNote: passthrough("div"),
  StickyNoteContent: passthrough("div"),
  StickyNoteFooter: passthrough("div"),
  StickyNoteTitle: passthrough("h3"),
}));
vi.mock("@/components/ui/tabs", () => ({
  Tabs: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  TabsContent: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  TabsList: passthrough("div"),
  TabsTrigger: passthrough("button"),
}));
vi.mock("@/components/ui/textarea", () => ({ Textarea: passthrough("textarea") }));
vi.mock("@/components/ui/alert-dialog", () => ({
  AlertDialog: ({ open, children }: { open?: boolean; children?: ReactNode }) =>
    open ? createElement("div", null, children) : null,
  AlertDialogAction: passthrough("button"),
  AlertDialogCancel: passthrough("button"),
  AlertDialogContent: passthrough("div"),
  AlertDialogDescription: passthrough("p"),
  AlertDialogFooter: passthrough("div"),
  AlertDialogHeader: passthrough("div"),
  AlertDialogTitle: passthrough("h3"),
}));
vi.mock("@/components/ui/switch", () => ({ Switch: passthrough("button") }));
vi.mock("@/components/ui/callout", () => ({ Callout: passthrough("div") }));
vi.mock("@/components/ui/highlight", () => ({ Highlight: passthrough("span") }));
vi.mock("@/components/ui/seal", () => ({ Seal: passthrough("span") }));
vi.mock("@/components/ui/bubble", () => ({
  Bubble: passthrough("div"),
  BubbleContent: passthrough("div"),
  BubbleGroup: passthrough("div"),
}));
vi.mock("@/components/ui/message-scroller", () => ({
  MessageScroller: passthrough("div"),
  MessageScrollerButton: () => null,
  MessageScrollerContent: passthrough("div"),
  MessageScrollerItem: passthrough("div"),
  MessageScrollerProvider: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  MessageScrollerViewport: passthrough("div"),
  useMessageScroller: () => ({
    scrollToEnd: vi.fn(),
    isAtEnd: true,
    scrollToTop: vi.fn(),
  }),
}));
vi.mock("@/components/ui/prompt-input", () => ({
  PromptInput: ({
    children,
    value,
    onValueChange,
    onSubmit,
  }: {
    children?: ReactNode;
    value?: string;
    onValueChange?: (next: string) => void;
    onSubmit?: (val: string) => void;
  }) =>
    createElement(
      "div",
      { "data-testid": "mock-prompt-input", "data-value": value ?? "" },
      createElement("input", {
        "data-testid": "mock-composer-input",
        value: value ?? "",
        onChange: (e: { target: { value: string } }) => onValueChange?.(e.target.value),
      }),
      createElement(
        "button",
        {
          type: "button",
          "data-testid": "mock-composer-submit",
          onClick: () => onSubmit?.(value ?? ""),
        },
        "发送",
      ),
      children,
    ),
  PromptInputBody: passthrough("div"),
  PromptInputFooter: passthrough("div"),
  PromptInputSubmit: passthrough("button"),
  PromptInputSuggestion: passthrough("button"),
  PromptInputSuggestions: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  PromptInputTextarea: passthrough("textarea"),
  PromptInputTools: passthrough("div"),
}));

import {
  areAssistantContextPatchesShallowEqual,
  GlobalAssistantProvider,
  useGlobalAssistant,
  useGlobalAssistantActions,
  useGlobalAssistantExamLocked,
  useGlobalAssistantState,
  useRegisterAssistantContext,
  type AssistantContextPatch,
} from "@/features/agent/GlobalAssistantContext";
import {
  AgentHitlActionCard,
  getHitlExpiryClockSubscriberCount,
} from "@/features/agent/AgentHitlActionCard";
import { AgentGenUICards } from "@/features/agent/AgentGenUICards";
import {
  AssistantComposer,
  AssistantTurnItem,
  GlobalPersonalAssistant,
  type AssistantComposerHandle,
  type ChatTurn,
} from "@/features/agent/GlobalPersonalAssistant";
import {
  LESSON_PREP_CONTEXT_DEBOUNCE_MS,
  TeacherLessonPrepView,
} from "@/features/teacher/TeacherLessonPrepView";

type Listener = (ev: unknown) => void;

class MiniNode {
  nodeType: number;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument;

  constructor(nodeType: number, doc: MiniDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = doc;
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
    this._data = val;
  }

  get textContent(): string {
    return this._data;
  }

  set textContent(val: string) {
    this._data = val;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  nodeName: string;
  namespaceURI: string;
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  value = "";
  disabled = false;
  type = "";
  private listeners = new Map<string, Set<Listener>>();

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

  focus(): void {}

  setSelectionRange(_start: number, _end: number): void {}

  findAll(predicate: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      if (node instanceof MiniElement && predicate(node)) {
        out.push(node);
      }
      for (const child of node.childNodes) walk(child);
    };
    walk(this);
    return out;
  }

  findByTestId(testId: string): MiniElement | null {
    return this.findAll((el) => el.getAttribute("data-testid") === testId)[0] ?? null;
  }
}

class MiniDocument extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  head: MiniElement;
  defaultView: unknown;
  activeElement: MiniElement | null = null;
  hidden = false;
  private listeners = new Map<string, Set<Listener>>();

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
function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

const CLASSES: SchoolClassSummary[] = [
  {
    id: "cls-math-9a",
    className: "初三数学一班",
    classNameEn: "Math 9A",
    stage: "middle",
    gradeLevel: 9,
    subject: "数学",
    academicYear: "2026-2027",
    inviteCode: "M9A001",
    studentCount: 36,
  },
];

function makeLessonPlan(): LessonPlanItem {
  return {
    id: "lp-1",
    teacherUserId: "t-1",
    classId: "cls-math-9a",
    stage: "middle",
    gradeLevel: 9,
    subject: "数学",
    topic: "二次函数第一课时",
    durationMinutes: 45,
    objectives: ["掌握二次函数顶点式"],
    keyPoints: ["顶点坐标与对称轴"],
    difficultPoints: ["配方法符号"],
    teachingFlow: [],
    differentiatedExercises: [],
    attachmentKeys: [],
    notes: "课堂引入与例题精讲",
    createdAt: "2026-09-01T00:00:00Z",
    updatedAt: "2026-09-01T00:00:00Z",
  };
}

function makePendingAction(id: string, expiresAt: string): AgentPendingActionItem {
  return {
    id,
    runId: `run-${id}`,
    sessionId: "ses-1",
    stepSeq: 1,
    schoolId: "sch-1",
    actorUserId: "u-1",
    actorRole: "teacher",
    toolName: "publish_assignment",
    toolCallId: `call-${id}`,
    title: `发布分层作业 ${id}`,
    summary: "将向初三数学一班发布作业",
    impactSummary: "影响 36 名学生",
    riskLevel: "write",
    status: "pending",
    paramsSnapshot: { title: "二次函数巩固练习" },
    editedParams: null,
    editableFields: [],
    idempotencyKey: `idem-${id}`,
    decidedBy: null,
    decidedAt: null,
    confirmedAt: null,
    executedAt: null,
    result: null,
    errorMessage: null,
    expiresAt,
    createdAt: "2026-12-27T00:00:00Z",
    updatedAt: "2026-12-27T00:00:00Z",
  };
}

describe("Wave 66B：全局个人助手双 Context 隔离、活页备课延迟计算、帧级流式合批与审批共享时钟", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;
  let windowListeners: Map<string, Set<Listener>>;
  let mockWindowPrint: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    windowListeners = new Map();
    mockWindowPrint = vi.fn();

    const win = {
      document: doc,
      print: mockWindowPrint,
      addEventListener: (type: string, fn: Listener) => {
        let set = windowListeners.get(type);
        if (!set) {
          set = new Set();
          windowListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: Listener) => {
        windowListeners.get(type)?.delete(fn);
      },
      dispatchEvent: (ev: { type: string }) => {
        for (const fn of windowListeners.get(ev.type) ?? []) fn(ev);
        return true;
      },
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      sessionStorage: {
        getItem: () => null,
        setItem: () => {},
      },
      HTMLElement: MiniElement,
      HTMLIFrameElement: class HTMLIFrameElement extends MiniElement {},
      Node: MiniNode,
      CustomEvent: class CustomEvent<T = unknown> {
        type: string;
        detail: T | undefined;
        constructor(type: string, init?: { detail?: T }) {
          this.type = type;
          this.detail = init?.detail;
        }
      },
    };
    doc.defaultView = win;

    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    (globalThis as Record<string, unknown>).window = win;
    (globalThis as Record<string, unknown>).document = doc;
    (globalThis as Record<string, unknown>).HTMLElement = MiniElement;
    (globalThis as Record<string, unknown>).Node = MiniNode;
    (globalThis as Record<string, unknown>).CustomEvent = win.CustomEvent;

    mockListLessonPlans.mockResolvedValue({ lessonPlans: [makeLessonPlan()] });
    mockFetchWorkbenchTextbooks.mockResolvedValue({ textbooks: [], catalog: [] });
    mockFetchClassMistakesAnalyticsApi.mockResolvedValue({ knowledgeGroups: [] });
    mockFetchAIPromptTemplates.mockResolvedValue({ items: [] });
    mockListAgentRunsApi.mockResolvedValue({ runs: [], runningCount: 0 });
    mockListAgentPendingActionsApi.mockResolvedValue({ actions: [] });
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    vi.useRealTimers();
    delete (globalThis as Record<string, unknown>).requestAnimationFrame;
    delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).document;
    delete (globalThis as Record<string, unknown>).HTMLElement;
    delete (globalThis as Record<string, unknown>).Node;
  });

  it("1. 双 Context 隔离：动作注册者、壳层主内容与细粒度考试锁订阅者不受助手高频状态扇出影响", async () => {
    let workbenchRenders = 0;
    let examLockRenders = 0;
    let latestExamLocked = false;
    let latestStateOpen = false;
    let capturedActions!: ReturnType<typeof useGlobalAssistantActions>;
    let capturedCompat!: ReturnType<typeof useGlobalAssistant>;

    function WorkbenchWriter() {
      workbenchRenders += 1;
      const patch = useMemo<AssistantContextPatch>(
        () => ({ classId: "cls-1", classNameLabel: "初三一班" }),
        [],
      );
      useRegisterAssistantContext(patch, "workbench");
      return createElement("div", { "data-testid": "wb-writer" }, "wb");
    }

    function ExamLockConsumer() {
      examLockRenders += 1;
      latestExamLocked = useGlobalAssistantExamLocked();
      return createElement("div", { "data-testid": "exam-lock-consumer" }, String(latestExamLocked));
    }

    function StateProbe() {
      const state = useGlobalAssistantState();
      const compat = useGlobalAssistant();
      latestStateOpen = state.open;
      capturedCompat = compat;
      return createElement("div", null, `${state.open}:${state.runningCount}`);
    }

    function ActionCapture() {
      capturedActions = useGlobalAssistantActions();
      return null;
    }

    root = createRoot(container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(GlobalAssistantProvider, {
          role: "student",
          activeTab: "mistakes",
          sectionLabel: "错题本",
          userId: "stu-1",
          children: [
            createElement(WorkbenchWriter, { key: "w" }),
            createElement(ExamLockConsumer, { key: "e" }),
            createElement(StateProbe, { key: "s" }),
            createElement(ActionCapture, { key: "a" }),
          ],
        }),
      );
    });

    expect(workbenchRenders).toBe(1);
    expect(examLockRenders).toBe(1);
    expect(latestExamLocked).toBe(false);
    expect(capturedCompat.open).toBe(false);

    // 开关助手、上报运行态计数、更新非考试锁上下文均不触发 WorkbenchWriter 与 ExamLockConsumer 重渲染
    await act(async () => {
      capturedActions.toggleOpen();
      capturedActions.reportLocalRunState({ runningCount: 2, pendingActionCount: 1 });
      capturedActions.setViewContext({ contextSummary: "查看错题详情" });
    });

    expect(latestStateOpen).toBe(true);
    expect(workbenchRenders).toBe(1);
    expect(examLockRenders).toBe(1);

    // 重复写入浅等价上下文补丁不会引起额外渲染
    expect(
      areAssistantContextPatchesShallowEqual(
        {
          sectionLabel: "活页备课",
          entities: [{ type: "class", id: "c1", label: "一班" }],
          quickPrompts: ["p1"],
        },
        {
          sectionLabel: "活页备课",
          entities: [{ type: "class", id: "c1", label: "一班" }],
          quickPrompts: ["p1"],
        },
      ),
    ).toBe(true);

    // 真正切换 isExamLocked 时，ExamLockConsumer 立即在当帧生效，WorkbenchWriter 仍为 1
    await act(async () => {
      capturedActions.setViewContext({ isExamLocked: true, contextSummary: "限时测验进行中" });
    });

    expect(latestExamLocked).toBe(true);
    expect(examLockRenders).toBe(2);
    expect(workbenchRenders).toBe(1);
  });

  it("2. AppShell 叶子边界静态契约：AppShellInner 仅订阅稳定动作回调，状态读取下沉到叶子子组件", () => {
    const shellSrc = readClient("features/shell/AppShell.tsx");
    const mistakesSrc = readClient("features/student/StudentMistakesView.tsx");
    expect(shellSrc).toContain("useGlobalAssistantActions");
    expect(shellSrc).toContain("function AppShellAssistantTrigger");
    expect(shellSrc).toContain("function AppShellAssistantDrawer");
    expect(shellSrc).toContain("function AppShellCommandPaletteSlot");
    expect(mistakesSrc).toContain("useGlobalAssistantExamLocked");
    expect(mistakesSrc).not.toContain("useGlobalAssistant()");
  });

  it("3. TeacherLessonPrepView：连续键入防抖合并上下文注册，非打印态零计算打印模型，点击打印与 beforeprint/afterprint 按需挂载与释放", async () => {
    vi.useFakeTimers();

    const registeredSummaries: string[] = [];
    function ContextSpy() {
      const { context } = useGlobalAssistantState();
      if (context.contextSummary) {
        registeredSummaries.push(context.contextSummary);
      }
      return null;
    }

    root = createRoot(container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(GlobalAssistantProvider, {
          role: "teacher",
          activeTab: "lesson-prep",
          sectionLabel: "活页备课",
          userId: "t-1",
          children: [
            createElement(ContextSpy, { key: "spy" }),
            createElement(TeacherLessonPrepView, {
              key: "view",
              classes: CLASSES,
              selectedClassId: "cls-math-9a",
              onSelectClassId: vi.fn(),
            }),
          ],
        }),
      );
      await flushMicrotasks();
    });

    // 非打印态：不计算 buildLessonPlanPrintModel 且不挂载 .lesson-plan-print-only
    expect(mockBuildLessonPlanPrintModel).toHaveBeenCalledTimes(0);
    expect(container.findByTestId("lesson-plan-print-only")).toBeNull();

    // 等首屏 loadData 更新防抖窗口结束
    await act(async () => {
      vi.advanceTimersByTime(LESSON_PREP_CONTEXT_DEBOUNCE_MS + 20);
    });
    registeredSummaries.length = 0;

    // 连续键入 10 个字符（每次间隔 20ms < 280ms 防抖窗口）
    const topicInput = container
      .findAll((el) => el.tagName === "INPUT" && el.value.includes("二次函数"))[0] ?? null;
    expect(topicInput).not.toBeNull();

    for (let i = 1; i <= 10; i += 1) {
      await act(async () => {
        getReactProps(topicInput).onChange?.({
          target: { value: `二次函数进阶${"A".repeat(i)}` },
        });
        vi.advanceTimersByTime(20);
      });
    }

    // 连续键入期间未触发视图上下文注册，且未触发任何打印模型计算
    expect(registeredSummaries).toHaveLength(0);
    expect(mockBuildLessonPlanPrintModel).toHaveBeenCalledTimes(0);
    expect(container.findByTestId("lesson-plan-print-only")).toBeNull();

    // 防抖窗口结束后仅触发 1 次上下文注册，包含最终标题
    await act(async () => {
      vi.advanceTimersByTime(LESSON_PREP_CONTEXT_DEBOUNCE_MS);
    });
    expect(registeredSummaries).toHaveLength(1);
    expect(registeredSummaries[0]).toContain("二次函数进阶AAAAAAAAAA");

    // 点击打印按钮：flushSync 同步挂载打印讲义并在 window.print() 前渲染最新标题
    let domDuringPrint = "";
    mockWindowPrint.mockImplementation(() => {
      domDuringPrint = container.findByTestId("lesson-plan-print-only")?.textContent ?? "";
    });
    const printBtn = container.findByTestId("lesson-prep-print-btn");
    expect(printBtn).not.toBeNull();

    await act(async () => {
      getReactProps(printBtn).onClick?.({});
    });
    expect(mockWindowPrint).toHaveBeenCalledTimes(1);
    expect(mockBuildLessonPlanPrintModel).toHaveBeenCalledTimes(1);
    expect(domDuringPrint).toContain("二次函数进阶AAAAAAAAAA");
    expect(container.findByTestId("lesson-plan-print-only")).not.toBeNull();

    // afterprint 事件释放打印态 DOM
    await act(async () => {
      window.dispatchEvent(new CustomEvent("afterprint"));
    });
    expect(container.findByTestId("lesson-plan-print-only")).toBeNull();

    // 原生 Ctrl+P / ⌘P 触发 beforeprint 事件时同步挂载
    await act(async () => {
      window.dispatchEvent(new CustomEvent("beforeprint"));
    });
    expect(container.findByTestId("lesson-plan-print-only")?.textContent).toContain(
      "二次函数进阶AAAAAAAAAA",
    );

    await act(async () => {
      window.dispatchEvent(new CustomEvent("afterprint"));
    });
    expect(container.findByTestId("lesson-plan-print-only")).toBeNull();
  });

  it("4. 帧级流式合批：同帧多条 SSE delta 合并为单次渲染提交，onDone 前强制 flush，文本零丢失", async () => {
    const rafQueue: Array<() => void> = [];
    let rafSeq = 0;
    (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
      rafSeq += 1;
      rafQueue.push(cb);
      return rafSeq;
    };
    (globalThis as Record<string, unknown>).cancelAnimationFrame = () => {
      rafQueue.length = 0;
    };

    mockCreateAgentRunApi.mockResolvedValue({
      session: { id: "ses-stream", title: "流式测试" },
      run: { id: "run-stream", status: "running", lastSeq: 0 },
    });

    let streamCallbacks!: {
      onDelta: (ev: { delta: string }) => void;
      onDone: (ev: { status: string; lastSeq?: number }) => void;
    };
    let resolveStream!: () => void;
    mockStreamAgentRunEventsApi.mockImplementation(
      async (_runId: string, _afterSeq: number, cbs: typeof streamCallbacks) => {
        streamCallbacks = cbs;
        await new Promise<void>((res) => {
          resolveStream = res;
        });
      },
    );

    root = createRoot(container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(GlobalAssistantProvider, {
          role: "teacher",
          activeTab: "overview",
          sectionLabel: "教学书桌",
          userId: "t-1",
          children: createElement(GlobalPersonalAssistant, {
            open: true,
            onClose: vi.fn(),
            role: "teacher",
            sectionLabel: "教学书桌",
            userId: "t-1",
          }),
        }),
      );
      await flushMicrotasks();
    });

    const input = container.findByTestId("mock-composer-input");
    const submit = container.findByTestId("mock-composer-submit");
    await act(async () => {
      getReactProps(input).onChange?.({ target: { value: "请生成课堂总结" } });
    });
    await act(async () => {
      getReactProps(submit).onClick?.({});
      await flushMicrotasks();
    });

    // 同一帧内推送 10 个分片，仅应调度 1 次 requestAnimationFrame
    await act(async () => {
      for (let i = 0; i < 10; i += 1) {
        streamCallbacks.onDelta({ delta: `字${i}` });
      }
    });
    expect(rafQueue).toHaveLength(1);
    expect(container.textContent).not.toContain("字0字1");

    // 触发动画帧后一次性提交 10 个分片
    await act(async () => {
      const cb = rafQueue.shift();
      cb?.();
    });
    expect(container.textContent).toContain("字0字1字2字3字4字5字6字7字8字9");

    // 再推入 2 个分片后直接 onDone（未等下一帧），必须立即 flush 无丢失
    await act(async () => {
      streamCallbacks.onDelta({ delta: "尾1" });
      streamCallbacks.onDelta({ delta: "尾2" });
      streamCallbacks.onDone({ status: "completed", lastSeq: 12 });
      resolveStream();
      await flushMicrotasks();
    });
    expect(container.textContent).toContain("字0字1字2字3字4字5字6字7字8字9尾1尾2");
  });

  it("5. 输入态隔离与记忆化：20 轮历史消息下连续打字时历史 AssistantTurnItem 与 AgentGenUICards 渲染次数为 0", async () => {
    const historyTurns: ChatTurn[] = Array.from({ length: 40 }, (_, i) => ({
      id: i % 2 === 0 ? `u-${i}` : `a-${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `第 ${Math.floor(i / 2) + 1} 轮${i % 2 === 0 ? "提问" : "回复"}`,
      runId: `run-${Math.floor(i / 2)}`,
    }));
    const cards: AgentResultCard[] = [
      {
        cardId: "card-1",
        cardType: "teaching_summary",
        title: "课堂诊断卡片",
        summary: "本节课知识点掌握良好",
      },
    ];

    let parentRenders = 0;
    const stableSelectSource = vi.fn();
    const stableCopy = vi.fn();
    const stableEdit = vi.fn();
    const stableFollowUp = vi.fn();
    const stableCardAction = vi.fn();
    const stableSubmit = vi.fn();
    const stableStop = vi.fn();
    const stableManage = vi.fn();
    let composerHandle: AssistantComposerHandle | null = null;

    function TestChatHarness() {
      parentRenders += 1;
      const composerRef = useRef<AssistantComposerHandle | null>(null);
      const [, forceTick] = useState(0);
      return createElement(
        "div",
        null,
        createElement(
          "button",
          {
            type: "button",
            "data-testid": "capture-ref",
            onClick: () => {
              composerHandle = composerRef.current;
              forceTick((n) => n + 1);
            },
          },
          "capture",
        ),
        historyTurns.map((turn) =>
          createElement(AssistantTurnItem, {
            key: turn.id,
            turn,
            isLatestAssistant: false,
            isStreaming: false,
            precedingUserPrompt: "上一条提问",
            isHighlightedRun: false,
            isExamLocked: false,
            role: "teacher",
            onSelectSource: stableSelectSource,
            onCopyReply: stableCopy,
            onEditAndResend: stableEdit,
          }),
        ),
        createElement(AgentGenUICards, {
          cards,
          onFollowUp: stableFollowUp,
          onCardAction: stableCardAction,
        }),
        createElement(AssistantComposer, {
          ref: composerRef,
          role: "teacher",
          locale: "zh-CN",
          sectionLabel: "教学书桌",
          status: "ready",
          isExamLocked: false,
          isSandbox: false,
          customTemplates: [],
          onSubmitPrompt: stableSubmit,
          onStop: stableStop,
          onOpenInstructionsManager: stableManage,
        }),
      );
    }

    root = createRoot(container as unknown as Element);
    await act(async () => {
      root?.render(createElement(TestChatHarness));
    });
    expect(parentRenders).toBe(1);

    // 在独立 AssistantComposer 中连续键入 15 次，父组件、40 条历史消息与 AgentGenUICards 均零重渲染
    const input = container.findByTestId("mock-composer-input");
    expect(input).not.toBeNull();
    for (let i = 1; i <= 15; i += 1) {
      await act(async () => {
        getReactProps(input).onChange?.({ target: { value: `追问内容_${i}` } });
      });
    }
    expect(parentRenders).toBe(1);
    expect(container.findByTestId("mock-prompt-input")?.getAttribute("data-value")).toBe("追问内容_15");

    // 通过命令句柄支持外部填充草稿与聚焦
    await act(async () => {
      getReactProps(container.findByTestId("capture-ref")).onClick?.({});
    });
    expect(composerHandle).not.toBeNull();
    await act(async () => {
      composerHandle?.setDraft("外部注入追问");
      composerHandle?.focus(true);
    });
    expect(container.findByTestId("mock-prompt-input")?.getAttribute("data-value")).toBe("外部注入追问");
  });

  it("6. AgentHitlActionCard 共享 1Hz 时钟：多张待审批卡片仅运行 1 个定时器，倒计时推进零重渲染父表单，到期准确切换 expired", async () => {
    vi.useFakeTimers();
    const baseNow = new Date("2026-12-27T12:00:00.000Z").getTime();
    vi.setSystemTime(baseNow);

    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");

    const actions = [
      makePendingAction("act-1", new Date(baseNow + 5_000).toISOString()),
      makePendingAction("act-2", new Date(baseNow + 10_000).toISOString()),
      makePendingAction("act-3", new Date(baseNow + 15_000).toISOString()),
    ];

    root = createRoot(container as unknown as Element);
    await act(async () => {
      root?.render(
        createElement(
          "div",
          null,
          actions.map((action) =>
            createElement(AgentHitlActionCard, {
              key: action.id,
              action,
              role: "teacher",
            }),
          ),
        ),
      );
    });

    // 3 张待审批卡片共享唯一个 1 秒定时器
    expect(getHitlExpiryClockSubscriberCount()).toBe(3);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    // 推进 3 秒：3 张卡片均仍为 pending，倒计时正常递减
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    const cardsAt3s = container.findAll((el) => el.getAttribute("data-agent-hitl-card") === "true");
    expect(cardsAt3s).toHaveLength(3);
    expect(cardsAt3s.map((c) => c.getAttribute("data-hitl-status"))).toEqual([
      "pending",
      "pending",
      "pending",
    ]);
    expect(container.textContent).toContain("剩余 00:02");

    // 推进至第 6 秒：第 1 张卡片到期，准确切换为 expired 且订阅者减少为 2
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    const cardsAt6s = container.findAll((el) => el.getAttribute("data-agent-hitl-card") === "true");
    expect(cardsAt6s.map((c) => c.getAttribute("data-hitl-status"))).toEqual([
      "expired",
      "pending",
      "pending",
    ]);
    expect(getHitlExpiryClockSubscriberCount()).toBe(2);

    // 推进至全部过期后，共享时钟订阅数归零
    await act(async () => {
      vi.advanceTimersByTime(12_000);
    });
    const cardsAt18s = container.findAll((el) => el.getAttribute("data-agent-hitl-card") === "true");
    expect(cardsAt18s.map((c) => c.getAttribute("data-hitl-status"))).toEqual([
      "expired",
      "expired",
      "expired",
    ]);
    expect(getHitlExpiryClockSubscriberCount()).toBe(0);
    // 整个生命周期内仅启动过 1 次 setInterval
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    setIntervalSpy.mockRestore();
  });
});
