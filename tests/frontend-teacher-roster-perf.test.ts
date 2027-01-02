import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  act,
  createElement,
  useCallback,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClassStudentSummary } from "@shared/types";

const {
  mockStampCalls,
  mockArtDrawMemoSpy,
  mockArtDrawStampSpy,
  mockCheckboxHandlers,
  mockRowRenderCounts,
} = vi.hoisted(() => ({
  mockStampCalls: [] as Array<{ text?: string; seed?: string | number }>,
  mockArtDrawMemoSpy: vi.fn(),
  mockArtDrawStampSpy: vi.fn(),
  mockCheckboxHandlers: new Map<string, (checked: boolean) => void>(),
  mockRowRenderCounts: {} as Record<string, number>,
}));

vi.mock("@/lib/ink/art-skeleton", async () => {
  const actual = await vi.importActual<typeof import("@/lib/ink/art-skeleton")>(
    "@/lib/ink/art-skeleton",
  );
  return {
    ...actual,
    memo: <T,>(key: string, fn: () => T): T => {
      mockArtDrawMemoSpy(key);
      return actual.memo(key, fn);
    },
  };
});

vi.mock("@/lib/ink/art/rubber-stamp", async () => {
  const actual = await vi.importActual<typeof import("@/lib/ink/art/rubber-stamp")>(
    "@/lib/ink/art/rubber-stamp",
  );
  return {
    ...actual,
    stamp: (...args: Parameters<typeof actual.stamp>) => {
      mockArtDrawStampSpy(...args);
      return actual.stamp(...args);
    },
  };
});

vi.mock("@/components/ui/stamp", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui/stamp")>(
    "@/components/ui/stamp",
  );
  const ActualStamp = actual.Stamp;
  const TrackedStamp = (props: ComponentProps<typeof ActualStamp>) => {
    mockStampCalls.push({ text: props.text, seed: props.seed });
    return createElement(ActualStamp, props);
  };
  return {
    ...actual,
    Stamp: TrackedStamp,
  };
});

vi.mock("@/components/ui/checkbox", async () => {
  const actual = await vi.importActual<typeof import("@/components/ui/checkbox")>(
    "@/components/ui/checkbox",
  );
  const MockCheckbox = ({
    checked,
    onCheckedChange,
    disableInk,
    ...rest
  }: {
    checked?: boolean | "indeterminate";
    onCheckedChange?: (checked: boolean) => void;
    disableInk?: boolean;
    "data-testid"?: string;
    "aria-label"?: string;
  }) => {
    const testId = rest["data-testid"];
    if (testId) {
      mockRowRenderCounts[testId] = (mockRowRenderCounts[testId] ?? 0) + 1;
      if (onCheckedChange) {
        mockCheckboxHandlers.set(testId, onCheckedChange);
      }
    }
    return createElement("button", {
      type: "button",
      role: "checkbox",
      "aria-checked": checked === true ? "true" : "false",
      "data-ink-disabled": disableInk ? "true" : undefined,
      ...rest,
    });
  };
  return {
    ...actual,
    Checkbox: MockCheckbox,
  };
});

vi.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  PopoverAnchor: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
  PopoverTrigger: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
  PopoverContent: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
}));

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  DropdownMenuTrigger: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
  DropdownMenuContent: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
  DropdownMenuItem: ({
    children,
    onSelect,
    ...rest
  }: {
    children?: ReactNode;
    onSelect?: () => void;
    "data-testid"?: string;
    className?: string;
  }) =>
    createElement(
      "button",
      { type: "button", onClick: onSelect, ...rest },
      children,
    ),
  DropdownMenuSeparator: () => createElement("hr"),
}));

vi.mock("@/components/ui/collapsible", () => ({
  Collapsible: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  CollapsibleTrigger: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
  CollapsibleContent: ({ children }: { children?: ReactNode }) =>
    createElement("div", null, children),
}));

vi.mock("@/components/ui/table", () => ({
  Table: ({ children, ...props }: { children?: ReactNode }) =>
    createElement("table", props, children),
  TableHeader: ({ children, ...props }: { children?: ReactNode }) =>
    createElement("thead", props, children),
  TableBody: ({ children, ...props }: { children?: ReactNode }) =>
    createElement("tbody", props, children),
  TableRow: ({ children, ...props }: { children?: ReactNode }) =>
    createElement("tr", props, children),
  TableHead: ({ children, ...props }: { children?: ReactNode }) =>
    createElement("th", props, children),
  TableCell: ({ children, ...props }: { children?: ReactNode }) =>
    createElement("td", props, children),
}));

