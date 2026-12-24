import type {
  AIGradeSuggestion,
  AIMessage,
  AIProviderId,
  AssignmentQuestion,
  AssignmentRubricItem,
  GenerateAssignmentAIRequest,
  GenerateAssignmentAIResponse,
  GenerateLessonPlanRequest,
  GenerateLessonPlanResponse,
  K12Stage,
  LessonPlanExercise,
  LessonPlanFlowStep,
  Locale,
  ParentWeeklyReportMetrics,
  PracticeQuestionItem,
  TextbookContextSummary,
} from "../../shared/types";
import { emitTextInChunks, type AIProviderRegistry } from "./registry";

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return null;
  }
  try {
    const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function toStringArray(val: unknown, fallback: string[]): string[] {
  if (!Array.isArray(val)) return fallback;
  const cleaned = val
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean);
  return cleaned.length > 0 ? cleaned : fallback;
}

function stageName(stage: K12Stage, locale: Locale): string {
  if (locale === "en") {
    return stage === "elementary" ? "Elementary" : stage === "middle" ? "Middle School" : "High School";
  }
  return stage === "elementary" ? "小学" : stage === "middle" ? "初中" : "高中";
}

function buildFallbackLessonPlan(
  req: GenerateLessonPlanRequest & {
    textbookContext?: TextbookContextSummary | null;
    coursewareContext?: string;
  },
  locale: Locale,
): Omit<GenerateLessonPlanResponse["draft"], "aiProvider" | "aiModel"> {
  const duration = Math.min(240, Math.max(15, Number(req.durationMinutes) || 45));
  const warmup = Math.max(5, Math.round(duration * 0.12));
  const explore = Math.max(10, Math.round(duration * 0.35));
  const practice = Math.max(10, Math.round(duration * 0.33));
  const summary = Math.max(5, duration - warmup - explore - practice);
  const stageLabel = stageName(req.stage, locale);
  const tb = req.textbookContext ?? null;
  const tbTagEn = tb
    ? ` [${tb.regionNameEn} · ${tb.editionName} (${tb.publisher})]`
    : "";
  const tbTagZh = tb
    ? `【${tb.regionNameZh} · ${tb.editionName}（${tb.publisher}）】`
    : "";
  const tbKeyPoints = tb?.keyPoints && tb.keyPoints.length > 0 ? tb.keyPoints : null;

  if (locale === "en") {
    return {
      classId: req.classId ?? null,
      stage: req.stage,
      gradeLevel: req.gradeLevel,
      subject: req.subject.trim(),
      topic: req.topic.trim(),
      durationMinutes: duration,
      textbookId: tb?.textbookId ?? req.textbookId ?? null,
      chapterId: tb?.chapterId ?? req.chapterId ?? null,
      textbookTitle: tb ? tb.titleEn : null,
      chapterTitle: tb?.chapterTitleEn ? `${tb.chapterCode ? `${tb.chapterCode} ` : ""}${tb.chapterTitleEn}` : null,
      objectives: [
        ...(tb?.learningObjectives ? [`Aligned with ${tb.titleEn}: ${tb.learningObjectives}`] : []),
        `Understand the core concepts and principles of "${req.topic}"${tbTagEn} aligned with ${stageLabel} Grade ${req.gradeLevel} ${req.subject} standards.`,
        `Apply structured reasoning and step-by-step methods to solve representative ${req.subject} tasks.`,
        `Transfer concepts of "${req.topic}" to real-world problem scenarios and reflect on common misconceptions.`,
      ].slice(0, 3),
      keyPoints: tbKeyPoints
        ? tbKeyPoints
        : [
            `Core definition, structure, and representation of ${req.topic}`,
            `Standard problem-solving workflow and verification steps`,
          ],
      difficultPoints: [
        `Distinguishing edge cases and avoiding common conceptual traps in ${req.topic}`,
        `Synthesizing multiple concepts to tackle open-ended application prompts`,
      ],
      teachingFlow: [
        {
          phase: "Warm-up & Hook",
          durationMinutes: warmup,
          activity: `Introduce a relatable real-world scenario connected to "${req.topic}" to activate prior Grade ${req.gradeLevel} knowledge.`,
        },
        {
          phase: "Guided Discovery",
          durationMinutes: explore,
          activity: `Walk through 2 worked examples collaboratively, highlighting key patterns and checking comprehension with quick-poll questions.`,
        },
        {
          phase: "Differentiated Practice",
          durationMinutes: practice,
          activity: `Students work in tiered groups on foundation, standard, and challenge tasks while the teacher circulates for targeted feedback.`,
        },
        {
          phase: "Exit Ticket & Wrap-up",
          durationMinutes: summary,
          activity: `Summarize core takeaways on a concept map and collect a 2-minute exit ticket to inform next lesson pacing.`,
        },
      ],
      differentiatedExercises: [
        {
          level: "foundation",
          prompt: `Identify and explain the core concept of "${req.topic}" using a guided example from class.`,
          hint: "Review the key definition and follow the 2-step template from the board.",
        },
        {
          level: "standard",
          prompt: `Solve a multi-step ${req.subject} problem on "${req.topic}" and justify each intermediate step.`,
          hint: "List knowns and unknowns first, then verify your final answer.",
        },
        {
          level: "challenge",
          prompt: `Design an original real-world scenario involving "${req.topic}", create a solution rubric, and explain a potential pitfall.`,
          hint: "Connect the concept to a second topic from this unit.",
        },
      ],
      attachmentKeys: req.attachmentKeys ?? [],
      notes: req.coursewareContext
        ? [
            req.additionalContext?.trim(),
            `[Courseware Excerpt Injected] ${req.coursewareContext.slice(0, 240)}`,
          ]
            .filter(Boolean)
            .join("\n")
        : req.additionalContext?.trim() || "",
    };
  }

  return {
    classId: req.classId ?? null,
    stage: req.stage,
    gradeLevel: req.gradeLevel,
    subject: req.subject.trim(),
    topic: req.topic.trim(),
    durationMinutes: duration,
    textbookId: tb?.textbookId ?? req.textbookId ?? null,
    chapterId: tb?.chapterId ?? req.chapterId ?? null,
    textbookTitle: tb ? tb.titleZh : null,
    chapterTitle: tb?.chapterTitleZh ? `${tb.chapterCode ? `${tb.chapterCode} ` : ""}${tb.chapterTitleZh}` : null,
    objectives: [
      ...(tb?.learningObjectives ? [`紧扣${tbTagZh}课标目标：${tb.learningObjectives}`] : []),
      `理解${tbTagZh}${stageLabel}${req.gradeLevel}年级${req.subject}「${req.topic}」的核心概念与基本规律。`,
      `掌握「${req.topic}」的典型解题思路与规范表达，能够独立完成基础及变式训练。`,
      `结合生活或跨学科情境运用「${req.topic}」进行建模分析，提升核心素养与迁移能力。`,
    ].slice(0, 3),
    keyPoints: tbKeyPoints
      ? tbKeyPoints
      : [
          `「${req.topic}」的核心定义、内在逻辑与典型表示方法`,
          `标准解题步骤拆解与结果检验方法`,
        ],
    difficultPoints: [
      `在变式情境中准确识别「${req.topic}」的隐含条件与易错点`,
      `综合运用多个知识点解决开放性探究问题`,
    ],
    teachingFlow: [
      {
        phase: "情境导入",
        durationMinutes: warmup,
        activity: `结合生活实例引出「${req.topic}」，激活${req.gradeLevel}年级前置知识并提出核心驱动问题。`,
      },
      {
        phase: "探究新知",
        durationMinutes: explore,
        activity: `通过 2 道典型例题引导小组讨论与推导，板书核心要点并穿插随堂快问快答。`,
      },
      {
        phase: "分层演练",
        durationMinutes: practice,
        activity: `布置基础、进阶、拓展三层随堂任务，教师巡视指导并对共性错因进行集中点拨。`,
      },
      {
        phase: "小结与随堂检测",
        durationMinutes: summary,
        activity: `师生共同梳理思维导图，完成 2 分钟出口小测并布置分层课后巩固作业。`,
      },
    ],
    differentiatedExercises: [
      {
        level: "foundation",
        prompt: `结合课堂例题，复述「${req.topic}」的核心概念并完成 1 道基础直接应用题。`,
        hint: "对照板书公式/定义，先标出已知条件再逐步代入。",
      },
      {
        level: "standard",
        prompt: `完成 1 道包含两个步骤的「${req.topic}」综合应用题，并写出完整推导过程。`,
        hint: "注意梳理中间量的转化关系，并在最后进行合理性验算。",
      },
      {
        level: "challenge",
        prompt: `围绕「${req.topic}」自编一道生活情境拓展题，给出参考解答与易错提醒。`,
        hint: "可尝试与本单元其他核心知识点进行跨题型融合。",
      },
    ],
    attachmentKeys: req.attachmentKeys ?? [],
    notes: req.coursewareContext
      ? [
          req.additionalContext?.trim(),
          `【已注入课件讲义上下文】${req.coursewareContext.slice(0, 240)}`,
        ]
          .filter(Boolean)
          .join("\n")
      : req.additionalContext?.trim() || "",
  };
}

