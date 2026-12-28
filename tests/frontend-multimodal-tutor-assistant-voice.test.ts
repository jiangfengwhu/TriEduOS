import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  appendTranscriptText,
  buildMultimodalRequestFields,
  CHAT_IMAGE_ACCEPT_ATTR,
  DEFAULT_MAX_CHAT_IMAGE_BYTES,
  extractImageFilesFromDataTransfer,
  getDefaultImagePrompt,
  isVisionModelUnsupportedError,
  prepareChatImageAttachment,
  requestStopReadAloud,
  STOP_READ_ALOUD_EVENT,
  validateChatImageFile,
  type ChatImageAttachment,
} from "../src/client/lib/chat-attachments";
import {
  getSpeechRecognitionSupportInfo,
  getSpeechRecognitionUnsupportedMessage,
  isSpeechRecognitionSupported,
  mapSpeechRecognitionError,
  resolveSpeechRecognitionLang,
} from "../src/client/hooks/useSpeechRecognition";
import { ReadAloudButton, stopAllReadAloud } from "../src/client/features/shared/ReadAloudButton";
import {
  AssistantTurnItem,
  shouldBlockPersistentAgentFallback,
} from "../src/client/features/agent/GlobalPersonalAssistant";
import { MessageScrollerProvider } from "../src/client/components/ui/message-scroller";
import { I18nProvider } from "../src/client/core";

