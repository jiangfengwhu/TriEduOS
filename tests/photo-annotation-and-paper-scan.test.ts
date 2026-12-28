import { describe, expect, it } from "vitest";
import {
  countAnnotationsInDocument,
  isImageAttachmentKey,
  isPdfAttachmentKey,
  parseAnnotationsDocument,
  resolveSubmissionAttachmentKeys,
  serializeAnnotationsDocument,
} from "../src/client/components/assignments/PhotoAnnotationCanvas";
import { computePaperScanOverwriteConflicts } from "../src/client/features/teacher/PaperScanArchiveDialog";
import { formatGradingVersionTriggerLabel } from "../src/client/features/teacher/TeacherAssignmentsView";
import { buildPreGradeDraft } from "../src/client/features/agent/structuredDraftParsers";
import type { PaperScanBatchDetail } from "../src/client/lib/paper-scan-worksheet-api";

describe("PhotoAnnotationCanvas helpers", () => {
  it("resolves multi-page attachment keys with deduplication and single-key fallback", () => {
    expect(
      resolveSubmissionAttachmentKeys(
        ["homework/t1/p1.jpg", "homework/t1/p2.jpg", "homework/t1/p1.jpg", ""],
        "homework/t1/p1.jpg",
      ),
    ).toEqual(["homework/t1/p1.jpg", "homework/t1/p2.jpg"]);

    expect(resolveSubmissionAttachmentKeys([], "homework/s1/single.png")).toEqual([
      "homework/s1/single.png",
    ]);

    expect(
      resolveSubmissionAttachmentKeys(["homework/t1/p2.jpg"], "homework/t1/p1.jpg"),
    ).toEqual(["homework/t1/p1.jpg", "homework/t1/p2.jpg"]);
  });

  it("distinguishes image and pdf attachment keys", () => {
    expect(isPdfAttachmentKey("homework/t1/scan.pdf")).toBe(true);
    expect(isImageAttachmentKey("homework/t1/scan.pdf")).toBe(false);
    expect(isImageAttachmentKey("homework/t1/scan.JPG")).toBe(true);
    expect(isImageAttachmentKey("homework/t1/scan.webp")).toBe(true);
    expect(isImageAttachmentKey("homework/t1/notes.docx")).toBe(false);
  });

  it("parses, counts, and serializes multi-page annotation documents safely", () => {
    const doc = parseAnnotationsDocument(
      JSON.stringify({
        version: 1,
        pages: {
          "0": {
            rotation: 90,
            items: [
              { id: "a1", type: "check", color: "#dc2626", width: 0.006, x: 0.2, y: 0.3 },
              {
                id: "a2",
                type: "text",
                color: "#dc2626",
                width: 0.006,
                x: 0.5,
                y: 0.6,
                text: "步骤清晰",
              },
            ],
          },
          "1": {
            items: [{ id: "a3", type: "cross", color: "#dc2626", width: 0.006, x: 0.4, y: 0.4 }],
          },
        },
      }),
    );

    expect(countAnnotationsInDocument(doc)).toBe(3);
    expect(doc.pages["0"]?.rotation).toBe(90);

    const serialized = serializeAnnotationsDocument(doc);
    const reparsed = parseAnnotationsDocument(serialized);
    expect(countAnnotationsInDocument(reparsed)).toBe(3);

    // Invalid JSON degrades gracefully to empty document
    expect(countAnnotationsInDocument(parseAnnotationsDocument("{invalid-json"))).toBe(0);

    // Legacy flat items array format is normalized to page 0
    const legacy = parseAnnotationsDocument(
      JSON.stringify({ items: [{ id: "l1", type: "star", color: "#dc2626", width: 0.006 }] }),
    );
    expect(countAnnotationsInDocument(legacy)).toBe(1);
    expect(legacy.pages["0"]?.items).toHaveLength(1);
  });
});