export async function generateStructuredLessonPlan(
  registry: AIProviderRegistry,
  req: GenerateLessonPlanRequest & {
    textbookContext?: TextbookContextSummary | null;
    coursewareContext?: string;
  },
): Promise<GenerateLessonPlanResponse> {
  const locale: Locale = req.locale === "en" ? "en" : "zh-CN";
  const duration = Math.min(240, Math.max(15, Number(req.durationMinutes) || 45));
  const fallback = buildFallbackLessonPlan(req, locale);
  const tb = req.textbookContext ?? null;

  const systemPrompt =
    locale === "en"
      ? "You are a senior K12 curriculum designer. Respond ONLY with a valid JSON object matching the exact schema requested, with no extra commentary."
      : "你是资深 K12 教研专家。请严格只输出一个合法 JSON 对象（不要包含多余说明文字），所有字段使用清晰规范的简体中文。";

  const userPrompt = [
    `Create a structured K12 lesson plan as JSON:`,
    `- Stage: ${req.stage}, Grade: ${req.gradeLevel}, Subject: ${req.subject}, Topic: ${req.topic}, Duration: ${duration} minutes.`,
    tb
      ? `- Regional Textbook: ${tb.regionNameZh} (${tb.regionNameEn}), ${tb.titleZh} [${tb.editionName}, ${tb.publisher}, ${tb.revisionYear} rev., school system: ${tb.schoolSystem}]`
      : "",
    tb?.chapterTitleZh
      ? `- Textbook Chapter: ${tb.chapterCode ?? ""} ${tb.chapterTitleZh} (${tb.chapterTitleEn ?? ""})`
      : "",
    tb?.learningObjectives ? `- Chapter Learning Objectives: ${tb.learningObjectives}` : "",
    tb?.keyPoints?.length ? `- Core Knowledge Points: ${tb.keyPoints.join(" / ")}` : "",
    tb?.chapterCurriculumStandard || tb?.curriculumStandardZh
      ? `- Curriculum Standard: ${tb.chapterCurriculumStandard || tb.curriculumStandardZh}`
      : "",
    req.additionalContext ? `- Teacher notes / context: ${req.additionalContext}` : "",
    req.coursewareContext
      ? `- Attached Courseware / Textbook Excerpts (ground objectives, examples, and exercises in these materials):\n${req.coursewareContext}`
      : "",
    `JSON schema:`,
    `{`,
    `  "objectives": ["string", "string", "string"],`,
    `  "keyPoints": ["string", "string"],`,
    `  "difficultPoints": ["string", "string"],`,
    `  "teachingFlow": [{"phase": "string", "durationMinutes": number, "activity": "string"}],`,
    `  "differentiatedExercises": [{"level": "foundation"|"standard"|"challenge", "prompt": "string", "hint": "string"}]`,
    `}`,
  ]
    .filter(Boolean)
    .join("\n");

  const aiResponse = await registry.chat({
    provider: req.provider,
    model: req.model,
    apiKey: req.apiKey,
    baseUrl: req.baseUrl,
    role: "teacher",
    locale,
    allowFallback: true,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  });

  const parsed = extractJsonObject(aiResponse.reply);
  if (!parsed) {
    return {
      draft: {
        ...fallback,
        aiProvider: aiResponse.provider,
        aiModel: aiResponse.model,
      },
      provider: aiResponse.provider,
      model: aiResponse.model,
      usedFallback: aiResponse.usedFallback,
    };
  }

  const parsedFlow: LessonPlanFlowStep[] = Array.isArray(parsed.teachingFlow)
    ? parsed.teachingFlow
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const obj = item as Record<string, unknown>;
          const phase = typeof obj.phase === "string" ? obj.phase.trim() : "";
          const activity = typeof obj.activity === "string" ? obj.activity.trim() : "";
          const mins = Math.max(1, Number(obj.durationMinutes) || 10);
          if (!phase || !activity) return null;
          return { phase, durationMinutes: mins, activity };
        })
        .filter((x): x is LessonPlanFlowStep => x !== null)
    : [];

  const parsedExercises: LessonPlanExercise[] = Array.isArray(parsed.differentiatedExercises)
    ? parsed.differentiatedExercises
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const obj = item as Record<string, unknown>;
          const rawLevel = String(obj.level || "standard");
          const level: LessonPlanExercise["level"] =
            rawLevel === "foundation" || rawLevel === "challenge" ? rawLevel : "standard";
          const prompt = typeof obj.prompt === "string" ? obj.prompt.trim() : "";
          const hint = typeof obj.hint === "string" ? obj.hint.trim() : undefined;
          if (!prompt) return null;
          return { level, prompt, ...(hint ? { hint } : {}) };
        })
        .filter((x): x is LessonPlanExercise => x !== null)
    : [];

  return {
    draft: {
      ...fallback,
      objectives: toStringArray(parsed.objectives, fallback.objectives),
      keyPoints: toStringArray(parsed.keyPoints, fallback.keyPoints),
      difficultPoints: toStringArray(parsed.difficultPoints, fallback.difficultPoints),
      teachingFlow: parsedFlow.length > 0 ? parsedFlow : fallback.teachingFlow,
      differentiatedExercises:
        parsedExercises.length > 0 ? parsedExercises : fallback.differentiatedExercises,
      aiProvider: aiResponse.provider,
      aiModel: aiResponse.model,
    },
    provider: aiResponse.provider,
    model: aiResponse.model,
    usedFallback: aiResponse.usedFallback,
  };
}

function buildFallbackAssignment(
  req: GenerateAssignmentAIRequest,
  locale: Locale,
): Omit<GenerateAssignmentAIResponse, "provider" | "model" | "usedFallback"> {
  const maxScore = Math.max(10, Number(req.maxScore) || 100);
  const count = Math.min(8, Math.max(2, Number(req.questionCount) || 3));
  const isQuiz = req.assignmentType === "quiz";
  const basePoints = Math.floor(maxScore / count);
  const remainder = maxScore - basePoints * count;

  const questions: AssignmentQuestion[] = Array.from({ length: count }, (_, idx) => {
    const pts = basePoints + (idx === count - 1 ? remainder : 0);
    if (locale === "en") {
      const types: AssignmentQuestion["type"][] = [
        "multiple-choice",
        "short-answer",
        "problem-solving",
      ];
      return {
        id: `q_${idx + 1}`,
        type: types[idx % types.length],
        points: pts,
        prompt:
          idx === 0
            ? `[Core Concept] Explain the fundamental rule of "${req.topic}" in Grade ${req.gradeLevel} ${req.subject} with one concise example.`
            : idx === count - 1
              ? `[Application] Solve a real-world ${req.subject} scenario involving "${req.topic}" and show complete justification.`
              : `[Practice ${idx}] Analyze a structured problem on "${req.topic}" and verify your result.`,
        answerKey: `Demonstrates accurate ${req.topic} reasoning, clear steps, and verified final answer.`,
      };
    }

    const types: AssignmentQuestion["type"][] = [
      "multiple-choice",
      "short-answer",
      "problem-solving",
    ];
    return {
      id: `q_${idx + 1}`,
      type: types[idx % types.length],
      points: pts,
      prompt:
        idx === 0
          ? `【基础概念】结合${req.gradeLevel}年级${req.subject}所学，简述「${req.topic}」的核心概念并举 1 个例子。`
          : idx === count - 1
            ? `【综合应用】结合实际情境完成「${req.topic}」综合解答题，写出完整推导与检验过程。`
            : `【变式训练 ${idx}】运用「${req.topic}」的核心方法分析并解答给定问题。`,
      answerKey: `准确运用「${req.topic}」概念与公式，推导步骤清晰、结论正确。`,
    };
  });

  const c1 = Math.round(maxScore * 0.4);
  const c2 = Math.round(maxScore * 0.35);
  const c3 = maxScore - c1 - c2;

  const rubric: AssignmentRubricItem[] =
    locale === "en"
      ? [
          {
            criterion: "Conceptual Accuracy",
            maxPoints: c1,
            description: `Correctly applies core ${req.topic} definitions and principles.`,
          },
          {
            criterion: "Reasoning & Steps",
            maxPoints: c2,
            description: "Shows clear, logical intermediate steps without skipping key justifications.",
          },
          {
            criterion: "Verification & Clarity",
            maxPoints: c3,
            description: "Final answer is verified, well-formatted, and uses accurate units/notation.",
          },
        ]
      : [
          {
            criterion: "概念与方法准确性",
            maxPoints: c1,
            description: `准确理解并正确运用「${req.topic}」的核心概念与公式。`,
          },
          {
            criterion: "推导过程与逻辑规范",
            maxPoints: c2,
            description: "解题步骤完整清晰，关键推理链条无跳跃或遗漏。",
          },
          {
            criterion: "结果验算与书写表达",
            maxPoints: c3,
            description: "计算准确、单位与格式规范，并体现自我检查意识。",
          },
        ];

  return {
    titleZh: `${req.topic} — ${isQuiz ? "随堂测验" : "课后巩固作业"}`,
    titleEn: `${req.topic} — ${isQuiz ? "Unit Quiz" : "Practice Assignment"}`,
    descriptionZh: `围绕${req.gradeLevel}年级${req.subject}「${req.topic}」设计的${isQuiz ? "阶段测验" : "分层作业"}，共 ${count} 题，满分 ${maxScore} 分。`,
    descriptionEn: `Grade ${req.gradeLevel} ${req.subject} ${isQuiz ? "quiz" : "assignment"} on "${req.topic}" with ${count} structured questions (${maxScore} pts total).`,
    questions,
    rubric,
  };
}

