import fs from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentFocusedEntity } from "../src/shared/types";
import {
  AgentMentionPopover,
  AgentSlashCommandPopover,
} from "../src/client/components/agent/AgentComposerPopovers";
import { AgentContextCapsule } from "../src/client/components/agent/AgentContextCapsule";
import { ChatComposer } from "../src/client/components/chat/ChatComposer";
import {
  InlineAIPolishTextarea,
  isInlinePolishSnapshotValid,
  shouldOfferPersonalAIKeyAction,
} from "../src/client/components/common/InlineAIPolishTextarea";
import { I18nProvider } from "../src/client/i18n/context";
import { ApiError } from "../src/client/lib/api";
import { buildAgentContextPayload, getEntityKey } from "../src/client/lib/agent-store";
import {
  applyMentionSelection,
  applySlashSelection,
  detectComposerTrigger,
  getSlashCommandsForRole,
  isManuallyAttachedEntity,
  mapSearchItemToAgentEntity,
  MENTION_SEARCH_DEBOUNCE_MS,
  mergeUniqueAgentEntities,
} from "../src/client/lib/composer-commands";
import {
  applyInlinePolishResult,
  buildInlinePolishMessages,
  buildInlinePolishOptions,
  extractPolishTargetText,
  INLINE_POLISH_ACTIONS,
} from "../src/client/lib/inline-ai-polish";
import { searchGlobalEntities, type GlobalSearchItem } from "../src/client/lib/search-api";

function renderWithI18n(node: React.ReactElement): string {
  return renderToStaticMarkup(createElement(I18nProvider, null, node));
}

