import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HomeSchoolThreadMessage } from "@shared/types";
import type { RecordedVoicePayload } from "@/features/shared/VoiceRecorderBar";

const {
  mockUploadStorageFile,
  mockRecallMessageApi,
  mockToastSuccess,
  mockToastError,
} = vi.hoisted(() => ({
  mockUploadStorageFile: vi.fn(),
  mockRecallMessageApi: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
}));

vi.mock("@/api", () => ({
  buildStorageDownloadUrl: (key: string, disposition?: string) =>
    `/api/storage/download?key=${encodeURIComponent(key)}&disposition=${disposition ?? "inline"}`,
  uploadStorageFile: mockUploadStorageFile,
  recallMessageApi: mockRecallMessageApi,
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: mockToastSuccess,
    error: mockToastError,
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

import {
  useHomeSchoolMessageActions,
  type UploadedVoiceAttachment,
  type UseHomeSchoolMessageActionsResult,
} from "@/features/messaging/useHomeSchoolMessageActions";
import {
  useAutoTranslateMessages,
  type UseAutoTranslateMessagesResult,
} from "@/features/messaging/useAutoTranslateMessages";
import {
  MessageTimelineBubbleList,
  type MessageTranslationViewState,
} from "@/features/messaging/MessageTimelineBubbleList";
import { VoiceComposeBar } from "@/features/messaging/VoiceComposeBar";
import {
  getAutoTranslateStorageKey,
  loadAutoTranslatePreference,
  saveAutoTranslatePreference,
  shouldAutoTranslateMessage,
} from "@/lib/messaging-utils";

class MiniNode {
  nodeType: number;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument;

  constructor(nodeType: number, ownerDocument: MiniDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length
      ? this.parentNode.childNodes[idx + 1]
      : null;
  }

  appendChild<T extends MiniNode>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    if (!ref) {
      this.childNodes.push(child);
      return child;
    }
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) this.childNodes.push(child);
    else this.childNodes.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
}

class MiniText extends MiniNode {
  data: string;
  constructor(text: string, ownerDocument: MiniDocument) {
    super(3, ownerDocument);
    this.data = text;
  }
  get nodeValue(): string {
    return this.data;
  }
  set nodeValue(val: string) {
    this.data = val;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  nodeName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  style: Record<string, string> = {};
  attrs = new Map<string, string>();

  constructor(tag: string, ownerDocument: MiniDocument) {
    super(1, ownerDocument);
    this.tagName = tag.toUpperCase();
    this.nodeName = this.tagName;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

class MiniDocument extends MiniNode {
  defaultView: Record<string, unknown> = {};
  body: MiniElement;

  constructor() {
    super(9, null as unknown as MiniDocument);
    this.ownerDocument = this;
    this.body = new MiniElement("body", this);
    this.appendChild(this.body);
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createTextNode(text: string): MiniText {
    return new MiniText(text, this);
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

function makeMessage(overrides: Partial<HomeSchoolThreadMessage> = {}): HomeSchoolThreadMessage {
  return {
    id: "msg-1",
    classId: "cls-1",
    studentUserId: "stu-1",
    senderId: "teacher-1",
    senderRole: "teacher",
    senderName: "王老师",
    senderNameEn: "Mr. Wang",
    recipientId: "parent-1",
    recipientName: "林妈妈",
    recipientNameEn: "Mrs. Lin",
    subject: "家校沟通",
    body: "今天课堂表现很积极。",
    readAt: null,
    isRecalled: false,
    createdAt: "2026-12-26T09:00:00.000Z",
    attachmentKey: null,
    attachmentName: null,
    attachmentMime: null,
    attachmentSize: null,
    ...overrides,
  };
}

function makeVoicePayload(name = "voice.webm"): RecordedVoicePayload {
  const file = new File([new Uint8Array([1, 2, 3, 4])], name, { type: "audio/webm" });
  return {
    file,
    mime: "audio/webm",
    durationSec: 12,
    previewUrl: `blob:mock/${name}`,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

describe("共享家校消息 Hook 与气泡/语音输入组件", () => {
  describe("1. useHomeSchoolMessageActions：语音发送、切会话竞态保护与消息撤回", () => {
    let miniDoc: MiniDocument;
    let container: MiniElement;
    let root: Root | null = null;
    const prevGlobals: Record<string, unknown> = {};

    beforeEach(() => {
      vi.clearAllMocks();
      miniDoc = new MiniDocument();
      container = miniDoc.createElement("div");
      miniDoc.body.appendChild(container);
      const g = globalThis as Record<string, unknown>;
      for (const key of ["document", "window", "HTMLElement", "Element", "Node", "IS_REACT_ACT_ENVIRONMENT"]) {
        prevGlobals[key] = g[key];
      }
      g.document = miniDoc;
      g.HTMLElement = MiniElement;
      g.Element = MiniElement;
      g.Node = MiniNode;
      g.window = {
        document: miniDoc,
        HTMLElement: MiniElement,
        HTMLIFrameElement: class {},
        Element: MiniElement,
        Node: MiniNode,
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      g.IS_REACT_ACT_ENVIRONMENT = true;
      miniDoc.defaultView = g.window as Record<string, unknown>;
      root = createRoot(container as unknown as Element);
    });

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      const g = globalThis as Record<string, unknown>;
      for (const [key, val] of Object.entries(prevGlobals)) {
        if (val === undefined) delete g[key];
        else g[key] = val;
      }
    });

    it("正常语音上传发送后追加消息、清空录音并关闭录音栏", async () => {
      const sentMsg = makeMessage({
        id: "msg-voice-1",
        body: "",
        attachmentKey: "messages/teacher-1/voice.webm",
        attachmentMime: "audio/webm",
        attachmentName: "voice.webm",
        attachmentSize: 2048,
      });
      mockUploadStorageFile.mockResolvedValue({
        object: {
          key: "messages/teacher-1/voice.webm",
          filename: "voice.webm",
          contentType: "audio/webm",
          size: 2048,
        },
      });
      const sendVoiceMessage = vi.fn(async (_att: UploadedVoiceAttachment) => ({ message: sentMsg }));
      const onVoiceSent = vi.fn();
      const guardWrite = vi.fn(() => true);

      const actionsRef: { current: UseHomeSchoolMessageActionsResult | null } = { current: null };
      const messagesRef: { current: HomeSchoolThreadMessage[] } = { current: [] };

      function Harness({ threadKey }: { threadKey: string | null }) {
        const [messages, setMessages] = useState<HomeSchoolThreadMessage[]>([]);
        messagesRef.current = messages;
        actionsRef.current = useHomeSchoolMessageActions({
          threadKey,
          currentUserId: "teacher-1",
          guardWrite,
          setMessages,
          sendVoiceMessage,
          onVoiceSent,
          voiceSuccessMessage: "已发送语音消息",
        });
        return createElement("div", null, String(messages.length));
      }

      await act(async () => {
        root?.render(createElement(Harness, { threadKey: "stu-1:parent-1" }));
      });

      await act(async () => {
        actionsRef.current?.setShowVoiceRecorder(true);
        actionsRef.current?.setRecordedVoice(makeVoicePayload());
      });
      expect(actionsRef.current?.showVoiceRecorder).toBe(true);
      expect(actionsRef.current?.recordedVoice).not.toBeNull();

      await act(async () => {
        await actionsRef.current?.handleSendVoiceMessage();
      });

      expect(guardWrite).toHaveBeenCalledWith("发送家校语音消息");
      expect(mockUploadStorageFile).toHaveBeenCalledTimes(1);
      expect(sendVoiceMessage).toHaveBeenCalledWith({
        attachmentKey: "messages/teacher-1/voice.webm",
        attachmentName: "voice.webm",
        attachmentMime: "audio/webm",
        attachmentSize: 2048,
      });
      expect(messagesRef.current).toEqual([sentMsg]);
      expect(actionsRef.current?.showVoiceRecorder).toBe(false);
      expect(actionsRef.current?.recordedVoice).toBeNull();
      expect(actionsRef.current?.sendingVoice).toBe(false);
      expect(onVoiceSent).toHaveBeenCalledWith({ message: sentMsg, isCurrentThread: true });
      expect(mockToastSuccess).toHaveBeenCalledWith("已发送语音消息");
    });

    it("异步上传期间切换联系人/子女时，不将旧会话响应写入新会话，也不重置新会话录音态", async () => {
      let resolveUpload: ((value: unknown) => void) | null = null;
      mockUploadStorageFile.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveUpload = resolve;
          }),
      );

      const staleVoiceMsg = makeMessage({
        id: "msg-stale-voice",
        studentUserId: "stu-1",
        recipientId: "parent-1",
        body: "",
        attachmentKey: "messages/teacher-1/stale.webm",
        attachmentMime: "audio/webm",
        attachmentName: "stale.webm",
        attachmentSize: 1024,
      });
      const sendVoiceMessage = vi.fn(async () => ({ message: staleVoiceMsg }));
      const onVoiceSent = vi.fn();

      const actionsRef: { current: UseHomeSchoolMessageActionsResult | null } = { current: null };
      const messagesRef: { current: HomeSchoolThreadMessage[] } = { current: [] };
      const setMessagesRef: { current: ((msgs: HomeSchoolThreadMessage[]) => void) | null } = {
        current: null,
      };

      function Harness({ threadKey }: { threadKey: string | null }) {
        const [messages, setMessages] = useState<HomeSchoolThreadMessage[]>([]);
        messagesRef.current = messages;
        setMessagesRef.current = setMessages;
        actionsRef.current = useHomeSchoolMessageActions({
          threadKey,
          currentUserId: "teacher-1",
          guardWrite: () => true,
          setMessages,
          sendVoiceMessage,
          onVoiceSent,
        });
        return createElement("div", null, threadKey ?? "none");
      }

      await act(async () => {
        root?.render(createElement(Harness, { threadKey: "stu-1:parent-1" }));
      });

      await act(async () => {
        actionsRef.current?.setShowVoiceRecorder(true);
        actionsRef.current?.setRecordedVoice(makeVoicePayload("stale.webm"));
      });

      // 发起会话 A 的语音上传（挂起）
      let pendingSend: Promise<void> | undefined;
      await act(async () => {
        pendingSend = actionsRef.current?.handleSendVoiceMessage();
        await flushMicrotasks();
      });
      expect(actionsRef.current?.sendingVoice).toBe(true);

      // 上传尚未完成时切换到会话 B，并在会话 B 打开录音栏录制新语音
      const threadBMsg = makeMessage({ id: "msg-b-1", studentUserId: "stu-2", recipientId: "parent-2", body: "会话B消息" });
      const newVoice = makeVoicePayload("thread-b.webm");
      await act(async () => {
        root?.render(createElement(Harness, { threadKey: "stu-2:parent-2" }));
      });
      expect(actionsRef.current?.sendingVoice).toBe(false);
      expect(actionsRef.current?.showVoiceRecorder).toBe(false);

      await act(async () => {
        setMessagesRef.current?.([threadBMsg]);
        actionsRef.current?.setShowVoiceRecorder(true);
        actionsRef.current?.setRecordedVoice(newVoice);
      });

      // 会话 A 上传与发送完成
      await act(async () => {
        resolveUpload?.({
          object: {
            key: "messages/teacher-1/stale.webm",
            filename: "stale.webm",
            contentType: "audio/webm",
            size: 1024,
          },
        });
        await pendingSend;
        await flushMicrotasks();
      });

      // 会话 B 的消息列表与录音状态未被污染
      expect(messagesRef.current).toEqual([threadBMsg]);
      expect(actionsRef.current?.showVoiceRecorder).toBe(true);
      expect(actionsRef.current?.recordedVoice).toBe(newVoice);
      expect(actionsRef.current?.sendingVoice).toBe(false);
      expect(onVoiceSent).toHaveBeenCalledWith({ message: staleVoiceMsg, isCurrentThread: false });
      expect(mockToastSuccess).toHaveBeenCalledWith("已发送语音消息");
    });

    it("撤回消息统一置空 body 与全部附件字段并标记 isRecalled: true，只读沙盒下拦截不调用接口", async () => {
      mockRecallMessageApi.mockResolvedValue({ ok: true });
      const initialVoiceMsg = makeMessage({
        id: "msg-recall-1",
        body: "原始正文",
        attachmentKey: "messages/teacher-1/a.webm",
        attachmentMime: "audio/webm",
        attachmentName: "a.webm",
        attachmentSize: 512,
      });

      const actionsRef: { current: UseHomeSchoolMessageActionsResult | null } = { current: null };
      const messagesRef: { current: HomeSchoolThreadMessage[] } = { current: [] };
      let allowWrite = false;

      function Harness() {
        const [messages, setMessages] = useState<HomeSchoolThreadMessage[]>([initialVoiceMsg]);
        messagesRef.current = messages;
        actionsRef.current = useHomeSchoolMessageActions({
          threadKey: "stu-1:parent-1",
          currentUserId: "teacher-1",
          guardWrite: () => allowWrite,
          setMessages,
          sendVoiceMessage: vi.fn(),
          recallSuccessMessage: "已撤回消息",
        });
        return createElement("div", null, "ok");
      }

      await act(async () => {
        root?.render(createElement(Harness));
      });

      // 只读沙盒拦截
      await act(async () => {
        await actionsRef.current?.handleRecallMessage("msg-recall-1");
      });
      expect(mockRecallMessageApi).not.toHaveBeenCalled();
      expect(messagesRef.current[0].isRecalled).toBe(false);

      // 放行后撤回
      allowWrite = true;
      await act(async () => {
        await actionsRef.current?.handleRecallMessage("msg-recall-1");
      });
      expect(mockRecallMessageApi).toHaveBeenCalledWith("msg-recall-1");
      expect(messagesRef.current[0]).toMatchObject({
        id: "msg-recall-1",
        isRecalled: true,
        body: "",
        attachmentKey: null,
        attachmentMime: null,
        attachmentName: null,
        attachmentSize: null,
      });
      expect(mockToastSuccess).toHaveBeenCalledWith("已撤回消息");
    });

    it("撤回消息支持二次确认拦截，且在重置、切换会话与卸载时统一释放 previewUrl", async () => {
      mockRecallMessageApi.mockResolvedValue({ ok: true });
      const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
      const confirmSpy = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);

      const initialVoiceMsg = makeMessage({ id: "msg-confirm-1", body: "待撤回" });
      const actionsRef: { current: UseHomeSchoolMessageActionsResult | null } = { current: null };

      function Harness({ threadKey }: { threadKey: string | null }) {
        const [, setMessages] = useState<HomeSchoolThreadMessage[]>([initialVoiceMsg]);
        actionsRef.current = useHomeSchoolMessageActions({
          threadKey,
          currentUserId: "teacher-1",
          guardWrite: () => true,
          setMessages,
          sendVoiceMessage: vi.fn(),
          confirmRecall: confirmSpy,
        });
        return createElement("div", null, threadKey ?? "none");
      }

      try {
        await act(async () => {
          root?.render(createElement(Harness, { threadKey: "stu-1:parent-1" }));
        });

        // 用户取消二次确认时不调用撤回接口
        await act(async () => {
          await actionsRef.current?.handleRecallMessage("msg-confirm-1");
        });
        expect(confirmSpy).toHaveBeenCalledTimes(1);
        expect(mockRecallMessageApi).not.toHaveBeenCalled();

        // 用户确认后再调用撤回接口
        await act(async () => {
          await actionsRef.current?.handleRecallMessage("msg-confirm-1");
        });
        expect(confirmSpy).toHaveBeenCalledTimes(2);
        expect(mockRecallMessageApi).toHaveBeenCalledWith("msg-confirm-1");

        // resetVoiceComposer 释放 previewUrl
        const v1 = makeVoicePayload("v1.webm");
        await act(async () => {
          actionsRef.current?.setRecordedVoice(v1);
        });
        await act(async () => {
          actionsRef.current?.resetVoiceComposer();
        });
        expect(revokeSpy).toHaveBeenCalledWith(v1.previewUrl);

        // 切换 threadKey 释放 previewUrl
        const v2 = makeVoicePayload("v2.webm");
        await act(async () => {
          actionsRef.current?.setRecordedVoice(v2);
        });
        await act(async () => {
          root?.render(createElement(Harness, { threadKey: "stu-2:parent-2" }));
        });
        expect(revokeSpy).toHaveBeenCalledWith(v2.previewUrl);

        // 卸载释放 previewUrl
        const v3 = makeVoicePayload("v3.webm");
        await act(async () => {
          actionsRef.current?.setRecordedVoice(v3);
        });
        await act(async () => {
          root?.unmount();
          root = null;
        });
        expect(revokeSpy).toHaveBeenCalledWith(v3.previewUrl);
      } finally {
        revokeSpy.mockRestore();
      }
    });
  });

  describe("2. MessageTimelineBubbleList：双端气泡、语音条与撤回态统一渲染", () => {
    it("教师端模式按 msg.isRecalled 渲染撤回提示，未撤回语音消息保留 teacher-msg-voice-* 选择器", () => {
      const voiceMsg = makeMessage({
        id: "m-voice",
        body: "",
        attachmentKey: "messages/teacher-1/clip.webm",
        attachmentMime: "audio/webm",
        attachmentName: "clip.webm",
      });
      const recalledMsg = makeMessage({
        id: "m-recalled",
        isRecalled: true,
        body: "",
        attachmentKey: null,
        attachmentMime: null,
        attachmentName: null,
      });

      const html = renderToStaticMarkup(
        createElement(MessageTimelineBubbleList, {
          messages: [voiceMsg, recalledMsg],
          isMine: (m) => m.senderId === "teacher-1",
          voiceTestIdPrefix: "teacher-msg-voice",
          formatDate: () => "12-26 09:00",
          onRecall: () => undefined,
          recalledText: "（已撤回一条消息）",
          recallIcon: createElement("span", null, "↩"),
          recallButtonClassName: "text-xs",
          emptyText: "暂无书信往来",
          wrapperClassName: "my-3 min-h-0 flex-1",
          scrollerClassName: "relative h-full pr-1",
          contentClassName: "flex flex-col gap-3 py-2",
        }),
      );

      expect(html).toContain('data-testid="teacher-msg-voice-m-voice"');
      expect(html).not.toContain('data-testid="teacher-msg-voice-m-recalled"');
      expect(html).toContain("（已撤回一条消息）");
      expect(html).toContain("italic text-xs text-ink-muted");
      // 仅未撤回的己方消息渲染撤回按钮
      expect((html.match(/>撤回</g) ?? []).length).toBe(1);
    });

    it("家长端模式支持发件人头部、加载态、空态与撤回提示渲染", () => {
      const loadingHtml = renderToStaticMarkup(
        createElement(MessageTimelineBubbleList, {
          messages: [],
          isMine: () => true,
          voiceTestIdPrefix: "parent-msg-voice",
          formatDate: () => "12-26 09:00",
          onRecall: () => undefined,
          showSenderHeader: true,
          recalledText: "（此条留言已撤回）",
          recallIcon: createElement("span", null, "↺"),
          recallButtonClassName: "h-6 px-1.5 text-xs",
          loading: true,
          loadingText: "正在翻阅往来信笺...",
          emptyText: "还没有往来留言",
          scrollerClassName: "relative min-h-64",
          contentClassName: "flex flex-col gap-3",
        }),
      );
      expect(loadingHtml).toContain("正在翻阅往来信笺...");

      const msgHtml = renderToStaticMarkup(
        createElement(MessageTimelineBubbleList, {
          messages: [
            makeMessage({ id: "p-1", senderId: "parent-1", senderName: "林妈妈", body: "谢谢老师" }),
            makeMessage({ id: "p-2", senderId: "parent-1", senderName: "林妈妈", isRecalled: true, body: "" }),
          ],
          isMine: (m) => m.senderId === "parent-1",
          voiceTestIdPrefix: "parent-msg-voice",
          formatDate: () => "12-26 09:00",
          onRecall: () => undefined,
          showSenderHeader: true,
          recalledText: "（此条留言已撤回）",
          recallIcon: createElement("span", null, "↺"),
          recallButtonClassName: "h-6 px-1.5 text-xs",
          emptyText: "还没有往来留言",
          scrollerClassName: "relative min-h-64",
          contentClassName: "flex flex-col gap-3",
          bodyClassName: "whitespace-pre-wrap text-sm text-ink",
        }),
      );
      expect(msgHtml).toContain("林妈妈 · 12-26 09:00");
      expect(msgHtml).toContain("谢谢老师");
      expect(msgHtml).toContain("（此条留言已撤回）");
    });
  });

  describe("3. VoiceComposeBar：沙盒禁用门控、选择器与 extraTools 插槽", () => {
    it("isSandbox 为 true 时禁用发送语音与语音切换按钮，并支持 sandboxNotice 与 extraTools", () => {
      const html = renderToStaticMarkup(
        createElement(VoiceComposeBar, {
          draft: "",
          onDraftChange: () => undefined,
          sending: false,
          onSubmit: () => undefined,
          isSandbox: true,
          sandboxNotice: "当前处于只读沙盒模式（SANDBOX_READ_ONLY），发送信笺将被安全拦截。",
          showVoiceRecorder: true,
          onShowVoiceRecorderChange: () => undefined,
          recordedVoice: makeVoicePayload(),
          onRecordedVoiceChange: () => undefined,
          sendingVoice: false,
          onSendVoice: () => undefined,
          voiceRecorderTestIdPrefix: "teacher-msg-voice-recorder",
          voiceSendTestId: "teacher-msg-voice-send-btn",
          voiceToggleTestId: "teacher-msg-voice-toggle-btn",
          promptStock: "slip",
          promptSeed: "teacher-msg-input",
          placeholder: "写一封温暖简洁的家校信笺...",
          extraTools: createElement("span", { "data-testid": "extra-assist-slot" }, "AI润色"),
          footerHint: "家校加密书信 · 支持消息撤回",
        }),
      );

      expect(html).toContain("SANDBOX_READ_ONLY");
      expect(html).toContain('data-testid="extra-assist-slot"');
      expect(html).toContain("家校加密书信 · 支持消息撤回");
      expect(html).toContain('data-testid="teacher-msg-voice-send-btn" disabled=""');
      expect(html).toContain('data-testid="teacher-msg-voice-toggle-btn" disabled=""');
    });

    it("isSandbox 为 false 且存在已录语音时，语音发送与切换按钮处于可用状态", () => {
      const html = renderToStaticMarkup(
        createElement(VoiceComposeBar, {
          draft: "你好",
          onDraftChange: () => undefined,
          sending: false,
          onSubmit: () => undefined,
          isSandbox: false,
          showVoiceRecorder: true,
          onShowVoiceRecorderChange: () => undefined,
          recordedVoice: makeVoicePayload(),
          onRecordedVoiceChange: () => undefined,
          sendingVoice: false,
          onSendVoice: () => undefined,
          voiceRecorderTestIdPrefix: "parent-msg-voice-recorder",
          voiceSendTestId: "parent-msg-voice-send-btn",
          voiceToggleTestId: "parent-msg-voice-toggle-btn",
          promptStock: "paper",
          promptSeed: "parent-message-composer",
          placeholder: "写信笺...",
        }),
      );

      expect(html).toContain('data-testid="parent-msg-voice-send-btn"');
      expect(html).toContain('data-testid="parent-msg-voice-toggle-btn"');
      expect(html).not.toContain('data-testid="parent-msg-voice-send-btn" disabled=""');
      expect(html).not.toContain('data-testid="parent-msg-voice-toggle-btn" disabled=""');
    });
  });

  describe("4. 消息气泡已读/未读回执与外来异语自动翻译判定", () => {
    it("双端布局均仅为己方已送达未撤回消息渲染已读/未读回执，排除定时、撤回与对方消息", () => {
      const readMine = makeMessage({
        id: "m-read",
        senderId: "teacher-1",
        body: "请查收本周作业安排",
        readAt: "2026-12-26T09:15:00.000Z",
      });
      const unreadMineNull = makeMessage({
        id: "m-unread-null",
        senderId: "teacher-1",
        body: "明天上午九点家长会",
        readAt: null,
      });
      const unreadMineUndefined = makeMessage({
        id: "m-unread-undef",
        senderId: "teacher-1",
        body: "沙箱演示消息",
        readAt: undefined as unknown as null,
      });
      const scheduledMine = makeMessage({
        id: "m-scheduled",
        senderId: "teacher-1",
        body: "免打扰后送达",
        deliveryStatus: "scheduled",
        scheduledAt: "2026-12-27T08:00:00.000Z",
        readAt: null,
      });
      const recalledMine = makeMessage({
        id: "m-recalled",
        senderId: "teacher-1",
        body: "",
        isRecalled: true,
        readAt: "2026-12-26T09:20:00.000Z",
      });
      const incomingOther = makeMessage({
        id: "m-other",
        senderId: "parent-1",
        senderRole: "parent",
        senderName: "林妈妈",
        body: "收到，谢谢老师",
        readAt: "2026-12-26T09:16:00.000Z",
      });

      const allMsgs = [
        readMine,
        unreadMineNull,
        unreadMineUndefined,
        scheduledMine,
        recalledMine,
        incomingOther,
      ];

      for (const showSenderHeader of [false, true]) {
        const html = renderToStaticMarkup(
          createElement(MessageTimelineBubbleList, {
            messages: allMsgs,
            isMine: (m) => m.senderId === "teacher-1",
            voiceTestIdPrefix: showSenderHeader ? "parent-msg-voice" : "teacher-msg-voice",
            formatDate: (val) => (val === "2026-12-26T09:15:00.000Z" ? "12-26 09:15" : "12-26 09:00"),
            onRecall: () => undefined,
            showSenderHeader,
            recalledText: "（已撤回）",
            recallIcon: createElement("span", null, "↩"),
            recallButtonClassName: "text-xs",
            emptyText: "暂无消息",
            scrollerClassName: "relative",
            contentClassName: "flex flex-col gap-3",
          }),
        );

        expect(html).toContain('data-testid="message-read-receipt-m-read"');
        expect(html).toContain('data-read-status="read"');
        expect(html).toContain('title="已读于 12-26 09:15"');
        expect(html).toContain(">已读<");

        expect(html).toContain('data-testid="message-read-receipt-m-unread-null"');
        expect(html).toContain('data-testid="message-read-receipt-m-unread-undef"');
        expect(html).toContain('data-read-status="unread"');
        expect(html).toContain(">未读<");

        expect(html).not.toContain('data-testid="message-read-receipt-m-scheduled"');
        expect(html).not.toContain('data-testid="message-read-receipt-m-recalled"');
        expect(html).not.toContain('data-testid="message-read-receipt-m-other"');
      }
    });

    it("shouldAutoTranslateMessage 准确过滤异语/同语/己方/撤回/空白与纯数字消息", () => {
      // 中文界面下：对方英文消息应自动翻译
      expect(
        shouldAutoTranslateMessage(
          { body: "Hello teacher, when is the math quiz?", isRecalled: false },
          "zh-CN",
          false,
        ),
      ).toBe(true);
      // 英文界面下：对方中文消息应自动翻译
      expect(
        shouldAutoTranslateMessage(
          { body: "老师您好，请问周五的数学测验范围是什么？", isRecalled: false },
          "en",
          false,
        ),
      ).toBe(true);
      // 同语种消息不翻译
      expect(
        shouldAutoTranslateMessage(
          { body: "今天 Unit 3 测验不错", isRecalled: false },
          "zh-CN",
          false,
        ),
      ).toBe(false);
      expect(
        shouldAutoTranslateMessage(
          { body: "Thanks for the update!", isRecalled: false },
          "en",
          false,
        ),
      ).toBe(false);
      // 己方消息不翻译
      expect(
        shouldAutoTranslateMessage(
          { body: "Great job today!", isRecalled: false },
          "zh-CN",
          true,
        ),
      ).toBe(false);
      // 已撤回、空白或无文字消息不翻译
      expect(
        shouldAutoTranslateMessage({ body: "Hello", isRecalled: true }, "zh-CN", false),
      ).toBe(false);
      expect(
        shouldAutoTranslateMessage({ body: "   ", isRecalled: false }, "zh-CN", false),
      ).toBe(false);
      expect(
        shouldAutoTranslateMessage({ body: "100% 👍", isRecalled: false }, "zh-CN", false),
      ).toBe(false);
    });
  });

  describe("5. useAutoTranslateMessages：顺序翻译、轮询去重、切会话防串写、失败降级与手动收起尊重", () => {
    let miniDoc: MiniDocument;
    let container: MiniElement;
    let root: Root | null = null;
    const prevGlobals: Record<string, unknown> = {};
    const storageMap = new Map<string, string>();

    beforeEach(() => {
      vi.clearAllMocks();
      storageMap.clear();
      miniDoc = new MiniDocument();
      container = miniDoc.createElement("div");
      miniDoc.body.appendChild(container);
      const g = globalThis as Record<string, unknown>;
      for (const key of ["document", "window", "HTMLElement", "Element", "Node", "IS_REACT_ACT_ENVIRONMENT"]) {
        prevGlobals[key] = g[key];
      }
      g.document = miniDoc;
      g.HTMLElement = MiniElement;
      g.Element = MiniElement;
      g.Node = MiniNode;
      g.window = {
        document: miniDoc,
        HTMLElement: MiniElement,
        HTMLIFrameElement: class {},
        Element: MiniElement,
        Node: MiniNode,
        localStorage: {
          getItem: (k: string) => storageMap.get(k) ?? null,
          setItem: (k: string, v: string) => {
            storageMap.set(k, v);
          },
          removeItem: (k: string) => {
            storageMap.delete(k);
          },
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      g.IS_REACT_ACT_ENVIRONMENT = true;
      miniDoc.defaultView = g.window as Record<string, unknown>;
      root = createRoot(container as unknown as Element);
    });

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      const g = globalThis as Record<string, unknown>;
      for (const [key, val] of Object.entries(prevGlobals)) {
        if (val === undefined) delete g[key];
        else g[key] = val;
      }
    });

    it("按用户持久化开关偏好，开启后顺序翻译异语消息且轮询更新不重复请求", async () => {
      saveAutoTranslatePreference("user-A", true);
      expect(loadAutoTranslatePreference("user-A")).toBe(true);
      expect(loadAutoTranslatePreference("user-B")).toBe(false);
      expect(storageMap.get(getAutoTranslateStorageKey("user-A"))).toBe("1");

      const callOrder: string[] = [];
      const translateSpy = vi.fn(
        async (
          msg: HomeSchoolThreadMessage,
          opts: { silent: boolean; expectedThreadKey: string | null },
        ) => {
          expect(opts.silent).toBe(true);
          callOrder.push(msg.id);
        },
      );

      const msgs: HomeSchoolThreadMessage[] = [
        makeMessage({ id: "en-1", senderId: "parent-1", body: "Hello teacher!" }),
        makeMessage({ id: "zh-1", senderId: "parent-1", body: "谢谢老师" }),
        makeMessage({ id: "mine-en", senderId: "teacher-1", body: "Welcome!" }),
        makeMessage({ id: "en-2", senderId: "parent-1", body: "See you tomorrow." }),
      ];

      const hookRef: { current: UseAutoTranslateMessagesResult | null } = { current: null };

      function Harness({
        threadKey,
        list,
        translations = {},
      }: {
        threadKey: string | null;
        list: HomeSchoolThreadMessage[];
        translations?: Record<string, MessageTranslationViewState>;
      }) {
        hookRef.current = useAutoTranslateMessages({
          userId: "user-A",
          threadKey,
          locale: "zh-CN",
          messages: list,
          isMine: (m) => m.senderId === "teacher-1",
          translationsByMessageId: translations,
          translateMessage: translateSpy,
        });
        return createElement("div", null, hookRef.current.autoTranslateEnabled ? "on" : "off");
      }

      await act(async () => {
        root?.render(createElement(Harness, { threadKey: "stu-1:parent-1", list: msgs }));
        await flushMicrotasks();
      });

      expect(callOrder).toEqual(["en-1", "en-2"]);
      expect(translateSpy).toHaveBeenCalledTimes(2);

      // 模拟轮询刷新返回新数组引用（含相同消息 + 1 条新异语消息）
      const polledMsgs = [
        ...msgs.map((m) => ({ ...m })),
        makeMessage({ id: "en-3", senderId: "parent-1", body: "One more question." }),
      ];
      await act(async () => {
        root?.render(createElement(Harness, { threadKey: "stu-1:parent-1", list: polledMsgs }));
        await flushMicrotasks();
      });

      expect(callOrder).toEqual(["en-1", "en-2", "en-3"]);
      expect(translateSpy).toHaveBeenCalledTimes(3);
    });

    it("切会话时中止旧会话后续自动翻译，失败静默降级且尊重用户手动收起译文", async () => {
      saveAutoTranslatePreference("user-C", true);

      let resolveFirst: (() => void) | null = null;
      const called: Array<{ id: string; threadKey: string | null }> = [];
      const translateSpy = vi.fn(
        async (
          msg: HomeSchoolThreadMessage,
          opts: { silent: boolean; expectedThreadKey: string | null },
        ) => {
          called.push({ id: msg.id, threadKey: opts.expectedThreadKey });
          if (msg.id === "a-1") {
            await new Promise<void>((resolve) => {
              resolveFirst = resolve;
            });
          } else if (msg.id === "b-fail") {
            throw new Error("AI rate limit");
          }
        },
      );

      const hookRef: { current: UseAutoTranslateMessagesResult | null } = { current: null };

      function Harness({
        threadKey,
        list,
      }: {
        threadKey: string | null;
        list: HomeSchoolThreadMessage[];
      }) {
        hookRef.current = useAutoTranslateMessages({
          userId: "user-C",
          threadKey,
          locale: "zh-CN",
          messages: list,
          isMine: (m) => m.senderId === "teacher-1",
          translationsByMessageId: {},
          translateMessage: translateSpy,
        });
        return createElement("div", null, threadKey ?? "none");
      }

      const threadAMsgs = [
        makeMessage({ id: "a-1", senderId: "parent-1", body: "First message from A" }),
        makeMessage({ id: "a-2", senderId: "parent-1", body: "Second message from A" }),
      ];

      await act(async () => {
        root?.render(createElement(Harness, { threadKey: "thread-A", list: threadAMsgs }));
        await flushMicrotasks();
      });

      expect(called).toEqual([{ id: "a-1", threadKey: "thread-A" }]);

      // 在 a-1 仍在途时切换到 thread-B（含一条失败消息 + 一条正常消息）
      const threadBMsgs = [
        makeMessage({ id: "b-fail", senderId: "parent-2", body: "Will fail silently" }),
        makeMessage({ id: "b-ok", senderId: "parent-2", body: "Will still translate" }),
      ];
      await act(async () => {
        root?.render(createElement(Harness, { threadKey: "thread-B", list: threadBMsgs }));
      });
      await act(async () => {
        resolveFirst?.();
        await flushMicrotasks();
      });

      // a-2 绝不会被调用，thread-B 在 b-fail 静默失败后继续翻译 b-ok
      expect(called.map((c) => c.id)).toEqual(["a-1", "b-fail", "b-ok"]);

      // 手动收起 b-ok 后关闭再开启自动翻译，不再自动展开 b-ok
      await act(async () => {
        hookRef.current?.markManualVisibility("b-ok", false);
        hookRef.current?.setAutoTranslateEnabled(false);
        await flushMicrotasks();
      });
      await act(async () => {
        hookRef.current?.setAutoTranslateEnabled(true);
        await flushMicrotasks();
      });
      // b-fail 可重试，但 b-ok 已被手动收起不会再触发自动翻译
      expect(called.filter((c) => c.id === "b-ok").length).toBe(1);
    });
  });
});