export async function generateStructuredAssignmentContent(
  registry: AIProviderRegistry,
  req: GenerateAssignmentAIRequest & {
    textbookContext?: TextbookContextSummary | null;
    coursewareContext?: string;
  },
): Promise<GenerateAssignmentAIResponse> {
  const locale: Locale = req.locale === "en" ? "en" : "zh-CN";
  const fallback = buildFallbackAssignment(req, locale);
  const tb = req.textbookContext ?? null;

  const systemPrompt =
    locale === "en"
      ? "You are a K12 assessment specialist. Respond ONLY with a valid JSON object matching the schema."
      : "你是 K12 命题与评价专家。请严格只输出合法 JSON 对象，不要包含额外文字。";

  const userPrompt = [
    `Generate a K12 ${req.assignmentType === "quiz" ? "quiz" : "homework assignment"} as JSON:`,
    `- Grade: ${req.gradeLevel}, Subject: ${req.subject}, Topic: ${req.topic}, Questions: ${req.questionCount ?? 3}, Max Score: ${req.maxScore ?? 100}.`,
    tb
      ? `- Regional Textbook Alignment: ${tb.regionNameZh} ${tb.titleZh} (${tb.editionName}, ${tb.publisher})${tb.chapterTitleZh ? ` — ${tb.chapterCode ?? ""} ${tb.chapterTitleZh}` : ""}`
      : "",
    tb?.keyPoints?.length
      ? `- Target Knowledge Points: ${tb.keyPoints.join(" / ")}`
      : req.knowledgePoints?.length
        ? `- Target Knowledge Points: ${req.knowledgePoints.join(" / ")}`
        : "",
    req.coursewareContext
      ? `- Reference Courseware / Textbook Excerpts:\n${req.coursewareContext}`
      : "",
    `Schema: {"titleZh":"string","titleEn":"string","descriptionZh":"string","descriptionEn":"string","questions":[{"id":"q_1","prompt":"string","points":number,"type":"short-answer"|"multiple-choice"|"problem-solving","answerKey":"string"}],"rubric":[{"criterion":"string","maxPoints":number,"description":"string"}]}`,
  ]
    .filter(Boolean)
    .join("\n");

  const aiResponse = await registry.chat({
    provider: req.provider,
    model: req.model,
    apiKey: req.apiKey,
    baseUrl: req.baseUrl,
    role: "teacher",
    locale,
    allowFallback: true,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  });

  const parsed = extractJsonObject(aiResponse.reply);
  if (!parsed) {
    return {
      ...fallback,
      provider: aiResponse.provider,
      model: aiResponse.model,
      usedFallback: aiResponse.usedFallback,
    };
  }

  const questions: AssignmentQuestion[] = Array.isArray(parsed.questions)
    ? parsed.questions
        .map((q, idx): AssignmentQuestion | null => {
          if (!q || typeof q !== "object") return null;
          const obj = q as Record<string, unknown>;
          const prompt = typeof obj.prompt === "string" ? obj.prompt.trim() : "";
          if (!prompt) return null;
          const rawType = String(obj.type || "short-answer");
          const type: AssignmentQuestion["type"] =
            rawType === "multiple-choice" || rawType === "problem-solving"
              ? rawType
              : "short-answer";
          return {
            id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `q_${idx + 1}`,
            prompt,
            points: Math.max(1, Number(obj.points) || 20),
            type,
            answerKey: typeof obj.answerKey === "string" ? obj.answerKey.trim() : undefined,
          };
        })
        .filter((x): x is AssignmentQuestion => x !== null)
    : [];

  const rubric: AssignmentRubricItem[] = Array.isArray(parsed.rubric)
    ? parsed.rubric
        .map((r): AssignmentRubricItem | null => {
          if (!r || typeof r !== "object") return null;
          const obj = r as Record<string, unknown>;
          const criterion = typeof obj.criterion === "string" ? obj.criterion.trim() : "";
          const description = typeof obj.description === "string" ? obj.description.trim() : "";
          if (!criterion) return null;
          return {
            criterion,
            maxPoints: Math.max(1, Number(obj.maxPoints) || 25),
            description: description || criterion,
          };
        })
        .filter((x): x is AssignmentRubricItem => x !== null)
    : [];

  return {
    titleZh: typeof parsed.titleZh === "string" && parsed.titleZh.trim() ? parsed.titleZh.trim() : fallback.titleZh,
    titleEn: typeof parsed.titleEn === "string" && parsed.titleEn.trim() ? parsed.titleEn.trim() : fallback.titleEn,
    descriptionZh:
      typeof parsed.descriptionZh === "string" && parsed.descriptionZh.trim()
        ? parsed.descriptionZh.trim()
        : fallback.descriptionZh,
    descriptionEn:
      typeof parsed.descriptionEn === "string" && parsed.descriptionEn.trim()
        ? parsed.descriptionEn.trim()
        : fallback.descriptionEn,
    questions: questions.length > 0 ? questions : fallback.questions,
    rubric: rubric.length > 0 ? rubric : fallback.rubric,
    provider: aiResponse.provider,
    model: aiResponse.model,
    usedFallback: aiResponse.usedFallback,
  };
}

export interface SubmissionGradeAIContext {
  assignmentTitle: string;
  assignmentDescription: string;
  maxScore: number;
  rubric: AssignmentRubricItem[];
  studentName: string;
  submissionContent: string;
  provider?: GenerateLessonPlanRequest["provider"];
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  locale?: Locale;
}

