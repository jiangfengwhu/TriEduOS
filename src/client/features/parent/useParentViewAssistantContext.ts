import { useEffect, useMemo, useState } from "react";
import type { AgentFocusedEntity } from "@shared/types";
import {
  useRegisterAssistantContext,
  type AssistantContextPatch,
} from "@/features/agent/GlobalAssistantContext";
import { MAX_MANUAL_ATTACHED_ENTITIES } from "@/lib/composer-commands";

export const PARENT_VIEW_CONTEXT_DEBOUNCE_MS = 180;
export const PARENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH = 160;
export const PARENT_VIEW_CONTEXT_MAX_ENTITIES = MAX_MANUAL_ATTACHED_ENTITIES; // 8

export interface ParentViewChildRef {
  studentId: string;
  displayName: string;
  className?: string | null;
  relationshipLabel?: string | null;
}

export interface ParentOverviewViewContextInput {
  view: "overview";
  child: ParentViewChildRef;
  classId?: string | null;
  classNameLabel?: string | null;
  unreadAnnouncements: readonly {
    id: string;
    title: string;
    isPinned?: boolean;
  }[];
  attendanceRate?: number | null;
  attendanceTotal?: number;
  attendancePresent?: number;
  attendanceLate?: number;
  attendanceAbsent?: number;
  assignmentTotal?: number;
  assignmentCompleted?: number;
  assignmentPendingCount?: number;
  pendingAssignments?: readonly {
    id: string;
    title: string;
    className?: string | null;
    status?: string;
  }[];
  focusedHomework?: {
    id: string;
    title: string;
    sublabel?: string | null;
  } | null;
}

export interface ParentWeeklyReportViewContextInput {
  view: "weekly-report";
  child: ParentViewChildRef;
  classId?: string | null;
  classNameLabel?: string | null;
  reportCount: number;
  activeReport?: {
    id: string;
    title?: string | null;
    periodLabel: string;
    attendanceRate?: number | null;
    completionRate?: number | null;
    highlights?: readonly string[];
    weakPoints?: readonly string[];
  } | null;
}

export interface ParentTimetableNoticesViewContextInput {
  view: "timetable";
  child: ParentViewChildRef;
  activeSection: "schedule" | "conference" | "notices";
  classId?: string | null;
  classNameLabel?: string | null;
  timetableSlotCount: number;
  unreadNoticeCount: number;
  totalNoticeCount: number;
  focusedNotice?: {
    id: string;
    title: string;
    isPinned?: boolean;
    acknowledged?: boolean;
  } | null;
  additionalNotices?: readonly {
    id: string;
    title: string;
    acknowledged?: boolean;
  }[];
  leaveSummary: {
    total: number;
    pending: number;
    approved: number;
    rejected?: number;
    latestStatusLabel?: string | null;
    latestDateRange?: string | null;
  };
}

export interface ParentMessagesViewContextInput {
  view: "messages";
  child: ParentViewChildRef;
  teacherCount: number;
  totalUnreadCount: number;
  selectedTeacher?: {
    teacherId: string;
    displayName: string;
    classId?: string | null;
    className?: string | null;
    subjects?: readonly string[];
    unreadCount: number;
    inQuietHours?: boolean;
  } | null;
}

export type ParentViewAssistantContextInput =
  | ParentOverviewViewContextInput
  | ParentWeeklyReportViewContextInput
  | ParentTimetableNoticesViewContextInput
  | ParentMessagesViewContextInput;

const SENSITIVE_TEXT_PATTERNS: readonly RegExp[] = [
  /(?:密码|口令|认领码|重置码|临时密码|token|password|claim[_\s-]?code|reset[_\s-]?token)\s*[:：=]?\s*[A-Za-z0-9._-]{4,}/gi,
  /\b1[3-9]\d{9}\b/g, // 中国大陆手机号脱敏
];

/**
 * 对家长端动态文本（标题、亮点、关注项、摘要）执行空白归一化、敏感信息脱敏与长度截断。
 */
