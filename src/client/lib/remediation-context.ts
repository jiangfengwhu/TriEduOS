import type {
  AssignmentQuestion,
  AssignmentQuestionAnalyticsResponse,
  ClassFrequentMistakeItem,
  ClassMistakesAnalyticsResponse,
  LessonPlanToAssignmentDraft,
  Locale,
  QuestionAnalyticsItem,
  RemediationLessonContext,
  RemediationMistakeItem,
} from "../../shared/types";

/**
 * 兼容旧版纯字符串 topic 与新版结构化 RemediationLessonContext。
 */
export function normalizeRemediationContext(
  input: RemediationLessonContext | string,
  fallbackClassId?: string,
): RemediationLessonContext {
  if (typeof input === "string") {
    return {
      topic: input.trim(),
      classId: fallbackClassId || undefined,
    };
  }
  return {
    ...input,
    topic: input.topic.trim(),
    classId: input.classId || fallbackClassId || undefined,
  };
}

/**
 * 从逐题分析结果构造完整结构化补救上下文（不再截断题干至 24 字）。
 */
export function buildQuestionAnalyticsRemediationContext(
  data: AssignmentQuestionAnalyticsResponse,
  targetQuestion?: QuestionAnalyticsItem,
  fallbackClassId?: string,
): RemediationLessonContext {
  const selectedQuestions: QuestionAnalyticsItem[] = targetQuestion
    ? [targetQuestion]
    : data.questions
        .filter((q) => q.scoreRate === null || q.scoreRate === undefined || q.scoreRate < 80)
        .slice(0, 5);

  const effectiveQuestions =
    selectedQuestions.length > 0 ? selectedQuestions : data.questions.slice(0, 3);

  const frequentMistakes: RemediationMistakeItem[] = effectiveQuestions.map((q) => {
    const reasons: string[] = [];
    if (q.mostConfusingDistractor) {
      reasons.push(`最高干扰项：${q.mostConfusingDistractor}`);
    }
    if (q.subjectiveErrorSummary && q.subjectiveErrorSummary.length > 0) {
      reasons.push(...q.subjectiveErrorSummary.slice(0, 2));
    }
    return {
      id: q.questionId,
      questionIndex: q.index,
      prompt: q.prompt,
      scoreRate: q.scoreRate,
      mostConfusingDistractor: q.mostConfusingDistractor ?? null,
      errorReasons: reasons,
    };
  });

  const topic = targetQuestion
    ? `${data.titleZh} 第${targetQuestion.index}题专项讲评`
    : `${data.titleZh} 低得分率错题专题讲评`;

  return {
    topic,
    classId: data.classId || fallbackClassId || undefined,
    textbookId: data.textbookId ?? null,
    chapterId: data.chapterId ?? null,
    sourceAssignmentId: data.assignmentId,
    sourceLabel: data.titleZh,
    knowledgePoints: data.knowledgePoints ?? [],
    frequentMistakes,
  };
}

/**
 * 将结构化补救上下文整理为 AI 备课补充备注文本（保留完整题干与干扰项/错因）。
 */
export function formatRemediationAdditionalContext(
  ctx: RemediationLessonContext,
  locale: Locale,
): string {
  const zh = locale === "zh-CN";
  const lines: string[] = [];

  if (ctx.sourceLabel) {
    lines.push(zh ? `【补救来源】${ctx.sourceLabel}` : `[Remediation Source] ${ctx.sourceLabel}`);
  }
  if (ctx.knowledgePoints && ctx.knowledgePoints.length > 0) {
    lines.push(
      zh
        ? `【重点补救知识点】${ctx.knowledgePoints.join("、")}`
        : `[Target Knowledge Points] ${ctx.knowledgePoints.join(", ")}`,
    );
  }
  if (ctx.frequentMistakes && ctx.frequentMistakes.length > 0) {
    lines.push(zh ? "【重点讲评错题清单】" : "[Priority Mistakes to Review]");
    ctx.frequentMistakes.forEach((m, idx) => {
      const metaParts: string[] = [];
      if (m.questionIndex !== undefined) {
        metaParts.push(zh ? `第${m.questionIndex}题` : `Q${m.questionIndex}`);
      }
      if (m.knowledgePoint) {
        metaParts.push(m.knowledgePoint);
      }
      if (m.scoreRate !== null && m.scoreRate !== undefined) {
        metaParts.push(zh ? `得分率 ${m.scoreRate.toFixed(1)}%` : `Score rate ${m.scoreRate.toFixed(1)}%`);
      }
      if (m.studentCount && m.studentCount > 0) {
        metaParts.push(zh ? `${m.studentCount}人未掌握` : `${m.studentCount} students unmastered`);
      }
      const header = metaParts.length > 0 ? `（${metaParts.join(" · ")}）` : "";
      lines.push(`${idx + 1}. ${header}${m.prompt}`);
      if (m.mostConfusingDistractor) {
        lines.push(
          zh
            ? `   - 最高干扰项：${m.mostConfusingDistractor}`
            : `   - Top distractor: ${m.mostConfusingDistractor}`,
        );
      }
      const extraReasons = (m.errorReasons ?? []).filter(
        (r) => !m.mostConfusingDistractor || !r.includes(m.mostConfusingDistractor),
      );
      if (extraReasons.length > 0) {
        lines.push(
          zh
            ? `   - 常见错因：${extraReasons.join("；")}`
            : `   - Common errors: ${extraReasons.join("; ")}`,
        );
      }
    });
  }
  return lines.join("\n").trim();
}

