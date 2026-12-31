import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildCloneAssignmentPayload,
  buildCreateTargetClassIds,
} from "@/features/teacher/TeacherAssignmentsView";

const ROOT = resolve(process.cwd());

function readFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

describe("教师端作业跨班克隆复用与新建多班同步发布", () => {
  describe("1. buildCloneAssignmentPayload 请求参数构造", () => {
    it("对目标班级去重并透传草稿状态、ISO 截止时间与定时发布时间", () => {
      const payload = buildCloneAssignmentPayload({
        targetClassIds: [" cls_2 ", "", "cls_3", "cls_2", "   "],
        dueAt: "2026-06-15T21:00",
        publishAt: "2026-06-10T08:00",
        status: "draft",
      });

      expect(payload.targetClassIds).toEqual(["cls_2", "cls_3"]);
      expect(payload.status).toBe("draft");
      expect(payload.dueAt).toBe(new Date("2026-06-15T21:00").toISOString());
      expect(payload.publishAt).toBe(new Date("2026-06-10T08:00").toISOString());
    });

    it("缺省定时发布时显式传 null，缺省状态回退 published", () => {
      const payload = buildCloneAssignmentPayload({
        targetClassIds: ["cls_1"],
        dueAt: "2026-06-20T21:00",
        publishAt: "",
      });

      expect(payload.targetClassIds).toEqual(["cls_1"]);
      expect(payload.status).toBe("published");
      expect(payload.publishAt).toBeNull();
      expect(payload.dueAt).toBe(new Date("2026-06-20T21:00").toISOString());
    });
  });

  describe("2. buildCreateTargetClassIds 多班同步发布班级筛选", () => {
    it("剔除当前主班并对额外平行班去重", () => {
      expect(
        buildCreateTargetClassIds("cls_1", ["cls_1", " cls_2 ", "cls_3", "cls_2", ""]),
      ).toEqual(["cls_2", "cls_3"]);
    });

    it("仅选中当前主班时返回空数组", () => {
      expect(buildCreateTargetClassIds("cls_1", ["cls_1"])).toEqual([]);
      expect(buildCreateTargetClassIds("cls_1", [])).toEqual([]);
    });
  });

  describe("3. TeacherAssignmentsView 跨班克隆与多班发布界面契约", () => {
    const viewSrc = [
      readFile("src/client/features/teacher/TeacherAssignmentsView.tsx"),
      readFile("src/client/features/teacher/TeacherAssignmentEditorDrawer.tsx"),
    ].join("\n");

    it("导入并接入 cloneAssignment 与 listClassesByStatus，卡片与统一新建抽屉均具备复用入口", () => {
      expect(viewSrc).toContain("cloneAssignment");
      expect(viewSrc).toContain("listClassesByStatus");
      expect(viewSrc).toContain('data-testid={`assignment-clone-btn-${asg.id}`}');
      expect(viewSrc).toContain('data-testid="assignment-slot-tab-reuse"');
      expect(viewSrc).toContain('data-testid="assignment-slot-reuse-panel"');
      expect(viewSrc).not.toContain('data-testid="assignment-clone-reuse-dialog"');
      expect(viewSrc).toContain("await cloneAssignment(sourceId, payload)");
    });

    it("克隆面板受 guardWrite 保护，支持草稿/发布状态并在命中当前班时刷新列表", () => {
      expect(viewSrc).toContain(
        'guardWrite(reusePinnedAssignment ? "克隆作业到其他班" : "复用其他班作业")',
      );
      expect(viewSrc).toContain('data-testid="clone-status-select"');
      expect(viewSrc).toContain('value="draft"');
      expect(viewSrc).toContain("payload.targetClassIds.includes(activeClass.id)");
      expect(viewSrc).toContain("await onSaved(activeClass.id)");
    });

    it("新建抽屉仅在非编辑模式且多班时展示平行班同步选择器，并在提交时传递 targetClassIds", () => {
      expect(viewSrc).toContain("{!editingAsg && assignableClasses.length > 1 ? (");
      expect(viewSrc).toContain('data-testid="assignment-multi-class-selector"');
      expect(viewSrc).toContain('data-testid="assignment-multi-class-targeting-note"');
      expect(viewSrc).toContain("targetClassIds: extraTargetClassIds");
      // 编辑分支 updateAssignment 不传递多班同步字段
      const updateIdx = viewSrc.indexOf("await updateAssignment(editingAsg.id, {");
      const createIdx = viewSrc.indexOf("await createClassAssignment(activeClass.id, {");
      expect(updateIdx).toBeGreaterThan(-1);
      expect(createIdx).toBeGreaterThan(updateIdx);
      const updateSnippet = viewSrc.slice(updateIdx, createIdx);
      expect(updateSnippet).not.toContain("targetClassIds");
    });
  });
});
