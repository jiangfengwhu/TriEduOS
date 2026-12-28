import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { validateUploadFile } from "../src/shared/upload-rules";
import {
  formatMessagePreviewLabel,
  isAudioAttachmentMime,
} from "../src/client/lib/messaging-utils";
import {
  detectSpeechLang,
  isSpeechSynthesisSupported,
  SPEECH_RATE_OPTIONS,
} from "../src/client/hooks/useSpeechSynthesis";
import { ReadAloudButton } from "../src/client/features/shared/ReadAloudButton";
import {
  formatAudioDuration,
  PLAYBACK_RATES,
  VoiceAudioBubble,
} from "../src/client/features/shared/VoiceAudioBubble";
import {
  MAX_VOICE_DURATION_SEC,
  VoiceRecorderBar,
} from "../src/client/features/shared/VoiceRecorderBar";
import { TextbookInlineAnalysisCard } from "../src/client/features/student/TextbookInlineAnalysisCard";
import { StudentAssignmentsView } from "../src/client/features/student/StudentAssignmentsView";
import type { StudentAssignmentDetail } from "@shared/types";

function makeStudentAssignment(
  overrides: Partial<StudentAssignmentDetail> = {},
): StudentAssignmentDetail {
  return {
    id: "asg_voice_01",
    courseId: "crs_01",
    courseNameZh: "数学",
    courseNameEn: "Mathematics",
    classId: "cls_01",
    className: "八年级(1)班",
    classNameEn: "Grade 8 Class 1",
    titleZh: "勾股定理综合训练",
    titleEn: "Pythagorean Theorem Practice",
    descriptionZh: "请写出完整推理过程。",
    descriptionEn: "Show your full derivation.",
    assignmentType: "homework",
    dueAt: "2026-12-30T12:00:00Z",
    maxScore: 100,
    status: "published",
    allowComments: true,
    questions: [],
    rubric: [],
    submissionId: "sub_voice_01",
    submissionContent: "已完成",
    quizAnswers: [],
    submissionAttachmentKey: null,
    submissionStatus: "graded",
    score: 96,
    feedback: "步骤清晰，注意书写单位。",
    voiceFeedbackKey: "homework/stu_01/1700000000-feedback.webm",
    voiceFeedbackMime: "audio/webm",
    voiceFeedbackDurationSec: 28,
    aiSuggestedScore: null,
    aiFeedback: null,
    submittedAt: "2026-12-26T09:00:00Z",
    gradedAt: "2026-12-26T12:00:00Z",
    isOverdue: false,
    ...overrides,
  };
}