export function sanitizeParentContextText(raw: string | null | undefined, maxLength = 48): string {
  if (!raw) return "";
  let cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  for (const pattern of SENSITIVE_TEXT_PATTERNS) {
    cleaned = cleaned.replace(pattern, "[已脱敏]");
  }
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function dedupeAndCapEntities(
  items: readonly AgentFocusedEntity[],
  maxCount = PARENT_VIEW_CONTEXT_MAX_ENTITIES,
): AgentFocusedEntity[] {
  const seen = new Set<string>();
  const result: AgentFocusedEntity[] = [];
  for (const item of items) {
    const id = item.id?.trim();
    const label = sanitizeParentContextText(item.label, 48);
    if (!id || !label) continue;
    const key = `${item.type}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const sublabel = sanitizeParentContextText(item.sublabel, 48);
    result.push({
      type: item.type,
      id,
      label,
      ...(sublabel ? { sublabel } : {}),
    });
    if (result.length >= maxCount) break;
  }
  return result;
}

function buildChildEntity(child: ParentViewChildRef): AgentFocusedEntity {
  return {
    type: "student",
    id: child.studentId,
    label: sanitizeParentContextText(child.displayName, 36) || "孩子",
    sublabel: sanitizeParentContextText(child.className || child.relationshipLabel, 36) || undefined,
  };
}

function normalizeOptionalId(raw?: string | null): string | undefined {
  const trimmed = (raw ?? "").trim();
  return trimmed ? trimmed : undefined;
}

/**
 * 纯函数：将家长端 4 个核心子视图状态构造为脱敏、定长、严格限制实体数量（≤8）的视图级 AssistantContextPatch。
 * 严格禁止写入顶层 `studentId`，以保持 ParentWorkbench 顶层子女作用域单一事实来源，避免触发 `scopeKey` 抖动。
 */
export function buildParentViewAssistantContextPatch(
  input: ParentViewAssistantContextInput,
): AssistantContextPatch {
  const childName = sanitizeParentContextText(input.child.displayName, 24) || "孩子";

  switch (input.view) {
    case "overview": {
      const classId = normalizeOptionalId(input.classId);
      const classNameLabel =
        sanitizeParentContextText(input.classNameLabel || input.child.className, 36) || undefined;
      const entitiesRaw: AgentFocusedEntity[] = [buildChildEntity(input.child)];

      if (input.focusedHomework?.id) {
        entitiesRaw.push({
          type: "assignment",
          id: input.focusedHomework.id,
          label: input.focusedHomework.title,
          sublabel: input.focusedHomework.sublabel ?? "作业辅导",
        });
      }

      for (const ann of input.unreadAnnouncements.slice(0, 3)) {
        entitiesRaw.push({
          type: "announcement",
          id: ann.id,
          label: ann.title,
          sublabel: ann.isPinned ? "置顶待确认" : "待确认通知",
        });
      }

      for (const asg of (input.pendingAssignments ?? []).slice(0, 2)) {
        entitiesRaw.push({
          type: "assignment",
          id: asg.id,
          label: asg.title,
          sublabel: asg.className || (asg.status === "returned" ? "需订正" : "待完成"),
        });
      }

      const parts: string[] = [`${childName}伴学总览`];
      if (input.focusedHomework?.title) {
        parts.push(`聚焦作业《${sanitizeParentContextText(input.focusedHomework.title, 28)}》`);
      }
      parts.push(`待确认通知 ${input.unreadAnnouncements.length} 条`);
      if (typeof input.attendanceRate === "number" && Number.isFinite(input.attendanceRate)) {
        const ratePct = Math.round(input.attendanceRate);
        const attDetail =
          (input.attendanceAbsent ?? 0) > 0
            ? `（缺勤 ${input.attendanceAbsent} 次）`
            : (input.attendanceLate ?? 0) > 0
              ? `（迟到 ${input.attendanceLate} 次）`
              : "";
        parts.push(`近期出勤率 ${ratePct}%${attDetail}`);
      } else if ((input.attendanceTotal ?? 0) > 0) {
        parts.push(`近期出勤 ${input.attendancePresent ?? 0}/${input.attendanceTotal}`);
      }
      if ((input.assignmentTotal ?? 0) > 0) {
        const pendingSuffix =
          (input.assignmentPendingCount ?? 0) > 0
            ? `（待完成 ${input.assignmentPendingCount} 份）`
            : "";
        parts.push(`作业完成 ${input.assignmentCompleted ?? 0}/${input.assignmentTotal}${pendingSuffix}`);
      }

      const patch: AssistantContextPatch = {
        sectionLabel: input.focusedHomework ? "伴学总览 · 作业辅导" : "伴学总览",
        entities: dedupeAndCapEntities(entitiesRaw),
        contextSummary: sanitizeParentContextText(
          parts.join(" · "),
          PARENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
        ),
      };
      if (classId) patch.classId = classId;
      if (classNameLabel) patch.classNameLabel = classNameLabel;
      return patch;
    }

    case "weekly-report": {
      const classId = normalizeOptionalId(input.classId);
      const classNameLabel =
        sanitizeParentContextText(input.classNameLabel || input.child.className, 36) || undefined;
      const entitiesRaw: AgentFocusedEntity[] = [buildChildEntity(input.child)];

      const report = input.activeReport;
      if (report?.id) {
        entitiesRaw.push({
          type: "weekly_report",
          id: report.id,
          label: sanitizeParentContextText(report.title || `${childName}成长周报`, 40),
          sublabel: sanitizeParentContextText(report.periodLabel, 36) || "成长周报",
        });
      }

      const parts: string[] = [];
      if (report) {
        parts.push(`${childName}成长周报（${sanitizeParentContextText(report.periodLabel, 28)}）`);
        if (typeof report.attendanceRate === "number" && Number.isFinite(report.attendanceRate)) {
          parts.push(`出勤 ${Math.round(report.attendanceRate)}%`);
        }
        if (typeof report.completionRate === "number" && Number.isFinite(report.completionRate)) {
          parts.push(`作业完成 ${Math.round(report.completionRate)}%`);
        }
        const topHighlight = sanitizeParentContextText(report.highlights?.[0], 32);
        if (topHighlight) {
          parts.push(`亮点：${topHighlight}`);
        }
        const topWeakPoint = sanitizeParentContextText(report.weakPoints?.[0], 32);
        if (topWeakPoint) {
          parts.push(`关注项：${topWeakPoint}`);
        }
      } else {
        parts.push(`${childName}成长周报 · 共 ${input.reportCount} 份，暂无已选周报`);
      }

      const patch: AssistantContextPatch = {
        sectionLabel: report
          ? `成长周报 · ${sanitizeParentContextText(report.periodLabel, 24)}`
          : "成长周报",
        entities: dedupeAndCapEntities(entitiesRaw),
        contextSummary: sanitizeParentContextText(
          parts.join(" · "),
          PARENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
        ),
      };
      if (classId) patch.classId = classId;
      if (classNameLabel) patch.classNameLabel = classNameLabel;
      return patch;
    }

    case "timetable": {
      const classId = normalizeOptionalId(input.classId);
      const classNameLabel =
        sanitizeParentContextText(input.classNameLabel || input.child.className, 36) || undefined;
      const entitiesRaw: AgentFocusedEntity[] = [buildChildEntity(input.child)];

      if (classId) {
        entitiesRaw.push({
          type: "class",
          id: classId,
          label: classNameLabel || "当前班级",
          sublabel: `课表 ${input.timetableSlotCount} 节`,
        });
      }

      if (input.focusedNotice?.id) {
        entitiesRaw.push({
          type: "announcement",
          id: input.focusedNotice.id,
          label: input.focusedNotice.title,
          sublabel: input.focusedNotice.acknowledged ? "已确认回执" : "待确认通知",
        });
      }

      for (const ann of (input.additionalNotices ?? []).slice(0, 2)) {
        entitiesRaw.push({
          type: "announcement",
          id: ann.id,
          label: ann.title,
          sublabel: ann.acknowledged ? "已确认" : "待确认",
        });
      }

      const sectionMap: Record<ParentTimetableNoticesViewContextInput["activeSection"], string> = {
        schedule: "周课表与请假",
        conference: "家长会预约",
        notices: "班级通知与回执",
      };

      const parts: string[] = [
        `${childName}${classNameLabel ? `（${classNameLabel}）` : ""}`,
        sectionMap[input.activeSection],
        `通知 ${input.totalNoticeCount} 条（待确认 ${input.unreadNoticeCount} 条）`,
      ];
      if (input.focusedNotice?.title) {
        parts.push(`当前通知：《${sanitizeParentContextText(input.focusedNotice.title, 24)}》`);
      }
      if (input.leaveSummary.total > 0) {
        const leaveDetail = input.leaveSummary.latestStatusLabel
          ? `最新：${sanitizeParentContextText(input.leaveSummary.latestStatusLabel, 16)}`
          : `待审批 ${input.leaveSummary.pending} / 已批准 ${input.leaveSummary.approved}`;
        parts.push(`请假 ${input.leaveSummary.total} 条（${leaveDetail}）`);
      } else {
        parts.push("暂无请假记录");
      }

      const patch: AssistantContextPatch = {
        sectionLabel: `课表与通知 · ${sectionMap[input.activeSection]}`,
        entities: dedupeAndCapEntities(entitiesRaw),
        contextSummary: sanitizeParentContextText(
          parts.join(" · "),
          PARENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
        ),
      };
      if (classId) patch.classId = classId;
      if (classNameLabel) patch.classNameLabel = classNameLabel;
      return patch;
    }

    case "messages": {
      const teacher = input.selectedTeacher;
      const classId = normalizeOptionalId(teacher?.classId);
      const classNameLabel =
        sanitizeParentContextText(teacher?.className || input.child.className, 36) || undefined;
      const entitiesRaw: AgentFocusedEntity[] = [buildChildEntity(input.child)];

      if (teacher?.teacherId) {
        const teacherLabel = sanitizeParentContextText(teacher.displayName, 24) || "老师";
        const threadSublabel =
          teacher.unreadCount > 0
            ? `未读 ${teacher.unreadCount} 条`
            : sanitizeParentContextText(teacher.subjects?.slice(0, 2).join("/"), 24) || "已读";
        entitiesRaw.push({
          type: "message_thread",
          id: `${input.child.studentId}:${teacher.teacherId}`,
          label: `${teacherLabel}${classNameLabel ? ` · ${classNameLabel}` : ""}`,
          sublabel: threadSublabel,
        });
      }

      if (classId) {
        entitiesRaw.push({
          type: "class",
          id: classId,
          label: classNameLabel || "任课班级",
        });
      }

      const parts: string[] = [`${childName}家校沟通`];
      if (teacher) {
        const teacherLabel = sanitizeParentContextText(teacher.displayName, 24) || "老师";
        parts.push(`当前会话：${teacherLabel}`);
        parts.push(
          teacher.unreadCount > 0
            ? `本会话未读 ${teacher.unreadCount} 条`
            : "本会话暂无未读",
        );
        if (teacher.inQuietHours) {
          parts.push("教师免打扰时段");
        }
      } else {
        parts.push(`共 ${input.teacherCount} 位任课老师`);
      }
      if (input.totalUnreadCount > 0) {
        parts.push(`全部未读 ${input.totalUnreadCount} 条`);
      }

      const patch: AssistantContextPatch = {
        sectionLabel: "家校沟通",
        entities: dedupeAndCapEntities(entitiesRaw),
        contextSummary: sanitizeParentContextText(
          parts.join(" · "),
          PARENT_VIEW_CONTEXT_MAX_SUMMARY_LENGTH,
        ),
      };
      if (classId) patch.classId = classId;
      if (classNameLabel) patch.classNameLabel = classNameLabel;
      return patch;
    }
  }
}

function areFocusedEntitiesEqual(
  a?: readonly AgentFocusedEntity[],
  b?: readonly AgentFocusedEntity[],
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].type !== b[i].type ||
      a[i].id !== b[i].id ||
      a[i].label !== b[i].label ||
      a[i].sublabel !== b[i].sublabel
    ) {
      return false;
    }
  }
  return true;
}

function areParentContextPatchesShallowEqual(
  prev: AssistantContextPatch | null,
  next: AssistantContextPatch | null,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.sectionLabel === next.sectionLabel &&
    prev.classId === next.classId &&
    prev.classNameLabel === next.classNameLabel &&
    prev.contextSummary === next.contextSummary &&
    areFocusedEntitiesEqual(prev.entities, next.entities)
  );
}

/**
 * 统一的家长端业务子视图全局助手上下文注册 Hook：
 * - 判别联合类型覆盖 overview / weekly-report / timetable / messages 四大核心子视图；
 * - 内置脱敏、实体上限（≤8）、摘要截断（≤160）、180ms 防抖与浅比较；
 * - 严格不覆盖顶层 `studentId`，确保多子女作用域隔离与 `scopeKey` 稳定。
 */
export function useParentViewAssistantContext(
  input: ParentViewAssistantContextInput | null,
  debounceMs = PARENT_VIEW_CONTEXT_DEBOUNCE_MS,
): void {
  const nextPatch = useMemo<AssistantContextPatch | null>(
    () => (input ? buildParentViewAssistantContextPatch(input) : null),
    [input],
  );

  const [debouncedPatch, setDebouncedPatch] = useState<AssistantContextPatch | null>(() => nextPatch);

  useEffect(() => {
    if (areParentContextPatchesShallowEqual(debouncedPatch, nextPatch)) {
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedPatch((prev) =>
        areParentContextPatchesShallowEqual(prev, nextPatch) ? prev : nextPatch,
      );
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [debounceMs, debouncedPatch, nextPatch]);

  useRegisterAssistantContext(debouncedPatch, "view");
}
