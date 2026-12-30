import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HomeSchoolThreadMessage } from "@shared/types";
import { fetchParentThreadMessages, fetchTeacherThreadMessages } from "@/api";
import {
  mergeOlderThreadMessages,
  MessageTimelineBubbleList,
} from "@/features/messaging/MessageTimelineBubbleList";

function makeMessage(id: string, body: string, createdAt: string): HomeSchoolThreadMessage {
  return {
    id,
    classId: "cls_1",
    studentUserId: "stu_1",
    senderId: "tch_1",
    senderName: "林老师",
    senderNameEn: "Ms. Lin",
    senderRole: "teacher",
    recipientId: "par_1",
    recipientName: "家长",
    recipientNameEn: "Parent",
    subject: "",
    body,
    readAt: null,
    createdAt,
    attachmentKey: null,
    attachmentName: null,
    attachmentMime: null,
    attachmentSize: null,
    recalledAt: null,
    recalledBy: null,
    isRecalled: false,
    deliveryStatus: "sent",
  };
}

describe("home-school thread messages cursor pagination", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("appends limit and beforeCursor query params for parent and teacher endpoints", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({
        studentId: "stu_1",
        counterpartId: "tch_1",
        messages: [],
        markedReadCount: 0,
        hasMore: false,
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await fetchParentThreadMessages("stu_1", "tch_1", {
      limit: 50,
      beforeCursor: "cursor_abc_123",
    });
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/parent/children/stu_1/threads/tch_1/messages?limit=50&beforeCursor=cursor_abc_123",
      expect.any(Object),
    );

    const ac = new AbortController();
    await fetchParentThreadMessages("stu_1", "tch_1", ac.signal);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/parent/children/stu_1/threads/tch_1/messages",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    await fetchTeacherThreadMessages("stu_1", "par_1", {
      limit: 30,
      beforeCursor: "cursor_xyz",
    });
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/teacher/messages/threads/stu_1/par_1?limit=30&beforeCursor=cursor_xyz",
      expect.any(Object),
    );
  });

  it("deduplicates and prepends older messages while preserving ASC order", () => {
    const m1 = makeMessage("msg_1", "第一条", "2026-12-01T08:00:00Z");
    const m2 = makeMessage("msg_2", "第二条", "2026-12-01T08:01:00Z");
    const m3Old = makeMessage("msg_3", "旧版本第三条", "2026-12-01T08:02:00Z");
    const m3Latest = makeMessage("msg_3", "最新状态第三条", "2026-12-01T08:02:00Z");
    const m4 = makeMessage("msg_4", "第四条", "2026-12-01T08:03:00Z");

    const merged = mergeOlderThreadMessages([m1, m2, m2, m3Old], [m3Latest, m4]);
    expect(merged.map((m) => m.id)).toEqual(["msg_1", "msg_2", "msg_3", "msg_4"]);
    expect(merged[2]?.body).toBe("最新状态第三条");
  });

  it("renders load-more button only when hasMore is true and shows loading state", () => {
    const messages = [
      makeMessage("msg_1", "第一条历史消息", "2026-12-01T08:00:00Z"),
      makeMessage("msg_2", "第二条历史消息", "2026-12-01T08:01:00Z"),
    ];

    const withMoreHtml = renderToStaticMarkup(
      createElement(MessageTimelineBubbleList, {
        messages,
        isMine: () => false,
        voiceTestIdPrefix: "test-voice",
        formatDate: (v) => v ?? "",
        onRecall: () => {},
        recalledText: "已撤回",
        recallIcon: null,
        recallButtonClassName: "",
        emptyText: "空",
        scrollerClassName: "",
        contentClassName: "",
        hasMore: true,
        loadingMore: false,
        onLoadMore: () => {},
        loadMoreTestId: "test-load-more",
      }),
    );
    expect(withMoreHtml).toContain('data-testid="test-load-more"');
    expect(withMoreHtml).toContain("加载更早消息");

    const loadingMoreHtml = renderToStaticMarkup(
      createElement(MessageTimelineBubbleList, {
        messages,
        isMine: () => false,
        voiceTestIdPrefix: "test-voice",
        formatDate: (v) => v ?? "",
        onRecall: () => {},
        recalledText: "已撤回",
        recallIcon: null,
        recallButtonClassName: "",
        emptyText: "空",
        scrollerClassName: "",
        contentClassName: "",
        hasMore: true,
        loadingMore: true,
        onLoadMore: () => {},
        loadMoreTestId: "test-load-more",
      }),
    );
    expect(loadingMoreHtml).toContain("正在加载更早消息...");

    const noMoreHtml = renderToStaticMarkup(
      createElement(MessageTimelineBubbleList, {
        messages,
        isMine: () => false,
        voiceTestIdPrefix: "test-voice",
        formatDate: (v) => v ?? "",
        onRecall: () => {},
        recalledText: "已撤回",
        recallIcon: null,
        recallButtonClassName: "",
        emptyText: "空",
        scrollerClassName: "",
        contentClassName: "",
        hasMore: false,
        loadingMore: false,
        onLoadMore: () => {},
        loadMoreTestId: "test-load-more",
      }),
    );
    expect(noMoreHtml).not.toContain('data-testid="test-load-more"');
  });
});
