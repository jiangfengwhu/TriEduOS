import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentFocusedEntity } from "@shared/types";
import type { AssistantContextPatch } from "../src/client/features/agent/GlobalAssistantContext";

const { mockUseRegisterAssistantContext } = vi.hoisted(() => ({
  mockUseRegisterAssistantContext: vi.fn(),
}));

vi.mock("@/features/agent/GlobalAssistantContext", () => ({
  useRegisterAssistantContext: mockUseRegisterAssistantContext,
}));

import {
  areAssistantContextPatchesShallowEqual,
  areFocusedEntitiesEqual,
  areStringArraysEqual,
  dedupeAndCapFocusedEntities,
  sanitizeViewAssistantContextText,
  sanitizeViewEntityMetadata,
  SENSITIVE_META_KEY_REGEX,
  SENSITIVE_TEXT_PATTERNS,
  useDebouncedViewAssistantContext,
  VIEW_CONTEXT_DEFAULT_DEBOUNCE_MS,
  VIEW_CONTEXT_MAX_ENTITIES,
  VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
} from "../src/client/features/agent/viewAssistantContextUtils";
import {
  PARENT_VIEW_CONTEXT_DEBOUNCE_MS,
  PARENT_VIEW_CONTEXT_MAX_ENTITIES,
  PARENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
  sanitizeParentContextText,
} from "../src/client/features/parent/useParentViewAssistantContext";
import {
  sanitizeStudentContextText,
  STUDENT_VIEW_CONTEXT_MAX_ENTITIES,
  STUDENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
} from "../src/client/features/student/studentViewAssistantContext";
import {
  sanitizeTeacherContextText,
  TEACHER_VIEW_CONTEXT_DEBOUNCE_MS,
  TEACHER_VIEW_CONTEXT_MAX_ENTITIES,
  TEACHER_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
} from "../src/client/features/teacher/useTeacherViewAssistantContext";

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

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  nodeName: string;
  namespaceURI: string;

  constructor(tag: string, doc: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, doc);
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.namespaceURI = ns;
  }

  addEventListener(_type: string, _fn: unknown): void {}
  removeEventListener(_type: string, _fn: unknown): void {}
}

class MiniDocument extends MiniNode {
  documentElement: MiniElement;
  body: MiniElement;
  defaultView: unknown;

