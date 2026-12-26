import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildAgentScopeKey } from "../src/client/lib/agent-store";
import {
  DEFAULT_MAX_CHAT_IMAGE_BYTES,
  extractImageFilesFromDataTransfer,
  formatAttachmentSize,
  getDefaultImagePrompt,
  toAttachmentPayloads,
  validateChatImageFile,
} from "../src/client/lib/chat-attachments";
import {
  buildAgentDraftStorageKey,
  buildTutorDraftStorageKey,
  CHAT_DRAFT_KEY_PREFIX,
  clearAllChatDrafts,
  clearAllMemoryChatDrafts,
  clearChatDraft,
  createDebouncedDraftWriter,
  readChatDraft,
  writeChatDraft,
} from "../src/client/lib/chat-draft-storage";
import {
  clearSensitiveClientStorage,
  isSensitiveLocalStorageKey,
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

function createThrowingStorage(errorName = "QuotaExceededError"): Storage {
  const err = new Error(errorName);
  err.name = errorName;
  return {
    get length() {
      throw err;
    },
    clear() {
      throw err;
    },
    getItem() {
      throw err;
    },
    key() {
      throw err;
    },
    removeItem() {
      throw err;
    },
    setItem() {
      throw err;
    },
  } as unknown as Storage;
}

afterEach(() => {
  vi.useRealTimers();
  clearAllMemoryChatDrafts();
});

describe("chat-draft-storage: scoped draft persistence & isolation", () => {
  it("persists and restores agent drafts across simulated page reload and clears on send", () => {
    const local = createMemoryStorage();
    const scopeKey = buildAgentScopeKey("teacher_1", "teacher");
    const draftKey = buildAgentDraftStorageKey(scopeKey);

    writeChatDraft(draftKey, "请帮我生成八年级物理浮力探究实验教案", local);
    // Simulate reload: read back from persisted storage
    expect(readChatDraft(draftKey, local)).toBe("请帮我生成八年级物理浮力探究实验教案");

    // Clearing after send removes the key
    clearChatDraft(draftKey, local);
    expect(readChatDraft(draftKey, local)).toBe("");
    expect(local.getItem(draftKey)).toBeNull();
  });

  it("strictly isolates drafts across users, roles, parent children, and tutor sessions", () => {
    const local = createMemoryStorage();

    const teacherKey = buildAgentDraftStorageKey(buildAgentScopeKey("u_teacher", "teacher"));
    const studentKey = buildAgentDraftStorageKey(buildAgentScopeKey("u_student", "student"));
    const parentChildA = buildAgentDraftStorageKey(
      buildAgentScopeKey("u_parent", "parent", "child_a"),
    );
    const parentChildB = buildAgentDraftStorageKey(
      buildAgentScopeKey("u_parent", "parent", "child_b"),
    );
    const tutorSession1 = buildTutorDraftStorageKey(
      buildAgentScopeKey("u_student", "student"),
      "sess_math_1",
    );
    const tutorSession2 = buildTutorDraftStorageKey(
      buildAgentScopeKey("u_student", "student"),
      "sess_phys_2",
    );

    writeChatDraft(teacherKey, "教师草稿", local);
    writeChatDraft(studentKey, "学生助手草稿", local);
    writeChatDraft(parentChildA, "大宝周报提问", local);
    writeChatDraft(parentChildB, "二宝周报提问", local);
    writeChatDraft(tutorSession1, "二次函数顶点式草稿", local);
    writeChatDraft(tutorSession2, "牛顿第二定律草稿", local);

    expect(readChatDraft(teacherKey, local)).toBe("教师草稿");
    expect(readChatDraft(studentKey, local)).toBe("学生助手草稿");
    expect(readChatDraft(parentChildA, local)).toBe("大宝周报提问");
    expect(readChatDraft(parentChildB, local)).toBe("二宝周报提问");
    expect(readChatDraft(tutorSession1, local)).toBe("二次函数顶点式草稿");
    expect(readChatDraft(tutorSession2, local)).toBe("牛顿第二定律草稿");

    // Clearing one child's draft does not affect sibling child or other accounts
    clearChatDraft(parentChildA, local);
    expect(readChatDraft(parentChildA, local)).toBe("");
    expect(readChatDraft(parentChildB, local)).toBe("二宝周报提问");
    expect(readChatDraft(teacherKey, local)).toBe("教师草稿");
  });

  it("debounces rapid writes, flushes on demand, and cancels on clear", () => {
    vi.useFakeTimers();
    const local = createMemoryStorage();
    const writer = createDebouncedDraftWriter(200, local);
    const key = buildAgentDraftStorageKey("u_1::student::default");

    writer.schedule(key, "第");
    writer.schedule(key, "第一");
    writer.schedule(key, "第一步思路");
    expect(local.getItem(key)).toBeNull();

    vi.advanceTimersByTime(199);
    expect(local.getItem(key)).toBeNull();

    vi.advanceTimersByTime(1);
    expect(local.getItem(key)).toBe("第一步思路");

    // Schedule then flush immediately (e.g. beforeunload / scope switch)
    writer.schedule(key, "更新后的草稿");
    writer.flush();
    expect(local.getItem(key)).toBe("更新后的草稿");

    // Schedule then clear cancels pending write and removes key
    writer.schedule(key, "即将被发送清空");
    writer.clear(key);
    vi.advanceTimersByTime(300);
    expect(local.getItem(key)).toBeNull();
  });

  it("silently falls back to in-memory storage in incognito or QuotaExceededError environments", () => {
    const throwing = createThrowingStorage("QuotaExceededError");
    const key = buildAgentDraftStorageKey("u_incognito::student::default");

    expect(() => writeChatDraft(key, "无痕模式草稿", throwing)).not.toThrow();
    expect(readChatDraft(key, throwing)).toBe("无痕模式草稿");

    expect(() => clearChatDraft(key, throwing)).not.toThrow();
    expect(readChatDraft(key, throwing)).toBe("");

    // Null storage also falls back cleanly
    expect(() => writeChatDraft(key, "内存态草稿", null)).not.toThrow();
    expect(readChatDraft(key, null)).toBe("内存态草稿");
    clearAllChatDrafts(null);
    expect(readChatDraft(key, null)).toBe("");
  });

  it("clears all persisted chat drafts during logout cleanup while preserving theme/locale", () => {
    const key1 = buildAgentDraftStorageKey("u_1::teacher::default");
    const key2 = buildTutorDraftStorageKey("u_2::student::default", "sess_9");
    const local = createMemoryStorage({
      [key1]: "未发送的教师草稿",
      [key2]: "未发送的导师草稿",
      trieduos_locale: "zh-CN",
      trieduos_theme: "dark",
    });

    expect(isSensitiveLocalStorageKey(key1)).toBe(true);
    expect(isSensitiveLocalStorageKey(key2)).toBe(true);
    expect(key1.startsWith(CHAT_DRAFT_KEY_PREFIX)).toBe(true);

    const res = clearSensitiveClientStorage({ localStorage: local, sessionStorage: null });
    expect(local.getItem(key1)).toBeNull();
    expect(local.getItem(key2)).toBeNull();
    expect(local.getItem("trieduos_locale")).toBe("zh-CN");
    expect(local.getItem("trieduos_theme")).toBe("dark");
    expect(res.removedLocalKeys).toContain(key1);
    expect(res.removedLocalKeys).toContain(key2);
  });
});

describe("chat-attachments: image validation, paste extraction, and default prompts", () => {
  it("accepts PNG, JPEG, and WebP within size limit and rejects unsupported formats with Chinese error", () => {
    for (const mime of ["image/png", "image/jpeg", "image/webp"]) {
      const res = validateChatImageFile({ name: "problem.png", type: mime, size: 1024 * 200 });
      expect(res.ok).toBe(true);
    }

    const gifRes = validateChatImageFile({ name: "anim.gif", type: "image/gif", size: 1024 });
    expect(gifRes.ok).toBe(false);
    expect(gifRes.errorCode).toBe("INVALID_IMAGE_FORMAT");
    expect(gifRes.errorMessage).toContain("PNG");

    const pdfRes = validateChatImageFile({
      name: "doc.pdf",
      type: "application/pdf",
      size: 2048,
    });
    expect(pdfRes.ok).toBe(false);
    expect(pdfRes.errorCode).toBe("INVALID_IMAGE_FORMAT");
  });

  it("rejects oversized or empty image files with clear Chinese message", () => {
    const hugeRes = validateChatImageFile({
      name: "huge.jpg",
      type: "image/jpeg",
      size: DEFAULT_MAX_CHAT_IMAGE_BYTES + 1,
    });
    expect(hugeRes.ok).toBe(false);
    expect(hugeRes.errorCode).toBe("IMAGE_TOO_LARGE");
    expect(hugeRes.errorMessage).toContain("上限");

    const emptyRes = validateChatImageFile({
      name: "empty.png",
      type: "image/png",
      size: 0,
    });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.errorCode).toBe("EMPTY_IMAGE");
  });

  it("extracts pasted/dropped files from DataTransfer items or files fallback", () => {
    const fakeFile = new File(["png-bytes"], "screenshot.png", { type: "image/png" });

    const fromItems = extractImageFilesFromDataTransfer({
      items: [
        {
          kind: "string",
          getAsFile: () => null,
        },
        {
          kind: "file",
          getAsFile: () => fakeFile,
        },
      ] as unknown as DataTransferItemList,
      files: [] as unknown as FileList,
    });
    expect(fromItems).toHaveLength(1);
    expect(fromItems[0]).toBe(fakeFile);

    const fromFiles = extractImageFilesFromDataTransfer({
      items: [] as unknown as DataTransferItemList,
      files: [fakeFile] as unknown as FileList,
    });
    expect(fromFiles).toHaveLength(1);
    expect(fromFiles[0]).toBe(fakeFile);
  });

  it("formats attachment sizes, builds payloads, and provides bilingual default prompts", () => {
    expect(formatAttachmentSize(512)).toBe("512 B");
    expect(formatAttachmentSize(2048)).toBe("2.0 KB");
    expect(formatAttachmentSize(2 * 1024 * 1024)).toBe("2.00 MB");

    const payloads = toAttachmentPayloads([
      {
        id: "att_1",
        name: "q1.png",
        mimeType: "image/png",
        sizeBytes: 1200,
        dataUrl: "data:image/png;base64,iVBORw0KGgo=",
      },
    ]);
    expect(payloads).toEqual([
      {
        name: "q1.png",
        mimeType: "image/png",
        dataUrl: "data:image/png;base64,iVBORw0KGgo=",
      },
    ]);

    expect(getDefaultImagePrompt("agent", "zh-CN")).toContain("图片");
    expect(getDefaultImagePrompt("tutor", "zh-CN")).toContain("引导");
    expect(getDefaultImagePrompt("agent", "en")).toContain("image");
    expect(getDefaultImagePrompt("tutor", "en")).toContain("image");
  });
});

