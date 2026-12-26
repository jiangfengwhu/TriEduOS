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
const DEPLOY_WORKFLOW = resolve(ROOT, ".github/workflows/deploy-baremetal.yml");
const MONITOR_WORKFLOW = resolve(ROOT, ".github/workflows/live-smoke-monitor.yml");

interface SmokeGateMode {
  mode: "availability" | "contrast" | "all";
  checkContrast: boolean;
  failOnContrast: boolean;
}

interface SmokeModule {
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
  summarizeSmokeReport: (report: Record<string, unknown> | null) => {
    hasReport: boolean;
    runtimeTotal: number;
    runtimePassed: number;
    runtimeFailed: number;
    failedEntries: Array<{ entry: string; reasons: string }>;
    summaryLine: string;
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

describe("Wave 29: smoke/contrast decoupling, alerts, headers & baremetal deploy", () => {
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
          // Restore write permission if a test made a subdirectory read-only
          spawnSync("chmod", ["-R", "u+w", dir]);
          rmSync(dir, { recursive: true, force: true });
        } catch {
          // ignore cleanup failures
        }
      }
    }
  });

  describe("1. Smoke vs WCAG contrast gate decoupling", () => {
    it("defaults to availability-only gate so contrast violations never fail availability smoke", () => {
      const defaultMode = smokeMod.resolveSmokeGateMode([], {});
      expect(defaultMode).toEqual({
        mode: "availability",
        checkContrast: false,
        failOnContrast: false,
      });

      const explicitAvailability = smokeMod.resolveSmokeGateMode(["--availability-only"], {
        SMOKE_CHECK_CONTRAST: "0",
        SMOKE_FAIL_ON_CONTRAST: "0",
      });
      expect(explicitAvailability).toEqual({
        mode: "availability",
        checkContrast: false,
        failOnContrast: false,
      });

      const contrastAudit = smokeMod.resolveSmokeGateMode(["--contrast-audit"], {});
      expect(contrastAudit).toEqual({
        mode: "contrast",
        checkContrast: true,
        failOnContrast: true,
      });

      const reportOnlyAll = smokeMod.resolveSmokeGateMode(["--mode=all"], {});
      expect(reportOnlyAll).toEqual({
        mode: "all",
        checkContrast: true,
        failOnContrast: false,
      });
    });

    it("computes exit code strictly from runtime errors in availability/all mode and includes contrast only when failOnContrast=true", () => {
      const runtimeCleanWithContrastViolations = {
        total: 19,
        passed: 19,
        failed: 0,
        runtimeTotal: 18,
        runtimePassed: 18,
        runtimeFailed: 0,
        contrastEntriesTotal: 19,
        contrastEntriesPassed: 15,
        contrastEntriesFailed: 4,
        contrastChecksTotal: 52,
        contrastChecksPassed: 48,
        contrastChecksFailed: 4,
      };

      expect(
        smokeMod.computeSmokeExitCode(runtimeCleanWithContrastViolations, {
          failOnContrast: false,
        }),
      ).toBe(0);
      expect(
        smokeMod.computeSmokeExitCode(runtimeCleanWithContrastViolations, {
          failOnContrast: true,
        }),
      ).toBe(1);

      const runtimeBrokenNoContrast = {
        total: 18,
        passed: 17,
        failed: 1,
        runtimeTotal: 18,
        runtimePassed: 17,
        runtimeFailed: 1,
        contrastEntriesTotal: 0,
        contrastEntriesPassed: 0,
        contrastEntriesFailed: 0,
      };
      expect(
        smokeMod.computeSmokeExitCode(runtimeBrokenNoContrast, {
          failOnContrast: false,
        }),
      ).toBe(1);
    });

    it("renders separated runtime availability and contrast sections in Markdown summary", () => {
      const md = smokeMod.buildMarkdownSummary({
        baseUrl: "http://127.0.0.1:8787",
        startedAt: "2026-12-26T00:00:00.000Z",
        durationMs: 4200,
        summary: {
          mode: "all",
          checkContrast: true,
          failOnContrast: false,
          total: 1,
          passed: 1,
          failed: 0,
          passRate: 100,
          runtimeTotal: 1,
          runtimePassed: 1,
          runtimeFailed: 0,
          runtimePassRate: 100,
          contrastEntriesTotal: 1,
          contrastEntriesPassed: 0,
          contrastEntriesFailed: 1,
          contrastViolationsTotal: 1,
          contrastChecksTotal: 2,
          contrastChecksPassed: 1,
          contrastChecksFailed: 1,
        },
        entries: [
          {
            role: "student",
            roleLabel: "学生端",
            tabId: "overview",
            label: "学习总览与课表",
            passed: true,
            runtimePassed: true,
            contrastPassed: false,
            durationMs: 320,
            navigationError: null,
            pageErrors: [],
            consoleErrors: [],
            http5xx: [],
            errorBoundaryTriggered: false,
            errorBoundarySignatures: [],
            contrastViolations: [
              {
                viewport: "desktop",
                theme: "light",
                text: "辅助文案",
                ratio: 3.1,
                threshold: 4.5,
                fg: "rgb(140, 140, 140)",
                bg: "rgb(255, 255, 255)",
              },
            ],
            screenshotPath: "e2e/artifacts/screenshots/student-overview.png",
          },
        ],
      });

      expect(md).toContain("## ✅ TriEduOS 三端 18 入口巡检报告");
      expect(md).toContain("运行时可用性通过率**：**1/1 (100%)**");
      expect(md).toContain("WCAG 2.1 AA 视觉对比度违规详情");
      expect(md).not.toContain("### 运行时可用性失败详情");
    });

    it("exposes decoupled gate mode fields in --dry-run JSON output", () => {
      const res = spawnSync(process.execPath, [SMOKE_SCRIPT, "--dry-run", "--contrast-audit"], {
        cwd: ROOT,
        encoding: "utf8",
      });
      expect(res.status).toBe(0);
      const parsed = JSON.parse(res.stdout) as {
        gateMode: string;
        checkContrast: boolean;
        failOnContrast: boolean;
      };
      expect(parsed.gateMode).toBe("contrast");
      expect(parsed.checkContrast).toBe(true);
      expect(parsed.failOnContrast).toBe(true);
    });
  });

  describe("2. Security response headers deduplication check", () => {
    it("passes when X-Frame-Options, X-Content-Type-Options, and Referrer-Policy each appear exactly once", () => {
      const result = headersMod.validateUniqueSecurityHeaders([
        "Content-Type",
        "application/json",
        "X-Frame-Options",
        "SAMEORIGIN",
        "X-Content-Type-Options",
        "nosniff",
        "Referrer-Policy",
        "strict-origin-when-cross-origin",
      ]);
      expect(result.ok).toBe(true);
      expect(result.errors).toEqual([]);
    });

    it("fails when any required header is duplicated or missing", () => {
      const duplicated = headersMod.validateUniqueSecurityHeaders([
        "x-frame-options",
        "SAMEORIGIN",
        "X-Frame-Options",
        "SAMEORIGIN",
        "X-Content-Type-Options",
        "nosniff",
      ]);
      expect(duplicated.ok).toBe(false);
      expect(duplicated.errors.some((e) => e.includes("x-frame-options") && e.includes("2 次"))).toBe(
        true,
      );
      expect(duplicated.errors.some((e) => e.includes("referrer-policy") && e.includes("0 次"))).toBe(
        true,
      );
    });
  });

  describe("3. Unified smoke alerting & GitHub Issue dedup / recovery closure", () => {
    const failedReport = {
      baseUrl: "https://eduos.297782.xyz",
      summary: {
        runtimeTotal: 18,
        runtimePassed: 17,
        runtimeFailed: 1,
        runtimePassRate: 94.4,
      },
      entries: [
        {
          role: "teacher",
          roleLabel: "教师端",
          tabId: "overview",
          label: "教学总览",
          runtimePassed: false,
          navigationError: null,
          pageErrors: ["TypeError: boom"],
          consoleErrors: [],
          http5xx: [{ status: 500, method: "GET", url: "https://eduos.297782.xyz/api/health" }],
          errorBoundaryTriggered: false,
        },
      ],
    };

    it("sends webhook and creates a new dedup GitHub Issue when none is open", async () => {
      const calls: Array<{ url: string; method: string; body?: string }> = [];
      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || "GET";
        calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });

        if (url.includes("/issues?state=open")) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        if (url.endsWith("/labels")) {
          return new Response(JSON.stringify({ name: "incident/live-smoke" }), { status: 201 });
        }
        if (url.endsWith("/issues") && method === "POST") {
          return new Response(JSON.stringify({ number: 901 }), { status: 201 });
        }
        if (url === "https://hooks.example.test/alert") {
          return new Response("ok", { status: 200 });
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch;

      const opts = alertMod.parseAlertCliArgs(
        [
          "--status",
          "failure",
          "--source",
          "live-smoke-monitor",
          "--label",
          "incident/live-smoke",
          "--artifact",
          "live-smoke-monitor-artifacts",
        ],
        {
          ALERT_WEBHOOK_URL: "https://hooks.example.test/alert",
          GITHUB_TOKEN: "ghs_test_token",
          GITHUB_REPOSITORY: "jiangfengwhu/TriEduOS",
          GITHUB_RUN_ID: "12345",
          GITHUB_RUN_NUMBER: "88",
        },
      );

      const outcome = await alertMod.dispatchSmokeAlert(opts, {
        fetchImpl: mockFetch,
        report: failedReport,
      });

      expect(outcome.webhookSent).toBe(true);
      expect(outcome.issueAction).toBe("created");
      expect(outcome.issueNumbers).toEqual([901]);
      const webhookCall = calls.find((c) => c.url === "https://hooks.example.test/alert");
      expect(webhookCall?.body).toContain("teacher/overview");
      expect(webhookCall?.body).toContain("live-smoke-monitor-artifacts");
    });

    it("appends comment to existing open Issue instead of creating duplicates, and closes on recovery", async () => {
      const calls: Array<{ url: string; method: string; body?: string }> = [];
      const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method || "GET";
        calls.push({ url, method, body: typeof init?.body === "string" ? init.body : undefined });

        if (url.includes("/issues?state=open")) {
          return new Response(JSON.stringify([{ number: 777, title: "Existing incident" }]), {
            status: 200,
          });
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
        ["--status", "failure", "--label", "incident/live-smoke"],
        {
          GITHUB_TOKEN: "ghs_test_token",
          GITHUB_REPOSITORY: "jiangfengwhu/TriEduOS",
          GITHUB_RUN_ID: "22222",
        },
      );
      const failOutcome = await alertMod.dispatchSmokeAlert(failOpts, {
        fetchImpl: mockFetch,
        report: failedReport,
      });
      expect(failOutcome.issueAction).toBe("commented");
      expect(failOutcome.issueNumbers).toEqual([777]);
      expect(calls.some((c) => c.url.endsWith("/issues") && c.method === "POST")).toBe(false);

      const recOpts = alertMod.parseAlertCliArgs(
        ["--status", "recovered", "--label", "incident/live-smoke"],
        {
          GITHUB_TOKEN: "ghs_test_token",
          GITHUB_REPOSITORY: "jiangfengwhu/TriEduOS",
          GITHUB_RUN_ID: "33333",
        },
      );
      const recOutcome = await alertMod.dispatchSmokeAlert(recOpts, {
        fetchImpl: mockFetch,
        report: {
          baseUrl: "https://eduos.297782.xyz",
          summary: { runtimeTotal: 18, runtimePassed: 18, runtimeFailed: 0, runtimePassRate: 100 },
          entries: [],
        },
      });
      expect(recOutcome.issueAction).toBe("closed");
      expect(recOutcome.issueNumbers).toEqual([777]);
      expect(
        calls.some(
          (c) => c.url.endsWith("/issues/777") && c.method === "PATCH" && c.body?.includes("closed"),
        ),
      ).toBe(true);
    });
  });

  describe("4. deploy.sh multi-version backup slots & controlled host config sync", () => {
    it("retains multiple timestamped backup snapshots, migrates legacy prev, and rolls back to latest or specific version", () => {
      const workDir = createTempDir("trieduos-deploy-backups-");
      const appDir = join(workDir, "app");
      const stagingDir = join(appDir, "staging");
      mkdirSync(join(appDir, "dist/client"), { recursive: true });
      mkdirSync(join(appDir, "migrations"), { recursive: true });
      mkdirSync(join(appDir, "backups/prev/dist/client"), { recursive: true });
      mkdirSync(join(appDir, "backups/prev/migrations"), { recursive: true });
      mkdirSync(join(stagingDir, "dist/client"), { recursive: true });
      mkdirSync(join(stagingDir, "migrations"), { recursive: true });

      // Legacy prev directory & initial v1 deployment
      writeFileSync(join(appDir, "backups/prev/trieduos-server"), "v0-legacy-bin", "utf8");
      chmodSync(join(appDir, "backups/prev/trieduos-server"), 0o755);
      writeFileSync(join(appDir, "trieduos-server"), "v1-bin", "utf8");
      chmodSync(join(appDir, "trieduos-server"), 0o755);
      writeFileSync(join(appDir, "dist/client/index.html"), "v1-client", "utf8");
      writeFileSync(join(appDir, "migrations/0001.sql"), "v1-mig", "utf8");

      const runDeploy = (args: string[], versionTag?: string) => {
        if (versionTag) {
          writeFileSync(join(stagingDir, "trieduos-server"), `${versionTag}-bin`, "utf8");
          chmodSync(join(stagingDir, "trieduos-server"), 0o755);
          writeFileSync(join(stagingDir, "dist/client/index.html"), `${versionTag}-client`, "utf8");
          writeFileSync(join(stagingDir, "migrations/0001.sql"), `${versionTag}-mig`, "utf8");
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

      // Deploy v2 (backs up v1, migrates legacy prev)
      const d2 = runDeploy(
        [
          "--artifact",
          join(stagingDir, "trieduos-server"),
          "--client-dir",
          join(stagingDir, "dist/client"),
          "--migrations-dir",
          join(stagingDir, "migrations"),
        ],
        "v2",
      );
      expect(d2.status, d2.stderr + d2.stdout).toBe(0);
      expect(readFileSync(join(appDir, "trieduos-server"), "utf8")).toBe("v2-bin");
      expect(lstatSync(join(appDir, "backups/latest")).isSymbolicLink()).toBe(true);
      expect(lstatSync(join(appDir, "backups/prev")).isSymbolicLink()).toBe(true);
      const snapV1 = readlinkSync(join(appDir, "backups/latest"));

      // Deploy v3 (backs up v2)
      const d3 = runDeploy(
        [
          "--artifact",
          join(stagingDir, "trieduos-server"),
          "--client-dir",
          join(stagingDir, "dist/client"),
          "--migrations-dir",
          join(stagingDir, "migrations"),
        ],
        "v3",
      );
      expect(d3.status, d3.stderr + d3.stdout).toBe(0);
      expect(readFileSync(join(appDir, "trieduos-server"), "utf8")).toBe("v3-bin");

      // Deploy v4 (backs up v3, prunes oldest beyond BACKUP_KEEP=3)
      const d4 = runDeploy(
        [
          "--artifact",
          join(stagingDir, "trieduos-server"),
          "--client-dir",
          join(stagingDir, "dist/client"),
          "--migrations-dir",
          join(stagingDir, "migrations"),
        ],
        "v4",
      );
      expect(d4.status, d4.stderr + d4.stdout).toBe(0);
      expect(readFileSync(join(appDir, "trieduos-server"), "utf8")).toBe("v4-bin");

      const listRes = runDeploy(["--list-backups"]);
      expect(listRes.status).toBe(0);
      const snapshots = listRes.stdout
        .split("\n")
        .map((s) => s.trim())
        .filter((s) => s.startsWith("release-"));
      expect(snapshots.length).toBe(3);

      // Default --rollback restores v3 (latest)
      const rbLatest = runDeploy(["--rollback"]);
      expect(rbLatest.status, rbLatest.stderr + rbLatest.stdout).toBe(0);
      expect(readFileSync(join(appDir, "trieduos-server"), "utf8")).toBe("v3-bin");
      expect(readFileSync(join(appDir, "dist/client/index.html"), "utf8")).toBe("v3-client");

      // Targeted --rollback <snapV1> restores v1
      const rbSpecific = runDeploy(["--rollback", snapV1]);
      expect(rbSpecific.status, rbSpecific.stderr + rbSpecific.stdout).toBe(0);
      expect(readFileSync(join(appDir, "trieduos-server"), "utf8")).toBe("v1-bin");
      expect(readFileSync(join(appDir, "dist/client/index.html"), "utf8")).toBe("v1-client");
    });

    it("syncs host configs idempotently, restores nginx config on nginx -t failure without reloading, and warns when unprivileged", () => {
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
      makeExecutableScript(
        fakeLogrotate,
        `echo "logrotate $*" >> "${logFile}"\nif [[ "\${FAKE_LOGROTATE_FAIL:-0}" == "1" ]]; then echo 'error: skipping "/var/log/nginx/trieduos.access.log" because parent directory has insecure permissions' >&2; exit 1; fi`,
      );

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

      // Case A: nginx -t fails -> restores old nginx config and NEVER calls systemctl reload nginx
      const failSync = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: { ...baseEnv, FAKE_NGINX_FAIL: "1" },
        encoding: "utf8",
      });
      expect(failSync.status).toBe(1);
      expect(readFileSync(nginxAvail, "utf8")).toBe("# old nginx config\n");
      const failCmds = existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
      expect(failCmds).toContain("nginx -t");
      expect(failCmds).not.toContain("systemctl reload nginx");

      // Case B: nginx -t passes -> installs all templates and reloads/restarts/validates
      writeFileSync(logFile, "", "utf8");
      const okSync = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: baseEnv,
        encoding: "utf8",
      });
      expect(okSync.status, okSync.stderr + okSync.stdout).toBe(0);
      expect(readFileSync(nginxAvail, "utf8")).toContain("proxy_hide_header X-Frame-Options");
      expect(lstatSync(nginxEnabled).isSymbolicLink()).toBe(true);
      expect(readFileSync(journaldTarget, "utf8")).toContain("[Journal]");
      expect(readFileSync(logrotateTarget, "utf8")).toContain("/var/log/nginx/trieduos.access.log");
      expect(readFileSync(logrotateTarget, "utf8")).toContain("su www-data adm");
      const okCmds = readFileSync(logFile, "utf8");
      expect(okCmds).toContain("nginx -t");
      expect(okCmds).toContain("systemctl reload nginx");
      expect(okCmds).toContain("systemctl restart systemd-journald");

      // Case B2: logrotate -d fails -> restores previous logrotate config and prints error details
      writeFileSync(logrotateTarget, "# old logrotate config\n", "utf8");
      const failLrSync = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: { ...baseEnv, FAKE_LOGROTATE_FAIL: "1" },
        encoding: "utf8",
      });
      expect(failLrSync.status).toBe(1);
      expect(readFileSync(logrotateTarget, "utf8")).toBe("# old logrotate config\n");
      expect(failLrSync.stdout).toContain("logrotate -d 校验失败");
      expect(failLrSync.stderr).toContain("parent directory has insecure permissions");
      // Restore valid logrotate config for idempotency check below
      const restoreLrSync = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: baseEnv,
        encoding: "utf8",
      });
      expect(restoreLrSync.status, restoreLrSync.stderr + restoreLrSync.stdout).toBe(0);

      // Case C: Second run is idempotent -> skips reload/restart when unchanged
      writeFileSync(logFile, "", "utf8");
      const idemSync = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: baseEnv,
        encoding: "utf8",
      });
      expect(idemSync.status).toBe(0);
      expect(readFileSync(logFile, "utf8").trim()).toBe("");
      expect(idemSync.stdout).toContain("配置未变化");

      // Case D: Unprivileged (read-only target + no sudo) emits explicit warning without crashing
      const roDir = join(workDir, "readonly-etc");
      mkdirSync(roDir, { recursive: true });
      chmodSync(roDir, 0o555);
      const unprivSync = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: {
          ...baseEnv,
          NGINX_SITE_AVAILABLE: join(roDir, "trieduos.conf"),
          NGINX_SITE_ENABLED: join(roDir, "trieduos.conf"),
          JOURNALD_CONF_TARGET: join(roDir, "journald.conf"),
          LOGROTATE_CONF_TARGET: join(roDir, "logrotate.conf"),
          SUDO_BIN: "/bin/false",
        },
        encoding: "utf8",
      });
      expect(unprivSync.status).toBe(0);
      expect(unprivSync.stdout).toContain("警告：当前账号对");
      expect(unprivSync.stdout).toContain("sudoers");
    });

    it("adapts logrotate user/group for RHEL/CentOS hosts (no www-data), supports explicit overrides, and remains idempotent", () => {
      const workDir = createTempDir("trieduos-rhel-logrotate-");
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

      const fakeNginx = join(binDir, "nginx");
      const fakeSystemctl = join(binDir, "systemctl");
      const fakeLogrotate = join(binDir, "logrotate");
      const fakeId = join(binDir, "id");
      const fakeGetent = join(binDir, "getent");

      makeExecutableScript(fakeNginx, `echo "nginx $*" >> "${logFile}"`);
      makeExecutableScript(fakeSystemctl, `echo "systemctl $*" >> "${logFile}"`);
      // Simulate RHEL logrotate -d rejecting unknown user www-data
      makeExecutableScript(
        fakeLogrotate,
        `echo "logrotate $*" >> "${logFile}"
if grep -q 'www-data' "$2"; then
  echo "error: $2:7 unknown user 'www-data'" >&2
  exit 1
fi`,
      );
      // Simulate RHEL host: www-data does not exist, nginx user exists
      makeExecutableScript(
        fakeId,
        `if [[ "$1" == "-u" && "$2" == "nginx" ]]; then echo "998"; exit 0; fi
exit 1`,
      );
      // Simulate RHEL host without adm group, falling back to nginx group
      makeExecutableScript(
        fakeGetent,
        `if [[ "$1" == "group" && "$2" == "nginx" ]]; then echo "nginx:x:998:"; exit 0; fi
exit 2`,
      );

      const rhelEnv = {
        ...process.env,
        APP_DIR: join(workDir, "app"),
        DEPLOY_TEMPLATE_DIR: resolve(ROOT, "deploy/baremetal"),
        NGINX_SITE_AVAILABLE: nginxAvail,
        NGINX_SITE_ENABLED: nginxEnabled,
        NGINX_LOG_DIR: join(workDir, "nonexistent-var-log-nginx"),
        JOURNALD_CONF_TARGET: journaldTarget,
        LOGROTATE_CONF_TARGET: logrotateTarget,
        NGINX_BIN: fakeNginx,
        SYSTEMCTL_BIN: fakeSystemctl,
        LOGROTATE_BIN: fakeLogrotate,
        ID_BIN: fakeId,
        GETENT_BIN: fakeGetent,
        SKIP_RESTART: "0",
      };

      // First run: auto-detects nginx:nginx and passes logrotate -d
      const firstSync = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: rhelEnv,
        encoding: "utf8",
      });
      expect(firstSync.status, firstSync.stderr + firstSync.stdout).toBe(0);
      const renderedConf = readFileSync(logrotateTarget, "utf8");
      expect(renderedConf).toContain("su nginx nginx");
      expect(renderedConf).toContain("create 0640 nginx nginx");
      expect(renderedConf).not.toContain("www-data");

      // Second run: idempotent, skips logrotate -d
      writeFileSync(logFile, "", "utf8");
      const secondSync = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: rhelEnv,
        encoding: "utf8",
      });
      expect(secondSync.status, secondSync.stderr + secondSync.stdout).toBe(0);
      expect(readFileSync(logFile, "utf8").trim()).toBe("");
      expect(secondSync.stdout).toContain("logrotate 配置未变化");

      // Third run: explicit LOGROTATE_USER / LOGROTATE_GROUP overrides auto-detection
      const overrideSync = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: {
          ...rhelEnv,
          LOGROTATE_USER: "opsuser",
          LOGROTATE_GROUP: "opsgroup",
        },
        encoding: "utf8",
      });
      expect(overrideSync.status, overrideSync.stderr + overrideSync.stdout).toBe(0);
      const overrideConf = readFileSync(logrotateTarget, "utf8");
      expect(overrideConf).toContain("su opsuser opsgroup");
      expect(overrideConf).toContain("create 0640 opsuser opsgroup");
    });

    it("auto-detects RHEL/CentOS /etc/nginx/conf.d/ layout, preserves existing TLS certificate paths, and remains idempotent", () => {
      const workDir = createTempDir("trieduos-rhel-nginx-");
      const etcDir = join(workDir, "etc");
      const binDir = join(workDir, "bin");
      const logFile = join(workDir, "cmds.log");
      const nginxConfD = join(etcDir, "nginx/conf.d");
      const nginxMainConf = join(etcDir, "nginx/nginx.conf");
      mkdirSync(nginxConfD, { recursive: true });
      mkdirSync(join(etcDir, "systemd/journald.conf.d"), { recursive: true });
      mkdirSync(join(etcDir, "logrotate.d"), { recursive: true });
      mkdirSync(binDir, { recursive: true });

      // Simulate RHEL nginx.conf that includes conf.d/*.conf and NOT sites-enabled
      writeFileSync(
        nginxMainConf,
        `user nginx;\nhttp {\n    include /etc/nginx/conf.d/*.conf;\n}\n`,
        "utf8",
      );

      // Existing production vhost in conf.d with custom TLS certificate paths and missing proxy_hide_header
      const existingVhost = join(nginxConfD, "eduos.conf");
      const initialVhostContent = [
        "server {",
        "    listen 443 ssl;",
        "    server_name eduos.297782.xyz;",
        "    ssl_certificate     /etc/nginx/ssl/custom-eduos.fullchain.pem;",
        "    ssl_certificate_key /etc/nginx/ssl/custom-eduos.privkey.pem;",
        "    location / { proxy_pass http://127.0.0.1:8787; }",
        "}",
        "",
      ].join("\n");
      writeFileSync(existingVhost, initialVhostContent, "utf8");

      const journaldTarget = join(etcDir, "systemd/journald.conf.d/trieduos.conf");
      const logrotateTarget = join(etcDir, "logrotate.d/trieduos-nginx");

      const fakeNginx = join(binDir, "nginx");
      const fakeSystemctl = join(binDir, "systemctl");
      const fakeLogrotate = join(binDir, "logrotate");

      makeExecutableScript(
        fakeNginx,
        `echo "nginx $*" >> "${logFile}"
if [[ "\${FAKE_NGINX_FAIL:-0}" == "1" ]]; then
  echo "nginx: [emerg] cannot load certificate /bad/path.pem" >&2
  exit 1
fi`,
      );
      makeExecutableScript(fakeSystemctl, `echo "systemctl $*" >> "${logFile}"`);
      makeExecutableScript(fakeLogrotate, `echo "logrotate $*" >> "${logFile}"`);

      // Explicitly omit NGINX_SITE_AVAILABLE and NGINX_SITE_ENABLED to trigger RHEL auto-detection
      const rhelEnv: Record<string, string | undefined> = {
        ...process.env,
        APP_DIR: join(workDir, "app"),
        APP_DOMAIN: "eduos.297782.xyz",
        DEPLOY_TEMPLATE_DIR: resolve(ROOT, "deploy/baremetal"),
        NGINX_MAIN_CONF: nginxMainConf,
        NGINX_CONF_D_DIR: nginxConfD,
        JOURNALD_CONF_TARGET: journaldTarget,
        LOGROTATE_CONF_TARGET: logrotateTarget,
        NGINX_BIN: fakeNginx,
        SYSTEMCTL_BIN: fakeSystemctl,
        LOGROTATE_BIN: fakeLogrotate,
        SKIP_RESTART: "0",
      };
      delete rhelEnv.NGINX_SITE_AVAILABLE;
      delete rhelEnv.NGINX_SITE_ENABLED;

      // Case 1: nginx -t fails -> emits error details to stderr, rolls back conf.d/eduos.conf, never reloads
      const failRes = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: { ...rhelEnv, FAKE_NGINX_FAIL: "1" },
        encoding: "utf8",
      });
      expect(failRes.status).toBe(1);
      expect(failRes.stderr).toContain("cannot load certificate /bad/path.pem");
      expect(readFileSync(existingVhost, "utf8")).toBe(initialVhostContent);
      expect(readFileSync(logFile, "utf8")).not.toContain("systemctl reload nginx");

      // Case 2: nginx -t succeeds -> updates conf.d/eduos.conf with proxy_hide_header while preserving custom TLS paths
      writeFileSync(logFile, "", "utf8");
      const okRes = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: rhelEnv,
        encoding: "utf8",
      });
      expect(okRes.status, okRes.stderr + okRes.stdout).toBe(0);
      expect(okRes.stdout).toContain("检测到 RHEL/conf.d Nginx 配置布局");
      const updatedVhost = readFileSync(existingVhost, "utf8");
      expect(updatedVhost).toContain("proxy_hide_header X-Frame-Options;");
      expect(updatedVhost).toContain("ssl_certificate     /etc/nginx/ssl/custom-eduos.fullchain.pem;");
      expect(updatedVhost).toContain("ssl_certificate_key /etc/nginx/ssl/custom-eduos.privkey.pem;");
      expect(updatedVhost).not.toContain("/etc/letsencrypt/live/eduos.297782.xyz/");
      expect(existsSync(join(etcDir, "nginx/sites-enabled"))).toBe(false);
      expect(readFileSync(logFile, "utf8")).toContain("systemctl reload nginx");

      // Case 3: second run is idempotent -> skips reload when unchanged
      writeFileSync(logFile, "", "utf8");
      const idemRes = spawnSync("bash", [DEPLOY_SCRIPT, "--sync-host-configs-only"], {
        cwd: ROOT,
        env: rhelEnv,
        encoding: "utf8",
      });
      expect(idemRes.status, idemRes.stderr + idemRes.stdout).toBe(0);
      expect(readFileSync(logFile, "utf8").trim()).toBe("");
      expect(idemRes.stdout).toContain("Nginx 配置未变化");
    });
  });

  describe("5. GitHub Actions workflow contracts", () => {
    it("configures ci.yml with availability-only trirole-smoke and non-blocking trirole-contrast-audit", () => {
      const ci = readFileSync(CI_WORKFLOW, "utf8");
      expect(ci).toContain("SMOKE_MODE: availability");
      expect(ci).toContain('SMOKE_CHECK_CONTRAST: "0"');
      expect(ci).toContain('SMOKE_FAIL_ON_CONTRAST: "0"');
      expect(ci).toContain("trirole-contrast-audit:");
      expect(ci).toContain("continue-on-error: true");
      expect(ci).toContain("npm run test:smoke:contrast");
      expect(ci).toContain("ci-trirole-contrast-artifacts");
    });

    it("configures deploy-baremetal.yml without || true on rollback reverify, with header dedup check and alerts", () => {
      const deploy = readFileSync(DEPLOY_WORKFLOW, "utf8");
      expect(deploy).not.toContain("test:smoke:live || true");
      expect(deploy).toContain("node scripts/check-security-headers.mjs https://eduos.297782.xyz/api/health");
      expect(deploy).toContain("SMOKE_MODE: availability");
      expect(deploy).toContain("node scripts/smoke-alert.mjs");
      expect(deploy).toContain("incident/deploy-rollback");
      expect(deploy).toContain("ALERT_WEBHOOK_URL");
    });

    it("configures live-smoke-monitor.yml with availability mode, failure alert, and recovery issue closure", () => {
      const monitor = readFileSync(MONITOR_WORKFLOW, "utf8");
      expect(monitor).toContain("SMOKE_MODE: availability");
      expect(monitor).toContain('SMOKE_CHECK_CONTRAST: "0"');
      expect(monitor).toContain('SMOKE_FAIL_ON_CONTRAST: "0"');
      expect(monitor).toContain("incident/live-smoke");
      expect(monitor).toContain("--status failure");
      expect(monitor).toContain("--status recovered");
      expect(monitor).toContain("issues: write");
    });
  });
});