  constructor() {
    super(9, null as unknown as MiniDocument);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createTextNode(_text: string): MiniNode {
    return new MiniNode(3, this);
  }

  createComment(_data: string): MiniNode {
    return new MiniNode(8, this);
  }

  addEventListener(_type: string, _fn: unknown): void {}
  removeEventListener(_type: string, _fn: unknown): void {}
}

describe("viewAssistantContextUtils shared constants & text sanitization", () => {
  it("exports unified constants and keeps role aliases aligned", () => {
    expect(VIEW_CONTEXT_DEFAULT_DEBOUNCE_MS).toBe(180);
    expect(VIEW_CONTEXT_MAX_SUMMARY_LENGTH).toBe(160);
    expect(VIEW_CONTEXT_MAX_ENTITIES).toBe(8);
    expect(SENSITIVE_TEXT_PATTERNS.length).toBeGreaterThanOrEqual(2);
    expect(SENSITIVE_META_KEY_REGEX).toBeInstanceOf(RegExp);

    expect(TEACHER_VIEW_CONTEXT_DEBOUNCE_MS).toBe(VIEW_CONTEXT_DEFAULT_DEBOUNCE_MS);
    expect(PARENT_VIEW_CONTEXT_DEBOUNCE_MS).toBe(VIEW_CONTEXT_DEFAULT_DEBOUNCE_MS);
    expect(TEACHER_VIEW_CONTEXT_MAX_SUMMARY_LENGTH).toBe(VIEW_CONTEXT_MAX_SUMMARY_LENGTH);
    expect(PARENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH).toBe(VIEW_CONTEXT_MAX_SUMMARY_LENGTH);
    expect(STUDENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH).toBe(VIEW_CONTEXT_MAX_SUMMARY_LENGTH);
    expect(TEACHER_VIEW_CONTEXT_MAX_ENTITIES).toBe(VIEW_CONTEXT_MAX_ENTITIES);
    expect(PARENT_VIEW_CONTEXT_MAX_ENTITIES).toBe(VIEW_CONTEXT_MAX_ENTITIES);
    expect(STUDENT_VIEW_CONTEXT_MAX_ENTITIES).toBe(VIEW_CONTEXT_MAX_ENTITIES);
  });

  it("returns empty string for nullish or whitespace-only inputs across all roles", () => {
    for (const fn of [
      sanitizeViewAssistantContextText,
      sanitizeTeacherContextText,
      sanitizeParentContextText,
      sanitizeStudentContextText,
    ]) {
      expect(fn(null)).toBe("");
      expect(fn(undefined)).toBe("");
      expect(fn("")).toBe("");
      expect(fn("   \t\n\r   ")).toBe("");
    }
  });

  it("collapses whitespace, redacts sensitive tokens and mobile numbers, and trims trailing spaces before ellipsis", () => {
    const raw = "  密码:Pass1234  口令=Sec9988  临时密码：Temp001  claim_code=CLM9988  reset_token:tok_abcd  13812345678  ";
    const cleaned = sanitizeViewAssistantContextText(raw, 120);
    expect(cleaned).not.toContain("Pass1234");
    expect(cleaned).not.toContain("Sec9988");
    expect(cleaned).not.toContain("Temp001");
    expect(cleaned).not.toContain("CLM9988");
    expect(cleaned).not.toContain("tok_abcd");
    expect(cleaned).not.toContain("13812345678");
    expect(cleaned).toContain("[已脱敏]");

    // Exact length boundary does not truncate
    expect(sanitizeViewAssistantContextText("abcdef", 6)).toBe("abcdef");

    // Trailing space before ellipsis is trimmed (including sanitizeTeacherContextText)
    expect(sanitizeViewAssistantContextText("hello   world", 7)).toBe("hello…");
    expect(sanitizeTeacherContextText("hello   world", 7)).toBe("hello…");
    expect(sanitizeParentContextText("hello   world", 7)).toBe("hello…");
    expect(sanitizeStudentContextText("hello   world", 7)).toBe("hello…");
  });
});

describe("sanitizeViewEntityMetadata & dedupeAndCapFocusedEntities", () => {
  it("filters sensitive metadata keys, redacts string values, keeps scalars, and drops unsupported types", () => {
    expect(sanitizeViewEntityMetadata(undefined)).toBeUndefined();
    expect(sanitizeViewEntityMetadata({})).toBeUndefined();
    expect(
      sanitizeViewEntityMetadata({
        password: "secret",
        nested: { a: 1 },
        list: [1, 2],
        nothing: null,
      }),
    ).toBeUndefined();

    const sanitized = sanitizeViewEntityMetadata({
      submissionId: "sub-1",
      unreadCount: 3,
      isPinned: true,
      note: "联系 13900001111 核对成绩",
      password: "hidden",
      passwd: "hidden",
      secretKey: "hidden",
      resetToken: "hidden",
      claimCode: "hidden",
      phone: "13800000000",
      mobileNo: "13800000000",
      tel: "13800000000",
      messageBody: "private",
      rawContent: "private",
      nested: { shouldDrop: true },
    });

    expect(sanitized).toEqual({
      submissionId: "sub-1",
      unreadCount: 3,
      isPinned: true,
      note: "联系 [已脱敏] 核对成绩",
    });
  });

  it("deduplicates by type:id, ignores invalid entries, respects length/count caps, and toggles metadata", () => {
    const items: (AgentFocusedEntity | null | undefined)[] = [
      null,
      undefined,
      { type: "student", id: "   ", label: "无效ID" },
      { type: "student", id: "stu-1", label: "   " },
      {
        type: "student",
        id: " stu-1 ",
        label: "张宇涵 13812345678",
        sublabel: "这是一段非常长的副标题用于验证教师端四十字符和默认四十八字符截断逻辑的差异",
        metadata: { unreadCount: 2, password: "leak" },
      },
      {
        type: "student",
        id: "stu-1",
        label: "重复学生应被忽略",
      },
      {
        type: "assignment",
        id: "stu-1",
        label: "同ID不同type应保留",
        sublabel: "作业副标题",
        metadata: { status: "submitted" },
      },
      {
        type: "class",
        id: "cls-1",
        label: "八年级2班",
      },
    ];

    const defaultResult = dedupeAndCapFocusedEntities(items, { maxCount: 2 });
    expect(defaultResult).toHaveLength(2);
    expect(defaultResult[0]).toEqual({
      type: "student",
      id: "stu-1",
      label: "张宇涵 [已脱敏]",
      sublabel: sanitizeViewAssistantContextText(items[4]!.sublabel, 48),
    });
    expect("metadata" in defaultResult[0]).toBe(false);
    expect(defaultResult[1]).toEqual({
      type: "assignment",
      id: "stu-1",
      label: "同ID不同type应保留",
      sublabel: "作业副标题",
    });

    const teacherResult = dedupeAndCapFocusedEntities(items, {
      maxCount: 8,
      maxLabelLength: 48,
      maxSublabelLength: 40,
      includeMetadata: true,
    });
    expect(teacherResult).toHaveLength(3);
    expect(teacherResult[0].sublabel?.length).toBeLessThanOrEqual(40);
    expect(teacherResult[0].metadata).toEqual({ unreadCount: 2 });
    expect(teacherResult[1].metadata).toEqual({ status: "submitted" });

    expect(dedupeAndCapFocusedEntities(items, { maxCount: 0 })).toEqual([]);
  });
});

describe("shallow equality helpers (string arrays, focused entities with metadata, patches)", () => {
  it("compares string arrays accurately", () => {
    const arr = ["a", "b"];
    expect(areStringArraysEqual(arr, arr)).toBe(true);
    expect(areStringArraysEqual(undefined, undefined)).toBe(true);
    expect(areStringArraysEqual(arr, ["a", "b"])).toBe(true);
    expect(areStringArraysEqual(arr, ["a"])).toBe(false);
    expect(areStringArraysEqual(arr, ["b", "a"])).toBe(false);
    expect(areStringArraysEqual(arr, undefined)).toBe(false);
  });

  it("compares focused entities including shallow metadata differences", () => {
    const base: AgentFocusedEntity[] = [
      {
        type: "message_thread",
        id: "stu-1:par-1",
        label: "张宇涵 家长会话",
        sublabel: "张家长",
        metadata: { unreadCount: 2, status: "open" },
      },
    ];
    const same: AgentFocusedEntity[] = [
      {
        type: "message_thread",
        id: "stu-1:par-1",
        label: "张宇涵 家长会话",
        sublabel: "张家长",
        metadata: { unreadCount: 2, status: "open" },
      },
    ];
    const changedMetaValue: AgentFocusedEntity[] = [
      {
        ...same[0],
        metadata: { unreadCount: 3, status: "open" },
      },
    ];
    const changedMetaKeys: AgentFocusedEntity[] = [
      {
        ...same[0],
        metadata: { unreadCount: 2 },
      },
    ];
    const undefinedKeyDiffA: AgentFocusedEntity[] = [
      { ...same[0], metadata: { a: undefined } },
    ];
    const undefinedKeyDiffB: AgentFocusedEntity[] = [
      { ...same[0], metadata: { b: undefined } },
    ];
    const withoutMeta: AgentFocusedEntity[] = [
      {
        type: "message_thread",
        id: "stu-1:par-1",
        label: "张宇涵 家长会话",
        sublabel: "张家长",
      },
    ];

    expect(areFocusedEntitiesEqual(base, base)).toBe(true);
    expect(areFocusedEntitiesEqual(base, same)).toBe(true);
    expect(areFocusedEntitiesEqual(base, changedMetaValue)).toBe(false);
    expect(areFocusedEntitiesEqual(base, changedMetaKeys)).toBe(false);
    expect(areFocusedEntitiesEqual(base, withoutMeta)).toBe(false);
    expect(areFocusedEntitiesEqual(undefinedKeyDiffA, undefinedKeyDiffB)).toBe(false);
  });

  it("compares AssistantContextPatch fields including entities metadata, quickPrompts, prioritySlashIntents, and isExamLocked", () => {
    const base: AssistantContextPatch = {
      sectionLabel: "家校书信",
      classId: "cls-1",
      classNameLabel: "八年级2班",
      contextSummary: "摘要",
      isExamLocked: false,
      entities: [
        {
          type: "announcement",
          id: "ann-1",
          label: "期中通知",
          metadata: { readCount: 10, unreadCount: 5 },
        },
      ],
      quickPrompts: ["提示1", "提示2"],
      prioritySlashIntents: ["remind_unread_parents"],
    };

    expect(areAssistantContextPatchesShallowEqual(null, null)).toBe(true);
    expect(areAssistantContextPatchesShallowEqual(base, null)).toBe(false);
    expect(
      areAssistantContextPatchesShallowEqual(base, {
        ...base,
        entities: [{ ...base.entities![0], metadata: { readCount: 10, unreadCount: 5 } }],
        quickPrompts: ["提示1", "提示2"],
        prioritySlashIntents: ["remind_unread_parents"],
      }),
    ).toBe(true);

    expect(
      areAssistantContextPatchesShallowEqual(base, {
        ...base,
        entities: [{ ...base.entities![0], metadata: { readCount: 11, unreadCount: 4 } }],
      }),
    ).toBe(false);
    expect(
      areAssistantContextPatchesShallowEqual(base, {
        ...base,
        quickPrompts: ["提示1", "提示3"],
      }),
    ).toBe(false);
    expect(
      areAssistantContextPatchesShallowEqual(base, {
        ...base,
        prioritySlashIntents: ["create_announcement"],
      }),
    ).toBe(false);
    expect(
      areAssistantContextPatchesShallowEqual(base, {
        ...base,
        isExamLocked: true,
      }),
    ).toBe(false);
  });
});

describe("useDebouncedViewAssistantContext hook behavior", () => {
  let doc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;

  beforeEach(() => {
    vi.useFakeTimers();
    mockUseRegisterAssistantContext.mockReset();

    doc = new MiniDocument();
    container = doc.createElement("div");
    doc.body.appendChild(container);
    const win = {
      document: doc,
      HTMLElement: MiniElement,
      HTMLIFrameElement: class HTMLIFrameElement extends MiniElement {},
      Node: MiniNode,
    };
    doc.defaultView = win;

    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    (globalThis as Record<string, unknown>).window = win;
    (globalThis as Record<string, unknown>).document = doc;
    (globalThis as Record<string, unknown>).HTMLElement = MiniElement;
    (globalThis as Record<string, unknown>).HTMLIFrameElement = win.HTMLIFrameElement;
    (globalThis as Record<string, unknown>).Node = MiniNode;
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    vi.useRealTimers();
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).document;
    delete (globalThis as Record<string, unknown>).HTMLElement;
    delete (globalThis as Record<string, unknown>).HTMLIFrameElement;
    delete (globalThis as Record<string, unknown>).Node;
  });

  it("debounces rapid updates and re-registers when entity metadata changes", async () => {
    interface DemoInput {
      unreadCount: number;
    }

    const buildPatch = (input: DemoInput): AssistantContextPatch => ({
      sectionLabel: "家校书信",
      entities: [
        {
          type: "announcement",
          id: "ann-1",
          label: "通知",
          metadata: { unreadCount: input.unreadCount },
        },
      ],
    });

    function Harness({ input }: { input: DemoInput | null }) {
      useDebouncedViewAssistantContext(input, buildPatch, 180);
      return null;
    }

    root = createRoot(container as unknown as Element);
    await act(async () => {
      root?.render(createElement(Harness, { input: { unreadCount: 5 } }));
    });

    expect(mockUseRegisterAssistantContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        entities: [expect.objectContaining({ metadata: { unreadCount: 5 } })],
      }),
      "view",
    );

    // Rapid updates within 180ms should coalesce
    await act(async () => {
      root?.render(createElement(Harness, { input: { unreadCount: 4 } }));
    });
    await act(async () => {
      vi.advanceTimersByTime(100);
      root?.render(createElement(Harness, { input: { unreadCount: 2 } }));
    });

    // Still holding initial patch before debounce expires
    expect(mockUseRegisterAssistantContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        entities: [expect.objectContaining({ metadata: { unreadCount: 5 } })],
      }),
      "view",
    );

    await act(async () => {
      vi.advanceTimersByTime(180);
    });

    // Metadata update committed after debounce
    expect(mockUseRegisterAssistantContext).toHaveBeenLastCalledWith(
      expect.objectContaining({
        entities: [expect.objectContaining({ metadata: { unreadCount: 2 } })],
      }),
      "view",
    );
  });
});

