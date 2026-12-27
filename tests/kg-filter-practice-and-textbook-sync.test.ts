import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { KNOWLEDGE_GRAPH_BADGE_COLORS } from "../src/client/components/student/KnowledgeGraphPanel";
import { deriveWeakKnowledgePointsTop3 } from "../src/client/components/student/StudentProgressPanel";
import type { StudentKnowledgeMasterySummary } from "../src/shared/types";

const ROOT = process.cwd();

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const linearize = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatioOnWhite(hex: string): number {
  const l = relativeLuminance(hex);
  return (1.0 + 0.05) / (l + 0.05);
}

describe("KnowledgeGraphPanel, StudentProgressPanel & TextbookLibraryPanel Fixes", () => {
  it("meets WCAG 2.1 AA (>= 4.5:1) contrast ratio on white text for all mastery badges", () => {
    for (const [band, hex] of Object.entries(KNOWLEDGE_GRAPH_BADGE_COLORS)) {
      const ratio = contrastRatioOnWhite(hex);
      expect(ratio, `${band} (${hex}) contrast ratio should be >= 4.5:1`).toBeGreaterThanOrEqual(
        4.5,
      );
    }
    expect(KNOWLEDGE_GRAPH_BADGE_COLORS.weak).not.toBe("#d97706");
  });

  it("preserves nodeId, textbookId, and chapterId in deriveWeakKnowledgePointsTop3", () => {
    const mastery: StudentKnowledgeMasterySummary = {
      totalNodes: 4,
      masteredCount: 1,
      developingCount: 1,
      weakCount: 2,
      averagePKnow: 0.45,
      nodes: [
        {
          nodeId: "kn_g8_math_01",
          subjectCode: "math",
          subjectZh: "数学",
          subjectEn: "Math",
          nameZh: "分式方程与增根检验",
          nameEn: "Fractional Equations",
          pKnow: 0.25,
          masteryBand: "weak",
          status: "in_progress",
          attempts: 4,
          correctCount: 1,
          textbookId: "tb_pep_g8_math_1",
          chapterId: "ch_g8_m1_15_3",
        },
        {
          nodeId: "kn_g8_math_02",
          subjectCode: "math",
          subjectZh: "数学",
          subjectEn: "Math",
          nameZh: "一次函数斜率与象限判断",
          nameEn: "Linear Function Slope",
          pKnow: 0.38,
          masteryBand: "weak",
          status: "in_progress",
          attempts: 3,
          correctCount: 1,
        },
        {
          nodeId: "kn_g8_phys_01",
          subjectCode: "physics",
          subjectZh: "物理",
          subjectEn: "Physics",
          nameZh: "凸透镜成像规律",
          nameEn: "Convex Lens Imaging",
          pKnow: 0.65,
          masteryBand: "developing",
          status: "in_progress",
          attempts: 2,
          correctCount: 1,
          textbookId: "tb_pep_g8_phys_1",
          chapterId: null,
        },
        {
          nodeId: "kn_g8_math_03",
          subjectCode: "math",
          subjectZh: "数学",
          subjectEn: "Math",
          nameZh: "二元一次方程组应用",
          nameEn: "Systems of Linear Equations",
          pKnow: 0.91,
          masteryBand: "mastered",
          status: "mastered",
          attempts: 5,
          correctCount: 5,
        },
      ],
      subjects: [],
    };

    const top3 = deriveWeakKnowledgePointsTop3(mastery, []);
    expect(top3).toHaveLength(3);
    expect(top3[0]).toMatchObject({
      id: "kn_g8_math_01",
      nodeId: "kn_g8_math_01",
      subjectCode: "math",
      textbookId: "tb_pep_g8_math_1",
      chapterId: "ch_g8_m1_15_3",
      masteryPercent: 25,
    });
    expect(top3[1]).toMatchObject({
      id: "kn_g8_math_02",
      nodeId: "kn_g8_math_02",
      textbookId: null,
      chapterId: null,
      masteryPercent: 38,
    });
    expect(top3[2]).toMatchObject({
      id: "kn_g8_phys_01",
      nodeId: "kn_g8_phys_01",
      textbookId: "tb_pep_g8_phys_1",
      chapterId: null,
      masteryPercent: 65,
    });
  });

  it("enforces subject filter bar, collapsible Top-5 weak prerequisites, and aria-expanded in KnowledgeGraphPanel", () => {
    const src = readFileSync(
      resolve(ROOT, "src/client/components/student/KnowledgeGraphPanel.tsx"),
      "utf8",
    );
    expect(src).toContain('data-testid="kg-subject-filter-bar"');
    expect(src).toContain("WEAK_PREREQ_PREVIEW_LIMIT = 5");
    expect(src).toContain("aria-expanded={showAllWeakPrereqs}");
    expect(src).toContain("aria-pressed={active}");
    expect(src).toContain("展开全部（共 ${weakPrerequisites.length} 项）");
    expect(src).not.toContain("#d97706");
  });

  it("wires targeted weak-point practice & chapter deep-link between StudentProgressPanel and StudentWorkspace", () => {
    const progressSrc = readFileSync(
      resolve(ROOT, "src/client/components/student/StudentProgressPanel.tsx"),
      "utf8",
    );
    const workspaceSrc = readFileSync(
      resolve(ROOT, "src/client/views/StudentWorkspace.tsx"),
      "utf8",
    );
    expect(progressSrc).toContain("textbookId: item.textbookId ?? null");
    expect(progressSrc).toContain("chapterId: item.chapterId ?? null");
    expect(progressSrc).toContain("setTargetPracticeNodeId(item.nodeId)");
    expect(workspaceSrc).toContain("onPracticeWeakPoint={(item) =>");
  });

  it("synchronizes TextbookLibraryPanel detail state with filteredWorkbenchItems and provides reset button", () => {
    const tbSrc = readFileSync(
      resolve(ROOT, "src/client/components/textbooks/TextbookLibraryPanel.tsx"),
      "utf8",
    );
    expect(tbSrc).toContain('data-testid="textbook-detail-filter-empty"');
    expect(tbSrc).toContain('data-testid="textbook-detail-reset-filters"');
    expect(tbSrc).toContain("setSelectedTextbookId(filteredWorkbenchItems[0].textbook.id)");
  });
});
