import type {
  HomeSchoolContactParent,
  TeacherMessageTemplateCategory,
  TeacherMessageTemplateItem,
} from "@shared/types";

export const MESSAGE_TEMPLATE_CATEGORIES: ReadonlyArray<{
  value: TeacherMessageTemplateCategory;
  label: string;
}> = [
  { value: "homework", label: "作业提醒" },
  { value: "leave", label: "请假确认" },
  { value: "praise", label: "表扬反馈" },
  { value: "activity", label: "活动通知" },
  { value: "general", label: "通用沟通" },
];

export const MESSAGE_TEMPLATE_PLACEHOLDERS: ReadonlyArray<{
  token: string;
  label: string;
}> = [
  { token: "{parent_name}", label: "家长姓名" },
  { token: "{student_name}", label: "学生姓名" },
  { token: "{class_name}", label: "所在班级" },
];

export const DEFAULT_K12_MESSAGE_TEMPLATES: ReadonlyArray<TeacherMessageTemplateItem> = [
  {
    id: "default-tpl-homework",
    schoolId: "builtin",
    creatorUserId: "system",
    scope: "school",
    category: "homework",
    title: "作业按时提交提醒",
    content:
      "{parent_name}您好，提醒一下{student_name}同学今天{class_name}的作业尚未提交，烦请在家督促孩子按时完成并提交，如遇到难题欢迎随时沟通。",
    isPinned: false,
    usageCount: 0,
    createdAt: "",
    updatedAt: "",
    isDefault: true,
  },
  {
    id: "default-tpl-leave",
    schoolId: "builtin",
    creatorUserId: "system",
    scope: "school",
    category: "leave",
    title: "请假登记与返校跟进",
    content:
      "{parent_name}您好，已收到{student_name}同学的请假说明并做好考勤登记。请孩子安心休养，返校后我会协助孩子补齐{class_name}落下的重点内容。",
    isPinned: false,
    usageCount: 0,
    createdAt: "",
    updatedAt: "",
    isDefault: true,
  },
  {
    id: "default-tpl-praise",
    schoolId: "builtin",
    creatorUserId: "system",
    scope: "school",
    category: "praise",
    title: "课堂积极表现表扬",
    content:
      "{parent_name}您好，向您报喜！{student_name}同学今天在{class_name}课堂上表现非常积极，思考认真、发言清晰，特此表扬，回家也请多鼓励孩子！",
    isPinned: false,
    usageCount: 0,
    createdAt: "",
    updatedAt: "",
    isDefault: true,
  },
  {
    id: "default-tpl-activity",
    schoolId: "builtin",
    creatorUserId: "system",
    scope: "school",
    category: "activity",
    title: "班级活动与家校共育通知",
    content:
      "{parent_name}您好，{class_name}近期将开展班级学习与家校共育活动，请您留意班级公告中的时间与注意事项，提前为{student_name}同学做好准备。",
    isPinned: false,
    usageCount: 0,
    createdAt: "",
    updatedAt: "",
    isDefault: true,
  },
];

export function getMessageTemplateCategoryLabel(category: string): string {
  const matched = MESSAGE_TEMPLATE_CATEGORIES.find((c) => c.value === category);
  return matched ? matched.label : "通用沟通";
}

/**
 * Replaces {student_name}, {parent_name}, and {class_name} placeholders using the active contact.
 */
export function applyMessageTemplatePlaceholders(
  content: string,
  contact: Pick<HomeSchoolContactParent, "studentName" | "parentName" | "className"> | null | undefined,
): string {
  if (!content) return "";
  const studentName = contact?.studentName?.trim() || "孩子";
  const parentName = contact?.parentName?.trim() || "家长";
  const className = contact?.className?.trim() || "本班";
  return content
    .replaceAll("{student_name}", studentName)
    .replaceAll("{parent_name}", parentName)
    .replaceAll("{class_name}", className);
}

/**
 * Merges persisted personal/school templates ahead of built-in K12 default templates.
 */
export function mergeMessageTemplatesWithDefaults(
  persisted: TeacherMessageTemplateItem[],
): TeacherMessageTemplateItem[] {
  return [...persisted, ...DEFAULT_K12_MESSAGE_TEMPLATES];
}

export function getContactKey(
  contact: Pick<HomeSchoolContactParent, "studentId" | "parentId">,
): string {
  return `${contact.studentId}:${contact.parentId}`;
}

export function filterAndSortTeacherContacts(
  contacts: HomeSchoolContactParent[],
  options: {
    searchQuery: string;
    unreadOnly: boolean;
    retainedUnreadKey?: string | null;
  },
): HomeSchoolContactParent[] {
  const q = options.searchQuery.trim().toLowerCase();
  const filtered = contacts.filter((c) => {
    if (q) {
      const matchedQuery =
        c.parentName.toLowerCase().includes(q) ||
        c.studentName.toLowerCase().includes(q) ||
        c.className.toLowerCase().includes(q);
      if (!matchedQuery) return false;
    }
    if (options.unreadOnly) {
      const key = getContactKey(c);
      if ((c.unreadCount ?? 0) <= 0 && key !== options.retainedUnreadKey) {
        return false;
      }
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    const aUnread = (a.unreadCount ?? 0) > 0 ? 1 : 0;
    const bUnread = (b.unreadCount ?? 0) > 0 ? 1 : 0;
    if (aUnread !== bUnread) return bUnread - aUnread;
    if ((b.unreadCount ?? 0) !== (a.unreadCount ?? 0)) {
      return (b.unreadCount ?? 0) - (a.unreadCount ?? 0);
    }
    return 0;
  });
}

export function findNextUnreadContact(
  contacts: HomeSchoolContactParent[],
  activeContact: HomeSchoolContactParent | null,
  searchQuery = "",
): HomeSchoolContactParent | null {
  const q = searchQuery.trim().toLowerCase();
  const unreadPool = contacts.filter((c) => {
    if ((c.unreadCount ?? 0) <= 0) return false;
    if (!q) return true;
    return (
      c.parentName.toLowerCase().includes(q) ||
      c.studentName.toLowerCase().includes(q) ||
      c.className.toLowerCase().includes(q)
    );
  });
  if (unreadPool.length === 0) return null;
  if (!activeContact) return unreadPool[0];

  const activeKey = getContactKey(activeContact);
  const currentIdx = unreadPool.findIndex((c) => getContactKey(c) === activeKey);
  if (currentIdx === -1) return unreadPool[0];
  if (unreadPool.length === 1) return unreadPool[0];
  return unreadPool[(currentIdx + 1) % unreadPool.length];
}
