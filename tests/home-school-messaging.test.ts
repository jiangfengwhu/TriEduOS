import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { HomeSchoolThreadMessage } from "../src/shared/types";
import {
  applyMessageTranslation,
  applyRecalledMessage,
  canRecallMessage,
  createThreadRequestGuard,
  executeAttachFileFlow,
  executeRecallMessageFlow,
  executeSendMessageFlow,
  executeTranslateMessageFlow,
  formatMessagePreview,
  getDisplayMessageSubject,
  isContainerNearBottom,
  MESSAGE_RECALL_WINDOW_MS,
  type PendingMessageAttachment,
  type VisibleMessageTranslation,
} from "../src/client/hooks/useHomeSchoolMessaging";

function makeMessage(overrides: Partial<HomeSchoolThreadMessage> = {}): HomeSchoolThreadMessage {
  return {
    id: "msg-1",
    classId: "cls-1",
    studentUserId: "stu-1",
    senderId: "user-1",
    senderName: "张老师",
    senderNameEn: "Ms. Zhang",
    senderRole: "teacher",
    recipientId: "user-2",
    recipientName: "李家长",
    recipientNameEn: "Parent Li",
    subject: "期中数学反馈",
    body: "孩子今天课堂表现很积极。",
    readAt: null,
    createdAt: "2026-12-24T10:00:00.000Z",
    attachmentKey: null,
    attachmentName: null,
    attachmentMime: null,
    attachmentSize: null,
    recalledAt: null,
    recalledBy: null,
    isRecalled: false,
    ...overrides,
  };
}

describe("useHomeSchoolMessaging pure helpers", () => {
  it("filters legacy placeholder subjects and trims valid subjects", () => {
    expect(getDisplayMessageSubject("")).toBe("");
    expect(getDisplayMessageSubject("   ")).toBe("");
    expect(getDisplayMessageSubject(null)).toBe("");
    expect(getDisplayMessageSubject("家校沟通")).toBe("");
    expect(getDisplayMessageSubject("家校沟通 / Home-School Message")).toBe("");
    expect(getDisplayMessageSubject("教师家校沟通 / Teacher Update")).toBe("");
    expect(getDisplayMessageSubject("  期中复习提醒  ")).toBe("期中复习提醒");
  });

  it("evaluates 120-second recall window accurately", () => {
    const createdAt = "2026-12-24T10:00:00.000Z";
    const createdMs = new Date(createdAt).getTime();
    const mine = makeMessage({ senderId: "u-me", createdAt });

    expect(canRecallMessage(mine, "u-me", createdMs + MESSAGE_RECALL_WINDOW_MS)).toBe(true);
    expect(canRecallMessage(mine, "u-me", createdMs + MESSAGE_RECALL_WINDOW_MS + 1)).toBe(false);
    expect(canRecallMessage(mine, "u-other", createdMs + 1000)).toBe(false);
    expect(canRecallMessage({ ...mine, isRecalled: true }, "u-me", createdMs + 1000)).toBe(false);
    expect(canRecallMessage({ ...mine, createdAt: "invalid-date" }, "u-me", createdMs)).toBe(false);
  });

  it("formats message preview and checks near-bottom scroll metrics", () => {
    expect(formatMessagePreview({ body: "A".repeat(100), attachmentName: "doc.pdf" })).toBe(
      "A".repeat(80),
    );
    expect(formatMessagePreview({ body: "", attachmentName: "homework.pdf" })).toBe(
      "[homework.pdf]",
    );
    expect(formatMessagePreview({ body: "", attachmentName: null })).toBe("");

    expect(isContainerNearBottom(null)).toBe(true);
    expect(isContainerNearBottom({ scrollHeight: 1000, scrollTop: 500, clientHeight: 400 })).toBe(
      true,
    );
    expect(isContainerNearBottom({ scrollHeight: 1000, scrollTop: 300, clientHeight: 400 })).toBe(
      false,
    );
  });

  it("applies recall and translation updates immutably", () => {
    const m1 = makeMessage({
      id: "m1",
      body: "Hello",
      attachmentKey: "k1",
      attachmentName: "a.png",
      attachmentMime: "image/png",
      attachmentSize: 123,
    });
    const m2 = makeMessage({ id: "m2", body: "Keep me" });

    const afterRecall = applyRecalledMessage([m1, m2], "m1", "2026-12-24T10:01:00.000Z");
    expect(afterRecall[0].isRecalled).toBe(true);
    expect(afterRecall[0].recalledAt).toBe("2026-12-24T10:01:00.000Z");
    expect(afterRecall[0].body).toBe("");
    expect(afterRecall[0].attachmentKey).toBeNull();
    expect(afterRecall[1]).toBe(m2);

    const afterTranslate = applyMessageTranslation([m1, m2], "m1", "zh-CN", "你好");
    expect(afterTranslate[0].translations).toEqual({ "zh-CN": "你好" });
    expect(afterTranslate[1]).toBe(m2);
  });
});

