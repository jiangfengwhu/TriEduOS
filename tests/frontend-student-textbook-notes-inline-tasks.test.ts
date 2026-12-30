import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

const mockAcknowledgeAnnouncement = vi.fn();
const mockStreamAIStructuredDraft = vi.fn();
const mockCreateStudentMistake = vi.fn();

vi.mock("@/api", () => ({
  acknowledgeAnnouncement: (...args: unknown[]) => mockAcknowledgeAnnouncement(...args),
  streamAIStructuredDraft: (...args: unknown[]) => mockStreamAIStructuredDraft(...args),
  createStudentMistake: (...args: unknown[]) => mockCreateStudentMistake(...args),
  getActiveProviderRequestConfig: () => ({}),
  loadClientAISettings: () => ({}),
  addWorkbenchTextbooks: vi.fn(),
  createDocumentAnnotationApi: vi.fn(),
  updateDocumentAnnotationApi: vi.fn(),
  deleteDocumentAnnotationApi: vi.fn(),
  fetchStudentTextbookProgress: vi.fn().mockResolvedValue({ summary: null }),
  fetchTextbookDetail: vi.fn(),
  fetchTextbooks: vi.fn().mockResolvedValue({ textbooks: [] }),
  fetchWorkbenchTextbooks: vi.fn().mockResolvedValue({ items: [] }),
  registerAndParseDocumentApi: vi.fn(),
  removeWorkbenchTextbook: vi.fn(),
  updateStudentChapterProgress: vi.fn(),
  uploadStorageFile: vi.fn(),
}));

vi.mock("@/features/agent/GlobalAssistantContext", () => ({
  openGlobalAssistant: vi.fn(),
  useGlobalAssistantExamLocked: () => false,
  useGlobalAssistantState: () => ({ context: { userId: "stu-1" } }),
  useRegisterAssistantContext: vi.fn(),
}));

vi.mock("@/features/shared/workbench-primitives", () => ({
  useRoleSandboxWriteGuard: () => ({
    isSandbox: false,
    guardWrite: () => true,
  }),
  WorkbenchSectionSkeleton: () => createElement("div", { "data-testid": "skeleton" }),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

import { resolveStageFromGradeLevel } from "../src/client/features/student/StudentTextbooksView";
import { StudentOverviewView } from "../src/client/features/student/StudentOverviewView";
import { parseTextbookAnalysisPayload } from "../src/client/features/student/TextbookInlineAnalysisCard";

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), "utf8");
}

