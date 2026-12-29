import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BarChart3,
  BellRing,
  CalendarClock,
  CheckCheck,
  ClipboardList,
  Clock,
  Download,
  Mail,
  Megaphone,
  MessageSquare,
  MoreHorizontal,
  Pin,
  Plus,
  Search,
  Send,
  Share2,
  Trash2,
  Undo2,
  Users,
  X,
} from "lucide-react";
import type {
  AnnouncementFormField,
  AnnouncementFormFieldType,
  AnnouncementFormType,
  AnnouncementItem,
  AnnouncementReceiptsResponse,
  HomeSchoolContactParent,
  HomeSchoolThreadMessage,
  SchoolClassSummary,
} from "@shared/types";
import {
  createAnnouncement,
  createBatchIdempotencyKey,
  deleteAnnouncement,
  fetchAnnouncementReceipts,
  fetchTeacherMessageThreads,
  fetchTeacherThreadMessages,
  getActiveProviderRequestConfig,
  isOfflineQueuedError,
  listAnnouncements,
  loadClientAISettings,
  remindAnnouncementUnread,
  sendTeacherBatchMessagesApi,
  sendTeacherThreadMessageApi,
  toggleAnnouncementPin,
  translateMessageApi,
  updateAnnouncement,
} from "@/api";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { InlineTextAssistTrigger } from "@/features/agent/InlineTextAssistTrigger";
import {
  MessageTimelineBubbleList,
  type MessageTranslationViewState,
} from "@/features/messaging/MessageTimelineBubbleList";
import { useHomeSchoolMessageActions } from "@/features/messaging/useHomeSchoolMessageActions";
import { VoiceComposeBar } from "@/features/messaging/VoiceComposeBar";
import { ClassCommentThread } from "@/features/shared/ClassCommentThread";
import { AnnouncementFormSummarySheet } from "@/features/shared/AnnouncementFormCard";
import { resolveDefaultTranslationTargetLocale } from "@/lib/messaging-utils";
import { formatShortMonthDayTime } from "@/lib/datetime";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import type { TeacherTabId } from "./shared";
import {
  useTeacherViewAssistantContext,
  type TeacherViewAssistantContextInput,
} from "./useTeacherViewAssistantContext";
import { TeacherRecycleBinSheet } from "./TeacherRecycleBinSheet";
import { TeacherConferencePanel } from "./TeacherConferencePanel";
import { ShareLinkDialog, type ShareLinkDialogTarget } from "@/features/share/ShareLinkDialog";
import { exportAnnouncementReceiptsCsv } from "@/lib/wechat-share";

