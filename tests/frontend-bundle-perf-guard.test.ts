import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  PENDING_JOIN_CODE_KEY,
  PENDING_LINK_CODE_KEY,
  resolveAuthDeepLinkLock,
} from "../src/client/lib/invite-codes";
import { isEditableShortcutTarget } from "../src/client/lib/shortcut-utils";
import { resolveBuildSourcemap, resolveManualChunk } from "../vite.config";

const rootDir = path.resolve(__dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(rootDir, relPath), "utf8");
}

describe("Wave 17-B Frontend Bundle Performance & Build OOM Guards", () => {
  it("routes clsx and lightweight UI class utilities into react-vendor instead of vendor-pdfjs", () => {
    expect(resolveManualChunk("/app/node_modules/clsx/dist/clsx.mjs")).toBe("react-vendor");
    expect(resolveManualChunk("/app/node_modules/tailwind-merge/dist/bundle-mjs.mjs")).toBe(
      "react-vendor",
    );
    expect(
      resolveManualChunk("/app/node_modules/class-variance-authority/dist/index.mjs"),
    ).toBe("react-vendor");

    expect(resolveManualChunk("/app/node_modules/pdfjs-dist/build/pdf.mjs")).toBe("vendor-pdfjs");
    expect(resolveManualChunk("/app/node_modules/react-pdf/dist/index.js")).toBe("vendor-pdfjs");
    expect(resolveManualChunk("/app/src/client/App.tsx")).toBeUndefined();
  });

  it("disables production sourcemaps by default and enables them only when VITE_BUILD_SOURCEMAP is set", () => {
    expect(resolveBuildSourcemap(undefined)).toBe(false);
    expect(resolveBuildSourcemap("")).toBe(false);
    expect(resolveBuildSourcemap("false")).toBe(false);
    expect(resolveBuildSourcemap("0")).toBe(false);
    expect(resolveBuildSourcemap("off")).toBe(false);
    expect(resolveBuildSourcemap("hidden")).toBe("hidden");
    expect(resolveBuildSourcemap("HIDDEN")).toBe("hidden");
    expect(resolveBuildSourcemap("inline")).toBe("inline");
    expect(resolveBuildSourcemap("true")).toBe(true);
    expect(resolveBuildSourcemap("1")).toBe(true);
  });

  it("keeps App.tsx entry free of static roster-import, AppShell, and GlobalAgentProvider imports", () => {
    const appSrc = readRepoFile("src/client/App.tsx");

    expect(appSrc).not.toMatch(/from\s+["']\.\/lib\/roster-import["']/);
    expect(appSrc).toContain('from "./lib/invite-codes"');
    expect(appSrc).not.toMatch(/^import\s+.*AppShell.*from/m);
    expect(appSrc).not.toMatch(/^import\s+.*GlobalAgentProvider.*from/m);
    expect(appSrc).toContain("LazyAppShell");
    expect(appSrc).toContain("LazyGlobalAgentProvider");
    expect(appSrc).toContain("preloadAuthenticatedShellChunks");
  });

  it("lazily loads ShortcutHelpModal and CommandCenterDialog only when opened in AppShell", () => {
    const shellSrc = readRepoFile("src/client/components/AppShell.tsx");

    expect(shellSrc).not.toMatch(/^import\s+.*ShortcutHelpModal.*from/m);
    expect(shellSrc).not.toMatch(/^import\s+.*CommandCenterDialog.*from/m);
    expect(shellSrc).toContain('from "../lib/shortcut-utils"');
    expect(shellSrc).toContain("LazyShortcutHelpModal");
    expect(shellSrc).toContain("LazyCommandCenterDialog");
    expect(shellSrc).toMatch(/\{commandCenterOpen\s*&&\s*\([\s\S]*?<LazyCommandCenterDialog/);
    expect(shellSrc).toMatch(/\{shortcutHelpOpen\s*&&\s*\([\s\S]*?<LazyShortcutHelpModal/);
    expect(isEditableShortcutTarget({ tagName: "INPUT" } as unknown as EventTarget)).toBe(true);
    expect(isEditableShortcutTarget({ tagName: "DIV" } as unknown as EventTarget)).toBe(false);
  });

  it("decouples invite-codes from roster-import and dynamically imports roster-import in TeacherWorkspace", async () => {
    const authSrc = readRepoFile("src/client/components/AuthScreen.tsx");
    const parentLinkSrc = readRepoFile("src/client/components/parent/ParentLinkChildCard.tsx");
    const teacherSrc = readRepoFile("src/client/views/TeacherWorkspace.tsx");

    expect(authSrc).not.toMatch(/from\s+["']\.\.\/lib\/roster-import["']/);
    expect(parentLinkSrc).not.toMatch(/from\s+["']\.\.\/\.\.\/lib\/roster-import["']/);
    expect(teacherSrc).not.toMatch(
      /import\s*\{[^}]*\b(parseXlsxRosterBuffer|parseCsvRosterText)\b[^}]*\}\s*from\s*["']\.\.\/lib\/roster-import["']/,
    );
    expect(teacherSrc).toContain('await import("../lib/roster-import")');

    // Verify lightweight invite-codes helpers work independently
    expect(PENDING_JOIN_CODE_KEY).toBe("triedu:pendingJoinCode");
    expect(PENDING_LINK_CODE_KEY).toBe("triedu:pendingLinkCode");
    expect(resolveAuthDeepLinkLock("JOIN123", null).lockedRole).toBe("student");

    // Verify dynamic import of roster-import parses CSV & XLSX cleanly
    const rosterMod = await import("../src/client/lib/roster-import");
    const csvRes = rosterMod.parseCsvRosterText("姓名,邮箱\n李明,liming@school.edu");
    expect(csvRes.items).toHaveLength(1);
    expect(csvRes.items[0].email).toBe("liming@school.edu");

    const xlsxBuf = zipSync({
      "xl/sharedStrings.xml": strToU8(
        `<sst><si><t>姓名</t></si><si><t>邮箱</t></si><si><t>王芳</t></si><si><t>wangfang@school.edu</t></si></sst>`,
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" t="s"><v>3</v></c></row></sheetData></worksheet>`,
      ),
    });
    const xlsxRes = rosterMod.parseXlsxRosterBuffer(xlsxBuf);
    expect(xlsxRes.items).toHaveLength(1);
    expect(xlsxRes.items[0].email).toBe("wangfang@school.edu");
  });

  it("verifies built dist/client entry bundle has zero vendor-pdfjs leakage and stays under 120 KB gzip", () => {
    const indexHtmlPath = path.join(rootDir, "dist/client/index.html");
    if (!fs.existsSync(indexHtmlPath)) {
      return;
    }

    const html = fs.readFileSync(indexHtmlPath, "utf8");
    expect(html).not.toContain("vendor-pdfjs");

    const entryMatch = html.match(/src="\/assets\/(index-[^"]+\.js)"/);
    expect(entryMatch).not.toBeNull();
    const entryPath = path.join(rootDir, "dist/client/assets", entryMatch![1]);
    const entryBuf = fs.readFileSync(entryPath);
    const entryCode = entryBuf.toString("utf8");

    expect(entryCode).not.toContain("vendor-pdfjs");
    const gzipKb = zlib.gzipSync(entryBuf).length / 1024;
    expect(gzipKb).toBeLessThan(120);
  });
});
