import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  ALLOWED_CHAT_DOCUMENT_EXTENSIONS,
  applyDocumentCharBudget,
  buildMultimodalRequestFields,
  buildPromptWithDocumentAttachments,
  calculateTotalImageDataUrlBytes,
  CHAT_ATTACHMENT_ACCEPT_ATTR,
  classifyChatAttachmentFile,
  decodeTextBytesWithFallback,
  DEFAULT_MAX_CHAT_DOCUMENT_CHARS,
  DEFAULT_MAX_CHAT_DOCUMENT_COUNT,
  DEFAULT_MAX_CHAT_IMAGE_COUNT,
  DEFAULT_MAX_CHAT_TOTAL_DOCUMENT_CHARS,
  DEFAULT_MAX_CHAT_TOTAL_IMAGE_DATA_URL_BYTES,
  getChatDocumentKind,
  getDefaultDocumentPrompt,
  mergeChatDocumentAttachments,
  mergeChatImageAttachments,
  parsePromptWithDocumentBlocks,
  prepareChatDocumentAttachment,
  type ChatDocumentAttachment,
  type ChatImageAttachment,
} from "../src/client/lib/chat-attachments";
import { AssistantTurnItem } from "../src/client/features/agent/GlobalPersonalAssistant";
import { MessageScrollerProvider } from "../src/client/components/ui/message-scroller";
import { I18nProvider } from "../src/client/core";

const ROOT = resolve(process.cwd());
const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function makeImageAttachment(idx: number, payloadLength = 200): ChatImageAttachment {
  const prefix = `data:image/png;base64,IMG${idx}_`;
  const padLen = Math.max(0, payloadLength - prefix.length);
  const dataUrl = prefix + "A".repeat(padLen);
  return {
    id: `img-${idx}`,
    name: `photo-${idx}.png`,
    mimeType: "image/png",
    sizeBytes: Math.floor((dataUrl.length * 3) / 4),
    dataUrl,
  };
}

function makeDocAttachment(
  idx: number,
  textLength: number,
  kind: ChatDocumentAttachment["kind"] = "txt",
): ChatDocumentAttachment {
  const text = `文档${idx}_` + "题".repeat(Math.max(0, textLength - `文档${idx}_`.length));
  return {
    id: `doc-${idx}`,
    name: `material-${idx}.${kind}`,
    kind,
    mimeType: "text/plain",
    sizeBytes: text.length * 3,
    extractedText: text,
    charCount: text.length,
    originalCharCount: text.length,
    truncated: false,
  };
}