function buildFallbackGradeSuggestion(
  ctx: SubmissionGradeAIContext,
  locale: Locale,
): Omit<AIGradeSuggestion, "provider" | "model" | "usedFallback"> {
  const contentLen = ctx.submissionContent.trim().length;
  const ratio = contentLen === 0 ? 0.55 : contentLen < 20 ? 0.72 : contentLen < 60 ? 0.84 : 0.91;
  const suggestedScore = Math.min(ctx.maxScore, Math.max(0, Math.round(ctx.maxScore * ratio)));

  if (locale === "en") {
    return {
      suggestedScore,
      maxScore: ctx.maxScore,
      strengths: [
        "Submitted on time with a clear attempt at addressing the core assignment prompt.",
        contentLen >= 20
          ? "Shows structured reasoning and relevant domain terminology."
          : "Concise response capturing the main direction of the solution.",
      ],
      weaknesses: [
        contentLen < 40
          ? "Solution steps are brief and would benefit from explicit intermediate calculations."
          : "Consider adding a brief verification step or error analysis at the end.",
      ],
      knowledgeGaps: [
        `Deepening step-by-step justification for "${ctx.assignmentTitle}"`,
      ],
      feedback: `Good effort on "${ctx.assignmentTitle}", ${ctx.studentName}! Your core direction is solid. To earn full credit, expand on intermediate reasoning steps and include a quick verification check of your final result.`,
    };
  }

  return {
    suggestedScore,
    maxScore: ctx.maxScore,
    strengths: [
      "按时完成提交，准确把握了本次作业的核心要求。",
      contentLen >= 20
        ? "解题思路较清晰，能够规范使用学科关键术语。"
        : "回答简洁，抓住了题目主要方向。",
    ],
    weaknesses: [
      contentLen < 40
        ? "过程书写略简略，建议补充关键的中间推导或计算步骤。"
        : "建议在结尾增加一步结果检验或误差反思，使论证更加严密。",
    ],
    knowledgeGaps: [`「${ctx.assignmentTitle}」的规范推导与检验环节`],
    feedback: `${ctx.studentName}同学完成得不错！对「${ctx.assignmentTitle}」的核心思路把握准确。建议后续补充更完整的中间推导过程与结果验算，向满分迈进！`,
  };
}

export async function generateSubmissionAIGrade(
  registry: AIProviderRegistry,
  ctx: SubmissionGradeAIContext,
): Promise<AIGradeSuggestion> {
  const locale: Locale = ctx.locale === "en" ? "en" : "zh-CN";
  const fallback = buildFallbackGradeSuggestion(ctx, locale);

  const systemPrompt =
    locale === "en"
      ? "You are a supportive K12 teacher grading assistant. Respond ONLY with a valid JSON object matching the grading schema."
      : "你是专业且富有鼓励性的 K12 教师智能批改助手。请严格只输出合法 JSON 对象，不要包含额外说明文字。";

  const rubricText =
    ctx.rubric.length > 0
      ? ctx.rubric.map((r) => `- ${r.criterion} (${r.maxPoints} pts): ${r.description}`).join("\n")
      : `Max Score: ${ctx.maxScore}`;

  const userPrompt = [
    `Evaluate the student submission and return JSON:`,
    `Assignment: ${ctx.assignmentTitle}`,
    `Instructions: ${ctx.assignmentDescription}`,
    `Rubric:\n${rubricText}`,
    `Max Score: ${ctx.maxScore}`,
    `Student: ${ctx.studentName}`,
    `Submission Content: ${ctx.submissionContent || "(No text content provided)"}`,
    `Schema: {"suggestedScore":number,"strengths":["string"],"weaknesses":["string"],"knowledgeGaps":["string"],"feedback":"string"}`,
  ].join("\n");

  const aiResponse = await registry.chat({
    provider: ctx.provider,
    model: ctx.model,
    apiKey: ctx.apiKey,
    baseUrl: ctx.baseUrl,
    role: "teacher",
    locale,
    allowFallback: true,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  });

  const parsed = extractJsonObject(aiResponse.reply);
  if (!parsed) {
    return {
      ...fallback,
      provider: aiResponse.provider,
      model: aiResponse.model,
      usedFallback: aiResponse.usedFallback,
    };
  }

  const rawScore = Number(parsed.suggestedScore);
  const suggestedScore = Number.isFinite(rawScore)
    ? Math.min(ctx.maxScore, Math.max(0, Math.round(rawScore)))
    : fallback.suggestedScore;

  return {
    suggestedScore,
    maxScore: ctx.maxScore,
    strengths: toStringArray(parsed.strengths, fallback.strengths),
    weaknesses: toStringArray(parsed.weaknesses, fallback.weaknesses),
    knowledgeGaps: toStringArray(parsed.knowledgeGaps, fallback.knowledgeGaps),
    feedback:
      typeof parsed.feedback === "string" && parsed.feedback.trim()
        ? parsed.feedback.trim()
        : fallback.feedback,
    provider: aiResponse.provider,
    model: aiResponse.model,
    usedFallback: aiResponse.usedFallback,
  };
}

// ==================== Phase 3: Targeted Practice ("举一反三") & Socratic AI Tutor ====================

export interface TargetedPracticeAIContext {
  subject: string;
  knowledgePoint: string;
  questionText: string;
  studentAnswer?: string;
  correctAnswer?: string;
  errorReason?: string;
  questionCount?: number;
  textbookContext?: TextbookContextSummary | null;
  provider?: AIProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  locale?: Locale;
}

export interface TargetedPracticeAIResult {
  title: string;
  questions: PracticeQuestionItem[];
  provider: AIProviderId;
  model: string;
  usedFallback: boolean;
}

function buildFallbackPracticeQuestions(
  ctx: TargetedPracticeAIContext,
  locale: Locale,
): { title: string; questions: PracticeQuestionItem[] } {
  const count = Math.min(5, Math.max(2, Number(ctx.questionCount) || 3));
  const basePoints = Math.floor(100 / count);
  const remainder = 100 - basePoints * count;

  if (locale === "en") {
    const questions: PracticeQuestionItem[] = Array.from({ length: count }, (_, idx) => {
      const pts = basePoints + (idx === count - 1 ? remainder : 0);
      if (idx === 0) {
        return {
          id: `pq_${idx + 1}`,
          type: "multiple-choice",
          prompt: `[Concept Check] Which statement best captures the key rule of "${ctx.knowledgePoint}" in ${ctx.subject}?`,
          options: [
            `A. Identify the core condition of "${ctx.knowledgePoint}" before applying formulas`,
            `B. Skip intermediate verification and guess directly`,
            `C. Ignore sign/unit constraints when substituting values`,
            `D. Memorize one special case without checking boundary conditions`,
          ],
          hint: `Think back to why the previous mistake happened: ${ctx.errorReason || "watch the core condition carefully"}.`,
          referenceAnswer: "A",
          explanation: `Option A is correct because mastering "${ctx.knowledgePoint}" starts with checking the core condition and avoiding the trap noted in your mistake entry.`,
          points: pts,
        };
      }
      if (idx === 1) {
        return {
          id: `pq_${idx + 1}`,
          type: "short-answer",
          prompt: `[Similar Variant] Using "${ctx.knowledgePoint}", briefly state the key step needed to avoid repeating the error: "${ctx.errorReason || "misreading key conditions"}".`,
          hint: "Break the problem into two checks: condition identification -> step-by-step verification.",
          referenceAnswer: ctx.correctAnswer || `Check the key conditions of ${ctx.knowledgePoint} and verify each step.`,
          explanation: `A strong solution explicitly states the condition for "${ctx.knowledgePoint}" and checks the final result against it.`,
          points: pts,
        };
      }
      return {
        id: `pq_${idx + 1}`,
        type: "problem-solving",
        prompt: `[Transfer Challenge ${idx}] Apply "${ctx.knowledgePoint}" to a slightly modified version of your original problem and explain how you verify your conclusion.`,
        hint: `Re-read your original problem ("${ctx.questionText.slice(0, 60)}") and write down knowns, formula/rule, and verification.`,
        referenceAnswer: ctx.correctAnswer || `Apply ${ctx.knowledgePoint} step-by-step and verify units/signs.`,
        explanation: `Transferring "${ctx.knowledgePoint}" to a new context proves true mastery rather than rote memorization.`,
        points: pts,
      };
    });

    return {
      title: `Targeted Practice: ${ctx.knowledgePoint}`,
      questions,
    };
  }

  const questions: PracticeQuestionItem[] = Array.from({ length: count }, (_, idx) => {
    const pts = basePoints + (idx === count - 1 ? remainder : 0);
    if (idx === 0) {
      return {
        id: `pq_${idx + 1}`,
        type: "multiple-choice",
        prompt: `【概念辨析】围绕${ctx.subject}「${ctx.knowledgePoint}」，下列哪种审题与解题思路最规范？`,
        options: [
          `A. 先明确「${ctx.knowledgePoint}」的适用条件与符号/单位，再分步推导并检验`,
          `B. 直接套用记忆中的结论，不需要检查题目限定条件`,
          `C. 省略中间关键步骤，只写出最终猜测结果`,
          `D. 将不同概念的公式混用，不做合理性验算`,
        ],
        hint: `回顾你的错因提示：${ctx.errorReason || "先找准核心已知条件与易错点"}。`,
        referenceAnswer: "A",
        explanation: `选 A。掌握「${ctx.knowledgePoint}」的关键在于先核对条件、分步推导并在最后完成检验，避免再次落入同类易错点。`,
        points: pts,
      };
    }
    if (idx === 1) {
      return {
        id: `pq_${idx + 1}`,
        type: "short-answer",
        prompt: `【同类变式】针对「${ctx.knowledgePoint}」，请用 1-2 句话写出规避“${ctx.errorReason || "条件混淆"}”的核心判断依据。`,
        hint: "试着用“先看……，再判断……”的句式总结自己的解题口诀。",
        referenceAnswer: ctx.correctAnswer || `先明确「${ctx.knowledgePoint}」的核心条件，再逐步推导并验算。`,
        explanation: `将易错点提炼成清晰判断步骤，能帮助你在考场上快速避坑。参考要点：${ctx.correctAnswer || ctx.knowledgePoint}。`,
        points: pts,
      };
    }
    return {
      id: `pq_${idx + 1}`,
      type: "problem-solving",
      prompt: `【举一反三 ${idx}】结合原题情境（${ctx.questionText.slice(0, 48)}…），请改变一个已知条件或用自己的话重新完整推导一遍正确结论，并写出验算方法。`,
      hint: `先列出已知量与目标量，再对照「${ctx.knowledgePoint}」的标准方法逐步展开。`,
      referenceAnswer: ctx.correctAnswer || `依据「${ctx.knowledgePoint}」完整推导并完成验算。`,
      explanation: `能够把「${ctx.knowledgePoint}」迁移到变式题中并自检，说明已经真正攻克这道错题。`,
      points: pts,
    };
  });

  return {
    title: `举一反三专项练习：${ctx.knowledgePoint}`,
    questions,
  };
}

