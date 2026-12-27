import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildAISettingsStorageKey,
  createDefaultAISettings,
  loadClientAISettings,
  saveClientAISettings,
} from "../src/client/lib/ai-settings";
import {
  buildAgentDraftStorageKey,
  buildTutorDraftStorageKey,
  createDebouncedDraftWriter,
  isChatDraftCancelledForKey,
  isChatDraftCancelledForUser,
  readChatDraft,
  writeChatDraft,
} from "../src/client/lib/chat-draft-storage";
import {
  ACCOUNT_SYNC_STORAGE_KEY,
  AI_SETTINGS_STORAGE_KEY,
  clearSensitiveClientStorage,
  clearSensitiveClientStorageForUser,
  FEATURE_FLAGS_STORAGE_KEY,
  FEATURE_FLAGS_STORAGE_KEY_PREFIX,
  isSensitiveKeyForUser,
  isSensitiveLocalStorageKey,
  PARENT_WEEKLY_CHECKLIST_KEY_PREFIX,
  PENDING_JOIN_CODE_SESSION_KEY,
  STUDENT_DRAFT_KEY_PREFIX,
} from "../src/client/lib/logout-cleanup";
import {
  buildFeatureFlagsStorageKey,
  getFeatureFlags,
  setFeatureFlagOverrides,
} from "../src/client/lib/featureFlags";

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
    expect(
      isSensitiveLocalStorageKey(`${PARENT_WEEKLY_CHECKLIST_KEY_PREFIX}v1:stu_1:rep_1`),
    ).toBe(true);
    expect(isSensitiveLocalStorageKey("trieduos_locale")).toBe(false);
    expect(isSensitiveLocalStorageKey("trieduos_theme")).toBe(false);
  });

  it("clears all trieduos:parent-weekly-checklist:* keys on sign-out while preserving theme and locale", () => {
    const keyV1A = `${PARENT_WEEKLY_CHECKLIST_KEY_PREFIX}v1:usr_student_01:pwr_demo_01`;
    const keyV1B = `${PARENT_WEEKLY_CHECKLIST_KEY_PREFIX}v1:usr_student_02:pwr_demo_02`;
    const local = createMemoryStorage({
      [keyV1A]: JSON.stringify(["tip-0", "tip-1"]),
      [keyV1B]: JSON.stringify(["tip-2"]),
      trieduos_locale: "en",
      trieduos_theme: "dark",
    });

    const result = clearSensitiveClientStorage({
      localStorage: local,
      sessionStorage: createMemoryStorage(),
    });

    expect(local.getItem(keyV1A)).toBeNull();
    expect(local.getItem(keyV1B)).toBeNull();
    expect(result.removedLocalKeys).toContain(keyV1A);
    expect(result.removedLocalKeys).toContain(keyV1B);
    expect(local.getItem("trieduos_locale")).toBe("en");
    expect(local.getItem("trieduos_theme")).toBe("dark");
  });

  it("is wired into App.tsx handleSignOut and resets in-memory AI settings", () => {
    const appPath = path.resolve(process.cwd(), "src/client/App.tsx");
    const source = readFileSync(appPath, "utf8");
    expect(source).toContain('from "./lib/logout-cleanup"');
    expect(source).toContain("clearSensitiveClientStorage()");
    expect(source).toContain("clearSensitiveClientStorageForUser(");
    expect(source).toContain("setAISettings(createDefaultAISettings())");
  });

  it("clears cross-tab account sync key (triedu:account-sync:event) during full sign-out", () => {
    const local = createMemoryStorage({
      [ACCOUNT_SYNC_STORAGE_KEY]: JSON.stringify({
        type: "ACCOUNT_SWITCHED",
        sourceTabId: "tab_1",
        activeUserId: "usr_teacher_01",
        timestamp: Date.now(),
      }),
      trieduos_locale: "zh-CN",
      trieduos_theme: "dark",
    });

    expect(isSensitiveLocalStorageKey(ACCOUNT_SYNC_STORAGE_KEY)).toBe(true);

    const result = clearSensitiveClientStorage({
      localStorage: local,
      sessionStorage: createMemoryStorage(),
    });

    expect(local.getItem(ACCOUNT_SYNC_STORAGE_KEY)).toBeNull();
    expect(result.removedLocalKeys).toContain(ACCOUNT_SYNC_STORAGE_KEY);
    expect(local.getItem("trieduos_locale")).toBe("zh-CN");
    expect(local.getItem("trieduos_theme")).toBe("dark");
  });

  it("clears only the targeted user's sensitive keys (including optional student checklists) while preserving other accounts and UI preferences", () => {
    const user1AI = buildAISettingsStorageKey("u1");
    const user10AI = buildAISettingsStorageKey("u10");
    const user1AssignmentDraft = `${STUDENT_DRAFT_KEY_PREFIX}u1:asg_01`;
    const user10AssignmentDraft = `${STUDENT_DRAFT_KEY_PREFIX}u10:asg_02`;
    const user1AgentDraft = buildAgentDraftStorageKey("u1::student::default");
    const user10AgentDraft = buildAgentDraftStorageKey("u10::teacher::default");
    const user1TutorDraft = buildTutorDraftStorageKey("u1::student::default", "sess_1");
    const user10TutorDraft = buildTutorDraftStorageKey("u10::student::default", "sess_2");
    const linkedChildChecklist = `${PARENT_WEEKLY_CHECKLIST_KEY_PREFIX}v1:stu_child_1:rep_1`;
    const otherChildChecklist = `${PARENT_WEEKLY_CHECKLIST_KEY_PREFIX}v1:stu_child_2:rep_2`;

    expect(isSensitiveKeyForUser(user1AI, "u1")).toBe(true);
    expect(isSensitiveKeyForUser(user10AI, "u1")).toBe(false);
    expect(isSensitiveKeyForUser(user1AssignmentDraft, "u1")).toBe(true);
    expect(isSensitiveKeyForUser(user10AssignmentDraft, "u1")).toBe(false);
    expect(isSensitiveKeyForUser(user1AgentDraft, "u1")).toBe(true);
    expect(isSensitiveKeyForUser(user10AgentDraft, "u1")).toBe(false);
    expect(isSensitiveKeyForUser(user1TutorDraft, "u1")).toBe(true);
    expect(isSensitiveKeyForUser(user10TutorDraft, "u1")).toBe(false);
    expect(
      isSensitiveKeyForUser(linkedChildChecklist, "u1", { studentIds: ["stu_child_1"] }),
    ).toBe(true);
    expect(
      isSensitiveKeyForUser(otherChildChecklist, "u1", { studentIds: ["stu_child_1"] }),
    ).toBe(false);
    expect(isSensitiveKeyForUser("trieduos_locale", "u1")).toBe(false);
    expect(isSensitiveKeyForUser("trieduos_theme", "u1")).toBe(false);

    const local = createMemoryStorage({
      [user1AI]: JSON.stringify({ activeProvider: "openai" }),
      [user10AI]: JSON.stringify({ activeProvider: "gemini" }),
      [user1AssignmentDraft]: "u1 作业草稿",
      [user10AssignmentDraft]: "u10 作业草稿",
      [user1AgentDraft]: "u1 Agent 草稿",
      [user10AgentDraft]: "u10 Agent 草稿",
      [user1TutorDraft]: "u1 Tutor 草稿",
      [user10TutorDraft]: "u10 Tutor 草稿",
      [linkedChildChecklist]: JSON.stringify(["tip-1"]),
      [otherChildChecklist]: JSON.stringify(["tip-2"]),
      trieduos_locale: "zh-CN",
      trieduos_theme: "light",
    });

    const session = createMemoryStorage({
      [user1AI]: JSON.stringify({ providers: { openai: { apiKey: "sk-u1" } } }),
      [user10AI]: JSON.stringify({ providers: { openai: { apiKey: "sk-u10" } } }),
    });

    const result = clearSensitiveClientStorageForUser("u1", {
      localStorage: local,
      sessionStorage: session,
      studentIds: ["stu_child_1"],
    });

    // Targeted user u1 & linked child keys are removed
    expect(local.getItem(user1AI)).toBeNull();
    expect(local.getItem(user1AssignmentDraft)).toBeNull();
    expect(local.getItem(user1AgentDraft)).toBeNull();
    expect(local.getItem(user1TutorDraft)).toBeNull();
    expect(local.getItem(linkedChildChecklist)).toBeNull();
    expect(session.getItem(user1AI)).toBeNull();

    // Prefix-similar other account u10 and global UI preferences remain untouched
    expect(local.getItem(user10AI)).not.toBeNull();
    expect(local.getItem(user10AssignmentDraft)).toBe("u10 作业草稿");
    expect(local.getItem(user10AgentDraft)).toBe("u10 Agent 草稿");
    expect(local.getItem(user10TutorDraft)).toBe("u10 Tutor 草稿");
    expect(local.getItem(otherChildChecklist)).not.toBeNull();
    expect(session.getItem(user10AI)).not.toBeNull();
    expect(local.getItem("trieduos_locale")).toBe("zh-CN");
    expect(local.getItem("trieduos_theme")).toBe("light");

    expect(result.removedLocalKeys).toEqual(
      expect.arrayContaining([
        user1AI,
        user1AssignmentDraft,
        user1AgentDraft,
        user1TutorDraft,
        linkedChildChecklist,
      ]),
    );
    expect(result.removedSessionKeys).toContain(user1AI);
    expect(result.removedSessionKeys).not.toContain(user10AI);
  });

  describe("BYOK AI settings sessionStorage isolation, memory fallback, and legacy localStorage cleanup", () => {
    const prevWindow = (globalThis as { window?: unknown }).window;

    afterEach(() => {
      clearSensitiveClientStorage({ localStorage: null, sessionStorage: null });
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    });

    it("stores BYOK API keys in user-scoped sessionStorage instead of localStorage and purges legacy localStorage keys on load", () => {
      const local = createMemoryStorage({
        [AI_SETTINGS_STORAGE_KEY]: JSON.stringify({
          activeProvider: "openai",
          providers: { openai: { apiKey: "sk-legacy-global" } },
        }),
        [buildAISettingsStorageKey("usr_t1")]: JSON.stringify({
          activeProvider: "openai",
          providers: { openai: { apiKey: "sk-legacy-scoped" } },
        }),
      });
      const session = createMemoryStorage();
      (globalThis as { window?: unknown }).window = {
        localStorage: local,
        sessionStorage: session,
      };

      // Loading purges legacy plaintext keys from localStorage
      const loadedBeforeSave = loadClientAISettings("usr_t1");
      expect(loadedBeforeSave.providers.openai.apiKey).toBe("");
      expect(local.getItem(AI_SETTINGS_STORAGE_KEY)).toBeNull();
      expect(local.getItem(buildAISettingsStorageKey("usr_t1"))).toBeNull();

      // Saving writes exclusively to sessionStorage scoped by userId, never to localStorage
      const cfg = createDefaultAISettings();
      cfg.providers.openai.apiKey = "sk-session-secret-t1";
      saveClientAISettings(cfg, "usr_t1");

      expect(local.getItem(buildAISettingsStorageKey("usr_t1"))).toBeNull();
      expect(local.getItem(AI_SETTINGS_STORAGE_KEY)).toBeNull();
      expect(session.getItem(buildAISettingsStorageKey("usr_t1"))).toContain(
        "sk-session-secret-t1",
      );
      expect(loadClientAISettings("usr_t1").providers.openai.apiKey).toBe("sk-session-secret-t1");
      expect(loadClientAISettings("usr_t2").providers.openai.apiKey).toBe("");
    });

    it("falls back to in-memory storage when sessionStorage throws SecurityError and clears it on per-user cleanup", () => {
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

      (globalThis as { window?: unknown }).window = {
        localStorage: throwingStorage,
        sessionStorage: throwingStorage,
      };

      const cfgA = createDefaultAISettings();
      cfgA.providers.anthropic.apiKey = "sk-ant-memory-a";
      saveClientAISettings(cfgA, "usr_mem_a");

      const cfgB = createDefaultAISettings();
      cfgB.providers.anthropic.apiKey = "sk-ant-memory-b";
      saveClientAISettings(cfgB, "usr_mem_b");

      expect(loadClientAISettings("usr_mem_a").providers.anthropic.apiKey).toBe("sk-ant-memory-a");
      expect(loadClientAISettings("usr_mem_b").providers.anthropic.apiKey).toBe("sk-ant-memory-b");

      // Targeted cleanup clears only usr_mem_a from memory fallback
      clearSensitiveClientStorageForUser("usr_mem_a", {
        localStorage: throwingStorage,
        sessionStorage: throwingStorage,
      });
      expect(loadClientAISettings("usr_mem_a").providers.anthropic.apiKey).toBe("");
      expect(loadClientAISettings("usr_mem_b").providers.anthropic.apiKey).toBe("sk-ant-memory-b");
    });
  });

  describe("debounced chat draft cancellation on logout and unmount", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("cancels pending debounced draft writes for the departing user without affecting other users and prevents post-cleanup re-write", () => {
      vi.useFakeTimers();
      const local = createMemoryStorage();
      const writerA = createDebouncedDraftWriter(250, local);
      const writerB = createDebouncedDraftWriter(250, local);
      const keyA = buildAgentDraftStorageKey("u_departing::student::default");
      const keyB = buildTutorDraftStorageKey("u_staying::student::default", "sess_1");

      writerA.schedule(keyA, "登出前 250ms 内的敏感草稿");
      writerB.schedule(keyB, "其他已保存账号的草稿");

      // Also seed memory fallback for u_departing
      writeChatDraft(keyA, "内存回退草稿", null);

      // Targeted cleanup cancels u_departing's pending timer & memory fallback
      clearSensitiveClientStorageForUser("u_departing", {
        localStorage: local,
        sessionStorage: null,
      });

      expect(isChatDraftCancelledForUser("u_departing")).toBe(true);
      expect(isChatDraftCancelledForKey(keyA)).toBe(true);
      expect(isChatDraftCancelledForUser("u_staying")).toBe(false);

      // Even if unmount/flush runs after cleanup and timers advance past 250ms, u_departing draft is never persisted
      writerA.flush();
      vi.advanceTimersByTime(300);

      expect(local.getItem(keyA)).toBeNull();
      expect(readChatDraft(keyA, local)).toBe("");
      // u_staying's draft timer still completes normally
      expect(local.getItem(keyB)).toBe("其他已保存账号的草稿");
    });

    it("cancels all pending debounced draft writes on full sign-out and verifies unmount uses cancel() in GlobalAgentProvider & SocraticTutorPanel", () => {
      vi.useFakeTimers();
      const local = createMemoryStorage();
      const writer = createDebouncedDraftWriter(250, local);
      const key = buildAgentDraftStorageKey("u_full_logout::teacher::default");

      writer.schedule(key, "全量登出前输入的未落盘草稿");
      clearSensitiveClientStorage({ localStorage: local, sessionStorage: null });

      // Simulate unmount callback after cleanup & timer expiration
      writer.cancel();
      vi.advanceTimersByTime(300);
      expect(local.getItem(key)).toBeNull();

      const agentProviderSource = readFileSync(
        path.resolve(process.cwd(), "src/client/agent/GlobalAgentProvider.tsx"),
        "utf8",
      );
      const tutorPanelSource = readFileSync(
        path.resolve(process.cwd(), "src/client/components/student/SocraticTutorPanel.tsx"),
        "utf8",
      );
      expect(agentProviderSource).toContain("draftWriterRef.current?.cancel()");
      expect(agentProviderSource).toContain("isChatDraftCancelledForUser");
      expect(tutorPanelSource).toContain("draftWriterRef.current?.cancel()");
      expect(tutorPanelSource).toContain("isChatDraftCancelledForKey");
    });
  });

  describe("feature flag storage and runtime cache cleanup on sign-out", () => {
    it("classifies legacy global key and per-user feature flag keys as sensitive and clears them on full sign-out", () => {
      const userAKey = buildFeatureFlagsStorageKey("usr_teacher_a")!;
      const userBKey = buildFeatureFlagsStorageKey("usr_teacher_b")!;

      expect(isSensitiveLocalStorageKey(FEATURE_FLAGS_STORAGE_KEY)).toBe(true);
      expect(isSensitiveLocalStorageKey(userAKey)).toBe(true);
      expect(isSensitiveKeyForUser(userAKey, "usr_teacher_a")).toBe(true);
      expect(isSensitiveKeyForUser(userBKey, "usr_teacher_a")).toBe(false);
      expect(isSensitiveKeyForUser(`${FEATURE_FLAGS_STORAGE_KEY_PREFIX}usr_teacher_a1`, "usr_teacher_a")).toBe(false);

      const local = createMemoryStorage({
        [FEATURE_FLAGS_STORAGE_KEY]: JSON.stringify({ enableOerJsonImport: true }),
        [userAKey]: JSON.stringify({ enableOerJsonImport: true }),
        [userBKey]: JSON.stringify({ enableSchoolAutoSchedule: true }),
        trieduos_locale: "zh-CN",
        trieduos_theme: "light",
      });

      setFeatureFlagOverrides({ enableOerJsonImport: true });
      expect(getFeatureFlags("teacher").enableOerJsonImport).toBe(true);

      const result = clearSensitiveClientStorage({
        localStorage: local,
        sessionStorage: createMemoryStorage(),
      });

      expect(local.getItem(FEATURE_FLAGS_STORAGE_KEY)).toBeNull();
      expect(local.getItem(userAKey)).toBeNull();
      expect(local.getItem(userBKey)).toBeNull();
      expect(result.removedLocalKeys).toEqual(
        expect.arrayContaining([FEATURE_FLAGS_STORAGE_KEY, userAKey, userBKey]),
      );
      // In-memory runtime overrides are also cleared
      expect(getFeatureFlags("teacher").enableOerJsonImport).toBe(false);
      // Non-sensitive UI preferences remain intact
      expect(local.getItem("trieduos_locale")).toBe("zh-CN");
      expect(local.getItem("trieduos_theme")).toBe("light");
    });

    it("clears only departing user feature flag key and legacy global key on per-user sign-out while preserving other accounts", () => {
      const userAKey = buildFeatureFlagsStorageKey("usr_a")!;
      const userBKey = buildFeatureFlagsStorageKey("usr_b")!;
      const local = createMemoryStorage({
        [FEATURE_FLAGS_STORAGE_KEY]: JSON.stringify({ enableOerJsonImport: true }),
        [userAKey]: JSON.stringify({ enableOerJsonImport: true }),
        [userBKey]: JSON.stringify({ enableParentTextbooksNav: true }),
        trieduos_theme: "dark",
      });

      const result = clearSensitiveClientStorageForUser("usr_a", {
        localStorage: local,
        sessionStorage: createMemoryStorage(),
      });

      expect(local.getItem(userAKey)).toBeNull();
      expect(local.getItem(FEATURE_FLAGS_STORAGE_KEY)).toBeNull();
      expect(local.getItem(userBKey)).not.toBeNull();
      expect(local.getItem("trieduos_theme")).toBe("dark");
      expect(result.removedLocalKeys).toEqual(
        expect.arrayContaining([userAKey, FEATURE_FLAGS_STORAGE_KEY]),
      );
      expect(result.removedLocalKeys).not.toContain(userBKey);
    });
  });
});
