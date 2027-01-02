import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  ArrowLeft,
  Bell,
  CalendarClock,
  CheckCheck,
  Clock,
  FileText,
  Languages,
  Mail,
  Moon,
  Paperclip,
  RotateCcw,
  Send,
  UserCheck,
  X,
} from "lucide-react";
import type {
  AnnouncementItem,
  HomeSchoolContactTeacher,
  HomeSchoolThreadMessage,
  LinkedChildSummary,
  ParentChildHubResponse,
} from "@shared/types";
import {
  cancelScheduledParentMessageApi,
  fetchParentThreadMessages,
  isOfflineQueuedError,
  listParentConferencesForChildApi,
  sendParentThreadMessageApi,
  sendScheduledParentMessageNowApi,
  translateMessageApi,
  uploadStorageFile,
} from "@/api";
import { useI18n } from "@/core";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Paper } from "@/components/ui/paper";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { InlineTextAssistTrigger } from "@/features/agent/InlineTextAssistTrigger";
import {
  formatAttachmentSize,
  isImageAttachmentMime,
  mergeOlderThreadMessages,
  MessageTimelineBubbleList,
  type MessageTranslationViewState,
} from "@/features/messaging/MessageTimelineBubbleList";
import { useAutoTranslateMessages } from "@/features/messaging/useAutoTranslateMessages";
import { useHomeSchoolMessageActions } from "@/features/messaging/useHomeSchoolMessageActions";
import { VoiceComposeBar } from "@/features/messaging/VoiceComposeBar";
import { ClassCommentThread } from "@/features/shared/ClassCommentThread";
import {
  MESSAGE_ATTACHMENT_ACCEPT,
  resolveDefaultTranslationTargetLocale,
  validateAttachmentFile,
} from "@/lib/messaging-utils";
import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";
import { formatShortMonthDayTime } from "@/lib/datetime";
import { scopeParentHubForChild } from "@/lib/parent-hub";
import { getScrollBehavior } from "@/lib/scroll-behavior";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import { ParentConferenceSection } from "./ParentConferenceSection";
import {
  ParentNoticeAckCardList,
  relationshipLabel,
  useParentNoticeAck,
} from "./shared";
import {
  useParentViewAssistantContext,
  type ParentViewAssistantContextInput,
} from "./useParentViewAssistantContext";

/**
 * 规范化教师称谓，避免出现「林梅老师 老师」重复后缀。
 */
export function formatTeacherSalutation(displayName?: string | null): string {
  const trimmed = (displayName ?? "").trim();
  if (!trimmed) return "老师";
  return trimmed.endsWith("老师") ? trimmed : `${trimmed}老师`;
}

/**
 * 将教师下一办公时段 ISO 时间格式化为面向家长的自然中文表达（统一基于 Asia/Shanghai）。
 */
export function formatQuietHoursNextAvailable(
  iso?: string | null,
  now: Date = new Date(),
): string {
  if (!iso) return "下一办公时段";
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return "下一办公时段";

  const dayKeyFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const hmFmt = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const mdFmt = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "numeric",
    day: "numeric",
  });

  const targetDay = dayKeyFmt.format(target);
  const todayDay = dayKeyFmt.format(now);
  const tomorrowDay = dayKeyFmt.format(new Date(now.getTime() + 24 * 60 * 60 * 1000));
  const hm = hmFmt.format(target);

  if (targetDay === todayDay) {
    return `今日 ${hm}`;
  }
  if (targetDay === tomorrowDay) {
    return `明日 ${hm}`;
  }
  return `${mdFmt.format(target)} ${hm}`;
}

const PARENT_QUICK_TEMPLATES: ReadonlyArray<{
  id: string;
  label: string;
  buildText: (childName: string, teacherSalutation: string) => string;
}> = [
  {
    id: "homework",
    label: "询问作业进展",
    buildText: (childName, teacherSalutation) =>
      `${teacherSalutation}您好，想了解一下${childName}近期作业的完成情况，家里可以配合关注哪一块呢？`,
  },
  {
    id: "routine",
    label: "同步在家状态",
    buildText: (childName, teacherSalutation) =>
      `${teacherSalutation}您好，和您同步一下${childName}最近在家的作息与状态挺稳的，辛苦老师在校多照看。`,
  },
  {
    id: "pickup",
    label: "接送/请假说明",
    buildText: (childName, teacherSalutation) =>
      `${teacherSalutation}您好，提前跟您说明一下今天${childName}放学接送/请假安排，谢谢老师！`,
  },
  {
    id: "thanks",
    label: "感谢老师关怀",
    buildText: (childName, teacherSalutation) =>
      `${teacherSalutation}您好，${childName}回家提到您在课堂上的鼓励，特别开心，非常感谢您的用心陪伴！`,
  },
];

export type ParentMessagesSection = "letters" | "notices" | "conference";

export interface ParentMessagesSectionRequest {
  section: ParentMessagesSection;
  teacherId?: string | null;
  subjectHint?: string | null;
  classId?: string | null;
  draftText?: string | null;
  nonce: number;
}

/**
 * 按作业学科与班级上下文匹配对应任课老师，找不到时回退至班主任或首位联系人。
 */
export function resolveTeacherForHomework(
  teachers: readonly HomeSchoolContactTeacher[],
  options: {
    teacherId?: string | null;
    subjectHint?: string | null;
    classId?: string | null;
  },
): HomeSchoolContactTeacher | null {
  if (teachers.length === 0) return null;
  const targetTeacherId = options.teacherId?.trim();
  if (targetTeacherId) {
    const exact = teachers.find((t) => t.teacherId === targetTeacherId);
    if (exact) return exact;
  }

  const normalizedSubject = (options.subjectHint ?? "").trim().toLowerCase();
  const targetClassId = options.classId?.trim() || "";

  if (normalizedSubject) {
    const bySubjectAndClass = teachers.find(
      (t) =>
        (!targetClassId || t.classId === targetClassId) &&
        t.subjects.some((s) => {
          const lower = s.trim().toLowerCase();
          return lower.includes(normalizedSubject) || normalizedSubject.includes(lower);
        }),
    );
    if (bySubjectAndClass) return bySubjectAndClass;

    const bySubjectOnly = teachers.find((t) =>
      t.subjects.some((s) => {
        const lower = s.trim().toLowerCase();
        return lower.includes(normalizedSubject) || normalizedSubject.includes(lower);
      }),
    );
    if (bySubjectOnly) return bySubjectOnly;
  }

  const homeroom =
    teachers.find(
      (t) =>
        (!targetClassId || t.classId === targetClassId) &&
        (t.subjects.length === 0 || t.subjects.some((s) => s.includes("班主任"))),
    ) ??
    teachers.find((t) => t.subjects.length === 0 || t.subjects.some((s) => s.includes("班主任")));
  if (homeroom) return homeroom;

  if (targetClassId) {
    const sameClass = teachers.find((t) => t.classId === targetClassId);
    if (sameClass) return sameClass;
  }

  return teachers[0] ?? null;
}

const FOCUS_HIGHLIGHT_DURATION_MS = 4500;

