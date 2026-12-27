import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "../src/client/components/ui/Button";
import { Dialog } from "../src/client/components/ui/Dialog";
import { Input } from "../src/client/components/ui/Input";
import { Popover, PopoverContent, PopoverTrigger } from "../src/client/components/ui/Popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../src/client/components/ui/Select";
import { Sheet, MOBILE_SHEET_BREAKPOINT_PX } from "../src/client/components/ui/Sheet";
import { Switch } from "../src/client/components/ui/Switch";
import { SegmentedControl, Tabs, TabsContent, TabsList, TabsTrigger } from "../src/client/components/ui/Tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../src/client/components/ui/Tooltip";
import {
  convertTutorExternalMessage,
  type TutorExternalMessage,
} from "../src/client/components/student/useTutorExternalStoreRuntime";

const ROOT = process.cwd();

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(ROOT, relPath), "utf8");
}

function listClientSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listClientSourceFiles(fullPath));
    } else if (/\.(ts|tsx|css)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe("Phase 1: Radix + Vaul UI Primitives", () => {
  it("renders Dialog open/closed states cleanly in SSR with ARIA semantics", () => {
    const closedHtml = renderToStaticMarkup(
      createElement(Dialog, {
        open: false,
        onClose: () => {},
        ariaLabel: "Closed Modal",
        children: createElement("div", null, "Hidden"),
      }),
    );
    expect(closedHtml).toBe("");

    const openHtml = renderToStaticMarkup(
      createElement(Dialog, {
        open: true,
        onClose: () => {},
        ariaLabel: "Test Modal",
        dataTestId: "radix-test-dialog",
        children: createElement("div", null, "Modal Body"),
      }),
    );
    expect(openHtml).toContain('role="dialog"');
    expect(openHtml).toContain('aria-modal="true"');
    expect(openHtml).toContain('aria-label="Test Modal"');
    expect(openHtml).toContain('data-testid="radix-test-dialog"');
    expect(openHtml).toContain("Modal Body");
  });

  it("renders Sheet open/closed states cleanly and configures Vaul mobile bottom-sheet no-drag protection", () => {
    expect(MOBILE_SHEET_BREAKPOINT_PX).toBe(768);

    const closedHtml = renderToStaticMarkup(
      createElement(Sheet, {
        open: false,
        onClose: () => {},
        ariaLabel: "Closed Sheet",
        children: createElement("div", null, "Hidden"),
      }),
    );
    expect(closedHtml).toBe("");

    const openHtml = renderToStaticMarkup(
      createElement(Sheet, {
        open: true,
        onClose: () => {},
        ariaLabel: "Test Sheet",
        "data-testid": "radix-test-sheet",
        children: createElement("div", null, "Sheet Body"),
      }),
    );
    expect(openHtml).toContain('role="dialog"');
    expect(openHtml).toContain('aria-modal="true"');
    expect(openHtml).toContain('data-testid="radix-test-sheet"');
    expect(openHtml).toContain("Sheet Body");

    const sheetSrc = readSrc("src/client/components/ui/Sheet.tsx");
    expect(sheetSrc).toContain('from "vaul"');
    expect(sheetSrc).toContain("handleOnly");
    expect(sheetSrc).toContain("data-vaul-no-drag");
  });

  it("renders Radix Tabs, SegmentedControl, Switch, Select, Popover, Tooltip, and enhanced Button/Input", () => {
    const tabsHtml = renderToStaticMarkup(
      createElement(
        Tabs,
        { defaultValue: "a" },
        createElement(
          TabsList,
          null,
          createElement(TabsTrigger, { value: "a" }, "Tab A"),
          createElement(TabsTrigger, { value: "b" }, "Tab B"),
        ),
        createElement(TabsContent, { value: "a" }, "Panel A"),
      ),
    );
    expect(tabsHtml).toContain('role="tablist"');
    expect(tabsHtml).toContain("Tab A");
    expect(tabsHtml).toContain("Panel A");

    const segHtml = renderToStaticMarkup(
      createElement(SegmentedControl, {
        value: "student",
        onValueChange: () => {},
        ariaLabel: "Role",
        options: [
          { value: "student", label: "学生" },
          { value: "teacher", label: "教师" },
        ],
      }),
    );
    expect(segHtml).toContain('role="radiogroup"');
    expect(segHtml).toContain('role="radio"');
    expect(segHtml).toContain('aria-checked="true"');

    const switchHtml = renderToStaticMarkup(
      createElement(Switch, { checked: true, onCheckedChange: () => {}, "aria-label": "Dark Mode" }),
    );
    expect(switchHtml).toContain('role="switch"');
    expect(switchHtml).toContain('aria-checked="true"');

    const selectHtml = renderToStaticMarkup(
      createElement(
        Select,
        { value: "math", onValueChange: () => {} },
        createElement(
          SelectTrigger,
          { "aria-label": "Subject" },
          createElement(SelectValue, { placeholder: "选择学科" }),
        ),
        createElement(SelectContent, null, createElement(SelectItem, { value: "math" }, "数学")),
      ),
    );
    expect(selectHtml).toContain('role="combobox"');

    const popoverHtml = renderToStaticMarkup(
      createElement(
        Popover,
        null,
        createElement(PopoverTrigger, { asChild: true }, createElement("button", { type: "button" }, "Open")),
        createElement(PopoverContent, null, "Popover Body"),
      ),
    );
    expect(popoverHtml).toContain("Open");

    const tooltipHtml = renderToStaticMarkup(
      createElement(
        TooltipProvider,
        null,
        createElement(
          Tooltip,
          null,
          createElement(TooltipTrigger, { asChild: true }, createElement("button", { type: "button" }, "Hint")),
          createElement(TooltipContent, null, "Tooltip Text"),
        ),
      ),
    );
    expect(tooltipHtml).toContain("Hint");

    const btnHtml = renderToStaticMarkup(
      createElement(Button, { variant: "soft", size: "xs" }, "Compact Action"),
    );
    expect(btnHtml).toContain("Compact Action");
    expect(btnHtml).toContain("h-7");

    const inputHtml = renderToStaticMarkup(
      createElement(Input, {
        "aria-label": "姓名",
        inputSize: "sm",
        errorMessage: "不能为空",
        value: "",
        onChange: () => {},
      }),
    );
    expect(inputHtml).toContain('aria-invalid="true"');
    expect(inputHtml).toContain("不能为空");
  });
});

describe("Phase 1: Overlay Migration, Motion Guardrails & Sonner FSRS Undo", () => {
  it("eliminates transition-all anti-patterns across src/client/", () => {
    const clientFiles = listClientSourceFiles(path.resolve(ROOT, "src/client"));
    const offenders: string[] = [];
    for (const file of clientFiles) {
      const content = fs.readFileSync(file, "utf8");
      if (/\btransition-all\b/.test(content)) {
        offenders.push(path.relative(ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("migrates legacy modals and drawers to unified ui/Dialog and ui/Sheet without hand-written fixed inset-0", () => {
    const dialogConsumers = [
      "src/client/components/teacher/CommentBankModal.tsx",
      "src/client/components/teacher/QuestionBankPickerModal.tsx",
      "src/client/components/teacher/QuestionAnalyticsModal.tsx",
      "src/client/components/teacher/AnnouncementsPanel.tsx",
      "src/client/components/ui/PhotoCaptureModal.tsx",
      "src/client/components/messaging/ImageLightbox.tsx",
      "src/client/components/ui/MessageImageAttachments.tsx",
      "src/client/components/student/MistakeNotebookPanel.tsx",
    ];
    for (const relPath of dialogConsumers) {
      const src = readSrc(relPath);
      expect(src, `${relPath} should use <Dialog`).toContain("<Dialog");
      expect(src, `${relPath} should not contain hand-written fixed inset-0`).not.toContain("fixed inset-0");
    }

    const sheetConsumers = [
      "src/client/components/teacher/StudyGroupsDrawer.tsx",
      "src/client/components/teacher/ClassroomToolkitDrawer.tsx",
      "src/client/components/teacher/StudentProfile360Drawer.tsx",
      "src/client/components/stem/StemWorkbenchDrawer.tsx",
      "src/client/components/teacher/AdminErrorDiagnosticsPanel.tsx",
      "src/client/components/teacher/LessonPrepStudio.tsx",
    ];
    for (const relPath of sheetConsumers) {
      const src = readSrc(relPath);
      expect(src, `${relPath} should use <Sheet`).toContain("<Sheet");
    }
  });

  it("wires MistakeNotebookPanel FSRS undo through global Sonner with mobile offset and Ctrl+Z protection", () => {
    const mistakeSrc = readSrc("src/client/components/student/MistakeNotebookPanel.tsx");
    expect(mistakeSrc).toContain('from "sonner"');
    expect(mistakeSrc).toContain("mistake-fsrs-undo");
    expect(mistakeSrc).toContain("undoingReviewRef");
    expect(mistakeSrc).toContain("toast.dismiss");
    expect(mistakeSrc).not.toContain("fixed bottom-5");

    const toasterSrc = readSrc("src/client/components/ui/SonnerToaster.tsx");
    expect(toasterSrc).toContain("mobileOffset");
    expect(toasterSrc).toContain("bottom: 88");
  });

  it("defines Radix & Vaul reduced-motion and print-safe CSS rules in index.css", () => {
    const css = readSrc("src/client/index.css");
    expect(css).toContain(".k12-radix-backdrop");
    expect(css).toContain(".k12-radix-modal");
    expect(css).toContain(".k12-radix-drawer-right");
    expect(css).toContain(".k12-radix-drawer-left");
    expect(css).toContain(".k12-radix-popover");
    expect(css).toContain("[vaul-drawer]");
    expect(css).toContain("[vaul-overlay]");
  });
});

describe("Phase 1: Shared @assistant-ui/react AIThreadSurface", () => {
  it("converts TutorExternalMessage items into ExternalStore ThreadMessageLike payloads accurately", () => {
    const userMsg: TutorExternalMessage = {
      id: "tm-1",
      sessionId: "sess-1",
      role: "user",
      content: "为什么三角形内角和是 180 度？",
      hintLevel: 0,
      aiProvider: null,
      aiModel: null,
      createdAt: "2026-04-01T10:00:00.000Z",
      attachments: [
        {
          dataUrl: "data:image/png;base64,iVBORw0KGgo=",
          mimeType: "image/png",
          name: "triangle.png",
        },
      ],
    };
    const convertedUser = convertTutorExternalMessage(userMsg);
    expect(convertedUser.id).toBe("tm-1");
    expect(convertedUser.role).toBe("user");
    expect(convertedUser.content).toEqual([
      { type: "image", image: "data:image/png;base64,iVBORw0KGgo=" },
      { type: "text", text: "为什么三角形内角和是 180 度？" },
    ]);

    const assistantMsg: TutorExternalMessage = {
      id: "tm-2",
      sessionId: "sess-1",
      role: "assistant",
      content: "试着过三角形的一个顶点作对边的平行线，观察内错角。",
      hintLevel: 1,
      aiProvider: "openai",
      aiModel: "gpt-4o-mini",
      streaming: true,
      createdAt: "2026-04-01T10:00:05.000Z",
    };
    const convertedAssistant = convertTutorExternalMessage(assistantMsg);
    expect(convertedAssistant.id).toBe("tm-2");
    expect(convertedAssistant.role).toBe("assistant");
    expect(convertedAssistant.status).toEqual({ type: "running" });
  });

  it("wires AIThreadSurface into InlineContextualAgentBar and SocraticTutorPanel without restoring GlobalAgentDrawer", () => {
    const threadSrc = readSrc("src/client/components/chat/AIThreadSurface.tsx");
    expect(threadSrc).toContain('from "@assistant-ui/react"');
    expect(threadSrc).toContain("AssistantRuntimeProvider");
    expect(threadSrc).toContain("ThreadPrimitive.Root");
    expect(threadSrc).toContain("ThreadPrimitive.Viewport");
    expect(threadSrc).toContain("ThreadPrimitive.Messages");
    expect(threadSrc).toContain("MessagePrimitive.Root");
    expect(threadSrc).toContain("ComposerPrimitive.Root");

    const inlineBarSrc = readSrc("src/client/components/agent/InlineContextualAgentBar.tsx");
    expect(inlineBarSrc).toContain('import("./InlineContextualAgentExpandedThread")');
    expect(inlineBarSrc).not.toContain("@assistant-ui");
    expect(inlineBarSrc).not.toContain("AIThreadSurface");
    expect(inlineBarSrc).not.toContain("useAgentExternalStoreRuntime");
    expect(inlineBarSrc).not.toContain("useOptionalGlobalAgentStream");
    expect(inlineBarSrc).not.toContain("AgentHitlActionCard");
    expect(inlineBarSrc).not.toContain("AgentResultCardView");
    expect(inlineBarSrc).not.toContain("AgentExecutionTrace");
    expect(inlineBarSrc).not.toContain("RichContentRenderer");

    const expandedThreadSrc = readSrc(
      "src/client/components/agent/InlineContextualAgentExpandedThread.tsx",
    );
    expect(expandedThreadSrc).toContain("useAgentExternalStoreRuntime");
    expect(expandedThreadSrc).toContain("AIThreadSurface");
    expect(expandedThreadSrc).toContain("useOptionalGlobalAgentStream");

    const tutorSrc = readSrc("src/client/components/student/SocraticTutorPanel.tsx");
    expect(tutorSrc).toContain("useTutorExternalStoreRuntime");
    expect(tutorSrc).toContain("AIThreadSurface");

    // Architectural constraint: never re-mount GlobalAgentDrawer / GlobalAgentDock in workspace shells
    const appShellSrc = readSrc("src/client/components/AppShell.tsx");
    const parentShellSrc = readSrc("src/client/components/parent/ParentWorkbenchShell.tsx");
    expect(appShellSrc).not.toContain("GlobalAgentDrawer");
    expect(appShellSrc).not.toContain("GlobalAgentDock");
    expect(parentShellSrc).not.toContain("GlobalAgentDrawer");
    expect(parentShellSrc).not.toContain("GlobalAgentDock");
  });
});
