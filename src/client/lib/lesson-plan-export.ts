import type {
  LessonPlanExercise,
  LessonPlanFlowStep,
  LessonPlanItem,
  LessonPlanLayeredData,
  LessonPlanPacingStatus,
} from "../../shared/types";
import { stripRichDocMarker } from "./lesson-plan-document";

export interface LessonPlanExportSource {
  topic: string;
  subject: string;
  gradeLevel?: number;
  className?: string;
  durationMinutes?: number;
  scheduledDate?: string | null;
  pacingWeek?: number | null;
  pacingStatus?: LessonPlanPacingStatus | string;
  teacherName?: string;
  objectives: string[];
  keyPoints: string[];
  difficultPoints: string[];
  teachingFlow: LessonPlanFlowStep[];
  differentiatedExercises: LessonPlanExercise[];
  layeredPlan?: LessonPlanLayeredData | null;
  notes: string;
}

const FONT_ZH_PRIMARY = "Microsoft YaHei";

const PACING_STATUS_LABEL: Record<string, string> = {
  planned: "未开始",
  ready: "已备课",
  taught: "已授课",
};

const EXERCISE_LEVEL_LABEL: Record<string, string> = {
  foundation: "基础层",
  standard: "进阶层",
  challenge: "挑战层",
};

/**
 * 清理 Markdown 语法符号与常见 LaTeX 数学片段，输出适合 Word / PPT 直接展示的可读纯文本。
 */
export function cleanTextForOffice(raw: string): string {
  if (!raw) return "";
  let text = stripRichDocMarker(raw).replace(/\r\n/g, "\n");

  // 常见 LaTeX 表达式转可读符号
  text = text
    .replace(/\$\$([\s\S]*?)\$\$/g, "$1")
    .replace(/\$([^$\n]+)\$/g, "$1")
    .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)")
    .replace(/\\sqrt\{([^{}]+)\}/g, "√($1)")
    .replace(/\\times/g, "×")
    .replace(/\\div/g, "÷")
    .replace(/\\pm/g, "±")
    .replace(/\\leq|\\le/g, "≤")
    .replace(/\\geq|\\ge/g, "≥")
    .replace(/\\neq|\\ne/g, "≠")
    .replace(/\\approx/g, "≈")
    .replace(/\\infty/g, "∞")
    .replace(/\\cdot/g, "·")
    .replace(/\\rightarrow|\\to/g, "→")
    .replace(/\\Rightarrow/g, "⇒")
    .replace(/\\pi/g, "π")
    .replace(/\\alpha/g, "α")
    .replace(/\\beta/g, "β")
    .replace(/\\theta/g, "θ")
    .replace(/\\Delta/g, "Δ")
    .replace(/\\left|\\right/g, "")
    .replace(/\^\{([^{}]+)\}/g, "^$1")
    .replace(/_\{([^{}]+)\}/g, "_$1");

  // 剥离 HTML 简易标签
  text = text.replace(/<\/?(?:u|b|i|strong|em|br|p|span|div)[^>]*>/gi, "");

  // 清理 Markdown 块级与行内语法
  text = text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, "• ")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\*\*\*([^*]+)\*\*\*/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1$2")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1");

  return text
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function formatGradeLabel(gradeLevel?: number): string {
  if (!gradeLevel || gradeLevel < 1 || gradeLevel > 12) return "";
  const map: Record<number, string> = {
    1: "一年级",
    2: "二年级",
    3: "三年级",
    4: "四年级",
    5: "五年级",
    6: "六年级",
    7: "七年级（初一）",
    8: "八年级（初二）",
    9: "九年级（初三）",
    10: "高一",
    11: "高二",
    12: "高三",
  };
  return map[gradeLevel] ?? `${gradeLevel}年级`;
}

export function sanitizeExportFilename(topic: string, ext: "docx" | "pptx"): string {
  const safe = (topic || "活页教案")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return `${safe || "活页教案"}.${ext}`;
}

