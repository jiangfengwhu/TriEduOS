import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AssignmentItem } from "@shared/types";
import {
  ASSIGNMENT_CARD_SEED_POOL_SIZE,
  AssignmentCard,
  resolvePooledAssignmentCardSeed,
  resolvePooledAssignmentStampSeed,
} from "@/features/teacher/TeacherAssignmentsView";

const ROOT = resolve(process.cwd());

function readTeacherFile(fileName: string): string {
  return readFileSync(resolve(ROOT, "src/client/features/teacher", fileName), "utf8");
}

function makeSampleAssignment(overrides: Partial<AssignmentItem> = {}): AssignmentItem {
  return {
    id: "asg_perf_1",
    courseId: "crs_1",
    classId: "cls_1",
    courseNameZh: "八年级数学",
    courseNameEn: "Grade 8 Math",
    titleZh: "勾股定理综合应用练习",
    titleEn: "Pythagorean Theorem Practice",
    descriptionZh: "完成教材第 12 页 1-5 题，注意写清推导步骤。",
    descriptionEn: "",
    dueAt: "2026-06-20T21:00:00.000Z",
    status: "published",
    maxScore: 100,
    isScheduled: true,
    targetGroupIds: ["grp_a"],
    rubric: [
      { criterion: "思路完整", maxPoints: 50, description: "推理严谨" },
      { criterion: "计算准确", maxPoints: 50, description: "结果无误" },
    ],
    ...overrides,
  };
}

describe("TeacherAssignmentsView 列表首屏性能优化回归测试", () => {
  it("1. 入口主包切断重型批改与编辑依赖，改为 React.lazy + ErrorBoundary + Suspense 按需拆分", () => {
    const viewSrc = readTeacherFile("TeacherAssignmentsView.tsx");

    // 不再静态值导入批改与编辑器重依赖
    expect(viewSrc).not.toMatch(/import\s+\{[^}]*PhotoAnnotationCanvas[^}]*\}\s+from/);
    expect(viewSrc).not.toMatch(/import\s+\{[^}]*VoiceAudioBubble[^}]*\}\s+from/);
    expect(viewSrc).not.toMatch(/import\s+\{[^}]*VoiceRecorderBar[^}]*\}\s+from/);
    expect(viewSrc).not.toMatch(/import\s+\{[^}]*ClassCommentThread[^}]*\}\s+from/);
    expect(viewSrc).not.toMatch(/import\s+\{[^}]*InlineStructuredDraftShell[^}]*\}\s+from/);
    expect(viewSrc).not.toMatch(/import\s+\{[^}]*InlineTextAssistTrigger[^}]*\}\s+from/);
    expect(viewSrc).not.toMatch(/from\s+"@\/features\/agent\/structuredDraftParsers"/);
    expect(viewSrc).not.toMatch(/import\s+\{[^}]*RubricItemsEditor[^}]*\}\s+from/);

    // 批改面板、全页作业编辑器与图片批注画布均通过 React.lazy 拆分
    expect(viewSrc).toContain('import("./TeacherRedPenGradingPanel")');
    expect(viewSrc).toContain('import("./TeacherAssignmentEditorDrawer")');
    expect(viewSrc).toContain('import("@/components/assignments/PhotoAnnotationCanvas")');

    // 全页作业编辑器仅在 editorOpen 为真时挂载
    expect(viewSrc).toContain("{!isSubstituteReadOnly && editorOpen ? (");
    expect(viewSrc).toContain("<LazyAssignmentEditorDrawer");
    expect(viewSrc).toContain("<LazyRedPenGradingPanel");
    expect(viewSrc).toContain("<LazyPhotoAnnotationCanvas");
    expect(viewSrc).toContain('scope="teacher-assignments-editor-drawer"');
    expect(viewSrc).toContain('scope="teacher-assignments-redpen-grading"');
    expect(viewSrc).toContain('scope="teacher-assignments-photo-annotation"');
  });

  it("2. AssignmentCard 点击门控 LazySaveRubricTemplatePopover，首绘不挂载量规弹窗模块", () => {
    const viewSrc = readTeacherFile("TeacherAssignmentsView.tsx");
    const rubricSheetSrc = readTeacherFile("RubricTemplateManagerSheet.tsx");

    expect(viewSrc).toContain("const [rubricPopoverMounted, setRubricPopoverMounted] = useState(false);");
    expect(viewSrc).toContain("const [rubricPopoverOpen, setRubricPopoverOpen] = useState(false);");
    expect(viewSrc).toContain("rubricPopoverMounted ? (");
    expect(viewSrc).toContain("open={rubricPopoverOpen}");
    expect(viewSrc).toContain("onOpenChange={setRubricPopoverOpen}");

    // SaveRubricTemplatePopover 兼容受控 open / onOpenChange 与非受控模式
    expect(rubricSheetSrc).toContain("open?: boolean;");
    expect(rubricSheetSrc).toContain("onOpenChange?: (open: boolean) => void;");
  });

  it("3. AssignmentCard 渲染时所有元数据 Badge 与操作 Button 均输出 data-ink-disabled=\"true\"，且默认仅渲染轻量原生收藏按钮", () => {
    const html = renderToStaticMarkup(
      createElement(AssignmentCard, {
        assignment: makeSampleAssignment(),
        guardWrite: () => true,
        onOpenGrading: () => {},
        onRemindMissing: () => {},
        onClone: () => {},
        onEdit: () => {},
        onDelete: () => {},
      }),
    );

    // 4 个元数据 Badge（截止、满分、定时发布、分层布置）均禁用墨水
    const badgeMatches = html.match(/data-slot="badge"[^>]*data-ink-disabled="true"/g) ?? [];
    expect(badgeMatches.length).toBe(4);

    // 4 个操作 Button（红笔批改、一键催交、收藏量规、更多操作）均禁用墨水
    const buttonMatches = html.match(/<button\b[^>]*data-ink-disabled="true"/g) ?? [];
    expect(buttonMatches.length).toBe(4);

    // 首绘渲染收藏触发按钮，但未触发加载态或挂载弹窗内容
    expect(html).toContain('data-testid="assignment-collect-rubric-btn-asg_perf_1"');
    expect(html).not.toContain('data-rubric-popover-loading="true"');
    expect(html).not.toContain('data-testid="save-rubric-template-popover"');
  });

  it("4. 25 张作业卡片池化种子具备确定性与有限基数，确保底层 SVG 绘制缓存高命中", () => {
    const cardSeeds = new Set<string>();
    const stampSeeds = new Set<string>();

    for (let i = 0; i < 25; i += 1) {
      const id = `asg_batch_${i}`;
      const s1 = resolvePooledAssignmentCardSeed(id);
      const s2 = resolvePooledAssignmentCardSeed(id);
      expect(s1).toBe(s2);
      expect(s1).toMatch(/^asg-card-pool-\d+$/);
      cardSeeds.add(s1);

      const status = i % 3 === 0 ? "LIVE" : i % 3 === 1 ? "DRAFT" : "CLOSED";
      stampSeeds.add(resolvePooledAssignmentStampSeed(status));
    }

    expect(cardSeeds.size).toBeLessThanOrEqual(ASSIGNMENT_CARD_SEED_POOL_SIZE);
    expect(stampSeeds.size).toBe(3);
    expect([...stampSeeds].sort()).toEqual(["asg-st-closed", "asg-st-draft", "asg-st-live"]);
  });
});
