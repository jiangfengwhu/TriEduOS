import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  AccountSwitcherSection,
  buildEffectiveAccountList,
} from "../src/client/components/AccountSwitcherSection";
import { AddAccountModal } from "../src/client/components/AddAccountModal";
import { I18nProvider } from "../src/client/i18n/context";
import { en as enDictionary } from "../src/client/i18n/dictionaries/en";
import { zhCN as zhCNDictionary } from "../src/client/i18n/dictionaries/zh-CN";
import {
  ACCOUNT_SYNC_STORAGE_KEY,
  broadcastAccountSyncEvent,
  isValidAccountSyncMessage,
  subscribeAccountSync,
  type AccountSyncMessage,
} from "../src/client/lib/account-sync";
import {
  buildAISettingsStorageKey,
  createDefaultAISettings,
  loadClientAISettings,
  saveClientAISettings,
} from "../src/client/lib/ai-settings";
import {
  clearSensitiveClientStorage,
  isSensitiveLocalStorageKey,
} from "../src/client/lib/logout-cleanup";
import { buildWorkspaceUrl, normalizeTabForRole } from "../src/client/lib/url-routing";
import type { AuthUser, SavedAccountItem } from "../src/shared/types";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

const teacherUser: AuthUser = {
  id: "usr_teacher_01",
  schoolId: "sch_triedu_01",
  email: "lin.mei@trieduos.edu",
  displayName: "林梅老师",
  displayNameEn: "Ms. Mei Lin",
  role: "teacher",
  preferredLocale: "zh-CN",
};

const savedAccountsFixture: SavedAccountItem[] = [
  {
    userId: "usr_teacher_01",
    email: "lin.mei@trieduos.edu",
    displayName: "林梅老师",
    displayNameEn: "Ms. Mei Lin",
    role: "teacher",
    schoolId: "sch_triedu_01",
    schoolName: "星辰实验学校",
    schoolNameEn: "Starlight Experimental School",
    isCurrent: true,
    status: "active",
  },
  {
    userId: "usr_parent_02",
    email: "zhou.parent@mingde.edu",
    displayName: "周家长",
    displayNameEn: "Parent Zhou",
    role: "parent",
    schoolId: "sch_mingde_02",
    schoolName: "明德实验中学",
    schoolNameEn: "Mingde Experimental School",
    isCurrent: false,
    status: "active",
  },
  {
    userId: "usr_student_03",
    email: "li.ming@trieduos.edu",
    displayName: "李明",
    displayNameEn: "Ming Li",
    role: "student",
    schoolId: "sch_triedu_01",
    schoolName: "星辰实验学校",
    schoolNameEn: "Starlight Experimental School",
    isCurrent: false,
    status: "expired",
  },
];

