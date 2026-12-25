import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  type BatchRecipientResultState,
  createBatchIdempotencyKey,
  executeBatchRetryFailedFlow,
  extractFailedBatchRecipients,
  getBatchRecipientKey,
  MAX_BATCH_MESSAGE_RECIPIENTS,
  mergeBatchResultsWithResponse,
  resolveBatchPreviewContact,
  type SendTeacherBatchMessagesResponse,
} from "../src/client/lib/batch-messaging-api";
import {
  BATCH_MESSAGE_VARIABLES,
  buildBatchTeacherReplyTemplate,
  renderBatchMessageTemplate,
} from "../src/client/lib/ui-semantics";

const SAMPLE_CONTACTS = [
  {
    studentId: "stu-1",
    studentName: "张小明",
    studentNameEn: "Xiaoming Zhang",
    parentId: "par-1",
    parentName: "张妈妈",
    parentNameEn: "Ms. Zhang",
    classId: "cls-1",
    className: "八年级一班",
    classNameEn: "Grade 8 Class 1",
  },
  {
    studentId: "stu-2",
    studentName: "李小红",
    studentNameEn: "Xiaohong Li",
    parentId: "par-2",
    parentName: "李爸爸",
    parentNameEn: "Mr. Li",
    classId: "cls-1",
    className: "八年级一班",
    classNameEn: "Grade 8 Class 1",
  },
];

describe("Batch Messaging Templates & Safe Pure Renderer", () => {
  it("exposes whitelisted variable tokens for parent, student, and class", () => {
    expect(BATCH_MESSAGE_VARIABLES.map((v) => v.token)).toEqual([
      "{{parentName}}",
      "{{studentName}}",
      "{{className}}",
    ]);
  });

  it("builds localized batch quick templates containing placeholders", () => {
    const zh = buildBatchTeacherReplyTemplate("homework_reminder", "zh-CN");
    expect(zh.subject).toContain("{{studentName}}");
    expect(zh.subject).toContain("{{className}}");
    expect(zh.body).toContain("{{parentName}}");
    expect(zh.body).toContain("{{studentName}}");

    const en = buildBatchTeacherReplyTemplate("classroom_praise", "en");
    expect(en.subject).toContain("{{studentName}}");
    expect(en.body).toContain("{{parentName}}");
    expect(en.body).toContain("{{className}}");
  });

  it("renders placeholders accurately with zh-CN and en fallbacks and prevents recursive expansion", () => {
    const renderedZh = renderBatchMessageTemplate(
      "{{parentName}}您好，请提醒{{className}}的{{studentName}}提交作业。",
      "zh-CN",
      { parentName: "张妈妈", studentName: "张小明", className: "八年级一班" },
    );
    expect(renderedZh).toBe("张妈妈您好，请提醒八年级一班的张小明提交作业。");

    // Fallbacks match backend RenderBatchMessageTemplate
    expect(
      renderBatchMessageTemplate("{{parentName}}-{{studentName}}-{{className}}", "zh-CN", {}),
    ).toBe("家长-孩子-班级");
    expect(
      renderBatchMessageTemplate("{{parentName}}-{{studentName}}-{{className}}", "en", {}),
    ).toBe("Parent-your child-Class");

    // Single-pass safety: unknown placeholders stay literal & replacement values are never re-evaluated
    const safeOut = renderBatchMessageTemplate(
      "{{parentName}} {{unknown}} {{studentName}}",
      "zh-CN",
      { parentName: "{{studentName}}<img src=x>", studentName: "李华" },
    );
    expect(safeOut).toBe("{{studentName}}<img src=x> {{unknown}} 李华");
  });
});

