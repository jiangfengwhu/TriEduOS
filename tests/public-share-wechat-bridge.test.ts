import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildAbsoluteShareUrl,
  extractPublicShareToken,
  formatWeChatAnnouncementText,
  formatWeChatAssignmentText,
  formatWeChatWeeklyReportText,
} from "../src/client/lib/wechat-share";

const ROOT = resolve(__dirname, "..");

describe("渐进式微信与 Excel 共存桥接（免登录分享、群文案与导表契约）", () => {
  it("extractPublicShareToken 正确解析 /s/:token 并忽略普通工作台路径", () => {
    expect(extractPublicShareToken("/s/AbCdEfGh12345678_-")).toBe("AbCdEfGh12345678_-");
    expect(extractPublicShareToken("/s/AbCdEfGh12345678_-/")).toBe("AbCdEfGh12345678_-");
    expect(extractPublicShareToken("/s/short")).toBeNull();
    expect(extractPublicShareToken("/teacher/messages")).toBeNull();
    expect(extractPublicShareToken("/")).toBeNull();
  });

  it("buildAbsoluteShareUrl 正确拼接绝对分享地址", () => {
    expect(buildAbsoluteShareUrl("/s/token123456", "https://eduos.297782.xyz")).toBe(
      "https://eduos.297782.xyz/s/token123456",
    );
    expect(buildAbsoluteShareUrl("s/token123456", "https://eduos.297782.xyz")).toBe(
      "https://eduos.297782.xyz/s/token123456",
    );
  });

  it("微信群通知、作业卡与周报文案格式清晰且包含免登录链接与接龙提示", () => {
    const annText = formatWeChatAnnouncementText({
      title: "周五春游安全须知",
      body: "请各位家长提醒孩子穿校服并携带水壶。",
      className: "八年级(1)班",
      priority: "important",
      shareUrl: "https://eduos.297782.xyz/s/annToken123456",
      passcode: "8848",
    });
    expect(annText).toContain("【重要通知】八年级(1)班 · 周五春游安全须知");
    expect(annText).toContain("https://eduos.297782.xyz/s/annToken123456");
    expect(annText).toContain("访问口令：8848");
    expect(annText).toContain("#接龙 收到请填写学生姓名");

    const asgText = formatWeChatAssignmentText({
      title: "一元二次方程专项练习",
      subject: "数学",
      className: "八年级(1)班",
      dueDate: "2026-12-30 20:00",
      summary: "完成练习册第 12 页 1-8 题。",
      shareUrl: "https://eduos.297782.xyz/s/asgToken123456",
    });
    expect(asgText).toContain("【数学作业】八年级(1)班 · 一元二次方程专项练习");
    expect(asgText).toContain("截止时间：2026-12-30 20:00");
    expect(asgText).toContain("https://eduos.297782.xyz/s/asgToken123456");

    const repText = formatWeChatWeeklyReportText({
      studentName: "林晓明",
      periodLabel: "12-22 ~ 12-28",
      summary: "本周数学几何题完成度明显提升，作业按时提交。",
      shareUrl: "https://eduos.297782.xyz/s/repToken123456",
    });
    expect(repText).toContain("【成长周报】林晓明（12-22 ~ 12-28）");
    expect(repText).toContain("https://eduos.297782.xyz/s/repToken123456");
  });

  it("App.tsx 懒加载 PublicSharePage 且各视图接入最小化微信分享与 CSV 导出入口", () => {
    const appSrc = readFileSync(resolve(ROOT, "src/client/App.tsx"), "utf8");
    expect(appSrc).toContain("extractPublicShareToken");
    expect(appSrc).toContain("@/features/share/PublicSharePage");

    const msgSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherMessagesView.tsx"),
      "utf8",
    );
    const formCardSrc = readFileSync(
      resolve(ROOT, "src/client/features/shared/AnnouncementFormCard.tsx"),
      "utf8",
    );
    expect(msgSrc).toContain("ShareLinkDialog");
    expect(msgSrc).toContain("exportAnnouncementReceiptsCsv");
    expect(msgSrc).toContain("AnnouncementFormSummarySheet");
    expect(formCardSrc).toContain("微信链接回执");
    expect(formCardSrc).toContain("站内已读");

    const attSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherAttendanceTimetableView.tsx"),
      "utf8",
    );
    expect(attSrc).toContain("exportClassAttendanceCsv");
    expect(attSrc).toContain("exportClassTimetableCsv");

    const asgSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherAssignmentsView.tsx"),
      "utf8",
    );
    expect(asgSrc).toContain("ShareLinkDialog");
    expect(asgSrc).toContain("复制微信群作业卡");

    const parentSrc = readFileSync(
      resolve(ROOT, "src/client/features/parent/ParentWeeklyReportView.tsx"),
      "utf8",
    );
    expect(parentSrc).toContain("ShareLinkDialog");
    expect(parentSrc).toContain("转发微信群");
  });
});
