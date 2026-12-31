import type { WorkspaceRole } from "@shared/types";

export interface HelpArticle {
  id: string;
  role: WorkspaceRole | "all";
  kind: "quickstart" | "faq";
  title: string;
  summary: string;
  steps: string[];
  keywords: string[];
  tabIds?: string[];
  targetTab?: string;
}

export interface ShortcutItem {
  id: string;
  keys: string[];
  label: string;
  description: string;
  roles: WorkspaceRole[];
}

export interface TeacherOnboardingStep {
  id: string;
  title: string;
  description: string;
  targetTab: string;
  actionLabel: string;
}

export const TEACHER_ONBOARDING_STEPS: readonly TeacherOnboardingStep[] = [
  {
    id: "create-class",
    title: "1. 创建教学班级并获取入班码",
    description: "在「班级名册」创建本学期班级，自动生成学生入班码与家长绑定码，支持批量导入名册。",
    targetTab: "classes",
    actionLabel: "前往班级名册",
  },
  {
    id: "setup-timetable",
    title: "2. 排定周课表与节次",
    description: "在「课表备课」维护周课表与教案进度，课堂点名与随堂记录将自动关联对应课程节次。",
    targetTab: "timetable",
    actionLabel: "前往课表备课",
  },
  {
    id: "publish-assignment",
    title: "3. 布置首份作业或在线测验",
    description: "在「作业批改」支持 AI 辅助出题、附件拍照上传与草稿自动防丢保护，一键下发全班。",
    targetTab: "assignments",
    actionLabel: "前往作业批改",
  },
  {
    id: "grade-and-gradebook",
    title: "4. 批改打分与教务成绩册联动",
    description: "逐题红笔批改或直接在「教务成绩册」快捷录入分数；弱网断网时打分将自动暂存并在联网后同步。",
    targetTab: "gradebook",
    actionLabel: "前往成绩册",
  },
  {
    id: "homeschool-message",
    title: "5. 发布班级公告与家校私信沟通",
    description: "在「家校通讯」向家长发布带已读回执的公告或一对一书信沟通，建立常态化家校反馈闭环。",
    targetTab: "messages",
    actionLabel: "前往家校通讯",
  },
];