export function splitTextIntoSlideChunks(text: string, maxChars = 360): string[] {
  const clean = cleanTextForOffice(text);
  if (!clean) return [];
  const paragraphs = clean
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = "";
  for (const para of paragraphs) {
    if (!current) {
      if (para.length <= maxChars) {
        current = para;
      } else {
        for (let i = 0; i < para.length; i += maxChars) {
          chunks.push(para.slice(i, i + maxChars));
        }
      }
      continue;
    }
    if (current.length + 1 + para.length <= maxChars) {
      current = `${current}\n${para}`;
    } else {
      chunks.push(current);
      if (para.length <= maxChars) {
        current = para;
      } else {
        for (let i = 0; i < para.length; i += maxChars) {
          chunks.push(para.slice(i, i + maxChars));
        }
        current = "";
      }
    }
  }
  if (current) {
    chunks.push(current);
  }
  return chunks;
}

export function lessonPlanItemToExportSource(
  plan: LessonPlanItem,
  className?: string,
): LessonPlanExportSource {
  return {
    topic: plan.topic || "未命名教案",
    subject: plan.subject || "学科",
    gradeLevel: plan.gradeLevel,
    className: className || "",
    durationMinutes: plan.durationMinutes || 45,
    scheduledDate: plan.scheduledDate ?? null,
    pacingWeek: plan.pacingWeek ?? null,
    pacingStatus: plan.pacingStatus ?? "planned",
    teacherName: plan.teacherName || "",
    objectives: plan.objectives ?? [],
    keyPoints: plan.keyPoints ?? [],
    difficultPoints: plan.difficultPoints ?? [],
    teachingFlow: plan.teachingFlow ?? [],
    differentiatedExercises: plan.differentiatedExercises ?? [],
    layeredPlan: plan.layeredPlan ?? null,
    notes: plan.notes ?? "",
  };
}

/**
 * 动态加载 `docx` 生成标准排版 Word (.docx) 教案。
 */
