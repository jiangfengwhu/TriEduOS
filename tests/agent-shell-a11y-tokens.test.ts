import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const AGENT_COMPONENTS_DIR = path.resolve(process.cwd(), "src/client/components/agent");

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe("Agent Shell Dark-Mode Tokens, Reduced Motion & Accessibility Guards", () => {
  const files = collectTsFiles(AGENT_COMPONENTS_DIR);

  it("has zero hardcoded light-mode Tailwind palette classes under src/client/components/agent/", () => {
    const forbiddenPattern =
      /\b(?:bg-(?:emerald|indigo|amber|sky|blue|rose|red|slate|gray|zinc|stone|neutral)-(?:50|100|200)(?:\/\d+)?|border-(?:emerald|indigo|amber|sky|blue|rose|red|slate|gray|zinc|stone|neutral)-(?:100|200|300)(?:\/\d+)?|text-(?:emerald|indigo|amber|sky|blue|rose|red)-(?:600|700|800))\b/g;

    const violations: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      const matches = content.match(forbiddenPattern);
      if (matches && matches.length > 0) {
        violations.push(`${path.relative(process.cwd(), file)}: ${matches.join(", ")}`);
      }
    }

    expect(violations).toEqual([]);
  });

  it("pairs every animate-spin usage under src/client/components/agent/ with motion-reduce:animate-none", () => {
    const violations: string[] = [];
    for (const file of files) {
      const lines = fs.readFileSync(file, "utf8").split("\n");
      lines.forEach((line, idx) => {
        if (line.includes("animate-spin") && !line.includes("motion-reduce:animate-none")) {
          violations.push(`${path.relative(process.cwd(), file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }

    expect(violations).toEqual([]);
  });

  it("fixes GlobalAgentFloatingTrigger running badge contrast on AI Tutor page", () => {
    const triggerSrc = fs.readFileSync(
      path.join(AGENT_COMPONENTS_DIR, "GlobalAgentFloatingTrigger.tsx"),
      "utf8",
    );
    expect(triggerSrc).not.toContain('bg-white/20 px-1.5 py-0.5 text-[10px] font-bold text-white');
    expect(triggerSrc).toContain('bg-[var(--role-primary)] text-[var(--role-primary-ink)]');
  });

  it("enforces GlobalAgentDrawer a11y contracts (dynamic aria-modal, tablist, alerts, subtitle wrap)", () => {
    const drawerSrc = fs.readFileSync(
      path.join(AGENT_COMPONENTS_DIR, "GlobalAgentDrawer.tsx"),
      "utf8",
    );
    expect(drawerSrc).toContain('window.matchMedia("(max-width: 1023px)")');
    expect(drawerSrc).toContain("aria-modal={isMobileViewport}");
    expect(drawerSrc).not.toContain('aria-modal="false"');
    expect(drawerSrc).toContain('role="tablist"');
    expect(drawerSrc).toContain('role="tab"');
    expect(drawerSrc).toContain('role="alert"');
    expect(drawerSrc).toContain('aria-controls="agent-sessions-menu"');
    expect(drawerSrc).not.toMatch(/line-clamp-1[^>]*>\s*\{drawerSubtitle\}/);
  });

  it("removes duplicate aria-live region from AgentResultCardView", () => {
    const cardViewSrc = fs.readFileSync(
      path.join(AGENT_COMPONENTS_DIR, "AgentResultCardView.tsx"),
      "utf8",
    );
    expect(cardViewSrc).toContain('data-testid="agent-result-cards-live-status"');
    expect(cardViewSrc).not.toContain('aria-live="polite"');
  });

  it("adds aria-expanded and aria-controls to AgentExecutionTrace and AgentContextCapsule", () => {
    const traceSrc = fs.readFileSync(
      path.join(AGENT_COMPONENTS_DIR, "AgentExecutionTrace.tsx"),
      "utf8",
    );
    const capsuleSrc = fs.readFileSync(
      path.join(AGENT_COMPONENTS_DIR, "AgentContextCapsule.tsx"),
      "utf8",
    );
    expect(traceSrc).toContain("aria-expanded={expanded}");
    expect(traceSrc).toContain("aria-controls={stepsListId}");
    expect(capsuleSrc).toContain("aria-expanded={expanded}");
    expect(capsuleSrc).toContain("aria-controls={contentId}");
  });
});