export const HELP_ARTICLES: readonly HelpArticle[] = [
  // ---- Teacher ----
  {
    id: "teacher-qs-grading-offline",
    role: "teacher",
    kind: "quickstart",
    title: "教室弱网批改打分与自动同步",
    summary: "教室无线网络短时中断时，批改打分与成绩册录入会自动暂存本地，恢复联网后按顺序自动同步。",
    steps: [
      "在「作业批改」或「教务成绩册」正常录入分数与评语并点击保存。",
      "若设备处于离线状态，顶栏下方会显示离线状态栏，并将本次批改安全写入本地同步队列。",
      "恢复联网后系统将自动重放队列；您也可点击状态栏展开队列抽屉查看进度、单条重试或取消。",
    ],
    keywords: ["批改", "打分", "成绩册", "离线", "断网", "弱网", "同步", "队列", "gradebook"],
    tabIds: ["assignments", "gradebook"],
    targetTab: "assignments",
  },
  {
    id: "teacher-qs-class-roster",
    role: "teacher",
    kind: "quickstart",
    title: "快速建班、导入学生与发放认领码",
    summary: "三步完成新学期开班，支持 Excel/文本批量导入学生并生成学生认领码与家长绑定码。",
    steps: [
      "进入「班级名册」点击新建班级，填写年级、学科与班级名称。",
      "使用批量导入功能录入学生姓名与学号，系统自动分配唯一认领凭证。",
      "将班级码或认领清单分享给学生与家长，即可完成家校关系自动关联。",
    ],
    keywords: ["建班", "开班", "名册", "导入", "认领码", "学生", "入班码"],
    tabIds: ["classes", "overview"],
    targetTab: "classes",
  },
  {
    id: "teacher-qs-homeschool-comm",
    role: "teacher",
    kind: "quickstart",
    title: "班级公告已读回执与家校书信",
    summary: "发布支持回执追踪的班级公告，或与指定家长开展一对一私信沟通。",
    steps: [
      "在「家校通讯」可切换「公开班级公告」与「家校私信」两个视图。",
      "发布公告后可随时查看未读家长名单并一键温和催读。",
      "弱网下发送的一对一私信会自动进入离线队列，联网后自动投递且不重复发送。",
    ],
    keywords: ["公告", "回执", "私信", "家校", "家长", "通知", "留言"],
    tabIds: ["messages"],
    targetTab: "messages",
  },
  {
    id: "teacher-faq-draft-guard",
    role: "teacher",
    kind: "faq",
    title: "编辑作业或教案时页面刷新了，内容会丢吗？",
    summary: "不会。系统已为教师出题与备课表单启用按账号与学校隔离的本地草稿自动保护。",
    steps: [
      "编辑过程中草稿会实时暂存于当前浏览器本地存储，不会与其他登录账号串扰。",
      "重新打开对应编辑抽屉时系统会自动恢复未发布草稿，正式发布成功后自动清理。",
    ],
    keywords: ["草稿", "刷新", "丢失", "作业", "教案", "恢复"],
    tabIds: ["assignments", "timetable"],
    targetTab: "assignments",
  },
  {
    id: "teacher-faq-ai-assistant",
    role: "teacher",
    kind: "faq",
    title: "如何使用全局个人助手与自定义斜杠指令？",
    summary: "按下 ⌘J / Ctrl+J 随时唤起全局个人助手，支持感知当前班级与作业上下文。",
    steps: [
      "点击顶栏「AI 助手」按钮或按下快捷键 ⌘J / Ctrl+J 展开全局个人助手。",
      "在输入框键入 / 可快速调用内置与自定义教学模板（如梳理板书、汇总未交作业）。",
      "涉及修改教务数据的动作均需教师人工审批确认，确保安全可控。",
    ],
    keywords: ["AI", "助手", "指令", "模板", "斜杠", "备课", "批改"],
    tabIds: ["overview", "assignments", "timetable"],
  },

  // ---- Student ----
  {
    id: "student-qs-submit-homework",
    role: "student",
    kind: "quickstart",
    title: "在线答题、拍照交作业与断网暂存",
    summary: "支持客观题作答、主观题文本输入与拍照上传，自习室弱网提交也不丢答案。",
    steps: [
      "进入「我的作业」选择待完成作业，填写答案或上传手写作业照片。",
      "答题过程中草稿自动本地保存；若提交时短暂断网，文本与选择题答案会自动进入本地待同步队列。",
      "网络恢复后系统将自动完成提交，无需重复重写。",
    ],
    keywords: ["交作业", "提交", "作业", "答题", "离线", "断网", "拍照"],
    tabIds: ["assignments", "overview"],
    targetTab: "assignments",
  },
  {
    id: "student-qs-focus-mode",
    role: "student",
    kind: "quickstart",
    title: "开启专注学习模式，减少界面干扰",
    summary: "自习或刷题时可开启专注降噪模式，自动收起侧边目录与角标红点。",
    steps: [
      "在「学习书桌」或「我的作业」点击专注模式开关即可进入低干扰界面。",
      "需要切换栏目时，点击顶栏「退出专注」按钮即可恢复完整导航。",
    ],
    keywords: ["专注", "免打扰", "降噪", "自习", "侧边栏"],
    tabIds: ["overview", "assignments"],
    targetTab: "overview",
  },
  {
    id: "student-faq-mistakes",
    role: "student",
    kind: "faq",
    title: "错题本如何自动收录并安排复习？",
    summary: "作业批改完成后可一键将错题收录进错题本，系统基于 FSRS 间隔重复算法安排复习节奏。",
    steps: [
      "在已批改作业详情中点击「一键收录错题到错题本」。",
      "进入「错题复习」即可按到期优先级练习，并随时唤起苏格拉底 AI 导学循序渐进启发思路。",
    ],
    keywords: ["错题", "复习", "FSRS", "导学", "苏格拉底", "收录"],
    tabIds: ["mistakes", "assignments"],
    targetTab: "mistakes",
  },
  {
    id: "student-faq-exam-lock",
    role: "student",
    kind: "faq",
    title: "为什么限时测验期间 AI 助手被锁定了？",
    summary: "为保障测验公平性，进入限时测验后系统会自动暂时锁定 AI 助手与快捷 AI 指令。",
    steps: [
      "交卷或测验倒计时结束后，AI 助手会自动解除锁定，可用于考后复盘与错题讲解。",
    ],
    keywords: ["考试", "测验", "锁定", "AI", "限时"],
    tabIds: ["assignments"],
  },

  // ---- Parent ----
  {
    id: "parent-qs-weekly-overview",
    role: "parent",
    kind: "quickstart",
    title: "一分钟看懂孩子本周学习进展",
    summary: "在「伴学手账」与「成长周报」以温暖低焦虑方式查看亮点进展、待关注事项与鼓励建议。",
    steps: [
      "打开「伴学手账」即可查看今日作业完成情况、近期公告与最新课堂亮点。",
      "进入「成长周报」可阅读每周结构化总结，并一键向孩子发送居家鼓励便签。",
    ],
    keywords: ["周报", "手账", "进展", "亮点", "鼓励", "孩子"],
    tabIds: ["overview", "weekly-report"],
    targetTab: "overview",
  },
  {
    id: "parent-qs-homeschool-message",
    role: "parent",
    kind: "quickstart",
    title: "给老师留言与弱网自动重发",
    summary: "在「家校消息」可直接向班主任或任课老师留言、沟通请假或反馈居家情况。",
    steps: [
      "进入「家校消息」选择对应老师，输入留言内容点击发送。",
      "若在地铁、电梯或居家弱网环境下发送，消息会自动暂存到本地队列，恢复联网后自动投递。",
    ],
    keywords: ["留言", "消息", "老师", "请假", "家校", "弱网", "离线"],
    tabIds: ["messages"],
    targetTab: "messages",
  },
  {
    id: "parent-faq-multi-child",
    role: "parent",
    kind: "faq",
    title: "家里有多个孩子如何切换查看？",
    summary: "在伴学工作台顶部可直接切换已绑定的孩子档案，课表、作业与家校消息自动同步切换。",
    steps: [
      "点击工作台顶部的孩子切换胶囊，即可无缝查看不同孩子的学习与公告动态。",
      "如需绑定新孩子，可在设置或联系班主任获取孩子的家长绑定码。",
    ],
    keywords: ["多孩", "切换", "绑定", "孩子", "档案"],
    tabIds: ["overview", "timetable"],
    targetTab: "overview",
  },

  // ---- Shared ----
  {
    id: "all-faq-offline-conflict",
    role: "all",
    kind: "faq",
    title: "离线队列提示「需重新登录 (401)」或「数据冲突 (409)」怎么办？",
    summary: "系统绝不会静默丢弃您的输入，会暂停该条目并保留内容，等待您确认后再处理。",
    steps: [
      "遇到 401 登录态失效：重新登录当前账号后，打开离线同步队列抽屉点击「重试」即可继续同步。",
      "遇到 409 数据冲突：说明服务端数据已被其他终端修改，建议核对最新内容后再决定点击「重试」或「取消」。",
    ],
    keywords: ["401", "409", "冲突", "重新登录", "失败", "重试", "离线", "队列", "同步"],
    tabIds: ["assignments", "gradebook", "messages"],
  },
  {
    id: "all-faq-multi-account",
    role: "all",
    kind: "faq",
    title: "教室公用电脑如何安全切换账号？",
    summary: "左下角账户菜单支持多账号一键切换；离线队列与草稿均按账号和学校严格隔离。",
    steps: [
      "点击左下角头像打开账户菜单即可切换已保存账号，其他账号的离线暂存队列会自动隐藏不串扰。",
      "公共设备使用完毕后，点击「退出全部已保存账号」将同时清空本机暂存队列，保障隐私安全。",
    ],
    keywords: ["账号", "切换", "公用", "安全", "退出", "隔离", "隐私"],
    tabIds: ["overview"],
  },
];