describe("createThreadRequestGuard: abort & race-condition protection", () => {
  it("aborts superseded requests and discards stale responses on rapid contact switch", () => {
    const guard = createThreadRequestGuard();

    const first = guard.begin();
    expect(guard.isCurrent(first)).toBe(true);
    expect(first.signal.aborted).toBe(false);

    // User switches contact before first request settles
    const second = guard.begin();
    expect(first.signal.aborted).toBe(true);
    expect(guard.isCurrent(first)).toBe(false);
    expect(second.signal.aborted).toBe(false);
    expect(guard.isCurrent(second)).toBe(true);

    // Cancel all (e.g. thread cleared) invalidates second as well
    guard.cancelAll();
    expect(second.signal.aborted).toBe(true);
    expect(guard.isCurrent(second)).toBe(false);
  });

  it("propagates external AbortSignal and invalidates silent poll when a newer load starts", () => {
    const guard = createThreadRequestGuard();
    const external = new AbortController();

    const silentToken = guard.begin({ externalSignal: external.signal, abortPrevious: false });
    expect(guard.isCurrent(silentToken)).toBe(true);

    // A newer non-silent switch starts -> silent poll becomes stale even if not aborted by caller
    const nextToken = guard.begin();
    expect(guard.isCurrent(silentToken)).toBe(false);
    expect(guard.isCurrent(nextToken)).toBe(true);

    external.abort();
    expect(silentToken.signal.aborted).toBe(true);
    silentToken.cleanup();
    nextToken.cleanup();
  });
});