export async function generateTargetedPracticeQuestions(
  registry: AIProviderRegistry,
  ctx: TargetedPracticeAIContext,
): Promise<TargetedPracticeAIResult> {
  const locale: Locale = ctx.locale === "en" ? "en" : "zh-CN";
  const fallback = buildFallbackPracticeQuestions(ctx, locale);
  const count = Math.min(5, Math.max(2, Number(ctx.questionCount) || 3));

  const systemPrompt =
    locale === "en"
      ? "You are a K12 personalized practice generator. Respond ONLY with a valid JSON object matching the exact schema."
      : "你是 K12 智能错题举一反三命题专家。请严格只输出一个合法 JSON 对象，不要输出任何额外文字。";

  const userPrompt = [
    `Generate ${count} targeted practice questions ("举一反三" similar problems) to help a K12 student master this mistake:`,
    `- Subject: ${ctx.subject}`,
    `- Knowledge Point: ${ctx.knowledgePoint}`,
    `- Original Mistake Question: ${ctx.questionText}`,
    ctx.studentAnswer ? `- Student's Wrong Answer: ${ctx.studentAnswer}` : "",
    ctx.correctAnswer ? `- Correct Answer: ${ctx.correctAnswer}` : "",
    ctx.errorReason ? `- Error Reason: ${ctx.errorReason}` : "",
    ctx.textbookContext
      ? `- Regional Curriculum Alignment: ${ctx.textbookContext.regionNameZh} ${ctx.textbookContext.titleZh} (${ctx.textbookContext.editionName})${ctx.textbookContext.chapterTitleZh ? ` — ${ctx.textbookContext.chapterTitleZh}` : ""}`
      : "",
    `JSON schema: {"title":"string","questions":[{"id":"pq_1","type":"multiple-choice"|"short-answer"|"problem-solving","prompt":"string","options":["A. ..."],"hint":"string","referenceAnswer":"string","explanation":"string","points":number}]}`,
  ]
    .filter(Boolean)
    .join("\n");

  const aiResponse = await registry.chat({
    provider: ctx.provider,
    model: ctx.model,
    apiKey: ctx.apiKey,
    baseUrl: ctx.baseUrl,
    role: "student",
    locale,
    allowFallback: true,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  });

  const parsed = extractJsonObject(aiResponse.reply);
  if (!parsed || !Array.isArray(parsed.questions)) {
    return {
      ...fallback,
      provider: aiResponse.provider,
      model: aiResponse.model,
      usedFallback: aiResponse.usedFallback,
    };
  }

  const questions: PracticeQuestionItem[] = parsed.questions
    .map((item, idx): PracticeQuestionItem | null => {
      if (!item || typeof item !== "object") return null;
      const obj = item as Record<string, unknown>;
      const prompt = typeof obj.prompt === "string" ? obj.prompt.trim() : "";
      if (!prompt) return null;
      const rawType = String(obj.type || "short-answer");
      const type: PracticeQuestionItem["type"] =
        rawType === "multiple-choice" || rawType === "problem-solving"
          ? rawType
          : "short-answer";
      const options = Array.isArray(obj.options)
        ? obj.options.map((o) => String(o).trim()).filter(Boolean)
        : undefined;
      return {
        id: typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `pq_${idx + 1}`,
        type,
        prompt,
        ...(options && options.length > 0 ? { options } : {}),
        hint:
          typeof obj.hint === "string" && obj.hint.trim()
            ? obj.hint.trim()
            : locale === "en"
              ? "Break the problem down step by step."
              : "先找出已知条件，再逐步推导。",
        referenceAnswer:
          typeof obj.referenceAnswer === "string" && obj.referenceAnswer.trim()
            ? obj.referenceAnswer.trim()
            : ctx.correctAnswer || "A",
        explanation:
          typeof obj.explanation === "string" && obj.explanation.trim()
            ? obj.explanation.trim()
            : locale === "en"
              ? "Review the core rule and verify your final step."
              : "对照核心概念与易错点进行检验。",
        points: Math.max(10, Number(obj.points) || Math.round(100 / count)),
      };
    })
    .filter((q): q is PracticeQuestionItem => q !== null);

  return {
    title:
      typeof parsed.title === "string" && parsed.title.trim()
        ? parsed.title.trim()
        : fallback.title,
    questions: questions.length > 0 ? questions : fallback.questions,
    provider: aiResponse.provider,
    model: aiResponse.model,
    usedFallback: aiResponse.usedFallback,
  };
}

export interface SocraticTutorAIContext {
  subject: string;
  contextSummary: string;
  history: AIMessage[];
  studentMessage: string;
  hintLevel: number;
  requestHint?: boolean;
  provider?: AIProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  locale?: Locale;
}

export interface SocraticTutorAIResult {
  reply: string;
  provider: AIProviderId;
  model: string;
  usedFallback: boolean;
}

function buildFallbackSocraticReply(ctx: SocraticTutorAIContext, locale: Locale): string {
  const topic = ctx.subject || (locale === "en" ? "this topic" : "当前知识点");
  const curriculumLine = ctx.contextSummary
    .split("\n")
    .find((line) => line.startsWith("Regional Textbook:") || line.startsWith("Textbook Chapter:"));
  if (locale === "en") {
    const stepText = ctx.requestHint
      ? `Here is a Level-${ctx.hintLevel} Socratic hint to nudge you forward without giving away the final answer:`
      : `Great question! Let's work through ${topic} together step by step instead of jumping straight to the final answer:`;
    return [
      stepText,
      ...(curriculumLine ? [`> ${curriculumLine}`] : []),
      "",
      `1. **Spot the Knowns**: From your message ("${ctx.studentMessage.slice(0, 70)}"), what key condition or quantity is already given?`,
      `2. **Connect the Rule**: Which core definition or formula in ${topic} links the knowns to what you need to find?`,
      `3. **Your Turn**: Try writing just the first intermediate step, and I'll check your reasoning with you!`,
    ].join("\n");
  }

  const stepText = ctx.requestHint
    ? `我先给你一个 **第 ${ctx.hintLevel} 级启发提示**（不直接剧透最终答案，帮你自己推出来）：`
    : `很棒的思考！我们不急着直接看最终答案，一起用苏格拉底式提问把「${topic}」拆成小步骤：`;

  return [
    stepText,
    ...(curriculumLine ? [`> 已对齐教材上下文：${curriculumLine}`] : []),
    "",
    `1. **圈出已知条件**：结合你刚才提到的「${ctx.studentMessage.slice(0, 48)}」，题目里最关键的已知条件或限制是什么？`,
    `2. **联想核心规律**：在「${topic}」中，哪一条定义、性质或公式正好把已知条件和目标联系起来？`,
    `3. **试着迈出第一步**：你可以先告诉我第一步你想怎么列式或判断，我们一起往下推进！`,
  ].join("\n");
}