export interface ParentMessagesViewProps {
  activeChild: LinkedChildSummary;
  currentUserId: string;
  teachers: HomeSchoolContactTeacher[];
  hub?: ParentChildHubResponse | null;
  onRefreshThreads?: () => void;
  onRefreshChildHub?: () => void;
  sharedAckedNoticeIds?: Record<string, boolean>;
  onMarkAckedNoticeIds?: (ids: string[]) => void;
  requestedSection?: ParentMessagesSectionRequest | null;
  onClearRequestedSection?: () => void;
  notificationFocus?: {
    targetEntityId: string | null;
    category?: string | null;
    section?: ParentMessagesSection | null;
    childStudentId?: string | null;
    nonce: number;
  } | null;
  onClearNotificationFocus?: () => void;
  pendingAgentPrefill?: PendingAgentPrefill | null;
  onClearPendingPrefill?: () => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: () => void;
}

export function ParentMessagesView({
  activeChild,
  currentUserId,
  teachers,
  hub = null,
  onRefreshThreads,
  onRefreshChildHub,
  sharedAckedNoticeIds,
  onMarkAckedNoticeIds,
  requestedSection,
  onClearRequestedSection,
  notificationFocus,
  onClearNotificationFocus,
  pendingAgentPrefill,
  onClearPendingPrefill,
  pendingEntityFocus,
  onClearEntityFocus,
}: ParentMessagesViewProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const { isSandbox, guardWrite } = useRoleSandboxWriteGuard("家长");
  const scopedHub = useMemo(
    () => scopeParentHubForChild(hub, activeChild.studentId),
    [activeChild.studentId, hub],
  );
  const announcements: AnnouncementItem[] = useMemo(
    () => scopedHub?.announcements ?? [],
    [scopedHub?.announcements],
  );

  const [activeSection, setActiveSection] = useState<ParentMessagesSection>("letters");
  const [noticeFilter, setNoticeFilter] = useState<"all" | "unread" | "pinned">("all");
  const [highlightedNoticeId, setHighlightedNoticeId] = useState<string | null>(null);
  const [openConferenceCount, setOpenConferenceCount] = useState<number>(0);
  const [highlightedConferenceId, setHighlightedConferenceId] = useState<string | null>(null);
  const noticeRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastConsumedSectionNonceRef = useRef<number | null>(null);

  const [selectedTeacherId, setSelectedTeacherId] = useState<string | null>(
    teachers[0]?.teacherId ?? null,
  );
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [messages, setMessages] = useState<HomeSchoolThreadMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMoreMessages, setLoadingMoreMessages] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [deliveryMode, setDeliveryMode] = useState<"scheduled" | "immediate">("immediate");
  const [scheduledActionBusyId, setScheduledActionBusyId] = useState<string | null>(null);
  const [translationsByMessageId, setTranslationsByMessageId] = useState<
    Record<string, MessageTranslationViewState>
  >({});
  const [pendingAttachment, setPendingAttachment] = useState<{
    file: File;
    previewUrl: string | null;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const threadReqSeqRef = useRef<number>(0);
  const activeStudentIdRef = useRef<string>(activeChild.studentId);
  const notificationFocusRef = useRef(notificationFocus);
  notificationFocusRef.current = notificationFocus;

  const clearPendingAttachment = useCallback(() => {
    setPendingAttachment((prev) => {
      if (prev?.previewUrl) {
        URL.revokeObjectURL(prev.previewUrl);
      }
      return null;
    });
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  useEffect(() => {
    return () => {
      if (pendingAttachment?.previewUrl) {
        URL.revokeObjectURL(pendingAttachment.previewUrl);
      }
    };
  }, [pendingAttachment]);

  // 切换子女时清空当前选中的教师会话、子页签状态、高亮与未发送草稿，确保发信对象始终归属当前子女；
  // 若当次切换由家长会或班级公告通知深链触发且匹配当前子女，则保留对应子页签与待消费的高亮实体 ID。
  useEffect(() => {
    threadReqSeqRef.current += 1;
    activeStudentIdRef.current = activeChild.studentId;
    const pendingNotif = notificationFocusRef.current;
    const pendingNotifChildId = (pendingNotif?.childStudentId ?? "").trim();
    const matchesPendingChild =
      !pendingNotifChildId || pendingNotifChildId === activeChild.studentId;
    const pendingNotifCategory = (pendingNotif?.category ?? "").trim().toLowerCase();
    const preserveConferenceFocus =
      matchesPendingChild &&
      (pendingNotif?.section === "conference" ||
        pendingNotifCategory === "conference" ||
        pendingNotifCategory === "parent_conference");
    const preserveNoticeFocus =
      matchesPendingChild &&
      (pendingNotif?.section === "notices" ||
        pendingNotifCategory === "announcement" ||
        pendingNotifCategory === "notice");
    setActiveSection(
      preserveConferenceFocus ? "conference" : preserveNoticeFocus ? "notices" : "letters",
    );
    setNoticeFilter("all");
    setHighlightedNoticeId(
      preserveNoticeFocus ? pendingNotif?.targetEntityId?.trim() || null : null,
    );
    setOpenConferenceCount(0);
    setHighlightedConferenceId(
      preserveConferenceFocus ? pendingNotif?.targetEntityId?.trim() || null : null,
    );
    setSelectedTeacherId(null);
    setMobileShowDetail(false);
    setMessages([]);
    setLoadingMessages(false);
    setHasMoreMessages(false);
    setNextCursor(null);
    setLoadingMoreMessages(false);
    setDraft("");
    setSending(false);
    setTranslationsByMessageId({});
    clearPendingAttachment();
  }, [activeChild.studentId, clearPendingAttachment]);

  // 预拉取当前子女可预约家长会场次数，用于顶部「家长会预约」子页签实时角标
  useEffect(() => {
    let cancelled = false;
    if (!activeChild.studentId) return;
    listParentConferencesForChildApi(activeChild.studentId)
      .then((res) => {
        if (cancelled) return;
        const count = (res.conferences ?? []).filter((item) => item.event.status === "open").length;
        setOpenConferenceCount(count);
      })
      .catch(() => {
        if (!cancelled) setOpenConferenceCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [activeChild.studentId]);

  const {
    ackingNoticeId,
    batchAckingNotices: batchAcking,
    unreadAnnouncements,
    isAnnouncementAcked,
    handleAckSingleNotice: handleAckAnnouncement,
    handleAckAllNotices: handleAckAllAnnouncements,
  } = useParentNoticeAck({
    studentId: activeChild.studentId,
    announcements,
    guardWrite,
    onRefreshChildHub,
    sharedAckedIds: sharedAckedNoticeIds,
    onMarkAckedIds: onMarkAckedNoticeIds,
  });

  const filteredAnnouncements = useMemo(() => {
    return announcements.filter((ann) => {
      const isAcked = isAnnouncementAcked(ann);
      if (noticeFilter === "unread") return !isAcked;
      if (noticeFilter === "pinned") return Boolean(ann.isPinned);
      return true;
    });
  }, [announcements, isAnnouncementAcked, noticeFilter]);

  const selectedTeacher =
    teachers.find((t) => t.teacherId === selectedTeacherId) ?? teachers[0] ?? null;

  const selectedTeacherSalutation = selectedTeacher
    ? formatTeacherSalutation(selectedTeacher.displayName)
    : "老师";

  const selectedTeacherInQuietHours = Boolean(selectedTeacher?.inQuietHours);
  const selectedTeacherNextAvailableAt = selectedTeacher?.nextAvailableAt ?? null;
  const selectedTeacherQuietWindow =
    selectedTeacher?.quietHoursStart && selectedTeacher?.quietHoursEnd
      ? `${selectedTeacher.quietHoursStart}–${selectedTeacher.quietHoursEnd}`
      : null;
  const selectedTeacherNextAvailableLabel = formatQuietHoursNextAvailable(
    selectedTeacherNextAvailableAt,
  );
  const willScheduleDelivery = Boolean(
    selectedTeacherInQuietHours &&
      selectedTeacherNextAvailableAt &&
      deliveryMode === "scheduled",
  );

  // 切换教师或教师进入/退出免打扰时，自动同步默认发送方式（免打扰期间默认定时送达）
  useEffect(() => {
    if (selectedTeacherInQuietHours && selectedTeacherNextAvailableAt) {
      setDeliveryMode("scheduled");
    } else {
      setDeliveryMode("immediate");
    }
  }, [selectedTeacher?.teacherId, selectedTeacherInQuietHours, selectedTeacherNextAvailableAt]);

  const activeThreadKey = selectedTeacher
    ? `${activeChild.studentId}:${selectedTeacher.teacherId}`
    : null;
  const activeThreadKeyRef = useRef<string | null>(activeThreadKey);
  activeThreadKeyRef.current = activeThreadKey;
  const translationsByMessageIdRef = useRef(translationsByMessageId);
  translationsByMessageIdRef.current = translationsByMessageId;
  const markManualTranslationVisibilityRef = useRef<(messageId: string, visible: boolean) => void>(
    () => {},
  );

  const totalUnreadMessages = useMemo(
    () => teachers.reduce((sum, item) => sum + (item.unreadCount ?? 0), 0),
    [teachers],
  );

  const messagesAssistantInput = useMemo<ParentViewAssistantContextInput>(
    () => ({
      view: "messages",
      child: {
        studentId: activeChild.studentId,
        displayName: activeChild.displayName,
        className: activeChild.className,
        relationshipLabel: relationshipLabel(activeChild.relationship),
      },
      teacherCount: teachers.length,
      totalUnreadCount: totalUnreadMessages,
      selectedTeacher: selectedTeacher
        ? {
            teacherId: selectedTeacher.teacherId,
            displayName: formatTeacherSalutation(selectedTeacher.displayName),
            classId: selectedTeacher.classId,
            className: selectedTeacher.className,
            subjects: selectedTeacher.subjects,
            unreadCount: selectedTeacher.unreadCount ?? 0,
            inQuietHours: Boolean(selectedTeacher.inQuietHours),
          }
        : null,
    }),
    [
      activeChild.className,
      activeChild.displayName,
      activeChild.relationship,
      activeChild.studentId,
      selectedTeacher,
      teachers.length,
      totalUnreadMessages,
    ],
  );
  useParentViewAssistantContext(messagesAssistantInput);

  const {
    showVoiceRecorder,
    setShowVoiceRecorder,
    recordedVoice,
    setRecordedVoice,
    sendingVoice,
    handleSendVoiceMessage,
    handleRecallMessage,
  } = useHomeSchoolMessageActions({
    threadKey: activeThreadKey,
    currentUserId,
    guardWrite,
    setMessages,
    sendVoiceMessage: useCallback(
      async (attachment) => {
        if (!selectedTeacher) {
          throw new Error("未选择任课老师");
        }
        return sendParentThreadMessageApi(activeChild.studentId, selectedTeacher.teacherId, {
          classId: selectedTeacher.classId,
          body: "",
          scheduledAt: willScheduleDelivery ? selectedTeacherNextAvailableAt : undefined,
          ...attachment,
        });
      },
      [activeChild.studentId, selectedTeacher, selectedTeacherNextAvailableAt, willScheduleDelivery],
    ),
    onVoiceSent: useCallback(() => {
      onRefreshThreads?.();
    }, [onRefreshThreads]),
    voiceGuardLabel: "发送家校语音消息",
    voiceSuccessMessage: selectedTeacher
      ? willScheduleDelivery
        ? `已定时于 ${selectedTeacherNextAvailableLabel} 向${selectedTeacherSalutation}发送语音消息`
        : `已向${selectedTeacherSalutation}发送语音消息`
      : "已发送语音消息",
    recallGuardLabel: "撤回已发送消息",
    recallSuccessMessage: "已撤回该条留言",
  });

  const loadMessages = useCallback(
    async (studentId: string, teacherId: string) => {
      const seq = ++threadReqSeqRef.current;
      setLoadingMessages(true);
      setHasMoreMessages(false);
      setNextCursor(null);
      setLoadingMoreMessages(false);
      try {
        const res = await fetchParentThreadMessages(studentId, teacherId);
        if (seq !== threadReqSeqRef.current || activeStudentIdRef.current !== studentId) {
          return;
        }
        setMessages(res.messages ?? []);
        setHasMoreMessages(Boolean(res.hasMore && res.nextCursor));
        setNextCursor(res.nextCursor ?? null);
      } catch {
        // keep current list on offline/mock fallback
      } finally {
        if (seq === threadReqSeqRef.current && activeStudentIdRef.current === studentId) {
          setLoadingMessages(false);
        }
      }
    },
    [],
  );

  const activeTeacherId = selectedTeacher?.teacherId ?? null;

  const handleLoadOlderMessages = useCallback(async () => {
    if (!activeTeacherId || !hasMoreMessages || !nextCursor || loadingMoreMessages) {
      return;
    }
    const targetStudentId = activeChild.studentId;
    const seq = threadReqSeqRef.current;
    setLoadingMoreMessages(true);
    try {
      const res = await fetchParentThreadMessages(targetStudentId, activeTeacherId, {
        limit: 50,
        beforeCursor: nextCursor,
      });
      if (seq !== threadReqSeqRef.current || activeStudentIdRef.current !== targetStudentId) {
        return;
      }
      setMessages((prev) => mergeOlderThreadMessages(res.messages ?? [], prev));
      setHasMoreMessages(Boolean(res.hasMore && res.nextCursor));
      setNextCursor(res.nextCursor ?? null);
    } catch {
      toast.error("加载更早消息失败，请稍后重试");
    } finally {
      if (seq === threadReqSeqRef.current && activeStudentIdRef.current === targetStudentId) {
        setLoadingMoreMessages(false);
      }
    }
  }, [activeChild.studentId, activeTeacherId, hasMoreMessages, loadingMoreMessages, nextCursor]);

  useEffect(() => {
    setTranslationsByMessageId({});
    clearPendingAttachment();
    if (!activeTeacherId) {
      threadReqSeqRef.current += 1;
      setMessages([]);
      setLoadingMessages(false);
      setHasMoreMessages(false);
      setNextCursor(null);
      setLoadingMoreMessages(false);
      return;
    }
    setMessages([]);
    void loadMessages(activeChild.studentId, activeTeacherId);
  }, [activeChild.studentId, activeTeacherId, loadMessages, clearPendingAttachment]);

  // 订阅家校留言域级刷新：Agent 发送家校留言后实时刷新当前对话时间线
  useAgentWorkspaceRefresh(["messages"], () => {
    if (activeTeacherId) {
      void loadMessages(activeChild.studentId, activeTeacherId);
    }
  });

  // 消费来自工作台/总览页的直达子页签与作业问询草稿（例如总览页「问任课老师」）
  useEffect(() => {
    if (!requestedSection) return;
    if (lastConsumedSectionNonceRef.current === requestedSection.nonce) return;
    // 若携带任课老师定位参数且教师列表尚未就绪，等 teachers 到达后再精准落位
    if (
      requestedSection.section === "letters" &&
      (requestedSection.subjectHint || requestedSection.teacherId) &&
      teachers.length === 0
    ) {
      return;
    }
    lastConsumedSectionNonceRef.current = requestedSection.nonce;
    setActiveSection(requestedSection.section);
    if (requestedSection.section === "letters") {
      const matched = resolveTeacherForHomework(teachers, {
        teacherId: requestedSection.teacherId,
        subjectHint: requestedSection.subjectHint,
        classId: requestedSection.classId,
      });
      if (matched) {
        setSelectedTeacherId(matched.teacherId);
        setMobileShowDetail(true);
      }
      if (requestedSection.draftText?.trim()) {
        setDraft(requestedSection.draftText.trim());
      }
    }
    onClearRequestedSection?.();
  }, [onClearRequestedSection, requestedSection, teachers]);

  // 消费来自 Agent 的「家校留言」与「公告回执」预填草稿（严格校验子女 ID，防止跨子女错发）
  const lastConsumedPrefillNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (
      !pendingAgentPrefill ||
      (pendingAgentPrefill.formKey !== "home_school_message" &&
        pendingAgentPrefill.formKey !== "announcement_ack")
    ) {
      return;
    }
    const params = pendingAgentPrefill.draftParams ?? {};
    const targetStudentId = (
      pendingAgentPrefill.studentId ||
      (typeof params.studentId === "string" ? params.studentId : "") ||
      (typeof params.childStudentId === "string" ? params.childStudentId : "")
    ).trim();
    if (targetStudentId && targetStudentId !== activeChild.studentId) {
      return;
    }
    if (lastConsumedPrefillNonceRef.current === pendingAgentPrefill.nonce) return;
    lastConsumedPrefillNonceRef.current = pendingAgentPrefill.nonce;

    const readStr = (key: string): string => {
      const val = params[key];
      return typeof val === "string" ? val.trim() : "";
    };

    if (pendingAgentPrefill.formKey === "announcement_ack") {
      setActiveSection("notices");
      const targetAnnouncementId = readStr("announcementId") || readStr("entityId");
      if (targetAnnouncementId) {
        setNoticeFilter("all");
        setHighlightedNoticeId(targetAnnouncementId);
      } else {
        setNoticeFilter("unread");
      }
      onClearPendingPrefill?.();
      return;
    }

    setActiveSection("letters");
    const nextDraft =
      readStr("body") || readStr("content") || readStr("message") || readStr("draft");
    const targetTeacherId = readStr("teacherId") || readStr("recipientUserId");
    const targetTeacherName = readStr("teacherName") || readStr("recipientName");

    if (targetTeacherId) {
      const matched = teachers.find((t) => t.teacherId === targetTeacherId);
      if (matched) {
        setSelectedTeacherId(matched.teacherId);
        setMobileShowDetail(true);
      }
    } else if (targetTeacherName) {
      const matched = teachers.find((t) => t.displayName.includes(targetTeacherName));
      if (matched) {
        setSelectedTeacherId(matched.teacherId);
        setMobileShowDetail(true);
      }
    } else if (teachers[0]) {
      setMobileShowDetail(true);
    }

    if (nextDraft) {
      setDraft(nextDraft);
    }
    onClearPendingPrefill?.();
  }, [activeChild.studentId, onClearPendingPrefill, pendingAgentPrefill, teachers]);

  // 消费来自 Agent 卡片的会话/公告/家长会实体聚焦
  const lastConsumedFocusNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!pendingEntityFocus) return;
    const entityType = (pendingEntityFocus.entityType ?? "").trim().toLowerCase();
    const isRelevant =
      pendingEntityFocus.tab === "messages" ||
      entityType === "announcement" ||
      entityType === "conference";
    if (!isRelevant) return;
    const targetStudentId = (
      pendingEntityFocus.childStudentId ||
      pendingEntityFocus.studentId ||
      ""
    ).trim();
    if (targetStudentId && targetStudentId !== activeChild.studentId) {
      return;
    }
    if (lastConsumedFocusNonceRef.current === pendingEntityFocus.nonce) return;
    lastConsumedFocusNonceRef.current = pendingEntityFocus.nonce;

    const targetId = pendingEntityFocus.entityId?.trim();
    if (entityType === "conference") {
      setActiveSection("conference");
      setHighlightedConferenceId(targetId || null);
      setHighlightedNoticeId(null);
    } else if (entityType === "announcement") {
      setActiveSection("notices");
      if (targetId) {
        setNoticeFilter("all");
        setHighlightedNoticeId(targetId);
      }
      setHighlightedConferenceId(null);
    } else {
      setActiveSection("letters");
      if (targetId) {
        const matched = teachers.find((t) => t.teacherId === targetId);
        if (matched) {
          setSelectedTeacherId(matched.teacherId);
          setMobileShowDetail(true);
        }
      }
    }
    onClearEntityFocus?.();
  }, [activeChild.studentId, onClearEntityFocus, pendingEntityFocus, teachers]);

  // 消费来自顶部通知收件箱的公告与家长会深链聚焦
  useEffect(() => {
    if (!notificationFocus) return;
    const targetChildId = (notificationFocus.childStudentId ?? "").trim();
    if (targetChildId && targetChildId !== activeChild.studentId) {
      return undefined;
    }
    const targetId = notificationFocus.targetEntityId?.trim();
    const category = (notificationFocus.category ?? "").trim().toLowerCase();

    if (
      notificationFocus.section === "conference" ||
      category === "conference" || category === "parent_conference"
    ) {
      setActiveSection("conference");
      setHighlightedConferenceId(targetId || null);
      setHighlightedNoticeId(null);
      const timer = setTimeout(() => {
        setHighlightedConferenceId(null);
        onClearNotificationFocus?.();
      }, FOCUS_HIGHLIGHT_DURATION_MS);
      return () => clearTimeout(timer);
    }

    if (notificationFocus.section === "letters") {
      setActiveSection("letters");
      setHighlightedNoticeId(null);
      setHighlightedConferenceId(null);
      onClearNotificationFocus?.();
      return undefined;
    }

    const matchedNotice =
      targetId && scopedHub ? announcements.find((ann) => ann.id === targetId) : undefined;
    if (
      notificationFocus.section === "notices" ||
      category === "announcement" ||
      category === "notice" ||
      matchedNotice
    ) {
      setActiveSection("notices");
      if (!targetId) {
        onClearNotificationFocus?.();
        return undefined;
      }
      const isVisible = filteredAnnouncements.some((ann) => ann.id === targetId);
      if (matchedNotice && !isVisible && noticeFilter !== "all") {
        setNoticeFilter("all");
        return undefined;
      }
      setHighlightedNoticeId(targetId);
      setHighlightedConferenceId(null);
      const timer = setTimeout(() => {
        setHighlightedNoticeId(null);
        onClearNotificationFocus?.();
      }, FOCUS_HIGHLIGHT_DURATION_MS);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [
    activeChild.studentId,
    announcements,
    filteredAnnouncements,
    noticeFilter,
    notificationFocus,
    onClearNotificationFocus,
    scopedHub,
  ]);

  // 切换至「班级通知回执」子页签并高亮目标公告后，平滑滚动至可视区域中央
  useEffect(() => {
    if (activeSection !== "notices" || !highlightedNoticeId || typeof window === "undefined") {
      return;
    }
    const rafId = window.requestAnimationFrame(() => {
      const node = noticeRefs.current[highlightedNoticeId];
      if (node && typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: getScrollBehavior(node), block: "center" });
      }
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [activeSection, filteredAnnouncements, highlightedNoticeId]);

  const handleSelectTeacher = (teacher: HomeSchoolContactTeacher) => {
    if (teacher.teacherId !== selectedTeacher?.teacherId) {
      setMessages([]);
      setLoadingMessages(true);
    }
    setSelectedTeacherId(teacher.teacherId);
    setMobileShowDetail(true);
  };

  const handleFileSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const validation = validateAttachmentFile(file, "message");
    if (!validation.valid) {
      const msg =
        validation.reason === "file_too_large"
          ? "文件大小超出限制，请压缩后再试"
          : validation.reason === "empty_file"
            ? "文件内容为空，请选择有效文件"
            : "暂不支持该文件格式，支持常见图片、PDF 与文档";
      toast.error(msg);
      e.target.value = "";
      return;
    }
    const previewUrl = isImageAttachmentMime(file.type, file.name)
      ? URL.createObjectURL(file)
      : null;
    setPendingAttachment((prev) => {
      if (prev?.previewUrl) {
        URL.revokeObjectURL(prev.previewUrl);
      }
      return { file, previewUrl };
    });
  };

  const runTranslateMessage = useCallback(
    async (
      msg: HomeSchoolThreadMessage,
      options?: { silent?: boolean; expectedThreadKey?: string | null },
    ) => {
      if (msg.isRecalled || !msg.body.trim()) return;
      const silent = Boolean(options?.silent);
      const expectedThreadKey = options?.expectedThreadKey ?? activeThreadKeyRef.current;
      const existing = translationsByMessageIdRef.current[msg.id];
      const targetLocale = resolveDefaultTranslationTargetLocale(msg.body, locale);

      if (existing && !existing.loading && existing.translatedText.trim().length > 0) {
        if (silent) {
          if (expectedThreadKey && activeThreadKeyRef.current !== expectedThreadKey) return;
          if (!existing.visible && existing.targetLocale === targetLocale) {
            setTranslationsByMessageId((prev) => ({
              ...prev,
              [msg.id]: { ...existing, visible: true },
            }));
          }
          return;
        }
        const nextVisible = !existing.visible;
        markManualTranslationVisibilityRef.current(msg.id, nextVisible);
        setTranslationsByMessageId((prev) => ({
          ...prev,
          [msg.id]: { ...existing, visible: nextVisible },
        }));
        return;
      }

      if (!silent) {
        markManualTranslationVisibilityRef.current(msg.id, true);
      }
      if (expectedThreadKey && activeThreadKeyRef.current !== expectedThreadKey) {
        return;
      }

      setTranslationsByMessageId((prev) => ({
        ...prev,
        [msg.id]: {
          translatedText: existing?.translatedText ?? "",
          targetLocale,
          visible: true,
          loading: true,
        },
      }));

      try {
        const res = await translateMessageApi(msg.id, { targetLocale });
        if (expectedThreadKey && activeThreadKeyRef.current !== expectedThreadKey) {
          return;
        }
        setTranslationsByMessageId((prev) => ({
          ...prev,
          [msg.id]: {
            translatedText: res.translatedText,
            targetLocale: res.targetLocale,
            visible: true,
            loading: false,
          },
        }));
      } catch (err) {
        if (expectedThreadKey && activeThreadKeyRef.current !== expectedThreadKey) {
          return;
        }
        setTranslationsByMessageId((prev) => {
          const next = { ...prev };
          delete next[msg.id];
          return next;
        });
        if (!silent) {
          toast.error(err instanceof Error ? err.message : "翻译该条消息失败，请稍后重试");
        }
      }
    },
    [locale],
  );

  const handleTranslateMessage = useCallback(
    (msg: HomeSchoolThreadMessage) => runTranslateMessage(msg, { silent: false }),
    [runTranslateMessage],
  );

  const isParentOwnMessage = useCallback(
    (msg: HomeSchoolThreadMessage) => msg.senderId === currentUserId,
    [currentUserId],
  );

  const { autoTranslateEnabled, toggleAutoTranslate, markManualVisibility } =
    useAutoTranslateMessages({
      userId: currentUserId,
      threadKey: activeThreadKey,
      locale,
      messages,
      loading: loadingMessages,
      isMine: isParentOwnMessage,
      translationsByMessageId,
      translateMessage: runTranslateMessage,
    });
  markManualTranslationVisibilityRef.current = markManualVisibility;

  const handleSend = async (
    rawText: string,
    overrideMode?: "scheduled" | "immediate",
  ) => {
    const body = rawText.trim();
    if ((!body && !pendingAttachment) || !selectedTeacher) return;
    const effectiveMode = overrideMode ?? deliveryMode;
    const shouldSchedule = Boolean(
      selectedTeacher.inQuietHours &&
        selectedTeacher.nextAvailableAt &&
        effectiveMode === "scheduled",
    );
    if (!guardWrite(shouldSchedule ? "定时发送家校信笺" : "发送家校信笺")) return;

    const targetStudentId = activeChild.studentId;
    const targetTeacherId = selectedTeacher.teacherId;
    const targetSalutation = formatTeacherSalutation(selectedTeacher.displayName);
    const scheduledAt = shouldSchedule ? selectedTeacher.nextAvailableAt : undefined;
    const scheduledLabel = shouldSchedule
      ? formatQuietHoursNextAvailable(selectedTeacher.nextAvailableAt)
      : "";

    setSending(true);
    try {
      let attachmentPayload:
        | {
            attachmentKey: string;
            attachmentName: string;
            attachmentMime: string;
            attachmentSize: number;
          }
        | undefined;

      if (pendingAttachment) {
        const uploaded = await uploadStorageFile({
          file: pendingAttachment.file,
          category: "messages",
          scopeId: currentUserId,
        });
        const uploadedObj = uploaded.object;
        attachmentPayload = {
          attachmentKey: uploadedObj.key,
          attachmentName: uploadedObj.filename || pendingAttachment.file.name,
          attachmentMime:
            uploadedObj.contentType || pendingAttachment.file.type || "application/octet-stream",
          attachmentSize: uploadedObj.size || pendingAttachment.file.size,
        };
      }

      const res = await sendParentThreadMessageApi(
        targetStudentId,
        targetTeacherId,
        {
          classId: selectedTeacher.classId,
          body,
          scheduledAt,
          ...attachmentPayload,
        },
        { offlineLabel: `给${targetSalutation}发送家校留言` },
      );
      if (activeStudentIdRef.current === targetStudentId) {
        setMessages((prev) => [...prev, res.message]);
        setDraft("");
        clearPendingAttachment();
      }
      toast.success(
        shouldSchedule
          ? `已定时于 ${scheduledLabel} 送达给${targetSalutation}`
          : `已寄给${targetSalutation}`,
      );
      onRefreshThreads?.();
    } catch (err) {
      if (isOfflineQueuedError(err)) {
        if (activeStudentIdRef.current === targetStudentId) {
          setDraft("");
        }
        toast.info(err.message);
        return;
      }
      toast.error(err instanceof Error ? err.message : "发送信笺失败");
    } finally {
      if (activeStudentIdRef.current === targetStudentId) {
        setSending(false);
      }
    }
  };

  const handleCancelScheduled = useCallback(
    async (messageId: string) => {
      if (!selectedTeacher) return;
      if (!guardWrite("取消定时家校留言")) return;
      const targetStudentId = activeChild.studentId;
      const targetTeacherId = selectedTeacher.teacherId;
      setScheduledActionBusyId(messageId);
      try {
        await cancelScheduledParentMessageApi(targetStudentId, targetTeacherId, messageId);
        if (activeStudentIdRef.current === targetStudentId) {
          setMessages((prev) => prev.filter((m) => m.id !== messageId));
        }
        toast.success("已取消该条定时留言");
        onRefreshThreads?.();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "取消定时发送失败，请稍后重试");
      } finally {
        setScheduledActionBusyId((prev) => (prev === messageId ? null : prev));
      }
    },
    [activeChild.studentId, guardWrite, onRefreshThreads, selectedTeacher],
  );

  const handleSendScheduledNow = useCallback(
    async (messageId: string) => {
      if (!selectedTeacher) return;
      if (!guardWrite("立即发送定时家校留言")) return;
      const targetStudentId = activeChild.studentId;
      const targetTeacherId = selectedTeacher.teacherId;
      const targetSalutation = formatTeacherSalutation(selectedTeacher.displayName);
      setScheduledActionBusyId(messageId);
      try {
        const res = await sendScheduledParentMessageNowApi(
          targetStudentId,
          targetTeacherId,
          messageId,
        );
        if (activeStudentIdRef.current === targetStudentId) {
          setMessages((prev) => prev.map((m) => (m.id === messageId ? res.message : m)));
        }
        toast.success(`已立即发送给${targetSalutation}`);
        onRefreshThreads?.();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "立即发送失败，请稍后重试");
      } finally {
        setScheduledActionBusyId((prev) => (prev === messageId ? null : prev));
      }
    },
    [activeChild.studentId, guardWrite, onRefreshThreads, selectedTeacher],
  );

  return (
    <div className="flex flex-col gap-5" data-parent-view="messages">
      <Paper stock="paper" rules="none" seed="parent-messages-header" className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 font-hand text-2xl font-bold text-ink">
              <Mail className="size-5 text-ink-you" />
              <span>家校消息大厅 · {activeChild.displayName}</span>
            </h2>
            <p className="text-sm text-ink-muted">
              集中处理家校一对一书信、班级通知回执与家长会时段预约，家校协同不迷路
            </p>
          </div>
          <Stamp
            text={isEn ? "LETTERBOX" : "家校信箱"}
            shape="rect"
            ink="green"
            w={94}
            h={28}
            tilt={-2}
            seed="parent-mail-stamp"
          />
        </div>
      </Paper>

      {/* 与教师端对称的三合一沟通子页签：家校书信 / 班级通知回执 / 家长会预约 */}
      <Tabs
        value={activeSection}
        onValueChange={(value) => setActiveSection(value as ParentMessagesSection)}
        data-testid="parent-messages-section-tabs"
        className="flex flex-col gap-5"
      >
        <TabsList
          layout="wrap"
          className="grid w-full grid-cols-3 gap-1.5 overflow-x-visible sm:inline-flex sm:w-fit sm:gap-1 print:hidden"
        >
          <TabsTrigger
            value="letters"
            data-testid="parent-messages-tab-letters"
            className="min-h-11 w-full justify-center gap-1 px-1.5 text-sm sm:min-h-9 sm:w-auto sm:gap-1.5 sm:px-4 sm:text-[15px]"
          >
            <Mail className="size-4" />
            <span>家校书信</span>
            {totalUnreadMessages > 0 ? (
              <Badge
                variant="secondary"
                className="ll-num ml-0.5 px-1.5 py-0 text-xs tabular-nums"
                data-testid="parent-messages-badge-unread-letters"
              >
                {totalUnreadMessages}
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger
            value="notices"
            data-testid="parent-messages-tab-notices"
            className="min-h-11 w-full justify-center gap-1 px-1.5 text-sm sm:min-h-9 sm:w-auto sm:gap-1.5 sm:px-4 sm:text-[15px]"
          >
            <Bell className="size-4" />
            <span className="sm:hidden">通知回执</span>
            <span className="hidden sm:inline">班级通知回执</span>
            {unreadAnnouncements.length > 0 ? (
              <Badge
                variant="secondary"
                className="ll-num ml-0.5 px-1.5 py-0 text-xs tabular-nums"
                data-testid="parent-messages-badge-unread-notices"
              >
                {unreadAnnouncements.length}
              </Badge>
            ) : null}
          </TabsTrigger>
          <TabsTrigger
            value="conference"
            data-testid="parent-messages-tab-conference"
            className="min-h-11 w-full justify-center gap-1 px-1.5 text-sm sm:min-h-9 sm:w-auto sm:gap-1.5 sm:px-4 sm:text-[15px]"
          >
            <CalendarClock className="size-4" />
            <span className="sm:hidden">家长会</span>
            <span className="hidden sm:inline">家长会预约</span>
            {openConferenceCount > 0 ? (
              <Badge
                variant="secondary"
                className="ll-num ml-0.5 px-1.5 py-0 text-xs tabular-nums"
                data-testid="parent-messages-badge-open-conferences"
              >
                {openConferenceCount}
              </Badge>
            ) : null}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="letters" className="mt-0 flex flex-col gap-5">
      {teachers.length === 0 ? (
        <Paper stock="paper" seed="parent-messages-empty" className="p-8">
          <Empty>
            <EmptyMedia doodle="paper-plane" size={76} seed="parent-messages-empty-doodle" />
            <EmptyHeader>
              <EmptyTitle>暂未匹配到任课老师</EmptyTitle>
              <EmptyDescription>
                当 {activeChild.displayName} 加入班级后，班主任与各科老师将自动出现在家校通讯录中。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </Paper>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* 左栏：老师联系人目录 */}
          <Paper
            stock="kraft"
            seed="parent-contacts-list"
            className={`space-y-3 p-4 lg:col-span-4 ${mobileShowDetail ? "hidden lg:block" : "block"}`}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-hand text-lg font-bold text-ink">
                任课老师目录 ({teachers.length})
              </h3>
              <UserCheck className="size-4 text-ink-muted" />
            </div>

            <div className="space-y-2.5">
              {teachers.map((teacher) => {
                const isSelected = selectedTeacher?.teacherId === teacher.teacherId;
                return (
                  <Button
                    key={teacher.teacherId}
                    type="button"
                    variant="ghost"
                    onClick={() => handleSelectTeacher(teacher)}
                    className={`h-auto w-full justify-start rounded-sm border p-3 text-left font-normal whitespace-normal ${
                      isSelected
                        ? "border-ink bg-paper shadow-xs"
                        : "border-line-soft bg-paper/75 hover:bg-paper"
                    }`}
                  >
                    <div className="flex w-full items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Avatar className="size-9 shrink-0">
                          <AvatarFallback>{teacher.displayName.slice(0, 2)}</AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="truncate font-hand text-base font-bold text-ink">
                              {teacher.displayName}
                            </p>
                            {teacher.inQuietHours ? (
                              <Badge
                                variant="outline"
                                data-testid={`teacher-quiet-hours-badge-${teacher.teacherId}`}
                                className="h-5 gap-1 border-hi-deep/45 bg-sticky-yellow/45 px-1.5 text-xs font-normal text-ink"
                              >
                                <Moon className="size-2.5 shrink-0" />
                                <span>免打扰中</span>
                              </Badge>
                            ) : null}
                          </div>
                          <p className="truncate text-xs text-ink-muted">
                            {teacher.className} · {teacher.subjects.join(" / ") || "班主任"}
                          </p>
                        </div>
                      </div>
                      {teacher.unreadCount > 0 ? (
                        <Stamp
                          text={`${teacher.unreadCount} 条未读`}
                          shape="rect"
                          ink="red"
                          w={68}
                          h={22}
                          tilt={-2}
                          seed={`unread-${teacher.teacherId}`}
                        />
                      ) : null}
                    </div>
                    {teacher.lastMessagePreview ? (
                      <p className="mt-2 line-clamp-1 text-xs text-ink-soft">
                        {teacher.lastMessagePreview}
                      </p>
                    ) : null}
                  </Button>
                );
              })}
            </div>
          </Paper>

          {/* 右栏：素纸信笺对话 */}
          <Paper
            stock="paper"
            rules="none"
            seed={`parent-letter-thread-${selectedTeacher?.teacherId ?? "none"}`}
            className={`flex flex-col gap-4 p-4 sm:p-5 lg:col-span-8 ${
              mobileShowDetail ? "flex" : "hidden lg:flex"
            }`}
          >
            {selectedTeacher ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-3">
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="lg:hidden"
                      onClick={() => setMobileShowDetail(false)}
                    >
                      <ArrowLeft className="size-4" />
                      <span>返回列表</span>
                    </Button>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-hand text-lg font-bold text-ink">
                          致 {selectedTeacherSalutation}的信笺
                        </h3>
                        {selectedTeacherInQuietHours ? (
                          <Badge
                            variant="outline"
                            data-testid="thread-header-quiet-hours-badge"
                            className="h-5 gap-1 border-hi-deep/45 bg-sticky-yellow/45 px-2 text-xs font-normal text-ink"
                          >
                            <Moon className="size-3 shrink-0" />
                            <span>
                              免打扰中
                              {selectedTeacherQuietWindow ? ` ${selectedTeacherQuietWindow}` : ""}
                            </span>
                          </Badge>
                        ) : null}
                      </div>
                      <p className="text-xs text-ink-muted">
                        {selectedTeacher.className} ·{" "}
                        {selectedTeacher.subjects.join(" / ") || "班主任"}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={autoTranslateEnabled ? "default" : "outline"}
                      aria-pressed={autoTranslateEnabled}
                      data-testid="parent-auto-translate-toggle"
                      title={
                        autoTranslateEnabled
                          ? isEn
                            ? "Auto-translate is on for incoming messages in other languages"
                            : "已开启：自动翻译对方发来的异语消息"
                          : isEn
                            ? "Turn on to auto-translate incoming messages in other languages"
                            : "开启后自动翻译对方发来的异语消息"
                      }
                      onClick={toggleAutoTranslate}
                      className="min-h-9 gap-1.5 px-2.5 text-xs sm:min-h-0 sm:h-7"
                    >
                      <Languages className="size-3.5 shrink-0" />
                      <span>{isEn ? "Auto-translate" : "自动翻译"}</span>
                    </Button>
                    <Badge variant="outline">{messages.length} 条来往记录</Badge>
                  </div>
                </div>

                <MessageTimelineBubbleList
                  key={`${activeChild.studentId}:${selectedTeacher.teacherId}`}
                  threadKey={`${activeChild.studentId}:${selectedTeacher.teacherId}`}
                  messages={messages}
                  isMine={(msg) => msg.senderId === currentUserId}
                  voiceTestIdPrefix="parent-msg-voice"
                  formatDate={(value) => formatShortMonthDayTime(value, "近期")}
                  onRecall={handleRecallMessage}
                  onCancelScheduled={handleCancelScheduled}
                  onSendScheduledNow={handleSendScheduledNow}
                  scheduledActionBusyId={scheduledActionBusyId}
                  isSandbox={isSandbox}
                  onTranslateMessage={handleTranslateMessage}
                  translationsByMessageId={translationsByMessageId}
                  showSenderHeader
                  recalledText="（此条留言已撤回）"
                  recallIcon={<RotateCcw className="size-3" />}
                  recallButtonClassName="h-6 px-1.5 text-xs text-ink-soft dark:text-ink"
                  loading={loadingMessages}
                  loadingText="正在翻阅往来信笺..."
                  hasMore={hasMoreMessages}
                  loadingMore={loadingMoreMessages}
                  onLoadMore={handleLoadOlderMessages}
                  loadMoreTestId="parent-messages-load-more"
                  emptyText="还没有往来留言，写下第一封温暖的家校信笺吧。"
                  scrollerClassName="relative min-h-64 max-h-96 rounded-sm border border-line-soft bg-paper/60 p-3"
                  contentClassName="flex flex-col gap-3"
                  bodyClassName="whitespace-pre-wrap text-sm text-ink"
                />

                {/* 低焦虑常用快捷沟通模板 */}
                <div
                  className="flex flex-wrap items-center gap-1.5"
                  data-testid="parent-msg-quick-templates"
                >
                  <span className="text-xs text-ink-muted">快捷开场白：</span>
                  {PARENT_QUICK_TEMPLATES.map((tpl) => (
                    <Button
                      key={tpl.id}
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={sending}
                      data-testid={`parent-msg-template-${tpl.id}`}
                      onClick={() =>
                        setDraft(tpl.buildText(activeChild.displayName, selectedTeacherSalutation))
                      }
                      className="h-6 px-2 text-xs font-normal"
                    >
                      {tpl.label}
                    </Button>
                  ))}
                </div>

                {/* 待发送图片/文件附件预览条 */}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={MESSAGE_ATTACHMENT_ACCEPT}
                  onChange={handleFileSelected}
                  className="hidden"
                  data-testid="parent-msg-file-input"
                />
                {pendingAttachment ? (
                  <div
                    data-testid="parent-msg-pending-attachment"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-soft/80 px-3 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {pendingAttachment.previewUrl ? (
                        <img
                          src={pendingAttachment.previewUrl}
                          alt={pendingAttachment.file.name}
                          className="size-10 shrink-0 rounded-sm border border-line-soft object-cover"
                        />
                      ) : (
                        <FileText className="size-4 shrink-0 text-ink-you" />
                      )}
                      <div className="min-w-0">
                        <p className="truncate font-medium text-ink">
                          {pendingAttachment.file.name}
                        </p>
                        <p className="text-xs text-ink-muted">
                          {formatAttachmentSize(pendingAttachment.file.size)}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {draft.trim().length === 0 ? (
                        <Button
                          type="button"
                          size="xs"
                          disabled={sending || isSandbox}
                          data-testid="parent-msg-send-attachment-only-btn"
                          onClick={() => void handleSend("")}
                        >
                          <Send className="size-3" />
                          <span>{sending ? "发送中..." : "仅发附件"}</span>
                        </Button>
                      ) : null}
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        aria-label="移除待发送附件"
                        disabled={sending}
                        onClick={clearPendingAttachment}
                      >
                        <X className="size-3.5" />
                      </Button>
                    </div>
                  </div>
                ) : null}

                {selectedTeacherInQuietHours ? (
                  <div
                    data-testid="parent-quiet-hours-banner"
                    className="flex flex-col gap-2.5 rounded-sm border border-hi-deep/45 bg-sticky-yellow/35 px-3.5 py-2.5 text-xs text-ink"
                  >
                    <div className="flex items-start gap-2">
                      <Moon className="mt-0.5 size-4 shrink-0 text-orange-text" />
                      <div className="min-w-0 space-y-0.5">
                        <p className="font-medium">
                          {selectedTeacherSalutation}当前处于免打扰时段
                          {selectedTeacherQuietWindow ? `（${selectedTeacherQuietWindow}）` : ""}
                          ，预计 {selectedTeacherNextAvailableLabel} 恢复办公
                        </p>
                        <p className="text-ink-soft">
                          默认将定时至办公时段送达，不打扰老师休息；如遇紧急情况也可选择立即发送。
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="xs"
                        variant={willScheduleDelivery ? "default" : "outline"}
                        disabled={isSandbox || sending || !selectedTeacherNextAvailableAt}
                        data-testid="quiet-hours-mode-scheduled"
                        onClick={() => setDeliveryMode("scheduled")}
                        className="h-7 gap-1 px-2.5 text-xs"
                      >
                        <Clock className="size-3" />
                        <span>定时至办公时段送达（{selectedTeacherNextAvailableLabel}）</span>
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant={!willScheduleDelivery ? "default" : "outline"}
                        disabled={isSandbox || sending}
                        data-testid="quiet-hours-mode-immediate"
                        onClick={() => setDeliveryMode("immediate")}
                        className="h-7 gap-1 px-2.5 text-xs"
                      >
                        <Send className="size-3" />
                        <span>立即发送</span>
                      </Button>
                    </div>
                  </div>
                ) : null}

                <VoiceComposeBar
                  draft={draft}
                  onDraftChange={setDraft}
                  sending={sending}
                  onSubmit={handleSend}
                  isSandbox={isSandbox}
                  sandboxNotice="当前处于只读体验模式，发送信笺将被安全拦截。"
                  showVoiceRecorder={showVoiceRecorder}
                  onShowVoiceRecorderChange={setShowVoiceRecorder}
                  recordedVoice={recordedVoice}
                  onRecordedVoiceChange={setRecordedVoice}
                  sendingVoice={sendingVoice}
                  onSendVoice={handleSendVoiceMessage}
                  voiceRecorderTestIdPrefix="parent-msg-voice-recorder"
                  voiceSendTestId="parent-msg-voice-send-btn"
                  voiceToggleTestId="parent-msg-voice-toggle-btn"
                  promptStock="paper"
                  promptSeed="parent-message-composer"
                  placeholder={`给${selectedTeacherSalutation}写一封简短温暖的信笺...`}
                  textareaAriaLabel="输入家校信笺内容"
                  extraTools={
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 gap-1 px-2 text-xs"
                        disabled={isSandbox || sending}
                        data-testid="parent-msg-attach-btn"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Paperclip className="size-3.5" />
                        <span>图片/文件</span>
                      </Button>
                      <InlineTextAssistTrigger
                        role="parent"
                        scenario="parent_message"
                        value={draft}
                        onChange={setDraft}
                        contextHint={`学生 ${activeChild.displayName} 的家长致${selectedTeacherSalutation}（${selectedTeacher.className}）的家校私信`}
                        testIdPrefix="parent-direct-msg-assist"
                      />
                    </>
                  }
                  footerHint={
                    willScheduleDelivery
                      ? `将定时于 ${selectedTeacherNextAvailableLabel} 送达 · 关于 ${activeChild.displayName}`
                      : `关于 ${activeChild.displayName} 的家校私信`
                  }
                />
              </>
            ) : null}
          </Paper>
        </div>
      )}
        </TabsContent>

        <TabsContent value="notices" className="mt-0 flex flex-col gap-5">
          {/* 学校与班级通知列表（Tabs 筛选 + 一键全部确认已读回执 + 公告追问） */}
          <Paper stock="paper" seed="parent-notices-sheet" className="space-y-4 p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
                <Bell className="size-5 text-marker" />
                <span>学校与班级通知回执</span>
              </h3>

              <div className="flex flex-wrap items-center gap-2 print:hidden">
                {unreadAnnouncements.length > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    data-testid="messages-ack-all-notices-btn"
                    disabled={batchAcking}
                    onClick={() => void handleAckAllAnnouncements()}
                  >
                    <CheckCheck className="size-3.5" />
                    <span>
                      {batchAcking
                        ? "确认中..."
                        : `一键全部确认已读 (${unreadAnnouncements.length})`}
                    </span>
                  </Button>
                ) : null}

                <Tabs
                  value={noticeFilter}
                  onValueChange={(v) => setNoticeFilter(v as "all" | "unread" | "pinned")}
                >
                  <TabsList>
                    <TabsTrigger value="all">全部 ({announcements.length})</TabsTrigger>
                    <TabsTrigger value="unread">待回执 ({unreadAnnouncements.length})</TabsTrigger>
                    <TabsTrigger value="pinned">
                      置顶 ({announcements.filter((a) => a.isPinned).length})
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
              </div>
            </div>

            {filteredAnnouncements.length === 0 ? (
              <p className="py-4 text-center text-sm text-ink-muted">
                当前筛选条件下暂无班级通知，一切井然有序。
              </p>
            ) : (
              <ParentNoticeAckCardList
                items={filteredAnnouncements}
                variant="full"
                isAcked={isAnnouncementAcked}
                ackingNoticeId={ackingNoticeId}
                batchAckingNotices={batchAcking}
                onAckSingle={handleAckAnnouncement}
                ackTestIdPrefix="messages-ack-notice"
                highlightedNoticeId={highlightedNoticeId}
                studentUserId={activeChild.studentId}
                onFormSubmitted={onRefreshChildHub}
                onItemRef={(id, el) => {
                  noticeRefs.current[id] = el;
                }}
                renderExtraFooter={(ann) => (
                  <div className="pt-2 print:hidden">
                    <ClassCommentThread
                      targetType="announcement"
                      targetId={ann.id}
                      variant="parent"
                      title="公告追问与老师回复"
                      defaultExpanded={false}
                      initialAllowComments={ann.allowComments ?? true}
                      guardWrite={guardWrite}
                      emptyHint="对通知时间或准备物品有疑问？可在这里温和追问老师。"
                      testIdPrefix={`parent-ann-comments-${ann.id}`}
                    />
                  </div>
                )}
              />
            )}
          </Paper>
        </TabsContent>

        <TabsContent value="conference" className="mt-0 flex flex-col gap-5">
          {/* 家长会与教师答疑预约（卡片列表、实时余量、原位选档与截止前原子改约） */}
          <ParentConferenceSection
            studentId={activeChild.studentId}
            studentName={activeChild.displayName}
            highlightedEventId={highlightedConferenceId}
            onOpenConferenceCountChange={setOpenConferenceCount}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