describe("useHomeSchoolMessaging async state flows", () => {
  it("validates and uploads attachments cleanly in executeAttachFileFlow", async () => {
    let uploading = false;
    let error: string | null = null;
    let attachment: PendingMessageAttachment | null = null;
    const upload = vi.fn(async () => ({ object: { key: "schools/s1/messages/photo.jpg" } }));

    // Unsupported file type
    const badFile = { name: "anim.gif", type: "image/gif", size: 100 } as File;
    const badOk = await executeAttachFileFlow({
      file: badFile,
      scopeId: "user-1",
      unsupportedErrorText: "不支持该附件类型",
      upload,
      formatError: () => "err",
      setUploadingFile: (v) => {
        uploading = v;
      },
      setError: (v) => {
        error = v;
      },
      setPendingAttachment: (v) => {
        attachment = v;
      },
    });
    expect(badOk).toBe(false);
    expect(upload).not.toHaveBeenCalled();
    expect(error).toBe("不支持该附件类型");
    expect(attachment).toBeNull();

    // Valid file
    const goodFile = { name: "photo.jpg", type: "image/jpeg", size: 2048 } as File;
    const goodOk = await executeAttachFileFlow({
      file: goodFile,
      scopeId: "user-1",
      unsupportedErrorText: "不支持该附件类型",
      upload,
      formatError: () => "err",
      setUploadingFile: (v) => {
        uploading = v;
      },
      setError: (v) => {
        error = v;
      },
      setPendingAttachment: (v) => {
        attachment = v;
      },
    });
    expect(goodOk).toBe(true);
    expect(uploading).toBe(false);
    expect(error).toBeNull();
    expect(attachment).toEqual({
      key: "schools/s1/messages/photo.jpg",
      name: "photo.jpg",
      mime: "image/jpeg",
      size: 2048,
    });
  });

  it("handles confirm cancel, success, and error in executeRecallMessageFlow", async () => {
    let messages = [makeMessage({ id: "m-1", body: "Oops" })];
    let recallingId: string | null = null;
    let error: string | null = null;
    const recallApi = vi.fn(async () => ({ recalledAt: "2026-12-24T10:01:00.000Z" }));

    const cancelled = await executeRecallMessageFlow({
      msg: messages[0],
      confirmRecall: async () => false,
      recallApi,
      formatError: () => "failed",
      setRecallingId: (v) => {
        recallingId = v;
      },
      setError: (v) => {
        error = v;
      },
      setMessages: (updater) => {
        messages = updater(messages);
      },
    });
    expect(cancelled).toBe(false);
    expect(recallApi).not.toHaveBeenCalled();

    const ok = await executeRecallMessageFlow({
      msg: messages[0],
      confirmRecall: async () => true,
      recallApi,
      formatError: () => "failed",
      setRecallingId: (v) => {
        recallingId = v;
      },
      setError: (v) => {
        error = v;
      },
      setMessages: (updater) => {
        messages = updater(messages);
      },
    });
    expect(ok).toBe(true);
    expect(recallingId).toBeNull();
    expect(error).toBeNull();
    expect(messages[0].isRecalled).toBe(true);
    expect(messages[0].body).toBe("");
  });

  it("handles toggle, cache hit, API fetch, and locale switch in executeTranslateMessageFlow", async () => {
    let messages = [makeMessage({ id: "m-1", body: "Hello teacher" })];
    let visible: Record<string, VisibleMessageTranslation> = {};
    let translatingId: string | null = null;
    let error: string | null = null;
    const translateApi = vi.fn(async (_id: string, locale: "zh-CN" | "en") => ({
      translatedText: locale === "zh-CN" ? "老师您好" : "Hello teacher (EN)",
    }));

    // 1. Uncached fetch (Chinese UI reading English -> zh-CN)
    await executeTranslateMessageFlow({
      msg: messages[0],
      uiLocale: "zh-CN",
      visibleTranslations: visible,
      translateApi,
      formatError: () => "err",
      setTranslatingId: (v) => {
        translatingId = v;
      },
      setError: (v) => {
        error = v;
      },
      setVisibleTranslations: (updater) => {
        visible = updater(visible);
      },
      setMessages: (updater) => {
        messages = updater(messages);
      },
    });
    expect(translateApi).toHaveBeenCalledTimes(1);
    expect(translateApi).toHaveBeenCalledWith("m-1", "zh-CN");
    expect(translatingId).toBeNull();
    expect(error).toBeNull();
    expect(visible["m-1"]).toEqual({ text: "老师您好", locale: "zh-CN" });
    expect(messages[0].translations?.["zh-CN"]).toBe("老师您好");

    // 2. Toggle off when already visible and no overrideTargetLocale
    await executeTranslateMessageFlow({
      msg: messages[0],
      uiLocale: "zh-CN",
      visibleTranslations: visible,
      translateApi,
      formatError: () => "err",
      setTranslatingId: (v) => {
        translatingId = v;
      },
      setError: (v) => {
        error = v;
      },
      setVisibleTranslations: (updater) => {
        visible = updater(visible);
      },
      setMessages: (updater) => {
        messages = updater(messages);
      },
    });
    expect(visible["m-1"]).toBeUndefined();
    expect(translateApi).toHaveBeenCalledTimes(1);

    // 3. Cache hit when re-opening
    await executeTranslateMessageFlow({
      msg: messages[0],
      uiLocale: "zh-CN",
      visibleTranslations: visible,
      translateApi,
      formatError: () => "err",
      setTranslatingId: (v) => {
        translatingId = v;
      },
      setError: (v) => {
        error = v;
      },
      setVisibleTranslations: (updater) => {
        visible = updater(visible);
      },
      setMessages: (updater) => {
        messages = updater(messages);
      },
    });
    expect(visible["m-1"]).toEqual({ text: "老师您好", locale: "zh-CN" });
    expect(translateApi).toHaveBeenCalledTimes(1);
  });

  it("sends trimmed payload, updates preview, and resets composer in executeSendMessageFlow", async () => {
    let sending = false;
    let error: string | null = null;
    const appended: Array<{ msg: HomeSchoolThreadMessage; preview: string }> = [];
    let resetCalled = false;

    const sendMessage = vi.fn(async (payload) => ({
      message: makeMessage({
        id: "m-new",
        subject: payload.subject ?? "",
        body: payload.body ?? "",
        attachmentKey: payload.attachmentKey ?? null,
        attachmentName: payload.attachmentName ?? null,
      }),
    }));

    // Empty body & no attachment -> no-op
    const emptyRes = await executeSendMessageFlow({
      canSend: true,
      subject: "   ",
      body: "   ",
      pendingAttachment: null,
      sendMessage,
      formatError: () => "err",
      setSending: (v) => {
        sending = v;
      },
      setError: (v) => {
        error = v;
      },
      onAppended: (msg, preview) => appended.push({ msg, preview }),
      onResetComposer: () => {
        resetCalled = true;
      },
    });
    expect(emptyRes).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();

    // Valid message with attachment
    const sentRes = await executeSendMessageFlow({
      canSend: true,
      subject: "  作业反馈  ",
      body: "  请查收附件  ",
      pendingAttachment: {
        key: "k-1",
        name: "notes.pdf",
        mime: "application/pdf",
        size: 1024,
      },
      sendMessage,
      formatError: () => "err",
      setSending: (v) => {
        sending = v;
      },
      setError: (v) => {
        error = v;
      },
      onAppended: (msg, preview) => appended.push({ msg, preview }),
      onResetComposer: () => {
        resetCalled = true;
      },
    });
    expect(sentRes).toBe(true);
    expect(sending).toBe(false);
    expect(error).toBeNull();
    expect(resetCalled).toBe(true);
    expect(appended).toHaveLength(1);
    expect(appended[0].preview).toBe("请查收附件");
    expect(sendMessage).toHaveBeenCalledWith({
      subject: "作业反馈",
      body: "请查收附件",
      attachmentKey: "k-1",
      attachmentName: "notes.pdf",
      attachmentMime: "application/pdf",
      attachmentSize: 1024,
    });
  });
});

describe("ParentMessagingPanel & TeacherMessagesPanel deduplication guard", () => {
  it("contains zero 8-line normalized duplicate code windows between the two panels", () => {
    const normalizeLines = (filePath: string) =>
      fs
        .readFileSync(path.resolve(process.cwd(), filePath), "utf8")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);

    const parentLines = normalizeLines("src/client/components/parent/ParentMessagingPanel.tsx");
    const teacherLines = normalizeLines("src/client/components/teacher/TeacherMessagesPanel.tsx");

    const WINDOW_SIZE = 8;
    const parentWindows = new Set<string>();
    for (let i = 0; i <= parentLines.length - WINDOW_SIZE; i += 1) {
      parentWindows.add(parentLines.slice(i, i + WINDOW_SIZE).join("\n"));
    }

    let duplicateWindows = 0;
    for (let i = 0; i <= teacherLines.length - WINDOW_SIZE; i += 1) {
      const windowKey = teacherLines.slice(i, i + WINDOW_SIZE).join("\n");
      if (parentWindows.has(windowKey)) {
        duplicateWindows += 1;
      }
    }

    expect(duplicateWindows).toBe(0);
  });
});
