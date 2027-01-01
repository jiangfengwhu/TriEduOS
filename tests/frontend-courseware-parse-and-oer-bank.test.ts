import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchOerQuestionsApi } from "../src/client/lib/api";
import { preparsePptxInBrowser } from "../src/client/lib/client-doc-parser";
import {
  convertOerQuestionsToAssignmentQuestions,
  formatOerSubjectLabel,
  inferOerQuestionType,
  normalizeSubjectCodeForOer,
} from "../src/client/features/agent/structuredDraftParsers";
import {
  buildCoursewareOutlineDrafts,
  buildLessonPlanDraftFromCourseware,
  buildPreparsedPayloadFromDrafts,
  formatCoursewareParseError,
  MAX_COURSEWARE_FILE_BYTES,
  validateCoursewareFile,
} from "../src/client/features/teacher/coursewareImportUtils";
import type { OerQuestionItem } from "../src/shared/types";

const ROOT = resolve(process.cwd());

afterEach(() => {
  vi.restoreAllMocks();
});

function createMockBinaryFile(bytes: Uint8Array, name: string, type: string): File {
  const copy = Uint8Array.from(bytes);
  const file = new File([copy], name, { type });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => copy.buffer,
  });
  return file;
}

describe("BYOD 课件（DOCX/PPTX）校验与预解析逻辑", () => {
  it("validateCoursewareFile 正确校验 .docx/.pptx 格式与大小限制", () => {
    const validDocx = validateCoursewareFile({
      name: "二次函数第一课时.docx",
      size: 1024 * 256,
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    expect(validDocx.ok).toBe(true);
    if (validDocx.ok) {
      expect(validDocx.format).toBe("docx");
    }

    const validPptx = validateCoursewareFile({
      name: "勾股定理课件.PPTX",
      size: 1024 * 512,
      type: "",
    });
    expect(validPptx.ok).toBe(true);
    if (validPptx.ok) {
      expect(validPptx.format).toBe("pptx");
    }

    const rejectedLegacy = validateCoursewareFile({
      name: "旧版教案.doc",
      size: 2048,
      type: "application/msword",
    });
    expect(rejectedLegacy.ok).toBe(false);
    if (!rejectedLegacy.ok) {
      expect(rejectedLegacy.error).toContain(".docx");
    }

    const rejectedPdf = validateCoursewareFile({
      name: "扫描教材.pdf",
      size: 4096,
      type: "application/pdf",
    });
    expect(rejectedPdf.ok).toBe(false);
    if (!rejectedPdf.ok) {
      expect(rejectedPdf.error).toContain(".docx");
    }

    const rejectedOversize = validateCoursewareFile({
      name: "超大课件.pptx",
      size: MAX_COURSEWARE_FILE_BYTES + 1024,
      type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    });
    expect(rejectedOversize.ok).toBe(false);
    if (!rejectedOversize.ok) {
      expect(rejectedOversize.error).toContain("30 MB");
    }
  });

  it("formatCoursewareParseError 将超限与损坏错误转为清晰中文提示", () => {
    expect(formatCoursewareParseError(new Error("PPTX archive exceeds safety entry limit"))).toContain(
      "500 个",
    );
    expect(
      formatCoursewareParseError(new Error("PPTX archive exceeds safety uncompressed size limit")),
    ).toContain("30 MB");
    expect(formatCoursewareParseError(new Error("invalid zip data"))).toContain("损坏");
  });

  it("preparsePptxInBrowser 提取幻灯片正文、演讲者备注并生成可编辑大纲与教案草稿", async () => {
    const zipBytes = zipSync({
      "ppt/slides/slide1.xml": strToU8(
        `<?xml version="1.0" encoding="UTF-8"?>
         <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
                xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
           <p:cSld><p:spTree>
             <p:sp><p:txBody><a:p><a:r><a:t>勾股定理导入</a:t></a:r></a:p><a:p><a:r><a:t>直角三角形两直角边平方和等于斜边平方</a:t></a:r></a:p></p:txBody></p:sp>
           </p:spTree></p:cSld>
         </p:sld>`,
      ),
      "ppt/notesSlides/notesSlide1.xml": strToU8(
        `<?xml version="1.0" encoding="UTF-8"?>
         <p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
                  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
           <p:cSld><p:spTree>
             <p:sp><p:txBody><a:p><a:r><a:t>提醒学生回忆正方形面积割补法</a:t></a:r></a:p></p:txBody></p:sp>
           </p:spTree></p:cSld>
         </p:notes>`,
      ),
      "ppt/slides/slide2.xml": strToU8(
        `<?xml version="1.0" encoding="UTF-8"?>
         <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
                xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
           <p:cSld><p:spTree>
             <p:sp><p:txBody><a:p><a:r><a:t>课堂例题精讲</a:t></a:r></a:p><a:p><a:r><a:t>已知 a=3, b=4 求斜边 c</a:t></a:r></a:p></p:txBody></p:sp>
           </p:spTree></p:cSld>
         </p:sld>`,
      ),
    });

    const pptxFile = createMockBinaryFile(
      zipBytes,
      "八下数学-勾股定理.pptx",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    );

    const parsed = await preparsePptxInBrowser(pptxFile);
    expect(parsed.pageCount).toBe(2);
    expect(parsed.chunks).toHaveLength(2);
    expect(parsed.chunks[0].heading).toBe("勾股定理导入");
    expect(parsed.chunks[0].notesText).toContain("正方形面积割补法");

    const drafts = buildCoursewareOutlineDrafts(parsed);
    expect(drafts).toHaveLength(2);
    // 模拟教师微调节标题并取消第 2 节
    drafts[0].heading = "一、勾股定理情境导入";
    drafts[1].selected = false;

    const payload = buildPreparsedPayloadFromDrafts(drafts, parsed.summaryText, parsed.pageCount);
    expect(payload.preparsedChunks).toHaveLength(1);
    expect(payload.outline[0].title).toBe("一、勾股定理情境导入");
    expect(payload.preparsedChunks[0].notesText).toContain("正方形面积割补法");
    expect(payload.pageCount).toBe(2);

    const lessonDraft = buildLessonPlanDraftFromCourseware(
      pptxFile.name,
      drafts.filter((d) => d.selected),
      payload.summaryText,
    );
    expect(lessonDraft.topic).toBe("八下数学-勾股定理");
    expect(lessonDraft.sectionCount).toBe(1);
    expect(lessonDraft.notesCount).toBe(1);
    expect(lessonDraft.bodyText).toContain("一、勾股定理情境导入");
    expect(lessonDraft.bodyText).toContain("演讲者备注");
  });

  it("preparsePptxInBrowser 在条目数超过 500 时抛出安全上限错误", async () => {
    const entries: Record<string, Uint8Array> = {};
    for (let i = 1; i <= 505; i += 1) {
      entries[`ppt/media/dummy${i}.txt`] = strToU8("x");
    }
    const oversizedZip = zipSync(entries);
    const badFile = createMockBinaryFile(
      oversizedZip,
      "malicious.pptx",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    );

    await expect(preparsePptxInBrowser(badFile)).rejects.toThrow("safety entry limit");
  });
});

describe("OER 公共题库 API 与统一题目转换工具", () => {
  it("fetchOerQuestionsApi 正确拼接 subjectCode / difficulty / knowledgeNodeId 与 AbortSignal", async () => {
    const captured: Array<{ url: string; hasSignal: boolean }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      captured.push({ url, hasSignal: Boolean(init?.signal) });
      return new Response(
        JSON.stringify({
          questions: [
            {
              id: "oer_q_1",
              sourceId: "src_1",
              sourceName: "OpenStax Algebra",
              contentLicense: "CC-BY-4.0",
              externalId: "ext_1",
              subjectCode: "math",
              difficulty: "medium",
              questionText: "求解方程 x^2 - 5x + 6 = 0",
              options: ["A. x=1,6", "B. x=2,3", "C. x=-2,-3", "D. x=0,5"],
              answerKey: "B",
              explanation: "因式分解得 (x-2)(x-3)=0",
              knowledgePointRoutes: ["一元二次方程", "因式分解"],
              knowledgeNodeId: "kn_quad_1",
              locale: "zh-CN",
              createdAt: "2027-01-01T00:00:00Z",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const controller = new AbortController();
    const res = await fetchOerQuestionsApi(
      { subjectCode: "math", difficulty: "medium", knowledgeNodeId: "kn_quad_1" },
      controller.signal,
    );

    expect(captured).toHaveLength(1);
    const parsed = new URL(captured[0].url, "http://localhost");
    expect(parsed.pathname).toBe("/api/oer/questions");
    expect(parsed.searchParams.get("subjectCode")).toBe("math");
    expect(parsed.searchParams.get("difficulty")).toBe("medium");
    expect(parsed.searchParams.get("knowledgeNodeId")).toBe("kn_quad_1");
    expect(captured[0].hasSignal).toBe(true);
    expect(res.questions).toHaveLength(1);
    expect(res.questions[0].sourceName).toBe("OpenStax Algebra");
  });

  it("convertOerQuestionsToAssignmentQuestions 正确映射题型、分值、知识点与来源许可标注", () => {
    const oerItems: OerQuestionItem[] = [
      {
        id: "o1",
        sourceId: "s1",
        sourceName: "OpenStax Math",
        contentLicense: "CC-BY-4.0",
        externalId: "ext-1",
        subjectCode: "math",
        difficulty: "easy",
        questionText: "下列哪个数是质数？",
        options: ["A. 4", "B. 7", "C. 9", "D. 15"],
        answerKey: "B",
        explanation: "7 只能被 1 和自身整除",
        knowledgePointRoutes: ["质数与合数", "数论基础"],
        knowledgeNodeId: null,
        locale: "zh-CN",
        createdAt: "2027-01-01T00:00:00Z",
      },
      {
        id: "o2",
        sourceId: "s1",
        sourceName: "OpenStax Math",
        contentLicense: "CC-BY-4.0",
        externalId: "ext-2",
        subjectCode: "math",
        difficulty: "hard",
        questionText: "以下哪些属于偶数？（多选）",
        options: ["A. 2", "B. 3", "C. 8", "D. 11"],
        answerKey: "A,C",
        explanation: "2 和 8 都能被 2 整除",
        knowledgePointRoutes: ["数论基础", "奇偶性"],
        knowledgeNodeId: null,
        locale: "zh-CN",
        createdAt: "2027-01-01T00:00:00Z",
      },
      {
        id: "o3",
        sourceId: "s2",
        sourceName: "K12 Open Bank",
        contentLicense: "CC0-1.0",
        externalId: "ext-3",
        subjectCode: "physics",
        difficulty: "medium",
        questionText: "简述牛顿第一定律的内容。",
        options: [],
        answerKey: "一切物体总保持静止或匀速直线运动状态，直到有外力迫使它改变这种状态为止。",
        explanation: "",
        knowledgePointRoutes: ["牛顿运动定律"],
        knowledgeNodeId: null,
        locale: "zh-CN",
        createdAt: "2027-01-01T00:00:00Z",
      },
    ];

    expect(inferOerQuestionType({ options: ["对", "错"], answerKey: "对" })).toBe("true_false");
    expect(normalizeSubjectCodeForOer("数学")).toBe("math");
    expect(formatOerSubjectLabel("physics")).toBe("物理");

    const { questions, knowledgePoints } = convertOerQuestionsToAssignmentQuestions(oerItems, [
      "q-oer-o1",
    ]);

    expect(questions).toHaveLength(3);
    // 避开已有 ID q-oer-o1
    expect(questions[0].id).not.toBe("q-oer-o1");
    expect(questions[0].type).toBe("single_choice");
    expect(questions[0].points).toBe(5);
    expect(questions[0].prompt).toContain("OpenStax Math · CC-BY-4.0");
    expect(questions[0].answerKey).toContain("解析：7 只能被 1 和自身整除");

    expect(questions[1].type).toBe("multiple_choice");
    expect(questions[1].allowMultiple).toBe(true);
    expect(questions[1].points).toBe(10);

    expect(questions[2].type).toBe("short_answer");
    expect(questions[2].points).toBe(8);

    expect(knowledgePoints).toEqual(["质数与合数", "数论基础", "奇偶性", "牛顿运动定律"]);
  });
});

describe("架构与规范静态契约检查", () => {
  it("备课台与课件导入弹窗遵循宽幅居中弹窗、rules=none、guardWrite 与懒加载规范", () => {
    const lessonPrepSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherLessonPrepView.tsx"),
      "utf8",
    );
    const dialogSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/CoursewareImportDialog.tsx"),
      "utf8",
    );

    expect(lessonPrepSrc).toContain('data-testid="lesson-textbook-upload-btn"');
    expect(lessonPrepSrc).toContain('data-testid="lesson-courseware-import-btn"');
    expect(lessonPrepSrc).toContain('import("./CoursewareImportDialog")');

    expect(dialogSrc).toContain("preparseDocxInBrowser");
    expect(dialogSrc).toContain("preparsePptxInBrowser");
    expect(dialogSrc).toContain('category: "lesson-materials"');
    expect(dialogSrc).toContain('sourceType: "courseware"');
    expect(dialogSrc).toContain("registerAndParseDocumentApi");
    expect(dialogSrc).toContain("guardWrite");
    expect(dialogSrc).toContain('rules="none"');
    expect(dialogSrc).toContain("ScrollCueContainer");
    expect(dialogSrc).not.toContain('target="_blank"');
  });

  it("组卷页题库面板融合校本与 OER 双源并遵循无横线纸面与站内闭环规范", () => {
    const drawerSrc = readFileSync(
      resolve(ROOT, "src/client/features/teacher/TeacherAssignmentEditorDrawer.tsx"),
      "utf8",
    );

    expect(drawerSrc).toContain("fetchOerQuestionsApi");
    expect(drawerSrc).toContain("collectQuestionsFromAssignmentApi");
    expect(drawerSrc).toContain("convertOerQuestionsToAssignmentQuestions");
    expect(drawerSrc).toContain('data-testid="assignment-slot-bank-panel"');
    expect(drawerSrc).toContain('data-testid="assignment-bank-source-tabs"');
    expect(drawerSrc).toContain('data-testid="assignment-bank-sync-oer-toggle"');
    expect(drawerSrc).toContain('rules="none"');
    expect(drawerSrc).toContain("ScrollCueContainer");
    expect(drawerSrc).not.toContain("cloudflare");
    expect(drawerSrc).not.toContain("D1Database");
  });
});