describe("Multi-Account Switching UI & Logic", () => {
  it("renders saved accounts with active/expired status badges, school names, role tags, and remove controls only on non-current rows", () => {
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(AccountSwitcherSection, {
          authUser: teacherUser,
          dashboard: null,
          savedAccounts: savedAccountsFixture,
          variant: "menu",
          onSwitchAccount: () => {},
          onAddAccount: () => {},
          onRemoveAccount: () => {},
        }),
      ),
    );

    expect(html).toContain("切换账号");
    expect(html).toContain("林梅老师");
    expect(html).toContain("当前使用");
    expect(html).toContain("周家长");
    expect(html).toContain("明德实验中学");
    expect(html).toContain("李明");
    expect(html).toContain("需重新登录");
    expect(html).toContain("添加其他账号");
    // Current account must not have a remove button; non-current accounts must have remove buttons
    expect(html).not.toContain('data-testid="remove-saved-account-usr_teacher_01"');
    expect(html).toContain('data-testid="remove-saved-account-usr_parent_02"');
    expect(html).toContain('data-testid="remove-saved-account-usr_student_03"');
  });

  it("maintains complete zh-CN and en multi-account translation parity with zero Chinese leakage in English", () => {
    const multiAccountKeys = [
      "switchAccountSection",
      "currentAccountBadge",
      "expiredAccountBadge",
      "addAnotherAccount",
      "addAccountTitle",
      "addAccountSubtitle",
      "addAccountSubmit",
      "addAccountSubmitting",
      "addAccountCancel",
      "addAccountDemoHint",
      "reauthExpiredAccountTitle",
      "reauthExpiredAccountSubtitle",
      "reauthExpiredAccountBanner",
      "removeAccountAriaLabel",
      "signOutCurrentAccount",
      "signOutAllAccounts",
      "signOutAllConfirmTitle",
      "signOutAllConfirmDesc",
      "switchedAccountToast",
      "switchedFromOtherTabToast",
      "signedOutFromOtherTabToast",
      "switchingAccountStatus",
      "removedAccountToast",
      "savedAccountsCountLabel",
    ] as const;

    for (const key of multiAccountKeys) {
      expect(zhCNDictionary.auth[key]).toBeTruthy();
      expect(enDictionary.auth[key]).toBeTruthy();
      expect(enDictionary.auth[key]).not.toMatch(/[\u4e00-\u9fff]/);
    }

    expect(enDictionary.auth.switchAccountSection).toBe("Switch Account");
    expect(enDictionary.auth.currentAccountBadge).toBe("Active");
    expect(enDictionary.auth.expiredAccountBadge).toBe("Sign in required");
    expect(enDictionary.auth.addAnotherAccount).toBe("Add another account");
    expect(enDictionary.errors.ACCOUNT_SESSION_EXPIRED).not.toMatch(/[\u4e00-\u9fff]/);
    expect(enDictionary.errors.ACCOUNT_NOT_FOUND).not.toMatch(/[\u4e00-\u9fff]/);
  });

  it("falls back to current authUser when savedAccounts list has not loaded yet", () => {
    const list = buildEffectiveAccountList(teacherUser, null, []);
    expect(list).toHaveLength(1);
    expect(list[0].userId).toBe(teacherUser.id);
    expect(list[0].isCurrent).toBe(true);
    expect(list[0].status).toBe("active");
  });

  it("renders AddAccountModal in expired-account re-verification mode with prefilled email and warning banner", () => {
    const expiredTarget = savedAccountsFixture[2];
    const html = renderToStaticMarkup(
      React.createElement(
        I18nProvider,
        null,
        React.createElement(AddAccountModal, {
          open: true,
          reauthTarget: expiredTarget,
          onClose: () => {},
          onAccountAdded: () => {},
        }),
      ),
    );

    expect(html).toContain("重新验证账号");
    expect(html).toContain('data-testid="expired-account-reauth-banner"');
    expect(html).toContain("li.ming@trieduos.edu");
    expect(html).toContain("李明");
  });

  it("isolates per-account client AI settings and clears scoped keys on full sign-out while preserving theme/locale", () => {
    const storage = createMemoryStorage();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { localStorage: storage };

    try {
      const teacherCfg = createDefaultAISettings();
      teacherCfg.providers.openai.apiKey = "sk-teacher-secret";
      saveClientAISettings(teacherCfg, "usr_teacher_01");

      const parentCfg = createDefaultAISettings();
      parentCfg.providers.openai.apiKey = "sk-parent-secret";
      saveClientAISettings(parentCfg, "usr_parent_02");

      storage.setItem("trieduos.theme", "dark");
      storage.setItem("trieduos.locale", "en");

      expect(loadClientAISettings("usr_teacher_01").providers.openai.apiKey).toBe(
        "sk-teacher-secret",
      );
      expect(loadClientAISettings("usr_parent_02").providers.openai.apiKey).toBe(
        "sk-parent-secret",
      );
      expect(loadClientAISettings("usr_student_03").providers.openai.apiKey).toBe("");

      expect(isSensitiveLocalStorageKey(buildAISettingsStorageKey("usr_teacher_01"))).toBe(true);
      clearSensitiveClientStorage({ localStorage: storage, sessionStorage: createMemoryStorage() });

      expect(storage.getItem(buildAISettingsStorageKey("usr_teacher_01"))).toBeNull();
      expect(storage.getItem(buildAISettingsStorageKey("usr_parent_02"))).toBeNull();
      expect(storage.getItem("trieduos.theme")).toBe("dark");
      expect(storage.getItem("trieduos.locale")).toBe("en");
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it("resets role-exclusive tabs cleanly when switching roles to prevent 403 or invalid routes", () => {
    expect(normalizeTabForRole("student", "grading")).toBe("overview");
    expect(normalizeTabForRole("parent", "lesson-prep")).toBe("overview");
    expect(normalizeTabForRole("teacher", "mistakes")).toBe("overview");
    expect(buildWorkspaceUrl({ role: "parent", tab: "grading" })).toBe("/parent/overview");
    expect(buildWorkspaceUrl({ role: "student", tab: "admin" })).toBe("/student/overview");
  });

  it("synchronizes account switch and sign-out across tabs via storage event while ignoring self-tab echoes", () => {
    const storage = createMemoryStorage();
    const listeners = new Set<(ev: StorageEvent) => void>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevBC = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;

    // Test storage fallback path deterministically
    (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = undefined;
    (globalThis as { window?: unknown }).window = {
      localStorage: storage,
      addEventListener: (_type: string, fn: (ev: StorageEvent) => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: (ev: StorageEvent) => void) => listeners.delete(fn),
    };

    try {
      const received: AccountSyncMessage[] = [];
      const unsubscribe = subscribeAccountSync((msg) => received.push(msg), {
        tabId: "tab_receiver",
      });

      // Broadcast from another tab
      broadcastAccountSyncEvent({
        type: "ACCOUNT_SWITCHED",
        activeUserId: "usr_parent_02",
        sourceTabId: "tab_sender",
      });
      const raw = storage.getItem(ACCOUNT_SYNC_STORAGE_KEY);
      expect(raw).toBeTruthy();

      // Simulate browser firing storage event in receiver tab
      for (const fn of listeners) {
        fn({ key: ACCOUNT_SYNC_STORAGE_KEY, newValue: raw } as StorageEvent);
      }
      expect(received).toHaveLength(1);
      expect(received[0].type).toBe("ACCOUNT_SWITCHED");
      expect(received[0].activeUserId).toBe("usr_parent_02");

      // Echo from same tab must be ignored
      const selfPayload = JSON.stringify({
        type: "SIGNED_OUT",
        activeUserId: null,
        sourceTabId: "tab_receiver",
        timestamp: Date.now(),
      });
      for (const fn of listeners) {
        fn({ key: ACCOUNT_SYNC_STORAGE_KEY, newValue: selfPayload } as StorageEvent);
      }
      expect(received).toHaveLength(1);

      expect(isValidAccountSyncMessage(null)).toBe(false);
      expect(isValidAccountSyncMessage({ type: "UNKNOWN" })).toBe(false);

      unsubscribe();
      expect(listeners.size).toBe(0);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
      if (prevBC === undefined) {
        delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = prevBC;
      }
    }
  });

  it("delivers BroadcastChannel messages across tabs and deduplicates identical storage echoes", () => {
    const listeners = new Set<(ev: StorageEvent) => void>();
    const channelInstances: Array<{ onmessage: ((ev: MessageEvent) => void) | null }> = [];
    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevBC = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;

    class MockBroadcastChannel {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      constructor(_name: string) {
        channelInstances.push(this);
      }
      postMessage(data: unknown) {
        for (const inst of channelInstances) {
          if (inst !== this && inst.onmessage) {
            inst.onmessage({ data } as MessageEvent);
          }
        }
      }
      close() {
        const idx = channelInstances.indexOf(this);
        if (idx >= 0) channelInstances.splice(idx, 1);
      }
    }

    const storage = createMemoryStorage();
    (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = MockBroadcastChannel;
    (globalThis as { window?: unknown }).window = {
      localStorage: storage,
      addEventListener: (_type: string, fn: (ev: StorageEvent) => void) => listeners.add(fn),
      removeEventListener: (_type: string, fn: (ev: StorageEvent) => void) => listeners.delete(fn),
    };

    try {
      const onMsg = vi.fn();
      const unsubscribe = subscribeAccountSync(onMsg, { tabId: "tab_b" });

      broadcastAccountSyncEvent({
        type: "SIGNED_OUT",
        activeUserId: null,
        sourceTabId: "tab_a",
      });
      // Also fire storage event with the exact same payload -> should be deduplicated!
      const raw = storage.getItem(ACCOUNT_SYNC_STORAGE_KEY);
      for (const fn of listeners) {
        fn({ key: ACCOUNT_SYNC_STORAGE_KEY, newValue: raw } as StorageEvent);
      }

      expect(onMsg).toHaveBeenCalledTimes(1);
      expect(onMsg.mock.calls[0][0].type).toBe("SIGNED_OUT");
      unsubscribe();
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
      if (prevBC === undefined) {
        delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = prevBC;
      }
    }
  });
});