function buildSocraticTutorMessages(ctx: SocraticTutorAIContext, locale: Locale): AIMessage[] {
  const systemPrompt =
    locale === "en"
      ? [
          "You are TriEduOS Socratic AI Tutor for K12 students.",
          "STRICT PEDAGOGICAL RULE: Never give away the direct final answer immediately. Instead, guide the student step-by-step using Socratic questions, scaffolding, and small hints.",
          "Acknowledge what the student got right, gently probe any misconception, and end with 1 clear guiding question for the student's next step.",
          ctx.contextSummary ? `Learning Context:\n${ctx.contextSummary}` : "",
          ctx.requestHint
            ? `The student explicitly asked for Hint Level ${ctx.hintLevel}. Give a slightly more concrete scaffolded hint while still letting the student complete the final step.`
            : "",
        ]
          .filter(Boolean)
          .join("\n")
      : [
          "你是 TriEduOS 的 K12 AI 苏格拉底启发式学伴。",
          "核心教学原则：绝不直接抛出最终标准答案，而是通过苏格拉底式提问、分步脚手架和启发提示，引导学生自己一步步思考并得出结论。",
          "先肯定学生已有的合理思路，再针对卡点给出 1-2 个循序渐进的引导问题，最后请学生尝试回答下一步。",
          ctx.contextSummary ? `学习上下文：\n${ctx.contextSummary}` : "",
          ctx.requestHint
            ? `学生主动请求了第 ${ctx.hintLevel} 级启发提示：请给出更聚焦一点的思路支架，但仍保留最后一步留给学生独立完成。`
            : "",
        ]
          .filter(Boolean)
          .join("\n");

  const recentHistory = ctx.history.slice(-10);
  return [
    { role: "system", content: systemPrompt },
    ...recentHistory,
    { role: "user", content: ctx.studentMessage },
  ];
}

export async function generateSocraticTutorReply(
  registry: AIProviderRegistry,
  ctx: SocraticTutorAIContext,
): Promise<SocraticTutorAIResult> {
  const locale: Locale = ctx.locale === "en" ? "en" : "zh-CN";
  const messages = buildSocraticTutorMessages(ctx, locale);

  const aiResponse = await registry.chat({
    provider: ctx.provider,
    model: ctx.model,
    apiKey: ctx.apiKey,
    baseUrl: ctx.baseUrl,
    role: "student",
    locale,
    allowFallback: true,
    messages,
  });

  // If the local mock provider responded, return a richer context-aware Socratic scaffold
  const reply =
    aiResponse.provider === "mock"
      ? buildFallbackSocraticReply(ctx, locale)
      : aiResponse.reply;

  return {
    reply,
    provider: aiResponse.provider,
    model: aiResponse.model,
    usedFallback: aiResponse.usedFallback,
  };
}

export async function generateSocraticTutorReplyStream(
  registry: AIProviderRegistry,
  ctx: SocraticTutorAIContext,
  onDelta: (delta: string) => void,
): Promise<SocraticTutorAIResult> {
  const locale: Locale = ctx.locale === "en" ? "en" : "zh-CN";
  const messages = buildSocraticTutorMessages(ctx, locale);

  let streamedAny = false;
  const aiResponse = await registry.chatStream(
    {
      provider: ctx.provider,
      model: ctx.model,
      apiKey: ctx.apiKey,
      baseUrl: ctx.baseUrl,
      role: "student",
      locale,
      allowFallback: true,
      messages,
    },
    (chunk, meta) => {
      // Suppress raw mock echo so we can emit the richer Socratic scaffold instead
      if (meta?.provider === "mock") return;
      streamedAny = true;
      onDelta(chunk);
    },
  );

  if (aiResponse.provider === "mock") {
    const richReply = buildFallbackSocraticReply(ctx, locale);
    if (!streamedAny) {
      emitTextInChunks(richReply, onDelta, 18);
    }
    return {
      reply: richReply,
      provider: aiResponse.provider,
      model: aiResponse.model,
      usedFallback: aiResponse.usedFallback,
    };
  }

  return {
    reply: aiResponse.reply,
    provider: aiResponse.provider,
    model: aiResponse.model,
    usedFallback: aiResponse.usedFallback,
  };
}

// ==================== Phase 4: Parent AI Weekly Learning Report ====================

export interface ParentWeeklyReportAIContext {
  studentName: string;
  studentNameEn: string;
  classNames: string[];
  weekStart: string;
  weekEnd: string;
  metrics: ParentWeeklyReportMetrics;
  recentGradedNotes: string[];
  weakKnowledgePoints: string[];
  attendanceNotes: string[];
  provider?: AIProviderId;
  model?: string;
  apiKey?: string;
  baseUrl?: string;
  locale?: Locale;
}

export interface ParentWeeklyReportAIResult {
  title: string;
  summary: string;
  highlights: string[];
  weakPoints: string[];
  studyHabits: string[];
  parentTips: string[];
  provider: AIProviderId;
  model: string;
  usedFallback: boolean;
}

