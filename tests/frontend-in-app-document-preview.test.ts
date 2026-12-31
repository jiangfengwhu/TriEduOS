import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  clampPdfPage,
  clampPdfZoom,
  detectDocumentPreviewKind,
  extractFilenameFromUrlOrKey,
  formatFileSizeLabel,
  getPreviewKindLabel,
} from "../src/client/features/shared/document-preview-utils";

const ROOT = resolve(import.meta.dirname, "..");

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("统一站内 PDF 阅读与文档/附件预览工作台", () => {
  describe("1. 附件类型分流与辅助函数 (document-preview-utils)", () => {
    it("按 MIME 类型与扩展名准确分流 PDF / 图片 / Markdown / 文本 / 音视频 / 二进制附件", () => {
      expect(
        detectDocumentPreviewKind({
          url: "/api/textbooks/tb-math-9/pdf",
          filename: "九年级数学上册.pdf",
        }),
      ).toBe("pdf");
      expect(
        detectDocumentPreviewKind({
          url: "/api/textbooks/tb-math-9/pdf",
        }),
      ).toBe("pdf");
      expect(
        detectDocumentPreviewKind({
          url: "/api/storage/download?key=submissions%2Fhw-01.pdf&disposition=inline",
        }),
      ).toBe("pdf");
      expect(
        detectDocumentPreviewKind({
          url: "/api/storage/download?key=blob-123&disposition=inline",
          mimeType: "application/pdf",
        }),
      ).toBe("pdf");

      expect(
        detectDocumentPreviewKind({
          url: "/api/storage/download?key=photos%2Fpage1.JPG&disposition=inline",
        }),
      ).toBe("image");
      expect(
        detectDocumentPreviewKind({
          filename: "diagram.webp",
        }),
      ).toBe("image");

      expect(
        detectDocumentPreviewKind({
          filename: "课堂笔记.md",
        }),
      ).toBe("markdown");
      expect(
        detectDocumentPreviewKind({
          filename: "experiment.csv",
        }),
      ).toBe("text");
      expect(
        detectDocumentPreviewKind({
          url: "/api/storage/download?key=code%2Fsolution.py",
        }),
      ).toBe("text");

      expect(
        detectDocumentPreviewKind({
          filename: "listening.mp3",
        }),
      ).toBe("audio");
      expect(
        detectDocumentPreviewKind({
          filename: "demo.mp4",
        }),
      ).toBe("video");

      expect(
        detectDocumentPreviewKind({
          filename: "期中试卷.docx",
        }),
      ).toBe("binary");
      expect(
        detectDocumentPreviewKind({
          filename: "成绩汇总.xlsx",
        }),
      ).toBe("binary");
      expect(
        detectDocumentPreviewKind({
          filename: "资料包.zip",
        }),
      ).toBe("binary");
    });

    it("正确提取文件名、格式化体积并约束页码与缩放范围", () => {
      expect(
        extractFilenameFromUrlOrKey(
          "/api/storage/download?key=uploads%2F2026%2F%E6%95%B0%E5%AD%A6%E8%AE%B2%E4%B9%89.pdf&disposition=inline",
        ),
      ).toBe("数学讲义.pdf");
      expect(extractFilenameFromUrlOrKey("", "默认文档")).toBe("默认文档");

      expect(formatFileSizeLabel(512)).toBe("512 B");
      expect(formatFileSizeLabel(2048)).toBe("2.0 KB");
      expect(formatFileSizeLabel(3 * 1024 * 1024)).toBe("3.0 MB");
      expect(formatFileSizeLabel(null)).toBe("");

      expect(clampPdfPage(0, 12)).toBe(1);
      expect(clampPdfPage(5, 12)).toBe(5);
      expect(clampPdfPage(99, 12)).toBe(12);
      expect(clampPdfPage(Number.NaN, 12)).toBe(1);

      expect(clampPdfZoom(20)).toBe(50);
      expect(clampPdfZoom(130)).toBe(130);
      expect(clampPdfZoom(400)).toBe(250);

      expect(getPreviewKindLabel("pdf")).toBe("PDF 文档");
      expect(getPreviewKindLabel("binary")).toBe("附件文件");
    });
  });

  describe("2. 站内预览组件架构与懒加载分包守卫", () => {
    it("InAppDocumentPreviewDialog 采用宽居中工作台并 React.lazy 懒加载 InAppPdfViewer", () => {
      const dialogSrc = readClient("features/shared/InAppDocumentPreviewDialog.tsx");
      expect(dialogSrc).toContain('lazy(() => import("./InAppPdfViewer"))');
      expect(dialogSrc).toContain('data-layout-mode="workspace"');
      expect(dialogSrc).toContain("max-w-[min(96vw,72rem)]");
      expect(dialogSrc).not.toContain('target="_blank"');
      expect(dialogSrc).not.toContain("window.open");
      expect(dialogSrc).toContain("下载原文件");
    });

    it("InAppPdfViewer 动态按需加载 pdfjs-dist 且具备翻页、缩放、旋转、目录、搜索、错误重试与下载", () => {
      const viewerSrc = readClient("features/shared/InAppPdfViewer.tsx");
      expect(viewerSrc).toContain('await import("pdfjs-dist")');
      expect(viewerSrc).not.toMatch(/^import\s+.*from\s+["']pdfjs-dist["']/m);
      expect(viewerSrc).toContain('data-testid="in-app-pdf-prev-btn"');
      expect(viewerSrc).toContain('data-testid="in-app-pdf-next-btn"');
      expect(viewerSrc).toContain('data-testid="in-app-pdf-page-input"');
      expect(viewerSrc).toContain('data-testid="in-app-pdf-zoom-in-btn"');
      expect(viewerSrc).toContain('data-testid="in-app-pdf-zoom-out-btn"');
      expect(viewerSrc).toContain('data-testid="in-app-pdf-fit-width-btn"');
      expect(viewerSrc).toContain('data-testid="in-app-pdf-rotate-btn"');
      expect(viewerSrc).toContain('data-testid="in-app-pdf-search-input"');
      expect(viewerSrc).toContain('data-testid="in-app-pdf-retry-btn"');
      expect(viewerSrc).toContain("pdf-page-surface");
      expect(viewerSrc).not.toContain('target="_blank"');
      expect(viewerSrc).not.toContain("window.open");
    });
  });

  describe("3. 全站教材 / 作业 / 批改 / 扫卷 / 消息 / 通知无 PDF 与附件外跳回归守卫", () => {
    const guardedModules = [
      "features/parent/ParentTextbooksView.tsx",
      "features/student/StudentTextbooksView.tsx",
      "features/teacher/TeacherLessonPrepView.tsx",
      "components/assignments/PhotoAnnotationCanvas.tsx",
      "features/teacher/PaperScanArchiveDialog.tsx",
      "features/student/StudentAssignmentsView.tsx",
      "features/messaging/MessageTimelineBubbleList.tsx",
      "features/teacher/SubstituteHandoverPackSheet.tsx",
      "features/shared/AnnouncementFormCard.tsx",
      "features/teacher/TeacherAssignmentEditorDrawer.tsx",
    ];

    it.each(guardedModules)("%s 严禁存在 target=\"_blank\" 或 window.open 偷懒外跳", (relPath) => {
      const src = readClient(relPath);
      expect(src).not.toContain('target="_blank"');
      expect(src).not.toContain("target='_blank'");
      expect(src).not.toContain("window.open(");
    });

    it("三端教材、作业、扫卷、消息与代课交接均已接入站内预览工作台", () => {
      expect(readClient("features/parent/ParentTextbooksView.tsx")).toContain(
        "InAppDocumentPreviewDialog",
      );
      expect(readClient("features/student/StudentTextbooksView.tsx")).toContain(
        "InAppDocumentPreviewDialog",
      );
      expect(readClient("features/teacher/TeacherLessonPrepView.tsx")).toContain(
        "InAppDocumentPreviewDialog",
      );
      expect(readClient("components/assignments/PhotoAnnotationCanvas.tsx")).toContain(
        "LazyInAppPdfViewer",
      );
      expect(readClient("features/teacher/PaperScanArchiveDialog.tsx")).toContain(
        "InAppDocumentPreviewDialog",
      );
      expect(readClient("features/student/StudentAssignmentsView.tsx")).toContain(
        "InAppDocumentPreviewDialog",
      );
      expect(readClient("features/messaging/MessageTimelineBubbleList.tsx")).toContain(
        "InAppDocumentPreviewDialog",
      );
      expect(readClient("features/teacher/SubstituteHandoverPackSheet.tsx")).toContain(
        "InAppDocumentPreviewDialog",
      );
      expect(readClient("features/teacher/TeacherAssignmentEditorDrawer.tsx")).toContain(
        "InAppDocumentPreviewDialog",
      );
    });
  });

  describe("4. 全站扩展改造：分享预览 / AI Markdown 引用链接 / 家长会线上会议站内化", () => {
    it("InAppWebPreviewDialog 提供宽居中站内网页与线上会议工作台且无外跳", () => {
      const src = readClient("features/shared/InAppWebPreviewDialog.tsx");
      expect(src).toContain('data-layout-mode="workspace"');
      expect(src).toContain("max-w-[min(96vw,72rem)]");
      expect(src).toContain("<iframe");
      expect(src).not.toContain('target="_blank"');
      expect(src).not.toContain("window.open(");
    });

    it("ShareLinkDialog 改为站内宽居中弹窗懒加载 PublicSharePage 预览", () => {
      const src = readClient("features/share/ShareLinkDialog.tsx");
      expect(src).toContain('data-testid="share-link-in-app-preview-btn"');
      expect(src).toContain('data-testid="share-link-in-app-preview-dialog"');
      expect(src).toContain('import("./PublicSharePage")');
      expect(src).not.toContain('target="_blank"');
      expect(src).not.toContain("window.open(");
    });

    it("RichMarkdownMathCore 移除 target=_blank 并按类型分流至站内文档/网页预览工作台", () => {
      const src = readClient("components/ui/rich-markdown-math-core.tsx");
      expect(src).toContain("MarkdownLinkOpenContext");
      expect(src).toContain("InAppDocumentPreviewDialog");
      expect(src).toContain("InAppWebPreviewDialog");
      expect(src).not.toContain('target="_blank"');
      expect(src).not.toContain('"_blank"');
      expect(src).not.toContain("window.open(");
    });

    it("ParentConferenceSection 线上会议入口改为站内会议工作台弹窗且无外跳", () => {
      const src = readClient("features/parent/ParentConferenceSection.tsx");
      expect(src).toContain("parent-conference-meeting-btn-");
      expect(src).toContain('mode="conference"');
      expect(src).toContain("InAppWebPreviewDialog");
      expect(src).not.toContain('target="_blank"');
      expect(src).not.toContain("window.open(");
    });
  });

  describe("5. 全站递归静态扫描守卫（严防未来引入偷懒外跳）", () => {
    function collectClientTsFiles(dir: string): string[] {
      const results: string[] = [];
      for (const entry of readdirSync(dir)) {
        const full = resolve(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
          results.push(...collectClientTsFiles(full));
        } else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) {
          results.push(full);
        }
      }
      return results;
    }

    function stripComments(source: string): string {
      return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
    }

    // 明确声明且数量精确锁定的合法例外白名单（任何新增或超额均会触发单测失败）
    const ALLOWED_EXTERNAL_JUMP_WHITELIST: Record<
      string,
      {
        targetBlank?: number;
        windowOpen?: number;
        locationRedirect?: number;
        reason: string;
      }
    > = {
      "features/teacher/TeacherClassroomToolkit.tsx": {
        targetBlank: 1,
        reason: "并行 PR 负责改造的学科工具外链边界（GeoGebra/Desmos/PhET/Ptable），本任务勿修改",
      },
      "features/teacher/SchoolPlanAndQuotaPanel.tsx": {
        windowOpen: 3,
        reason: "第三方托管支付收银台（PCI-DSS 强制禁止 iframe 内嵌，且当前页需保留 3s 轮询 Webhook 回调）",
      },
      "features/agent/FamilyAIPackDialog.tsx": {
        windowOpen: 2,
        reason: "第三方托管支付收银台（PCI-DSS 强制禁止 iframe 内嵌，且当前页需保留轮询 Webhook 回调）",
      },
      "features/auth/AuthScreen.tsx": {
        locationRedirect: 1,
        reason: "OAuth 2.0 / OIDC 外部身份提供商登录协议重定向",
      },
      "features/shell/AccountSecurityDialog.tsx": {
        locationRedirect: 1,
        reason: "OAuth 2.0 第三方账号绑定协议重定向",
      },
      "components/ErrorBoundary.tsx": {
        locationRedirect: 1,
        reason: "致命渲染崩溃后的站内根路径 `/` 强制重载恢复",
      },
    };

    it("递归扫描 src/client/**/*.{ts,tsx}，除明确白名单外零 target=_blank / window.open / location 跳转", () => {
      const clientRoot = resolve(ROOT, "src/client");
      const files = collectClientTsFiles(clientRoot);
      expect(files.length).toBeGreaterThan(100);

      const violations: string[] = [];

      for (const file of files) {
        const relPath = relative(clientRoot, file).replace(/\\/g, "/");
        // 并行 PR 边界目录不纳入本次失败判定
        if (relPath.startsWith("features/subject-tools/")) {
          continue;
        }

        const code = stripComments(readFileSync(file, "utf8"));
        const targetBlankCount = (
          code.match(/target\s*=\s*(?:["']_blank["']|\{[^}]*["']_blank["'][^}]*\})/g) ?? []
        ).length;
        const windowOpenCount = (code.match(/\b(?:window|globalThis)\.open\s*\(/g) ?? []).length;
        const locationRedirectCount = (
          code.match(
            /\b(?:window\.)?location\.(?:assign|replace)\s*\(|\b(?:window\.)?location\.href\s*=/g,
          ) ?? []
        ).length;

        const allowed = ALLOWED_EXTERNAL_JUMP_WHITELIST[relPath];

        if (targetBlankCount > (allowed?.targetBlank ?? 0)) {
          violations.push(
            `${relPath}: 检测到 ${targetBlankCount} 处 target="_blank"（白名单允许 ${allowed?.targetBlank ?? 0} 处）`,
          );
        }
        if (windowOpenCount > (allowed?.windowOpen ?? 0)) {
          violations.push(
            `${relPath}: 检测到 ${windowOpenCount} 处 window.open()（白名单允许 ${allowed?.windowOpen ?? 0} 处）`,
          );
        }
        if (locationRedirectCount > (allowed?.locationRedirect ?? 0)) {
          violations.push(
            `${relPath}: 检测到 ${locationRedirectCount} 处 location 跳转（白名单允许 ${allowed?.locationRedirect ?? 0} 处）`,
          );
        }
      }

      expect(violations, `发现未授权外跳入口：\n${violations.join("\n")}`).toEqual([]);
    });
  });
});
