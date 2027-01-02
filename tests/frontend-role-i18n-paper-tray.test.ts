import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  I18nProvider,
  getCurrentDictionary,
  getCurrentLocale,
  getLoadedNamespaceDictionary,
  preloadI18nNamespace,
  setActiveI18nState,
} from "../src/client/i18n/context";
import { ThemeProvider } from "../src/client/theme/context";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";
import authZh from "../src/client/i18n/namespaces/auth/zh-CN";
import authEn from "../src/client/i18n/namespaces/auth/en";
import parentZh from "../src/client/i18n/namespaces/parent/zh-CN";
import parentEn from "../src/client/i18n/namespaces/parent/en";
import studentZh from "../src/client/i18n/namespaces/student/zh-CN";
import studentEn from "../src/client/i18n/namespaces/student/en";
import teacherZh from "../src/client/i18n/namespaces/teacher/zh-CN";
import teacherEn from "../src/client/i18n/namespaces/teacher/en";
import { AuthScreen } from "../src/client/features/auth/AuthScreen";

const CLIENT_ROOT = resolve(process.cwd(), "src/client");
const CJK_REGEX = /[\u4e00-\u9fff]/;

function readClient(relPath: string): string {
  return readFileSync(resolve(CLIENT_ROOT, relPath), "utf8");
}