function buildFallbackWeeklyReport(
  ctx: ParentWeeklyReportAIContext,
  locale: Locale,
): Omit<ParentWeeklyReportAIResult, "provider" | "model" | "usedFallback"> {
  const m = ctx.metrics;
  const studentDisplay = locale === "en" ? ctx.studentNameEn : ctx.studentName;
  const periodShort = `${ctx.weekStart.slice(5)} ~ ${ctx.weekEnd.slice(5)}`;
  const attCount =
    m.attendanceRecordsCount ??
    m.presentCount + m.lateCount + m.absentCount + m.excusedCount;
  const hasAnyPeriodActivity =
    attCount > 0 || m.totalAssignments > 0 || m.totalMistakes > 0;
  const cumTotal = m.cumulativeTotalMistakes ?? m.totalMistakes;
  const cumMastered = m.cumulativeMasteredMistakes ?? m.masteredMistakes;

  if (locale === "en") {
    if (!hasAnyPeriodActivity) {
      return {
        title: `${studentDisplay} Weekly Learning Report (${periodShort})`,
        summary: `During ${ctx.weekStart} to ${ctx.weekEnd}, no attendance logs, assignments, or mistake notebook updates were recorded for ${studentDisplay}. Cumulative mistake notebook baseline: ${cumMastered}/${cumTotal} mastered.`,
        highlights: [
          `No new school activity was logged between ${ctx.weekStart} and ${ctx.weekEnd}; this period may be a holiday or before class records began.`,
        ],
        weakPoints: [
          cumTotal > cumMastered
            ? `Cumulative baseline shows ${cumTotal - cumMastered} mistake notebook item(s) still awaiting review.`
            : "No urgent conceptual gaps recorded in this period.",
        ],
        studyHabits: [
          `Attendance in selected period: 0 records logged.`,
          `Assignments in selected period: 0 tasks due or submitted.`,
          `Mistake notebook updates in selected period: 0 entries (cumulative baseline: ${cumMastered}/${cumTotal} mastered).`,
        ],
        parentTips: [
          `Confirm whether ${studentDisplay} had scheduled classes or holiday breaks during ${periodShort}.`,
          `Use quiet weeks to lightly revisit earlier notes or enjoy independent reading together.`,
        ],
      };
    }

    const scoreText =
      m.averageScore !== null
        ? `an average graded score of ${m.averageScore}`
        : "no newly graded assignments in this period";
    const attText =
      attCount > 0
        ? `maintained a ${m.attendanceRate}% attendance rate (${m.presentCount}/${attCount} on time)`
        : "had no attendance records logged in this period";

    const highlights: string[] = [];
    if (m.averageScore !== null && m.averageScore >= 85) {
      highlights.push(
        `Strong academic performance with an average score of ${m.averageScore} across ${m.gradedAssignments} graded task(s) in this period.`,
      );
    } else if (m.completedAssignments > 0) {
      highlights.push(
        `Completed ${m.completedAssignments} of ${m.totalAssignments} assigned homework/quiz tasks during ${periodShort}.`,
      );
    } else {
      highlights.push(`Actively enrolled in ${ctx.classNames.join(", ") || "school classes"} and building steady weekly routines.`);
    }
    if (attCount > 0 && m.attendanceRate >= 85) {
      highlights.push(`Consistent school attendance (${m.attendanceRate}% present rate across ${attCount} record(s)).`);
    }
    if (m.masteredMistakes > 0) {
      highlights.push(`Mastered ${m.masteredMistakes} mistake notebook entry(ies) during this period.`);
    }
    if (ctx.recentGradedNotes[0]) {
      highlights.push(`Period teacher note: ${ctx.recentGradedNotes[0]}`);
    }

    const weakPoints: string[] = [];
    if (ctx.weakKnowledgePoints.length > 0) {
      for (const kp of ctx.weakKnowledgePoints.slice(0, 3)) {
        weakPoints.push(`Needs reinforcement: ${kp}`);
      }
    } else if (m.unmasteredMistakes + m.reviewingMistakes > 0) {
      weakPoints.push(
        `${m.unmasteredMistakes + m.reviewingMistakes} mistake notebook item(s) updated this period still need review.`,
      );
    } else {
      weakPoints.push("No urgent conceptual gaps recorded in this period; keep steady practice.");
    }
    if (m.totalAssignments > m.completedAssignments) {
      weakPoints.push(
        `${m.totalAssignments - m.completedAssignments} pending assignment(s) remaining to submit.`,
      );
    }

    const studyHabits: string[] = [
      attCount > 0
        ? `Period attendance: ${m.presentCount} present, ${m.lateCount} late, ${m.absentCount} absent, ${m.excusedCount} excused (${m.attendanceRate}% on-time rate).`
        : `Period attendance: 0 records logged during ${periodShort}.`,
      `Period assignments: ${m.completedAssignments}/${m.totalAssignments} completed (${m.gradedAssignments} graded).`,
      `Period mistake updates: ${m.masteredMistakes}/${m.totalMistakes} mastered (${m.reviewingMistakes} reviewing, ${m.unmasteredMistakes} unmastered); cumulative baseline: ${cumMastered}/${cumTotal} mastered.`,
    ];

    const parentTips: string[] = [
      `Spend 10–15 relaxed minutes asking ${studentDisplay} to teach you one key concept from ${periodShort} in their own words.`,
      ctx.weakKnowledgePoints[0]
        ? `Revisit "${ctx.weakKnowledgePoints[0]}" together with one short worked example rather than extra worksheets.`
        : `Celebrate effort and process first, then check upcoming homework deadlines together.`,
      m.lateCount > 0 || m.absentCount > 0
        ? `Review morning departure routines together to reduce rush and support calm, punctual arrivals.`
        : `Acknowledge ${studentDisplay}'s steady daily routine and encourage continued focus.`,
    ];

    return {
      title: `${studentDisplay} Weekly Learning Report (${periodShort})`,
      summary: `During ${ctx.weekStart} to ${ctx.weekEnd}, ${studentDisplay} recorded ${scoreText}, completed ${m.completedAssignments}/${m.totalAssignments} assignments, and ${attText}. Period mistake activity: ${m.masteredMistakes}/${m.totalMistakes} mastered (cumulative baseline: ${cumMastered}/${cumTotal} mastered).`,
      highlights,
      weakPoints,
      studyHabits,
      parentTips,
    };
  }

  if (!hasAnyPeriodActivity) {
    return {
      title: `${studentDisplay} 学情周报（${periodShort}）`,
      summary: `在所选周期（${ctx.weekStart} 至 ${ctx.weekEnd}）内，${studentDisplay}暂无考勤、作业提交或错题本更新记录（可能为假期或尚未产生课堂记录）。累计错题本基线为已掌握 ${cumMastered}/${cumTotal} 题。`,
      highlights: [
        `所选周期（${periodShort}）内未产生新的在校考勤或作业记录，系统已如实留白不混入历史数据。`,
      ],
      weakPoints: [
        cumTotal > cumMastered
          ? `累计错题本基线中仍有 ${cumTotal - cumMastered} 道错题待巩固，可在空闲时间安排轻度复盘。`
          : "当前周期无新增知识薄弱项记录。",
      ],
      studyHabits: [
        `所选周期考勤：共 0 条记录。`,
        `所选周期作业：共 0 项到期或提交任务。`,
        `所选周期错题动态：0 条新增/更新（累计基线：已掌握 ${cumMastered}/${cumTotal} 道）。`,
      ],
      parentTips: [
        `可核对 ${periodShort} 是否为节假日或调休周期，也可切换至其他有学习活动的周次生成周报。`,
        `利用相对轻松的时段，和孩子一起开展课外阅读或整理前期笔记，保持温和的学习节奏。`,
      ],
    };
  }

  const scoreText =
    m.averageScore !== null ? `已批改作业平均分 ${m.averageScore} 分` : "本周期暂无新批改成绩";
  const attText =
    attCount > 0
      ? `本周期准时出勤率 ${m.attendanceRate}%（出勤 ${m.presentCount}/${attCount} 次）`
      : "本周期暂无考勤记录";

  const highlights: string[] = [];
  if (m.averageScore !== null && m.averageScore >= 85) {
    highlights.push(
      `本周期学业表现扎实，已批改 ${m.gradedAssignments} 项任务平均分达到 ${m.averageScore} 分。`,
    );
  } else if (m.completedAssignments > 0) {
    highlights.push(`按节奏推进学习任务，本周期已完成 ${m.completedAssignments}/${m.totalAssignments} 项作业与测验。`);
  } else {
    highlights.push(`已加入 ${ctx.classNames.join("、") || "所在班级"}，正在建立稳定的日常学习节奏。`);
  }
  if (attCount > 0 && m.attendanceRate >= 85) {
    highlights.push(`本周期出勤表现良好，准时出勤率达到 ${m.attendanceRate}%（共 ${attCount} 次记录）。`);
  }
  if (m.masteredMistakes > 0) {
    highlights.push(`本周期错题本已攻克 ${m.masteredMistakes} 道错题，体现出良好的复盘意识。`);
  }
  if (ctx.recentGradedNotes[0]) {
    highlights.push(`本周期作业反馈：${ctx.recentGradedNotes[0]}`);
  }

  const weakPoints: string[] = [];
  if (ctx.weakKnowledgePoints.length > 0) {
    for (const kp of ctx.weakKnowledgePoints.slice(0, 3)) {
      weakPoints.push(`本周期重点巩固：${kp}`);
    }
  } else if (m.unmasteredMistakes + m.reviewingMistakes > 0) {
    weakPoints.push(
      `本周期新增/更新的错题中仍有 ${m.unmasteredMistakes + m.reviewingMistakes} 道待巩固，建议周末安排复盘。`,
    );
  } else {
    weakPoints.push("本周期暂无明显新增知识薄弱项，可保持当前巩固节奏。");
  }
  if (m.totalAssignments > m.completedAssignments) {
    weakPoints.push(`本周期尚有 ${m.totalAssignments - m.completedAssignments} 项作业待提交，请注意截止时间。`);
  }

  const studyHabits: string[] = [
    attCount > 0
      ? `本周期考勤：出勤 ${m.presentCount} 次、迟到 ${m.lateCount} 次、缺勤 ${m.absentCount} 次、请假 ${m.excusedCount} 次（准时率 ${m.attendanceRate}%）。`
      : `本周期考勤：${periodShort} 暂无考勤打卡记录。`,
    `本周期作业：已完成 ${m.completedAssignments}/${m.totalAssignments} 项任务，其中 ${m.gradedAssignments} 项已获批改反馈。`,
    `本周期错题复盘：新增/更新 ${m.totalMistakes} 道（已掌握 ${m.masteredMistakes}、复习中 ${m.reviewingMistakes}、未掌握 ${m.unmasteredMistakes}）；累计基线：已掌握 ${cumMastered}/${cumTotal} 道。`,
  ];

  const parentTips: string[] = [
    `周末可安排 15 分钟轻松亲子复盘，请${studentDisplay}用自己的话讲一遍 ${periodShort} 学到的核心知识点，以教代学。`,
    ctx.weakKnowledgePoints[0]
      ? `针对「${ctx.weakKnowledgePoints[0]}」，和孩子一起看 1 道典型例题理清思路，避免盲目刷题。`
      : `先肯定孩子本周期的努力与进步，再一起核对下周作业与测验时间表。`,
    m.lateCount > 0 || m.absentCount > 0
      ? `本周期有迟到或缺勤记录，建议提前一晚共同整理书包并预留充足出门时间。`
      : `及时表扬孩子保持稳定的学习与作息习惯，帮助强化积极的校园归属感。`,
  ];

  return {
    title: `${studentDisplay} 学情周报（${periodShort}）`,
    summary: `本周期（${ctx.weekStart} 至 ${ctx.weekEnd}），${studentDisplay}${scoreText}，共完成 ${m.completedAssignments}/${m.totalAssignments} 项作业任务，${attText}。本周期错题本更新 ${m.totalMistakes} 道（已掌握 ${m.masteredMistakes} 道），累计错题基线已掌握 ${cumMastered}/${cumTotal} 道。`,
    highlights,
    weakPoints,
    studyHabits,
    parentTips,
  };
}

