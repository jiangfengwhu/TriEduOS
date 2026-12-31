import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AuthUser } from "@shared/types";
import { I18nProvider } from "../src/client/i18n/context";
import { en } from "../src/client/i18n/dictionaries/en";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import {
  getMessageScrollerButtonLabel,
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerProvider,
} from "../src/client/components/ui/message-scroller";
import { PasswordRecoveryPanel } from "../src/client/features/auth/PasswordRecoveryPanel";
import {
  deriveTeacherOnboardingAutoCompletion,
  deriveTeacherOnboardingSignalsFromWorkspace,
  mergeTeacherOnboardingProgress,
  TEACHER_ONBOARDING_STEPS,
} from "../src/client/features/shell/help-content";
import { stripNotificationMarkdown } from "../src/client/features/shell/NotificationInboxDrawer";
import {
  planSearchStateCommandSections,
  scoreLocalCommandMatch,
} from "../src/client/features/shell/ShellCommandPalette";
import { buildTeacherSubjectToolCommands } from "../src/client/features/workspaces/TeacherWorkbench";
import { BUILTIN_SUBJECT_TOOL_IDS } from "../src/client/features/subject-tools/registry";
import type { SubjectToolId } from "../src/client/features/subject-tools/types";

const ROOT = resolve(process.cwd());

function readClient(relPath: string): string {
  return readFileSync(resolve(ROOT, "src/client", relPath), "utf8");
}

