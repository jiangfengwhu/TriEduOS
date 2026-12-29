import type {
  AssignmentQuestion,
  AssignmentQuestionAnalyticsResponse,
  ClassFrequentMistakeItem,
  ClassMistakesAnalyticsResponse,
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
