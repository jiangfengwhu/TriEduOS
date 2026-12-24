import {
  assertCanAccessDocument,
  assertCanReadClass,
  assertParentLinkedToChild,
  assertStudentTargetAccess,
} from "./guards";
import type { AgentResultCardItem, AgentToolDefinition } from "./types";
import { truncateList } from "./utils";

interface QueryStudentKnowledgeGraphInput {
  studentId?: string;
  subjectCode?: string;
  includeOerQuestions?: boolean;
  difficulty?: "easy" | "medium" | "hard";
  knowledgeNodeId?: string;
}

interface SearchTextbookCurriculumInput {
  classId?: string;
  studentId?: string;
  textbookId?: string;
  chapterId?: string;
}

interface SearchCoursewareDocumentsInput {
  documentId?: string;
  textbookId?: string;
  chapterId?: string;
  sourceType?: "textbook" | "courseware";
  attachmentKeys?: string[];
  includeAiContext?: boolean;
  maxChars?: number;
}

export const queryStudentKnowledgeGraphTool: AgentToolDefinition<QueryStudentKnowledgeGraphInput> = {
  name: "query_student_knowledge_graph",
  description: "查询学生 BKT 知识图谱掌握度，并可按知识点或难度检索配套 OER 开放练习题。",
  category: "knowledge_courseware",
  allowedRoles: ["student", "parent", "teacher", "admin"],
  riskLevel: "read",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      studentId: {
        type: "string",
        minLength: 1,
        maxLength: 64,
        description: "目标学生 ID（学生本人可省略；家长/教师/管理员需指定有权限查看的学生 ID）",
      },
      subjectCode: { type: "string", minLength: 1, maxLength: 32, description: "学科代码，如 math、physics" },
      includeOerQuestions: { type: "boolean", description: "是否同时检索配套 OER 练习题" },
      difficulty: { type: "string", enum: ["easy", "medium", "hard"], description: "OER 题目难度筛选" },
      knowledgeNodeId: { type: "string", minLength: 1, maxLength: 64, description: "按知识点 ID 筛选 OER 题目" },
    },
  },
  async guard(input, ctx) {
    await assertStudentTargetAccess(ctx, input.studentId);
  },
  async execute(input, ctx) {
    const targetStudent = await assertStudentTargetAccess(ctx, input.studentId);
    const graph = await ctx.services.knowledgeOer.getStudentKnowledgeGraph(
      targetStudent,
      input.subjectCode,
    );

    const oerQuestions = input.includeOerQuestions
      ? await ctx.services.knowledgeOer.listOerQuestions({
          subjectCode: input.subjectCode,
          difficulty: input.difficulty,
          knowledgeNodeId: input.knowledgeNodeId,
        })
      : [];

    const sortedNodes = [...graph.nodes].sort((a, b) => a.pKnow - b.pKnow);
    const totalNodes = sortedNodes.length;
    const masteredCount = sortedNodes.filter((n) => n.masteryBand === "mastered").length;
    const weakCount = sortedNodes.filter((n) => n.masteryBand === "weak").length;
    const avgPKnow =
      totalNodes > 0
        ? sortedNodes.reduce((acc, n) => acc + n.pKnow, 0) / totalNodes
        : 0;

    const mappedNodes: AgentResultCardItem[] = sortedNodes.map((n) => ({
      id: n.id,
      title: `${n.nameZh} (${n.subjectZh})`,
      subtitle: `掌握度 ${Math.round(n.pKnow * 100)}% · 错题 ${n.mistakeCount} 道`,
      badge: n.masteryBand,
      meta: { pKnow: Number(n.pKnow.toFixed(3)), attempts: n.attempts },
    }));

    const { items, totalCount, truncated } = truncateList(mappedNodes, ctx.maxListItems);

    return {
      cardType: "knowledge_graph",
      title: `${targetStudent.displayName} 的知识图谱掌握情况`,
      summary: `共分析 ${totalNodes} 个知识点，已掌握 ${masteredCount} 个，薄弱知识点 ${weakCount} 个${input.includeOerQuestions ? `，匹配 OER 练习题 ${oerQuestions.length} 道` : ""}。`,
      metrics: [
        { label: "知识点总数", value: totalNodes },
        { label: "已掌握", value: masteredCount, tone: "success" },
        { label: "薄弱项", value: weakCount, tone: weakCount > 0 ? "warning" : "success" },
        { label: "平均掌握度", value: `${Math.round(avgPKnow * 100)}%` },
      ],
      items,
      totalCount,
      truncated,
      data: {
        summary: { totalNodes, masteredCount, weakCount, avgPKnow },
        nodes: sortedNodes.slice(0, ctx.maxListItems),
        oerQuestions: oerQuestions.slice(0, ctx.maxListItems),
      },
    };
  },
};