describe("Batch Messaging Preview Switching, Failure Display & Retry-Failed Workflow", () => {
  it("switches preview recipient cleanly and falls back to first selected contact", () => {
    expect(resolveBatchPreviewContact([], null)).toBeNull();
    expect(resolveBatchPreviewContact(SAMPLE_CONTACTS, null)?.studentId).toBe("stu-1");
    expect(
      resolveBatchPreviewContact(
        SAMPLE_CONTACTS,
        getBatchRecipientKey("stu-2", "par-2"),
      )?.studentId,
    ).toBe("stu-2");
    expect(resolveBatchPreviewContact(SAMPLE_CONTACTS, "missing::key")?.studentId).toBe("stu-1");
  });

  it("merges per-recipient failures with reasons and retries ONLY failed items with a fresh idempotencyKey", async () => {
    expect(MAX_BATCH_MESSAGE_RECIPIENTS).toBe(200);
    const initialKey = createBatchIdempotencyKey();
    expect(initialKey.startsWith("mbat_")).toBe(true);

    // Simulate initial server response: stu-1 sent, stu-2 failed
    const initialResponse: SendTeacherBatchMessagesResponse = {
      batchId: "mbat_initial_1",
      idempotencyKey: initialKey,
      status: "partial_failed",
      totalCount: 2,
      sentCount: 1,
      failedCount: 1,
      idempotentReplay: false,
      createdAt: "2026-12-25T10:00:00Z",
      completedAt: "2026-12-25T10:00:01Z",
      results: [
        {
          studentId: "stu-1",
          parentId: "par-1",
          classId: "cls-1",
          status: "sent",
          messageId: "msg_1",
        },
        {
          studentId: "stu-2",
          parentId: "par-2",
          classId: "cls-1",
          status: "failed",
          errorCode: "PARENT_NOT_LINKED",
          errorMessage: "家长未与该学生绑定",
        },
      ],
    };

    const firstMerged = mergeBatchResultsWithResponse({}, initialResponse);
    expect(firstMerged.summary.sentCount).toBe(1);
    expect(firstMerged.summary.failedCount).toBe(1);
    expect(firstMerged.nextResults["stu-2::par-2"].error).toBe("家长未与该学生绑定");

    const failedOnly = extractFailedBatchRecipients(SAMPLE_CONTACTS, firstMerged.nextResults);
    expect(failedOnly.map((c) => c.studentId)).toEqual(["stu-2"]);

    // Retry failed only -> must generate a NEW idempotencyKey and only submit stu-2
    const retryKey = "mbat_retry_fresh_002";
    const sendBatchMock = vi.fn(async (payload) => {
      expect(payload.idempotencyKey).toBe(retryKey);
      expect(payload.idempotencyKey).not.toBe(initialKey);
      expect(payload.recipients).toEqual([
        { studentId: "stu-2", parentId: "par-2", classId: "cls-1" },
      ]);
      return {
        batchId: "mbat_retry_2",
        idempotencyKey: retryKey,
        status: "completed" as const,
        totalCount: 1,
        sentCount: 1,
        failedCount: 0,
        idempotentReplay: false,
        createdAt: "2026-12-25T10:01:00Z",
        completedAt: "2026-12-25T10:01:01Z",
        results: [
          {
            studentId: "stu-2",
            parentId: "par-2",
            classId: "cls-1",
            status: "sent" as const,
            messageId: "msg_2",
          },
        ],
      };
    });

    const retryOut = await executeBatchRetryFailedFlow({
      contacts: SAMPLE_CONTACTS,
      prevResults: firstMerged.nextResults as Record<string, BatchRecipientResultState>,
      subjectTemplate: "作业提醒 — {{studentName}}",
      bodyTemplate: "{{parentName}}您好，请提醒{{studentName}}提交作业。",
      locale: "zh-CN",
      generateKey: () => retryKey,
      sendBatch: sendBatchMock,
    });

    expect(sendBatchMock).toHaveBeenCalledTimes(1);
    expect(retryOut).not.toBeNull();
    expect(retryOut!.retriedCount).toBe(1);
    expect(retryOut!.idempotencyKey).toBe(retryKey);
    // Previously sent stu-1 preserved, retried stu-2 now sent -> 2/2 completed!
    expect(retryOut!.nextResults["stu-1::par-1"].status).toBe("sent");
    expect(retryOut!.nextResults["stu-1::par-1"].messageId).toBe("msg_1");
    expect(retryOut!.nextResults["stu-2::par-2"].status).toBe("sent");
    expect(retryOut!.nextResults["stu-2::par-2"].messageId).toBe("msg_2");
    expect(retryOut!.summary.sentCount).toBe(2);
    expect(retryOut!.summary.failedCount).toBe(0);
    expect(retryOut!.summary.status).toBe("completed");
  });

  it("wires TeacherMessagesPanel batch modal to standalone batch-messaging-api without modifying api.ts", () => {
    const panelSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/client/components/teacher/TeacherMessagesPanel.tsx"),
      "utf8",
    );
    expect(panelSrc).toContain("../../lib/batch-messaging-api");
    expect(panelSrc).toContain("buildBatchTeacherReplyTemplate");
    expect(panelSrc).toContain("renderBatchMessageTemplate");
    expect(panelSrc).toContain("batch-retry-failed-button");
    expect(panelSrc).toContain("batch-preview-box");
  });
});
