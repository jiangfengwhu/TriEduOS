import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { KnowledgeGraphNode } from "../src/shared/types";
import { partitionWeakKnowledgeNodes } from "../src/client/features/student/StudentKnowledgeGraphView";
import {
  getFsrsRatingButtons,
  getMistakeDueSealText,
  getMistakeMasteryStampText,
} from "../src/client/features/student/StudentMistakesView";
import { getTextbookSemesterStampText } from "../src/client/features/student/StudentTextbooksView";

function readClientFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, "../src/client", relPath), "utf8");
}

function makeKnowledgeNode(overrides: Partial<KnowledgeGraphNode>): KnowledgeGraphNode {
  return {
    id: overrides.id ?? "kp-default",
    subjectCode: overrides.subjectCode ?? "math",
    subjectZh: overrides.subjectZh ?? "数学",
    subjectEn: overrides.subjectEn ?? "Math",
    nameZh: overrides.nameZh ?? "二次函数",
    nameEn: overrides.nameEn ?? "Quadratic Functions",
    stage: overrides.stage ?? "middle",
    gradeLevel: overrides.gradeLevel ?? 9,
    difficulty: overrides.difficulty ?? "medium",
    description: overrides.description ?? "",
    pKnow: overrides.pKnow ?? 0.35,
    attempts: overrides.attempts ?? 0,
    correctCount: overrides.correctCount ?? 0,
    mistakeCount: overrides.mistakeCount ?? 0,
    masteryBand: overrides.masteryBand ?? "weak",
  };
}