describe("第 1 轮真实浏览器体验 6 项壳层与交互缺陷回归测试", () => {
  describe("1. 【P0】通知收件箱：Markdown 清洗、Escape 关闭与高对比度样式", () => {
    it("stripNotificationMarkdown 彻底剥离标题、加粗、表格分隔符、列表与代码块符号", () => {
      const rawAiSummary = [
        "**1 名学生**需要重点关注",
        "## 当前班级学情诊断",
        "| 维度 | 现状 | 建议 |",
        "| --- | --- | --- |",
        "| 作业提交率 | `92%` | 保持 |",
        "- [x] 核查 **未交名单**",
        "1. 发起 [家校提醒](https://eduos.297782.xyz/messages)",
        "```markdown",
        "> 重点关注数学作业",
        "```",
      ].join("\n");

      const cleaned = stripNotificationMarkdown(rawAiSummary);
      expect(cleaned).not.toContain("**");
      expect(cleaned).not.toContain("##");
      expect(cleaned).not.toContain("|---|");
      expect(cleaned).not.toContain("| --- |");
      expect(cleaned).not.toContain("|");
      expect(cleaned).not.toContain("```");
      expect(cleaned).not.toContain("`");
      expect(cleaned).not.toContain("[x]");
      expect(cleaned).not.toContain("https://eduos.297782.xyz");
      expect(cleaned).toContain("1 名学生需要重点关注");
      expect(cleaned).toContain("当前班级学情诊断");
      expect(cleaned).toContain("维度 现状 建议");
      expect(cleaned).toContain("作业提交率 92% 保持");
      expect(cleaned).toContain("核查 未交名单");
      expect(cleaned).toContain("发起 家校提醒");
      expect(cleaned).toContain("重点关注数学作业");
    });

    it("stripNotificationMarkdown 安全处理空值与纯文本", () => {
      expect(stripNotificationMarkdown("")).toBe("");
      expect(stripNotificationMarkdown(null)).toBe("");
      expect(stripNotificationMarkdown(undefined)).toBe("");
      expect(stripNotificationMarkdown("   普通通知正文   ")).toBe("普通通知正文");
    });

    it("NotificationInboxDrawer 支持 Escape 键关闭、焦点管理、移除 opacity-80 并清洗摘要", () => {
      const src = readClient("features/shell/NotificationInboxDrawer.tsx");
      expect(src).toContain('event.key !== "Escape"');
      expect(src).toContain("onEscapeKeyDown");
      expect(src).toContain("drawerContentRef.current?.focus");
      expect(src).toContain("stripNotificationMarkdown(item.body)");
      expect(src).not.toContain('item.isRead ? "opacity-80"');
    });
  });

  describe("2. 【P1】全局命令面板（⌘K）内置学科工具检索与 PhET 防误匹配", () => {
    it("buildTeacherSubjectToolCommands 包含全部内置学科工具并支持选中直达", () => {
      const openedTools: SubjectToolId[] = [];
      const group = buildTeacherSubjectToolCommands({
        subject: "化学",
        onOpenSubjectTool: (toolId) => openedTools.push(toolId),
      });

      expect(group.id).toBe("teacher-subject-tools");
      expect(group.items.length).toBe(BUILTIN_SUBJECT_TOOL_IDS.length);

      const searchQueries: Array<{ query: string; expectedIdPrefix: string }> = [
        { query: "Ptable", expectedIdPrefix: "action-subject-tool-periodic-table" },
        { query: "元素周期表", expectedIdPrefix: "action-subject-tool-periodic-table" },
        { query: "Desmos", expectedIdPrefix: "action-subject-tool-math-function-grapher" },
        { query: "GeoGebra", expectedIdPrefix: "action-subject-tool-geometry-function-board" },
        { query: "PhET", expectedIdPrefix: "action-subject-tool-circuit-lab" },
        { query: "课堂工具箱", expectedIdPrefix: "action-subject-tool-" },
      ];

      for (const { query, expectedIdPrefix } of searchQueries) {
        const plan = planSearchStateCommandSections({
          query,
          recentItems: [],
          commandGroups: [group],
          navItems: [],
          customTemplates: [],
          builtInAiActions: [],
          isExamLocked: false,
          assistantOpen: false,
        });
        const matchedIds = plan.commandGroups.flatMap((g) => g.items.map((item) => item.id));
        expect(
          matchedIds.some((id) => id.startsWith(expectedIdPrefix)),
          `关键词 "${query}" 应命中 ${expectedIdPrefix}，实际命中: ${matchedIds.join(", ")}`,
        ).toBe(true);
      }

      // 触发选中后直接回调打开对应站内学科工具
      const ptableItem = group.items.find(
        (item) => item.id === "action-subject-tool-periodic-table",
      );
      expect(ptableItem).toBeDefined();
      ptableItem?.onSelect();
      expect(openedTools).toEqual(["periodic-table"]);
    });

    it("scoreLocalCommandMatch 搜索 PhET 时不再误匹配帮助中心多词文案，同时保留中文短语模糊匹配", () => {
      const helpCenterText =
        "打开帮助中心与问题反馈 操作指南 FAQ 快捷键 反馈 报错 诊断 新手引导 help guide shortcuts feedback bug report";
      expect(scoreLocalCommandMatch(helpCenterText, "phet")).toBe(0);
      expect(scoreLocalCommandMatch(helpCenterText, "ptable")).toBe(0);
      expect(scoreLocalCommandMatch(helpCenterText, "desmos")).toBe(0);
      expect(scoreLocalCommandMatch(helpCenterText, "geogebra")).toBe(0);
      // 合法检索词仍可命中帮助中心
      expect(scoreLocalCommandMatch(helpCenterText, "help")).toBe(2);
      expect(scoreLocalCommandMatch(helpCenterText, "帮助")).toBe(2);
      // 单词内中文模糊匹配保留
      expect(scoreLocalCommandMatch("布置课堂作业", "布作")).toBe(1);
    });
  });

  describe("3. 【P1】认证页忘记密码视图：清晰的重置码获取指引", () => {
    it("无论是否启用自助邮件找回，重置码视图顶部均清晰说明学生/家长与教师获取重置码的渠道", () => {
      const html = renderToStaticMarkup(
        createElement(I18nProvider, {
          initialLocale: "zh-CN",
          initialDictionary: zhCN,
          children: createElement(PasswordRecoveryPanel, {
            emailResetEnabled: false,
            onBackToLogin: vi.fn(),
          }),
        }),
      );
      expect(html).toContain('data-testid="auth-forgot-mail-disabled-notice"');
      expect(html).toContain('data-testid="auth-recovery-code-guide-body"');
      expect(html).toContain("学生 / 家长");
      expect(html).toContain("班主任");
      expect(html).toContain("教师");
      expect(html).toContain("学校管理员");
    });
  });

  describe("4. 【P1】帮助中心教师开班初始化检查清单同步真实工作台数据", () => {
    it("已成熟教师工作台自动同步对应检查项完成状态，不再停留在 0 / 5", () => {
      const signals = deriveTeacherOnboardingSignalsFromWorkspace({
        classes: [{ id: "cls-1" }],
        courses: [{ id: "course-1" }],
        attendance: [{ id: "att-1" }],
        assignments: [
          { releasedGradedCount: 12 },
          { releasedGradedCount: 0 },
        ],
        announcements: [{ id: "ann-1" }],
        messages: [],
      });

      expect(signals).toEqual({
        classCount: 1,
        timetableOrAttendanceCount: 2,
        assignmentCount: 2,
        gradedAssignmentCount: 1,
        announcementOrMessageCount: 1,
      });

      const autoCompleted = deriveTeacherOnboardingAutoCompletion(signals);
      const merged = mergeTeacherOnboardingProgress({}, autoCompleted);
      const completedCount = TEACHER_ONBOARDING_STEPS.filter((s) => merged[s.id]).length;
      expect(completedCount).toBe(5);
    });

    it("允许教师手动取消或勾选并持久化覆盖自动检测状态", () => {
      const autoCompleted = deriveTeacherOnboardingAutoCompletion({
        classCount: 1,
        timetableOrAttendanceCount: 0,
        assignmentCount: 3,
        gradedAssignmentCount: 0,
        announcementOrMessageCount: 1,
      });

      // 自动检测到 3 项完成（建班、布置作业、家校公告）
      const defaultMerged = mergeTeacherOnboardingProgress({}, autoCompleted);
      expect(defaultMerged["create-class"]).toBe(true);
      expect(defaultMerged["setup-timetable"]).toBe(false);
      expect(defaultMerged["publish-assignment"]).toBe(true);
      expect(defaultMerged["grade-and-gradebook"]).toBe(false);
      expect(defaultMerged["homeschool-message"]).toBe(true);

      // 用户手动取消已自动检测的 create-class，手动勾选 setup-timetable
      const withManualOverrides = mergeTeacherOnboardingProgress(
        {
          "create-class": false,
          "setup-timetable": true,
        },
        autoCompleted,
      );
      expect(withManualOverrides["create-class"]).toBe(false);
      expect(withManualOverrides["setup-timetable"]).toBe(true);
      expect(withManualOverrides["publish-assignment"]).toBe(true);
    });
  });

  describe("5. 【P2】全局消息滚动器国际化读屏标签", () => {
    it("getMessageScrollerButtonLabel 默认简体中文并支持英文切换", () => {
      expect(getMessageScrollerButtonLabel("end", "zh-CN")).toBe("滚动到底部");
      expect(getMessageScrollerButtonLabel("start", "zh-CN")).toBe("滚动到顶部");
      expect(getMessageScrollerButtonLabel("end", "en")).toBe("Scroll to bottom");
      expect(getMessageScrollerButtonLabel("start", "en")).toBe("Scroll to top");
    });

    it("MessageScrollerButton 渲染中英文读屏标签且无硬编码 Scroll to end / start", () => {
      const zhHtml = renderToStaticMarkup(
        createElement(I18nProvider, {
          initialLocale: "zh-CN",
          initialDictionary: zhCN,
          children: createElement(
            MessageScrollerProvider,
            null,
            createElement(
              MessageScroller,
              null,
              createElement(MessageScrollerButton, { direction: "end" }),
              createElement(MessageScrollerButton, { direction: "start" }),
            ),
          ),
        }),
      );
      expect(zhHtml).toContain("滚动到底部");
      expect(zhHtml).toContain("滚动到顶部");
      expect(zhHtml).not.toContain("Scroll to end");
      expect(zhHtml).not.toContain("Scroll to start");

      const enHtml = renderToStaticMarkup(
        createElement(I18nProvider, {
          initialLocale: "en",
          initialDictionary: en,
          children: createElement(
            MessageScrollerProvider,
            null,
            createElement(
              MessageScroller,
              null,
              createElement(MessageScrollerButton, { direction: "end" }),
              createElement(MessageScrollerButton, { direction: "start" }),
            ),
          ),
        }),
      );
      expect(enHtml).toContain("Scroll to bottom");
      expect(enHtml).toContain("Scroll to top");
    });
  });

  describe("6. 【P2】偏好设置中心 Piper TTS 引擎状态与一键试听入口", () => {
    it("UnifiedPreferencesDrawer 在外观与语言中紧邻 STT 区块提供 TTS 状态与一键试听按钮且无输入交互", () => {
      const src = readClient("features/shell/UnifiedPreferencesDrawer.tsx");
      const sttIndex = src.indexOf('data-testid="preferences-stt-card"');
      const ttsIndex = src.indexOf('data-testid="preferences-tts-card"');
      expect(sttIndex).toBeGreaterThan(-1);
      expect(ttsIndex).toBeGreaterThan(sttIndex);
      expect(src).toContain('data-testid="preferences-tts-engine-status"');
      expect(src).toContain('data-testid="preferences-tts-preview-btn"');
      expect(src).toContain('data-testid="preferences-tts-piper"');
      expect(src).toContain('data-testid="preferences-tts-browser"');
      expect(src).toContain("ttsService.speak(");
      // 确认 TTS 卡片未引入侧边栏输入交互
      const ttsSection = src.slice(ttsIndex, ttsIndex + 6500);
      expect(ttsSection).not.toContain("<Input");
      expect(ttsSection).not.toContain("<textarea");
    });

    it("HelpFeedbackDrawer 透传 teacherOnboardingSignals 并保留手动持久化", () => {
      const helpSrc = readClient("features/shell/HelpFeedbackDrawer.tsx");
      const shellSrc = readClient("features/shell/AppShell.tsx");
      const appSrc = readClient("App.tsx");
      expect(helpSrc).toContain("teacherOnboardingSignals");
      expect(helpSrc).toContain("mergeTeacherOnboardingProgress");
      expect(shellSrc).toContain("teacherOnboardingSignals={teacherOnboardingSignals}");
      expect(appSrc).toContain("teacherOnboardingSignals={teacherOnboardingSignals}");
      // 确保类型引用完整
      const dummyUser: AuthUser = {
        id: "u-1",
        schoolId: "s-1",
        role: "teacher",
        displayName: "测试教师",
        displayNameEn: "Test Teacher",
        email: "teacher@test.local",
        preferredLocale: "zh-CN",
      };
      expect(dummyUser.role).toBe("teacher");
    });
  });
});
