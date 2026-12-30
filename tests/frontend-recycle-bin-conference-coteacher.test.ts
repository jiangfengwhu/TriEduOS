import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ENTITY_TYPE_LABELS } from "../src/client/features/teacher/TeacherRecycleBinPanel";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("统一主工作区回收站并升级家长会与协管交互", () => {
  it("1. 共享组件 TeacherRecycleBinPanel 统一中文类型映射，彻底移除 TeacherRecycleBinSheet 四处抽屉与英文枚举裸渲染", () => {
    expect(existsSync(resolve(ROOT, "src/client/features/teacher/TeacherRecycleBinSheet.tsx"))).toBe(
      false,
    );
    expect(ENTITY_TYPE_LABELS).toMatchObject({
      lesson_plan: "活页教案",
      assignment: "作业",
      announcement: "班级公告",
      class: "班级",
    });

    const workbenchSrc = readClient("features/workspaces/TeacherWorkbench.tsx");
    const assignmentsSrc = readClient("features/teacher/TeacherAssignmentsView.tsx");
    const messagesSrc = readClient("features/teacher/TeacherMessagesView.tsx");
    const lessonPrepSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
    const systemSettingsSrc = readClient("features/teacher/TeacherSystemSettingsView.tsx");

    // 四处视图均不得再引用 TeacherRecycleBinSheet
    for (const [name, src] of [
      ["TeacherWorkbench", workbenchSrc],
      ["TeacherAssignmentsView", assignmentsSrc],
      ["TeacherMessagesView", messagesSrc],
      ["TeacherLessonPrepView", lessonPrepSrc],
    ] as const) {
      expect(src, `${name} 不应残留 TeacherRecycleBinSheet`).not.toContain(
        "TeacherRecycleBinSheet",
      );
    }

    // TeacherWorkbench 使用 WorkspacePageView 承载全局唯一回收站二级视图
    expect(workbenchSrc).toContain('subviewId="recycle-bin"');
    expect(workbenchSrc).toContain('testId="teacher-recycle-bin-workspace"');
    expect(workbenchSrc).toContain("TeacherRecycleBinPanel");
    expect(workbenchSrc).toContain("onOpenRecycleBin={handleOpenRecycleBin}");

    // 各模块按钮改为回调打开全局回收站（带默认分类）
    expect(lessonPrepSrc).toContain('onOpenRecycleBin?.("lesson_plan")');
    expect(assignmentsSrc).toContain('onOpenRecycleBin?.("assignment")');
    expect(messagesSrc).toContain('onOpenRecycleBin?.("announcement")');

    // 系统设置页直接复用 TeacherRecycleBinPanel，不再手写表格或裸渲染 {item.entityType}
    expect(systemSettingsSrc).toContain("<TeacherRecycleBinPanel");
    expect(systemSettingsSrc).not.toContain("{item.entityType}");
    expect(systemSettingsSrc).not.toContain("<Table>");
  });

  it("2. 备课、作业、公告删除成功后均提供 5 秒带「撤销」按钮的瞬时恢复提示", () => {
    const lessonPrepSrc = readClient("features/teacher/TeacherLessonPrepView.tsx");
    const assignmentsSrc = readClient("features/teacher/TeacherAssignmentsView.tsx");
    const messagesSrc = readClient("features/teacher/TeacherMessagesView.tsx");

    for (const [name, src, entityType] of [
      ["TeacherLessonPrepView", lessonPrepSrc, "lesson_plan"],
      ["TeacherAssignmentsView", assignmentsSrc, "assignment"],
      ["TeacherMessagesView", messagesSrc, "announcement"],
    ] as const) {
      expect(src, `${name} 需设置 5000ms 撤销窗口`).toContain("duration: 5000");
      expect(src, `${name} 需提供「撤销」操作按钮`).toContain('label: "撤销"');
      expect(src, `${name} 点击撤销需调用 restoreRecycleBinItem`).toContain(
        `restoreRecycleBinItem("${entityType}"`,
      );
    }
  });

  it("3. 家长会发布弹窗实现渐进式披露、轻量班级上下文标签与 300ms 自动防抖冲突预览", () => {
    const confSrc = readClient("features/teacher/TeacherConferencePanel.tsx");

    // 继承顶栏班级上下文 + 可按需切换
    expect(confSrc).toContain('data-testid="conference-inherited-class-badge"');
    expect(confSrc).toContain('data-testid="conference-switch-class-btn"');

    // 常见时段快捷预设 + 折叠「更多高级选项」
    expect(confSrc).toContain('data-testid="conference-time-presets"');
    expect(confSrc).toContain('data-testid="conference-advanced-toggle"');
    expect(confSrc).toContain("更多高级选项");

    // 移除手动预览按钮与清空 previewData 的重置逻辑，改为 300ms 防抖 + 请求序号/AbortController 防乱序
    expect(confSrc).not.toContain("handlePreviewSlots");
    expect(confSrc).not.toContain("setPreviewData(null)");
    expect(confSrc).toContain("300");
    expect(confSrc).toContain("new AbortController()");
    expect(confSrc).toContain("previewSeqRef.current");
    expect(confSrc).toContain("previewValidationError");
  });

  it("4. 协管教师居中弹窗接入 listSchoolTeachers 校内名录选择器并优先通过 teacherUserId 添加", () => {
    const classesSrc = readClient("features/teacher/TeacherClassesView.tsx");

    expect(classesSrc).toContain("listSchoolTeachers");
    expect(classesSrc).toContain('data-testid="co-teacher-search-input"');
    expect(classesSrc).toContain('data-testid="co-teacher-directory-list"');
    expect(classesSrc).toContain("teacherUserId: selectedSchoolTeacherId");
    expect(classesSrc).not.toContain("教师邮箱（例如 li@school.edu.cn）");
  });
});