describe("批改与家校语音消息及教材/评语朗读辅助", () => {
  describe("upload-rules 音频上传白名单与安全拦截", () => {
    it("允许 homework 与 messages 分类上传常见语音格式（webm/ogg/m4a/mp3/wav）", () => {
      const validCases = [
        { name: "feedback.webm", type: "audio/webm" },
        { name: "voice.ogg", type: "audio/ogg" },
        { name: "memo.m4a", type: "audio/mp4" },
        { name: "safari.m4a", type: "audio/x-m4a" },
        { name: "clip.mp3", type: "audio/mpeg" },
        { name: "record.wav", type: "audio/wav" },
      ];
      for (const category of ["homework", "messages"] as const) {
        for (const item of validCases) {
          const res = validateUploadFile(
            { name: item.name, type: item.type, size: 128 * 1024 },
            category,
          );
          expect(res.valid, `${category}/${item.name} should pass`).toBe(true);
        }
      }
    });

    it("拒绝 video/*、不合法扩展名伪装及非白名单分类（avatars/textbooks）", () => {
      expect(
        validateUploadFile(
          { name: "clip.mp4", type: "video/mp4", size: 64 * 1024 },
          "homework",
        ).valid,
      ).toBe(false);

      expect(
        validateUploadFile(
          { name: "spoof.mp4", type: "audio/mp4", size: 64 * 1024 },
          "messages",
        ).valid,
      ).toBe(false);

      expect(
        validateUploadFile(
          { name: "avatar.webm", type: "audio/webm", size: 64 * 1024 },
          "avatars",
        ).valid,
      ).toBe(false);

      expect(
        validateUploadFile(
          { name: "huge.webm", type: "audio/webm", size: 12 * 1024 * 1024 },
          "homework",
        ).valid,
      ).toBe(false);
    });
  });

  describe("家校消息语音识别与摘要标签", () => {
    it("isAudioAttachmentMime 正确识别音频 MIME 与扩展名", () => {
      expect(isAudioAttachmentMime("audio/webm;codecs=opus", "voice.webm")).toBe(true);
      expect(isAudioAttachmentMime("audio/mp4", "memo.m4a")).toBe(true);
      expect(isAudioAttachmentMime(null, "record.ogg")).toBe(true);
      expect(isAudioAttachmentMime("application/pdf", "notes.pdf")).toBe(false);
      expect(isAudioAttachmentMime("video/mp4", "video.mp4")).toBe(false);
    });

    it("formatMessagePreviewLabel 对语音消息显示 [语音消息] / [Voice message]", () => {
      expect(
        formatMessagePreviewLabel(
          { body: "", attachmentName: "v.webm", attachmentMime: "audio/webm" },
          "zh-CN",
        ),
      ).toBe("[语音消息]");
      expect(
        formatMessagePreviewLabel(
          { body: "", attachmentName: "v.m4a", attachmentMime: "audio/mp4" },
          "en",
        ),
      ).toBe("[Voice message]");
      expect(
        formatMessagePreviewLabel(
          { body: "", isRecalled: true, attachmentName: "v.webm", attachmentMime: "audio/webm" },
          "zh-CN",
        ),
      ).toBe("[消息已撤回]");
      expect(
        formatMessagePreviewLabel(
          { body: "老师您好", attachmentName: null, attachmentMime: null },
          "zh-CN",
        ),
      ).toBe("老师您好");
    });
  });

  describe("Web Speech API TTS 工具与自动降级", () => {
    it("detectSpeechLang 自动识别中英文朗读语言，语速档位为 0.8/1/1.25", () => {
      expect(detectSpeechLang("勾股定理：直角三角形两直角边的平方和等于斜边的平方。")).toBe("zh-CN");
      expect(detectSpeechLang("The Pythagorean theorem relates the three sides of a right triangle.")).toBe("en-US");
      expect(SPEECH_RATE_OPTIONS).toEqual([0.8, 1, 1.25]);
    });

    it("在不支持 speechSynthesis 的环境下 ReadAloudButton 自动隐藏且不抛错", () => {
      expect(isSpeechSynthesisSupported()).toBe(false);
      const html = renderToStaticMarkup(
        React.createElement(ReadAloudButton, {
          text: "这是一段评语",
          label: "朗读评语",
          testId: "test-read-aloud",
        }),
      );
      expect(html).toBe("");
    });
  });

  describe("VoiceAudioBubble 与 VoiceRecorderBar 渲染及降级", () => {
    it("formatAudioDuration 与倍速选项符合预期", () => {
      expect(formatAudioDuration(0)).toBe("0:00");
      expect(formatAudioDuration(65)).toBe("1:05");
      expect(formatAudioDuration(180)).toBe("3:00");
      expect(formatAudioDuration(null)).toBe("0:00");
      expect(PLAYBACK_RATES).toEqual([1, 1.5, 2]);
      expect(MAX_VOICE_DURATION_SEC).toBe(180);
    });

    it("VoiceAudioBubble 渲染内联播放器、时长与倍速切换按钮", () => {
      const html = renderToStaticMarkup(
        React.createElement(VoiceAudioBubble, {
          src: "/api/storage/download?key=homework%2Fstu_1%2Fv.webm&disposition=inline",
          durationSec: 42,
          label: "老师语音评语",
          testId: "bubble-test",
        }),
      );
      expect(html).toContain("data-testid=\"bubble-test\"");
      expect(html).toContain("老师语音评语");
      expect(html).toContain("0:42");
      expect(html).toContain("1x");
      expect(html).toContain("<audio");
    });

    it("VoiceRecorderBar 在无 MediaRecorder 环境下渲染优雅降级提示", () => {
      const html = renderToStaticMarkup(
        React.createElement(VoiceRecorderBar, {
          value: null,
          onChange: () => undefined,
          testIdPrefix: "recorder-fallback",
        }),
      );
      expect(html).toContain("data-testid=\"recorder-fallback-unsupported\"");
      expect(html).toContain("暂不支持录音");
    });
  });

  describe("业务视图集成渲染验证", () => {
    it("StudentAssignmentsView 正常渲染已批改带语音评语作业与待发布隔离作业", () => {
      const assignment = makeStudentAssignment();
      const html = renderToStaticMarkup(
        React.createElement(StudentAssignmentsView, {
          assignments: [assignment],
          studentId: "stu_01",
          onRefreshHub: () => undefined,
        }),
      );
      expect(html).toContain("勾股定理综合训练");
      expect(html).toContain("查看红笔批改");
    });

    it("StudentAssignmentsView 在无语音评语（含草稿隔离清空态）时不渲染语音播放器", () => {
      const draftHidden = makeStudentAssignment({
        submissionStatus: "submitted",
        score: null,
        feedback: null,
        voiceFeedbackKey: null,
        voiceFeedbackMime: null,
        voiceFeedbackDurationSec: null,
      });
      const html = renderToStaticMarkup(
        React.createElement(StudentAssignmentsView, {
          assignments: [draftHidden],
          studentId: "stu_01",
          onRefreshHub: () => undefined,
        }),
      );
      expect(html).not.toContain("student-voice-feedback-asg_voice_01");
    });

    it("TextbookInlineAnalysisCard 正常渲染且在无 SpeechSynthesis 环境无报错", () => {
      const html = renderToStaticMarkup(
        React.createElement(TextbookInlineAnalysisCard, {
          textbookId: "tb_1",
          textbookTitle: "八年级数学下册",
          subject: "数学",
          currentPage: 12,
          selectedExcerpt: "直角三角形两直角边的平方和等于斜边的平方。",
          pageContent: "勾股定理是平面几何的基本定理。",
        }),
      );
      expect(html).toContain("data-testid=\"textbook-inline-analysis-card\"");
      expect(html).toContain("概念拆解");
    });
  });

  describe("语音播放重试、录音卸载守卫与多朗读实例隔离契约", () => {
    it("VoiceAudioBubble 错误态提供手动重试播放按钮，VoiceRecorderBar 具备卸载守卫防 ObjectURL 泄漏", async () => {
      const { readFileSync } = await import("node:fs");
      const { resolve } = await import("node:path");
      const bubbleSrc = readFileSync(
        resolve(process.cwd(), "src/client/features/shared/VoiceAudioBubble.tsx"),
        "utf8",
      );
      expect(bubbleSrc).toContain("handleRetryPlay");
      expect(bubbleSrc).toContain("audio.load()");
      expect(bubbleSrc).toContain("retry-btn");
      expect(bubbleSrc).toContain("重试播放");

      const recorderSrc = readFileSync(
        resolve(process.cwd(), "src/client/features/shared/VoiceRecorderBar.tsx"),
        "utf8",
      );
      expect(recorderSrc).toContain("unmountedRef.current = true");
      expect(recorderSrc).toMatch(/recorder\.onstop\s*=\s*\(\)\s*=>\s*\{[\s\S]*?if\s*\(unmountedRef\.current\)/);
    });

    it("useSpeechSynthesis 维护模块级活跃实例 token 且支持暂停态调速在恢复后生效", async () => {
      const { readFileSync } = await import("node:fs");
      const { resolve } = await import("node:path");
      const hookSrc = readFileSync(
        resolve(process.cwd(), "src/client/hooks/useSpeechSynthesis.ts"),
        "utf8",
      );
      expect(hookSrc).toContain("activeSpeechOwnerToken");
      expect(hookSrc).toContain("if (isSupported && activeSpeechOwnerToken === token)");
      expect(hookSrc).toContain("pendingRateRestartRef");
      expect(hookSrc).toMatch(/statusRef\.current === "paused"[\s\S]*?pendingRateRestartRef\.current = true/);
    });
  });
});