/**
 * 智能识别高频错题对应的题目类型与选项，避免全部硬编码为 short-answer。
 */
export function inferQuestionTypeFromMistake(
  mistake: ClassFrequentMistakeItem,
): { type: AssignmentQuestion["type"]; options?: string[] } {
  const text = mistake.questionText || "";
  const answer = (mistake.correctAnswer || "").trim();

  // 判断题特征
  if (
    /^(判断|对错|正确|错误|true|false)/i.test(text) ||
    /^(对|错|正确|错误|T|F|true|false)$/i.test(answer)
  ) {
    return {
      type: "true_false",
      options: ["正确", "错误"],
    };
  }

  // 选择题选项提取（例如 "A. xxx B. xxx C. xxx D. xxx" 或换行选项）
  const optionMatches = text.match(/(?:^|[\s\n])([A-F])[.、．:：\s]+([^\nA-F]+)/g);
  if (optionMatches && optionMatches.length >= 2) {
    const options = optionMatches.map((m) => m.trim());
    const isMulti = /^[A-F]{2,}$/i.test(answer.replace(/[\s,，、]/g, "")) || /多选/.test(text);
    return {
      type: isMulti ? "multiple_choice" : "single_choice",
      options,
    };
  }

  // 解答题/计算题/证明题特征
  if (/(计算|求证|证明|解答|画图|应用题|写出.*过程)/.test(text) || mistake.difficulty === "hard") {
    return { type: "problem-solving" };
  }

  return { type: "short-answer" };
}

export interface BuildClassMistakesAssignmentDraftOptions {
  analytics: ClassMistakesAnalyticsResponse;
  mistakes: ClassFrequentMistakeItem[];
  audience: "class" | "unmastered";
  locale: Locale;
  titlePrefix?: string;
}

/**
 * 复用 LessonPlanToAssignmentDraft 契约，将全班高频错题一键转换为讲评卷/巩固作业草稿。
 * 支持保留多题型结构，并支持面向全班或未掌握学生分组发布。
 */
export function buildClassMistakesAssignmentDraft({
  analytics,
  mistakes,
  audience,
  locale,
  titlePrefix,
}: BuildClassMistakesAssignmentDraftOptions): LessonPlanToAssignmentDraft {
  const zh = locale === "zh-CN";
  const selected = mistakes.slice(0, 8);
  const ptsEach = selected.length > 0 ? Math.max(5, Math.floor(100 / selected.length)) : 20;

  const questions: AssignmentQuestion[] = selected.map((m, idx) => {
    const inferred = inferQuestionTypeFromMistake(m);
    const kpPrefix = m.knowledgePoint ? `[${m.knowledgePoint}] ` : "";
    const reasonSuffix =
      m.errorReasons.length > 0
        ? zh
          ? `\n（讲评提示：注意避免「${m.errorReasons[0]}」）`
          : `\n(Review hint: avoid "${m.errorReasons[0]}")`
        : "";
    return {
      id: `q_cm_${idx + 1}_${m.id.slice(-4) || idx}`,
      type: inferred.type,
      prompt: `${kpPrefix}${m.questionText}${reasonSuffix}`,
      points: ptsEach,
      ...(inferred.options ? { options: inferred.options } : {}),
      ...(m.correctAnswer ? { answerKey: m.correctAnswer } : {}),
    };
  });

  const kpSet = new Set<string>();
  let textbookId: string | null = null;
  let chapterId: string | null = null;
  const studentIdSet = new Set<string>();

  for (const m of selected) {
    if (m.knowledgePoint) kpSet.add(m.knowledgePoint);
    if (!textbookId && m.textbookId) textbookId = m.textbookId;
    if (!chapterId && m.chapterId) chapterId = m.chapterId;
    for (const sid of m.studentIds ?? []) {
      if (sid) studentIdSet.add(sid);
    }
  }

  const classLabel = zh
    ? analytics.className || analytics.classNameEn || "本班"
    : analytics.classNameEn || analytics.className || "Class";
  const baseTitleZh = titlePrefix
    ? `${titlePrefix} · 错题讲评与巩固作业`
    : `${classLabel} 高频错题讲评卷`;
  const baseTitleEn = titlePrefix
    ? `${titlePrefix} · Mistake Review & Practice`
    : `${classLabel} High-Frequency Mistake Review`;

  const descriptionZh =
    audience === "unmastered"
      ? `基于 ${classLabel} 近期高频错题自动生成（共 ${questions.length} 题，已定向筛选 ${studentIdSet.size} 名未掌握学生），请先回顾错因再完成巩固练习。`
      : `基于 ${classLabel} 全班高频错题自动生成（共 ${questions.length} 题，面向全班发布），用于课堂讲评与共性易错点巩固。`;

  return {
    titleZh: baseTitleZh,
    titleEn: baseTitleEn,
    descriptionZh,
    subject: analytics.classSubject || selected[0]?.subject || undefined,
    textbookId,
    chapterId,
    knowledgePoints: Array.from(kpSet),
    questions,
    targetClassId: analytics.classId,
    ...(audience === "unmastered" && studentIdSet.size > 0
      ? { targetStudentIds: Array.from(studentIdSet) }
      : {}),
  };
}