export async function exportLessonPlanToDocx(source: LessonPlanExportSource): Promise<Blob> {
  const docx = await import("docx");
  const {
    AlignmentType,
    BorderStyle,
    Document,
    HeadingLevel,
    Packer,
    Paragraph,
    ShadingType,
    Table,
    TableCell,
    TableRow,
    TextRun,
    WidthType,
  } = docx;

  const topic = cleanTextForOffice(source.topic) || "未命名教案";
  const subject = cleanTextForOffice(source.subject) || "未指定学科";
  const gradeLabel = formatGradeLabel(source.gradeLevel) || "未指定年级";
  const durationLabel = `${source.durationMinutes || 45} 分钟`;
  const scheduledLabel = source.scheduledDate
    ? `${source.scheduledDate}${source.pacingWeek ? `（第 ${source.pacingWeek} 周）` : ""}`
    : source.pacingWeek
      ? `第 ${source.pacingWeek} 周`
      : "待排期";
  const statusLabel = PACING_STATUS_LABEL[source.pacingStatus ?? "planned"] ?? "未开始";

  const makeRun = (
    text: string,
    opts?: { bold?: boolean; size?: number; color?: string; italics?: boolean },
  ) =>
    new TextRun({
      text,
      bold: opts?.bold,
      italics: opts?.italics,
      size: opts?.size ?? 22,
      color: opts?.color ?? "1F2937",
      font: {
        name: FONT_ZH_PRIMARY,
        eastAsia: FONT_ZH_PRIMARY,
      },
    });

  const makeHeading = (text: string) =>
    new Paragraph({
      heading: HeadingLevel.HEADING_2,
      spacing: { before: 240, after: 120 },
      children: [makeRun(text, { bold: true, size: 26, color: "1E3A5F" })],
    });

  const makeBodyParagraph = (text: string, opts?: { indent?: number; boldPrefix?: string }) => {
    const runs = [];
    if (opts?.boldPrefix) {
      runs.push(makeRun(opts.boldPrefix, { bold: true, size: 22 }));
    }
    runs.push(makeRun(text, { size: 22 }));
    return new Paragraph({
      spacing: { before: 60, after: 80, line: 320 },
      indent: opts?.indent ? { left: opts.indent } : undefined,
      children: runs,
    });
  };

  const cellBorder = {
    style: BorderStyle.SINGLE,
    size: 4,
    color: "CBD5E1",
  };
  const tableBorders = {
    top: cellBorder,
    bottom: cellBorder,
    left: cellBorder,
    right: cellBorder,
    insideHorizontal: cellBorder,
    insideVertical: cellBorder,
  };

  const makeMetaCell = (label: string, value: string, isHeader = false) =>
    new TableCell({
      shading: isHeader ? { fill: "F1F5F9", type: ShadingType.CLEAR } : undefined,
      margins: { top: 80, bottom: 80, left: 120, right: 120 },
      children: [
        new Paragraph({
          children: isHeader
            ? [makeRun(label, { bold: true, size: 20, color: "334155" })]
            : [makeRun(value, { size: 20 })],
        }),
      ],
    });

  const metaTable = new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: tableBorders,
    rows: [
      new TableRow({
        children: [
          makeMetaCell("学科", "", true),
          makeMetaCell("", subject),
          makeMetaCell("年级 / 班级", "", true),
          makeMetaCell("", source.className ? `${gradeLabel} · ${source.className}` : gradeLabel),
        ],
      }),
      new TableRow({
        children: [
          makeMetaCell("课时时长", "", true),
          makeMetaCell("", durationLabel),
          makeMetaCell("计划授课", "", true),
          makeMetaCell("", `${scheduledLabel}（${statusLabel}）`),
        ],
      }),
      ...(source.teacherName
        ? [
            new TableRow({
              children: [
                makeMetaCell("执教教师", "", true),
                makeMetaCell("", source.teacherName),
                makeMetaCell("教案来源", "", true),
                makeMetaCell("", "三元教育活页备课室"),
              ],
            }),
          ]
        : []),
    ],
  });

  const children: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 120 },
      children: [makeRun(topic, { bold: true, size: 36, color: "111827" })],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 200 },
      children: [makeRun(`${subject}教学设计方案`, { size: 22, color: "6B7280" })],
    }),
    metaTable,
  ];

  // 一、教学目标
  const objectives = source.objectives.map(cleanTextForOffice).filter(Boolean);
  children.push(makeHeading("一、教学目标"));
  if (objectives.length > 0) {
    objectives.forEach((obj, idx) => {
      children.push(makeBodyParagraph(`${idx + 1}. ${obj}`, { indent: 200 }));
    });
  } else {
    children.push(makeBodyParagraph("（待补充本课核心教学目标）", { indent: 200 }));
  }

  // 二、教学重难点
  const keyPoints = source.keyPoints.map(cleanTextForOffice).filter(Boolean);
  const difficultPoints = source.difficultPoints.map(cleanTextForOffice).filter(Boolean);
  children.push(makeHeading("二、教学重难点"));
  if (keyPoints.length > 0) {
    children.push(makeBodyParagraph(keyPoints.join("；"), { boldPrefix: "• 教学重点：", indent: 200 }));
  }
  if (difficultPoints.length > 0) {
    children.push(
      makeBodyParagraph(difficultPoints.join("；"), { boldPrefix: "• 教学难点：", indent: 200 }),
    );
  }
  if (keyPoints.length === 0 && difficultPoints.length === 0) {
    children.push(makeBodyParagraph("（待补充本课重点与难点）", { indent: 200 }));
  }

  // 三、教学流程
  children.push(makeHeading("三、教学流程"));
  const validFlow = source.teachingFlow.filter((s) => s.phase?.trim() || s.activity?.trim());
  if (validFlow.length > 0) {
    const flowRows = [
      new TableRow({
        tableHeader: true,
        children: [
          makeMetaCell("教学环节", "", true),
          makeMetaCell("时长", "", true),
          makeMetaCell("教学活动与板书要点", "", true),
        ],
      }),
      ...validFlow.map(
        (step, idx) =>
          new TableRow({
            children: [
              new TableCell({
                width: { size: 20, type: WidthType.PERCENTAGE },
                margins: { top: 80, bottom: 80, left: 100, right: 100 },
                children: [
                  new Paragraph({
                    children: [
                      makeRun(cleanTextForOffice(step.phase || `环节 ${idx + 1}`), {
                        bold: true,
                        size: 20,
                      }),
                    ],
                  }),
                ],
              }),
              new TableCell({
                width: { size: 14, type: WidthType.PERCENTAGE },
                margins: { top: 80, bottom: 80, left: 100, right: 100 },
                children: [
                  new Paragraph({
                    children: [makeRun(`${step.durationMinutes || 10} 分钟`, { size: 20 })],
                  }),
                ],
              }),
              new TableCell({
                width: { size: 66, type: WidthType.PERCENTAGE },
                margins: { top: 80, bottom: 80, left: 100, right: 100 },
                children: cleanTextForOffice(step.activity || "")
                  .split("\n")
                  .filter(Boolean)
                  .map(
                    (line) =>
                      new Paragraph({
                        spacing: { before: 40, after: 40, line: 280 },
                        children: [makeRun(line, { size: 20 })],
                      }),
                  ),
              }),
            ],
          }),
      ),
    ];
    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: tableBorders,
        rows: flowRows,
      }),
    );
  } else if (source.notes.trim()) {
    for (const line of cleanTextForOffice(source.notes).split("\n").filter(Boolean)) {
      children.push(makeBodyParagraph(line, { indent: 200 }));
    }
  } else {
    children.push(makeBodyParagraph("（待补充课堂教学流程）", { indent: 200 }));
  }

  // 四、分层教学设计
  const layeredTiers: Array<{ label: string; text: string }> = [];
  if (source.layeredPlan?.basic?.teachingFlowNotes?.trim()) {
    layeredTiers.push({
      label: "基础层",
      text: cleanTextForOffice(source.layeredPlan.basic.teachingFlowNotes),
    });
  }
  if (source.layeredPlan?.standard?.teachingFlowNotes?.trim()) {
    layeredTiers.push({
      label: "进阶层",
      text: cleanTextForOffice(source.layeredPlan.standard.teachingFlowNotes),
    });
  }
  if (source.layeredPlan?.challenge?.teachingFlowNotes?.trim()) {
    layeredTiers.push({
      label: "挑战层",
      text: cleanTextForOffice(source.layeredPlan.challenge.teachingFlowNotes),
    });
  }

  if (layeredTiers.length > 0) {
    children.push(makeHeading("四、分层教学设计"));
    for (const tier of layeredTiers) {
      children.push(makeBodyParagraph(tier.text, { boldPrefix: `【${tier.label}】`, indent: 200 }));
    }
  }

  // 五、随堂与分层练习
  const exercises = source.differentiatedExercises.filter((ex) => ex.prompt?.trim());
  if (exercises.length > 0) {
    children.push(makeHeading("五、随堂与分层练习"));
    exercises.forEach((ex, idx) => {
      const lvl = EXERCISE_LEVEL_LABEL[ex.level] ?? "标准";
      const prompt = cleanTextForOffice(ex.prompt);
      const hint = ex.hint ? `（提示：${cleanTextForOffice(ex.hint)}）` : "";
      children.push(
        makeBodyParagraph(`${prompt}${hint}`, {
          boldPrefix: `${idx + 1}. [${lvl}] `,
          indent: 200,
        }),
      );
    });
  }

  // 六、教学反思与备注
  const cleanNotes = cleanTextForOffice(source.notes);
  if (cleanNotes && validFlow.length > 0) {
    children.push(makeHeading("六、教学反思与备注"));
    for (const line of cleanNotes.split("\n").filter(Boolean)) {
      children.push(makeBodyParagraph(line, { indent: 200 }));
    }
  }

  const doc = new Document({
    creator: source.teacherName || "TriEduOS 活页备课室",
    title: topic,
    description: `${subject} · ${gradeLabel} 教案`,
    sections: [
      {
        properties: {},
        children,
      },
    ],
  });

  return Packer.toBlob(doc);
}

