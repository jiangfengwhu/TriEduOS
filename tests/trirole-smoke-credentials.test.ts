import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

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

describe("trirole-smoke credential auth & backward compatibility", () => {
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

  it("passes all 6 SMOKE_* GitHub Secrets in deploy-baremetal.yml with missing-secret guidance", () => {
    const workflow = readFileSync(DEPLOY_WORKFLOW, "utf8");
    for (const key of ALL_SIX_ENV_KEYS) {
      expect(workflow).toContain(`${key}: \${{ secrets.${key} }}`);
    }
    expect(workflow).toContain("MISSING_SECRETS");
    expect(workflow).toContain("npm run test:smoke:live");
  });
});