describe("Wave 19-B: @ 跨实体引用、/ 斜杠指令与 IME 防误触", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("在中文/日文 IME 组合输入态（isComposing=true）下绝不触发 @ 或 / 浮层", () => {
    expect(detectComposerTrigger("@高一二班", 5, true)).toBeNull();
    expect(detectComposerTrigger("/分析", 3, true)).toBeNull();
    expect(detectComposerTrigger("请查看 @函数测验", 9, true)).toBeNull();

    // 确认 ChatComposer 源码在 onKeyDown 中优先守卫 IME 组合态
    const composerSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/chat/ChatComposer.tsx"),
      "utf8",
    );
    expect(composerSrc).toContain("const isComposing = composingRef.current || e.nativeEvent.isComposing;");
    expect(composerSrc).toContain("onCompositionStart");
    expect(composerSrc).toContain("onCompositionEnd");
  });

  it("准确识别非 IME 态下的 @ 引用触发词，避免邮箱误触，并能清理 @query 触发片段", () => {
    // 行首、空格后、中文标点后均可触发 @
    expect(detectComposerTrigger("@高一二班", 5, false)).toEqual({
      kind: "mention",
      query: "高一二班",
      start: 0,
      end: 5,
    });
    expect(detectComposerTrigger("帮我分析 @函数测验", 10, false)).toEqual({
      kind: "mention",
      query: "函数测验",
      start: 5,
      end: 10,
    });
    expect(detectComposerTrigger("结合，@期中", 6, false)).toEqual({
      kind: "mention",
      query: "期中",
      start: 3,
      end: 6,
    });

    // 邮箱地址不得误触 @
    expect(detectComposerTrigger("联系 teacher@school.edu", 23, false)).toBeNull();

    // 选中后清除 @query 触发片段并避免双空格
    const trigger = detectComposerTrigger("请分析 @高一二班 的成绩", 9, false);
    expect(trigger).not.toBeNull();
    const applied = applyMentionSelection("请分析 @高一二班 的成绩", trigger!);
    expect(applied.nextValue).toBe("请分析 的成绩");
    expect(applied.nextCaret).toBe(4);
  });

  it("防抖窗口在 200-300ms 区间，正确调用 GET /api/search 并去重挂载至 AgentContextPayload.entities", async () => {
    expect(MENTION_SEARCH_DEBOUNCE_MS).toBeGreaterThanOrEqual(200);
    expect(MENTION_SEARCH_DEBOUNCE_MS).toBeLessThanOrEqual(300);

    const mockItems: GlobalSearchItem[] = [
      {
        entityType: "class",
        id: "cls_10_2",
        title: "高一二班",
        titleEn: "Grade 10 Class 2",
        subtitle: "数学",
        targetTab: "classes",
      },
      {
        entityType: "assignment",
        id: "asg_func_01",
        title: "函数单元测验",
        subtitle: "待批改 12 份",
        targetTab: "grading",
        classId: "cls_10_2",
      },
    ];

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          query: "高一",
          limit: 5,
          total: 2,
          groups: [
            { entityType: "class", items: [mockItems[0]] },
            { entityType: "assignment", items: [mockItems[1]] },
          ],
          items: mockItems,
          durationMs: 12,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const searchRes = await searchGlobalEntities("高一", { limit: 5 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const calledUrl = String(fetchSpy.mock.calls[0]?.[0] ?? "");
    expect(calledUrl).toContain("/api/search?");
    expect(calledUrl).toContain("q=%E9%AB%98%E4%B8%80");
    expect(searchRes.groups).toHaveLength(2);

    // 转换为 AgentFocusedEntity 并测试幂等去重
    const clsEntity = mapSearchItemToAgentEntity(mockItems[0], "zh-CN");
    const asgEntity = mapSearchItemToAgentEntity(mockItems[1], "zh-CN");
    expect(isManuallyAttachedEntity(clsEntity)).toBe(true);
    expect(clsEntity.type).toBe("class");
    expect(asgEntity.type).toBe("assignment");

    let manualList: AgentFocusedEntity[] = [];
    manualList = mergeUniqueAgentEntities(manualList, clsEntity);
    manualList = mergeUniqueAgentEntities(manualList, asgEntity);
    // 重复挂载同一实体必须去重
    manualList = mergeUniqueAgentEntities(manualList, clsEntity);
    expect(manualList).toHaveLength(2);

    // 验证写入 AgentContextPayload.entities
    const built = buildAgentContextPayload({
      role: "teacher",
      activeTab: "overview",
      layers: {
        __manual__: { entities: manualList },
      },
    });
    expect(built.payload.entities).toHaveLength(2);
    expect(built.payload.entities?.map((e) => getEntityKey(e))).toEqual([
      "class:cls_10_2",
      "assignment:asg_func_01",
    ]);
  });

  it("准确识别行首或空格后的 / 斜杠指令，并按角色（teacher/student/parent/admin）过滤与填充模板", () => {
    expect(detectComposerTrigger("/", 1, false)).toEqual({
      kind: "slash",
      query: "",
      start: 0,
      end: 1,
    });
    expect(detectComposerTrigger("针对高一二班 /分析", 10, false)).toEqual({
      kind: "slash",
      query: "分析",
      start: 7,
      end: 10,
    });
    // 分数或 URL 中间的 `/` 不得误触
    expect(detectComposerTrigger("比例 1/2", 6, false)).toBeNull();
    expect(detectComposerTrigger("https://example.com/test", 24, false)).toBeNull();

    const teacherCmds = getSlashCommandsForRole("teacher", "zh-CN");
    const studentCmds = getSlashCommandsForRole("student", "zh-CN");
    const parentCmds = getSlashCommandsForRole("parent", "zh-CN");
    const adminCmds = getSlashCommandsForRole("admin", "zh-CN");

    expect(teacherCmds.some((c) => c.command === "生成教案")).toBe(true);
    expect(teacherCmds.some((c) => c.command === "错题解析")).toBe(false);

    expect(studentCmds.some((c) => c.command === "错题解析")).toBe(true);
    expect(studentCmds.some((c) => c.command === "起草公告")).toBe(false);

    expect(parentCmds.some((c) => c.command === "亲子伴学")).toBe(true);
    expect(parentCmds.some((c) => c.command === "生成教案")).toBe(false);

    expect(adminCmds.some((c) => c.command === "校级概览")).toBe(true);
    expect(adminCmds.some((c) => c.command === "排查风险")).toBe(true);

    // 实时关键词过滤 + 选中模板填充
    const filtered = getSlashCommandsForRole("teacher", "zh-CN", "学情");
    expect(filtered).toHaveLength(1);
    const slashTrigger = detectComposerTrigger("/学情", 3, false)!;
    const applied = applySlashSelection("/学情", slashTrigger, filtered[0], "zh-CN");
    expect(applied.nextValue).toContain("分析学情");
    expect(applied.nextCaret).toBe(applied.nextValue.length);
  });

  it("AgentContextCapsule 与浮层组件正确渲染手动附加胶囊、+ 按钮、分组候选及斜杠指令", () => {
    const manualEntity: AgentFocusedEntity = {
      type: "assignment",
      id: "asg_01",
      label: "函数单元测验",
      metadata: { manualAttached: true },
    };

    const capsuleHtml = renderWithI18n(
      createElement(AgentContextCapsule, {
        context: {
          role: "teacher",
          activeTab: "classes",
          tabLabel: "班级与花名册",
          entities: [manualEntity],
        },
        allEntities: [manualEntity],
        detachedKeys: new Set<string>(),
        focusedEntityKey: null,
        onDetach: () => {},
        onRestoreAll: () => {},
        onFocusEntity: () => {},
        onOpenEntityPicker: () => {},
        entityPickerOpen: false,
      }),
    );
    expect(capsuleHtml).toContain("agent-context-add-entity-btn");
    expect(capsuleHtml).toContain('data-manual-attached="true"');
    expect(capsuleHtml).toContain("函数单元测验");

    const mentionHtml = renderToStaticMarkup(
      createElement(AgentMentionPopover, {
        query: "函数",
        groups: [
          {
            entityType: "assignment",
            items: [
              {
                entityType: "assignment",
                id: "asg_01",
                title: "函数单元测验",
                subtitle: "高一二班",
                targetTab: "grading",
              },
            ],
          },
        ],
        flatItems: [
          {
            entityType: "assignment",
            id: "asg_01",
            title: "函数单元测验",
            subtitle: "高一二班",
            targetTab: "grading",
          },
        ],
        activeIndex: 0,
        loading: false,
        error: null,
        attachedEntityKeys: new Set(["assignment:asg_01"]),
        locale: "zh-CN",
        onSelect: () => {},
        onHighlight: () => {},
        onClose: () => {},
      }),
    );
    expect(mentionHtml).toContain("agent-mention-popover");
    expect(mentionHtml).toContain("agent-mention-group-assignment");
    expect(mentionHtml).toContain("已挂载");

    const slashHtml = renderToStaticMarkup(
      createElement(AgentSlashCommandPopover, {
        query: "",
        commands: getSlashCommandsForRole("teacher", "zh-CN"),
        activeIndex: 0,
        locale: "zh-CN",
        onSelect: () => {},
        onHighlight: () => {},
        onClose: () => {},
      }),
    );
    expect(slashHtml).toContain("agent-slash-popover");
    expect(slashHtml).toContain("/分析学情");
    expect(slashHtml).toContain("/生成教案");
    expect(mentionHtml).toContain("点击外部收起");
    expect(slashHtml).toContain("点击外部收起");
  });

  it("ChatComposer 将 popupSlot 绝对悬浮于输入框上方，且浮层具备键盘 scrollIntoView 与外部 pointerdown 关闭", () => {
    const composerHtml = renderToStaticMarkup(
      createElement(ChatComposer, {
        value: "@八年级",
        onChange: () => {},
        onSubmit: () => {},
        placeholder: "输入消息",
        sendLabel: "发送",
        sendingLabel: "发送中",
        popupSlot: createElement("div", { "data-testid": "mock-popup-child" }, "浮层内容"),
      }),
    );

    expect(composerHtml).toContain('data-agent-popover-scope="true"');
    expect(composerHtml).toContain('data-testid="chat-composer-popup-slot"');
    const popupSlotTag = composerHtml.match(
      /<div[^>]*data-testid="chat-composer-popup-slot"[^>]*>/,
    )?.[0];
    expect(popupSlotTag).toBeTruthy();
    expect(popupSlotTag).toContain("absolute");
    expect(popupSlotTag).toContain("bottom-full");
    expect(popupSlotTag).toContain("z-30");

    const popoversSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/agent/AgentComposerPopovers.tsx"),
      "utf8",
    );
    // AgentMentionPopover、AgentSlashCommandPopover 与 AgentManualEntityPicker 均通过 safeScrollIntoView 实现 activeIndex 滚入可视区与外部 pointerdown 关闭
    expect((popoversSrc.match(/safeScrollIntoView\([^,]+,\s*\{\s*block:\s*"nearest"\s*\}\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((popoversSrc.match(/document\.addEventListener\("pointerdown",\s*handlePointerDown\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(popoversSrc).toContain('popoverEl.closest("[data-agent-popover-scope]")');
    expect(popoversSrc).toContain('data-agent-popover-scope="true"');
    // IME 组合输入态守卫仍在 AgentManualEntityPicker 中保持有效
    expect(popoversSrc).toContain("if (composingRef.current || e.nativeEvent.isComposing) return;");
  });
});

describe("Wave 19-B: 可复用内联 AI 润色文本域（InlineAIPolishTextarea）", () => {
  it("提供 4 种预设润色动作并构造无客户端 system 消息的纯文本改写请求与结构化 inlinePolish 参数", () => {
    const ids = INLINE_POLISH_ACTIONS.map((a) => a.id);
    expect(ids).toEqual(["polish", "concise", "expand", "parent_tone"]);

    for (const actionId of ids) {
      const msgs = buildInlinePolishMessages({
        actionId,
        sourceText: "明天必须交作业，否则扣分。",
        locale: "zh-CN",
        contextHint: "家校公告正文",
      });
      expect(msgs).toHaveLength(1);
      expect(msgs[0].role).toBe("user");
      expect(msgs.some((m) => m.role === "system")).toBe(false);
      expect(msgs[0].content).toContain("明天必须交作业");

      const opts = buildInlinePolishOptions({
        actionId,
        contextHint: "  家校公告正文  ",
      });
      expect(opts).toEqual({
        action: actionId,
        contextHint: "家校公告正文",
      });
    }

    const noHintOpts = buildInlinePolishOptions({ actionId: "polish", contextHint: "   " });
    expect(noHintOpts).toEqual({ action: "polish" });

    const componentSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/common/InlineAIPolishTextarea.tsx"),
      "utf8",
    );
    expect(componentSrc).toContain("buildInlinePolishRequest");
    expect(componentSrc).toContain("streamAIInlinePolish");
    expect(componentSrc).not.toContain("streamAIChat");
  });

  it("支持选区提取、整段提取、替换选区、追加到末尾、一步撤销快照及空返回保底", () => {
    const original = "各位家长好：明天下午三点召开家长会，请准时参加。谢谢配合！";

    // 有选区时仅提取选区文本
    const selected = extractPolishTargetText(original, { start: 6, end: 22 });
    expect(selected.isFullText).toBe(false);
    expect(selected.targetText).toBe("明天下午三点召开家长会，请准时参");

    // 无选区时提取整段文本
    const full = extractPolishTargetText(original, null);
    expect(full.isFullText).toBe(true);
    expect(full.targetText).toBe(original);

    // 替换选区并保留 previousValue 用于一步撤销
    const replaced = applyInlinePolishResult({
      fullText: original,
      selection: { start: 6, end: 24 },
      generatedText: "诚邀您于明天下午三点参加本班家长会。",
      mode: "replace",
    });
    expect(replaced.previousValue).toBe(original);
    expect(replaced.nextValue).toBe("各位家长好：诚邀您于明天下午三点参加本班家长会。谢谢配合！");

    // 一步撤销可直接恢复 previousValue
    expect(replaced.previousValue).toBe(original);

    // 追加到末尾
    const appended = applyInlinePolishResult({
      fullText: original,
      selection: null,
      generatedText: "如需请假请提前联系班主任。",
      mode: "append",
    });
    expect(appended.previousValue).toBe(original);
    expect(appended.nextValue).toContain(original);
    expect(appended.nextValue.endsWith("如需请假请提前联系班主任。")).toBe(true);

    // 空生成结果绝不清空用户已输入正文
    const emptyGuard = applyInlinePolishResult({
      fullText: original,
      selection: null,
      generatedText: "   ",
      mode: "replace",
    });
    expect(emptyGuard.nextValue).toBe(original);
  });

  it("渲染原生 textarea 与角落整段润色入口，并已接入 AnnouncementsPanel 与 LessonPrepStudio 且禁用 indigo-*", () => {
    const html = renderWithI18n(
      createElement(InlineAIPolishTextarea, {
        value: "测试公告正文内容",
        onValueChange: () => {},
        rows: 4,
        testId: "demo-polish",
      }),
    );
    expect(html).toContain("<textarea");
    expect(html).toContain('data-testid="demo-polish-corner-btn"');
    expect(html).toContain("测试公告正文内容");

    const announcementsSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/teacher/AnnouncementsPanel.tsx"),
      "utf8",
    );
    expect(announcementsSrc).toContain("InlineAIPolishTextarea");
    expect(announcementsSrc).toContain('testId="announcement-create-body-polish"');
    expect(announcementsSrc).toContain('testId="announcement-edit-body-polish"');

    const lessonPrepSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/teacher/LessonPrepStudio.tsx"),
      "utf8",
    );
    expect(lessonPrepSrc).toContain("InlineAIPolishTextarea");
    expect(lessonPrepSrc).toContain('testId="lesson-prep-objectives-polish"');
    expect(lessonPrepSrc).toContain('testId="lesson-prep-keypoints-polish"');
    expect(lessonPrepSrc).toContain('testId="lesson-prep-difficult-polish"');
    expect(lessonPrepSrc).toContain('testId="lesson-prep-notes-polish"');

    // 验证新增文件严格遵循设计令牌，绝不包含 indigo-*
    const newFiles = [
      "src/client/lib/composer-commands.ts",
      "src/client/lib/inline-ai-polish.ts",
      "src/client/components/agent/AgentComposerPopovers.tsx",
      "src/client/components/common/InlineAIPolishTextarea.tsx",
    ];
    for (const rel of newFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), "utf8");
      expect(src).not.toMatch(/\bindigo-\d{2,3}\b/);
    }
  });

  it("加固 InlineAIPolishTextarea：快照一致性校验、流式/预览 readOnly 锁定、编辑清空撤销、重试与配额个人 Key 入口、零抖动绝对选区条", () => {
    // 1. 快照一致性校验：防止并发编辑引发过期下标错位覆盖
    const original = "各位家长好：明天下午三点召开家长会，请准时参加。";
    expect(isInlinePolishSnapshotValid(original, { start: 6, end: 17 }, "明天下午三点召开家长会")).toBe(
      true,
    );
    const mutated = "【重要】" + original;
    expect(isInlinePolishSnapshotValid(mutated, { start: 6, end: 17 }, "明天下午三点召开家长会")).toBe(
      false,
    );
    expect(isInlinePolishSnapshotValid(original, null, original)).toBe(true);
    expect(isInlinePolishSnapshotValid(mutated, null, original)).toBe(false);

    // 2. 配额超限 / 鉴权失败判断：触发“配置个人 AI Key”快捷入口
    expect(
      shouldOfferPersonalAIKeyAction(
        new ApiError(429, "Daily quota exceeded", "AI_DAILY_QUOTA_EXCEEDED"),
      ),
    ).toBe(true);
    expect(shouldOfferPersonalAIKeyAction(new ApiError(401, "Invalid key", "UNAUTHORIZED"))).toBe(
      true,
    );
    expect(shouldOfferPersonalAIKeyAction(new ApiError(403, "Forbidden", "FORBIDDEN"))).toBe(true);
    expect(shouldOfferPersonalAIKeyAction({ code: "AI_DAILY_QUOTA_EXCEEDED" })).toBe(true);
    expect(shouldOfferPersonalAIKeyAction(new ApiError(500, "Server down", "INTERNAL_ERROR"))).toBe(
      false,
    );
    expect(shouldOfferPersonalAIKeyAction(new Error("Network error"))).toBe(false);

    // 3. 验证组件源码具备全部状态锁、安全撤销、重试、个人 Key 入口与绝对定位选区条
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/common/InlineAIPolishTextarea.tsx"),
      "utf8",
    );
    expect(src).toContain("const isLockedForPreview = loading || previewOpen;");
    expect(src).toContain("readOnly={isReadOnly}");
    expect(src).toContain('data-testid={`${testId}-readonly-notice`}');
    expect(src).toContain("isInlinePolishSnapshotValid(value, targetRange, sourceSnapshot)");
    expect(src).toContain("setUndoSnapshot(null);");
    expect(src).toContain("setSelectionRange(null);");
    expect(src).toContain('data-testid={`${testId}-retry-btn`}');
    expect(src).toContain('data-testid={`${testId}-open-ai-settings-btn`}');
    expect(src).toContain('openAISettingsModal("personal")');
    expect(src).toContain("isAIDailyQuotaExceededError");
    // 选区操作条改为基于外层 relative 容器的绝对悬浮定位，消除纵向位移抖动
    expect(src).toMatch(
      /data-testid=\{`\$\{testId\}-selection-toolbar`\}[\s\S]{0,160}className="absolute bottom-full left-0 z-20/,
    );
  });
});