export const searchTextbookCurriculumTool: AgentToolDefinition<SearchTextbookCurriculumInput> = {
  name: "search_textbook_curriculum",
  description: "检索班级或学生的教材版本绑定关系及指定教材/章节的课标与核心知识点上下文。",
  category: "knowledge_courseware",
  allowedRoles: ["teacher", "student", "parent", "admin"],
  riskLevel: "read",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      classId: { type: "string", minLength: 1, maxLength: 64, description: "可选，按班级 ID 查询教材绑定" },
      studentId: { type: "string", minLength: 1, maxLength: 64, description: "家长查询时可指定已绑定子女 ID" },
      textbookId: { type: "string", minLength: 1, maxLength: 64, description: "可选，查询指定教材上下文" },
      chapterId: { type: "string", minLength: 1, maxLength: 64, description: "可选，查询指定章节课标与要点" },
    },
  },
  async guard(input, ctx) {
    if (input.classId) {
      await assertCanReadClass(ctx, input.classId);
    }
    if (ctx.user.role === "parent" && input.studentId) {
      await assertParentLinkedToChild(ctx, input.studentId);
    }
  },
  async execute(input, ctx) {
    const bindings = await ctx.services.textbookCurriculum.listBindings(ctx.user, {
      classId: input.classId,
      studentId: input.studentId,
    });

    const chapterContext =
      input.textbookId || input.chapterId
        ? await ctx.services.textbookCurriculum.getTextbookChapterContext(
            input.textbookId,
            input.chapterId,
          )
        : null;

    const mapped: AgentResultCardItem[] = bindings.map((b) => ({
      id: b.id,
      title: `${b.textbook.titleZh} (${b.subjectZh})`,
      subtitle: `${b.className} · ${b.textbook.editionName}`,
      badge: b.textbook.semester,
      meta: { textbookId: b.textbookId, classId: b.classId },
    }));

    const { items, totalCount, truncated } = truncateList(mapped, ctx.maxListItems);

    return {
      cardType: "textbook",
      title: chapterContext
        ? `教材章节：${chapterContext.chapterTitleZh ?? chapterContext.titleZh}`
        : "教材与课程标准检索",
      summary: `共找到 ${totalCount} 条教材绑定记录${chapterContext ? `，并加载了《${chapterContext.titleZh}》课标上下文` : ""}。`,
      metrics: [
        { label: "绑定教材数", value: totalCount },
        { label: "章节上下文", value: chapterContext ? "已加载" : "未指定" },
      ],
      items,
      totalCount,
      truncated,
      data: {
        bindings: bindings.slice(0, ctx.maxListItems),
        chapterContext,
      },
    };
  },
};

export const searchCoursewareDocumentsTool: AgentToolDefinition<SearchCoursewareDocumentsInput> = {
  name: "search_courseware_documents",
  description: "检索当前用户有权访问的教材文档与课件资料，并可构建供 AI 备课/答疑使用的精简上下文。",
  category: "knowledge_courseware",
  allowedRoles: ["teacher", "student", "parent", "admin"],
  riskLevel: "read",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      documentId: { type: "string", minLength: 1, maxLength: 64, description: "可选，校验并检索指定文档 ID" },
      textbookId: { type: "string", minLength: 1, maxLength: 64, description: "按教材 ID 筛选" },
      chapterId: { type: "string", minLength: 1, maxLength: 64, description: "按章节 ID 筛选" },
      sourceType: {
        type: "string",
        enum: ["textbook", "courseware"],
        description: "文档来源类型",
      },
      attachmentKeys: {
        type: "array",
        items: { type: "string", minLength: 1, maxLength: 256 },
        maxItems: 10,
        description: "可选，指定 R2 附件 key 列表",
      },
      includeAiContext: {
        type: "boolean",
        description: "是否构建面向 AI 的课件文本摘要上下文",
      },
      maxChars: {
        type: "integer",
        minimum: 500,
        maximum: 10000,
        description: "AI 上下文最大字符预算",
      },
    },
  },
  async guard(input, ctx) {
    if (input.documentId) {
      await assertCanAccessDocument(ctx, input.documentId);
    }
  },
  async execute(input, ctx) {
    let docs = await ctx.services.documentLibrary.listDocuments(ctx.user, {
      textbookId: input.textbookId,
      chapterId: input.chapterId,
      sourceType: input.sourceType,
      r2Keys: input.attachmentKeys,
    });

    if (input.documentId) {
      docs = docs.filter((d) => d.id === input.documentId);
    }

    const aiContext = input.includeAiContext
      ? await ctx.services.documentLibrary.buildCoursewareContextForAI(ctx.user, {
          attachmentKeys: input.attachmentKeys,
          textbookId: input.textbookId,
          chapterId: input.chapterId,
          maxChars: input.maxChars,
        })
      : null;

    const mapped: AgentResultCardItem[] = docs.map((d) => ({
      id: d.id,
      title: d.filename,
      subtitle: `${d.sourceType} · ${d.parseStatus} · ${d.wordCount} 字`,
      badge: d.parseStatus,
      meta: { r2Key: d.r2Key, textbookId: d.textbookId ?? null },
    }));

    const { items, totalCount, truncated } = truncateList(mapped, ctx.maxListItems);

    return {
      cardType: "courseware",
      title: "课件与教材文档检索",
      summary: `共找到 ${totalCount} 份可访问文档${aiContext ? `，已汇总 ${aiContext.includedDocs.length} 份文档的 AI 上下文` : ""}。`,
      metrics: [
        { label: "可访问文档", value: totalCount },
        { label: "AI 上下文文档数", value: aiContext?.includedDocs.length ?? 0 },
      ],
      items,
      totalCount,
      truncated,
      data: {
        documents: docs.slice(0, ctx.maxListItems),
        aiContext,
      },
    };
  },
};

export const KNOWLEDGE_COURSEWARE_TOOLS: readonly AgentToolDefinition[] = [
  queryStudentKnowledgeGraphTool as unknown as AgentToolDefinition,
  searchTextbookCurriculumTool as unknown as AgentToolDefinition,
  searchCoursewareDocumentsTool as unknown as AgentToolDefinition,
];
