import type { AgentContextPayload, Locale, WorkspaceRole } from "../../shared/types";

export function buildTeacherQuickPrompts(
  context: AgentContextPayload,
  locale: Locale,
): string[] {
  const cls = context.className?.trim();
  const clsPrefixZh = cls ? `「${cls}」` : "当前班级";
  const clsPrefixEn = cls ? `"${cls}"` : "the current class";
  const isEn = locale === "en";

  switch (context.activeTab) {
    case "lesson-prep":
      return isEn
        ? [
            `Generate a 45-minute structured lesson plan for ${clsPrefixEn} and save it after my review`,
            `Search textbooks & courseware documents for ${clsPrefixEn} to suggest differentiated exercises`,
          ]
        : [
            `为${clsPrefixZh}生成一份 45 分钟分层教案，确认后帮我保存到备课室`,
            `检索${clsPrefixZh}关联的教材与课件资料，提炼本节重难点与分层练习`,
          ];
    case "grading":
      return isEn
        ? [
            `Check ungraded and missing submissions for ${clsPrefixEn} assignments`,
            `Summarize common error patterns and draft encouraging grading feedback for ${clsPrefixEn}`,
          ]
        : [
            `查询${clsPrefixZh}作业的提交明细，列出待批改与未提交学生名单`,
            `帮我针对${clsPrefixZh}未交作业起草提醒，并总结近期常见错因`,
          ];
    case "classes":
      return isEn
        ? [
            `Analyze ${clsPrefixEn} gradebook distribution, pass rate, and at-risk students`,
            `List ${clsPrefixEn} students and linked parents for targeted follow-up`,
          ]
        : [
            `分析${clsPrefixZh}的成绩分布、平均分、及格率与需重点关注学生名单`,
            `查询${clsPrefixZh}学生与已绑定家长名册，方便定向家校沟通`,
          ];
    case "admin":
      return isEn
        ? [
            `List pending leave requests and unread announcement receipts for ${clsPrefixEn}`,
            `Check ${clsPrefixEn} timetable and summarize recent attendance anomalies`,
          ]
        : [
            `查看${clsPrefixZh}待审批请假单与班级公告未读家长统计`,
            `汇总${clsPrefixZh}本周课表安排及近期考勤异常情况`,
          ];
    case "messages":
      return isEn
        ? [
            `Find linked parent contacts in ${clsPrefixEn} and draft a warm progress update`,
            `Check unread notifications and pending home-school follow-ups`,
          ]
        : [
            `查询${clsPrefixZh}学生家长联系人，并起草一条温和积极的家校反馈私信`,
            `帮我梳理当前未读站内通知与需要跟进的家校事项`,
          ];
    default:
      return isEn
        ? [
            `Analyze ${clsPrefixEn} gradebook analytics and highlight students needing support`,
            `List pending leave requests and assignment submissions for ${clsPrefixEn}`,
          ]
        : [
            `帮我做一次${clsPrefixZh}学情与成绩分析，标出需要关注的学生`,
            `查看${clsPrefixZh}待审批请假单、公告未读情况与作业提交进度`,
          ];
  }
}

export function buildParentQuickPrompts(
  context: AgentContextPayload,
  locale: Locale,
): string[] {
  const child = context.studentName?.trim() || (locale === "en" ? "my child" : "孩子");
  const entities = context.entities ?? [];
  const isEn = locale === "en";

  const weakEntity = entities.find((e) => e.type === "mistake" || e.type === "knowledge_node");
  const assignmentEntity = entities.find((e) => e.type === "assignment");

  const prompts: string[] = [];

  if (weakEntity) {
    prompts.push(
      isEn
        ? `Design a gentle 10-minute home practice plan to help ${child} strengthen "${weakEntity.label}" without giving direct answers`
        : `围绕「${weakEntity.label}」为${child}设计一个 10-15 分钟低焦虑亲子伴学计划（给引导话术，不直接给答案）`,
    );
  }

  if (assignmentEntity) {
    prompts.push(
      isEn
        ? `How can I warmly guide ${child} to tackle "${assignmentEntity.label}" step by step tonight?`
        : `今晚如何温和启发${child}一步步完成「${assignmentEntity.label}」？请给 2 句鼓励开场白`,
    );
  }

  if (prompts.length < 2) {
    prompts.push(
      isEn
        ? `Review ${child}'s real-time overview (today's classes, pending homework, and weak spots) and suggest a calm evening plan`
        : `查看${child}的今日课表、待办作业和薄弱知识点，帮我安排一份轻松的晚间伴学节奏`,
    );
  }

  if (prompts.length < 2) {
    prompts.push(
      isEn
        ? `Share 3 positive ways to praise ${child}'s recent effort and keep learning confidence high`
        : `结合${child}近期学习状态，给我 3 句具体真诚的肯定与鼓励话术`,
    );
  }

  return prompts.slice(0, 2);
}

export function buildDynamicQuickPrompts(
  role: WorkspaceRole,
  context: AgentContextPayload,
  locale: Locale,
  studentFallbacks: string[],
): string[] {
  if (role === "teacher") {
    return buildTeacherQuickPrompts(context, locale);
  }
  if (role === "parent") {
    return buildParentQuickPrompts(context, locale);
  }
  return studentFallbacks;
}
