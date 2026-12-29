import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider, ThemeProvider } from "../src/client/core";
import { AuthScreen } from "../src/client/features/auth/AuthScreen";
import {
  buildParentBindUrl,
  buildParentLinksCsv,
  buildStudentClaimUrl,
  parseStudentClaimDeepLink,
  resolveAuthDeepLinkLock,
} from "../src/client/lib/invite-codes";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("Wave 72A：生产隔离沙盒、强制建校令牌门禁与可打印家校直达卡", () => {
  describe("1. 直达认领 / 家长绑定 URL 与 CSV 导出工具", () => {
    it("buildStudentClaimUrl 仅编码班级码与学号，绝不携带一次性认领码或手机号", () => {
      const url = buildStudentClaimUrl("https://eduos.297782.xyz/", "cls-901", "20250108");
      const parsed = new URL(url);
      expect(parsed.origin).toBe("https://eduos.297782.xyz");
      expect(parsed.searchParams.get("tab")).toBe("claim");
      expect(parsed.searchParams.get("joinCode")).toBe("CLS-901");
      expect(parsed.searchParams.get("studentNo")).toBe("20250108");
      expect(parsed.searchParams.has("claimCode")).toBe(false);
      expect(parsed.searchParams.has("phone")).toBe(false);
    });

    it("buildParentBindUrl 生成 ?linkCode= 直达链接并复用家长角色锁定逻辑", () => {
      const url = buildParentBindUrl("https://eduos.297782.xyz", "fam8k2p");
      const parsed = new URL(url);
      expect(parsed.origin).toBe("https://eduos.297782.xyz");
      expect(parsed.searchParams.get("linkCode")).toBe("FAM8K2P");

      const lock = resolveAuthDeepLinkLock(null, parsed.searchParams.get("linkCode"));
      expect(lock.kind).toBe("link");
      expect(lock.lockedRole).toBe("parent");
      expect(lock.defaultMode).toBe("register");
    });

    it("parseStudentClaimDeepLink 识别 ?tab=claim&joinCode=&studentNo= 并标准化大写班级码", () => {
      const res = parseStudentClaimDeepLink("?tab=claim&joinCode=cls-8a&studentNo=20250012");
      expect(res).toEqual({
        isClaimTab: true,
        joinCode: "CLS-8A",
        studentNo: "20250012",
      });

      const empty = parseStudentClaimDeepLink("");
      expect(empty.isClaimTab).toBe(false);
    });

    it("buildParentLinksCsv 输出带 UTF-8 BOM 的合法 CSV 并防公式注入", () => {
      const csv = buildParentLinksCsv(
        [
          {
            studentId: "stu_1",
            displayName: "陈同学",
            displayNameEn: "Chen",
            code: "FAM8K2P",
            maxUses: 2,
            useCount: 0,
            remainingUses: 2,
            expiresAt: "2027-01-15T00:00:00Z",
            reused: false,
          },
          {
            studentId: "stu_2",
            displayName: "=SUM(A1:A2)",
            displayNameEn: "Formula",
            code: "FAM9X1Q",
            maxUses: 2,
            useCount: 1,
            remainingUses: 1,
            expiresAt: "2027-01-15T00:00:00Z",
            reused: true,
          },
        ],
        { stu_1: "2025001", stu_2: "2025002" },
        "https://eduos.297782.xyz",
      );

      expect(csv.startsWith("\uFEFF学生姓名,学号,家长绑定码,剩余可用次数,总可用次数,过期时间,家长直达绑定链接")).toBe(
        true,
      );
      expect(csv).toContain("陈同学,2025001,FAM8K2P,2,2,2027-01-15T00:00:00Z,https://eduos.297782.xyz/?linkCode=FAM8K2P");
      expect(csv).toContain("'=SUM(A1:A2),2025002,FAM9X1Q,1,2,2027-01-15T00:00:00Z");
    });
  });

  describe("2. AuthScreen 沙盒可见性对齐、生产建校门禁与深链接解析", () => {
    it("AuthScreen 仅在 sandboxTourEnabled=true 时渲染 30 秒只读沙盒卡片，为 false 时完全隐藏", () => {
      const renderAuth = (sandboxTourEnabled: boolean) =>
        renderToStaticMarkup(
          createElement(ThemeProvider, {
            children: createElement(I18nProvider, {
              children: createElement(AuthScreen, {
                onAuthenticated: () => {},
                demoLoginEnabled: false,
                sandboxTourEnabled,
              }),
            }),
          }),
        );

      const hiddenHtml = renderAuth(false);
      expect(hiddenHtml).not.toContain('data-testid="auth-sandbox-card"');
      expect(hiddenHtml).not.toContain('data-testid="auth-sandbox-teacher"');
      expect(hiddenHtml).not.toContain('data-testid="auth-sandbox-student"');
      expect(hiddenHtml).not.toContain('data-testid="auth-sandbox-parent"');

      const visibleHtml = renderAuth(true);
      expect(visibleHtml).toContain('data-testid="auth-sandbox-card"');
      expect(visibleHtml).toContain('data-testid="auth-sandbox-teacher"');
      expect(visibleHtml).toContain('data-testid="auth-sandbox-student"');
      expect(visibleHtml).toContain('data-testid="auth-sandbox-parent"');
    });

    it("AuthScreen 集成生产建校门禁锁定态、学生认领深链接与家长绑定码角色锁定", () => {
      const authDir = resolve(ROOT, "src/client/features/auth");
      const authSrc = readdirSync(authDir)
        .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
        .sort()
        .map((name) => readFileSync(resolve(authDir, name), "utf8"))
        .join("\n");
      expect(authSrc).toContain("sandboxTourEnabled");
      expect(authSrc).toContain("bootstrapEnabled");
      expect(authSrc).toContain('data-testid="auth-school-bootstrap-locked-banner"');
      expect(authSrc).toContain("parseStudentClaimDeepLink");
      expect(authSrc).toContain("readPendingLinkCodeFromStorage");
      expect(authSrc).toContain("resolveAuthDeepLinkLock");
      expect(authSrc).toContain('data-testid="auth-claim-prefill-notice"');
      expect(authSrc).toContain('data-testid="auth-parent-link-lock-banner"');
    });

    it("AuthScreen 在 bootstrapEnabled=false 时展示建校锁定横幅与沙盒快捷入口，配置令牌后解锁建校按钮", () => {
      const lockedHtml = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(I18nProvider, {
            children: createElement(AuthScreen, {
              onAuthenticated: () => {},
              demoLoginEnabled: false,
              sandboxTourEnabled: true,
              initialOnboardingStatus: {
                initialized: false,
                requiresBootstrapToken: true,
                bootstrapEnabled: false,
                mailConfigured: false,
              },
            }),
          }),
        }),
      );
      expect(lockedHtml).toContain('data-testid="auth-school-bootstrap-locked-banner"');
      expect(lockedHtml).toContain('data-testid="auth-bootstrap-locked-sandbox-btn"');
      expect(lockedHtml).toContain('data-testid="auth-bootstrap-admin-hint-toggle"');
      expect(lockedHtml).not.toContain('data-testid="auth-open-bootstrap-btn"');

      const unlockedHtml = renderToStaticMarkup(
        createElement(ThemeProvider, {
          children: createElement(I18nProvider, {
            children: createElement(AuthScreen, {
              onAuthenticated: () => {},
              demoLoginEnabled: false,
              sandboxTourEnabled: true,
              initialOnboardingStatus: {
                initialized: false,
                requiresBootstrapToken: true,
                bootstrapEnabled: true,
                mailConfigured: true,
              },
            }),
          }),
        }),
      );
      expect(unlockedHtml).toContain('data-testid="auth-school-bootstrap-banner"');
      expect(unlockedHtml).toContain('data-testid="auth-open-bootstrap-btn"');
      expect(unlockedHtml).not.toContain('data-testid="auth-school-bootstrap-locked-banner"');
    });
  });

  describe("3. TeacherClassesView 家长绑定码留存、CSV 导出与家校一体二维码直达卡", () => {
    it("TeacherClassesView 完整留存 batchGenerateClassParentLinks 返回列表并提供复制、导出与双二维码打印卡", () => {
      const src = readClient("features/teacher/TeacherClassesView.tsx");
      expect(src).toContain("setParentLinksBatch");
      expect(src).toContain("setParentLinkMap");
      expect(src).toContain('data-testid="class-credentials-center-panel"');
      expect(src).toContain('data-testid="batch-parent-links-panel"');
      expect(src).not.toContain('data-testid="open-cards-from-parent-links-btn"');
      expect(src).toContain('data-testid="copy-all-parent-links-btn"');
      expect(src).toContain('data-testid="export-parent-links-csv-btn"');
      expect(src).toContain("buildParentLinksCsv");
      expect(src).toContain("buildStudentClaimUrl");
      expect(src).toContain("buildParentBindUrl");
      expect(src).toContain('data-testid="account-cards-mode-tabs"');
      expect(src).toContain("data-qr-url={studentClaimUrl}");
      expect(src).toContain("data-qr-url={parentBindUrl}");
    });
  });
});
