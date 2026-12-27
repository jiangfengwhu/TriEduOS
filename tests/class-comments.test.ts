import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  MAX_CLASS_COMMENT_CHARS,
  validateClassCommentDraft,
} from "../src/client/lib/class-comments-api";
import { ClassCommentThread } from "../src/client/features/shared/ClassCommentThread";

describe("班级答疑讨论区与作业/公告评论流（前端校验与三端组件渲染）", () => {
  it("validateClassCommentDraft 正确校验空白与 1000 字符上限", () => {
    expect(validateClassCommentDraft("   \n\t  ")).toEqual({
      ok: false,
      error: "请输入评论内容后再发送",
    });

    const exact = "题".repeat(MAX_CLASS_COMMENT_CHARS);
    expect(validateClassCommentDraft(`  ${exact}  `)).toEqual({
      ok: true,
      text: exact,
    });

    const over = "题".repeat(MAX_CLASS_COMMENT_CHARS + 1);
    const overRes = validateClassCommentDraft(over);
    expect(overRes.ok).toBe(false);
    if (!overRes.ok) {
      expect(overRes.error).toContain("1000");
    }
  });

  it("学生端作业公开答疑在关闭评论时隐藏输入框并展示关闭提示", () => {
    const html = renderToStaticMarkup(
      React.createElement(ClassCommentThread, {
        targetType: "assignment",
        targetId: "asg_01",
        variant: "student",
        defaultExpanded: true,
        initialAllowComments: false,
        testIdPrefix: "stu-asg-closed",
      }),
    );
    expect(html).toContain("评论已关闭");
    expect(html).toContain("stu-asg-closed-closed-notice");
    expect(html).not.toContain("stu-asg-closed-input");
  });

  it("教师端作业公开答疑展示允许评论开关与输入框", () => {
    const html = renderToStaticMarkup(
      React.createElement(ClassCommentThread, {
        targetType: "assignment",
        targetId: "asg_01",
        variant: "teacher",
        defaultExpanded: true,
        allowToggleComments: true,
        initialAllowComments: true,
        testIdPrefix: "tea-asg-open",
      }),
    );
    expect(html).toContain("允许评论");
    expect(html).toContain("tea-asg-open-allow-toggle");
    expect(html).toContain("tea-asg-open-input");
  });

  it("家长端在作业私密评论中展示温暖只读提示且不渲染输入框", () => {
    const html = renderToStaticMarkup(
      React.createElement(ClassCommentThread, {
        targetType: "submission",
        targetId: "sub_01",
        variant: "parent",
        defaultExpanded: true,
        testIdPrefix: "par-sub-readonly",
      }),
    );
    expect(html).toContain("仅师生私密可见");
    expect(html).toContain("par-sub-readonly-readonly-notice");
    expect(html).not.toContain("par-sub-readonly-input");
  });

  it("家长端在公告评论开启时可展示追问输入框", () => {
    const html = renderToStaticMarkup(
      React.createElement(ClassCommentThread, {
        targetType: "announcement",
        targetId: "ann_01",
        variant: "parent",
        defaultExpanded: true,
        initialAllowComments: true,
        testIdPrefix: "par-ann-open",
      }),
    );
    expect(html).toContain("par-ann-open-input");
    expect(html).toContain("发布评论");
  });
});