describe("ChatComposer & chat entrypoints integration contracts", () => {
  const root = path.resolve(__dirname, "..");

  it("preserves IME composition guards, mention/slash popovers, and wires paste/drop/upload in ChatComposer", () => {
    const composerSrc = readFileSync(
      path.join(root, "src/client/components/chat/ChatComposer.tsx"),
      "utf-8",
    );
    expect(composerSrc).toContain("onPaste={handlePaste}");
    expect(composerSrc).toContain("onDrop={handleDrop}");
    expect(composerSrc).toContain('data-testid="chat-image-upload-btn"');
    expect(composerSrc).toContain('data-testid="chat-attachment-preview-bar"');
    expect(composerSrc).toContain('data-testid="chat-attachment-error"');
    expect(composerSrc).toContain("composingRef.current || e.nativeEvent.isComposing");
    expect(composerSrc).toContain("onKeyDownIntercept");
    expect(composerSrc).toContain("popupSlot");
  });

  it("wires draft persistence and image attachments into GlobalAgentProvider, GlobalAgentDrawer, and SocraticTutorPanel", () => {
    const providerSrc = readFileSync(
      path.join(root, "src/client/agent/GlobalAgentProvider.tsx"),
      "utf-8",
    );
    const drawerSrc = readFileSync(
      path.join(root, "src/client/components/agent/GlobalAgentDrawer.tsx"),
      "utf-8",
    );
    const tutorSrc = readFileSync(
      path.join(root, "src/client/components/student/SocraticTutorPanel.tsx"),
      "utf-8",
    );

    expect(providerSrc).toContain("buildAgentDraftStorageKey");
    expect(providerSrc).toContain("clearAllMemoryChatDrafts");
    expect(providerSrc).toContain("imageDataUrl");
    expect(drawerSrc).toContain("enableImageUpload");
    expect(drawerSrc).toContain("AgentMentionPopover");
    expect(drawerSrc).toContain("AgentSlashCommandPopover");
    expect(tutorSrc).toContain("buildTutorDraftStorageKey");
    expect(tutorSrc).toContain("enableImageUpload");
    expect(tutorSrc).toContain("LazyMathFormulaInput");
  });
});