export const KEYBOARD_SHORTCUTS: readonly ShortcutItem[] = [
  {
    id: "sc-command-palette",
    keys: ["⌘", "K"],
    label: "打开全局搜索与快捷命令面板",
    description: "Windows / Linux 请按 Ctrl + K，快速检索班级、作业、错题、公告与高频操作",
    roles: ["teacher", "student", "parent"],
  },
  {
    id: "sc-global-assistant",
    keys: ["⌘", "J"],
    label: "展开或收起全局个人助手",
    description: "Windows / Linux 请按 Ctrl + J，跨活页连续对话不中断",
    roles: ["teacher", "student", "parent"],
  },
  {
    id: "sc-help-feedback",
    keys: ["⌘", "/"],
    label: "打开帮助中心、快捷键速查与问题反馈",
    description: "Windows / Linux 请按 Ctrl + /，随时查阅当前活页指引或提交反馈",
    roles: ["teacher", "student", "parent"],
  },
  {
    id: "sc-escape",
    keys: ["Esc"],
    label: "关闭当前抽屉、弹窗或命令面板",
    description: "快速回到当前主工作区继续操作",
    roles: ["teacher", "student", "parent"],
  },
];

export interface SearchHelpResult {
  article: HelpArticle;
  isPinnedForTab: boolean;
  score: number;
}

