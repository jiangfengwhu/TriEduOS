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
  PracticeQuestionItem,
} from "../../shared/types";
import type { AIProviderRegistry } from "./registry";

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
  req: GenerateLessonPlanRequest,
  locale: Locale,
): Omit<GenerateLessonPlanResponse["draft"], "aiProvider" | "aiModel"> {
  const duration = Math.min(240, Math.max(15, Number(req.durationMinutes) || 45));
  const warmup = Math.max(5, Math.round(duration * 0.12));
  const explore = Math.max(10, Math.round(duration * 0.35));
  const practice = Math.max(10, Math.round(duration * 0.33));
  const summary = Math.max(5, duration - warmup - explore - practice);
  const stageLabel = stageName(req.stage, locale);

  if (locale === "en") {
    return {
      classId: req.classId ?? null,
      stage: req.stage,
      gradeLevel: req.gradeLevel,
      subject: req.subject.trim(),
      topic: req.topic.trim(),
      durationMinutes: duration,
      objectives: [
        `Understand the core concepts and principles of "${req.topic}" aligned with ${stageLabel} Grade ${req.gradeLevel} ${req.subject} standards.`,
        `Apply structured reasoning and step-by-step methods to solve representative ${req.subject} tasks.`,
        `Transfer concepts of "${req.topic}" to real-world problem scenarios and reflect on common misconceptions.`,
      ],
      keyPoints: [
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
      attachmentKeys: [],
      notes: req.additionalContext?.trim() || "",
    };
  }

  return {
    classId: req.classId ?? null,
    stage: req.stage,
    gradeLevel: req.gradeLevel,
    subject: req.subject.trim(),
    topic: req.topic.trim(),
    durationMinutes: duration,
    objectives: [
      `理解${stageLabel}${req.gradeLevel}年级${req.subject}「${req.topic}」的核心概念与基本规律。`,
      `掌握「${req.topic}」的典型解题思路与规范表达，能够独立完成基础及变式训练。`,
      `结合生活或跨学科情境运用「${req.topic}」进行建模分析，提升核心素养与迁移能力。`,
    ],
    keyPoints: [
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
    attachmentKeys: [],
    notes: req.additionalContext?.trim() || "",
  };
}

export async function generateStructuredLessonPlan(
  registry: AIProviderRegistry,
  req: GenerateLessonPlanRequest,
): Promise<GenerateLessonPlanResponse> {
  const locale: Locale = req.locale === "en" ? "en" : "zh-CN";
  const duration = Math.min(240, Math.max(15, Number(req.durationMinutes) || 45));
  const fallback = buildFallbackLessonPlan(req, locale);

  const systemPrompt =
    locale === "en"
      ? "You are a senior K12 curriculum designer. Respond ONLY with a valid JSON object matching the exact schema requested, with no extra commentary."
      : "你是资深 K12 教研专家。请严格只输出一个合法 JSON 对象（不要包含多余说明文字），所有字段使用清晰规范的简体中文。";

  const userPrompt = [
    `Create a structured K12 lesson plan as JSON:`,
    `- Stage: ${req.stage}, Grade: ${req.gradeLevel}, Subject: ${req.subject}, Topic: ${req.topic}, Duration: ${duration} minutes.`,
    req.additionalContext ? `- Teacher notes / context: ${req.additionalContext}` : "",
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
  req: GenerateAssignmentAIRequest,
): Promise<GenerateAssignmentAIResponse> {
  const locale: Locale = req.locale === "en" ? "en" : "zh-CN";
  const fallback = buildFallbackAssignment(req, locale);

  const systemPrompt =
    locale === "en"
      ? "You are a K12 assessment specialist. Respond ONLY with a valid JSON object matching the schema."
      : "你是 K12 命题与评价专家。请严格只输出合法 JSON 对象，不要包含额外文字。";

  const userPrompt = [
    `Generate a K12 ${req.assignmentType === "quiz" ? "quiz" : "homework assignment"} as JSON:`,
    `- Grade: ${req.gradeLevel}, Subject: ${req.subject}, Topic: ${req.topic}, Questions: ${req.questionCount ?? 3}, Max Score: ${req.maxScore ?? 100}.`,
    `Schema: {"titleZh":"string","titleEn":"string","descriptionZh":"string","descriptionEn":"string","questions":[{"id":"q_1","prompt":"string","points":number,"type":"short-answer"|"multiple-choice"|"problem-solving","answerKey":"string"}],"rubric":[{"criterion":"string","maxPoints":number,"description":"string"}]}`,
  ].join("\n");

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
  if (locale === "en") {
    const stepText = ctx.requestHint
      ? `Here is a Level-${ctx.hintLevel} Socratic hint to nudge you forward without giving away the final answer:`
      : `Great question! Let's work through ${topic} together step by step instead of jumping straight to the final answer:`;
    return [
      stepText,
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
    "",
    `1. **圈出已知条件**：结合你刚才提到的「${ctx.studentMessage.slice(0, 48)}」，题目里最关键的已知条件或限制是什么？`,
    `2. **联想核心规律**：在「${topic}」中，哪一条定义、性质或公式正好把已知条件和目标联系起来？`,
    `3. **试着迈出第一步**：你可以先告诉我第一步你想怎么列式或判断，我们一起往下推进！`,
  ].join("\n");
}

export async function generateSocraticTutorReply(
  registry: AIProviderRegistry,
  ctx: SocraticTutorAIContext,
): Promise<SocraticTutorAIResult> {
  const locale: Locale = ctx.locale === "en" ? "en" : "zh-CN";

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
  const messages: AIMessage[] = [
    { role: "system", content: systemPrompt },
    ...recentHistory,
    { role: "user", content: ctx.studentMessage },
  ];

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
