import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ACCOUNT_SYNC_STORAGE_KEY,
  broadcastAccountSyncEvent,
  subscribeAccountSync,
  type AccountSyncMessage,
} from "../src/client/lib/account-sync";
import {
  buildAISettingsStorageKey,
  clearMemoryAISettings,
  createDefaultAISettings,
  loadClientAISettings,
  saveClientAISettings,
} from "../src/client/lib/ai-settings";
import {
  CHAT_DRAFT_KEY_PREFIX,
  clearSensitiveClientStorage,
  clearSensitiveClientStorageForUser,
  FEATURE_FLAGS_STORAGE_KEY_PREFIX,
  RECENT_COMMANDS_STORAGE_PREFIX,
  STUDENT_DRAFT_KEY_PREFIX,
  TEACHER_DRAFT_KEY_PREFIX,
  TEXTBOOK_RESUME_STORAGE_KEY,
  TEXTBOOK_RESUME_STORAGE_KEY_PREFIX,
} from "../src/client/lib/logout-cleanup";

const ROOT = resolve(process.cwd());
const APP_SOURCE = readFileSync(resolve(ROOT, "src/client/App.tsx"), "utf8");

class MemoryStorage implements Storage {
  private readonly store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) ?? null) : null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

class ThrowingStorage implements Storage {
  get length(): number {
    throw new Error("SecurityError: storage unavailable in restricted mode");
  }

  clear(): void {
    throw new Error("SecurityError: storage unavailable in restricted mode");
  }

  getItem(): string | null {
    throw new Error("SecurityError: storage unavailable in restricted mode");
  }

  key(): string | null {
    throw new Error("SecurityError: storage unavailable in restricted mode");
  }

  removeItem(): void {
    throw new Error("SecurityError: storage unavailable in restricted mode");
  }

  setItem(): void {
    throw new Error("QuotaExceededError: storage unavailable in restricted mode");
  }
}

interface MockWindow {
  localStorage: Storage;
  sessionStorage: Storage;
  addEventListener: (type: string, listener: (ev: StorageEvent) => void) => void;
  removeEventListener: (type: string, listener: (ev: StorageEvent) => void) => void;
  dispatchStorageEvent: (key: string, newValue: string | null) => void;
}

function installMockWindow(options?: {
  localStorage?: Storage;
  sessionStorage?: Storage;
}): MockWindow {
  const localStorage = options?.localStorage ?? new MemoryStorage();
  const sessionStorage = options?.sessionStorage ?? new MemoryStorage();
  const listeners = new Set<(ev: StorageEvent) => void>();

  const mockWindow: MockWindow = {
    localStorage,
    sessionStorage,
    addEventListener(type, listener) {
      if (type === "storage") listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === "storage") listeners.delete(listener);
    },
    dispatchStorageEvent(key, newValue) {
      const event = { key, newValue } as StorageEvent;
      for (const listener of listeners) {
        listener(event);
      }
    },
  };

  Object.defineProperty(globalThis, "window", {
    value: mockWindow,
    configurable: true,
    writable: true,
  });

  return mockWindow;
}

