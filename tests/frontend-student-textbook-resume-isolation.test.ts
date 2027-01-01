import { afterEach, describe, expect, it } from "vitest";
import {
  buildTextbookResumeStorageKey,
  readTextbookResumeMap,
  saveTextbookResumeState,
  TEXTBOOK_RESUME_STORAGE_KEY,
} from "../src/client/features/student/StudentTextbooksView";
import {
  clearSensitiveClientStorage,
  clearSensitiveClientStorageForUser,
} from "../src/client/lib/logout-cleanup";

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

describe("StudentTextbooksView 教材阅读进度按 userId 隔离与退出清理", () => {
  const originalWindow = globalThis.window;

  function installMockWindow(localStorage = new MemoryStorage()) {
    Object.defineProperty(globalThis, "window", {
      value: {
        localStorage,
        sessionStorage: new MemoryStorage(),
      },
      configurable: true,
      writable: true,
    });
    return localStorage;
  }

  afterEach(() => {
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

  it("buildTextbookResumeStorageKey 严格绑定非空 userId", () => {
    expect(buildTextbookResumeStorageKey(null)).toBeNull();
    expect(buildTextbookResumeStorageKey(undefined)).toBeNull();
    expect(buildTextbookResumeStorageKey("   ")).toBeNull();
    expect(buildTextbookResumeStorageKey("stu-a")).toBe(`${TEXTBOOK_RESUME_STORAGE_KEY}:stu-a`);
  });

  it("学生 A 与学生 B 读写教材阅读进度互不串读，且不读取历史无隔离全局键", () => {
    const localStorage = installMockWindow();

    // 预置历史无隔离旧键，验证不会被任何学生账号读取
    localStorage.setItem(
      TEXTBOOK_RESUME_STORAGE_KEY,
      JSON.stringify({
        "book-math": {
          lastPage: 99,
          totalPages: 120,
          chapterTitle: "旧版遗留章节",
          updatedAt: "2026-03-01T00:00:00Z",
        },
      }),
    );

    saveTextbookResumeState(
      "book-math",
      {
        lastPage: 15,
        totalPages: 120,
        chapterTitle: "第三章 一元一次方程",
        updatedAt: "2026-04-01T10:00:00Z",
      },
      "stu-a",
    );

    // 未传入 userId 时不会写入或读取任何数据
    saveTextbookResumeState(
      "book-math",
      {
        lastPage: 50,
        totalPages: 120,
        updatedAt: "2026-04-01T10:05:00Z",
      },
      null,
    );
    expect(readTextbookResumeMap(null)).toEqual({});

    // 学生 A 可读到自己的进度
    expect(readTextbookResumeMap("stu-a")["book-math"]).toMatchObject({
      lastPage: 15,
      chapterTitle: "第三章 一元一次方程",
    });

    // 学生 B 看不到学生 A 的进度，也看不到旧版全局键
    expect(readTextbookResumeMap("stu-b")).toEqual({});

    // 学生 B 保存自己的进度，不影响学生 A
    saveTextbookResumeState(
      "book-math",
      {
        lastPage: 4,
        totalPages: 120,
        chapterTitle: "第一章 有理数",
        updatedAt: "2026-04-01T11:00:00Z",
      },
      "stu-b",
    );
    expect(readTextbookResumeMap("stu-a")["book-math"]?.lastPage).toBe(15);
    expect(readTextbookResumeMap("stu-b")["book-math"]?.lastPage).toBe(4);
  });

  it("按用户退出清理仅清除目标学生进度与历史旧键，全量退出清理清除全部用户进度并保留主题语言偏好", () => {
    const localStorage = installMockWindow();
    localStorage.setItem("trieduos.theme", "dark");
    localStorage.setItem("trieduos.locale", "zh-CN");
    localStorage.setItem(TEXTBOOK_RESUME_STORAGE_KEY, '{"legacy":{"lastPage":3}}');

    saveTextbookResumeState(
      "book-1",
      { lastPage: 22, totalPages: 100, updatedAt: "2026-04-01T08:00:00Z" },
      "stu-a",
    );
    saveTextbookResumeState(
      "book-1",
      { lastPage: 7, totalPages: 100, updatedAt: "2026-04-01T09:00:00Z" },
      "stu-b",
    );

    clearSensitiveClientStorageForUser("stu-a");

    expect(readTextbookResumeMap("stu-a")).toEqual({});
    expect(localStorage.getItem(TEXTBOOK_RESUME_STORAGE_KEY)).toBeNull();
    expect(readTextbookResumeMap("stu-b")["book-1"]?.lastPage).toBe(7);
    expect(localStorage.getItem("trieduos.theme")).toBe("dark");
    expect(localStorage.getItem("trieduos.locale")).toBe("zh-CN");

    clearSensitiveClientStorage();

    expect(readTextbookResumeMap("stu-b")).toEqual({});
    expect(localStorage.getItem("trieduos.theme")).toBe("dark");
    expect(localStorage.getItem("trieduos.locale")).toBe("zh-CN");
  });
});
