import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());
const SMOKE_SCRIPT = resolve(ROOT, "e2e/trirole-smoke.mjs");
const ALERT_SCRIPT = resolve(ROOT, "scripts/smoke-alert.mjs");
const HEADERS_SCRIPT = resolve(ROOT, "scripts/check-security-headers.mjs");
const DEPLOY_SCRIPT = resolve(ROOT, "deploy/baremetal/deploy.sh");
const CI_WORKFLOW = resolve(ROOT, ".github/workflows/ci.yml");
const AUTO_MERGE_WORKFLOW = resolve(ROOT, ".github/workflows/auto-merge.yml");
const DEPLOY_WORKFLOW = resolve(ROOT, ".github/workflows/deploy-baremetal.yml");
const MONITOR_WORKFLOW = resolve(ROOT, ".github/workflows/live-smoke-monitor.yml");
const PKG_JSON = resolve(ROOT, "package.json");

interface SmokeGateMode {
  mode: "availability" | "contrast" | "all";
  checkContrast: boolean;
  failOnContrast: boolean;
}

interface SmokeModule {
  TRI_ROLE_ENTRIES: Array<{
    role: string;
    roleLabel: string;
    navItems: Array<{ id: string; labelZh: string; labelEn: string }>;
  }>;
  LEGACY_ROUTE_REDIRECTS: Array<{
    role: string;
    fromTab: string;
    expectedTab: string;
    workbenchTestId: string;
  }>;
  REPRESENTATIVE_SUBJECT_TOOLS: string[];
  REPRESENTATIVE_SUBVIEWS: Array<{ id: string; testId: string }>;
  parseSmokeAccount: (raw: string) => {
    ok: boolean;
    format: "3-line" | "6-line" | null;
    credentials: Record<string, { email: string; password: string }> | null;
    errorMessage: string | null;
  };
  resolveRoleAuthPlan: (
    argv?: string[],
    env?: Record<string, string | undefined>,
  ) => {
    ok: boolean;
    isLive: boolean;
    missingEnvVars: string[];
    roleAuthMap: Record<string, { mode: string; email?: string; password?: string }>;
    errorMessage: string | null;
  };
  resolveSmokeGateMode: (
    argv?: string[],
    env?: Record<string, string | undefined>,
  ) => SmokeGateMode;
  computeSmokeExitCode: (
    summary: Record<string, unknown>,
    gateMode?: Partial<SmokeGateMode>,
  ) => number;
  buildMarkdownSummary: (report: Record<string, unknown>) => string;
}

interface HeadersModule {
  validateUniqueSecurityHeaders: (rawHeaders: string[]) => {
    ok: boolean;
    details: Array<{ header: string; count: number; values: string[]; ok: boolean }>;
    errors: string[];
  };
}

interface AlertModule {
  parseAlertCliArgs: (
    argv?: string[],
    env?: Record<string, string | undefined>,
  ) => Record<string, unknown>;
  summarizeSmokeReport: (
    report: Record<string, unknown> | null,
    stage?: string,
  ) => {
    hasReport: boolean;
    runtimeTotal: number;
    runtimePassed: number;
    runtimeFailed: number;
    failedEntries: Array<{ entry: string; reasons: string }>;
    summaryLine: string;
  };
  buildAlertContent: (
    opts: Record<string, unknown>,
    reportSummary: Record<string, unknown>,
  ) => {
    title: string;
    markdown: string;
    webhookPayload: Record<string, unknown>;
  };
  dispatchSmokeAlert: (
    opts: Record<string, unknown>,
    deps?: {
      fetchImpl?: typeof fetch;
      report?: Record<string, unknown> | null;
    },
  ) => Promise<{
    status: string;
    webhookSent: boolean;
    webhookError: string | null;
    issueAction: string;
    issueNumbers: number[];
    issueError: string | null;
  }>;
}

