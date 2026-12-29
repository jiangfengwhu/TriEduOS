import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { API_ERROR_CODES } from "../src/shared/error-codes";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import { en } from "../src/client/i18n/dictionaries/en";

describe("家长会与答疑预约契约与视觉红线校验", () => {
  it("新增家长会预约错误码已注册且中英词典 1:1 对齐", () => {
    const requiredCodes = [
      "CONFERENCE_SLOT_FULL",
      "CONFERENCE_ALREADY_BOOKED",
      "CONFERENCE_DEADLINE_PASSED",
      "CONFERENCE_CLOSED",
    ] as const;

    for (const code of requiredCodes) {
      expect(API_ERROR_CODES).toContain(code);
      expect(zhCN.errors[code]).toBeTruthy();
      expect(en.errors[code]).toBeTruthy();
    }

    expect(Object.keys(zhCN.conference).sort()).toEqual(Object.keys(en.conference).sort());
  });

  it("教师端与家长端预约组件严格遵循 Looseleaf 视觉红线", () => {
    const files = [
      "src/client/features/teacher/TeacherConferencePanel.tsx",
      "src/client/features/parent/ParentConferenceSection.tsx",
    ];
    const forbiddenPatterns = [
      /\bfixed\s+inset-0\b/,
      /\bslate-\d+\b/,
      /\btransition-all\b/,
      /\bbackdrop-blur\b/,
      /\bglass-panel\b/,
      /\bbg-gradient-to-/,
    ];

    for (const relPath of files) {
      const content = fs.readFileSync(path.resolve(process.cwd(), relPath), "utf8");
      for (const pattern of forbiddenPatterns) {
        expect(content, `${relPath} 不得包含禁用样式 ${pattern}`).not.toMatch(pattern);
      }
    }
  });

  it("家长端预约与改约采用内联确认条（移除模态 Dialog）且保留取消预约 AlertDialog", () => {
    const content = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/features/parent/ParentConferenceSection.tsx"),
      "utf8",
    );
    expect(content).not.toMatch(/\bDialogContent\b/);
    expect(content).not.toMatch(/from "@\/components\/ui\/dialog"/);
    expect(content).toContain("parent-conference-inline-confirm");
    expect(content).toContain("parent-conference-confirm-btn");
    expect(content).toContain("parent-conference-cancel-selection-btn");
    expect(content).toContain("AlertDialog");
  });
});