import { Badge } from "@/components/ui/badge";
import {
  RosterStudentRow,
  filterRosterStudents,
  toggleFilteredStudentSelectionIds,
} from "@/features/teacher/TeacherClassesView";

type EventListenerFn = (event: unknown) => void;

class MiniNode {
  nodeType: number;
  ownerDocument: MiniDocument;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];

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
  style: Record<string, string> = {};
  innerHTML = "";
  private listeners = new Map<string, Set<EventListenerFn>>();

  constructor(tag: string, ownerDocument: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, ownerDocument);
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
    this.namespaceURI = ns;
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

  setAttributeNS(_ns: string | null, name: string, value: string): void {
    this.setAttribute(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(type: string, fn: EventListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    this.listeners.get(type)?.delete(fn);
  }

  findAll(predicate: (el: MiniElement) => boolean): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniNode) => {
      if (node instanceof MiniElement) {
        if (predicate(node)) out.push(node);
      }
      for (const child of node.childNodes) walk(child);
    };
    walk(this);
    return out;
  }
}

class MiniDocument extends MiniNode {
  nodeName = "#document";
  defaultView: unknown = null;
  documentElement: MiniElement;
  head: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  private listeners = new Map<string, Set<EventListenerFn>>();

  constructor() {
    super(9, null as unknown as MiniDocument);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  addEventListener(type: string, fn: EventListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: EventListenerFn): void {
    this.listeners.get(type)?.delete(fn);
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

  getElementById(id: string): MiniElement | null {
    return this.documentElement.findAll((el) => el.getAttribute("id") === id)[0] ?? null;
  }

  querySelector(_selector: string): MiniElement | null {
    return null;
  }
}

function makeStudent(overrides: Partial<ClassStudentSummary> & { studentId: string }): ClassStudentSummary {
  return {
    studentId: overrides.studentId,
    displayName: overrides.displayName ?? `学生 ${overrides.studentId}`,
    displayNameEn: overrides.displayNameEn ?? `Student ${overrides.studentId}`,
    email: overrides.email ?? `${overrides.studentId}@school.edu`,
    studentNo: overrides.studentNo ?? "202601",
    parentBound: overrides.parentBound ?? false,
    linkedParents: overrides.linkedParents ?? [],
  };
}

const ROOT = process.cwd();

describe("TeacherClassesView 性能优化：记忆化学生行、延迟搜索、分组级 Stamp 复用与轻量手绘降级", () => {
  let prevDocument: unknown;
  let prevWindow: unknown;
  let prevElement: unknown;
  let prevHTMLElement: unknown;
  let prevSVGElement: unknown;
  let prevHTMLIFrameElement: unknown;
  let prevNode: unknown;
  let prevActEnv: unknown;
  let miniDoc: MiniDocument;
  let container: MiniElement;
  let root: Root | null = null;

  beforeEach(() => {
    mockStampCalls.length = 0;
    mockArtDrawMemoSpy.mockClear();
    mockArtDrawStampSpy.mockClear();
    mockCheckboxHandlers.clear();
    for (const key of Object.keys(mockRowRenderCounts)) {
      delete mockRowRenderCounts[key];
    }

    const g = globalThis as Record<string, unknown>;
    prevDocument = g.document;
    prevWindow = g.window;
    prevElement = g.Element;
    prevHTMLElement = g.HTMLElement;
    prevSVGElement = g.SVGElement;
    prevHTMLIFrameElement = g.HTMLIFrameElement;
    prevNode = g.Node;
    prevActEnv = g.IS_REACT_ACT_ENVIRONMENT;

    const MockHTMLIFrameElement = class {};
    miniDoc = new MiniDocument();
    const miniWin = {
      document: miniDoc,
      navigator: { userAgent: "vitest" },
      Node: MiniNode,
      Element: MiniElement,
      HTMLElement: MiniElement,
      SVGElement: MiniElement,
      HTMLIFrameElement: MockHTMLIFrameElement,
      addEventListener: () => {},
      removeEventListener: () => {},
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
      cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    };
    miniDoc.defaultView = miniWin;

    g.document = miniDoc;
    g.window = miniWin;
    g.Element = MiniElement;
    g.HTMLElement = MiniElement;
    g.SVGElement = MiniElement;
    g.HTMLIFrameElement = MockHTMLIFrameElement;
    g.Node = MiniNode;
    g.IS_REACT_ACT_ENVIRONMENT = true;

    container = miniDoc.createElement("div");
    miniDoc.body.appendChild(container);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    const g = globalThis as Record<string, unknown>;
    g.document = prevDocument;
    g.window = prevWindow;
    g.Element = prevElement;
    g.HTMLElement = prevHTMLElement;
    g.SVGElement = prevSVGElement;
    g.HTMLIFrameElement = prevHTMLIFrameElement;
    g.Node = prevNode;
    g.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  });

  it("Badge 与 Checkbox 传入 disableInk 时跳过手绘 SVG 宿主并提供轻量 CSS 降级", async () => {
    const badgeHtml = renderToStaticMarkup(
      createElement(
        Badge,
        {
          disableInk: true,
          variant: "outline",
          className: "border-emerald-700/40 bg-emerald-50 text-xs text-emerald-900",
        },
        "已绑定家长",
      ),
    );

    expect(badgeHtml).not.toContain("data-ink=");
    expect(badgeHtml).not.toContain("data-ink-host");
    expect(badgeHtml).toContain('data-ink-disabled="true"');
    expect(badgeHtml).toContain("rounded-full");
    expect(badgeHtml).toContain("border-emerald-700/40");

    const actualCheckboxModule = await vi.importActual<typeof import("@/components/ui/checkbox")>(
      "@/components/ui/checkbox",
    );
    const checkboxHtml = renderToStaticMarkup(
      createElement(actualCheckboxModule.Checkbox, {
        disableInk: true,
        checked: true,
        "aria-label": "勾选测试学生",
      }),
    );

    expect(checkboxHtml).not.toContain("data-ink=");
    expect(checkboxHtml).not.toContain("data-ink-host");
    expect(checkboxHtml).toContain('data-ink-disabled="true"');
    expect(checkboxHtml).toContain("border-line");
    expect(checkboxHtml).toContain("data-[state=checked]:before:content-[&#x27;✓&#x27;]");
  });

  it("勾选单行学生时仅重渲染该行，无关学生行不触发重渲染，且同分组多个学生复用同一分组级 Stamp 种子", () => {
    const students: ClassStudentSummary[] = [
      makeStudent({ studentId: "stu_1", displayName: "张小明", studentNo: "01" }),
      makeStudent({ studentId: "stu_2", displayName: "李华", studentNo: "02" }),
      makeStudent({ studentId: "stu_3", displayName: "王芳", studentNo: "03" }),
    ];
    const sharedGroups = ["冲刺提高组"];
    const emptyGroups: readonly string[] = [];

    function RosterHarness() {
      const [selectedIds, setSelectedIds] = useState<string[]>([]);
      const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

      const onToggleSelect = useCallback((studentId: string, checked: boolean) => {
        setSelectedIds((prev) =>
          checked
            ? prev.includes(studentId)
              ? prev
              : [...prev, studentId]
            : prev.filter((id) => id !== studentId),
        );
      }, []);
      const noopProfile = useCallback(() => {}, []);
      const noopMsg = useCallback(() => {}, []);
      const noopOpenReset = useCallback(() => {}, []);
      const noopCloseReset = useCallback(() => {}, []);
      const noopRemove = useCallback(() => {}, []);

      return createElement(
        "table",
        null,
        createElement(
          "tbody",
          null,
          students.map((stu, idx) =>
            createElement(RosterStudentRow, {
              key: stu.studentId,
              stu,
              rowIndex: idx,
              groups: stu.studentId === "stu_3" ? emptyGroups : sharedGroups,
              isSelected: selectedSet.has(stu.studentId),
              canMessageStudent: true,
              isResetOpen: false,
              resetPopoverState: null,
              onToggleSelect,
              onOpenProfile360: noopProfile,
              onMessageParent: noopMsg,
              onOpenResetPassword: noopOpenReset,
              onCloseResetPassword: noopCloseReset,
              onRequestRemoveStudent: noopRemove,
            }),
          ),
        ),
      );
    }

    root = createRoot(container as unknown as Element);
    act(() => {
      root?.render(createElement(RosterHarness));
    });

    expect(mockRowRenderCounts).toEqual({
      "roster-select-stu_1": 1,
      "roster-select-stu_2": 1,
      "roster-select-stu_3": 1,
    });

    // 分层分组列已由可读的 12px Badge 替代微型 Stamp，零 Stamp SVG 渲染开销
    expect(mockStampCalls).toHaveLength(0);
    expect(mockArtDrawStampSpy).toHaveBeenCalledTimes(0);
    const groupBadges = container.findAll(
      (el) => el.getAttribute("data-testid")?.startsWith("roster-group-badge-") ?? false,
    );
    expect(groupBadges).toHaveLength(2);
    expect(groupBadges[0].textContent).toBe("冲刺提高组");
    expect(groupBadges[1].textContent).toBe("冲刺提高组");

    // 勾选第 1 名学生：仅 stu_1 应重渲染，stu_2 与 stu_3 保持 1 次渲染不变
    const toggleStu1 = mockCheckboxHandlers.get("roster-select-stu_1");
    expect(toggleStu1).toBeDefined();
    act(() => {
      toggleStu1?.(true);
    });

    expect(mockRowRenderCounts).toEqual({
      "roster-select-stu_1": 2,
      "roster-select-stu_2": 1,
      "roster-select-stu_3": 1,
    });
    const rows = container.findAll((el) => el.tagName === "TR");
    expect(rows[0].getAttribute("data-state")).toBe("selected");
    expect(rows[1].getAttribute("data-state")).toBeNull();
    expect(rows[2].getAttribute("data-state")).toBeNull();
  });

  it("搜索过滤与全选/取消全选保持子集语义一致，不影响未筛选出的已选学生", () => {
    const students: ClassStudentSummary[] = [
      makeStudent({
        studentId: "stu_1",
        displayName: "张小明",
        email: "xiaoming@school.edu",
        studentNo: "202601",
      }),
      makeStudent({
        studentId: "stu_2",
        displayName: "张小红",
        email: "xiaohong@school.edu",
        studentNo: "202602",
      }),
      makeStudent({
        studentId: "stu_3",
        displayName: "李大壮",
        email: "dazhuang@school.edu",
        studentNo: "202603",
      }),
    ];

    // 按姓名、学号、邮箱大小写不敏感匹配
    expect(filterRosterStudents(students, "  张小 ").map((s) => s.studentId)).toEqual([
      "stu_1",
      "stu_2",
    ]);
    expect(filterRosterStudents(students, "202603").map((s) => s.studentId)).toEqual(["stu_3"]);
    expect(filterRosterStudents(students, "XIAOHONG@").map((s) => s.studentId)).toEqual(["stu_2"]);
    expect(filterRosterStudents(students, "").length).toBe(3);

    // 预先勾选了 stu_3（当前筛选不可见），对「张小」筛选子集执行全选 -> 保留 stu_3 并并入 stu_1、stu_2
    const filtered = filterRosterStudents(students, "张小");
    const afterSelectFiltered = toggleFilteredStudentSelectionIds(["stu_3"], filtered, true);
    expect(afterSelectFiltered).toEqual(["stu_3", "stu_1", "stu_2"]);

    // 取消全选当前筛选子集 -> 仅移除 stu_1、stu_2，仍保留隐藏的 stu_3
    const afterDeselectFiltered = toggleFilteredStudentSelectionIds(
      afterSelectFiltered,
      filtered,
      false,
    );
    expect(afterDeselectFiltered).toEqual(["stu_3"]);
  });

  it("TeacherClassesView 源码启用延迟搜索、Set 选中查找、calm 密度、disableInk 与完整测试标识", () => {
    const src = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherClassesView.tsx"),
      "utf8",
    );

    expect(src).toContain("useDeferredValue(searchQuery)");
    expect(src).toContain("const selectedStudentIdSet = useMemo(() => new Set(selectedStudentIds)");
    expect(src).toContain("selectedStudentIdSet.has(s.studentId)");
    expect(src).toContain("export const RosterStudentRow = memo(function RosterStudentRow(");
    expect(src).toContain("data-testid={`roster-group-badge-${stu.studentId}`}");
    expect(src).not.toContain('seed={`grp-${stu.studentId}-${g}`}');
    expect(src).toContain('data-density="calm"');

    // 保留全部既有 data-testid 与关键无障碍标签
    expect(src).toContain('data-testid="roster-select-all-checkbox"');
    expect(src).toContain("data-testid={`roster-select-${stu.studentId}`}");
    expect(src).toContain("data-testid={`roster-student-profile360-name-${stu.studentId}`}");
    expect(src).toContain("data-testid={`roster-parent-status-${stu.studentId}`}");
    expect(src).toContain("data-testid={`roster-contact-parent-${stu.studentId}`}");
    expect(src).toContain("data-testid={`roster-profile360-${stu.studentId}`}");
    expect(src).toContain("data-testid={`roster-reset-password-${stu.studentId}`}");
    expect(src).toContain("aria-label={`勾选学生 ${stu.displayName}`}");
    expect(src).toContain("aria-label={`更多教务操作 · ${stu.displayName}`}");
  });
});
