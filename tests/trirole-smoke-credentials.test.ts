import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { AuthScreen } from "../src/client/components/AuthScreen";
import { I18nProvider } from "../src/client/i18n/context";
import { ThemeProvider } from "../src/client/theme/context";

const ROOT = resolve(process.cwd());
const SMOKE_SCRIPT = resolve(ROOT, "e2e/trirole-smoke.mjs");
const DEPLOY_WORKFLOW = resolve(ROOT, ".github/workflows/deploy-baremetal.yml");

const ALL_SIX_ENV_KEYS = [
  "SMOKE_TEACHER_EMAIL",
  "SMOKE_TEACHER_PASSWORD",
  "SMOKE_STUDENT_EMAIL",
  "SMOKE_STUDENT_PASSWORD",
  "SMOKE_PARENT_EMAIL",
  "SMOKE_PARENT_PASSWORD",
] as const;

function runSmokeCli(args: string[], extraEnv: Record<string, string | undefined> = {}) {
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("SMOKE_") && k !== "GITHUB_STEP_SUMMARY") {
      cleanEnv[k] = v;
    }
  }
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v !== undefined) {
      cleanEnv[k] = v;
    }
  }

  return spawnSync(process.execPath, [SMOKE_SCRIPT, ...args], {
    cwd: ROOT,
    env: cleanEnv,
    encoding: "utf8",
  });
}

interface ResolvedRoleAuth {
  mode: string;
  email?: string;
  password?: string;
}

interface ResolvedAuthPlan {
  ok: boolean;
  isLive: boolean;
  missingEnvVars: string[];
  roleAuthMap: Record<string, ResolvedRoleAuth>;
  errorMessage: string | null;
}

interface SmokeModuleExports {
  DESKTOP_NAV_SELECTOR: string;
  LOGIN_IDENTIFIER_SELECTOR: string;
  LOGIN_PASSWORD_SELECTOR: string;
  LOGIN_SUBMIT_SELECTOR: string;
  resolveRoleAuthPlan: (
    argv?: string[],
    env?: Record<string, string | undefined>,
  ) => ResolvedAuthPlan;
  loginDemoRole: (
    page: unknown,
    baseUrl: string,
    roleSpec: { role: string; demoButtonPattern: RegExp },
    timeoutMs: number,
    settleMs: number,
  ) => Promise<void>;
}

let resolveRoleAuthPlanFn: SmokeModuleExports["resolveRoleAuthPlan"];
let loginDemoRoleFn: SmokeModuleExports["loginDemoRole"];
let desktopNavSelector: string;
let loginIdentifierSelector: string;
let loginPasswordSelector: string;
let loginSubmitSelector: string;

function evalResolveRoleAuthPlan(
  argv: string[],
  env: Record<string, string | undefined>,
): ResolvedAuthPlan {
  return resolveRoleAuthPlanFn(argv, env);
}

function runDeployPreflightShell(
  workflowContent: string,
  env: Record<string, string | undefined>,
) {
  const stepMatch = workflowContent.match(
    /- name: Post-Deploy Live Tri-Role Smoke[\s\S]*?run: \|\n([\s\S]*?)\n\s+npm run test:smoke:live/,
  );
  expect(stepMatch).not.toBeNull();
  const rawBlock = stepMatch![1];
  const minIndent = rawBlock
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .reduce((min, line) => Math.min(min, line.match(/^ */)?.[0].length ?? 0), Infinity);
  const shellScript = rawBlock
    .split("\n")
    .map((line) => line.slice(minIndent))
    .join("\n");

  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith("SMOKE_")) {
      cleanEnv[k] = v;
    }
  }
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) {
      cleanEnv[k] = v;
    }
  }

  return spawnSync("bash", ["-c", shellScript], {
    cwd: ROOT,
    env: cleanEnv,
    encoding: "utf8",
  });
}

