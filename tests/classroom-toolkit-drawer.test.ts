import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ClassroomToolkitDrawer,
  computeRemainingTimerSeconds,
} from "../src/client/components/teacher/ClassroomToolkitDrawer";
import { ConfirmProvider } from "../src/client/components/ui/ConfirmDialog";
import { I18nProvider } from "../src/client/i18n/context";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import type { ClassStudentSummary } from "../src/shared/types";

const SAMPLE_STUDENTS: ClassStudentSummary[] = [
  {
    studentId: "stu_1",
    displayName: "张宇涵",
    displayNameEn: "Yuhan Zhang",
    email: "yuhan@trieduos.edu",
    enrolledAt: "2026-09-01T08:00:00.000Z",
  },
  {
    studentId: "stu_2",
    displayName: "李思远",
    displayNameEn: "Siyuan Li",
    email: "siyuan@trieduos.edu",
    enrolledAt: "2026-09-01T08:00:00.000Z",
  },
];

function renderDrawer(options: {
  open?: boolean;
  initialTab?: "random" | "groups" | "timer" | "behavior";
  students?: ClassStudentSummary[];
}) {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(
        ConfirmProvider,
        null,
        createElement(ClassroomToolkitDrawer, {
          open: options.open ?? true,
          onClose: () => {},
          classId: "cls_1",
          classNameLabel: "八年级1班",
          students: options.students ?? SAMPLE_STUDENTS,
          initialTab: options.initialTab ?? "random",
        }),
      ),
    ),
  );
}

describe("ClassroomToolkitDrawer — A11y, EmptyState, i18n, Timer & State Contracts", () => {
  it("renders nothing when closed", () => {
    const html = renderDrawer({ open: false });
    expect(html).toBe("");
  });

  it("renders accessible dialog semantics, labelled heading, tabIndex=-1 panel, z-50 backdrop, and drawer motion", () => {
    const html = renderDrawer({ open: true });

    expect(html).toContain('data-testid="classroom-toolkit-drawer"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain("k12-backdrop-enter");
    expect(html).toContain("k12-drawer-enter-right");
    expect(html).toContain("z-50");
    expect(html).toContain('tabindex="-1"');

    const labelledByMatch = html.match(/aria-labelledby="([^"]+)"/);
    expect(labelledByMatch).not.toBeNull();
    const titleId = labelledByMatch?.[1];
    expect(titleId).toBeTruthy();
    expect(html).toContain(`<h2 id="${titleId}"`);
    expect(html).toContain(zhCN.classroomOps.toolkitTitle);
  });

  it("renders EmptyState with direct generate-groups action in groups tab when no groups are generated", () => {
    const zhHtml = renderDrawer({ initialTab: "groups" });
    expect(zhHtml).toContain(zhCN.classroomOps.groupsEmptyTitle);
    expect(zhHtml).toContain(zhCN.classroomOps.groupsEmptyDesc);
    expect(zhHtml).toContain(zhCN.classroomOps.groupsGenerateBtn);
    expect(zhHtml).toContain("k12-empty-float");
  });

  it("localizes countdown timer quick minute buttons without hardcoded English", () => {
    const zhHtml = renderDrawer({ initialTab: "timer" });
    for (const m of [1, 3, 5, 10]) {
      expect(zhHtml).toContain(
        zhCN.classroomOps.timerMinutesShort.replace("{minutes}", String(m)),
      );
      expect(zhHtml).not.toContain(`>${m} min<`);
    }
  });

  it("computes wall-clock remaining countdown seconds accurately across background jumps and zero clamping", () => {
    const startMs = 1_700_000_000_000;
    const endAtMs = startMs + 300_000; // 5 minutes

    expect(computeRemainingTimerSeconds(endAtMs, startMs)).toBe(300);
    expect(computeRemainingTimerSeconds(endAtMs, startMs + 1)).toBe(300);
    expect(computeRemainingTimerSeconds(endAtMs, startMs + 1_000)).toBe(299);
    // Simulate browser background tab throttling jump of 4m 55s
    expect(computeRemainingTimerSeconds(endAtMs, startMs + 295_000)).toBe(5);
    // Exact expiry and overshoot clamp to 0
    expect(computeRemainingTimerSeconds(endAtMs, endAtMs)).toBe(0);
    expect(computeRemainingTimerSeconds(endAtMs, endAtMs + 42_000)).toBe(0);
  });

  it("maintains 1:1 zh-CN and en i18n parity for new classroomOps keys", () => {
    const requiredKeys = [
      "groupsMoveStudentAria",
      "groupsEmptyTitle",
      "groupsEmptyDesc",
      "timerMinutesShort",
      "behaviorRuleDeleteBtn",
      "behaviorRuleDeleteConfirmTitle",
      "behaviorRuleDeleteConfirmDesc",
    ] as const;

    for (const key of requiredKeys) {
      expect(zhCN.classroomOps[key].trim().length).toBeGreaterThan(0);
      expect(en.classroomOps[key].trim().length).toBeGreaterThan(0);
    }

    expect(zhCN.classroomOps.timerMinutesShort).toContain("{minutes}");
    expect(en.classroomOps.timerMinutesShort).toContain("{minutes}");
    expect(zhCN.classroomOps.behaviorRuleDeleteConfirmDesc).toContain("{name}");
    expect(en.classroomOps.behaviorRuleDeleteConfirmDesc).toContain("{name}");
  });

  it("enforces source-level wiring for useOverlayA11y, useConfirm, class-switch reset, race guard, visibilitychange, and timer cleanup", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/teacher/ClassroomToolkitDrawer.tsx"),
      "utf8",
    );

    // Drawer a11y + backdrop close + ConfirmDialog Escape isolation
    expect(src).toContain("useOverlayA11y");
    expect(src).toContain("closeOnEscape: !confirmingRuleDelete");
    expect(src).toContain("if (e.target === e.currentTarget) onClose()");

    // ConfirmDialog danger confirmation before deleting custom rule
    expect(src).toContain("useConfirm");
    expect(src).toContain('variant: "danger"');
    expect(src).toContain("behaviorRuleDeleteConfirmTitle");
    expect(src).toContain("behaviorRuleDeleteConfirmDesc");

    // Class-switch reset & async request sequence / latest classId race protection
    expect(src).toContain("latestClassIdRef");
    expect(src).toContain("behaviorRequestSeqRef");
    expect(src).toContain("clearRandomRollTimer()");
    expect(src).toContain("setPickedIds([])");
    expect(src).toContain("setCurrentPickedId(null)");
    expect(src).toContain("setGroups([])");
    expect(src).toContain("setSelectedStudentIds([])");
    expect(src).toContain("setBehaviorNotice(null)");
    expect(src).toContain("setBehaviorError(null)");
    expect(src).toContain('setBehaviorComment("")');

    // Wall-clock countdown + visibilitychange + timer refs cleanup
    expect(src).toContain("timerEndAtRef");
    expect(src).toContain("timerIntervalRef");
    expect(src).toContain("rollTimerRef");
    expect(src).toContain("visibilitychange");
    expect(src).toContain("computeRemainingTimerSeconds");

    // No hardcoded English strings remain
    expect(src).not.toContain('aria-label="Move student group"');
    expect(src).not.toContain("{m} min");
  });
});
