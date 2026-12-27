import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..");

function readClientFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

function walkTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsxFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".tsx")) {
      results.push(fullPath);
    }
  }
  return results;
}

const RAW_LOOSELEAF_CLASS_RE =
  /(?:^|[\s"'`])ll-(?:paper(?:-pad|-ruled|-graph|-note)?|index-card|sticky|stamp|folder-tab)(?:$|[\s"'`])/;

const REAL_LOOSELEAF_IMPORT_RE = /from\s+["'][^"']*looseleaf["']/;
const REAL_LOOSELEAF_JSX_RE =
  /<(?:Paper|IndexCard|StickyNote|Stamp|Seal|FolderTab|DividerRule|Callout|Quote|Bubble)\b/;

describe("Phase 4 — Parent Workspace, Global Shell, Embedded AI & Site-Wide Looseleaf Audit", () => {
  const parentWorkspaceFiles = [
    "src/client/views/ParentWorkspace.tsx",
    "src/client/components/parent/ParentOverviewTimelinePanel.tsx",
    "src/client/components/parent/ParentWeeklyReportPanel.tsx",
    "src/client/components/parent/ParentTimetableNoticesPanel.tsx",
    "src/client/components/parent/ParentMessagingPanel.tsx",
    "src/client/components/parent/ClassroomHighlightsCard.tsx",
    "src/client/components/parent/ParentLinkChildCard.tsx",
    "src/client/components/parent/ParentUnlinkedGuard.tsx",
  ];

  const shellAndAiFiles = [
    "src/client/components/AppShell.tsx",
    "src/client/components/parent/ParentWorkbenchShell.tsx",
    "src/client/components/WorkspaceModulesDrawer.tsx",
    "src/client/components/CommandCenterDialog.tsx",
    "src/client/components/agent/InlineContextualAgentBar.tsx",
    "src/client/components/agent/InlineContextualAgentExpandedThread.tsx",
    "src/client/components/chat/AIThreadSurface.tsx",
    "src/client/components/agent/AgentExecutionTrace.tsx",
    "src/client/components/agent/AgentHitlActionCard.tsx",
    "src/client/components/agent/AgentResultCardView.tsx",
    "src/client/components/agent/elements/AgentReasoningBlock.tsx",
    "src/client/components/agent/elements/AgentSourcesBar.tsx",
    "src/client/components/agent/elements/AgentToolCallCard.tsx",
    "src/client/components/agent/cards/CompanionOverviewCard.tsx",
    "src/client/components/agent/cards/BehaviorPraiseCard.tsx",
  ];

  it("Parent Workspace views and panels render real Looseleaf components without raw ll-* utility classes", () => {
    for (const file of parentWorkspaceFiles) {
      const content = readClientFile(file);
      expect(content, `${file} should import from looseleaf`).toMatch(REAL_LOOSELEAF_IMPORT_RE);
      expect(content, `${file} should render real Looseleaf JSX primitives`).toMatch(
        REAL_LOOSELEAF_JSX_RE,
      );
      expect(content, `${file} should not use raw ll-paper/ll-stamp/ll-folder-tab classes`).not.toMatch(
        RAW_LOOSELEAF_CLASS_RE,
      );
    }
  });

  it("Global Shell, Drawers, and Embedded AI / GenUI surfaces render real Looseleaf components without raw ll-* classes", () => {
    for (const file of shellAndAiFiles) {
      const content = readClientFile(file);
      expect(content, `${file} should import from looseleaf`).toMatch(REAL_LOOSELEAF_IMPORT_RE);
      expect(content, `${file} should render real Looseleaf JSX primitives`).toMatch(
        REAL_LOOSELEAF_JSX_RE,
      );
      expect(content, `${file} should not use raw ll-paper/ll-stamp/ll-folder-tab classes`).not.toMatch(
        RAW_LOOSELEAF_CLASS_RE,
      );
    }
  });

  it("preserves PR #260, #261, and #263 functional contracts", () => {
    // PR #260: InlineContextualAgentBar stays lightweight when collapsed
    const inlineBar = readClientFile("src/client/components/agent/InlineContextualAgentBar.tsx");
    expect(inlineBar).not.toContain("@assistant-ui/react");
    expect(inlineBar).not.toContain("AIThreadSurface");
    expect(inlineBar).not.toContain("useOptionalGlobalAgentStream");
    expect(inlineBar).toContain("lazy(loadExpandedThread)");

    // PR #261: ParentTimetableNoticesPanel keeps useWorkspaceDraftConsumer for attendance
    const timetablePanel = readClientFile(
      "src/client/components/parent/ParentTimetableNoticesPanel.tsx",
    );
    expect(timetablePanel).toContain("useWorkspaceDraftConsumer");
    expect(timetablePanel).toContain('targetTab: "attendance"');
    expect(timetablePanel).toContain("leave_request");
    expect(timetablePanel).toContain("announcement_ack");

    // PR #263: ParentWorkspace keeps parent-textbooks-disabled-guard using real <Paper>
    const parentWs = readClientFile("src/client/views/ParentWorkspace.tsx");
    expect(parentWs).toContain('data-testid="parent-textbooks-disabled-guard"');
    expect(parentWs).not.toContain("ll-paper-pad");
  });

  it("enforces site-wide zero-omission cleanup (no slate-*, no transition-all, no hardcoded rose danger, no non-PDF bg-white)", () => {
    const allTsx = walkTsxFiles(resolve(ROOT, "src/client"));
    expect(allTsx.length).toBeGreaterThan(20);

    for (const absPath of allTsx) {
      const relPath = absPath.slice(ROOT.length + 1);
      const content = readFileSync(absPath, "utf8");

      expect(content, `${relPath} must not contain legacy slate-* classes`).not.toMatch(
        /\bslate-\d{2,3}\b/,
      );
      expect(content, `${relPath} must not contain transition-all`).not.toContain("transition-all");

      if (!relPath.endsWith("PdfAnnotatorViewer.tsx")) {
        expect(content, `${relPath} must not contain hardcoded bg-white`).not.toMatch(
          /\bbg-white\b/,
        );
      }
    }

    const confirmDialog = readClientFile("src/client/components/ui/ConfirmDialog.tsx");
    expect(confirmDialog).not.toContain("bg-rose-700");
    expect(confirmDialog).not.toContain("bg-rose-800");
    expect(confirmDialog).toContain("DividerRule");

    const photoModal = readClientFile("src/client/components/ui/PhotoCaptureModal.tsx");
    expect(photoModal).not.toContain("bg-slate-950");
  });
});