/**
 * 动态加载 `pptxgenjs` 生成课堂演示用 PPT (.pptx) 课件大纲。
 */
export async function exportLessonPlanToPptx(source: LessonPlanExportSource): Promise<Blob> {
  const pptxMod = await import("pptxgenjs");
  const PptxGenJS = (pptxMod.default ?? pptxMod) as unknown as new () => {
    layout: string;
    author: string;
    title: string;
    subject: string;
    addSlide: () => {
      background: { color: string };
      addShape: (shape: string, opts: Record<string, unknown>) => void;
      addText: (text: string | Array<Record<string, unknown>>, opts: Record<string, unknown>) => void;
    };
    write: (opts: { outputType: "blob" }) => Promise<Blob>;
  };

  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.author = source.teacherName || "TriEduOS 活页备课室";
  pptx.title = cleanTextForOffice(source.topic) || "课堂课件大纲";
  pptx.subject = cleanTextForOffice(source.subject) || "教学课件";

  const BG_PAPER = "F8F7F4";
  const NAVY = "1E3A5F";
  const INK = "1F2937";
  const MUTED = "6B7280";
  const ACCENT_BG = "EEF2F7";
  const RULE = "CBD5E1";

  const topic = cleanTextForOffice(source.topic) || "未命名课题";
  const subject = cleanTextForOffice(source.subject) || "学科";
  const gradeLabel = formatGradeLabel(source.gradeLevel);
  const durationLabel = `${source.durationMinutes || 45} 分钟`;
  const metaLine = [
    subject,
    gradeLabel,
    source.className,
    durationLabel,
    source.scheduledDate ? `计划日期 ${source.scheduledDate}` : "",
  ]
    .filter(Boolean)
    .join("  ·  ");

  const addHeader = (
    slide: ReturnType<typeof pptx.addSlide>,
    title: string,
    subtitle?: string,
  ) => {
    slide.background = { color: BG_PAPER };
    slide.addShape("rect", {
      x: 0,
      y: 0,
      w: 13.33,
      h: 0.14,
      fill: { color: NAVY },
    });
    slide.addText(title, {
      x: 0.65,
      y: 0.42,
      w: 12.0,
      h: 0.55,
      fontFace: FONT_ZH_PRIMARY,
      fontSize: 24,
      bold: true,
      color: NAVY,
    });
    if (subtitle) {
      slide.addText(subtitle, {
        x: 0.65,
        y: 0.96,
        w: 12.0,
        h: 0.32,
        fontFace: FONT_ZH_PRIMARY,
        fontSize: 12,
        color: MUTED,
      });
    }
    slide.addShape("line", {
      x: 0.65,
      y: 1.32,
      w: 12.03,
      h: 0,
      line: { color: RULE, width: 1 },
    });
  };

  const addFooter = (slide: ReturnType<typeof pptx.addSlide>, pageLabel: string) => {
    slide.addText(`${topic}  |  ${subject}`, {
      x: 0.65,
      y: 7.02,
      w: 9.5,
      h: 0.3,
      fontFace: FONT_ZH_PRIMARY,
      fontSize: 10,
      color: MUTED,
    });
    slide.addText(pageLabel, {
      x: 10.6,
      y: 7.02,
      w: 2.08,
      h: 0.3,
      align: "right",
      fontFace: FONT_ZH_PRIMARY,
      fontSize: 10,
      color: MUTED,
    });
  };

  // 第 1 页：封面页
  const cover = pptx.addSlide();
  cover.background = { color: BG_PAPER };
  cover.addShape("rect", { x: 0, y: 0, w: 0.35, h: 7.5, fill: { color: NAVY } });
  cover.addText("课堂教学课件大纲", {
    x: 1.1,
    y: 1.55,
    w: 10.8,
    h: 0.45,
    fontFace: FONT_ZH_PRIMARY,
    fontSize: 16,
    bold: true,
    color: NAVY,
  });
  cover.addText(topic, {
    x: 1.1,
    y: 2.15,
    w: 11.2,
    h: 1.6,
    fontFace: FONT_ZH_PRIMARY,
    fontSize: 36,
    bold: true,
    color: INK,
    valign: "top",
  });
  cover.addShape("line", {
    x: 1.1,
    y: 4.15,
    w: 4.2,
    h: 0,
    line: { color: NAVY, width: 2 },
  });
  cover.addText(metaLine, {
    x: 1.1,
    y: 4.45,
    w: 11.2,
    h: 0.5,
    fontFace: FONT_ZH_PRIMARY,
    fontSize: 15,
    color: MUTED,
  });
  if (source.teacherName) {
    cover.addText(`主讲教师：${source.teacherName}`, {
      x: 1.1,
      y: 5.05,
      w: 11.2,
      h: 0.4,
      fontFace: FONT_ZH_PRIMARY,
      fontSize: 14,
      color: INK,
    });
  }

  let pageNum = 2;

  // 第 2 页：学习目标与重难点
  const objSlide = pptx.addSlide();
  addHeader(objSlide, "学习目标与教学重难点", metaLine);
  const objectives = source.objectives.map(cleanTextForOffice).filter(Boolean);
  const keyPoints = source.keyPoints.map(cleanTextForOffice).filter(Boolean);
  const difficultPoints = source.difficultPoints.map(cleanTextForOffice).filter(Boolean);

  objSlide.addShape("roundRect", {
    x: 0.65,
    y: 1.6,
    w: 5.8,
    h: 5.1,
    fill: { color: "FFFFFF" },
    line: { color: RULE, width: 1 },
  });
  objSlide.addText("一、学习目标", {
    x: 0.9,
    y: 1.82,
    w: 5.3,
    h: 0.4,
    fontFace: FONT_ZH_PRIMARY,
    fontSize: 17,
    bold: true,
    color: NAVY,
  });
  objSlide.addText(
    objectives.length > 0
      ? objectives.map((o, i) => `${i + 1}. ${o}`).join("\n\n")
      : "结合本课核心概念完成探究与应用。",
    {
      x: 0.9,
      y: 2.35,
      w: 5.3,
      h: 4.1,
      fontFace: FONT_ZH_PRIMARY,
      fontSize: 14,
      color: INK,
      valign: "top",
    },
  );

  objSlide.addShape("roundRect", {
    x: 6.85,
    y: 1.6,
    w: 5.83,
    h: 5.1,
    fill: { color: ACCENT_BG },
    line: { color: RULE, width: 1 },
  });
  objSlide.addText("二、教学重点与难点", {
    x: 7.1,
    y: 1.82,
    w: 5.3,
    h: 0.4,
    fontFace: FONT_ZH_PRIMARY,
    fontSize: 17,
    bold: true,
    color: NAVY,
  });
  const kdLines: string[] = [];
  if (keyPoints.length > 0) {
    kdLines.push(`【教学重点】\n${keyPoints.map((k) => `• ${k}`).join("\n")}`);
  }
  if (difficultPoints.length > 0) {
    kdLines.push(`【教学难点】\n${difficultPoints.map((d) => `• ${d}`).join("\n")}`);
  }
  objSlide.addText(kdLines.length > 0 ? kdLines.join("\n\n") : "结合学情错题突破本课核心重难点。", {
    x: 7.1,
    y: 2.35,
    w: 5.3,
    h: 4.1,
    fontFace: FONT_ZH_PRIMARY,
    fontSize: 14,
    color: INK,
    valign: "top",
  });
  addFooter(objSlide, `P${pageNum++}`);

  // 第 3+ 页：教学流程（每个环节独立成页，超长文本自动分页）
  const flowSteps =
    source.teachingFlow.filter((s) => s.phase?.trim() || s.activity?.trim()).length > 0
      ? source.teachingFlow.filter((s) => s.phase?.trim() || s.activity?.trim())
      : source.notes.trim()
        ? [{ phase: "主课堂教学推进", durationMinutes: source.durationMinutes || 45, activity: source.notes }]
        : [];

  flowSteps.forEach((step, idx) => {
    const phaseTitle = cleanTextForOffice(step.phase || `教学环节 ${idx + 1}`);
    const chunks = splitTextIntoSlideChunks(step.activity || "", 360);
    const pages = chunks.length > 0 ? chunks : ["（待补充本环节课堂活动与板书设计）"];
    pages.forEach((chunk, chunkIdx) => {
      const slide = pptx.addSlide();
      const suffix = pages.length > 1 ? `（${chunkIdx + 1}/${pages.length}）` : "";
      addHeader(
        slide,
        `教学环节 ${idx + 1}：${phaseTitle}${suffix}`,
        `建议时长：${step.durationMinutes || 10} 分钟`,
      );
      slide.addShape("roundRect", {
        x: 0.65,
        y: 1.6,
        w: 12.03,
        h: 5.1,
        fill: { color: "FFFFFF" },
        line: { color: RULE, width: 1 },
      });
      slide.addText(chunk, {
        x: 0.95,
        y: 1.9,
        w: 11.4,
        h: 4.5,
        fontFace: FONT_ZH_PRIMARY,
        fontSize: 16,
        color: INK,
        valign: "top",
        paraSpaceAfter: 10,
      });
      addFooter(slide, `P${pageNum++}`);
    });
  });

  // 分层练习页
  const tierCards: Array<{ title: string; body: string }> = [];
  const basicBody =
    cleanTextForOffice(source.layeredPlan?.basic?.teachingFlowNotes || "") ||
    cleanTextForOffice(
      source.differentiatedExercises.find((e) => e.level === "foundation")?.prompt || "",
    );
  const standardBody =
    cleanTextForOffice(source.layeredPlan?.standard?.teachingFlowNotes || "") ||
    cleanTextForOffice(
      source.differentiatedExercises.find((e) => e.level === "standard")?.prompt || "",
    );
  const challengeBody =
    cleanTextForOffice(source.layeredPlan?.challenge?.teachingFlowNotes || "") ||
    cleanTextForOffice(
      source.differentiatedExercises.find((e) => e.level === "challenge")?.prompt || "",
    );
  if (basicBody) tierCards.push({ title: "基础层 · 夯实概念", body: basicBody.slice(0, 260) });
  if (standardBody) tierCards.push({ title: "进阶层 · 变式迁移", body: standardBody.slice(0, 260) });
  if (challengeBody) tierCards.push({ title: "挑战层 · 拓展探究", body: challengeBody.slice(0, 260) });

  if (tierCards.length > 0) {
    const tierSlide = pptx.addSlide();
    addHeader(tierSlide, "分层任务与随堂练习", "面向不同学情层次的差异化课堂任务");
    const cardW = tierCards.length === 1 ? 12.0 : tierCards.length === 2 ? 5.85 : 3.82;
    const gap = 0.28;
    tierCards.forEach((card, i) => {
      const x = 0.65 + i * (cardW + gap);
      tierSlide.addShape("roundRect", {
        x,
        y: 1.6,
        w: cardW,
        h: 5.1,
        fill: { color: i === 1 ? ACCENT_BG : "FFFFFF" },
        line: { color: RULE, width: 1 },
      });
      tierSlide.addText(card.title, {
        x: x + 0.22,
        y: 1.82,
        w: cardW - 0.44,
        h: 0.4,
        fontFace: FONT_ZH_PRIMARY,
        fontSize: 16,
        bold: true,
        color: NAVY,
      });
      tierSlide.addText(card.body, {
        x: x + 0.22,
        y: 2.35,
        w: cardW - 0.44,
        h: 4.1,
        fontFace: FONT_ZH_PRIMARY,
        fontSize: 13,
        color: INK,
        valign: "top",
      });
    });
    addFooter(tierSlide, `P${pageNum++}`);
  }

  // 末页：课堂小结与反思
  const summarySlide = pptx.addSlide();
  addHeader(summarySlide, "课堂小结与课后延伸", "知识回顾 · 易错点提醒 · 作业布置");
  const summaryLines: string[] = [];
  if (keyPoints.length > 0) {
    summaryLines.push(`核心知识梳理：${keyPoints.join("、")}`);
  }
  if (difficultPoints.length > 0) {
    summaryLines.push(`易错点复盘：${difficultPoints.join("、")}`);
  }
  summaryLines.push("课后任务：按自身分层完成对应巩固练习，整理课堂错题与解题思路。");
  summarySlide.addShape("roundRect", {
    x: 0.65,
    y: 1.65,
    w: 12.03,
    h: 4.95,
    fill: { color: "FFFFFF" },
    line: { color: RULE, width: 1 },
  });
  summarySlide.addText(summaryLines.join("\n\n"), {
    x: 1.0,
    y: 2.05,
    w: 11.3,
    h: 4.1,
    fontFace: FONT_ZH_PRIMARY,
    fontSize: 16,
    color: INK,
    valign: "top",
  });
  addFooter(summarySlide, `P${pageNum++}`);

  return pptx.write({ outputType: "blob" });
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadLessonPlanDocx(source: LessonPlanExportSource): Promise<void> {
  const blob = await exportLessonPlanToDocx(source);
  triggerBlobDownload(blob, sanitizeExportFilename(source.topic, "docx"));
}

export async function downloadLessonPlanPptx(source: LessonPlanExportSource): Promise<void> {
  const blob = await exportLessonPlanToPptx(source);
  triggerBlobDownload(blob, sanitizeExportFilename(source.topic, "pptx"));
}