/**
 * Filters and ranks role-appropriate help articles by fuzzy keyword query and activeTab relevance.
 * Runs synchronously in < 1ms on the client.
 */
export function searchHelpArticles(
  role: WorkspaceRole,
  activeTab: string,
  rawQuery: string,
): SearchHelpResult[] {
  const normalizedQuery = rawQuery.trim().toLowerCase();
  const tokens = normalizedQuery
    ? normalizedQuery.split(/\s+/).filter(Boolean)
    : [];

  const candidates = HELP_ARTICLES.filter(
    (article) => article.role === role || article.role === "all",
  );

  const results: SearchHelpResult[] = [];
  for (const article of candidates) {
    const isPinnedForTab =
      Boolean(activeTab) &&
      Array.isArray(article.tabIds) &&
      article.tabIds.includes(activeTab);

    if (tokens.length === 0) {
      let baseScore = article.role === role ? 20 : 10;
      if (isPinnedForTab) baseScore += 50;
      if (article.kind === "quickstart") baseScore += 5;
      results.push({ article, isPinnedForTab, score: baseScore });
      continue;
    }

    const titleLower = article.title.toLowerCase();
    const summaryLower = article.summary.toLowerCase();
    const keywordsLower = article.keywords.join(" ").toLowerCase();
    const stepsLower = article.steps.join(" ").toLowerCase();
    const haystack = `${titleLower} ${summaryLower} ${keywordsLower} ${stepsLower}`;

    let matchedAll = true;
    let score = 0;

    for (const token of tokens) {
      if (titleLower.includes(token)) {
        score += 30;
      } else if (keywordsLower.includes(token)) {
        score += 20;
      } else if (summaryLower.includes(token)) {
        score += 12;
      } else if (stepsLower.includes(token)) {
        score += 6;
      } else if (isSubsequenceMatch(token, haystack)) {
        score += 3;
      } else {
        matchedAll = false;
        break;
      }
    }

    if (!matchedAll) continue;
    if (isPinnedForTab) score += 15;
    if (article.role === role) score += 5;
    results.push({ article, isPinnedForTab, score });
  }

  results.sort((a, b) => b.score - a.score);
  return results;
}

function isSubsequenceMatch(needle: string, haystack: string): boolean {
  if (needle.length < 2) return false;
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) {
      ni++;
    }
  }
  return ni === needle.length;
}

const TEACHER_ONBOARDING_STORAGE_PREFIX = "trieduos:teacher-onboarding-checklist:";

export interface TeacherOnboardingWorkspaceSignals {
  classCount: number;
  timetableOrAttendanceCount: number;
  assignmentCount: number;
  gradedAssignmentCount: number;
  announcementOrMessageCount: number;
}

/**
 * 从工作台真实数据摘要中提取教师开班初始化进度信号，避免已成熟班级始终展示 0 / 5。
 */
export function deriveTeacherOnboardingSignalsFromWorkspace(
  workspace?: {
    classes?: ReadonlyArray<unknown> | null;
    courses?: ReadonlyArray<unknown> | null;
    attendance?: ReadonlyArray<unknown> | null;
    assignments?: ReadonlyArray<{
      releasedGradedCount?: number;
      draftGradedCount?: number;
      gradesReleasedAt?: string | null;
    }> | null;
    announcements?: ReadonlyArray<unknown> | null;
    messages?: ReadonlyArray<unknown> | null;
  } | null,
): TeacherOnboardingWorkspaceSignals | null {
  if (!workspace) return null;
  const classes = workspace.classes ?? [];
  const courses = workspace.courses ?? [];
  const attendance = workspace.attendance ?? [];
  const assignments = workspace.assignments ?? [];
  const announcements = workspace.announcements ?? [];
  const messages = workspace.messages ?? [];
  const gradedAssignmentCount = assignments.filter(
    (item) =>
      (item.releasedGradedCount ?? 0) > 0 ||
      (item.draftGradedCount ?? 0) > 0 ||
      Boolean(item.gradesReleasedAt),
  ).length;

  return {
    classCount: classes.length,
    timetableOrAttendanceCount: courses.length + attendance.length,
    assignmentCount: assignments.length,
    gradedAssignmentCount,
    announcementOrMessageCount: announcements.length + messages.length,
  };
}

