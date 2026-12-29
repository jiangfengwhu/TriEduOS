import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  FEEDBACK_MAX_ATTACHMENT_BYTES,
  FEEDBACK_MAX_ATTACHMENTS,
  validateFeedbackImageFile,
} from "../src/client/features/shell/HelpFeedbackDrawer";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";

const ROOT = resolve(process.cwd());

describe("应用内反馈闭环：截图校验、个人工单追踪与运维台预览", () => {
  it("validateFeedbackImageFile 严格校验 PNG/JPEG/WebP 与 5 MiB 上限并拦截 SVG/脚本", () => {
    expect(FEEDBACK_MAX_ATTACHMENTS).toBe(3);
    expect(FEEDBACK_MAX_ATTACHMENT_BYTES).toBe(5 * 1024 * 1024);

    expect(
      validateFeedbackImageFile({ name: "shot.png", type: "image/png", size: 120_000 }),
    ).toBeNull();
    expect(
      validateFeedbackImageFile({ name: "photo.jpg", type: "image/jpeg", size: 2 * 1024 * 1024 }),
    ).toBeNull();
    expect(
      validateFeedbackImageFile({ name: "clip.webp", type: "image/webp", size: 5 * 1024 * 1024 }),
    ).toBeNull();

    expect(
      validateFeedbackImageFile({ name: "evil.svg", type: "image/svg+xml", size: 512 }),
    ).toBe("invalid_format");
    expect(
      validateFeedbackImageFile({ name: "sneaky.svg", type: "image/png", size: 512 }),
    ).toBe("invalid_format");
    expect(
      validateFeedbackImageFile({ name: "script.js", type: "application/javascript", size: 512 }),
    ).toBe("invalid_format");
    expect(
      validateFeedbackImageFile({ name: "doc.pdf", type: "application/pdf", size: 1024 }),
    ).toBe("invalid_format");

    expect(
      validateFeedbackImageFile({
        name: "oversized.png",
        type: "image/png",
        size: 5 * 1024 * 1024 + 1,
      }),
    ).toBe("too_large");
    expect(
      validateFeedbackImageFile({ name: "empty.png", type: "image/png", size: 0 }),
    ).toBe("too_large");
  });

  it("HelpFeedbackDrawer 完整支持提交/我的反馈子视图、粘贴/拖拽/选图、隐私提示、弱网重试与沙盒降级", () => {
    const src = readFileSync(
      resolve(ROOT, "src/client/features/shell/HelpFeedbackDrawer.tsx"),
      "utf8",
    );

    expect(src).toContain('data-testid="feedback-subview-submit"');
    expect(src).toContain('data-testid="feedback-subview-mine"');
    expect(src).toContain('data-testid="feedback-receipt-view-mine"');
    expect(src).toContain('data-testid="feedback-privacy-warning"');
    expect(src).toContain('t.feedback.privacyWarning');
    expect(src).toContain("onPaste={handlePasteScreenshot}");
    expect(src).toContain("onDrop={handleDropFiles}");
    expect(src).toContain('accept="image/png,image/jpeg,image/webp"');
    expect(src).toContain("uploadFeedbackAttachmentApi");
    expect(src).toContain("fetchMyFeedbackApi");
    expect(src).toContain("hasPendingOrFailedAttachments");
    expect(src).toContain("uploadSingleDraft(item.localId, item.file)");
    expect(src).toContain("handleRemoveDraftAttachment(item.localId)");
    expect(src).toContain("if (isSandbox) return;");
    expect(src).toContain("ticket.resolutionNote");
    expect(src).not.toContain("fixed inset-0");
    expect(src).not.toContain("backdrop-blur");
    expect(src).not.toContain("transition-all");
  });

  it("AppShell 点击 feedback 站内通知直接打开帮助抽屉「我的反馈」并定位工单", () => {
    const appShellSrc = readFileSync(
      resolve(ROOT, "src/client/features/shell/AppShell.tsx"),
      "utf8",
    );
    expect(appShellSrc).toContain('=== "feedback"');
    expect(appShellSrc).toContain('openHelpFeedback("feedback", "mine"');
    expect(appShellSrc).toContain("initialFeedbackSubView={helpFeedbackSubView}");
    expect(appShellSrc).toContain("highlightedFeedbackId={helpHighlightedFeedbackId}");
  });

  it("AdminObservabilityWorkbench 展示反馈附件缩略图并提供安全预览弹窗", () => {
    const opsSrc = readFileSync(
      resolve(ROOT, "src/client/features/ops/AdminObservabilityWorkbench.tsx"),
      "utf8",
    );
    expect(opsSrc).toContain('data-testid="admin-feedback-attachments"');
    expect(opsSrc).toContain("previewFeedbackAttachment");
    expect(opsSrc).toContain("<Dialog");
    expect(opsSrc).toContain("反馈截图附件预览");
  });

  it("中英双语 i18n feedback 命名空间键 1:1 完整对齐且包含隐私脱敏提示", () => {
    const zhKeys = Object.keys(zhCN.feedback).sort();
    const enKeys = Object.keys(en.feedback).sort();
    expect(zhKeys).toEqual(enKeys);
    for (const key of zhKeys) {
      expect(zhCN.feedback[key as keyof typeof zhCN.feedback].trim().length).toBeGreaterThan(0);
      expect(en.feedback[key as keyof typeof en.feedback].trim().length).toBeGreaterThan(0);
    }
    expect(zhCN.feedback.privacyWarning).toContain("请勿截取密码、手机号或学生隐私信息");
  });
});
