import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());

function readClientFile(relPath: string): string {
  return readFileSync(resolve(ROOT, relPath), "utf8");
}

describe("教师端写入流全面原位化与二级库/回执视图收口回归测试", () => {
  it("1. 评分量规导入/保存已原位化为 Popover，并消除 TeacherAssignmentsView 重复弹窗挂载", () => {
    const rubricSrc = readClientFile("src/client/features/teacher/RubricTemplateManagerSheet.tsx");
    const asgSrc = [
      readClientFile("src/client/features/teacher/TeacherAssignmentsView.tsx"),
      readClientFile("src/client/features/teacher/TeacherAssignmentEditorDrawer.tsx"),
    ].join("\n");

    expect(rubricSrc).toContain("export function SaveRubricTemplatePopover");
    expect(rubricSrc).toContain("export function RubricTemplatePickerPopover");
    expect(rubricSrc).not.toContain("export function SaveRubricTemplateDialog");
    expect(rubricSrc).not.toContain("export function RubricTemplatePickerDialog");
    expect(rubricSrc).toContain("data-testid=\"save-rubric-template-popover\"");
    expect(rubricSrc).toContain("data-testid=\"rubric-template-picker-popover\"");
    expect(rubricSrc).toContain("data-testid=\"save-rubric-meta-toggle\"");

    expect(asgSrc).toContain("RubricTemplatePickerPopover");
    expect(asgSrc).toContain("SaveRubricTemplatePopover");
    expect(asgSrc).not.toContain("SaveRubricTemplateDialog");
    expect(asgSrc).not.toContain("RubricTemplatePickerDialog");
    expect(asgSrc).not.toContain("collectRubricAssignment");
    expect(asgSrc).not.toContain("rubricPickerOpen");
    expect(asgSrc).not.toContain("saveRubricDialogOpen");
  });

  it("2. 量规模板库与评语库收口为统一双 Tab 二级资源库，且移除独立评语草稿弹窗", () => {
    const rubricSrc = readClientFile("src/client/features/teacher/RubricTemplateManagerSheet.tsx");
    const asgSrc = [
      readClientFile("src/client/features/teacher/TeacherAssignmentsView.tsx"),
      readClientFile("src/client/features/teacher/TeacherRedPenGradingPanel.tsx"),
    ].join("\n");

    expect(rubricSrc).toContain("data-testid=\"resource-library-tab-rubrics\"");
    expect(rubricSrc).toContain("data-testid=\"resource-library-tab-comments\"");
    expect(rubricSrc).toContain("data-testid=\"resource-library-comments-panel\"");
    expect(rubricSrc).toContain("评分量规");
    expect(rubricSrc).toContain("高频评语");
    expect(rubricSrc).toContain("data-testid=\"comment-library-search-input\"");
    expect(rubricSrc).toContain("data-testid=\"comment-library-create-btn\"");

    expect(asgSrc).not.toContain("teacher-comment-template-prefill-dialog");
    expect(asgSrc).toContain("teacher-comment-template-inline-draft");
    expect(asgSrc).toContain("comment-template-draft-submit-btn");
    expect(asgSrc).toContain("comment-bank-open-library-btn");
    expect(asgSrc).toContain("量规与评语库");
  });

  it("3. 成绩册权重配置从右侧 Sheet 改为宽幅原位折叠配置条，且顶栏收口为 <=4 个顶层入口 + 更多菜单", () => {
    const gbSrc = readClientFile("src/client/features/teacher/TeacherGradebookView.tsx");

    expect(gbSrc).not.toContain("@/components/ui/sheet");
    expect(gbSrc).not.toContain("<SheetContent");
    expect(gbSrc).toContain("Collapsible");
    expect(gbSrc).toContain("data-testid=\"gradebook-weights-sheet\"");
    expect(gbSrc).toContain("data-testid=\"gradebook-weights-trigger\"");
    expect(gbSrc).toContain("data-testid=\"gradebook-more-actions-btn\"");
    expect(gbSrc).toContain("DropdownMenu");
    expect(gbSrc).toContain("data-testid=\"gradebook-export-csv-btn\"");
    expect(gbSrc).toContain("data-testid=\"gradebook-term-report-cards-trigger\"");
  });

  it("4. 公告已读回执与收集表填报统计合并为统一双 Tab 进度视图，并移除右侧 receiptsOpen Sheet", () => {
    const msgSrc = readClientFile("src/client/features/teacher/TeacherMessagesView.tsx");
    const formCardSrc = readClientFile("src/client/features/shared/AnnouncementFormCard.tsx");

    expect(msgSrc).not.toContain("@/components/ui/sheet");
    expect(msgSrc).not.toContain("<SheetContent");
    expect(msgSrc).not.toContain("receiptsOpen");
    expect(msgSrc).toContain("AnnouncementFormSummarySheet");
    expect(msgSrc).toContain("exportAnnouncementReceiptsCsv");

    expect(formCardSrc).toContain("data-testid=\"announcement-form-summary-sheet\"");
    expect(formCardSrc).toContain("data-layout-mode=\"workspace\"");
    expect(formCardSrc).toContain("data-testid=\"announcement-progress-tab-receipts\"");
    expect(formCardSrc).toContain("data-testid=\"announcement-progress-tab-form\"");
    expect(formCardSrc).toContain("已读回执");
    expect(formCardSrc).toContain("收集表填报统计");
    expect(formCardSrc).toContain("微信链接回执");
    expect(formCardSrc).toContain("站内已读");
    expect(formCardSrc).not.toContain("<SheetContent");
  });

  it("5. 学校套餐变更、退款与转账凭证表单已原位展开，保留下单与财务凭证查看弹窗", () => {
    const planSrc = readClientFile("src/client/features/teacher/SchoolPlanAndQuotaPanel.tsx");

    expect(planSrc).toContain("data-testid=\"schedule-plan-change-inline\"");
    expect(planSrc).toContain("data-testid=\"proof-order-inline-row\"");
    expect(planSrc).toContain("data-testid=\"refund-order-inline-row\"");
    expect(planSrc).not.toContain("schedule-plan-change-dialog");
    expect(planSrc).not.toContain("refund-order-dialog");
    expect(planSrc).not.toContain("proof-order-dialog");

    // 保留两个合理的多字段/凭证弹窗
    expect(planSrc).toContain("open={checkoutOpen}");
    expect(planSrc).toContain("open={Boolean(voucherDetail)}");
  });

  it("6. 教职工新增改为列表顶部原位展开表单，默认展示 2 个必填项且 4 个可选项收纳进 Collapsible", () => {
    const staffSrc = readClientFile("src/client/features/teacher/SchoolStaffManagementPanel.tsx");

    expect(staffSrc).not.toContain("@/components/ui/dialog");
    expect(staffSrc).not.toContain("<Dialog");
    expect(staffSrc).toContain("data-testid=\"staff-provision-inline-form\"");
    expect(staffSrc).toContain("data-testid=\"provision-teacher-name\"");
    expect(staffSrc).toContain("data-testid=\"provision-teacher-email\"");
    expect(staffSrc).toContain("data-testid=\"provision-optional-fields-toggle\"");
    expect(staffSrc).toContain("Collapsible");
    expect(staffSrc).toContain("setProvisionOpen(false)");
  });

  it("7. 本次改造的所有前端文件严格遵守 Looseleaf 视觉红线", () => {
    const touchedFiles = [
      "src/client/features/teacher/RubricTemplateManagerSheet.tsx",
      "src/client/features/teacher/TeacherAssignmentsView.tsx",
      "src/client/features/teacher/TeacherRedPenGradingPanel.tsx",
      "src/client/features/teacher/TeacherAssignmentEditorDrawer.tsx",
      "src/client/features/teacher/TeacherGradebookView.tsx",
      "src/client/features/teacher/TeacherMessagesView.tsx",
      "src/client/features/shared/AnnouncementFormCard.tsx",
      "src/client/features/teacher/SchoolPlanAndQuotaPanel.tsx",
      "src/client/features/teacher/SchoolStaffManagementPanel.tsx",
    ];

    for (const relPath of touchedFiles) {
      const src = readClientFile(relPath);
      expect(src, `${relPath} 不得包含 fixed inset-0`).not.toContain("fixed inset-0");
      expect(src, `${relPath} 不得包含 slate- 颜色类`).not.toMatch(/\bslate-\d+/);
      expect(src, `${relPath} 不得包含 transition-all`).not.toContain("transition-all");
      expect(src, `${relPath} 不得包含 backdrop-blur`).not.toContain("backdrop-blur");
      expect(src, `${relPath} 不得包含 bg-white`).not.toMatch(/\bbg-white\b/);
      expect(src, `${relPath} 不得包含 bg-gradient-to-`).not.toContain("bg-gradient-to-");
      expect(src, `${relPath} 不得包含 text-[10px]`).not.toContain("text-[10px]");
      expect(src, `${relPath} 不得包含 text-[11px]`).not.toContain("text-[11px]");
    }
  });
});