const ROOT = resolve(process.cwd());
const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("多模态拍照传题与语音交互能力（StudentTutorView & GlobalPersonalAssistant）", () => {
  const originalWindow = globalThis.window;
  const originalFileReader = globalThis.FileReader;

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalWindow === undefined) {
      // @ts-expect-error restore undefined window in Node test environment
      delete globalThis.window;
    } else {
      globalThis.window = originalWindow;
    }
    if (originalFileReader === undefined) {
      // @ts-expect-error restore undefined FileReader
      delete globalThis.FileReader;
    } else {
      globalThis.FileReader = originalFileReader;
    }
  });

  describe("1. chat-attachments.ts 图片校验、载荷构建与视觉错误识别", () => {
    it("严格限制 PNG/JPEG/WebP 格式与 4MB 上限，拒绝 GIF/空文件/超限文件", () => {
      expect(CHAT_IMAGE_ACCEPT_ATTR).toBe("image/png,image/jpeg,image/webp");
      expect(
        validateChatImageFile({ name: "q.png", type: "image/png", size: 1024 }).ok,
      ).toBe(true);
      expect(
        validateChatImageFile({ name: "q.jpg", type: "image/jpeg", size: 2048 }).ok,
      ).toBe(true);
      expect(
        validateChatImageFile({ name: "q.webp", type: "image/webp", size: 2048 }).ok,
      ).toBe(true);

      const gifRes = validateChatImageFile({ name: "a.gif", type: "image/gif", size: 1024 });
      expect(gifRes.ok).toBe(false);
      expect(gifRes.errorCode).toBe("INVALID_IMAGE_FORMAT");
      expect(gifRes.errorMessage).toContain("PNG");

      const emptyRes = validateChatImageFile({ name: "empty.png", type: "image/png", size: 0 });
      expect(emptyRes.ok).toBe(false);
      expect(emptyRes.errorCode).toBe("EMPTY_IMAGE");

      const largeRes = validateChatImageFile({
        name: "huge.jpg",
        type: "image/jpeg",
        size: DEFAULT_MAX_CHAT_IMAGE_BYTES + 1,
      });
      expect(largeRes.ok).toBe(false);
      expect(largeRes.errorCode).toBe("IMAGE_TOO_LARGE");
      expect(largeRes.errorMessage).toContain("4.00 MB");
    });

    it("extractImageFilesFromDataTransfer 支持从剪贴板 items 与拖拽 files 提取文件", () => {
      const f1 = new File(["abc"], "paste.png", { type: "image/png" });
      const fromItems = extractImageFilesFromDataTransfer({
        items: [{ kind: "file", getAsFile: () => f1 }] as unknown as DataTransferItemList,
        files: [] as unknown as FileList,
      });
      expect(fromItems).toEqual([f1]);

      const f2 = new File(["def"], "drop.webp", { type: "image/webp" });
      const fromFiles = extractImageFilesFromDataTransfer({
        items: [] as unknown as DataTransferItemList,
        files: [f2] as unknown as FileList,
      });
      expect(fromFiles).toEqual([f2]);
    });

    it("prepareChatImageAttachment 正确读取合法图片并拒绝非法格式", async () => {
      class MockFileReader {
        result: string | ArrayBuffer | null = null;
        error: DOMException | null = null;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        readAsDataURL() {
          this.result = SAMPLE_PNG_DATA_URL;
          this.onload?.();
        }
      }
      globalThis.FileReader = MockFileReader as unknown as typeof FileReader;

      const validFile = new File(["png-bytes"], "geometry.png", { type: "image/png" });
      const okRes = await prepareChatImageAttachment(validFile, { locale: "zh-CN" });
      expect(okRes.ok).toBe(true);
      expect(okRes.attachment?.name).toBe("geometry.png");
      expect(okRes.attachment?.dataUrl).toBe(SAMPLE_PNG_DATA_URL);

      const badFile = new File(["gif-bytes"], "anim.gif", { type: "image/gif" });
      const badRes = await prepareChatImageAttachment(badFile, { locale: "zh-CN" });
      expect(badRes.ok).toBe(false);
      expect(badRes.errorCode).toBe("INVALID_IMAGE_FORMAT");
    });

    it("buildMultimodalRequestFields 与 getDefaultImagePrompt 正确生成后端契约字段", () => {
      expect(buildMultimodalRequestFields([])).toEqual({});
      const att: ChatImageAttachment = {
        id: "img-1",
        name: "math.png",
        mimeType: "image/png",
        sizeBytes: 1234,
        dataUrl: SAMPLE_PNG_DATA_URL,
      };
      expect(buildMultimodalRequestFields([att])).toEqual({
        imageDataUrl: SAMPLE_PNG_DATA_URL,
        attachments: [
          {
            name: "math.png",
            mimeType: "image/png",
            dataUrl: SAMPLE_PNG_DATA_URL,
          },
        ],
      });
      expect(getDefaultImagePrompt("tutor", "zh-CN")).toContain("一步步引导");
      expect(getDefaultImagePrompt("agent", "zh-CN")).toContain("结合这张图片");
      expect(getDefaultImagePrompt("tutor", "en")).toContain("step by step");
    });

    it("isVisionModelUnsupportedError 与 appendTranscriptText 行为准确", () => {
      expect(isVisionModelUnsupportedError({ code: "VISION_NOT_CONFIGURED" })).toBe(true);
      expect(isVisionModelUnsupportedError({ message: "当前模型不支持视觉输入" })).toBe(true);
      expect(isVisionModelUnsupportedError({ message: "Model does not support vision" })).toBe(true);
      expect(isVisionModelUnsupportedError({ message: "网络超时" })).toBe(false);

      expect(appendTranscriptText("", "二次函数怎么配方")).toBe("二次函数怎么配方");
      expect(appendTranscriptText("这道题", "怎么解")).toBe("这道题怎么解");
      expect(appendTranscriptText("solve", "equation")).toBe("solve equation");
    });
  });

  describe("2. useSpeechRecognition 浏览器原生语音识别兼容与错误映射", () => {
    it("在无 window、无 API 或非 HTTPS 环境下优雅降级并返回清晰提示", () => {
      // @ts-expect-error simulate Node SSR without window
      delete globalThis.window;
      expect(isSpeechRecognitionSupported()).toBe(false);
      expect(getSpeechRecognitionSupportInfo().unsupportedReason).toBe("unsupported_browser");

      class FakeSpeechRecognition {}
      globalThis.window = {
        webkitSpeechRecognition: FakeSpeechRecognition,
        isSecureContext: false,
      } as unknown as Window & typeof globalThis;
      expect(isSpeechRecognitionSupported()).toBe(false);
      expect(getSpeechRecognitionSupportInfo().unsupportedReason).toBe("insecure_context");
      expect(getSpeechRecognitionUnsupportedMessage("insecure_context", "zh-CN")).toContain("HTTPS");

      globalThis.window = {
        webkitSpeechRecognition: FakeSpeechRecognition,
        isSecureContext: true,
      } as unknown as Window & typeof globalThis;
      expect(isSpeechRecognitionSupported()).toBe(true);
      expect(getSpeechRecognitionSupportInfo().unsupportedReason).toBeNull();
    });

    it("根据 locale 切换中英文识别语言并映射常见麦克风错误", () => {
      expect(resolveSpeechRecognitionLang("zh-CN")).toBe("zh-CN");
      expect(resolveSpeechRecognitionLang("en")).toBe("en-US");
      expect(mapSpeechRecognitionError("not-allowed", "zh-CN")).toContain("麦克风权限");
      expect(mapSpeechRecognitionError("audio-capture", "zh-CN")).toContain("麦克风设备");
      expect(mapSpeechRecognitionError("no-speech", "zh-CN")).toContain("清晰的声音");
      expect(mapSpeechRecognitionError("not-allowed", "en").toLowerCase()).toContain("microphone");
    });
  });

  describe("3. ReadAloudButton 与全局停止广播", () => {
    it("requestStopReadAloud 派发停止事件并取消 speechSynthesis", () => {
      const cancelMock = vi.fn();
      const dispatched: string[] = [];
      globalThis.window = {
        dispatchEvent: (ev: Event) => {
          dispatched.push(ev.type);
          return true;
        },
        speechSynthesis: {
          cancel: cancelMock,
        },
      } as unknown as Window & typeof globalThis;

      requestStopReadAloud();
      expect(dispatched).toContain(STOP_READ_ALOUD_EVENT);
      expect(cancelMock).toHaveBeenCalledTimes(1);

      stopAllReadAloud();
      expect(cancelMock).toHaveBeenCalledTimes(2);
    });

    it("ReadAloudButton 支持 disabled 属性并在不支持 speechSynthesis 时安全隐藏", () => {
      // @ts-expect-error simulate SSR without speechSynthesis
      delete globalThis.window;
      const html = renderToStaticMarkup(
        createElement(ReadAloudButton, {
          text: "这是助教回复",
          locale: "zh-CN",
          disabled: true,
        }),
      );
      expect(html).toBe("");
    });
  });

  describe("4. GlobalPersonalAssistant（含苏格拉底导学模式）多模态与朗读接入校验", () => {
    it("苏格拉底导学模式（GlobalPersonalAssistant + useStudentSocraticTutor）完整接入图片附件、语音提问、朗读按钮与考试锁禁用", () => {
      const gpaSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
      const hookSrc = readClient("features/agent/useStudentSocraticTutor.ts");
      expect(gpaSrc).toContain("prepareChatImageAttachment");
      expect(gpaSrc).toContain("extractImageFilesFromDataTransfer");
      expect(hookSrc).toContain("buildMultimodalRequestFields");
      expect(hookSrc).toContain('getDefaultImagePrompt("tutor", "zh-CN")');
      expect(gpaSrc).toContain('capture="environment"');
      expect(gpaSrc).toContain("allowEmpty={attachments.length > 0}");
      expect(gpaSrc).toContain("PromptInputAttachments");
      expect(gpaSrc).toContain("useSpeechRecognition");
      expect(gpaSrc).toContain("<ReadAloudButton");
      expect(gpaSrc).toContain("requestStopReadAloud()");
      expect(gpaSrc).toContain('data-testid="assistant-upload-image-btn"');
      expect(gpaSrc).toContain('data-testid="assistant-camera-image-btn"');
      expect(gpaSrc).toContain('data-testid="assistant-voice-input-btn"');
      expect(gpaSrc).toContain('data-testid="assistant-image-lightbox"');
      expect(hookSrc).toContain("effectiveExamLocked");
    });

    it("GlobalPersonalAssistant 完整接入图片透传、历史附件展示、语音输入、朗读按钮与视觉报错防降级", () => {
      const src = readClient("features/agent/GlobalPersonalAssistant.tsx");
      expect(src).toContain("prepareChatImageAttachment");
      expect(src).toContain("extractImageFilesFromDataTransfer");
      expect(src).toContain("buildMultimodalRequestFields");
      expect(src).toContain('getDefaultImagePrompt("agent", locale)');
      expect(src).toContain('capture="environment"');
      expect(src).toContain("allowEmpty={attachments.length > 0}");
      expect(src).toContain("PromptInputAttachments");
      expect(src).toContain("useSpeechRecognition");
      expect(src).toContain("<ReadAloudButton");
      expect(src).toContain("requestStopReadAloud()");
      expect(src).toContain("attachments: run.attachments");
      expect(src).toContain('data-testid="assistant-upload-image-btn"');
      expect(src).toContain('data-testid="assistant-camera-image-btn"');
      expect(src).toContain('data-testid="assistant-voice-input-btn"');
      expect(src).toContain('data-testid="assistant-image-lightbox"');

      // 视觉模型不支持或图片校验错误不得静默降级到无图纯文本接口
      expect(
        shouldBlockPersistentAgentFallback({
          code: "VISION_NOT_CONFIGURED",
          message: "当前模型不支持视觉输入",
        }),
      ).toBe(true);
      expect(
        shouldBlockPersistentAgentFallback({
          code: "IMAGE_TOO_LARGE",
          message: "图片超过上限",
        }),
      ).toBe(true);
    });

    it("AssistantTurnItem 用户气泡正确渲染图片缩略图与查看大图按钮", () => {
      const html = renderToStaticMarkup(
        createElement(
          I18nProvider,
          null,
          createElement(
            MessageScrollerProvider,
            null,
            createElement(AssistantTurnItem, {
              turn: {
                id: "u-1",
                role: "user",
                content: "请帮我看看这道几何题",
                attachments: [
                  {
                    name: "triangle.png",
                    mimeType: "image/png",
                    dataUrl: SAMPLE_PNG_DATA_URL,
                  },
                ],
              },
              isLatestAssistant: false,
              isStreaming: false,
              precedingUserPrompt: "",
              isHighlightedRun: false,
              isExamLocked: false,
              role: "student",
              locale: "zh-CN",
              onSelectSource: () => {},
              onCopyReply: () => {},
              onEditAndResend: () => {},
            }),
          ),
        ),
      );
      expect(html).toContain('data-testid="assistant-message-image-thumb"');
      expect(html).toContain("triangle.png");
      expect(html).toContain("查看大图：triangle.png");
    });
  });
});
