import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { copyTextToClipboard } from "../src/client/components/parent/ParentWeeklyReportPanel";

describe("ParentWeeklyReportPanel modern clipboard & rich content rendering", () => {
  it("copies text via modern navigator.clipboard.writeText", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const ok = await copyTextToClipboard("周报摘要", { writeText });
    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledWith("周报摘要");
  });

  it("returns false cleanly when clipboard rejects or is unavailable", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("permission denied"));
    expect(await copyTextToClipboard("周报摘要", { writeText })).toBe(false);
    expect(await copyTextToClipboard("周报摘要", null)).toBe(false);
  });

  it("removes deprecated document.execCommand and uses RichContentRenderer with fallback notice", () => {
    const src = readFileSync(
      resolve(process.cwd(), "src/client/components/parent/ParentWeeklyReportPanel.tsx"),
      "utf8",
    );
    expect(src).not.toContain("execCommand");
    expect(src).toContain("RichContentRenderer");
    expect(src).toContain('data-testid="parent-weekly-report-fallback-note"');
    expect(src).toContain("activeReport.usedFallback");
  });
});