describe("第 7 轮学生端错题与学情 / 教材阅读台 UX 修复回归测试", () => {
  describe("1. 知识掌握优先突破区排序与未练习折叠分组（P0）", () => {
    it("按 mistakeCount desc → attempts desc → pKnow asc 排序，并将 0 练习 0 错题收归 unpracticedWeak", () => {
      const nodes: KnowledgeGraphNode[] = [
        makeKnowledgeNode({
          id: "art-1",
          subjectCode: "art",
          subjectZh: "美术",
          nameZh: "色彩基础构成",
          pKnow: 0.2,
          attempts: 0,
          mistakeCount: 0,
        }),
        makeKnowledgeNode({
          id: "drama-1",
          subjectCode: "drama",
          subjectZh: "艺术·戏剧",
          nameZh: "舞台调度",
          pKnow: 0.15,
          attempts: 0,
          mistakeCount: 0,
        }),
        makeKnowledgeNode({
          id: "math-low-practice",
          subjectCode: "math",
          subjectZh: "数学",
          nameZh: "相似三角形判定",
          pKnow: 0.42,
          attempts: 2,
          mistakeCount: 1,
        }),
        makeKnowledgeNode({
          id: "math-high-mistake",
          subjectCode: "math",
          subjectZh: "数学",
          nameZh: "二次函数顶点式",
          pKnow: 0.54,
          attempts: 3,
          mistakeCount: 4,
        }),
        makeKnowledgeNode({
          id: "physics-same-mistake-more-attempts",
          subjectCode: "physics",
          subjectZh: "物理",
          nameZh: "欧姆定律动态电路",
          pKnow: 0.48,
          attempts: 5,
          mistakeCount: 1,
        }),
        makeKnowledgeNode({
          id: "chem-practiced-no-mistake-lower-pknow",
          subjectCode: "chemistry",
          subjectZh: "化学",
          nameZh: "化学方程式配平",
          pKnow: 0.31,
          attempts: 3,
          mistakeCount: 0,
        }),
        makeKnowledgeNode({
          id: "eng-practiced-no-mistake-higher-pknow",
          subjectCode: "english",
          subjectZh: "英语",
          nameZh: "定语从句关系词",
          pKnow: 0.49,
          attempts: 3,
          mistakeCount: 0,
        }),
      ];

      const { activeWeak, unpracticedWeak } = partitionWeakKnowledgeNodes(nodes);

      expect(activeWeak.map((n) => n.id)).toEqual([
        "math-high-mistake",
        "physics-same-mistake-more-attempts",
        "math-low-practice",
        "chem-practiced-no-mistake-lower-pknow",
        "eng-practiced-no-mistake-higher-pknow",
      ]);
      expect(unpracticedWeak.map((n) => n.id)).toEqual(["drama-1", "art-1"]);
    });

    it("StudentKnowledgeGraphView 使用默认折叠未练习分组与清晰 12px 掌握度百分比徽章，移除卡片微缩印章", () => {
      const src = readClientFile("features/student/StudentKnowledgeGraphView.tsx");
      expect(src).toContain("partitionWeakKnowledgeNodes");
      expect(src).toContain('data-testid="kg-unpracticed-weak-toggle"');
      expect(src).toContain("未开始练习（{lane.unpracticedItems.length} 个）");
      expect(src).toContain('data-testid={`kg-node-mastery-badge-${node.id}`}');
      expect(src).toContain("min-h-0 max-w-none");
      expect(src).not.toContain('seed={`kg-node-stamp-${node.id}`}');
    });
  });

  describe("2. 错题本、教材书架印章本地化与 FSRS 评分按钮文案结构（P1）", () => {
    it("错题本顶部到期印章与卡片掌握状态印章支持中英文 1:1 映射", () => {
      expect(getMistakeDueSealText(4, "zh-CN")).toBe("到期 4");
      expect(getMistakeDueSealText(4, "en")).toBe("DUE 4");
      expect(getMistakeDueSealText(0)).toBe("到期 0");

      expect(getMistakeMasteryStampText("mastered", "zh-CN")).toBe("已掌握");
      expect(getMistakeMasteryStampText("reviewing", "zh-CN")).toBe("复习中");
      expect(getMistakeMasteryStampText("unmastered", "zh-CN")).toBe("待复习");

      expect(getMistakeMasteryStampText("mastered", "en")).toBe("MASTERED");
      expect(getMistakeMasteryStampText("reviewing", "en")).toBe("REVIEW");
      expect(getMistakeMasteryStampText("unmastered", "en")).toBe("TODO");
    });

    it("教材书架学期印章支持中英文 1:1 映射", () => {
      expect(getTextbookSemesterStampText("上册", "zh-CN")).toBe("上册");
      expect(getTextbookSemesterStampText("九年级下册", "zh-CN")).toBe("下册");
      expect(getTextbookSemesterStampText("全一册", "zh-CN")).toBe("全一册");
      expect(getTextbookSemesterStampText(undefined, "zh-CN")).toBe("全一册");

      expect(getTextbookSemesterStampText("上册", "en")).toBe("TERM 1");
      expect(getTextbookSemesterStampText("下册", "en")).toBe("TERM 2");
      expect(getTextbookSemesterStampText("全一册", "en")).toBe("BOOK");
      expect(getTextbookSemesterStampText(null, "en")).toBe("BOOK");
    });

    it("FSRS 评分按钮返回清晰主标签、快捷键 1~4 与默认复习间隔，且不含冗余微缩英文印章", () => {
      const zhButtons = getFsrsRatingButtons("zh-CN");
      expect(zhButtons.map((b) => ({ rating: b.rating, shortcut: b.shortcut, label: b.label }))).toEqual([
        { rating: 1, shortcut: "1", label: "重来" },
        { rating: 2, shortcut: "2", label: "困难" },
        { rating: 3, shortcut: "3", label: "良好" },
        { rating: 4, shortcut: "4", label: "简单" },
      ]);
      expect(zhButtons.every((b) => !("stamp" in b))).toBe(true);

      const enButtons = getFsrsRatingButtons("en");
      expect(enButtons.map((b) => ({ rating: b.rating, shortcut: b.shortcut, label: b.label }))).toEqual([
        { rating: 1, shortcut: "1", label: "Again" },
        { rating: 2, shortcut: "2", label: "Hard" },
        { rating: 3, shortcut: "3", label: "Good" },
        { rating: 4, shortcut: "4", label: "Easy" },
      ]);
      expect(enButtons.every((b) => b.fallbackInterval.length > 0)).toBe(true);

      const mistakesSrc = readClientFile("features/student/StudentMistakesView.tsx");
      expect(mistakesSrc).not.toContain('seed={`rate-stamp-${meta.rating}`}');
      expect(mistakesSrc).toContain("useI18n()");
      expect(mistakesSrc).toContain("getMistakeDueSealText(dueQueue.length, locale)");
      expect(mistakesSrc).toContain("getMistakeMasteryStampText(item.masteryStatus, locale)");

      const textbooksSrc = readClientFile("features/student/StudentTextbooksView.tsx");
      expect(textbooksSrc).toContain("useI18n()");
      expect(textbooksSrc).toContain("getTextbookSemesterStampText(book.semester, locale)");
    });
  });

  describe("3. 素纸面消除穿透文字与按钮的横线/红线（P1）", () => {
    it("错题本、FSRS 翻卡、知识掌握与教材书架均使用 rules=\"none\" 素纸面", () => {
      const mistakesSrc = readClientFile("features/student/StudentMistakesView.tsx");
      const kgSrc = readClientFile("features/student/StudentKnowledgeGraphView.tsx");
      const textbooksSrc = readClientFile("features/student/StudentTextbooksView.tsx");

      expect(mistakesSrc).not.toContain('rules="ruled"');
      expect(kgSrc).not.toContain('rules="ruled"');
      expect(textbooksSrc).not.toContain('rules="ruled"');

      expect(mistakesSrc).toContain('<FlipCardFront\n                    rules="none"');
      expect(mistakesSrc).toContain('<FlipCardBack\n                    rules="none"');
      expect(mistakesSrc).toContain('stock="index-card"\n                  rules="none"\n                  seed="inline-mistake-draft"');
      expect(textbooksSrc).toContain('<IndexCard key={book.id} seed={`book-card-${book.id}`} rules="none" hole>');
    });
  });

  describe("4. 教材书名完整提示与正文空解析提示条一键 OCR 补识（P1）", () => {
    it("书架卡片支持 title 悬浮与 2 行显示，阅读器顶部书名带 title，空解析提示条内嵌立即 OCR 补识按钮", () => {
      const textbooksSrc = readClientFile("features/student/StudentTextbooksView.tsx");
      expect(textbooksSrc).toContain('title={book.titleZh}');
      expect(textbooksSrc).toContain("line-clamp-2 whitespace-normal");
      expect(textbooksSrc).toContain('title={activeBook.titleZh}');
      expect(textbooksSrc).toContain('data-testid="textbook-inline-ocr-btn"');
      expect(textbooksSrc).toContain("立即 OCR 补识");
    });
  });

  describe("5. 新增错题卡自动聚焦与 Escape 快捷收起（P1）", () => {
    it("内联新增错题草稿卡支持自动聚焦核心输入框与 Escape 快捷收起（含 isComposing 防护）", () => {
      const mistakesSrc = readClientFile("features/student/StudentMistakesView.tsx");
      expect(mistakesSrc).toContain("inlineDraftQuestionRef");
      expect(mistakesSrc).toContain("focusEl.focus({ preventScroll: true })");
      expect(mistakesSrc).toContain('if (e.key !== "Escape") return;');
      expect(mistakesSrc).toContain("if (e.isComposing) return;");
      expect(mistakesSrc).toContain("closeInlineDraft();");
    });
  });
});