import type { PendingAgentPrefill, PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";

export interface TeacherMessagesViewProps {
  classes: SchoolClassSummary[];
  initialAnnouncements: AnnouncementItem[];
  currentUserId: string;
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  onNavigateTab?: (tab: TeacherTabId) => void;
  onRefreshWorkspace?: () => void;
  initialStudentId?: string | null;
  initialParentId?: string | null;
  onClearInitialStudentId?: () => void;
  pendingAgentPrefill?: PendingAgentPrefill | null;
  onClearPendingPrefill?: (nonce?: number) => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: (nonce?: number) => void;
}

export function TeacherMessagesView({
  classes,
  initialAnnouncements,
  currentUserId,
  selectedClassId,
  initialStudentId,
  initialParentId,
  onClearInitialStudentId,
  pendingAgentPrefill,
  onClearPendingPrefill,
  pendingEntityFocus,
  onClearEntityFocus,
}: TeacherMessagesViewProps) {
  const { isSandbox, guardWrite } = useRoleSandboxWriteGuard("教师");
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  // Direct Messages State
  const [contacts, setContacts] = useState<HomeSchoolContactParent[]>([]);
  const [searchContact, setSearchContact] = useState("");
  const [activeContact, setActiveContact] = useState<HomeSchoolContactParent | null>(null);
  const activeContactRef = useRef<HomeSchoolContactParent | null>(null);
  const loadSeqRef = useRef(0);
  const threadSeqRef = useRef(0);
  const prevClassIdRef = useRef<string | undefined>(activeClass?.id);
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  const setActiveContactSync = useCallback((next: HomeSchoolContactParent | null) => {
    activeContactRef.current = next;
    setActiveContact(next);
  }, []);
  const [threadMessages, setThreadMessages] = useState<HomeSchoolThreadMessage[]>([]);
  const [messageDraft, setMessageDraft] = useState("");
  const [sendingMsg, setSendingMsg] = useState(false);
  const [translationsByMessageId, setTranslationsByMessageId] = useState<
    Record<string, MessageTranslationViewState>
  >({});
  const translationCacheRef = useRef<Map<string, { translatedText: string; targetLocale: "zh-CN" | "en" }>>(
    new Map(),
  );

  const activeThreadKey = activeContact
    ? `${activeContact.studentId}:${activeContact.parentId}`
    : null;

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
    setMessages: setThreadMessages,
    sendVoiceMessage: useCallback(
      async (attachment) => {
        if (!activeContact) {
          throw new Error("未选择联系人");
        }
        const targetStudentId = activeContact.studentId;
        const targetParentId = activeContact.parentId;
        const targetClassId = activeContact.classId || activeClass?.id;
        const res = await sendTeacherThreadMessageApi(targetStudentId, targetParentId, {
          body: "",
          classId: targetClassId,
          ...attachment,
        });
        setContacts((prev) =>
          prev.map((c) =>
            c.studentId === targetStudentId && c.parentId === targetParentId
              ? { ...c, lastMessagePreview: "[语音消息]" }
              : c,
          ),
        );
        return res;
      },
      [activeClass?.id, activeContact],
    ),
    voiceGuardLabel: "发送家校语音消息",
    voiceSuccessMessage: "已发送语音消息",
    recallGuardLabel: "撤回家校消息",
    recallSuccessMessage: "已撤回消息",
  });

  // Active sub-tab & unified inline compose card + Module Recycle Bin
  const [activeSubTab, setActiveSubTab] = useState<"letters" | "announcements" | "class-qa" | "conferences">("letters");
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeMode, setComposeMode] = useState<"announcement" | "batch_dm">("announcement");
  const [recycleBinOpen, setRecycleBinOpen] = useState(false);
  const [sendingBatch, setSendingBatch] = useState(false);

  // Announcements State
  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>(initialAnnouncements);
  const [editingAnn, setEditingAnn] = useState<AnnouncementItem | null>(null);
  const [annTitle, setAnnTitle] = useState("");
  const [annBody, setAnnBody] = useState("");
  const [annAllowComments, setAnnAllowComments] = useState(true);
  const [savingAnn, setSavingAnn] = useState(false);

  // Receipts Sheet
  const [receiptsOpen, setReceiptsOpen] = useState(false);
  const [receiptsData, setReceiptsData] = useState<AnnouncementReceiptsResponse | null>(null);
  const [receiptsTitle, setReceiptsTitle] = useState("");
  const [exportingReceipts, setExportingReceipts] = useState(false);
  const [shareTarget, setShareTarget] = useState<ShareLinkDialogTarget | null>(null);

  const messagesAssistantInput = useMemo<TeacherViewAssistantContextInput>(() => {
    const unreadContactCount = contacts.filter((c) => (c.unreadCount ?? 0) > 0).length;
    return {
      view: "messages",
      activeClass: activeClass
        ? {
            id: activeClass.id,
            className: activeClass.className,
            subject: activeClass.subject,
            studentCount: activeClass.studentCount,
          }
        : null,
      contactCount: contacts.length,
      unreadContactCount,
      announcementCount: announcements.length,
      activeContact: activeContact
        ? {
            studentId: activeContact.studentId,
            studentName: activeContact.studentName,
            parentId: activeContact.parentId,
            parentName: activeContact.parentName,
            unreadCount: activeContact.unreadCount,
          }
        : null,
      activeReceipt:
        receiptsOpen && receiptsData
          ? {
              announcementId: receiptsData.announcementId,
              title: receiptsTitle || "班级公告",
              readCount: receiptsData.acknowledgedCount,
              unreadCount: receiptsData.unacknowledged?.length ?? 0,
            }
          : null,
    };
  }, [
    activeClass,
    activeContact,
    announcements.length,
    contacts,
    receiptsData,
    receiptsOpen,
    receiptsTitle,
  ]);
  useTeacherViewAssistantContext(messagesAssistantInput);

  const loadData = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    const [threadsRes, annRes] = await Promise.allSettled([
      fetchTeacherMessageThreads(activeClass?.id),
      listAnnouncements(activeClass?.id),
    ]);
    if (seq !== loadSeqRef.current) return;
    if (threadsRes.status === "fulfilled") {
      const list = threadsRes.value.contacts ?? [];
      setContacts(list);
      if (list.length > 0 && !activeContactRef.current) {
        setActiveContactSync(list[0]);
      }
    }
    if (annRes.status === "fulfilled") {
      setAnnouncements(annRes.value.announcements ?? []);
    }
  }, [activeClass?.id, setActiveContactSync]);

  useEffect(() => {
    if (prevClassIdRef.current !== activeClass?.id) {
      prevClassIdRef.current = activeClass?.id;
      threadSeqRef.current += 1;
      setActiveContactSync(null);
      setThreadMessages([]);
    }
    void loadData();
  }, [activeClass?.id, loadData, setActiveContactSync]);

  useEffect(() => {
    return () => {
      loadSeqRef.current += 1;
      threadSeqRef.current += 1;
    };
  }, []);

  const loadThread = useCallback(async (contact: HomeSchoolContactParent) => {
    const seq = ++threadSeqRef.current;
    try {
      const res = await fetchTeacherThreadMessages(contact.studentId, contact.parentId);
      if (seq !== threadSeqRef.current) return;
      setThreadMessages(res.messages ?? []);
    } catch {
      if (seq !== threadSeqRef.current) return;
      setThreadMessages([]);
    }
  }, []);

  useEffect(() => {
    if (activeContact) {
      void loadThread(activeContact);
    }
  }, [activeContact, loadThread]);

  const consumedPrefillNonceRef = useRef<number>(0);
  const consumedFocusNonceRef = useRef<number>(0);
  const pendingContactLookupRef = useRef<{ studentId?: string; parentId?: string } | null>(null);

  useEffect(() => {
    if (!initialStudentId || contacts.length === 0) return;
    const matched =
      (initialParentId &&
        contacts.find((c) => c.studentId === initialStudentId && c.parentId === initialParentId)) ||
      contacts.find((c) => c.studentId === initialStudentId);
    if (matched) {
      setActiveContactSync(matched);
      setMobileShowDetail(true);
    }
    onClearInitialStudentId?.();
  }, [contacts, initialParentId, initialStudentId, onClearInitialStudentId, setActiveContactSync]);

  // 联系人列表到达后自动匹配预填或深链目标家长会话
  useEffect(() => {
    const lookup = pendingContactLookupRef.current;
    if (!lookup || contacts.length === 0) return;
    const matched =
      (lookup.parentId && contacts.find((c) => c.parentId === lookup.parentId)) ||
      (lookup.studentId && contacts.find((c) => c.studentId === lookup.studentId)) ||
      null;
    if (matched) {
      setActiveContactSync(matched);
      setMobileShowDetail(true);
      pendingContactLookupRef.current = null;
    }
  }, [contacts, setActiveContactSync]);

  // 消费公告与家校消息预填草稿
  useEffect(() => {
    if (
      !pendingAgentPrefill ||
      consumedPrefillNonceRef.current === pendingAgentPrefill.nonce
    ) {
      return;
    }
    const draft = pendingAgentPrefill.draftParams ?? {};
    if (pendingAgentPrefill.formKey === "announcement") {
      consumedPrefillNonceRef.current = pendingAgentPrefill.nonce;
      setActiveSubTab("announcements");
      setComposeMode("announcement");
      setEditingAnn(null);
      const titleVal =
        (typeof draft.titleZh === "string" && draft.titleZh) ||
        (typeof draft.title === "string" && draft.title) ||
        "";
      const bodyVal =
        (typeof draft.bodyZh === "string" && draft.bodyZh) ||
        (typeof draft.content === "string" && draft.content) ||
        (typeof draft.body === "string" && draft.body) ||
        "";
      setAnnTitle(titleVal);
      setAnnBody(bodyVal);
      if (typeof draft.allowComments === "boolean") {
        setAnnAllowComments(draft.allowComments);
      }
      setComposeOpen(true);
      onClearPendingPrefill?.(pendingAgentPrefill.nonce);
      return;
    }
    if (pendingAgentPrefill.formKey === "home_school_message") {
      consumedPrefillNonceRef.current = pendingAgentPrefill.nonce;
      setActiveSubTab("letters");
      const msgVal =
        (typeof draft.body === "string" && draft.body) ||
        (typeof draft.content === "string" && draft.content) ||
        (typeof draft.message === "string" && draft.message) ||
        "";
      if (msgVal) {
        setMessageDraft(msgVal);
      }
      const targetStudentId =
        typeof draft.studentId === "string" && draft.studentId.trim()
          ? draft.studentId.trim()
          : undefined;
      const targetParentId =
        typeof draft.parentId === "string" && draft.parentId.trim()
          ? draft.parentId.trim()
          : typeof draft.recipientUserId === "string" && draft.recipientUserId.trim()
            ? draft.recipientUserId.trim()
            : undefined;
      if (targetStudentId || targetParentId) {
        const matched =
          (targetParentId && contacts.find((c) => c.parentId === targetParentId)) ||
          (targetStudentId && contacts.find((c) => c.studentId === targetStudentId)) ||
          null;
        if (matched) {
          setActiveContactSync(matched);
          setMobileShowDetail(true);
        } else {
          pendingContactLookupRef.current = {
            studentId: targetStudentId,
            parentId: targetParentId,
          };
        }
      }
      onClearPendingPrefill?.(pendingAgentPrefill.nonce);
    }
  }, [contacts, onClearPendingPrefill, pendingAgentPrefill, setActiveContactSync]);

  // 消费来源深链定位
  useEffect(() => {
    if (!pendingEntityFocus || consumedFocusNonceRef.current === pendingEntityFocus.nonce) {
      return;
    }
    consumedFocusNonceRef.current = pendingEntityFocus.nonce;
    if (
      pendingEntityFocus.subtab === "announcements" ||
      pendingEntityFocus.entityType === "announcement"
    ) {
      setActiveSubTab("announcements");
    } else if (pendingEntityFocus.subtab === "class-qa") {
      setActiveSubTab("class-qa");
    } else if (pendingEntityFocus.subtab === "letters" || pendingEntityFocus.studentId) {
      setActiveSubTab("letters");
    }
    if (pendingEntityFocus.studentId) {
      const matched = contacts.find((c) => c.studentId === pendingEntityFocus.studentId);
      if (matched) {
        setActiveContactSync(matched);
        setMobileShowDetail(true);
      } else {
        pendingContactLookupRef.current = { studentId: pendingEntityFocus.studentId };
      }
    }
    onClearEntityFocus?.(pendingEntityFocus.nonce);
  }, [contacts, onClearEntityFocus, pendingEntityFocus, setActiveContactSync]);

  useAgentWorkspaceRefresh(["announcements", "messages", "notifications"], () => {
    void loadData();
    if (activeContactRef.current) {
      void loadThread(activeContactRef.current);
    }
  });

  const handleTranslateMessage = useCallback(
    async (msg: HomeSchoolThreadMessage) => {
      if (msg.isRecalled || !msg.body.trim()) return;
      const targetLocale = resolveDefaultTranslationTargetLocale(msg.body, "zh-CN");
      const cacheKey = `${msg.id}:${targetLocale}`;
      const cached = translationCacheRef.current.get(cacheKey);

      if (cached) {
        setTranslationsByMessageId((prev) => {
          const current = prev[msg.id];
          const nextVisible = !(current?.visible && current.targetLocale === cached.targetLocale);
          return {
            ...prev,
            [msg.id]: {
              translatedText: cached.translatedText,
              targetLocale: cached.targetLocale,
              visible: nextVisible,
              loading: false,
            },
          };
        });
        return;
      }

      setTranslationsByMessageId((prev) => ({
        ...prev,
        [msg.id]: {
          translatedText: prev[msg.id]?.translatedText ?? "",
          targetLocale,
          visible: false,
          loading: true,
        },
      }));

      try {
        const aiConfig = getActiveProviderRequestConfig(loadClientAISettings(currentUserId));
        const res = await translateMessageApi(msg.id, {
          targetLocale,
          provider: aiConfig.provider,
          model: aiConfig.model,
          apiKey: aiConfig.apiKey,
          baseUrl: aiConfig.baseUrl,
        });
        translationCacheRef.current.set(cacheKey, {
          translatedText: res.translatedText,
          targetLocale: res.targetLocale,
        });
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
        setTranslationsByMessageId((prev) => {
          const next = { ...prev };
          delete next[msg.id];
          return next;
        });
        toast.error(err instanceof Error ? err.message : "消息翻译失败，请稍后重试");
      }
    },
    [currentUserId],
  );

  const filteredContacts = useMemo(() => {
    const q = searchContact.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.parentName.toLowerCase().includes(q) ||
        c.studentName.toLowerCase().includes(q) ||
        c.className.toLowerCase().includes(q),
    );
  }, [contacts, searchContact]);

  const handleSendDirect = async (rawText: string) => {
    const body = rawText.trim();
    if (!body || !activeContact) return;
    if (!guardWrite("发送家校书信")) return;
    setSendingMsg(true);
    try {
      const res = await sendTeacherThreadMessageApi(
        activeContact.studentId,
        activeContact.parentId,
        {
          body,
          classId: activeContact.classId || activeClass?.id,
        },
        { offlineLabel: `给「${activeContact.parentName}」发送家校书信` },
      );
      setThreadMessages((prev) => [...prev, res.message]);
      setMessageDraft("");
    } catch (err) {
      if (isOfflineQueuedError(err)) {
        setMessageDraft("");
        toast.info(err.message);
        return;
      }
      toast.error(err instanceof Error ? err.message : "发送书信失败");
    } finally {
      setSendingMsg(false);
    }
  };

  const handleBatchSend = async () => {
    if (!annBody.trim() || contacts.length === 0) return;
    if (!guardWrite("批量发送家校通知")) return;
    setSendingBatch(true);
    try {
      const res = await sendTeacherBatchMessagesApi({
        idempotencyKey: createBatchIdempotencyKey(),
        subjectTemplate: `${activeClass?.className ?? "班级"}家校通知`,
        bodyTemplate: annBody.trim(),
        recipients: contacts.map((c) => ({
          studentId: c.studentId,
          parentId: c.parentId,
        })),
      });
      toast.success(`已向 ${res.sentCount ?? contacts.length} 位家长批量发送通知`);
      setAnnBody("");
      setComposeOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量发送失败");
    } finally {
      setSendingBatch(false);
    }
  };

  const openCreateAnnouncement = () => {
    setEditingAnn(null);
    setAnnTitle("");
    setAnnBody("");
    setAnnAllowComments(true);
    setComposeMode("announcement");
    setComposeOpen(true);
    setActiveSubTab("announcements");
  };

  const openEditAnnouncement = (ann: AnnouncementItem) => {
    setEditingAnn(ann);
    setAnnTitle(ann.titleZh);
    setAnnBody(ann.bodyZh);
    setAnnAllowComments(ann.allowComments ?? true);
    setComposeMode("announcement");
    setComposeOpen(true);
    setActiveSubTab("announcements");
  };

  // 定时发布与家校收集表 / 投票 / 电子签名构筑状态
  const [annScheduledAt, setAnnScheduledAt] = useState("");
  const [annAttachForm, setAnnAttachForm] = useState(false);
  const [annFormType, setAnnFormType] = useState<AnnouncementFormType>("collection");
  const [annFormTitle, setAnnFormTitle] = useState("");
  const [annFormRequireSignature, setAnnFormRequireSignature] = useState(false);
  const [annFormDeadlineAt, setAnnFormDeadlineAt] = useState("");
  const [annFormFields, setAnnFormFields] = useState<
    Array<{
      id: string;
      label: string;
      type: AnnouncementFormFieldType;
      required: boolean;
      optionsText: string;
    }>
  >([
    {
      id: "field_1",
      label: "是否参加本次活动",
      type: "single_choice",
      required: true,
      optionsText: "参加\n不参加",
    },
  ]);
  const [summaryTargetAnn, setSummaryTargetAnn] = useState<AnnouncementItem | null>(null);

  const handleSaveAnnouncement = async () => {
    if (!guardWrite(editingAnn ? "编辑班级公告" : "发布班级公告")) return;
    if (!annTitle.trim() || !annBody.trim()) {
      toast.error("请填写公告标题和正文");
      return;
    }

    let scheduledPublishAtIso: string | undefined;
    if (!editingAnn && annScheduledAt.trim()) {
      const parsed = new Date(annScheduledAt);
      if (Number.isNaN(parsed.getTime())) {
        toast.error("定时发布时间格式无效");
        return;
      }
      scheduledPublishAtIso = parsed.toISOString();
    }

    let formPayload:
      | {
          formType: AnnouncementFormType;
          titleZh?: string;
          fields: AnnouncementFormField[];
          requireSignature: boolean;
          deadlineAt?: string;
          allowEditBeforeDeadline: boolean;
        }
      | undefined;
    if (!editingAnn && annAttachForm) {
      const parsedFields: AnnouncementFormField[] = annFormFields
        .filter((f) => f.label.trim())
        .map((f, idx) => {
          const opts =
            f.type === "single_choice" || f.type === "multi_choice"
              ? f.optionsText
                  .split(/\r?\n|[,，]/)
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .map((optText, optIdx) => ({
                    id: `opt_${idx + 1}_${optIdx + 1}`,
                    labelZh: optText,
                    labelEn: optText,
                  }))
              : undefined;
          return {
            id: f.id || `field_${idx + 1}`,
            labelZh: f.label.trim(),
            labelEn: f.label.trim(),
            type: f.type,
            required: f.required,
            options: opts,
          };
        });
      if (parsedFields.length === 0 && !annFormRequireSignature) {
        toast.error("请至少添加一个收集表字段或开启电子签名");
        return;
      }
      let deadlineIso: string | undefined;
      if (annFormDeadlineAt.trim()) {
        const parsedDeadline = new Date(annFormDeadlineAt);
        if (!Number.isNaN(parsedDeadline.getTime())) {
          deadlineIso = parsedDeadline.toISOString();
        }
      }
      formPayload = {
        formType: annFormType,
        titleZh: annFormTitle.trim() || undefined,
        fields: parsedFields,
        requireSignature: annFormRequireSignature,
        deadlineAt: deadlineIso,
        allowEditBeforeDeadline: true,
      };
    }

    setSavingAnn(true);
    try {
      if (editingAnn) {
        await updateAnnouncement(editingAnn.id, {
          titleZh: annTitle.trim(),
          titleEn: annTitle.trim(),
          bodyZh: annBody.trim(),
          bodyEn: annBody.trim(),
          allowComments: annAllowComments,
        });
        toast.success("已更新班级公告");
      } else {
        await createAnnouncement({
          classId: activeClass?.id,
          titleZh: annTitle.trim(),
          titleEn: annTitle.trim(),
          bodyZh: annBody.trim(),
          bodyEn: annBody.trim(),
          audience: "all",
          priority: "normal",
          allowComments: annAllowComments,
          scheduledPublishAt: scheduledPublishAtIso,
          form: formPayload,
        });
        toast.success(scheduledPublishAtIso ? "已创建定时发布公告" : "已发布班级公告");
      }
      setEditingAnn(null);
      setAnnTitle("");
      setAnnBody("");
      setAnnScheduledAt("");
      setAnnAttachForm(false);
      setAnnFormTitle("");
      setAnnFormRequireSignature(false);
      setAnnFormDeadlineAt("");
      setComposeOpen(false);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存公告失败");
    } finally {
      setSavingAnn(false);
    }
  };

  const openReceiptsSheet = async (ann: AnnouncementItem) => {
    setReceiptsTitle(ann.titleZh);
    setReceiptsOpen(true);
    setReceiptsData(null);
    try {
      const res = await fetchAnnouncementReceipts(ann.id);
      setReceiptsData(res);
    } catch {
      setReceiptsData(null);
    }
  };

  const handleRemindUnread = async (annId: string) => {
    if (!guardWrite("催读未读家长")) return;
    try {
      const res = await remindAnnouncementUnread(annId);
      toast.success(`已向 ${res.remindedCount ?? 0} 位未读家长发送提醒`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提醒失败");
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <Tabs
        value={activeSubTab}
        onValueChange={(v) => setActiveSubTab(v as "letters" | "announcements" | "class-qa" | "conferences")}
        className="w-full"
      >
        <TabsList layout="scroll" className="w-full max-w-full sm:w-fit">
          <TabsTrigger value="letters" className="gap-1.5">
            <Mail className="size-4" />
            <span>家校书信 ({contacts.length})</span>
          </TabsTrigger>
          <TabsTrigger value="announcements" className="gap-1.5">
            <Megaphone className="size-4" />
            <span>班级公告 ({announcements.length})</span>
          </TabsTrigger>
          <TabsTrigger value="class-qa" className="gap-1.5" data-testid="teacher-class-qa-tab">
            <MessageSquare className="size-4" />
            <span>班级答疑区</span>
          </TabsTrigger>
          <TabsTrigger value="conferences" className="gap-1.5" data-testid="teacher-conferences-tab">
            <CalendarClock className="size-4" />
            <span>家长会与答疑</span>
          </TabsTrigger>
        </TabsList>

        {/* 家校书信 Master-Detail */}
        <TabsContent value="letters" className="mt-4">
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* 左栏联系人活页目录 */}
            <div className={`${mobileShowDetail ? "hidden lg:block" : "block"} lg:col-span-4`}>
              <Paper stock="index-card" seed="msg-contacts-dir" className="flex h-[560px] flex-col p-4">
                <div className="relative mb-3">
                  <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted" />
                  <Input
                    value={searchContact}
                    onChange={(e) => setSearchContact(e.target.value)}
                    placeholder="搜索家长或学生姓名..."
                    className="pl-9"
                  />
                </div>
                <ScrollArea className="flex-1 pr-1">
                  {filteredContacts.length === 0 ? (
                    <Empty seed="contacts-empty">
                      <EmptyHeader>
                        <EmptyMedia doodle="paper-plane" size={56} />
                        <EmptyTitle>暂无联系人</EmptyTitle>
                        <EmptyDescription>家长绑定学生后将自动出现在此活页通讯录。</EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {filteredContacts.map((c) => {
                        const selected =
                          activeContact?.parentId === c.parentId &&
                          activeContact?.studentId === c.studentId;
                        return (
                          <Button
                            key={`${c.studentId}-${c.parentId}`}
                            type="button"
                            variant="ghost"
                            onClick={() => {
                              setActiveContactSync(c);
                              setMobileShowDetail(true);
                            }}
                            className={`h-auto w-full items-start justify-start gap-2.5 rounded-sm border p-3 text-left font-normal whitespace-normal ${
                              selected
                                ? "border-ink-you bg-paper-shade/80 hover:bg-paper-shade/80"
                                : "border-line-soft bg-paper/70 hover:bg-paper-shade/50"
                            }`}
                          >
                            <Avatar className="size-8 shrink-0">
                              <AvatarFallback>{c.parentName.slice(0, 2)}</AvatarFallback>
                            </Avatar>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-1">
                                <span className="truncate font-hand text-sm font-bold text-ink">
                                  {c.parentName}
                                </span>
                                {c.unreadCount > 0 ? (
                                  <Stamp
                                    text={`未读${c.unreadCount}`}
                                    shape="rect"
                                    ink="red"
                                    w={48}
                                    h={18}
                                    seed={`unr-${c.parentId}`}
                                  />
                                ) : null}
                              </div>
                              <p className="truncate text-xs text-ink-muted">
                                {c.studentName}家长 · {c.className}
                              </p>
                              {c.lastMessagePreview ? (
                                <p className="mt-1 truncate text-xs text-ink-soft">
                                  {c.lastMessagePreview}
                                </p>
                              ) : null}
                            </div>
                          </Button>
                        );
                      })}
                    </div>
                  )}
                </ScrollArea>
              </Paper>
            </div>

            {/* 右栏纸质信笺对话区 */}
            <div className={`${mobileShowDetail ? "block" : "hidden lg:block"} lg:col-span-8`}>
              <Paper stock="paper" rules="ruled" seed="msg-letter-pane" className="flex h-[560px] flex-col p-4 sm:p-5">
                {!activeContact ? (
                  <Empty seed="letter-select-empty" className="m-auto">
                    <EmptyHeader>
                      <EmptyMedia doodle="cup" size={56} />
                      <EmptyTitle>选择一位家长开始书信沟通</EmptyTitle>
                      <EmptyDescription>从左侧活页通讯录点选联系人，随时同步学习亮点与关怀。</EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2 pb-3">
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
                          <h3 className="font-hand text-lg font-bold text-ink">
                            致 {activeContact.parentName}（{activeContact.studentName}家长）
                          </h3>
                          <p className="text-xs text-ink-muted">{activeContact.className}</p>
                        </div>
                      </div>
                      <Badge variant="outline">纸质信笺</Badge>
                    </div>
                    <Separator />

                    <MessageTimelineBubbleList
                      messages={threadMessages}
                      isMine={(msg) => msg.senderId === currentUserId || msg.senderRole === "teacher"}
                      voiceTestIdPrefix="teacher-msg-voice"
                      formatDate={formatShortMonthDayTime}
                      onRecall={handleRecallMessage}
                      onTranslateMessage={handleTranslateMessage}
                      translationsByMessageId={translationsByMessageId}
                      recalledText="（已撤回一条消息）"
                      recallIcon={<Undo2 className="size-3" />}
                      recallButtonClassName="h-auto gap-0.5 px-1 py-0 font-sans text-xs font-normal text-ink-soft hover:bg-transparent hover:text-red dark:text-ink"
                      emptyText="暂无书信往来，写下第一句温暖问候吧。"
                      wrapperClassName="my-3 min-h-0 flex-1"
                      scrollerClassName="relative h-full pr-1"
                      contentClassName="flex flex-col gap-3 py-2"
                    />

                    <VoiceComposeBar
                      draft={messageDraft}
                      onDraftChange={setMessageDraft}
                      sending={sendingMsg}
                      onSubmit={handleSendDirect}
                      isSandbox={isSandbox}
                      showVoiceRecorder={showVoiceRecorder}
                      onShowVoiceRecorderChange={setShowVoiceRecorder}
                      recordedVoice={recordedVoice}
                      onRecordedVoiceChange={setRecordedVoice}
                      sendingVoice={sendingVoice}
                      onSendVoice={handleSendVoiceMessage}
                      voiceRecorderTestIdPrefix="teacher-msg-voice-recorder"
                      voiceSendTestId="teacher-msg-voice-send-btn"
                      voiceToggleTestId="teacher-msg-voice-toggle-btn"
                      voiceRecorderWrapperClassName="mb-2 space-y-2"
                      promptStock="slip"
                      promptSeed="teacher-msg-input"
                      placeholder="写一封温暖简洁的家校信笺（Enter 发送）..."
                      extraTools={
                        <InlineTextAssistTrigger
                          role="teacher"
                          scenario="direct_message"
                          value={messageDraft}
                          onChange={setMessageDraft}
                          contextHint={`发送给 ${activeContact.parentName}（${activeContact.studentName}家长，${activeContact.className}）的家校私信`}
                          testIdPrefix="teacher-direct-msg-assist"
                        />
                      }
                      footerHint="家校加密书信 · 支持消息撤回"
                    />
                  </>
                )}
              </Paper>
            </div>
          </div>
        </TabsContent>

        {/* 班级公告 */}
        <TabsContent value="announcements" className="mt-4">
          <Paper stock="paper" rules="ruled" seed="ann-board-paper" className="space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-hand text-xl font-bold text-ink">
                  {activeClass?.className ?? "班级"} · 班级公告与家校群发
                </h2>
                <p className="text-xs text-ink-muted">
                  同屏切换「公开班级公告」与「全班家长私信通知」，支持已读回执统计与一键催读
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  data-testid="messages-open-compose-btn"
                  onClick={() => {
                    if (composeOpen && !editingAnn) {
                      setComposeOpen(false);
                    } else {
                      openCreateAnnouncement();
                    }
                  }}
                >
                  <Plus className="size-4" />
                  <span>{composeOpen && !editingAnn ? "收起撰写框" : "撰写班级消息"}</span>
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="messages-more-menu-btn"
                      aria-label="更多公告操作"
                    >
                      <MoreHorizontal className="size-4" />
                      <span>更多</span>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      data-testid="messages-recycle-bin-btn"
                      onSelect={() => setRecycleBinOpen(true)}
                    >
                      <Trash2 className="size-4" />
                      <span>公告回收站</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>

            {composeOpen ? (
              <Paper
                stock="slip"
                edge="cut"
                tilt={false}
                seed="messages-inline-compose"
                data-testid="messages-inline-compose-card"
                className="space-y-3 border border-line-soft p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant={composeMode === "announcement" ? "default" : "outline"}
                      data-testid="messages-compose-mode-announcement"
                      onClick={() => setComposeMode("announcement")}
                    >
                      <Megaphone className="size-3.5" />
                      <span>{editingAnn ? "编辑班级公告" : "公开班级公告"}</span>
                    </Button>
                    {!editingAnn ? (
                      <Button
                        type="button"
                        size="sm"
                        variant={composeMode === "batch_dm" ? "default" : "outline"}
                        data-testid="messages-compose-mode-batch"
                        onClick={() => setComposeMode("batch_dm")}
                      >
                        <Users className="size-3.5" />
                        <span>全班家长私信通知 ({contacts.length})</span>
                      </Button>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label="收起撰写框"
                    onClick={() => {
                      setComposeOpen(false);
                      setEditingAnn(null);
                    }}
                  >
                    <X className="size-4" />
                  </Button>
                </div>

                <p className="text-xs text-ink-muted">
                  {composeMode === "announcement"
                    ? "公开班级公告：面向全班展示，支持置顶、家长已读回执统计与追问评论。"
                    : `全班家长私信通知：将以独立一对一私信形式发送给当前班级 ${contacts.length} 位已绑定家长，彼此互不可见。`}
                </p>

                {composeMode === "announcement" ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="ann-title" className="text-xs">
                      公告标题
                    </Label>
                    <Input
                      id="ann-title"
                      value={annTitle}
                      onChange={(e) => setAnnTitle(e.target.value)}
                      placeholder="例如：本周五下午家长开放日流程安排"
                    />
                  </div>
                ) : null}

                <div className="grid gap-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label htmlFor="ann-body" className="text-xs">
                      {composeMode === "announcement" ? "公告正文" : "私信通知内容"}
                    </Label>
                    <InlineTextAssistTrigger
                      role="teacher"
                      scenario={composeMode === "announcement" ? "announcement" : "batch_message"}
                      value={annBody}
                      onChange={setAnnBody}
                      contextHint={
                        composeMode === "announcement"
                          ? `${activeClass?.className ?? "班级"}公告${annTitle.trim() ? `，标题：${annTitle.trim()}` : ""}`
                          : `向 ${activeClass?.className ?? "当前班级"} 共 ${contacts.length} 位家长批量发送家校通知`
                      }
                      testIdPrefix={
                        composeMode === "announcement"
                          ? "teacher-ann-body-assist"
                          : "teacher-batch-msg-assist"
                      }
                    />
                  </div>
                  <Textarea
                    id="ann-body"
                    rows={4}
                    value={annBody}
                    onChange={(e) => setAnnBody(e.target.value)}
                    placeholder={
                      composeMode === "announcement"
                        ? "请清晰写明时间、地点及需要家长配合的事项..."
                        : "各位家长好，提醒孩子今晚带齐圆规和直尺，明天课堂进行几何作图探究..."
                    }
                  />
                </div>

                {composeMode === "announcement" && !editingAnn ? (
                  <div className="space-y-3 rounded-md border border-line-soft bg-paper-shade/30 p-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label htmlFor="ann-scheduled-at" className="text-xs">
                          定时发布时间（选填，留空立即发布）
                        </Label>
                        <Input
                          id="ann-scheduled-at"
                          type="datetime-local"
                          value={annScheduledAt}
                          onChange={(e) => setAnnScheduledAt(e.target.value)}
                          data-testid="ann-scheduled-publish-input"
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="flex items-end pb-1">
                        <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-ink">
                          <input
                            type="checkbox"
                            checked={annAttachForm}
                            onChange={(e) => setAnnAttachForm(e.target.checked)}
                            data-testid="ann-attach-form-checkbox"
                            className="h-4 w-4 cursor-pointer rounded border-border accent-accent"
                          />
                          <ClipboardList className="size-3.5 text-ink-you" />
                          <span>附加家校收集表 / 投票 / 电子签名</span>
                        </label>
                      </div>
                    </div>

                    {annAttachForm ? (
                      <div
                        className="space-y-3 border-t border-line-soft pt-3"
                        data-testid="ann-form-builder"
                      >
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <div className="space-y-1">
                            <Label className="text-xs">收集表类型</Label>
                            <Select
                              value={annFormType}
                              onValueChange={(v) => setAnnFormType(v as AnnouncementFormType)}
                            >
                              <SelectTrigger className="h-8 text-xs" data-testid="ann-form-type-select">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <SelectItem value="collection">信息收集表</SelectItem>
                                <SelectItem value="poll">班级投票</SelectItem>
                                <SelectItem value="signoff">电子签字确认</SelectItem>
                              </SelectContent>
                            </Select>
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">表单副标题（选填）</Label>
                            <Input
                              value={annFormTitle}
                              onChange={(e) => setAnnFormTitle(e.target.value)}
                              placeholder="如：秋游安全须知回执"
                              className="h-8 text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-xs">截止填报时间（选填）</Label>
                            <Input
                              type="datetime-local"
                              value={annFormDeadlineAt}
                              onChange={(e) => setAnnFormDeadlineAt(e.target.value)}
                              data-testid="ann-form-deadline-input"
                              className="h-8 text-xs"
                            />
                          </div>
                        </div>

                        <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
                          <input
                            type="checkbox"
                            checked={annFormRequireSignature}
                            onChange={(e) => setAnnFormRequireSignature(e.target.checked)}
                            data-testid="ann-form-require-signature"
                            className="h-4 w-4 cursor-pointer rounded border-border accent-accent"
                          />
                          <span>要求家长输入姓名进行电子签名确认</span>
                        </label>

                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-medium text-ink">题目与字段</span>
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              data-testid="ann-form-add-field-btn"
                              onClick={() =>
                                setAnnFormFields((prev) => [
                                  ...prev,
                                  {
                                    id: `field_${Date.now()}_${prev.length + 1}`,
                                    label: "",
                                    type: "text",
                                    required: true,
                                    optionsText: "",
                                  },
                                ])
                              }
                            >
                              <Plus className="size-3" />
                              <span>添加题目</span>
                            </Button>
                          </div>

                          {annFormFields.map((field, idx) => (
                            <div
                              key={field.id}
                              className="space-y-2 rounded-sm border border-line-soft bg-paper p-2.5"
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <Input
                                  value={field.label}
                                  onChange={(e) =>
                                    setAnnFormFields((prev) =>
                                      prev.map((item, i) =>
                                        i === idx ? { ...item, label: e.target.value } : item,
                                      ),
                                    )
                                  }
                                  placeholder={`题目 ${idx + 1} 标题`}
                                  className="h-8 flex-1 text-xs"
                                />
                                <Select
                                  value={field.type}
                                  onValueChange={(v) =>
                                    setAnnFormFields((prev) =>
                                      prev.map((item, i) =>
                                        i === idx
                                          ? { ...item, type: v as AnnouncementFormFieldType }
                                          : item,
                                      ),
                                    )
                                  }
                                >
                                  <SelectTrigger className="h-8 w-28 text-xs">
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="single_choice">单选</SelectItem>
                                    <SelectItem value="multi_choice">多选</SelectItem>
                                    <SelectItem value="text">文本填空</SelectItem>
                                  </SelectContent>
                                </Select>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  className="text-red"
                                  onClick={() =>
                                    setAnnFormFields((prev) => prev.filter((_, i) => i !== idx))
                                  }
                                >
                                  <X className="size-3.5" />
                                </Button>
                              </div>
                              {field.type === "single_choice" || field.type === "multi_choice" ? (
                                <Textarea
                                  rows={2}
                                  value={field.optionsText}
                                  onChange={(e) =>
                                    setAnnFormFields((prev) =>
                                      prev.map((item, i) =>
                                        i === idx ? { ...item, optionsText: e.target.value } : item,
                                      ),
                                    )
                                  }
                                  placeholder="每行输入一个选项，例如：参加（换行）不参加"
                                  className="text-xs"
                                />
                              ) : null}
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {composeMode === "announcement" ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        id="ann-allow-comments"
                        data-testid="ann-allow-comments-checkbox"
                        checked={annAllowComments}
                        onChange={(e) => setAnnAllowComments(e.target.checked)}
                        className="h-4 w-4 cursor-pointer rounded border-border accent-accent"
                      />
                      <Label htmlFor="ann-allow-comments" className="cursor-pointer text-xs text-ink">
                        允许班级成员在公告下方追问评论
                      </Label>
                    </div>
                  ) : (
                    <Badge variant="secondary" className="tabular-nums text-xs">
                      预计触达 {contacts.length} 位已绑定家长
                    </Badge>
                  )}

                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setComposeOpen(false);
                        setEditingAnn(null);
                      }}
                    >
                      取消
                    </Button>
                    {composeMode === "announcement" ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={savingAnn}
                        data-testid="messages-submit-announcement-btn"
                        onClick={() => void handleSaveAnnouncement()}
                      >
                        <Megaphone className="size-3.5" />
                        <span>{savingAnn ? "发布中..." : editingAnn ? "保存修改" : "确认发布"}</span>
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        disabled={sendingBatch || !annBody.trim()}
                        data-testid="messages-submit-batch-btn"
                        onClick={() => void handleBatchSend()}
                      >
                        <Send className="size-3.5" />
                        <span>{sendingBatch ? "发送中..." : "批量发送私信"}</span>
                      </Button>
                    )}
                  </div>
                </div>
              </Paper>
            ) : null}

            {announcements.length === 0 ? (
              <Empty seed="ann-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="star" size={56} />
                  <EmptyTitle>暂无班级公告</EmptyTitle>
                  <EmptyDescription>点击右上角「撰写班级消息」，支持置顶、家长已读回执与一键催读。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="flex flex-col gap-3">
                {announcements.map((ann) => (
                  <Paper key={ann.id} stock="slip" edge="cut" tilt={false} seed={`ann-card-${ann.id}`} className="p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-hand text-lg font-bold text-ink">{ann.titleZh}</h3>
                          {ann.isPinned ? (
                            <Stamp text="置顶" shape="rect" ink="red" w={44} h={20} seed={`pin-${ann.id}`} />
                          ) : null}
                          {ann.isScheduledPending ? (
                            <Badge variant="secondary" className="gap-1 text-xs" data-testid={`ann-scheduled-badge-${ann.id}`}>
                              <Clock className="size-3" />
                              <span>定时待发 · {formatShortMonthDayTime(ann.scheduledPublishAt || ann.publishedAt)}</span>
                            </Badge>
                          ) : null}
                          {ann.form ? (
                            <Badge variant="outline" className="gap-1 text-xs">
                              <ClipboardList className="size-3 text-ink-you" />
                              <span>含收集表</span>
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-xs text-ink-muted">
                          {ann.isScheduledPending
                            ? `计划于 ${formatShortMonthDayTime(ann.scheduledPublishAt || ann.publishedAt)} 自动发布`
                            : `发布于 ${formatShortMonthDayTime(ann.publishedAt)}`}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {ann.form ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid={`announcement-form-summary-btn-${ann.id}`}
                            onClick={() => setSummaryTargetAnn(ann)}
                          >
                            <BarChart3 className="size-3.5 text-ink-you" />
                            <span>收集统计 ({ann.form.submissionCount ?? 0})</span>
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid={`announcement-wechat-share-btn-${ann.id}`}
                          onClick={() =>
                            setShareTarget({
                              resourceType: "announcement",
                              resourceId: ann.id,
                              title: ann.titleZh,
                              body: ann.bodyZh,
                              className: activeClass?.className,
                              priority: ann.priority,
                            })
                          }
                        >
                          <Share2 className="size-3.5" />
                          <span>微信群分享</span>
                        </Button>
                        <Button type="button" size="sm" variant="outline" onClick={() => void openReceiptsSheet(ann)}>
                          <CheckCheck className="size-3.5" />
                          <span>已读回执</span>
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => void handleRemindUnread(ann.id)}>
                          <BellRing className="size-3.5" />
                          <span>催读</span>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            if (!guardWrite("切换公告置顶")) return;
                            void toggleAnnouncementPin(ann.id, !ann.isPinned).then(() => loadData());
                          }}
                        >
                          <Pin className="size-3.5" />
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => openEditAnnouncement(ann)}>
                          编辑
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="text-red"
                          onClick={() => {
                            if (!guardWrite("删除公告")) return;
                            void deleteAnnouncement(ann.id).then(() => {
                              toast.success("已移入回收站");
                              void loadData();
                            });
                          }}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                    <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-ink-soft">
                      {ann.bodyZh}
                    </p>
                    <div className="mt-3">
                      <ClassCommentThread
                        key={`announcement-${ann.id}`}
                        targetType="announcement"
                        targetId={ann.id}
                        variant="teacher"
                        title="公告追问与回复"
                        defaultExpanded={false}
                        allowToggleComments
                        initialAllowComments={ann.allowComments ?? true}
                        onAllowCommentsChanged={(next) => {
                          setAnnouncements((prev) =>
                            prev.map((item) =>
                              item.id === ann.id ? { ...item, allowComments: next } : item,
                            ),
                          );
                        }}
                        guardWrite={guardWrite}
                        testIdPrefix={`teacher-ann-comments-${ann.id}`}
                      />
                    </div>
                  </Paper>
                ))}
              </div>
            )}
          </Paper>
        </TabsContent>

        {/* 班级答疑讨论区 */}
        <TabsContent value="class-qa" className="mt-4">
          {activeClass ? (
            <ClassCommentThread
              key={`class_qa-${activeClass.id}`}
              targetType="class_qa"
              targetId={activeClass.id}
              variant="teacher"
              title={`${activeClass.className} · 班级答疑讨论区`}
              subtitle="集中解答本班学生的日常学科提问，支持置顶精华解答、标记已解决与移除不当内容。"
              defaultExpanded
              collapsible={false}
              guardWrite={guardWrite}
              testIdPrefix="teacher-class-qa"
            />
          ) : (
            <Paper stock="paper" seed="teacher-qa-empty" className="p-6 text-center text-sm text-ink-muted">
              请先选择或创建班级后再查看班级答疑讨论区。
            </Paper>
          )}
        </TabsContent>

        {/* 家长会与答疑预约管理 */}
        <TabsContent value="conferences" className="mt-4">
          <TeacherConferencePanel
            classes={classes}
            selectedClassId={activeClass?.id ?? selectedClassId}
          />
        </TabsContent>
      </Tabs>

      {/* 公告已读回执统计 Sheet */}
      <Sheet open={receiptsOpen} onOpenChange={setReceiptsOpen}>
        <SheetContent side="right" className="flex w-full flex-col sm:max-w-md">
          <SheetHeader>
            <SheetTitle>已读回执统计</SheetTitle>
            <SheetDescription>{receiptsTitle}</SheetDescription>
          </SheetHeader>
          <ScrollCueContainer direction="vertical" className="mt-5 flex-1 min-h-0" viewportClassName="h-full space-y-4">
            {!receiptsData ? (
              <p className="text-sm text-ink-muted">正在加载已读回执明细...</p>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary" className="tabular-nums">
                      站内已读 {receiptsData.acknowledgedCount} / {receiptsData.targetParentCount}
                    </Badge>
                    {(receiptsData.publicReceiptCount ?? 0) > 0 ? (
                      <Badge variant="outline" className="tabular-nums">
                        微信链接回执 {receiptsData.publicReceiptCount}
                      </Badge>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={exportingReceipts}
                    data-testid="announcement-receipts-export-csv-btn"
                    onClick={() => {
                      setExportingReceipts(true);
                      void exportAnnouncementReceiptsCsv(receiptsData.announcementId)
                        .then(() => toast.success("已导出公告回执名单（Excel UTF-8 CSV）"))
                        .catch((err) =>
                          toast.error(err instanceof Error ? err.message : "导出回执失败"),
                        )
                        .finally(() => setExportingReceipts(false));
                    }}
                  >
                    <Download className="size-3.5" />
                    <span>{exportingReceipts ? "导出中..." : "导出 CSV"}</span>
                  </Button>
                </div>
                <Separator />
                {(receiptsData.publicReceipts ?? []).length > 0 ? (
                  <>
                    <div className="space-y-2">
                      <p className="font-hand text-sm font-bold text-ink">
                        微信链接免登录回执 ({receiptsData.publicReceipts?.length ?? 0})
                      </p>
                      {(receiptsData.publicReceipts ?? []).map((pr) => (
                        <div key={pr.id} className="space-y-1 rounded-sm border border-line-soft px-3 py-2 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-ink">{pr.studentName}家长</span>
                            <div className="flex items-center gap-1.5">
                              <Badge variant="secondary">微信链接回执</Badge>
                              <span className="text-ink-muted">{formatShortMonthDayTime(pr.confirmedAt)}</span>
                            </div>
                          </div>
                          {pr.signerNote ? (
                            <p className="text-ink-muted">备注：{pr.signerNote}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                    <Separator />
                  </>
                ) : null}
                <div className="space-y-2">
                  <p className="font-hand text-sm font-bold text-ink">
                    未读家长 ({receiptsData.unacknowledged?.length ?? 0})
                  </p>
                  {(receiptsData.unacknowledged ?? []).length === 0 ? (
                    <p className="text-xs text-green">全班家长均已签收回执！</p>
                  ) : (
                    receiptsData.unacknowledged.map((u) => (
                      <div key={u.parentId} className="flex items-center justify-between rounded-sm border border-line-soft px-3 py-2 text-xs">
                        <span>{u.parentName}（{(u.studentNames ?? []).join("、")}家长）</span>
                        <Badge variant="outline">未读</Badge>
                      </div>
                    ))
                  )}
                </div>
                <Separator />
                <div className="space-y-2">
                  <p className="font-hand text-sm font-bold text-ink">
                    站内已签收家长 ({receiptsData.acknowledged?.length ?? 0})
                  </p>
                  {(receiptsData.acknowledged ?? []).map((a) => (
                    <div key={a.parentId} className="flex items-center justify-between gap-2 rounded-sm border border-line-soft px-3 py-2 text-xs">
                      <span>{a.parentName}（{(a.studentNames ?? []).join("、")}家长）</span>
                      <div className="flex items-center gap-1.5">
                        <Badge variant="outline">站内已读</Badge>
                        <span className="text-ink-muted">{formatShortMonthDayTime(a.acknowledgedAt)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </ScrollCueContainer>
        </SheetContent>
      </Sheet>

      {/* 公告模块内回收站抽屉 */}
      <TeacherRecycleBinSheet
        open={recycleBinOpen}
        onOpenChange={setRecycleBinOpen}
        defaultEntityType="announcement"
        title="公告与书信回收站"
        description="恢复误删的班级公告，恢复后可继续查看家长已读回执。"
        onRestored={() => {
          void loadData();
        }}
      />

      {/* 微信群免登录分享与接龙文案弹窗 */}
      <ShareLinkDialog
        open={Boolean(shareTarget)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setShareTarget(null);
        }}
        target={shareTarget}
      />

      {/* 收集表统计 / CSV 导出 / 未填提醒抽屉 */}
      {summaryTargetAnn ? (
        <AnnouncementFormSummarySheet
          open={Boolean(summaryTargetAnn)}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setSummaryTargetAnn(null);
          }}
          announcementId={summaryTargetAnn.id}
          announcementTitle={summaryTargetAnn.titleZh}
        />
      ) : null}
    </div>
  );
}
