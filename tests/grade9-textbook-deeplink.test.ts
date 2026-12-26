import { describe, expect, it } from "vitest";
import type { TextbookChapterNode } from "../src/shared/types";
import {
  flattenTextbookChapters,
  resolveChapterForPage,
} from "../src/shared/textbook-chapter-utils";

const sampleGrade9MathChapters: TextbookChapterNode[] = [
  {
    id: "ch_pep_g9_m1_u21",
    textbookId: "tb_pep_g9_math_1",
    parentId: null,
    sortOrder: 1,
    nodeType: "unit",
    code: "第21章",
    titleZh: "一元二次方程",
    titleEn: "Quadratic Equations",
    learningObjectives: "掌握一元二次方程的解法与应用",
    keyPoints: ["一元二次方程", "配方法", "求根公式", "韦达定理"],
    curriculumStandard: "人教版九年级上册",
    startPage: 2,
    endPage: 28,
    children: [
      {
        id: "ch_pep_g9_m1_u21_s1",
        textbookId: "tb_pep_g9_math_1",
        parentId: "ch_pep_g9_m1_u21",
        sortOrder: 2,
        nodeType: "section",
        code: "21.1",
        titleZh: "一元二次方程",
        titleEn: "Introduction to Quadratic Equations",
        learningObjectives: "",
        keyPoints: ["一般形式", "二次项系数"],
        curriculumStandard: "",
        startPage: 2,
        endPage: 6,
        children: [],
      },
      {
        id: "ch_pep_g9_m1_u21_s2",
        textbookId: "tb_pep_g9_math_1",
        parentId: "ch_pep_g9_m1_u21",
        sortOrder: 3,
        nodeType: "section",
        code: "21.2",
        titleZh: "解一元二次方程",
        titleEn: "Solving Quadratic Equations",
        learningObjectives: "",
        keyPoints: ["求根公式", "根的判别式"],
        curriculumStandard: "",
        startPage: 7,
        endPage: 19,
        children: [],
      },
    ],
  },
  {
    id: "ch_pep_g9_m1_u22",
    textbookId: "tb_pep_g9_math_1",
    parentId: null,
    sortOrder: 4,
    nodeType: "unit",
    code: "第22章",
    titleZh: "二次函数",
    titleEn: "Quadratic Functions",
    learningObjectives: "掌握二次函数图像与性质",
    keyPoints: ["二次函数顶点式", "抛物线对称轴"],
    curriculumStandard: "人教版九年级上册",
    startPage: 29,
    endPage: 56,
    children: [],
  },
];

describe("Grade 9 textbook reader page-to-chapter resolution", () => {
  it("flattens nested unit and section chapters in order", () => {
    const flat = flattenTextbookChapters(sampleGrade9MathChapters);
    expect(flat.map((c) => c.id)).toEqual([
      "ch_pep_g9_m1_u21",
      "ch_pep_g9_m1_u21_s1",
      "ch_pep_g9_m1_u21_s2",
      "ch_pep_g9_m1_u22",
    ]);
  });

  it("prefers section over enclosing unit when page falls within section range", () => {
    const matched = resolveChapterForPage(sampleGrade9MathChapters, 12);
    expect(matched?.id).toBe("ch_pep_g9_m1_u21_s2");
    expect(matched?.keyPoints[0]).toBe("求根公式");
  });

  it("falls back to enclosing unit when page is inside unit but outside listed sections", () => {
    const matched = resolveChapterForPage(sampleGrade9MathChapters, 24);
    expect(matched?.id).toBe("ch_pep_g9_m1_u21");
  });

  it("matches subsequent unit accurately by startPage/endPage", () => {
    const matched = resolveChapterForPage(sampleGrade9MathChapters, 35);
    expect(matched?.id).toBe("ch_pep_g9_m1_u22");
    expect(matched?.keyPoints[0]).toBe("二次函数顶点式");
  });

  it("falls back to latest chapter with startPage <= page when page exceeds last endPage", () => {
    const matched = resolveChapterForPage(sampleGrade9MathChapters, 80);
    expect(matched?.id).toBe("ch_pep_g9_m1_u22");
  });

  it("returns null for invalid page or empty chapter list", () => {
    expect(resolveChapterForPage(sampleGrade9MathChapters, 0)).toBeNull();
    expect(resolveChapterForPage([], 10)).toBeNull();
  });
});
