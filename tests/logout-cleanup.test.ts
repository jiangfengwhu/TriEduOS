import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AI_SETTINGS_STORAGE_KEY,
  clearSensitiveClientStorage,
  isSensitiveLocalStorageKey,
  PENDING_JOIN_CODE_SESSION_KEY,
  STUDENT_DRAFT_KEY_PREFIX,
} from "../src/client/lib/logout-cleanup";

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe("logout-cleanup: shared-device privacy cleanup on sign-out", () => {
  it("removes BYOK AI API keys and all student assignment drafts from localStorage while preserving UI preferences", () => {
    const local = createMemoryStorage({
      [AI_SETTINGS_STORAGE_KEY]: JSON.stringify({
        activeProvider: "openai",
        providers: { openai: { apiKey: "sk-live-secret-123456" } },
      }),
      [`${STUDENT_DRAFT_KEY_PREFIX}stu_1:asg_101`]: JSON.stringify({
        answerText: "学生作业草稿内容",
      }),
      [`${STUDENT_DRAFT_KEY_PREFIX}stu_1:asg_202`]: JSON.stringify({
        answerText: "第二份草稿",
      }),
      trieduos_locale: "zh-CN",
      trieduos_theme: "light",
    });

    const session = createMemoryStorage({
      [PENDING_JOIN_CODE_SESSION_KEY]: "JOIN2026",
      [`${STUDENT_DRAFT_KEY_PREFIX}stu_1:asg_303`]: "session draft",
      temp_token: "abc",
    });

    const result = clearSensitiveClientStorage({
      localStorage: local,
      sessionStorage: session,
    });

    expect(local.getItem(AI_SETTINGS_STORAGE_KEY)).toBeNull();
    expect(local.getItem(`${STUDENT_DRAFT_KEY_PREFIX}stu_1:asg_101`)).toBeNull();
    expect(local.getItem(`${STUDENT_DRAFT_KEY_PREFIX}stu_1:asg_202`)).toBeNull();
    // Non-sensitive UI preferences remain intact
    expect(local.getItem("trieduos_locale")).toBe("zh-CN");
    expect(local.getItem("trieduos_theme")).toBe("light");

    // sessionStorage is completely cleared
    expect(session.length).toBe(0);
    expect(session.getItem(PENDING_JOIN_CODE_SESSION_KEY)).toBeNull();

    expect(result.removedLocalKeys).toContain(AI_SETTINGS_STORAGE_KEY);
    expect(result.removedLocalKeys).toContain(`${STUDENT_DRAFT_KEY_PREFIX}stu_1:asg_101`);
    expect(result.removedLocalKeys).toContain(`${STUDENT_DRAFT_KEY_PREFIX}stu_1:asg_202`);
    expect(result.removedSessionKeys).toHaveLength(3);
  });

  it("handles null or throwing storage gracefully without crashing logout", () => {
    const throwingStorage = {
      get length() {
        throw new Error("SecurityError");
      },
      clear() {
        throw new Error("SecurityError");
      },
      getItem() {
        throw new Error("SecurityError");
      },
      key() {
        throw new Error("SecurityError");
      },
      removeItem() {
        throw new Error("SecurityError");
      },
      setItem() {
        throw new Error("SecurityError");
      },
    } as unknown as Storage;

    expect(() =>
      clearSensitiveClientStorage({ localStorage: null, sessionStorage: null }),
    ).not.toThrow();

    expect(() =>
      clearSensitiveClientStorage({
        localStorage: throwingStorage,
        sessionStorage: throwingStorage,
      }),
    ).not.toThrow();
  });

  it("correctly classifies sensitive vs non-sensitive storage keys", () => {
    expect(isSensitiveLocalStorageKey(AI_SETTINGS_STORAGE_KEY)).toBe(true);
    expect(isSensitiveLocalStorageKey("triedu:draft:u1:a1")).toBe(true);
    expect(isSensitiveLocalStorageKey("trieduos_auth_token")).toBe(true);
    expect(isSensitiveLocalStorageKey("trieduos_locale")).toBe(false);
    expect(isSensitiveLocalStorageKey("trieduos_theme")).toBe(false);
  });

  it("is wired into App.tsx handleSignOut and resets in-memory AI settings", () => {
    const appPath = path.resolve(process.cwd(), "src/client/App.tsx");
    const source = readFileSync(appPath, "utf8");
    expect(source).toContain('from "./lib/logout-cleanup"');
    expect(source).toContain("clearSensitiveClientStorage()");
    expect(source).toContain("setAISettings(createDefaultAISettings())");
  });
});
