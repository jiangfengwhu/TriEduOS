import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AIProviderModal } from "../src/client/components/AIProviderModal";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { InlineErrorAlert } from "../src/client/components/ui/InlineErrorAlert";
import { MessageImageAttachments } from "../src/client/components/ui/MessageImageAttachments";
import { I18nProvider } from "../src/client/i18n/context";
import { createDefaultAISettings } from "../src/client/lib/ai-settings";

const ROOT = process.cwd();

function readSource(relPath: string): string {
  return readFileSync(path.join(ROOT, relPath), "utf8");
}

describe("BYOK quota recovery, multimodal chat attachments & Socratic draft isolation", () => {
  it("renders MessageImageAttachments thumbnails and ignores invalid or empty attachments", () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(MessageImageAttachments, { attachments: [], isEn: false }),
    );
    expect(emptyHtml).toBe("");

    const invalidHtml = renderToStaticMarkup(
      createElement(MessageImageAttachments, {
        attachments: [{ name: "bad.png", mimeType: "image/png", dataUrl: "https://example.com/x.png" }],
        isEn: false,
      }),
    );
    expect(invalidHtml).toBe("");

    const validDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const html = renderToStaticMarkup(
      createElement(MessageImageAttachments, {
        attachments: [
          { name: "geometry-note.png", mimeType: "image/png", dataUrl: validDataUrl },
        ],
        isEn: false,
      }),
    );
    expect(html).toContain('data-testid="message-image-attachments"');
    expect(html).toContain('data-testid="message-image-thumb-0"');
    expect(html).toContain(validDataUrl);
    expect(html).toContain("geometry-note.png");
  });

  it("defaults AIProviderModal to personal BYOK tab for teacher, student, and parent roles without exposing school tab", () => {
    const defaultSettings = createDefaultAISettings();
    for (const role of ["teacher", "student", "parent"] as const) {
      const html = renderToStaticMarkup(
        createElement(
          I18nProvider,
          null,
          createElement(
            ConfirmProvider,
            null,
            createElement(AIProviderModal, {
              open: true,
              providersData: null,
              aiSettings: defaultSettings,
              userRole: role,
              onClose: () => {},
              onSaveSettings: () => {},
            }),
          ),
        ),
      );
      expect(html).not.toContain("保存并全校生效");
      expect(html).not.toContain("学校级共享配置");
      expect(html).toContain("API Key");
    }

    const adminHtml = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(
          ConfirmProvider,
          null,
          createElement(AIProviderModal, {
            open: true,
            providersData: null,
            aiSettings: defaultSettings,
            userRole: "admin",
            onClose: () => {},
            onSaveSettings: () => {},
          }),
        ),
      ),
    );
    expect(adminHtml).toContain("保存并全校生效");
    expect(adminHtml).toContain("启用学校级共享 AI 配置");
  });

  it("renders BYOK recovery CTA in InlineErrorAlert when errorCode is AI_DAILY_QUOTA_EXCEEDED", () => {
    const html = renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(InlineErrorAlert, {
          message: "今日 AI 配额已用尽",
          errorCode: "AI_DAILY_QUOTA_EXCEEDED",
          requestId: "req_byok_test_1",
        }),
      ),
    );
    expect(html).toContain("req_byok_test_1");
    expect(html).toContain('data-testid="inline-error-open-byok"');
  });

  it("wires errorCode and requestId into InlineErrorAlert across all 6 AI panels and passes BYOK config in TextbookLibraryPanel", () => {
    const panels = [
      "src/client/components/agent/GlobalAgentDrawer.tsx",
      "src/client/components/textbooks/TextbookLibraryPanel.tsx",
      "src/client/components/teacher/LessonPrepStudio.tsx",
      "src/client/components/teacher/AssignmentsGradingPanel.tsx",
      "src/client/components/parent/ParentOverviewTimelinePanel.tsx",
      "src/client/components/student/MistakeNotebookPanel.tsx",
    ];
    for (const panelPath of panels) {
      const src = readSource(panelPath);
      expect(src, `${panelPath} should render InlineErrorAlert`).toContain("<InlineErrorAlert");
      expect(src, `${panelPath} should pass errorCode to InlineErrorAlert`).toContain("errorCode={");
      expect(src, `${panelPath} should pass requestId to InlineErrorAlert`).toContain("requestId={");
    }

    const textbookSrc = readSource("src/client/components/textbooks/TextbookLibraryPanel.tsx");
    expect(textbookSrc).toContain("getActiveProviderRequestConfig(");
    expect(textbookSrc).toContain("generateChapterPractice(");
  });

  it("eliminates duplicate imageDataUrl transmission alongside attachments in chat send paths", () => {
    const providerSrc = readSource("src/client/agent/GlobalAgentProvider.tsx");
    const drawerSrc = readSource("src/client/components/agent/GlobalAgentDrawer.tsx");
    const tutorSrc = readSource("src/client/components/student/SocraticTutorPanel.tsx");

    expect(providerSrc).not.toContain("imageDataUrl: primaryImageDataUrl");
    expect(drawerSrc).not.toContain("imageDataUrl:");
    expect(tutorSrc).not.toContain("imageDataUrl:");
    expect(providerSrc).toContain("draftAttachments");
    expect(providerSrc).toContain("setDraftAttachments");
  });

  it("isolates Socratic PDF launch from Global Agent draftInput and prevents deep-link draft overwrite", () => {
    const pdfSrc = readSource("src/client/components/textbooks/PdfAnnotatorViewer.tsx");
    const launchBlockStart = pdfSrc.indexOf("function launchSocraticAI");
    const launchBlockEnd = pdfSrc.indexOf("function ", launchBlockStart + 20);
    const launchBlock = pdfSrc.slice(launchBlockStart, launchBlockEnd > 0 ? launchBlockEnd : launchBlockStart + 800);
    expect(launchBlock).toContain('mode: "socratic"');
    expect(launchBlock).toContain("initialPrompt: prompt");
    expect(launchBlock).not.toMatch(/^\s*prompt,\s*$/m);

    const providerSrc = readSource("src/client/agent/GlobalAgentProvider.tsx");
    expect(providerSrc).toContain('targetMode !== "socratic"');

    const tutorSrc = readSource("src/client/components/student/SocraticTutorPanel.tsx");
    expect(tutorSrc).toContain("loadedDraftKeyRef.current = nextDraftKey");
    expect(tutorSrc).toContain("pendingAttachments");
    expect(tutorSrc).toContain("retryAttachments");
  });
});