function collectClientSourceText(dir: string, excludedDir: string): string {
  const chunks: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    const st = statSync(fullPath);
    if (st.isDirectory()) {
      if (fullPath === excludedDir) continue;
      chunks.push(collectClientSourceText(fullPath, excludedDir));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      chunks.push(readFileSync(fullPath, "utf8"));
    }
  }
  return chunks.join("\n");
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe("Role-Based Lazy i18n Architecture & Desk Paper Tray Norm", () => {
  afterEach(() => {
    setActiveI18nState("zh-CN", zhCN);
  });

  describe("1. Layered Role-Based Lazy-Loaded i18n Architecture", () => {
    it("context.tsx does not statically import any role namespaces and preserves singleton getters", () => {
      const ctxSrc = readClient("i18n/context.tsx");
      expect(ctxSrc).not.toMatch(/^import\s+.*from\s+["']\.\/namespaces\//m);
      expect(ctxSrc).toContain('import("./namespaces/auth/en")');
      expect(ctxSrc).toContain('import("./namespaces/teacher/en")');
      expect(ctxSrc).toContain('import("./namespaces/student/en")');
      expect(ctxSrc).toContain('import("./namespaces/parent/en")');
      expect(ctxSrc).toContain("export function useI18nNamespace");
      expect(ctxSrc).toContain("export async function preloadI18nNamespace");

      setActiveI18nState("en", en);
      expect(getCurrentLocale()).toBe("en");
      expect(getCurrentDictionary()).toBe(en);
    });

    it("preloadI18nNamespace dynamically loads and caches each role namespace for both locales", async () => {
      await preloadI18nNamespace("auth", "en");
      const loadedAuthEn = getLoadedNamespaceDictionary("auth", "en");
      expect(loadedAuthEn).toEqual(authEn);
      await preloadI18nNamespace("auth", "en");
      expect(getLoadedNamespaceDictionary("auth", "en")).toBe(loadedAuthEn);

      await preloadI18nNamespace("teacher", "zh-CN");
      expect(getLoadedNamespaceDictionary("teacher", "zh-CN")).toEqual(teacherZh);
    });

    it("all 4 role namespaces have 100% key parity between zh-CN and en and zero CJK in en", () => {
      const pairs: Array<[string, Record<string, string>, Record<string, string>]> = [
        ["auth", authZh, authEn],
        ["parent", parentZh, parentEn],
        ["student", studentZh, studentEn],
        ["teacher", teacherZh, teacherEn],
      ];
      // Explicit language-switcher option labels intentionally display the native Chinese name
      const allowedNativeLabels = new Set(["localeMenuLabel", "localeZhLabel"]);

      for (const [name, zhDict, enDict] of pairs) {
        const zhKeys = Object.keys(zhDict).sort();
        const enKeys = Object.keys(enDict).sort();
        expect(enKeys, `${name} namespace key parity`).toEqual(zhKeys);

        for (const [k, v] of Object.entries(enDict)) {
          if (name === "auth" && allowedNativeLabels.has(k)) continue;
          expect(CJK_REGEX.test(v), `${name}/en.ts key "${k}" contains CJK: ${v}`).toBe(false);
        }
      }
    });

    it("all 4 role namespaces contain zero unreferenced dead keys in src/client", () => {
      const namespacesDir = resolve(CLIENT_ROOT, "i18n/namespaces");
      const allClientSrc = collectClientSourceText(CLIENT_ROOT, namespacesDir);

      // Explicit whitelist for dynamic template `tn(...)` prefixes:
      // - recycle.type.* -> TeacherRecycleBinPanel.tsx
      // - trc.status.* -> TermReportCardDrawer.tsx
      // - conf.preset.* -> TeacherConferencePanel.tsx
      const dynamicKeyPrefixes: Record<string, readonly string[]> = {
        auth: [],
        parent: [],
        student: [],
        teacher: ["recycle.type.", "trc.status.", "conf.preset."],
      };

      const namespaces: Array<[string, Record<string, string>]> = [
        ["auth", authZh],
        ["parent", parentZh],
        ["student", studentZh],
        ["teacher", teacherZh],
      ];

      const unreferenced: string[] = [];
      for (const [ns, dict] of namespaces) {
        const allowedPrefixes = dynamicKeyPrefixes[ns] ?? [];
        for (const key of Object.keys(dict)) {
          const isLiterallyReferenced =
            allClientSrc.includes(`"${key}"`) ||
            allClientSrc.includes(`'${key}'`) ||
            allClientSrc.includes(`\`${key}\``);
          if (isLiterallyReferenced) continue;
          if (allowedPrefixes.some((prefix) => key.startsWith(prefix))) continue;
          unreferenced.push(`${ns}:${key}`);
        }
      }

      expect(
        unreferenced,
        `Found unreferenced role i18n keys: ${unreferenced.join(", ")}`,
      ).toEqual([]);
    });
  });

  describe("2. AuthScreen English Zero-CJK & Above-the-Fold Bootstrap Strip", () => {
    it("renders AuthScreen in English with zero CJK characters and compact bootstrap strip outside login card", async () => {
      await preloadI18nNamespace("auth", "en");
      setActiveI18nState("en", en);

      const html = renderToStaticMarkup(
        createElement(
          ThemeProvider,
          { children: null },
          createElement(
            I18nProvider,
            { initialLocale: "en", initialDictionary: en, children: null },
            createElement(AuthScreen, {
              onAuthenticated: () => {},
              sandboxTourEnabled: true,
              initialOnboardingStatus: {
                initialized: false,
                requiresBootstrapToken: false,
                bootstrapEnabled: true,
                mailConfigured: false,
              },
            }),
          ),
        ),
      );

      // Verify English locale renders zero CJK characters (excluding the explicit "简体中文" dropdown option if rendered)
      const stripped = html.replace(/简体中文/g, "");
      expect(CJK_REGEX.test(stripped), `Unexpected CJK found in English AuthScreen HTML`).toBe(
        false,
      );

      // Verify compact bootstrap strip exists and is positioned before the 2-column grid (outside login form)
      expect(html).toContain('data-testid="auth-school-bootstrap-banner"');
      expect(html).toContain("ll-desk-paper-tray");
      const bannerIdx = html.indexOf('data-testid="auth-school-bootstrap-banner"');
      const formIdx = html.indexOf("<form");
      expect(bannerIdx).toBeGreaterThan(-1);
      expect(formIdx).toBeGreaterThan(bannerIdx);

      // Verify all 3 sandbox entry triggers exist
      expect(html).toContain('data-testid="auth-sandbox-teacher"');
      expect(html).toContain('data-testid="auth-sandbox-student"');
      expect(html).toContain('data-testid="auth-sandbox-parent"');

      // Verify Beta label is removed
      expect(html).not.toContain("Beta");
    });
  });

  describe("3. Core Role Panels Migrated to useI18nNamespace", () => {
    const migratedPanels: Array<[string, string]> = [
      ["features/parent/ParentTermReportCardSection.tsx", "parent"],
      ["features/parent/ParentConferenceSection.tsx", "parent"],
      ["features/parent/ParentCompanionAutomationPanel.tsx", "parent"],
      ["features/student/StudentWorkflowsSheet.tsx", "student"],
      ["features/student/StudentKnowledgeGraphView.tsx", "student"],
      ["features/student/StudentAssignmentsView.tsx", "student"],
      ["features/teacher/TeacherRecycleBinPanel.tsx", "teacher"],
      ["features/teacher/TeacherSystemSettingsView.tsx", "teacher"],
      ["features/teacher/TermReportCardDrawer.tsx", "teacher"],
      ["features/teacher/TeacherClassroomToolkit.tsx", "teacher"],
      ["features/teacher/TeacherConferencePanel.tsx", "teacher"],
      ["features/teacher/TeacherMessagesView.tsx", "teacher"],
      ["features/teacher/TeacherRedPenGradingPanel.tsx", "teacher"],
      ["features/teacher/TeacherAssignmentEditorDrawer.tsx", "teacher"],
      ["features/teacher/SchoolPlanAndQuotaPanel.tsx", "teacher"],
      ["features/teacher/RubricTemplateManagerSheet.tsx", "teacher"],
      ["features/teacher/TeacherAttendanceTimetableView.tsx", "teacher"],
      ["features/teacher/TeacherGradebookView.tsx", "teacher"],
      ["features/teacher/TeacherAgentWorkflowsPanel.tsx", "teacher"],
    ];

    it("all 19 core role panels import and invoke useI18nNamespace with the expected role namespace", () => {
      for (const [relPath, ns] of migratedPanels) {
        const src = readClient(relPath);
        expect(src, `${relPath} should import useI18nNamespace`).toContain("useI18nNamespace");
        expect(src, `${relPath} should use namespace "${ns}"`).toContain(
          `useI18nNamespace("${ns}")`,
        );
      }
    });
  });

  describe("4. Desk Paper Tray Surface Norm & WCAG AA Contrast", () => {
    it("defines .ll-desk-paper-tray and WCAG AA >= 4.5:1 --ll-ink-you contrast in tri-edu-theme.css", () => {
      const css = readClient("styles/tri-edu-theme.css");
      expect(css).toContain(".ll-desk-paper-tray");
      expect(css).toContain("--ll-ink-you: #1f448c");

      // Light mode: #1f448c on paper (#faf7f0) and desk (#efe8da)
      expect(contrastRatio("#1f448c", "#faf7f0")).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio("#1f448c", "#efe8da")).toBeGreaterThanOrEqual(4.5);

      // Dark mode: #7fa8e8 on dark paper (#262420)
      expect(contrastRatio("#7fa8e8", "#262420")).toBeGreaterThanOrEqual(4.5);
    });

    it("applies .ll-desk-paper-tray in StudentAssignmentsView, ParentWorkbench, and AuthScreen", () => {
      expect(readClient("features/student/StudentAssignmentsView.tsx")).toContain(
        "ll-desk-paper-tray",
      );
      expect(readClient("features/workspaces/ParentWorkbench.tsx")).toContain("ll-desk-paper-tray");
      expect(readClient("features/auth/AuthScreen.tsx")).toContain("ll-desk-paper-tray");
    });
  });
});