/**
 * 将工作台真实数据信号映射为 5 项开班初始化检查清单的自动完成状态。
 */
export function deriveTeacherOnboardingAutoCompletion(
  signals?: TeacherOnboardingWorkspaceSignals | null,
): Record<string, boolean> {
  if (!signals) return {};
  return {
    "create-class": signals.classCount > 0,
    "setup-timetable": signals.timetableOrAttendanceCount > 0,
    "publish-assignment": signals.assignmentCount > 0,
    "grade-and-gradebook": signals.gradedAssignmentCount > 0,
    "homeschool-message": signals.announcementOrMessageCount > 0,
  };
}

/**
 * 合并用户手动勾选/取消记录与工作台自动检测状态：
 * - 用户显式操作过的条目（存在于 stored 中）以用户手动持久化结果为准；
 * - 未手动覆盖的条目自动继承真实工作台的完成状态。
 */
export function mergeTeacherOnboardingProgress(
  stored: Record<string, boolean>,
  autoCompleted: Record<string, boolean>,
): Record<string, boolean> {
  const merged: Record<string, boolean> = {};
  for (const step of TEACHER_ONBOARDING_STEPS) {
    if (Object.prototype.hasOwnProperty.call(stored, step.id)) {
      merged[step.id] = Boolean(stored[step.id]);
    } else {
      merged[step.id] = Boolean(autoCompleted[step.id]);
    }
  }
  return merged;
}

export interface ResolvedTeacherOnboardingStepItem {
  step: TeacherOnboardingStep;
  checked: boolean;
  isAutoDetected: boolean;
}

export interface ResolvedTeacherOnboardingChecklist {
  items: ResolvedTeacherOnboardingStepItem[];
  completedCount: number;
  totalCount: number;
}

/**
 * 统一产出教师开班初始化检查清单每一项的勾选态、自动检测标记与顶部计数，
 * 确保复选框、删除线样式与顶部 X / Y 进度徽章严格共用同一份数据源。
 */
export function resolveTeacherOnboardingChecklist(
  stored: Record<string, boolean>,
  signals?: TeacherOnboardingWorkspaceSignals | null,
  preMerged?: Record<string, boolean>,
): ResolvedTeacherOnboardingChecklist {
  const autoCompleted = deriveTeacherOnboardingAutoCompletion(signals);
  const merged = preMerged ?? mergeTeacherOnboardingProgress(stored, autoCompleted);
  const items: ResolvedTeacherOnboardingStepItem[] = TEACHER_ONBOARDING_STEPS.map((step) => {
    const hasManualOverride = Object.prototype.hasOwnProperty.call(stored, step.id);
    const checked = Boolean(merged[step.id]);
    const isAutoDetected = !hasManualOverride && checked && Boolean(autoCompleted[step.id]);
    return {
      step,
      checked,
      isAutoDetected,
    };
  });
  const completedCount = items.filter((item) => item.checked).length;
  return {
    items,
    completedCount,
    totalCount: items.length,
  };
}

export function loadTeacherOnboardingProgress(
  userId: string,
  schoolId: string,
): Record<string, boolean> {
  if (typeof window === "undefined") return {};
  try {
    const key = `${TEACHER_ONBOARDING_STORAGE_PREFIX}${userId || "anon"}:${schoolId || "default"}`;
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "boolean") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveTeacherOnboardingProgress(
  userId: string,
  schoolId: string,
  progress: Record<string, boolean>,
): void {
  if (typeof window === "undefined") return;
  try {
    const key = `${TEACHER_ONBOARDING_STORAGE_PREFIX}${userId || "anon"}:${schoolId || "default"}`;
    window.localStorage.setItem(key, JSON.stringify(progress));
  } catch {
    // ignore storage quota errors
  }
}