let smokeMod: SmokeModule;
let headersMod: HeadersModule;
let alertMod: AlertModule;
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeExecutableScript(filePath: string, body: string) {
  writeFileSync(filePath, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`, "utf8");
  chmodSync(filePath, 0o755);
}

describe("运维部署、安全头、告警闭环与新版三端 17 入口冒烟契约", () => {
  beforeAll(async () => {
    smokeMod = (await import(pathToFileURL(SMOKE_SCRIPT).href)) as SmokeModule;
    headersMod = (await import(pathToFileURL(HEADERS_SCRIPT).href)) as HeadersModule;
    alertMod = (await import(pathToFileURL(ALERT_SCRIPT).href)) as AlertModule;
  });

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && existsSync(dir)) {
        try {
          spawnSync("chmod", ["-R", "u+w", dir]);
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // ignore cleanup errors
        }
      }
    }
  });

  describe("1. 新版 e2e/trirole-smoke.mjs 17 入口、凭据解析与门禁解耦契约", () => {
    it("覆盖教师 8 + 学生 5 + 家长 4 共 17 个权威入口，移除 parent/textbooks 为独立重定向并保留新能力抽检", () => {
      const counts = Object.fromEntries(
        smokeMod.TRI_ROLE_ENTRIES.map((r) => [r.role, r.navItems.length]),
      );
      expect(counts).toEqual({ teacher: 8, student: 5, parent: 4 });
      const total = smokeMod.TRI_ROLE_ENTRIES.reduce((sum, r) => sum + r.navItems.length, 0);
      expect(total).toBe(17);

      const entryIdsByRole = Object.fromEntries(
        smokeMod.TRI_ROLE_ENTRIES.map((r) => [r.role, r.navItems.map((i) => i.id)]),
      );
      expect(entryIdsByRole.teacher).toContain("gradebook");
      expect(entryIdsByRole.teacher).toContain("system");
      expect(entryIdsByRole.parent).not.toContain("textbooks");
      expect(smokeMod.LEGACY_ROUTE_REDIRECTS).toEqual([
        expect.objectContaining({ role: "parent", fromTab: "textbooks", expectedTab: "overview" }),
      ]);
      expect(smokeMod.REPRESENTATIVE_SUBJECT_TOOLS).toEqual([
        "periodic-table",
        "math-function-grapher",
        "circuit-lab",
      ]);
      expect(smokeMod.REPRESENTATIVE_SUBVIEWS.map((s) => s.id)).toEqual([
        "preferences",
        "ai-automation-hub",
      ]);

      const pkg = JSON.parse(readFileSync(PKG_JSON, "utf8")) as {
        scripts: Record<string, string>;
      };
      expect(pkg.scripts.test).toBe("vitest run");
      expect(pkg.scripts["test:smoke"]).toContain("e2e/trirole-smoke.mjs");
      expect(pkg.scripts["test:smoke:live"]).toContain("--live");
      expect(pkg.scripts["test:smoke:contrast"]).toContain("--contrast-audit");
      expect(pkg.scripts["test:smoke:contrast:live"]).toContain("--live --contrast-audit");
    });

    it("支持 SMOKE_ACCOUNT 3 行与 6 行格式、6 个独立凭据变量，且错误日志严禁泄露明文账密", () => {
      const threeLine = smokeMod.parseSmokeAccount(
        "t@school.edu.cn secretT\r\ns@school.edu.cn:secretS\n\np@school.edu.cn,secretP\n",
      );
      expect(threeLine.ok).toBe(true);
      expect(threeLine.format).toBe("3-line");
      expect(threeLine.credentials?.teacher.email).toBe("t@school.edu.cn");
      expect(threeLine.credentials?.parent.password).toBe("secretP");

      const sixLine = smokeMod.parseSmokeAccount(
        "t@school.edu.cn\npassT\ns@school.edu.cn\npassS\np@school.edu.cn\npassP",
      );
      expect(sixLine.ok).toBe(true);
      expect(sixLine.format).toBe("6-line");
      expect(sixLine.credentials?.student.email).toBe("s@school.edu.cn");

      const bad = smokeMod.parseSmokeAccount("bad-email-secret SUPER_SECRET_PW_999\nx\ny");
      expect(bad.ok).toBe(false);
      expect(bad.errorMessage).not.toContain("bad-email-secret");
      expect(bad.errorMessage).not.toContain("SUPER_SECRET_PW_999");

      const localDemo = smokeMod.resolveRoleAuthPlan([], {});
      expect(localDemo.ok).toBe(true);
      expect(localDemo.roleAuthMap.teacher.mode).toBe("demo");

      const liveMissing = smokeMod.resolveRoleAuthPlan(["--live"], {});
      expect(liveMissing.ok).toBe(false);
      expect(liveMissing.missingEnvVars).toHaveLength(6);

      const liveWithSix = smokeMod.resolveRoleAuthPlan(["--live"], {
        SMOKE_TEACHER_EMAIL: "t@edu.cn",
        SMOKE_TEACHER_PASSWORD: "p1",
        SMOKE_STUDENT_EMAIL: "s@edu.cn",
        SMOKE_STUDENT_PASSWORD: "p2",
        SMOKE_PARENT_EMAIL: "p@edu.cn",
        SMOKE_PARENT_PASSWORD: "p3",
      });
      expect(liveWithSix.ok).toBe(true);
      expect(liveWithSix.roleAuthMap.parent.mode).toBe("credentials");
    });

    it("默认可用性门禁与对比度审计严格解耦，并正确输出 Markdown 摘要与 --dry-run JSON", () => {
      expect(smokeMod.resolveSmokeGateMode([], {})).toEqual({
        mode: "availability",
        checkContrast: false,
        failOnContrast: false,
      });
      expect(smokeMod.resolveSmokeGateMode(["--availability-only"], {})).toEqual({
        mode: "availability",
        checkContrast: false,
        failOnContrast: false,
      });
      expect(smokeMod.resolveSmokeGateMode(["--contrast-audit"], {})).toEqual({
        mode: "contrast",
        checkContrast: true,
        failOnContrast: true,
      });
      expect(smokeMod.resolveSmokeGateMode(["--mode=all"], {})).toEqual({
        mode: "all",
        checkContrast: true,
        failOnContrast: false,
      });

      const summary = {
        runtimeTotal: 20,
        runtimePassed: 20,
        runtimeFailed: 0,
        contrastEntriesFailed: 2,
      };
      expect(smokeMod.computeSmokeExitCode(summary, { failOnContrast: false })).toBe(0);
      expect(smokeMod.computeSmokeExitCode(summary, { failOnContrast: true })).toBe(1);
      expect(
        smokeMod.computeSmokeExitCode({ runtimeFailed: 1 }, { failOnContrast: false }),
      ).toBe(1);
      expect(
        smokeMod.computeSmokeExitCode(
          {
            runtimeFailed: 0,
            contrastEntriesFailed: 0,
            contrastUnparseableColorCount: 1,
          },
          { failOnContrast: true },
        ),
      ).toBe(1);
      expect(
        smokeMod.computeSmokeExitCode(
          {
            runtimeFailed: 0,
            contrastEntriesFailed: 0,
            contrastUnparseableColorCount: 1,
          },
          { failOnContrast: false },
        ),
      ).toBe(0);
      expect(
        smokeMod.computeSmokeExitCode(
          {
            runtimeFailed: 0,
            contrastEntriesFailed: 0,
            contrastUnparseableColorCount: 0,
          },
          { failOnContrast: true },
        ),
      ).toBe(0);

      const md = smokeMod.buildMarkdownSummary({
        baseUrl: "http://127.0.0.1:8787",
        durationMs: 3200,
        summary: {
          mode: "all",
          checkContrast: true,
          failOnContrast: false,
          runtimeTotal: 1,
          runtimePassed: 1,
          runtimeFailed: 0,
          runtimePassRate: 100,
          contrastEntriesTotal: 1,
          contrastEntriesPassed: 0,
          contrastEntriesFailed: 1,
          contrastViolationsTotal: 1,
        },
        entries: [
          {
            role: "parent",
            roleLabel: "家长端",
            tabId: "overview",
            label: "伴学手账",
            passed: true,
            runtimePassed: true,
            contrastPassed: false,
            durationMs: 280,
            navigationError: null,
            pageErrors: [],
            consoleErrors: [],
            http5xx: [],
            errorBoundaryTriggered: false,
            contrastViolations: [
              {
                viewport: "desktop",
                theme: "light",
                text: "辅助文案",
                ratio: 3.2,
                threshold: 4.5,
                fg: "rgb(140, 140, 140)",
                bg: "rgb(248, 245, 238)",
              },
            ],
            screenshotPath: "e2e/artifacts/screenshots/parent-overview.png",
          },
        ],
      });
      expect(md).toContain("## ✅ TriEduOS 三端 17 入口巡检报告");
      expect(md).toContain("运行时可用性通过率**：**1/1 (100%)**");
      expect(md).toContain("WCAG 2.1 AA 视觉对比度违规详情");

      const dryRun = spawnSync(process.execPath, [SMOKE_SCRIPT, "--dry-run", "--contrast-audit"], {
        cwd: ROOT,
        encoding: "utf8",
      });
      expect(dryRun.status).toBe(0);
      const parsed = JSON.parse(dryRun.stdout) as {
        gateMode: string;
        checkContrast: boolean;
        failOnContrast: boolean;
        totalEntries: number;
      };
      expect(parsed.gateMode).toBe("contrast");
      expect(parsed.checkContrast).toBe(true);
      expect(parsed.failOnContrast).toBe(true);
      expect(parsed.totalEntries).toBe(17);
    });
  });

  describe("2. 生产安全响应头去重与策略校验（check-security-headers.mjs）", () => {
    const validCsp =
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; img-src 'self' data: blob:";
    const validHsts = "max-age=31536000; includeSubDomains";

    it("五项核心安全头（含 CSP 与 HSTS）各出现 1 次且策略合规时通过，重复、缺失或缺少关键指令时失败", () => {
      const ok = headersMod.validateUniqueSecurityHeaders([
        "X-Frame-Options",
        "SAMEORIGIN",
        "X-Content-Type-Options",
        "nosniff",
        "Referrer-Policy",
        "strict-origin-when-cross-origin",
        "Content-Security-Policy",
        validCsp,
        "Strict-Transport-Security",
        validHsts,
      ]);
      expect(ok.ok).toBe(true);

      const dup = headersMod.validateUniqueSecurityHeaders([
        "x-frame-options",
        "SAMEORIGIN",
        "X-Frame-Options",
        "SAMEORIGIN",
        "X-Content-Type-Options",
        "nosniff",
        "Content-Security-Policy",
        "default-src 'self'",
        "Strict-Transport-Security",
        "includeSubDomains",
      ]);
      expect(dup.ok).toBe(false);
      expect(dup.errors.some((e) => e.includes("x-frame-options") && e.includes("2 次"))).toBe(true);
      expect(dup.errors.some((e) => e.includes("referrer-policy") && e.includes("0 次"))).toBe(true);
      expect(dup.errors.some((e) => e.includes("'wasm-unsafe-eval'"))).toBe(true);
      expect(dup.errors.some((e) => e.includes("blob:"))).toBe(true);
      expect(dup.errors.some((e) => e.includes("max-age="))).toBe(true);
    });
  });

  describe("3. 统一告警与 GitHub Issue 去重/恢复闭环（smoke-alert.mjs）", () => {
    it("失败时新建或评论去重 Issue 并推送 Webhook，恢复时自动关闭 Issue", async () => {
      const failedReport = {
        baseUrl: "https://eduos.297782.xyz",
        summary: { runtimeTotal: 20, runtimePassed: 19, runtimeFailed: 1, runtimePassRate: 95 },
        entries: [
          {
            role: "parent",
            roleLabel: "家长端",
            tabId: "overview",
            label: "伴学手账",
            runtimePassed: false,
            navigationError: "Expected inline contextual AI bar",
            pageErrors: [],
            consoleErrors: [],
            http5xx: [],
            errorBoundaryTriggered: false,
          },
        ],
      };

      const calls: Array<{ url: string; method: string; body?: string }> = [];
      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || "GET";
        calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });
        if (url.includes("/issues?state=open")) {
          return new Response(JSON.stringify([{ number: 777, title: "Incident" }]), { status: 200 });
        }
        if (url.endsWith("/issues/777/comments") && method === "POST") {
          return new Response(JSON.stringify({ id: 1 }), { status: 201 });
        }
        if (url.endsWith("/issues/777") && method === "PATCH") {
          return new Response(JSON.stringify({ number: 777, state: "closed" }), { status: 200 });
        }
        return new Response("ok", { status: 200 });
      }) as typeof fetch;

      const failOpts = alertMod.parseAlertCliArgs(
        ["--status", "failure", "--label", "incident/live-smoke", "--artifact", "live-artifacts"],
        {
          ALERT_WEBHOOK_URL: "https://hooks.example.test/alert",
          GITHUB_TOKEN: "ghs_test",
          GITHUB_REPOSITORY: "jiangfengwhu/TriEduOS",
          GITHUB_RUN_ID: "1001",
        },
      );
      const failOutcome = await alertMod.dispatchSmokeAlert(failOpts, {
        fetchImpl: mockFetch,
        report: failedReport,
      });
      expect(failOutcome.webhookSent).toBe(true);
      expect(failOutcome.issueAction).toBe("commented");
      expect(failOutcome.issueNumbers).toEqual([777]);

      const recOpts = alertMod.parseAlertCliArgs(
        ["--status", "recovered", "--label", "incident/live-smoke"],
        {
          GITHUB_TOKEN: "ghs_test",
          GITHUB_REPOSITORY: "jiangfengwhu/TriEduOS",
          GITHUB_RUN_ID: "1002",
        },
      );
      const recOutcome = await alertMod.dispatchSmokeAlert(recOpts, {
        fetchImpl: mockFetch,
        report: {
          baseUrl: "https://eduos.297782.xyz",
          summary: { runtimeTotal: 20, runtimePassed: 20, runtimeFailed: 0, runtimePassRate: 100 },
          entries: [],
        },
      });
      expect(recOutcome.issueAction).toBe("closed");
      expect(
        calls.some(
          (c) => c.url.endsWith("/issues/777") && c.method === "PATCH" && c.body?.includes("closed"),
        ),
      ).toBe(true);
    });

    it("支持 --stage build / deploy 精准区分构建/部署失败文案，不再误报冒烟 JSON 报告缺失", () => {
      const buildOpts = alertMod.parseAlertCliArgs(
        ["--status", "failure", "--source", "deploy-baremetal", "--stage", "build"],
        { GITHUB_RUN_ID: "2001", GITHUB_REPOSITORY: "jiangfengwhu/TriEduOS" },
      );
      expect(buildOpts.stage).toBe("build");
      const buildSummary = alertMod.summarizeSmokeReport(null, "build");
      expect(buildSummary.summaryLine).not.toContain("未找到冒烟 JSON 报告");
      expect(buildSummary.summaryLine).toContain("构建或 PostgreSQL 16 集成测试");

      const buildContent = alertMod.buildAlertContent(buildOpts, buildSummary);
      expect(buildContent.markdown).toContain("## ❌ 生产构建与集成测试失败告警");
      expect(buildContent.markdown).toContain("`build`");
      expect(buildContent.markdown).not.toContain("未找到冒烟 JSON 报告");
      expect(buildContent.webhookPayload.stage).toBe("build");

      const deployOpts = alertMod.parseAlertCliArgs(
        ["--status", "failure", "--source", "deploy-baremetal", "--stage", "deploy"],
        {},
      );
      const deploySummary = alertMod.summarizeSmokeReport(null, "deploy");
      const deployContent = alertMod.buildAlertContent(deployOpts, deploySummary);
      expect(deployContent.markdown).toContain("## ❌ 裸机生产部署阶段失败告警");
      expect(deployContent.markdown).not.toContain("未找到冒烟 JSON 报告");
    });
  });

  describe("4. 物理机部署脚本（deploy.sh）多版本备份回滚与宿主机配置同步", () => {
    it("支持多版本时间戳快照、旧版 prev 迁移以及默认/指定版本回滚", () => {
      const workDir = createTempDir("trieduos-deploy-backups-");
      const appDir = join(workDir, "app");
      const stagingDir = join(appDir, "staging");
      mkdirSync(join(appDir, "dist/client"), { recursive: true });
      mkdirSync(join(appDir, "migrations"), { recursive: true });
      mkdirSync(join(appDir, "backups/prev/dist/client"), { recursive: true });
      mkdirSync(join(appDir, "backups/prev/migrations"), { recursive: true });
      mkdirSync(join(stagingDir, "dist/client"), { recursive: true });
      mkdirSync(join(stagingDir, "migrations"), { recursive: true });

      writeFileSync(join(appDir, "backups/prev/trieduos-server"), "v0-legacy-bin", "utf8");
      chmodSync(join(appDir, "backups/prev/trieduos-server"), 0o755);
      writeFileSync(join(appDir, "trieduos-server"), "v1-bin", "utf8");
      chmodSync(join(appDir, "trieduos-server"), 0o755);
      writeFileSync(join(appDir, "dist/client/index.html"), "v1-client", "utf8");
      writeFileSync(join(appDir, "migrations/0001.sql"), "v1-mig", "utf8");

      const runDeploy = (args: string[], tag?: string) => {
        if (tag) {
          writeFileSync(join(stagingDir, "trieduos-server"), `${tag}-bin`, "utf8");
          chmodSync(join(stagingDir, "trieduos-server"), 0o755);
          writeFileSync(join(stagingDir, "dist/client/index.html"), `${tag}-client`, "utf8");
          writeFileSync(join(stagingDir, "migrations/0001.sql"), `${tag}-mig`, "utf8");
        }
        return spawnSync("bash", [DEPLOY_SCRIPT, ...args], {
          cwd: ROOT,
          env: {
            ...process.env,
            APP_DIR: appDir,
            BACKUP_KEEP: "3",
            SKIP_RESTART: "1",
            SYNC_HOST_CONFIGS: "0",
          },
          encoding: "utf8",
        });
      };

      const deployArgs = [
        "--artifact",
        join(stagingDir, "trieduos-server"),
        "--client-dir",
        join(stagingDir, "dist/client"),
        "--migrations-dir",
        join(stagingDir, "migrations"),
      ];

      expect(runDeploy(deployArgs, "v2").status).toBe(0);
      expect(lstatSync(join(appDir, "backups/latest")).isSymbolicLink()).toBe(true);
      const snapV1 = readlinkSync(join(appDir, "backups/latest"));

      expect(runDeploy(deployArgs, "v3").status).toBe(0);
      expect(runDeploy(deployArgs, "v4").status).toBe(0);

      const rbLatest = runDeploy(["--rollback"]);
      expect(rbLatest.status).toBe(0);
      expect(readFileSync(join(appDir, "trieduos-server"), "utf8")).toBe("v3-bin");

      const rbSpecific = runDeploy(["--rollback", snapV1]);
      expect(rbSpecific.status).toBe(0);
      expect(readFileSync(join(appDir, "trieduos-server"), "utf8")).toBe("v1-bin");
    });

    it("nginx -t 失败时自动回滚配置且绝不 reload，通过后幂等同步", () => {
      const workDir = createTempDir("trieduos-host-sync-");
      const etcDir = join(workDir, "etc");
      const binDir = join(workDir, "bin");
      const logFile = join(workDir, "cmds.log");
      mkdirSync(join(etcDir, "nginx/sites-available"), { recursive: true });
      mkdirSync(join(etcDir, "nginx/sites-enabled"), { recursive: true });
      mkdirSync(join(etcDir, "systemd/journald.conf.d"), { recursive: true });
      mkdirSync(join(etcDir, "logrotate.d"), { recursive: true });
      mkdirSync(binDir, { recursive: true });

      const nginxAvail = join(etcDir, "nginx/sites-available/trieduos.conf");
      const nginxEnabled = join(etcDir, "nginx/sites-enabled/trieduos.conf");
      const journaldTarget = join(etcDir, "systemd/journald.conf.d/trieduos.conf");
      const logrotateTarget = join(etcDir, "logrotate.d/trieduos-nginx");
      writeFileSync(nginxAvail, "# old nginx config\n", "utf8");

      const fakeNginx = join(binDir, "nginx");
      const fakeSystemctl = join(binDir, "systemctl");
      const fakeLogrotate = join(binDir, "logrotate");
      makeExecutableScript(
        fakeNginx,
        `echo "nginx $*" >> "${logFile}"\nif [[ "\${FAKE_NGINX_FAIL:-0}" == "1" ]]; then exit 1; fi`,
      );
      makeExecutableScript(fakeSystemctl, `echo "systemctl $*" >> "${logFile}"`);
      makeExecutableScript(fakeLogrotate, `echo "logrotate $*" >> "${logFile}"`);

      const baseEnv = {
        ...process.env,
        APP_DIR: join(workDir, "app"),
        DEPLOY_TEMPLATE_DIR: resolve(ROOT, "deploy/baremetal"),
        NGINX_SITE_AVAILABLE: nginxAvail,
        NGINX_SITE_ENABLED: nginxEnabled,
        JOURNALD_CONF_TARGET: journaldTarget,
        LOGROTATE_CONF_TARGET: logrotateTarget,
        NGINX_BIN: fakeNginx,
        SYSTEMCTL_BIN: fakeSystemctl,
        LOGROTATE_BIN: fakeLogrotate,
        SKIP_RESTART: "0",
      };

      const failRes = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: { ...baseEnv, FAKE_NGINX_FAIL: "1" },
        encoding: "utf8",
      });
      expect(failRes.status).toBe(1);
      expect(readFileSync(nginxAvail, "utf8")).toBe("# old nginx config\n");
      expect(readFileSync(logFile, "utf8")).not.toContain("systemctl reload nginx");

      writeFileSync(logFile, "", "utf8");
      const okRes = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: baseEnv,
        encoding: "utf8",
      });
      expect(okRes.status, okRes.stderr + okRes.stdout).toBe(0);
      expect(readFileSync(nginxAvail, "utf8")).toContain("proxy_hide_header X-Frame-Options");
      expect(readFileSync(logFile, "utf8")).toContain("systemctl reload nginx");

      writeFileSync(logFile, "", "utf8");
      const idemRes = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: baseEnv,
        encoding: "utf8",
      });
      expect(idemRes.status).toBe(0);
      expect(readFileSync(logFile, "utf8").trim()).toBe("");
    });

    it("backup_current_release 备份生效 Nginx 配置，--rollback 恢复并通过 nginx -t 后平滑重载（校验失败时保留可运行配置）", () => {
      const workDir = createTempDir("trieduos-nginx-rollback-");
      const appDir = join(workDir, "app");
      const stagingDir = join(appDir, "staging");
      const etcDir = join(workDir, "etc");
      const binDir = join(workDir, "bin");
      const logFile = join(workDir, "cmds.log");
      mkdirSync(join(appDir, "dist/client"), { recursive: true });
      mkdirSync(join(appDir, "migrations"), { recursive: true });
      mkdirSync(join(stagingDir, "dist/client"), { recursive: true });
      mkdirSync(join(stagingDir, "migrations"), { recursive: true });
      mkdirSync(join(etcDir, "nginx/sites-available"), { recursive: true });
      mkdirSync(join(etcDir, "nginx/sites-enabled"), { recursive: true });
      mkdirSync(binDir, { recursive: true });

      const nginxAvail = join(etcDir, "nginx/sites-available/trieduos.conf");
      const nginxEnabled = join(etcDir, "nginx/sites-enabled/trieduos.conf");
      writeFileSync(nginxAvail, "# v1 nginx config\n", "utf8");
      writeFileSync(join(appDir, "trieduos-server"), "v1-bin", "utf8");
      chmodSync(join(appDir, "trieduos-server"), 0o755);
      writeFileSync(join(appDir, "dist/client/index.html"), "v1-client", "utf8");
      writeFileSync(join(appDir, "migrations/0001.sql"), "v1-mig", "utf8");

      writeFileSync(join(stagingDir, "trieduos-server"), "v2-bin", "utf8");
      chmodSync(join(stagingDir, "trieduos-server"), 0o755);
      writeFileSync(join(stagingDir, "dist/client/index.html"), "v2-client", "utf8");
      writeFileSync(join(stagingDir, "migrations/0001.sql"), "v2-mig", "utf8");

      const fakeNginx = join(binDir, "nginx");
      const fakeSystemctl = join(binDir, "systemctl");
      makeExecutableScript(
        fakeNginx,
        `echo "nginx $*" >> "${logFile}"\nif [[ "\${FAKE_NGINX_FAIL:-0}" == "1" ]]; then exit 1; fi`,
      );
      makeExecutableScript(fakeSystemctl, `echo "systemctl $*" >> "${logFile}"`);

      const baseEnv = {
        ...process.env,
        APP_DIR: appDir,
        NGINX_SITE_AVAILABLE: nginxAvail,
        NGINX_SITE_ENABLED: nginxEnabled,
        NGINX_BIN: fakeNginx,
        SYSTEMCTL_BIN: fakeSystemctl,
        SKIP_RESTART: "1",
        SYNC_HOST_CONFIGS: "0",
      };

      // 部署 v2，触发 backup_current_release 备份 v1 二进制与 v1 Nginx 配置
      const depRes = spawnSync(
        "bash",
        [
          DEPLOY_SCRIPT,
          "--artifact",
          join(stagingDir, "trieduos-server"),
          "--client-dir",
          join(stagingDir, "dist/client"),
          "--migrations-dir",
          join(stagingDir, "migrations"),
        ],
        { cwd: ROOT, env: baseEnv, encoding: "utf8" },
      );
      expect(depRes.status, depRes.stderr + depRes.stdout).toBe(0);
      expect(existsSync(join(appDir, "backups/latest/nginx/site.conf"))).toBe(true);

      // 模拟部署后修改了生效的 Nginx 配置为 v2
      writeFileSync(nginxAvail, "# v2 active nginx config\n", "utf8");

      // 1) 若回滚时 nginx -t 失败，必须保留当前可运行的 v2 Nginx 配置且绝不 reload
      writeFileSync(logFile, "", "utf8");
      const rbFail = spawnSync("bash", [DEPLOY_SCRIPT, "--rollback"], {
        cwd: ROOT,
        env: { ...baseEnv, SKIP_RESTART: "0", FAKE_NGINX_FAIL: "1" },
        encoding: "utf8",
      });
      expect(rbFail.status).toBe(1);
      expect(readFileSync(nginxAvail, "utf8")).toBe("# v2 active nginx config\n");
      expect(readFileSync(logFile, "utf8")).not.toContain("systemctl reload nginx");

      // 2) nginx -t 通过时，恢复 v1 Nginx 配置并执行 nginx -t
      writeFileSync(logFile, "", "utf8");
      const rbOk = spawnSync("bash", [DEPLOY_SCRIPT, "--rollback"], {
        cwd: ROOT,
        env: { ...baseEnv, SKIP_RESTART: "1" },
        encoding: "utf8",
      });
      expect(rbOk.status, rbOk.stderr + rbOk.stdout).toBe(0);
      expect(readFileSync(nginxAvail, "utf8")).toBe("# v1 nginx config\n");
      expect(readFileSync(logFile, "utf8")).toContain("nginx -t");
    });

    it("发布后冷启动与邮件就绪探针输出四项摘要，且严格门禁开关可按需阻断", () => {
      const workDir = createTempDir("trieduos-cold-start-gate-");
      const binDir = join(workDir, "bin");
      mkdirSync(binDir, { recursive: true });

      // 构造桩 curl：仅拦截 /api/schools/onboarding-status 与 /api/auth/recovery-status
      const fakeCurl = join(binDir, "curl");
      makeExecutableScript(
        fakeCurl,
        `url="\${@: -1}"
if [[ "\${url}" == *"/api/schools/onboarding-status" ]]; then
  printf '%s' "\${MOCK_ONBOARDING_JSON}"
  exit 0
fi
if [[ "\${url}" == *"/api/auth/recovery-status" ]]; then
  printf '%s' "\${MOCK_RECOVERY_JSON}"
  exit 0
fi
exit 22`,
      );

      const runGate = (extraEnv: Record<string, string>) => {
        const script = `
set -euo pipefail
source <(sed '/^mkdir -p "\${APP_DIR}"/,$d' "${DEPLOY_SCRIPT}")
check_onboarding_cold_start_gate
`;
        return spawnSync("bash", ["-c", script], {
          cwd: ROOT,
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH || ""}`,
            HEALTH_URL: "http://127.0.0.1:8787/api/health",
            ...extraEnv,
          },
          encoding: "utf8",
        });
      };

      const lockedEnv = {
        MOCK_ONBOARDING_JSON:
          '{"initialized":false,"requiresBootstrapToken":true,"bootstrapEnabled":false,"mailConfigured":false}',
        MOCK_RECOVERY_JSON: '{"emailResetEnabled":false,"demoLoginEnabled":false,"sandboxTourEnabled":true}',
      };

      // 默认非严格模式：输出完整摘要与告警但不阻断
      const warnRes = runGate(lockedEnv);
      expect(warnRes.status, warnRes.stderr + warnRes.stdout).toBe(0);
      expect(warnRes.stdout).toContain(
        "initialized=false, bootstrapEnabled=false, mailConfigured=false, emailResetEnabled=false",
      );
      expect(warnRes.stdout).toContain("SCHOOL_BOOTSTRAP_TOKEN");
      expect(warnRes.stdout).toContain("MAIL_PROVIDER");

      // 开启严格冷启动门禁：建校锁定时阻断
      const strictOnboardingRes = runGate({
        ...lockedEnv,
        STRICT_ONBOARDING_GATE: "1",
      });
      expect(strictOnboardingRes.status).toBe(1);
      expect(strictOnboardingRes.stdout).toContain("STRICT_ONBOARDING_GATE=1");

      // 开启严格邮件门禁：邮件未就绪时阻断
      const strictMailRes = runGate({
        ...lockedEnv,
        STRICT_MAIL_GATE: "1",
      });
      expect(strictMailRes.status).toBe(1);
      expect(strictMailRes.stdout).toContain("STRICT_MAIL_GATE=1");

      // 两者均就绪时，双严格门禁放行
      const readyRes = runGate({
        MOCK_ONBOARDING_JSON:
          '{"initialized":false,"requiresBootstrapToken":true,"bootstrapEnabled":true,"mailConfigured":true}',
        MOCK_RECOVERY_JSON: '{"emailResetEnabled":true,"demoLoginEnabled":false,"sandboxTourEnabled":true}',
        STRICT_ONBOARDING_GATE: "1",
        STRICT_MAIL_GATE: "1",
      });
      expect(readyRes.status, readyRes.stderr + readyRes.stdout).toBe(0);
      expect(readyRes.stdout).toContain(
        "initialized=false, bootstrapEnabled=true, mailConfigured=true, emailResetEnabled=true",
      );
    });
  });

  describe("5. GitHub Actions 工作流一致性契约", () => {
    it("ci.yml、auto-merge.yml、deploy-baremetal.yml 与 live-smoke-monitor.yml 保持 17 入口可用性门禁、防旁路合入与全链路告警闭环", () => {
      const ci = readFileSync(CI_WORKFLOW, "utf8");
      expect(ci).toContain("Playwright Tri-Role 17-Entry Zero-Error Smoke");
      expect(ci).toContain("SMOKE_MODE: availability");
      expect(ci).toContain("trirole-contrast-audit:");
      expect(ci).not.toContain("(Non-Blocking)");
      expect(ci).not.toContain("continue-on-error: true");
      expect(ci).toContain("npm run test:smoke:contrast");
      expect(ci).toContain("Go Test Failure Summary (PostgreSQL 16)");

      const autoMerge = readFileSync(AUTO_MERGE_WORKFLOW, "utf8");
      expect(autoMerge).toContain("enablePullRequestAutoMerge");
      expect(autoMerge).toContain("rules/branches/");
      expect(autoMerge).not.toMatch(/gh pr merge "\$PR_URL" --squash\b/);
      expect(autoMerge).not.toContain('gh pr merge "$PR_URL" --auto --squash');
      expect(autoMerge).toContain("in clean status");

      const deploy = readFileSync(DEPLOY_WORKFLOW, "utf8");
      expect(deploy).not.toContain("test:smoke:live || true");
      expect(deploy).toContain("17 入口");
      expect(deploy).toContain("scripts/check-security-headers.mjs");
      expect(deploy).toContain("https://eduos.297782.xyz/");
      expect(deploy).toContain("https://eduos.297782.xyz/api/health");
      expect(deploy).toContain("scripts/smoke-alert.mjs");
      expect(deploy).toContain("--stage build");
      expect(deploy).toContain("--stage deploy");
      expect(deploy).toContain("--stage smoke");
      expect(deploy).toContain("incident/deploy-rollback");
      expect(deploy).toContain("incident/deploy-build-failure");
      expect(deploy).toContain("notify-deploy-status:");
      expect(deploy).toContain("Go Test Failure Summary (PostgreSQL 16)");
      expect(deploy).toContain("EXPECTED_RELEASE_VERSION");
      expect(deploy).toContain("Verify Live Release Version & Cold-Start Onboarding Gate");
      expect(deploy).toContain("/api/schools/onboarding-status");
      expect(deploy).toContain("/api/auth/recovery-status");
      expect(deploy).toContain("STRICT_ONBOARDING_GATE");
      expect(deploy).toContain("STRICT_MAIL_GATE");
      expect(deploy).toContain("emailResetEnabled");
      expect(deploy).toContain("GITHUB_STEP_SUMMARY");

      const envTemplate = readFileSync(resolve(ROOT, "deploy/baremetal/trieduos.env.example"), "utf8");
      expect(envTemplate).toContain("SCHOOL_BOOTSTRAP_TOKEN=");
      expect(envTemplate).toContain("MAIL_PROVIDER=");
      expect(envTemplate).toContain("MAIL_FROM=");
      expect(envTemplate).toContain("SMTP_HOST=");
      expect(envTemplate).toContain("SMTP_PORT=");
      expect(envTemplate).toContain("SMTP_USER=");
      expect(envTemplate).toContain("SMTP_PASS=");

      const deploySh = readFileSync(DEPLOY_SCRIPT, "utf8");
      expect(deploySh).toContain("EXPECTED_RELEASE_VERSION");
      expect(deploySh).toContain("check_onboarding_cold_start_gate");
      expect(deploySh).toContain("/api/schools/onboarding-status");
      expect(deploySh).toContain("backup_nginx_config_to_dir");
      expect(deploySh).toContain("restore_nginx_from_backup");
      expect(deploySh).toContain("/api/auth/recovery-status");
      expect(deploySh).toContain("STRICT_ONBOARDING_GATE");
      expect(deploySh).toContain("STRICT_MAIL_GATE");

      const monitor = readFileSync(MONITOR_WORKFLOW, "utf8");
      expect(monitor).toContain("Hourly Read-Only 17-Entry Availability Smoke Monitor");
      expect(monitor).toContain("SMOKE_MODE: availability");
      expect(monitor).toContain("incident/live-smoke");
      expect(monitor).toContain("--status failure");
      expect(monitor).toContain("--status recovered");
      expect(monitor).toContain("--stage smoke");
      expect(monitor).not.toContain('cron: "0 * * * *"');
      expect(monitor).toMatch(/cron:\s*"[1-5]?\d \* \* \* \*"/);
      expect(monitor).toContain("if: failure()");
    });
  });
});
