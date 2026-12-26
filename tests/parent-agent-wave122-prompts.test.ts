import { describe, expect, it } from "vitest";
import {
  buildContextActionChips,
  buildParentQuickPrompts,
} from "../src/client/lib/agent-prompts";
import type { AgentContextPayload, AgentResultCard } from "../src/shared/types";

describe("Parent Agent Wave #122 dynamic quick prompts and follow-up chips", () => {
  it("surfaces classroom praise, timetable overrides, and announcement receipt prompts in zh-CN and en", () => {
    const overviewCtx: AgentContextPayload = {
      role: "parent",
      activeTab: "overview",
      studentId: "stu_1",
      studentName: "张宇涵",
      entities: [],
    };
    const overviewZh = buildParentQuickPrompts(overviewCtx, "zh-CN");
    expect(overviewZh).toHaveLength(2);
    expect(overviewZh.join(" ")).toContain("课堂表扬");
    expect(overviewZh.join(" ")).toContain("临时调代课");
    expect(overviewZh.join(" ")).toContain("未读学校公告回执");

    const overviewEn = buildParentQuickPrompts({ ...overviewCtx, studentName: "Yuhan" }, "en");
    expect(overviewEn).toHaveLength(2);
    expect(overviewEn.join(" ").toLowerCase()).toContain("classroom praise");
    expect(overviewEn.join(" ").toLowerCase()).toContain("timetable overrides");
    expect(overviewEn.join(" ").toLowerCase()).toContain("announcement receipts");

    const timetableZh = buildParentQuickPrompts(
      { ...overviewCtx, activeTab: "timetable" },
      "zh-CN",
    );
    expect(timetableZh[0]).toContain("临时调代课");

    const commZh = buildParentQuickPrompts(
      { ...overviewCtx, activeTab: "communication" },
      "zh-CN",
    );
    expect(commZh[0]).toContain("未读学校公告回执");
  });

  it("renders FollowUpChips from Wave #122 parent tool cards with top priority", () => {
    const cards: AgentResultCard[] = [
      {
        cardId: "card_praise_1",
        cardType: "behavior_praise",
        title: "近期课堂表扬与成长记录",
        followUpChips: [
          {
            id: "check-overrides",
            label: "核对本周临时调代课",
            prompt: "帮我核对孩子本周是否有临时调课、代课或停课安排",
          },
          {
            id: "ack-announcements",
            label: "确认未读学校公告回执",
            prompt: "帮我查看并确认未读的学校公告回执",
          },
        ],
      },
    ];

    const chips = buildContextActionChips({
      role: "parent",
      context: {
        role: "parent",
        activeTab: "overview",
        studentId: "stu_1",
        studentName: "张宇涵",
      },
      locale: "zh-CN",
      latestCards: cards,
      hasRuns: true,
    });

    expect(chips.map((c) => c.label)).toContain("核对本周临时调代课");
    expect(chips.map((c) => c.label)).toContain("确认未读学校公告回执");
  });
});