describe("trirole-smoke credential auth & backward compatibility", () => {
  beforeAll(async () => {
    const moduleUrl = pathToFileURL(SMOKE_SCRIPT).href;
    const mod = (await import(moduleUrl)) as SmokeModuleExports;
    resolveRoleAuthPlanFn = mod.resolveRoleAuthPlan;
    loginDemoRoleFn = mod.loginDemoRole;
    desktopNavSelector = mod.DESKTOP_NAV_SELECTOR;
    loginIdentifierSelector = mod.LOGIN_IDENTIFIER_SELECTOR;
    loginPasswordSelector = mod.LOGIN_PASSWORD_SELECTOR;
    loginSubmitSelector = mod.LOGIN_SUBMIT_SELECTOR;
  });

  it("fails fast in --live mode when credential env vars are missing and lists all missing keys", () => {
    const res = runSmokeCli(["--live"]);
    expect(res.status).toBe(1);
    for (const key of ALL_SIX_ENV_KEYS) {
      expect(res.stderr).toContain(key);
    }
  });

  it("fails fast in --live mode and lists only the missing subset of credential env vars", () => {
    const res = runSmokeCli(["--live"], {
      SMOKE_TEACHER_EMAIL: "teacher@example.edu",
      SMOKE_TEACHER_PASSWORD: "Password123!",
      SMOKE_STUDENT_EMAIL: "student@example.edu",
    });
    expect(res.status).toBe(1);
    expect(res.stderr).not.toContain("SMOKE_TEACHER_EMAIL,");
    expect(res.stderr).toContain("SMOKE_STUDENT_PASSWORD");
    expect(res.stderr).toContain("SMOKE_PARENT_EMAIL");
    expect(res.stderr).toContain("SMOKE_PARENT_PASSWORD");
  });

  it("falls back to demo login in non-live mode when no credential env vars are provided", () => {
    const res = runSmokeCli(["--dry-run"]);
    expect(res.status).toBe(0);
    const parsed = JSON.parse(res.stdout) as {
      live: boolean;
      credentialsComplete: boolean;
      missingCredentialEnvVars: string[];
      roles: Array<{ role: string; authMode: string }>;
    };
    expect(parsed.live).toBe(false);
    expect(parsed.credentialsComplete).toBe(true);
    expect(parsed.missingCredentialEnvVars).toEqual([]);
    expect(parsed.roles.map((r) => r.authMode)).toEqual(["demo", "demo", "demo"]);
  });

  it("uses credentials mode in --live dry-run when all 6 credential env vars are provided without leaking passwords", () => {
    const res = runSmokeCli(["--live", "--dry-run"], {
      SMOKE_TEACHER_EMAIL: "teacher@example.edu",
      SMOKE_TEACHER_PASSWORD: "SuperSecretTeacherPwd!",
      SMOKE_STUDENT_EMAIL: "student@example.edu",
      SMOKE_STUDENT_PASSWORD: "SuperSecretStudentPwd!",
      SMOKE_PARENT_EMAIL: "parent@example.edu",
      SMOKE_PARENT_PASSWORD: "SuperSecretParentPwd!",
    });
    expect(res.status).toBe(0);
    expect(res.stdout).not.toContain("SuperSecret");
    const parsed = JSON.parse(res.stdout) as {
      live: boolean;
      credentialsComplete: boolean;
      missingCredentialEnvVars: string[];
      roles: Array<{ role: string; authMode: string }>;
    };
    expect(parsed.live).toBe(true);
    expect(parsed.credentialsComplete).toBe(true);
    expect(parsed.missingCredentialEnvVars).toEqual([]);
    expect(parsed.roles.map((r) => r.authMode)).toEqual([
      "credentials",
      "credentials",
      "credentials",
    ]);
  });

  it("switches a role to credentials mode in non-live mode when its env pair is provided and rejects half-configured pairs", () => {
    const okRes = runSmokeCli(["--dry-run"], {
      SMOKE_TEACHER_EMAIL: "teacher@example.edu",
      SMOKE_TEACHER_PASSWORD: "Password123!",
    });
    expect(okRes.status).toBe(0);
    const parsed = JSON.parse(okRes.stdout) as {
      roles: Array<{ role: string; authMode: string }>;
    };
    expect(parsed.roles).toEqual([
      expect.objectContaining({ role: "teacher", authMode: "credentials" }),
      expect.objectContaining({ role: "student", authMode: "demo" }),
      expect.objectContaining({ role: "parent", authMode: "demo" }),
    ]);

    const halfRes = runSmokeCli([], {
      SMOKE_TEACHER_EMAIL: "teacher@example.edu",
    });
    expect(halfRes.status).toBe(1);
    expect(halfRes.stderr).toContain("SMOKE_TEACHER_PASSWORD");
  });

  it("parses SMOKE_ACCOUNT 3-line format across space, tab, colon, and comma separators with special-character passwords", () => {
    const cases: Array<{
      name: string;
      raw: string;
      expected: Record<"teacher" | "student" | "parent", { email: string; password: string }>;
    }> = [
      {
        name: "space-separated with colons, commas, and spaces in password",
        raw: [
          "teacher@example.edu   T3ach:Pass,with spaces!@#",
          "student@example.edu Stu:d3nt,Pwd 2026!",
          "parent@example.edu P@r,ent:Pwd$%^",
        ].join("\n"),
        expected: {
          teacher: { email: "teacher@example.edu", password: "T3ach:Pass,with spaces!@#" },
          student: { email: "student@example.edu", password: "Stu:d3nt,Pwd 2026!" },
          parent: { email: "parent@example.edu", password: "P@r,ent:Pwd$%^" },
        },
      },
      {
        name: "tab-separated",
        raw: [
          "teacher@example.edu\tTab:Teacher,Pwd!",
          "student@example.edu\tTab:Student,Pwd!",
          "parent@example.edu\tTab:Parent,Pwd!",
        ].join("\n"),
        expected: {
          teacher: { email: "teacher@example.edu", password: "Tab:Teacher,Pwd!" },
          student: { email: "student@example.edu", password: "Tab:Student,Pwd!" },
          parent: { email: "parent@example.edu", password: "Tab:Parent,Pwd!" },
        },
      },
      {
        name: "colon-separated with colons, commas, and spaces in password",
        raw: [
          "teacher@example.edu:Col:on,Pwd 1!",
          "student@example.edu:Col:on,Pwd 2!",
          "parent@example.edu:Col:on,Pwd 3!",
        ].join("\n"),
        expected: {
          teacher: { email: "teacher@example.edu", password: "Col:on,Pwd 1!" },
          student: { email: "student@example.edu", password: "Col:on,Pwd 2!" },
          parent: { email: "parent@example.edu", password: "Col:on,Pwd 3!" },
        },
      },
      {
        name: "comma-separated with commas, colons, and spaces in password",
        raw: [
          "teacher@example.edu,Com,ma:Pwd 1!",
          "student@example.edu, Com,ma:Pwd 2!",
          "parent@example.edu,Com,ma:Pwd 3!",
        ].join("\n"),
        expected: {
          teacher: { email: "teacher@example.edu", password: "Com,ma:Pwd 1!" },
          student: { email: "student@example.edu", password: "Com,ma:Pwd 2!" },
          parent: { email: "parent@example.edu", password: "Com,ma:Pwd 3!" },
        },
      },
    ];

    for (const tc of cases) {
      const plan = evalResolveRoleAuthPlan(["--live"], { SMOKE_ACCOUNT: tc.raw });
      expect(plan.ok, tc.name).toBe(true);
      expect(plan.missingEnvVars, tc.name).toEqual([]);
      expect(plan.roleAuthMap.teacher, tc.name).toEqual({
        mode: "credentials",
        ...tc.expected.teacher,
      });
      expect(plan.roleAuthMap.student, tc.name).toEqual({
        mode: "credentials",
        ...tc.expected.student,
      });
      expect(plan.roleAuthMap.parent, tc.name).toEqual({
        mode: "credentials",
        ...tc.expected.parent,
      });
    }

    const dryRun = runSmokeCli(["--live", "--dry-run"], { SMOKE_ACCOUNT: cases[0].raw });
    expect(dryRun.status).toBe(0);
    expect(dryRun.stdout).not.toContain(cases[0].expected.teacher.password);
    expect(dryRun.stdout).not.toContain(cases[0].expected.student.password);
    expect(dryRun.stdout).not.toContain(cases[0].expected.parent.password);
    const parsed = JSON.parse(dryRun.stdout) as {
      credentialsComplete: boolean;
      roles: Array<{ authMode: string }>;
    };
    expect(parsed.credentialsComplete).toBe(true);
    expect(parsed.roles.map((r) => r.authMode)).toEqual([
      "credentials",
      "credentials",
      "credentials",
    ]);
  });

  it("parses SMOKE_ACCOUNT 6-line format with blank lines, whitespace, and CRLF line endings", () => {
    const raw = [
      "",
      "  teacher@example.edu  ",
      "  SixLine:Teacher,Pwd 1!  ",
      "",
      "student@example.edu",
      "SixLine:Student,Pwd 2!",
      "   ",
      "parent@example.edu",
      "SixLine:Parent,Pwd 3!",
      "",
    ].join("\r\n");

    const plan = evalResolveRoleAuthPlan(["--live"], { SMOKE_ACCOUNT: raw });
    expect(plan.ok).toBe(true);
    expect(plan.roleAuthMap.teacher).toEqual({
      mode: "credentials",
      email: "teacher@example.edu",
      password: "SixLine:Teacher,Pwd 1!",
    });
    expect(plan.roleAuthMap.student).toEqual({
      mode: "credentials",
      email: "student@example.edu",
      password: "SixLine:Student,Pwd 2!",
    });
    expect(plan.roleAuthMap.parent).toEqual({
      mode: "credentials",
      email: "parent@example.edu",
      password: "SixLine:Parent,Pwd 3!",
    });

    const dryRun = runSmokeCli(["--live", "--dry-run"], { SMOKE_ACCOUNT: raw });
    expect(dryRun.status).toBe(0);
    expect(dryRun.stdout).not.toContain("SixLine:");
  });

  it("fails fast before launching browser on malformed SMOKE_ACCOUNT without leaking password plaintext", () => {
    const secretToken = "TOP_SECRET_DO_NOT_LEAK_987654!";
    const invalidInputs = [
      // Wrong line count (2 lines)
      `teacher@example.edu ${secretToken}\nstudent@example.edu ${secretToken}`,
      // Wrong line count (4 lines)
      `teacher@example.edu\n${secretToken}\nstudent@example.edu\n${secretToken}`,
      // 3-line format missing password on second line
      `teacher@example.edu ${secretToken}\nstudent@example.edu:\nparent@example.edu ${secretToken}`,
      // 3-line format missing separator on third line
      `teacher@example.edu ${secretToken}\nstudent@example.edu ${secretToken}\nparent@example.edu`,
      // 3-line format invalid email
      `not-an-email ${secretToken}\nstudent@example.edu ${secretToken}\nparent@example.edu ${secretToken}`,
      // 6-line format invalid email on parent line
      `teacher@example.edu\n${secretToken}\nstudent@example.edu\n${secretToken}\ninvalid-parent-email\n${secretToken}`,
    ];

    for (const badAccount of invalidInputs) {
      for (const argv of [["--live"], []]) {
        const plan = evalResolveRoleAuthPlan(argv, { SMOKE_ACCOUNT: badAccount });
        expect(plan.ok).toBe(false);
        expect(plan.errorMessage).toContain("SMOKE_ACCOUNT");
        expect(plan.errorMessage).not.toContain(secretToken);
      }
    }

    const cliLiveRes = runSmokeCli(["--live"], { SMOKE_ACCOUNT: invalidInputs[0] });
    expect(cliLiveRes.status).toBe(1);
    expect(cliLiveRes.stderr).toContain("SMOKE_ACCOUNT");
    expect(cliLiveRes.stderr).not.toContain(secretToken);
    expect(cliLiveRes.stdout).not.toContain(secretToken);

    const cliLocalRes = runSmokeCli([], { SMOKE_ACCOUNT: invalidInputs[2] });
    expect(cliLocalRes.status).toBe(1);
    expect(cliLocalRes.stderr).toContain("SMOKE_ACCOUNT");
    expect(cliLocalRes.stderr).not.toContain(secretToken);
    expect(cliLocalRes.stdout).not.toContain(secretToken);
  });

  it("prioritizes all 6 individual SMOKE_* env vars over SMOKE_ACCOUNT and keeps whitespace SMOKE_ACCOUNT fallback", () => {
    const plan = evalResolveRoleAuthPlan(["--live"], {
      SMOKE_TEACHER_EMAIL: "env-teacher@example.edu",
      SMOKE_TEACHER_PASSWORD: "EnvTeacherPassword!",
      SMOKE_STUDENT_EMAIL: "env-student@example.edu",
      SMOKE_STUDENT_PASSWORD: "EnvStudentPassword!",
      SMOKE_PARENT_EMAIL: "env-parent@example.edu",
      SMOKE_PARENT_PASSWORD: "EnvParentPassword!",
      SMOKE_ACCOUNT: [
        "acct-teacher@example.edu AcctTeacherPwd!",
        "acct-student@example.edu AcctStudentPwd!",
        "acct-parent@example.edu AcctParentPwd!",
      ].join("\n"),
    });

    expect(plan.ok).toBe(true);
    expect(plan.roleAuthMap.teacher).toEqual({
      mode: "credentials",
      email: "env-teacher@example.edu",
      password: "EnvTeacherPassword!",
    });
    expect(plan.roleAuthMap.student).toEqual({
      mode: "credentials",
      email: "env-student@example.edu",
      password: "EnvStudentPassword!",
    });
    expect(plan.roleAuthMap.parent).toEqual({
      mode: "credentials",
      email: "env-parent@example.edu",
      password: "EnvParentPassword!",
    });

    const whitespaceFallback = evalResolveRoleAuthPlan([], {
      SMOKE_ACCOUNT: "   \r\n\t  ",
    });
    expect(whitespaceFallback.ok).toBe(true);
    expect(whitespaceFallback.roleAuthMap.teacher.mode).toBe("demo");
    expect(whitespaceFallback.roleAuthMap.student.mode).toBe("demo");
    expect(whitespaceFallback.roleAuthMap.parent.mode).toBe("demo");
  });

  it("passes all 6 SMOKE_* GitHub Secrets and SMOKE_ACCOUNT in deploy-baremetal.yml with dual-mode preflight validation", () => {
    const workflow = readFileSync(DEPLOY_WORKFLOW, "utf8");
    for (const key of ALL_SIX_ENV_KEYS) {
      expect(workflow).toContain(`${key}: \${{ secrets.${key} }}`);
    }
    expect(workflow).toContain("MISSING_SECRETS");
    expect(workflow).toContain("npm run test:smoke:live");

    // Verify SMOKE_ACCOUNT is passed in both Post-Deploy Live Tri-Role Smoke and Auto-Rollback steps
    const smokeAccountMatches = workflow.match(/SMOKE_ACCOUNT: \$\{\{ secrets\.SMOKE_ACCOUNT \}\}/g);
    expect(smokeAccountMatches?.length).toBeGreaterThanOrEqual(2);

    const postDeployBlock = workflow.slice(
      workflow.indexOf("- name: Post-Deploy Live Tri-Role Smoke"),
      workflow.indexOf("- name: Upload Post-Deploy Smoke Artifacts"),
    );
    expect(postDeployBlock).toContain("SMOKE_ACCOUNT: ${{ secrets.SMOKE_ACCOUNT }}");

    const rollbackBlock = workflow.slice(
      workflow.indexOf("- name: Auto-Rollback on Post-Deploy Smoke Failure"),
      workflow.indexOf("- name: Upload Post-Rollback Smoke Artifacts"),
    );
    expect(rollbackBlock).toContain("SMOKE_ACCOUNT: ${{ secrets.SMOKE_ACCOUNT }}");

    // Verify preflight shell gate: passes with SMOKE_ACCOUNT alone, passes with 6 secrets alone, fails when neither set
    const withSmokeAccountOnly = runDeployPreflightShell(workflow, {
      SMOKE_ACCOUNT: "t@e.cn p1\ns@e.cn p2\np@e.cn p3",
    });
    expect(withSmokeAccountOnly.status).toBe(0);

    const withSixSecretsOnly = runDeployPreflightShell(workflow, {
      SMOKE_TEACHER_EMAIL: "t@e.cn",
      SMOKE_TEACHER_PASSWORD: "p1",
      SMOKE_STUDENT_EMAIL: "s@e.cn",
      SMOKE_STUDENT_PASSWORD: "p2",
      SMOKE_PARENT_EMAIL: "p@e.cn",
      SMOKE_PARENT_PASSWORD: "p3",
    });
    expect(withSixSecretsOnly.status).toBe(0);

    const withNothing = runDeployPreflightShell(workflow, {
      SMOKE_ACCOUNT: "   \n  ",
    });
    expect(withNothing.status).toBe(1);
    expect(withNothing.stdout).toContain("SMOKE_ACCOUNT");
    expect(withNothing.stdout).toContain("SMOKE_TEACHER_EMAIL");
  });

  it("uses unified DESKTOP_NAV_SELECTOR supporting both sidebar and parent topbar across login and entry inspection", () => {
    expect(desktopNavSelector).toBe("aside nav, header nav[data-testid='parent-desktop-nav']");

    const scriptContent = readFileSync(SMOKE_SCRIPT, "utf8");
    expect(scriptContent).not.toMatch(/locator\(["']aside nav["']\)/);
    const usages = scriptContent.match(/page\.locator\(DESKTOP_NAV_SELECTOR\)/g) ?? [];
    expect(usages.length).toBe(3);
  });

  it("keeps login form locator contract aligned between AuthScreen and trirole-smoke (supporting email, phone, and student ID)", () => {
    // 1. trirole-smoke exports and uses resilient login selectors instead of hardcoded form input[type="email"]
    expect(loginIdentifierSelector).toContain('form input[data-testid="auth-login-identifier-input"]');
    expect(loginIdentifierSelector).toContain('form input[name="identifier"]');
    expect(loginIdentifierSelector).toContain('form input[name="email"]');
    expect(loginIdentifierSelector).toContain('form input[autocomplete="username"]');
    expect(loginIdentifierSelector).toContain('form input[type="email"]');
    expect(loginIdentifierSelector).toContain('form input[type="text"]');

    expect(loginPasswordSelector).toContain('form input[data-testid="auth-login-password-input"]');
    expect(loginPasswordSelector).toContain('form input[name="password"]');
    expect(loginPasswordSelector).toContain('form input[type="password"]');
    expect(loginPasswordSelector).toContain('form input[autocomplete="current-password"]');

    expect(loginSubmitSelector).toContain('form button[data-testid="auth-login-submit"]');
    expect(loginSubmitSelector).toContain('form button[type="submit"]');

    const scriptContent = readFileSync(SMOKE_SCRIPT, "utf8");
    expect(scriptContent).not.toMatch(/page\.locator\(['"]form input\[type="email"\]['"]\)/);
    expect(scriptContent).toContain("page.locator(LOGIN_IDENTIFIER_SELECTOR)");
    expect(scriptContent).toContain("page.locator(LOGIN_PASSWORD_SELECTOR)");
    expect(scriptContent).toContain("page.locator(LOGIN_SUBMIT_SELECTOR)");

    // 2. AuthScreen in login mode renders semantic testids/names matching the smoke selectors
    const loginHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ThemeProvider,
          null,
          createElement(AuthScreen, {
            onAuthenticated: () => {},
            initialMode: "login",
          }),
        ),
      ),
    );
    expect(loginHtml).toContain('data-testid="auth-login-identifier-input"');
    expect(loginHtml).toContain('name="identifier"');
    expect(loginHtml).toMatch(/autocomplete="username"/i);
    expect(loginHtml).toContain('data-testid="auth-login-password-input"');
    expect(loginHtml).toContain('name="password"');
    expect(loginHtml).toContain('data-testid="auth-login-submit"');
  });

  it("waits for AuthScreen mount before expanding collapsed demo-accounts toggle in loginDemoRole", async () => {
    let toggleMounted = false;
    let demoExpanded = false;
    let toggleClicks = 0;
    let demoClicks = 0;

    const demoToggleLocator = {
      isVisible: async () => toggleMounted,
      click: async () => {
        toggleClicks += 1;
        demoExpanded = true;
      },
      waitFor: async () => {
        if (!toggleMounted) throw new Error("toggle not mounted");
      },
    };

    const demoBtnLocator = {
      first() {
        return this;
      },
      or() {
        return {
          first() {
            return {
              waitFor: async () => {
                // Simulate React mounting AuthScreen asynchronously after domcontentloaded
                await new Promise((r) => setTimeout(r, 15));
                toggleMounted = true;
              },
            };
          },
        };
      },
      isVisible: async () => demoExpanded,
      waitFor: async () => {
        if (!demoExpanded) {
          throw new Error("demo button stayed hidden behind collapsed details");
        }
      },
      click: async () => {
        demoClicks += 1;
      },
    };

    const desktopNavLocator = {
      first() {
        return this;
      },
      waitFor: async () => {},
    };

    const fakePage = {
      goto: async () => {},
      getByTestId: (id: string) => {
        expect(id).toBe("auth-demo-accounts-toggle");
        return demoToggleLocator;
      },
      getByRole: () => demoBtnLocator,
      locator: () => desktopNavLocator,
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
    };

    await loginDemoRoleFn(
      fakePage,
      "http://127.0.0.1:8787",
      { role: "teacher", demoButtonPattern: /演示教师|Demo Teacher/i },
      5000,
      10,
    );

    expect(toggleClicks).toBe(1);
    expect(demoClicks).toBe(1);
  });

  it("clicks standalone demo button directly in loginDemoRole when sandbox disclosure toggle is absent", async () => {
    let demoVisible = false;
    let toggleClicks = 0;
    let demoClicks = 0;

    const demoToggleLocator = {
      isVisible: async () => false,
      click: async () => {
        toggleClicks += 1;
      },
    };

    const demoBtnLocator = {
      first() {
        return this;
      },
      or() {
        return {
          first() {
            return {
              waitFor: async () => {
                await new Promise((r) => setTimeout(r, 10));
                demoVisible = true;
              },
            };
          },
        };
      },
      isVisible: async () => demoVisible,
      waitFor: async () => {
        if (!demoVisible) throw new Error("demo button not visible");
      },
      click: async () => {
        demoClicks += 1;
      },
    };

    const fakePage = {
      goto: async () => {},
      getByTestId: () => demoToggleLocator,
      getByRole: () => demoBtnLocator,
      locator: () => ({ first: () => ({ waitFor: async () => {} }) }),
      waitForLoadState: async () => {},
      waitForTimeout: async () => {},
    };

    await loginDemoRoleFn(
      fakePage,
      "http://127.0.0.1:8787",
      { role: "student", demoButtonPattern: /演示学生|Demo Student/i },
      5000,
      10,
    );

    expect(toggleClicks).toBe(0);
    expect(demoClicks).toBe(1);
  });
});