describe("cross-role deduplication contract", () => {
  it("student, teacher, and parent context modules delegate shared logic to viewAssistantContextUtils", () => {
    const roleFiles = [
      "src/client/features/student/studentViewAssistantContext.ts",
      "src/client/features/teacher/useTeacherViewAssistantContext.ts",
      "src/client/features/parent/useParentViewAssistantContext.ts",
    ];
    for (const relPath of roleFiles) {
      const src = readFileSync(resolve(process.cwd(), relPath), "utf8");
      expect(src, `${relPath} should import shared viewAssistantContextUtils`).toContain(
        "@/features/agent/viewAssistantContextUtils",
      );
      expect(src, `${relPath} should not duplicate SENSITIVE_TEXT_PATTERNS`).not.toContain(
        "const SENSITIVE_TEXT_PATTERNS",
      );
      expect(src, `${relPath} should not duplicate dedupeAndCapEntities`).not.toContain(
        "function dedupeAndCapEntities",
      );
      expect(src, `${relPath} should not duplicate pushUniqueEntity`).not.toContain(
        "function pushUniqueEntity",
      );
      expect(src, `${relPath} should not duplicate areFocusedEntitiesEqual`).not.toContain(
        "function areFocusedEntitiesEqual",
      );
      expect(src, `${relPath} should not duplicate debounce setTimeout`).not.toContain(
        "setTimeout(",
      );
    }
  });
});