export async function generateParentWeeklyReport(
  registry: AIProviderRegistry,
  ctx: ParentWeeklyReportAIContext,
): Promise<ParentWeeklyReportAIResult> {
  const locale: Locale = ctx.locale === "en" ? "en" : "zh-CN";
  const fallback = buildFallbackWeeklyReport(ctx, locale);

  const systemPrompt =
    locale === "en"
      ? "You are TriEduOS AI Family Education Advisor. Write warm, plain-language, encouraging, and concrete weekly learning reports for K12 parents grounded strictly in the provided selected-period school data. Clearly distinguish selected-period records from the cumulative mistake notebook baseline, and state objectively if a period has no records. Respond ONLY with a valid JSON object matching the exact schema."
      : "你是 TriEduOS 家庭教育与学情分析专家。请严格基于提供的所选周期真实在校数据，用温暖、通俗易懂、不焦虑、可落地的简体中文为 K12 家长撰写学情周报。请明确区分「所选周期内数据」与「累计错题基线」，若所选周期无记录请客观说明切勿虚构。请严格只输出一个合法 JSON 对象，不要包含额外说明文字。";

  const m = ctx.metrics;
  const attCount =
    m.attendanceRecordsCount ??
    m.presentCount + m.lateCount + m.absentCount + m.excusedCount;
  const prev = m.previousPeriod;
  const userPrompt = [
    `Generate a structured parent-facing weekly learning report as JSON:`,
    `- Student: ${locale === "en" ? ctx.studentNameEn : ctx.studentName}`,
    `- Classes: ${ctx.classNames.join(", ") || "N/A"}`,
    `- Selected Period: ${ctx.weekStart} to ${ctx.weekEnd}`,
    `- Period Attendance (${attCount} record(s)): ${m.presentCount} present, ${m.lateCount} late, ${m.absentCount} absent, ${m.excusedCount} excused (${attCount > 0 ? `${m.attendanceRate}% rate` : "no records"})`,
    ctx.attendanceNotes.length > 0 ? `- Period Attendance Notes: ${ctx.attendanceNotes.slice(0, 4).join(" | ")}` : "",
    `- Period Assignments: ${m.completedAssignments}/${m.totalAssignments} completed, ${m.gradedAssignments} graded, average score: ${m.averageScore ?? "N/A"}`,
    ctx.recentGradedNotes.length > 0 ? `- Period Teacher/AI Grading Feedback: ${ctx.recentGradedNotes.slice(0, 4).join(" | ")}` : "",
    `- Period Mistake Notebook Activity: total=${m.totalMistakes}, mastered=${m.masteredMistakes}, reviewing=${m.reviewingMistakes}, unmastered=${m.unmasteredMistakes}`,
    `- Cumulative Mistake Notebook Baseline: mastered=${m.cumulativeMasteredMistakes ?? m.masteredMistakes}/${m.cumulativeTotalMistakes ?? m.totalMistakes}`,
    prev
      ? `- Previous Equal-Length Period (${prev.weekStart} to ${prev.weekEnd}): attendance=${prev.attendanceRate !== null ? `${prev.attendanceRate}%` : "N/A"}, avgScore=${prev.averageScore ?? "N/A"}, completed=${prev.completedAssignments}/${prev.totalAssignments}, mistakesMastered=${prev.masteredMistakes}/${prev.totalMistakes}`
      : "",
    ctx.weakKnowledgePoints.length > 0
      ? `- Period Unmastered/Reviewing Knowledge Points: ${ctx.weakKnowledgePoints.slice(0, 5).join(" | ")}`
      : "",
    `JSON schema: {"title":"string","summary":"string","highlights":["string"],"weakPoints":["string"],"studyHabits":["string"],"parentTips":["string"]}`,
  ]
    .filter(Boolean)
    .join("\n");

  const aiResponse = await registry.chat({
    provider: ctx.provider,
    model: ctx.model,
    apiKey: ctx.apiKey,
    baseUrl: ctx.baseUrl,
    role: "parent",
    locale,
    allowFallback: true,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  });

  const parsed = aiResponse.provider === "mock" ? null : extractJsonObject(aiResponse.reply);
  if (!parsed) {
    return {
      ...fallback,
      provider: aiResponse.provider,
      model: aiResponse.model,
      usedFallback: aiResponse.usedFallback,
    };
  }

  return {
    title:
      typeof parsed.title === "string" && parsed.title.trim()
        ? parsed.title.trim()
        : fallback.title,
    summary:
      typeof parsed.summary === "string" && parsed.summary.trim()
        ? parsed.summary.trim()
        : fallback.summary,
    highlights: toStringArray(parsed.highlights, fallback.highlights),
    weakPoints: toStringArray(parsed.weakPoints, fallback.weakPoints),
    studyHabits: toStringArray(parsed.studyHabits, fallback.studyHabits),
    parentTips: toStringArray(parsed.parentTips, fallback.parentTips),
    provider: aiResponse.provider,
    model: aiResponse.model,
    usedFallback: aiResponse.usedFallback,
  };
}

export async function gradePracticeSubjectiveAnswer(
  registry: AIProviderRegistry,
  input: {
    subject: string;
    questionPrompt: string;
    referenceAnswer: string;
    explanation: string;
    studentAnswer: string;
    maxPoints: number;
    provider?: AIProviderId;
    model?: string;
    apiKey?: string;
    baseUrl?: string;
    locale?: Locale;
  },
): Promise<{ isCorrect: boolean; earnedPoints: number; feedback: string } | null> {
  const locale: Locale = input.locale === "en" ? "en" : "zh-CN";
  const systemPrompt =
    locale === "en"
      ? "You are a strict, fair K12 teacher grading a student's short-answer or problem-solving practice response. Return ONLY valid JSON with fields {\"isCorrect\": boolean, \"scoreRatio\": number (0 to 1), \"feedback\": string}. Give 0 if the answer is wrong or irrelevant regardless of length."
      : "你是一名严谨、公正的中小学学科教师，负责对学生的举一反三主观题作答进行语义判分。仅返回合法 JSON：{\"isCorrect\": boolean, \"scoreRatio\": number (0到1之间), \"feedback\": string}。若学生答非所问、核心概念错误或结论错误，无论字数多少一律给 0 分。";

  const userPrompt = [
    `Subject: ${input.subject}`,
    `Question: ${input.questionPrompt}`,
    `Reference Answer: ${input.referenceAnswer}`,
    `Explanation: ${input.explanation}`,
    `Student Answer: ${input.studentAnswer}`,
    `Max Points: ${input.maxPoints}`,
  ].join("\n");

  try {
    const aiResponse = await registry.chat({
      provider: input.provider,
      model: input.model,
      apiKey: input.apiKey,
      baseUrl: input.baseUrl,
      role: "teacher",
      locale,
      allowFallback: false,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
    });

    if (aiResponse.provider === "mock") {
      return null;
    }

    const parsed = extractJsonObject(aiResponse.reply);
    if (!parsed) return null;

    const rawRatio = Number(parsed.scoreRatio);
    const ratio = Number.isFinite(rawRatio) ? Math.min(1, Math.max(0, rawRatio)) : 0;
    const isCorrect = Boolean(parsed.isCorrect) || ratio >= 0.85;
    const earnedPoints = isCorrect ? input.maxPoints : Math.round(input.maxPoints * ratio);
    const feedback =
      typeof parsed.feedback === "string" && parsed.feedback.trim()
        ? parsed.feedback.trim()
        : isCorrect
          ? locale === "en"
            ? "Great job! Your reasoning matches the key concepts."
            : "回答准确，解题思路清晰！"
          : locale === "en"
            ? `Review the key steps: ${input.explanation}`
            : `建议对照解析复盘关键步骤：${input.explanation}`;

    return { isCorrect, earnedPoints, feedback };
  } catch {
    return null;
  }
}