describe("PaperScanArchiveDialog overwrite conflict detection", () => {
  const baseDetail: PaperScanBatchDetail = {
    batch: {
      id: "psb_1",
      schoolId: "sch_1",
      classId: "cls_1",
      assignmentId: "asg_1",
      teacherUserId: "usr_t1",
      status: "draft",
      totalPages: 3,
      matchedCount: 3,
      archivedCount: 0,
      ocrMode: "vision",
      createdAt: "2026-05-01T08:00:00Z",
      updatedAt: "2026-05-01T08:01:00Z",
    },
    roster: [
      { studentId: "stu_1", displayName: "张小明", studentNo: "2026001" },
      { studentId: "stu_2", displayName: "李小红", studentNo: "2026002" },
    ],
    summary: {
      autoMatched: 3,
      lowConfidence: 0,
      unmatched: 0,
      manualAssigned: 0,
      skipped: 0,
    },
    pages: [
      {
        id: "p1",
        batchId: "psb_1",
        schoolId: "sch_1",
        pageIndex: 0,
        fileKey: "homework/usr_t1/p1.jpg",
        filename: "p1.jpg",
        contentType: "image/jpeg",
        ocrRawText: "",
        detectedStudentNo: "2026001",
        detectedStudentName: "张小明",
        matchedStudentId: "stu_1",
        matchStatus: "auto_matched",
        matchConfidence: 0.98,
        candidates: [],
        submissionId: null,
        createdAt: "2026-05-01T08:00:00Z",
        updatedAt: "2026-05-01T08:00:00Z",
      },
      {
        id: "p2",
        batchId: "psb_1",
        schoolId: "sch_1",
        pageIndex: 1,
        fileKey: "homework/usr_t1/p2.jpg",
        filename: "p2.jpg",
        contentType: "image/jpeg",
        ocrRawText: "",
        detectedStudentNo: "2026001",
        detectedStudentName: "张小明",
        matchedStudentId: "stu_1",
        matchStatus: "auto_matched",
        matchConfidence: 0.96,
        candidates: [],
        submissionId: null,
        createdAt: "2026-05-01T08:00:00Z",
        updatedAt: "2026-05-01T08:00:00Z",
      },
      {
        id: "p3",
        batchId: "psb_1",
        schoolId: "sch_1",
        pageIndex: 2,
        fileKey: "homework/usr_t1/p3.jpg",
        filename: "p3.jpg",
        contentType: "image/jpeg",
        ocrRawText: "",
        detectedStudentNo: "2026002",
        detectedStudentName: "李小红",
        matchedStudentId: "stu_2",
        matchStatus: "auto_matched",
        matchConfidence: 0.99,
        candidates: [],
        submissionId: null,
        createdAt: "2026-05-01T08:00:00Z",
        updatedAt: "2026-05-01T08:00:00Z",
      },
    ],
    existingSubmissions: {
      stu_1: {
        submissionId: "sub_old_1",
        studentId: "stu_1",
        status: "graded",
        submissionSource: "online",
        submittedAt: "2026-04-30T10:00:00Z",
        score: 92,
      },
    },
  };

  it("identifies conflicting students with page counts and respects manual skip overrides", () => {
    const conflicts = computePaperScanOverwriteConflicts(baseDetail, {});
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.studentId).toBe("stu_1");
    expect(conflicts[0]?.studentName).toBe("张小明");
    expect(conflicts[0]?.pageCount).toBe(2);

    const skippedConflicts = computePaperScanOverwriteConflicts(baseDetail, {
      p1: { matchedStudentId: null, skipped: true },
      p2: { matchedStudentId: null, skipped: true },
    });
    expect(skippedConflicts).toHaveLength(0);
  });
});

describe("Grading workbench version label and AI pre-grade draft helpers", () => {
  it("formats paper_scan_overwrite trigger label in Simplified Chinese", () => {
    expect(formatGradingVersionTriggerLabel("paper_scan_overwrite")).toBe("扫卷覆盖快照");
  });

  it("preserves suggestedWrongQuestionIds and analyzedImageCount in buildPreGradeDraft", () => {
    const draft = buildPreGradeDraft(
      {
        suggestedScore: 84,
        maxScore: 100,
        feedback: "第2题符号出错",
        strengths: ["书写工整"],
        weaknesses: ["移项未变号"],
        rubricScores: [],
        knowledgeGaps: [],
        provider: "openai",
        model: "gpt-4o",
        usedFallback: false,
        suggestedWrongQuestionIds: ["q_2"],
        analyzedImageCount: 3,
      },
      100,
    );
    expect(draft.suggestedWrongQuestionIds).toEqual(["q_2"]);
    expect(draft.analyzedImageCount).toBe(3);
  });
});