describe("多图累加（4图/9MB）与浏览器端教学文档解析附件", () => {
  describe("1. 多图容量配置、4 图累加与 9 MB 总编码体积拦截", () => {
    it("对齐后端 4 图数量与 9 MB 总编码上限，并开放 5 类教学文档 accept 白名单", () => {
      expect(DEFAULT_MAX_CHAT_IMAGE_COUNT).toBe(4);
      expect(DEFAULT_MAX_CHAT_TOTAL_IMAGE_DATA_URL_BYTES).toBe(9 * 1024 * 1024);
      expect(DEFAULT_MAX_CHAT_DOCUMENT_COUNT).toBe(3);
      expect(DEFAULT_MAX_CHAT_DOCUMENT_CHARS).toBe(12_000);
      expect(DEFAULT_MAX_CHAT_TOTAL_DOCUMENT_CHARS).toBe(24_000);
      expect(ALLOWED_CHAT_DOCUMENT_EXTENSIONS).toEqual([".pdf", ".docx", ".txt", ".md", ".csv"]);
      for (const ext of ALLOWED_CHAT_DOCUMENT_EXTENSIONS) {
        expect(CHAT_ATTACHMENT_ACCEPT_ATTR).toContain(ext);
      }
      expect(CHAT_ATTACHMENT_ACCEPT_ATTR).toContain("image/png");
      expect(CHAT_ATTACHMENT_ACCEPT_ATTR).toContain("image/jpeg");
      expect(CHAT_ATTACHMENT_ACCEPT_ATTR).toContain("image/webp");
    });

    it("支持分批累加最多 4 张图片，第 5 张被拦截且保留已选 4 张并给出提示", () => {
      const img1 = makeImageAttachment(1);
      const img2 = makeImageAttachment(2);
      const img3 = makeImageAttachment(3);
      const img4 = makeImageAttachment(4);
      const img5 = makeImageAttachment(5);

      const batch1 = mergeChatImageAttachments([], [img1, img2], { locale: "zh-CN" });
      expect(batch1.attachments).toHaveLength(2);
      expect(batch1.addedCount).toBe(2);
      expect(batch1.warningMessage).toBeUndefined();

      const batch2 = mergeChatImageAttachments(batch1.attachments, [img3, img4, img5], {
        locale: "zh-CN",
      });
      expect(batch2.attachments).toHaveLength(4);
      expect(batch2.attachments.map((a) => a.id)).toEqual(["img-1", "img-2", "img-3", "img-4"]);
      expect(batch2.addedCount).toBe(2);
      expect(batch2.rejectedCountLimit).toBe(1);
      expect(batch2.warningMessage).toContain("最多附带 4 张图片");

      // buildMultimodalRequestFields 透传全部 4 张并保留首图 imageDataUrl 兼容字段
      const fields = buildMultimodalRequestFields(batch2.attachments);
      expect(fields.imageDataUrl).toBe(img1.dataUrl);
      expect(fields.attachments).toHaveLength(4);
    });

    it("总编码数据超过 9 MB 上限时保留合法图片并拦截超限项", () => {
      const imgA = makeImageAttachment(1, 5 * 1024 * 1024);
      const imgB = makeImageAttachment(2, 3 * 1024 * 1024);
      const imgC = makeImageAttachment(3, 2 * 1024 * 1024);

      const merged = mergeChatImageAttachments([imgA], [imgB, imgC], { locale: "zh-CN" });
      expect(merged.attachments).toHaveLength(2);
      expect(merged.attachments.map((a) => a.id)).toEqual(["img-1", "img-2"]);
      expect(calculateTotalImageDataUrlBytes(merged.attachments)).toBe(8 * 1024 * 1024);
      expect(merged.rejectedBytesLimit).toBe(1);
      expect(merged.warningMessage).toContain("9.00 MB");
    });

    it("重复图片自动去重且不占用名额", () => {
      const img1 = makeImageAttachment(1);
      const merged = mergeChatImageAttachments([img1], [img1], { locale: "zh-CN" });
      expect(merged.attachments).toHaveLength(1);
      expect(merged.skippedDuplicateCount).toBe(1);
      expect(merged.warningMessage).toContain("无需重复添加");
    });
  });

  describe("2. 5 类教学文档提取、GB18030 回退、扫描版 PDF 拦截与字符预算裁剪", () => {
    it("正确区分图片、文档与不支持的文件类型", () => {
      expect(classifyChatAttachmentFile({ name: "a.png", type: "image/png" })).toBe("image");
      expect(classifyChatAttachmentFile({ name: "lesson.pdf", type: "application/pdf" })).toBe(
        "document",
      );
      expect(classifyChatAttachmentFile({ name: "plan.docx", type: "" })).toBe("document");
      expect(classifyChatAttachmentFile({ name: "notes.md", type: "text/markdown" })).toBe(
        "document",
      );
      expect(classifyChatAttachmentFile({ name: "scores.csv", type: "text/csv" })).toBe("document");
      expect(classifyChatAttachmentFile({ name: "outline.txt", type: "text/plain" })).toBe(
        "document",
      );
      expect(classifyChatAttachmentFile({ name: "archive.zip", type: "application/zip" })).toBe(
        "unsupported",
      );
      expect(getChatDocumentKind({ name: "README.MD", type: "" })).toBe("md");
    });

    it("支持 TXT、MD、CSV 的 UTF-8 文本提取，并在 GB18030 中文 CSV 时自动回退解码无乱码", async () => {
      const txtFile = new File(["第一单元：二次函数图像与性质\r\n顶点式推导"], "unit1.txt", {
        type: "text/plain",
      });
      const txtRes = await prepareChatDocumentAttachment(txtFile);
      expect(txtRes.ok).toBe(true);
      expect(txtRes.attachment?.kind).toBe("txt");
      expect(txtRes.attachment?.encoding).toBe("utf-8");
      expect(txtRes.attachment?.extractedText).toContain("二次函数图像与性质");

      const mdFile = new File(["# 期中复习提纲\n- 勾股定理\n- 相似三角形"], "review.md", {
        type: "text/markdown",
      });
      const mdRes = await prepareChatDocumentAttachment(mdFile);
      expect(mdRes.ok).toBe(true);
      expect(mdRes.attachment?.kind).toBe("md");
      expect(mdRes.attachment?.extractedText).toContain("勾股定理");

      // GB18030 字节编码："姓名,数学\n张三,98"
      // 姓=D0 D5, 名=C3 FB, 数=CA FD, 学=D1 A7, 张=D5 C5, 三=C8 FD
      const gb18030Bytes = new Uint8Array([
        0xd0, 0xd5, 0xc3, 0xfb, 0x2c, 0xca, 0xfd, 0xd1, 0xa7, 0x0a, 0xd5, 0xc5, 0xc8, 0xfd, 0x2c,
        0x39, 0x38,
      ]);
      const decoded = decodeTextBytesWithFallback(gb18030Bytes);
      expect(decoded.encoding).toBe("gb18030");
      expect(decoded.text).toBe("姓名,数学\n张三,98");
      expect(decoded.text).not.toContain("\uFFFD");

      const csvFile = new File([gb18030Bytes], "期中成绩单.csv", { type: "text/csv" });
      const csvRes = await prepareChatDocumentAttachment(csvFile);
      expect(csvRes.ok).toBe(true);
      expect(csvRes.attachment?.kind).toBe("csv");
      expect(csvRes.attachment?.encoding).toBe("gb18030");
      expect(csvRes.attachment?.extractedText).toContain("姓名,数学");
      expect(csvRes.attachment?.extractedText).toContain("张三,98");
    });

    it("支持 PDF 与 DOCX 文本提取，并拦截扫描版空文本 PDF 且提示转图上传", async () => {
      const pdfFile = new File(["%PDF-1.4 mock"], "期末试卷.pdf", { type: "application/pdf" });
      const pdfOk = await prepareChatDocumentAttachment(pdfFile, {
        extractPdfText: vi.fn(async () => ({
          text: "一、选择题\n1. 已知二次函数 y = x^2 - 2x + 3 的最小值为 2。",
          pageCount: 3,
        })),
      });
      expect(pdfOk.ok).toBe(true);
      expect(pdfOk.attachment?.kind).toBe("pdf");
      expect(pdfOk.attachment?.pageCount).toBe(3);
      expect(pdfOk.attachment?.extractedText).toContain("二次函数");

      // 扫描版纯图片 PDF：提取结果为空白，必须阻止发送并提示转图上传
      const scannedPdfFile = new File(["%PDF-1.4 scanned"], "扫描讲义.pdf", {
        type: "application/pdf",
      });
      const scannedRes = await prepareChatDocumentAttachment(scannedPdfFile, {
        extractPdfText: vi.fn(async () => ({ text: "   \n\n  ", pageCount: 4 })),
      });
      expect(scannedRes.ok).toBe(false);
      expect(scannedRes.errorCode).toBe("EMPTY_PDF_TEXT");
      expect(scannedRes.errorMessage).toContain("扫描版");
      expect(scannedRes.errorMessage).toContain("图片");

      // DOCX 复用 preparseDocxInBrowser 契约
      const docxFile = new File(["PK\x03\x04mock"], "教案设计.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      });
      const docxOk = await prepareChatDocumentAttachment(docxFile, {
        parseDocx: vi.fn(async () => ({
          chunks: [
            { pageNumber: 1, heading: "教学目标", content: "掌握一次函数解析式的待定系数法。" },
            { pageNumber: 2, heading: "课堂例题", content: "已知直线经过 (1, 2) 与 (3, 6)。" },
          ],
          outline: [],
          summaryText: "",
          pageCount: 2,
        })),
      });
      expect(docxOk.ok).toBe(true);
      expect(docxOk.attachment?.kind).toBe("docx");
      expect(docxOk.attachment?.extractedText).toContain("教学目标");
      expect(docxOk.attachment?.extractedText).toContain("待定系数法");
    });

    it("单文档按 12,000 字符裁剪，多文档限制最多 3 份且合计按 24,000 字符均衡裁剪", async () => {
      const longText = "甲".repeat(15_000);
      const longFile = new File([longText], "长教案.txt", { type: "text/plain" });
      const longRes = await prepareChatDocumentAttachment(longFile);
      expect(longRes.ok).toBe(true);
      expect(longRes.attachment?.charCount).toBe(12_000);
      expect(longRes.attachment?.originalCharCount).toBe(15_000);
      expect(longRes.attachment?.truncated).toBe(true);

      const d1 = makeDocAttachment(1, 12_000, "pdf");
      const d2 = makeDocAttachment(2, 12_000, "docx");
      const d3 = makeDocAttachment(3, 12_000, "csv");
      const d4 = makeDocAttachment(4, 2_000, "md");

      const merged = mergeChatDocumentAttachments([d1], [d2, d3, d4], { locale: "zh-CN" });
      expect(merged.documents).toHaveLength(3);
      expect(merged.rejectedCountLimit).toBe(1);
      expect(merged.truncatedByBudget).toBe(true);
      const totalChars = merged.documents.reduce((acc, doc) => acc + doc.charCount, 0);
      expect(totalChars).toBe(24_000);
      // 注水法确保 3 份等长文档均分 8,000 字，不会把第 3 份裁成 0 字
      expect(merged.documents.map((d) => d.charCount)).toEqual([8_000, 8_000, 8_000]);
      expect(merged.warningMessage).toContain("最多附带 3 份");
      expect(merged.warningMessage).toContain("24,000");

      // 非等长注水法：短文档 2,000 字完整保留，两份长文档各得 11,000 字
      const uneven = applyDocumentCharBudget([
        makeDocAttachment(1, 2_000, "txt"),
        makeDocAttachment(2, 12_000, "pdf"),
        makeDocAttachment(3, 12_000, "docx"),
      ]);
      expect(uneven.anyTruncatedByTotal).toBe(true);
      expect(uneven.documents.map((d) => d.charCount)).toEqual([2_000, 11_000, 11_000]);
    });
  });

  describe("3. 结构化文档分隔块拼接、解析与用户气泡卡片渲染", () => {
    it("buildPromptWithDocumentAttachments 与 parsePromptWithDocumentBlocks 完整往返", () => {
      const doc = makeDocAttachment(1, 80, "csv");
      doc.name = "期中成绩.csv";
      const composed = buildPromptWithDocumentAttachments("请帮我分析班级分数段分布", [doc]);
      expect(composed).toContain("请帮我分析班级分数段分布");
      expect(composed).toContain('<<<DOC_ATTACHMENT_START name="期中成绩.csv" kind="csv"');
      expect(composed).toContain("<<<DOC_ATTACHMENT_END>>>");

      const parsed = parsePromptWithDocumentBlocks(composed);
      expect(parsed.displayContent).toBe("请帮我分析班级分数段分布");
      expect(parsed.documents).toHaveLength(1);
      expect(parsed.documents[0].name).toBe("期中成绩.csv");
      expect(parsed.documents[0].kind).toBe("csv");
      expect(parsed.documents[0].extractedText).toBe(doc.extractedText);

      expect(getDefaultDocumentPrompt("agent", "zh-CN")).toContain("教学文档");
      expect(getDefaultDocumentPrompt("tutor", "en")).toContain("document");
    });

    it("AssistantTurnItem 在用户气泡中展示多图缩略图与简洁文档卡片（含历史持久化分隔块回放）", () => {
      const doc = makeDocAttachment(1, 120, "pdf");
      doc.name = "几何专题讲义.pdf";
      const persistedContent = buildPromptWithDocumentAttachments("请总结核心考点", [doc]);

      const html = renderToStaticMarkup(
        createElement(
          I18nProvider,
          null,
          createElement(
            MessageScrollerProvider,
            null,
            createElement(AssistantTurnItem, {
              turn: {
                id: "u-multi-1",
                role: "user",
                content: persistedContent,
                attachments: [
                  { name: "fig-1.png", mimeType: "image/png", dataUrl: SAMPLE_PNG_DATA_URL },
                  { name: "fig-2.png", mimeType: "image/png", dataUrl: SAMPLE_PNG_DATA_URL },
                ],
              },
              isLatestAssistant: false,
              isStreaming: false,
              precedingUserPrompt: "",
              isHighlightedRun: false,
              isExamLocked: false,
              role: "teacher",
              locale: "zh-CN",
              onSelectSource: () => {},
              onCopyReply: () => {},
              onEditAndResend: () => {},
            }),
          ),
        ),
      );

      expect(html).toContain("请总结核心考点");
      expect(html).not.toContain("<<<DOC_ATTACHMENT_START");
      expect(html).toContain('data-testid="assistant-message-doc-card"');
      expect(html).toContain("几何专题讲义.pdf");
      expect(html).toContain("PDF");
      expect(html).toContain("fig-1.png");
      expect(html).toContain("fig-2.png");
    });

    it("GlobalPersonalAssistant 正确接入 multiple、文档 accept、累加处理、考试锁与宽居中文档预览弹窗", () => {
      const src = readFileSync(
        resolve(ROOT, "src/client/features/agent/GlobalPersonalAssistant.tsx"),
        "utf8",
      );
      expect(src).toContain("multiple");
      expect(src).toContain("accept={CHAT_ATTACHMENT_ACCEPT_ATTR}");
      expect(src).toContain("handleIncomingFiles");
      expect(src).toContain("mergeChatImageAttachments");
      expect(src).toContain("mergeChatDocumentAttachments");
      expect(src).toContain("prepareChatDocumentAttachment");
      expect(src).toContain("buildPromptWithDocumentAttachments");
      expect(src).toContain('data-testid="assistant-pending-doc-attachment"');
      expect(src).toContain('data-testid="assistant-document-preview-dialog"');
      expect(src).toContain("限时测验进行中，暂不可上传图片或文档。");
      expect(src).toContain("限时测验进行中，暂不可拖入图片或文档。");
      expect(src).toContain("限时测验进行中，暂不可粘贴图片或文档。");
    });
  });
});