describe("多账号隐私清理、工作台状态重置与组件实例隔离（Wave 55E）", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    clearMemoryAISettings();
  });

  afterEach(() => {
    clearMemoryAISettings();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });

  describe("1. 移除已保存账号的定向敏感存储清理与跨标签页 ACCOUNT_REMOVED 同步", () => {
    it("clearSensitiveClientStorageForUser 定向清除目标账号 BYOK 密钥与草稿，同时保留其他账号与主题/排版密度/语言偏好", () => {
      const mockWin = installMockWindow();
      const userA = "u_student_a";
      const userB = "u_student_b";

      // 写入非敏感 UI 偏好
      mockWin.localStorage.setItem("trieduos.theme", "dark");
      mockWin.localStorage.setItem("trieduos.density", "compact");
      mockWin.localStorage.setItem("trieduos.locale", "en");

      // 写入用户 A 与用户 B 的 BYOK 密钥与各类草稿
      const settingsA = createDefaultAISettings();
      settingsA.providers.openai.apiKey = "sk-secret-user-a";
      saveClientAISettings(settingsA, userA);

      const settingsB = createDefaultAISettings();
      settingsB.providers.openai.apiKey = "sk-secret-user-b";
      saveClientAISettings(settingsB, userB);

      mockWin.localStorage.setItem(`${STUDENT_DRAFT_KEY_PREFIX}${userA}:hw1`, "学生A草稿");
      mockWin.localStorage.setItem(`${TEACHER_DRAFT_KEY_PREFIX}${userA}:plan1`, "教师A教案");
      mockWin.localStorage.setItem(`${CHAT_DRAFT_KEY_PREFIX}agent:${userA}::s1`, "用户A对话");
      mockWin.localStorage.setItem(`${FEATURE_FLAGS_STORAGE_KEY_PREFIX}${userA}`, '{"flag":true}');
      mockWin.localStorage.setItem(
        `${RECENT_COMMANDS_STORAGE_PREFIX}:${userA}:student`,
        '[{"id":"cmd1","label":"语文作业","targetTab":"assignments","visitedAt":1}]',
      );
      mockWin.localStorage.setItem(
        `${TEXTBOOK_RESUME_STORAGE_KEY_PREFIX}${userA}`,
        '{"book-1":{"lastPage":12,"totalPages":120,"updatedAt":"2026-04-01T00:00:00Z"}}',
      );
      mockWin.localStorage.setItem(
        TEXTBOOK_RESUME_STORAGE_KEY,
        '{"legacy-book":{"lastPage":8,"totalPages":80,"updatedAt":"2026-03-01T00:00:00Z"}}',
      );

      mockWin.localStorage.setItem(`${STUDENT_DRAFT_KEY_PREFIX}${userB}:hw2`, "学生B草稿");
      mockWin.localStorage.setItem(`${CHAT_DRAFT_KEY_PREFIX}tutor:${userB}::s2`, "用户B对话");
      mockWin.localStorage.setItem(
        `${RECENT_COMMANDS_STORAGE_PREFIX}:${userB}:student`,
        '[{"id":"cmd2","label":"数学作业","targetTab":"assignments","visitedAt":2}]',
      );
      mockWin.localStorage.setItem(
        `${TEXTBOOK_RESUME_STORAGE_KEY_PREFIX}${userB}`,
        '{"book-2":{"lastPage":24,"totalPages":100,"updatedAt":"2026-04-02T00:00:00Z"}}',
      );

      clearSensitiveClientStorageForUser(userA);

      // 用户 A 敏感数据全部清空（含最近命令历史、用户隔离教材进度与历史无隔离旧键）
      expect(loadClientAISettings(userA).providers.openai.apiKey).toBe("");
      expect(mockWin.sessionStorage.getItem(buildAISettingsStorageKey(userA))).toBeNull();
      expect(mockWin.localStorage.getItem(`${STUDENT_DRAFT_KEY_PREFIX}${userA}:hw1`)).toBeNull();
      expect(mockWin.localStorage.getItem(`${TEACHER_DRAFT_KEY_PREFIX}${userA}:plan1`)).toBeNull();
      expect(
        mockWin.localStorage.getItem(`${CHAT_DRAFT_KEY_PREFIX}agent:${userA}::s1`),
      ).toBeNull();
      expect(mockWin.localStorage.getItem(`${FEATURE_FLAGS_STORAGE_KEY_PREFIX}${userA}`)).toBeNull();
      expect(
        mockWin.localStorage.getItem(`${RECENT_COMMANDS_STORAGE_PREFIX}:${userA}:student`),
      ).toBeNull();
      expect(
        mockWin.localStorage.getItem(`${TEXTBOOK_RESUME_STORAGE_KEY_PREFIX}${userA}`),
      ).toBeNull();
      expect(mockWin.localStorage.getItem(TEXTBOOK_RESUME_STORAGE_KEY)).toBeNull();

      // 用户 B 敏感数据与非敏感 UI 偏好完整保留
      expect(loadClientAISettings(userB).providers.openai.apiKey).toBe("sk-secret-user-b");
      expect(mockWin.localStorage.getItem(`${STUDENT_DRAFT_KEY_PREFIX}${userB}:hw2`)).toBe(
        "学生B草稿",
      );
      expect(mockWin.localStorage.getItem(`${CHAT_DRAFT_KEY_PREFIX}tutor:${userB}::s2`)).toBe(
        "用户B对话",
      );
      expect(
        mockWin.localStorage.getItem(`${RECENT_COMMANDS_STORAGE_PREFIX}:${userB}:student`),
      ).toContain("数学作业");
      expect(
        mockWin.localStorage.getItem(`${TEXTBOOK_RESUME_STORAGE_KEY_PREFIX}${userB}`),
      ).toContain("book-2");
      expect(mockWin.localStorage.getItem("trieduos.theme")).toBe("dark");
      expect(mockWin.localStorage.getItem("trieduos.density")).toBe("compact");
      expect(mockWin.localStorage.getItem("trieduos.locale")).toBe("en");
    });

    it("跨标签页广播 ACCOUNT_REMOVED 后，接收端触发定向清理并清除内存回退中的目标账号密钥", () => {
      // 模拟受限隐私模式（sessionStorage 抛错，BYOK 密钥回落到 memoryAISettingsStore）
      const localStore = new MemoryStorage();
      const mockWin = installMockWindow({
        localStorage: localStore,
        sessionStorage: new ThrowingStorage(),
      });

      const userA = "u_removed_1";
      const userB = "u_active_2";

      const settingsA = createDefaultAISettings();
      settingsA.providers.gemini.apiKey = "AIza-user-a-mem-key";
      saveClientAISettings(settingsA, userA);

      const settingsB = createDefaultAISettings();
      settingsB.providers.gemini.apiKey = "AIza-user-b-mem-key";
      saveClientAISettings(settingsB, userB);

      expect(loadClientAISettings(userA).providers.gemini.apiKey).toBe("AIza-user-a-mem-key");

      const received: AccountSyncMessage[] = [];
      const unsubscribe = subscribeAccountSync(
        (msg) => {
          received.push(msg);
          if (msg.type === "ACCOUNT_REMOVED" && msg.removedUserId) {
            clearSensitiveClientStorageForUser(msg.removedUserId);
          }
        },
        { tabId: "tab_receiver" },
      );

      broadcastAccountSyncEvent({
        type: "ACCOUNT_REMOVED",
        activeUserId: userB,
        removedUserId: userA,
        sourceTabId: "tab_sender",
      });

      // 通过 storage 事件投递到另一标签页
      const rawPayload = localStore.getItem(ACCOUNT_SYNC_STORAGE_KEY);
      expect(rawPayload).toBeTruthy();
      mockWin.dispatchStorageEvent(ACCOUNT_SYNC_STORAGE_KEY, rawPayload);

      unsubscribe();

      expect(received).toHaveLength(1);
      expect(received[0].type).toBe("ACCOUNT_REMOVED");
      expect(received[0].removedUserId).toBe(userA);
      expect(loadClientAISettings(userA).providers.gemini.apiKey).toBe("");
      expect(loadClientAISettings(userB).providers.gemini.apiKey).toBe("AIza-user-b-mem-key");
    });

    it("App.tsx 中 handleRemoveSavedAccount 与 subscribeAccountSync 完整接入定向清理、ACCOUNT_REMOVED 广播与 switchedToUser 切换", () => {
      expect(APP_SOURCE).toContain("clearSensitiveClientStorageForUser");

      const removeFnStart = APP_SOURCE.indexOf("const handleRemoveSavedAccount");
      const removeFnEnd = APP_SOURCE.indexOf("const handleSwitchSandboxRole");
      expect(removeFnStart).toBeGreaterThan(-1);
      expect(removeFnEnd).toBeGreaterThan(removeFnStart);
      const removeFnBlock = APP_SOURCE.slice(removeFnStart, removeFnEnd);

      expect(removeFnBlock).toContain("await removeSavedAccount(userId)");
      expect(removeFnBlock).toContain("clearSensitiveClientStorageForUser(userId)");
      expect(removeFnBlock).toContain("clearOfflineQueueForUser(userId)");
      expect(removeFnBlock).toContain('type: "ACCOUNT_REMOVED"');
      expect(removeFnBlock).toContain("removedUserId: userId");
      expect(removeFnBlock).toContain("switchedToUser");

      const syncStart = APP_SOURCE.indexOf("const unsubscribeSync = subscribeAccountSync");
      const syncEnd = APP_SOURCE.indexOf("return () => {", syncStart);
      expect(syncStart).toBeGreaterThan(-1);
      expect(syncEnd).toBeGreaterThan(syncStart);
      const syncBlock = APP_SOURCE.slice(syncStart, syncEnd);

      expect(syncBlock).toContain('message.type === "ACCOUNT_REMOVED"');
      expect(syncBlock).toContain("clearSensitiveClientStorageForUser(message.removedUserId)");
      expect(syncBlock).toContain("clearOfflineQueueForUser(message.removedUserId)");

      const logoutStart = APP_SOURCE.indexOf("const handleLogout = useCallback");
      const logoutEnd = APP_SOURCE.indexOf("const handleLogoutAll = useCallback", logoutStart);
      expect(logoutStart).toBeGreaterThan(-1);
      expect(logoutEnd).toBeGreaterThan(logoutStart);
      const logoutBlock = APP_SOURCE.slice(logoutStart, logoutEnd);
      expect(logoutBlock).toContain("clearOfflineQueueForUser(departingUserId)");

      const switchStart = APP_SOURCE.indexOf("const handleSwitchAccount = useCallback");
      const switchEnd = APP_SOURCE.indexOf("const handleRemoveSavedAccount = useCallback", switchStart);
      expect(switchStart).toBeGreaterThan(-1);
      expect(switchEnd).toBeGreaterThan(switchStart);
      const switchBlock = APP_SOURCE.slice(switchStart, switchEnd);
      expect(switchBlock).toContain("getOfflineQueueItemsForUser(departingUserId)");
      expect(switchBlock).toContain("offlineWriteQueue.replayQueue()");
      expect(switchBlock).toContain("clearOfflineQueueForUser(departingUserId)");
    });
  });

  describe("2. 账号切换同步清空 workspace 与三端工作台 key={user.id} 实例隔离", () => {
    it("handleAuthenticated 与 subscribeAccountSync 跨账号分支同步清空 workspace 与 unreadMessages，且同账号同步避免无谓清空", () => {
      const authFnStart = APP_SOURCE.indexOf("const handleAuthenticated");
      const authFnEnd = APP_SOURCE.indexOf("const handleSwitchAccount");
      expect(authFnStart).toBeGreaterThan(-1);
      expect(authFnEnd).toBeGreaterThan(authFnStart);
      const authFnBlock = APP_SOURCE.slice(authFnStart, authFnEnd);

      const clearWorkspacePos = authFnBlock.indexOf("setWorkspace(null)");
      const clearUnreadPos = authFnBlock.indexOf("setUnreadMessages(0)");
      const refreshWorkspacePos = authFnBlock.indexOf("refreshWorkspace(");
      expect(clearWorkspacePos).toBeGreaterThan(-1);
      expect(clearUnreadPos).toBeGreaterThan(-1);
      expect(refreshWorkspacePos).toBeGreaterThan(clearWorkspacePos);
      expect(refreshWorkspacePos).toBeGreaterThan(clearUnreadPos);

      const syncStart = APP_SOURCE.indexOf("const unsubscribeSync = subscribeAccountSync");
      const syncEnd = APP_SOURCE.indexOf("return () => {", syncStart);
      const syncBlock = APP_SOURCE.slice(syncStart, syncEnd);

      // 仅在 activeUserIdRef.current !== s.user.id 时清空 workspace，避免同账号同步闪烁
      expect(syncBlock).toContain("activeUserIdRef.current !== s.user.id");
      expect(syncBlock).toContain("if (userChanged)");
      expect(syncBlock).toContain("setWorkspace(null)");
      expect(syncBlock).toContain("setUnreadMessages(0)");
    });

    it("StudentWorkbench、ParentWorkbench 与 TeacherWorkbench 均绑定 key={user.id}", () => {
      expect(APP_SOURCE).toMatch(/<StudentWorkbench\s+key=\{user\.id\}/);
      expect(APP_SOURCE).toMatch(/<ParentWorkbench\s+key=\{user\.id\}/);
      expect(APP_SOURCE).toMatch(/<TeacherWorkbench\s+key=\{user\.id\}/);
    });
  });

  describe("3. 401 会话过期与跨标签页 SIGNED_OUT 清理敏感存储", () => {
    it("clearSensitiveClientStorage 在正常及受限隐私模式下均清空 sessionStorage 与 memoryAISettingsStore，同时保留主题、密度与语言偏好", () => {
      const localStore = new MemoryStorage();
      const mockWin = installMockWindow({
        localStorage: localStore,
        sessionStorage: new ThrowingStorage(),
      });

      localStore.setItem("trieduos.theme", "light");
      localStore.setItem("trieduos.density", "calm");
      localStore.setItem("trieduos.locale", "zh-CN");
      localStore.setItem(`${STUDENT_DRAFT_KEY_PREFIX}u1:hw9`, "未提交作业草稿");
      localStore.setItem(`${FEATURE_FLAGS_STORAGE_KEY_PREFIX}u1`, '{"beta":true}');
      localStore.setItem(`${RECENT_COMMANDS_STORAGE_PREFIX}:u1:student`, '[{"id":"c1"}]');
      localStore.setItem(`${TEXTBOOK_RESUME_STORAGE_KEY_PREFIX}u1`, '{"b1":{"lastPage":6}}');
      localStore.setItem(TEXTBOOK_RESUME_STORAGE_KEY, '{"b0":{"lastPage":2}}');

      // 受限模式下 BYOK API Key 落入内存 Map
      const settings = createDefaultAISettings();
      settings.providers.anthropic.apiKey = "sk-ant-secret-key";
      saveClientAISettings(settings, "u1");
      expect(loadClientAISettings("u1").providers.anthropic.apiKey).toBe("sk-ant-secret-key");

      const received: AccountSyncMessage[] = [];
      const unsubscribe = subscribeAccountSync(
        (msg) => {
          received.push(msg);
          if (msg.type === "SIGNED_OUT") {
            clearSensitiveClientStorage();
          }
        },
        { tabId: "tab_other" },
      );

      broadcastAccountSyncEvent({
        type: "SIGNED_OUT",
        activeUserId: null,
        sourceTabId: "tab_logout",
      });
      const rawPayload = localStore.getItem(ACCOUNT_SYNC_STORAGE_KEY);
      expect(rawPayload).toBeTruthy();
      mockWin.dispatchStorageEvent(ACCOUNT_SYNC_STORAGE_KEY, rawPayload);
      unsubscribe();

      expect(received).toHaveLength(1);
      expect(received[0].type).toBe("SIGNED_OUT");

      // 内存密钥与敏感本地键全部清除
      expect(loadClientAISettings("u1").providers.anthropic.apiKey).toBe("");
      expect(localStore.getItem(`${STUDENT_DRAFT_KEY_PREFIX}u1:hw9`)).toBeNull();
      expect(localStore.getItem(`${FEATURE_FLAGS_STORAGE_KEY_PREFIX}u1`)).toBeNull();
      expect(localStore.getItem(`${RECENT_COMMANDS_STORAGE_PREFIX}:u1:student`)).toBeNull();
      expect(localStore.getItem(`${TEXTBOOK_RESUME_STORAGE_KEY_PREFIX}u1`)).toBeNull();
      expect(localStore.getItem(TEXTBOOK_RESUME_STORAGE_KEY)).toBeNull();

      // 非敏感 UI 偏好完好保留
      expect(localStore.getItem("trieduos.theme")).toBe("light");
      expect(localStore.getItem("trieduos.density")).toBe("calm");
      expect(localStore.getItem("trieduos.locale")).toBe("zh-CN");
    });

    it("App.tsx 的会话恢复协调器在无活跃用户或异号/登出分支调用 clearSensitiveClientStorage() 并重置特性开关用户", () => {
      const coordStart = APP_SOURCE.indexOf("setSessionRecoveryCoordinator({");
      const coordEnd = APP_SOURCE.indexOf("});", coordStart);
      expect(coordStart).toBeGreaterThan(-1);
      expect(coordEnd).toBeGreaterThan(coordStart);
      const coordBlock = APP_SOURCE.slice(coordStart, coordEnd);

      expect(coordBlock).toContain("setReauthRequired(true)");
      expect(coordBlock).toContain("clearSensitiveClientStorage()");
      expect(coordBlock).toContain("setActiveFeatureFlagUserId(null)");
      expect(coordBlock).toContain("setWorkspace(null)");
      expect(coordBlock).toContain("setUnreadMessages(0)");

      const reauthStart = APP_SOURCE.indexOf("const handleInPlaceReauthenticated = useCallback");
      const reauthEnd = APP_SOURCE.indexOf("const handleReauthSignOut", reauthStart);
      expect(reauthStart).toBeGreaterThan(-1);
      expect(reauthEnd).toBeGreaterThan(reauthStart);
      const reauthBlock = APP_SOURCE.slice(reauthStart, reauthEnd);
      expect(reauthBlock).toContain("nextUser.id === activeUserIdRef.current");
      expect(reauthBlock).toContain('resolveSessionReauth("recovered")');
      expect(reauthBlock).toContain('resolveSessionReauth("aborted")');
      expect(reauthBlock).toContain("clearSensitiveClientStorage()");

      const syncStart = APP_SOURCE.indexOf("const unsubscribeSync = subscribeAccountSync");
      const syncEnd = APP_SOURCE.indexOf("return () => {", syncStart);
      const syncBlock = APP_SOURCE.slice(syncStart, syncEnd);

      expect(syncBlock).toContain('message.type === "SIGNED_OUT"');
      // SIGNED_OUT 分支与 else 未认证分支均调用 clearSensitiveClientStorage()
      const cleanupMatches = syncBlock.match(/clearSensitiveClientStorage\(\)/g) ?? [];
      expect(cleanupMatches.length).toBeGreaterThanOrEqual(2);
      expect(syncBlock).toContain("setActiveFeatureFlagUserId(null)");
    });
  });
});