describe("统一教材主画布伴学批注与书架及日常轻任务原位闭环", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolveStageFromGradeLevel 正确映射小学 1-6、初中 7-9 与高中 10-12 年级", () => {
    expect(resolveStageFromGradeLevel(1)).toBe("elementary");
    expect(resolveStageFromGradeLevel(6)).toBe("elementary");
    expect(resolveStageFromGradeLevel(7)).toBe("middle");
    expect(resolveStageFromGradeLevel(9)).toBe("middle");
    expect(resolveStageFromGradeLevel(10)).toBe("high");
    expect(resolveStageFromGradeLevel(12)).toBe("high");
    expect(resolveStageFromGradeLevel(null)).toBe("all");
    expect(resolveStageFromGradeLevel(undefined)).toBe("all");
    expect(resolveStageFromGradeLevel(0)).toBe("all");
    expect(resolveStageFromGradeLevel(13)).toBe("all");
  });

  it("TextbookInlineAnalysisCard 具备按 textbookId:pageNumber 的会话级缓存与「贴为本页便签」能力", () => {
    const src = readRepoFile("src/client/features/student/TextbookInlineAnalysisCard.tsx");
    expect(src).toContain("analysisCacheRef");
    expect(src).toContain("`${textbookId}:${currentPage}`");
    expect(src).toContain('data-testid="textbook-analysis-save-note-btn"');
    expect(src).toContain("贴为本页便签");
    expect(src).toContain("externalAction");

    const parsed = parseTextbookAnalysisPayload(
      JSON.stringify({
        title: "二次函数顶点式",
        coreDefinition: "y = a(x-h)^2 + k 的顶点坐标为 (h, k)",
        pitfalls: ["注意括号内减号对应的横坐标符号"],
        examTags: ["二次函数", "配方"],
      }),
      "concept",
      "默认标题",
    );
    expect(parsed.title).toBe("二次函数顶点式");
    expect(parsed.pitfalls).toContain("注意括号内减号对应的横坐标符号");
  });

  it("StudentTextbooksView 统一选区浮标、非遮挡便签编辑区、已有批注编辑与书架直出 PDF 上传", () => {
    const src = readRepoFile("src/client/features/student/StudentTextbooksView.tsx");
    // 1. 选区浮标集成三动作且移除顶部重复伴学入口
    expect(src).not.toContain('data-testid="textbook-launch-tutor-btn"');
    expect(src).toContain('data-testid="selection-action-concept"');
    expect(src).toContain('data-testid="selection-action-exam"');
    expect(src).toContain('data-testid="selection-action-collect-mistake"');
    // 2. 退役遮挡弹窗，落地主画布非遮挡便签编辑区与编辑触发按钮
    expect(src).not.toContain('data-testid="textbook-note-composer-dialog"');
    expect(src).toContain('data-testid="textbook-inline-note-composer"');
    expect(src).toContain("updateDocumentAnnotationApi");
    expect(src).toContain("annotation-edit-btn-");
    expect(src).toContain("all-note-edit-btn-");
    // 3. 书架页眉直出 PDF 上传与拖拽区、匹配总数、分批加载、已在书架徽章
    expect(src).toContain('data-testid="bookshelf-upload-pdf-btn"');
    expect(src).toContain('data-testid="bookshelf-pdf-dropzone"');
    expect(src).toContain('data-testid="catalog-match-count"');
    expect(src).toContain('data-testid="catalog-load-more-btn"');
    expect(src).toContain("catalog-on-shelf-");
    expect(src).toContain("已在书架");
    expect(src).not.toContain(".slice(0, 20)");
  });

  it("StudentOverviewView 对无表单未读公告渲染原位「我已阅读回执」按钮，对含表单公告保持「前往填写回执」", () => {
    const baseProps = {
      workspace: null,
      encouragements: null,
      onNavigateTab: vi.fn(),
      onOpenAssignment: vi.fn(),
      onOpenMistakeReview: vi.fn(),
      onLaunchTutor: vi.fn(),
      onRefreshHub: vi.fn(),
    };

    const plainNoticeHtml = renderToStaticMarkup(
      createElement(StudentOverviewView, {
        ...baseProps,
        hub: {
          announcements: [
            {
              id: "ann-plain-1",
              audience: "students",
              titleZh: "本周五下午社团活动通知",
              titleEn: "Club notice",
              bodyZh: "请准时参加",
              bodyEn: "Please join on time",
              priority: "normal",
              authorName: "李老师",
              authorNameEn: "Ms. Li",
              publishedAt: "2026-12-30T08:00:00Z",
              acknowledgedByMe: false,
            },
          ],
        } as never,
      }),
    );
    expect(plainNoticeHtml).toContain('data-testid="overview-ack-announcement-btn"');
    expect(plainNoticeHtml).toContain("我已阅读回执");
    expect(plainNoticeHtml).toContain("查看全部公告");

    const formNoticeHtml = renderToStaticMarkup(
      createElement(StudentOverviewView, {
        ...baseProps,
        hub: {
          announcements: [
            {
              id: "ann-form-1",
              audience: "students",
              titleZh: "研学活动报名回执",
              titleEn: "Field trip form",
              bodyZh: "请填写报名信息",
              bodyEn: "Fill form",
              priority: "important",
              authorName: "李老师",
              authorNameEn: "Ms. Li",
              publishedAt: "2026-12-30T08:00:00Z",
              acknowledgedByMe: false,
              form: {
                fields: [{ id: "f1", label: "是否参加", type: "single_choice", required: true }],
              },
            },
          ],
        } as never,
      }),
    );
    expect(formNoticeHtml).not.toContain('data-testid="overview-ack-announcement-btn"');
    expect(formNoticeHtml).toContain("前往填写回执");
  });

  it("StudentWorkbench 向 StudentTextbooksView 透传 studentGradeLevel 并向 StudentOverviewView 透传 onRefreshHub", () => {
    const wbSrc = readRepoFile("src/client/features/workspaces/StudentWorkbench.tsx");
    expect(wbSrc).toContain("studentGradeLevel={hub?.enrolledClasses?.[0]?.gradeLevel ?? null}");
    expect(wbSrc).toContain("onRefreshHub={handleRefreshAll}");
  });

  it("后端 textbook_handler.go 已注册 PATCH /documents/:id/annotations/:annotationId 接口", () => {
    const handlerSrc = readRepoFile("server/internal/handler/textbook_handler.go");
    expect(handlerSrc).toContain('api.PATCH("/documents/:id/annotations/:annotationId", anyAuth, h.updateAnnotation)');
    const apiSrc = readRepoFile("src/client/lib/api.ts");
    expect(apiSrc).toContain("export function updateDocumentAnnotationApi(");
  });
});
