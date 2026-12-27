import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  BellRing,
  CheckCheck,
  Mail,
  Megaphone,
  MessageSquare,
  Mic,
  Pin,
  Plus,
  Search,
  Send,
  Trash2,
  Undo2,
  Users,
} from "lucide-react";
import type {
  AnnouncementItem,
  AnnouncementReceiptsResponse,
  HomeSchoolContactParent,
  HomeSchoolThreadMessage,
  SchoolClassSummary,
} from "@shared/types";
import {
  buildStorageDownloadUrl,
  createAnnouncement,
  createBatchIdempotencyKey,
  deleteAnnouncement,
  fetchAnnouncementReceipts,
  fetchTeacherMessageThreads,
  fetchTeacherThreadMessages,
  listAnnouncements,
  recallMessageApi,
  remindAnnouncementUnread,
  sendTeacherBatchMessagesApi,
  sendTeacherThreadMessageApi,
  toggleAnnouncementPin,
  updateAnnouncement,
  uploadStorageFile,
} from "@/api";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent, BubbleGroup } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";
import { Paper } from "@/components/ui/paper";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@/components/ui/prompt-input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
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
import { ClassCommentThread } from "@/features/shared/ClassCommentThread";
import { VoiceAudioBubble } from "@/features/shared/VoiceAudioBubble";
import { VoiceRecorderBar, type RecordedVoicePayload } from "@/features/shared/VoiceRecorderBar";
import { isAudioAttachmentMime } from "@/lib/messaging-utils";
import {
  formatShortDate,
  useSandboxWriteGuard,
  type TeacherTabId,
} from "./shared";
import { TeacherRecycleBinSheet } from "./TeacherRecycleBinSheet";

export interface TeacherMessagesViewProps {
  classes: SchoolClassSummary[];
  initialAnnouncements: AnnouncementItem[];
  currentUserId: string;
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  onNavigateTab?: (tab: TeacherTabId) => void;
  onRefreshWorkspace?: () => void;
}

export function TeacherMessagesView({
  classes,
  initialAnnouncements,
  currentUserId,
  selectedClassId,
}: TeacherMessagesViewProps) {
  const { guardWrite } = useSandboxWriteGuard();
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
  const [showVoiceRecorder, setShowVoiceRecorder] = useState(false);
  const [recordedVoice, setRecordedVoice] = useState<RecordedVoicePayload | null>(null);
  const [sendingVoice, setSendingVoice] = useState(false);

  // Batch Notify Dialog & Module Recycle Bin
  const [batchOpen, setBatchOpen] = useState(false);
  const [recycleBinOpen, setRecycleBinOpen] = useState(false);
  const [batchBody, setBatchBody] = useState("");
  const [sendingBatch, setSendingBatch] = useState(false);

  // Announcements State
  const [announcements, setAnnouncements] = useState<AnnouncementItem[]>(initialAnnouncements);
  const [annDialogOpen, setAnnDialogOpen] = useState(false);
  const [editingAnn, setEditingAnn] = useState<AnnouncementItem | null>(null);
  const [annTitle, setAnnTitle] = useState("");
  const [annBody, setAnnBody] = useState("");
  const [annAllowComments, setAnnAllowComments] = useState(true);
  const [savingAnn, setSavingAnn] = useState(false);

  // Receipts Sheet
  const [receiptsOpen, setReceiptsOpen] = useState(false);
  const [receiptsData, setReceiptsData] = useState<AnnouncementReceiptsResponse | null>(null);
  const [receiptsTitle, setReceiptsTitle] = useState("");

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
    setShowVoiceRecorder(false);
    setRecordedVoice(null);
    if (activeContact) {
      void loadThread(activeContact);
    }
  }, [activeContact, loadThread]);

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
      const res = await sendTeacherThreadMessageApi(activeContact.studentId, activeContact.parentId, {
        body,
        classId: activeContact.classId || activeClass?.id,
      });
      setThreadMessages((prev) => [...prev, res.message]);
      setMessageDraft("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发送书信失败");
    } finally {
      setSendingMsg(false);
    }
  };

  const handleSendVoiceMessage = async () => {
    if (!recordedVoice || !activeContact) return;
    if (!guardWrite("发送家校语音消息")) return;
    setSendingVoice(true);
    try {
      const uploaded = await uploadStorageFile({
        file: recordedVoice.file,
        category: "messages",
        scopeId: currentUserId,
      });
      const res = await sendTeacherThreadMessageApi(activeContact.studentId, activeContact.parentId, {
        body: "",
        classId: activeContact.classId || activeClass?.id,
        attachmentKey: uploaded.object.key,
        attachmentName: uploaded.object.filename || recordedVoice.file.name,
        attachmentMime: uploaded.object.contentType || recordedVoice.mime,
        attachmentSize: uploaded.object.size || recordedVoice.file.size,
      });
      setThreadMessages((prev) => [...prev, res.message]);
      setContacts((prev) =>
        prev.map((c) =>
          c.studentId === activeContact.studentId && c.parentId === activeContact.parentId
            ? { ...c, lastMessagePreview: "[语音消息]" }
            : c,
        ),
      );
      setRecordedVoice(null);
      setShowVoiceRecorder(false);
      toast.success("已发送语音消息");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发送语音消息失败");
    } finally {
      setSendingVoice(false);
    }
  };

  const handleRecallMessage = async (msgId: string) => {
    if (!guardWrite("撤回家校消息")) return;
    try {
      await recallMessageApi(msgId);
      setThreadMessages((prev) =>
        prev.map((m) =>
          m.id === msgId
            ? {
                ...m,
                isRecalled: true,
                body: "（已撤回一条消息）",
                attachmentKey: null,
                attachmentMime: null,
                attachmentName: null,
                attachmentSize: null,
              }
            : m,
        ),
      );
      toast.success("已撤回消息");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "撤回失败");
    }
  };

  const handleBatchSend = async () => {
    if (!batchBody.trim() || contacts.length === 0) return;
    if (!guardWrite("批量发送家校通知")) return;
    setSendingBatch(true);
    try {
      const res = await sendTeacherBatchMessagesApi({
        idempotencyKey: createBatchIdempotencyKey(),
        subjectTemplate: `${activeClass?.className ?? "班级"}家校通知`,
        bodyTemplate: batchBody.trim(),
        recipients: contacts.map((c) => ({
          studentId: c.studentId,
          parentId: c.parentId,
        })),
      });
      toast.success(`已向 ${res.sentCount ?? contacts.length} 位家长批量发送通知`);
      setBatchBody("");
      setBatchOpen(false);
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
    setAnnDialogOpen(true);
  };

  const openEditAnnouncement = (ann: AnnouncementItem) => {
    setEditingAnn(ann);
    setAnnTitle(ann.titleZh);
    setAnnBody(ann.bodyZh);
    setAnnAllowComments(ann.allowComments ?? true);
    setAnnDialogOpen(true);
  };

  const handleSaveAnnouncement = async () => {
    if (!guardWrite(editingAnn ? "编辑班级公告" : "发布班级公告")) return;
    if (!annTitle.trim() || !annBody.trim()) {
      toast.error("请填写公告标题和正文");
      return;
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
        });
        toast.success("已发布班级公告");
      }
      setAnnDialogOpen(false);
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
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="messages-recycle-bin-btn"
          onClick={() => setRecycleBinOpen(true)}
        >
          <Trash2 className="size-4" />
          <span>公告回收站</span>
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setBatchOpen(true)}>
          <Users className="size-4" />
          <span>批量通知家长</span>
        </Button>
        <Button type="button" size="sm" onClick={openCreateAnnouncement}>
          <Plus className="size-4" />
          <span>发布班级公告</span>
        </Button>
      </div>

      <Tabs defaultValue="letters" className="w-full">
        <TabsList>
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

                    <div className="my-3 min-h-0 flex-1">
                      <MessageScrollerProvider>
                        <MessageScroller className="relative h-full pr-1">
                          <MessageScrollerViewport>
                            <MessageScrollerContent className="flex flex-col gap-3 py-2">
                              {threadMessages.length === 0 ? (
                                <p className="py-8 text-center text-sm text-ink-muted">
                                  暂无书信往来，写下第一句温暖问候吧。
                                </p>
                              ) : (
                                threadMessages.map((msg) => {
                                  const isMine = msg.senderId === currentUserId || msg.senderRole === "teacher";
                                  const isVoiceMessage =
                                    !msg.isRecalled &&
                                    Boolean(msg.attachmentKey) &&
                                    isAudioAttachmentMime(msg.attachmentMime, msg.attachmentName);
                                  return (
                                    <MessageScrollerItem key={msg.id}>
                                      <BubbleGroup>
                                        <Bubble
                                          align={isMine ? "end" : "start"}
                                          variant={isMine ? "secondary" : "tinted"}
                                          shape={isMine ? "cloud" : "note"}
                                        >
                                          <BubbleContent className="space-y-1.5">
                                            {isVoiceMessage && msg.attachmentKey ? (
                                              <VoiceAudioBubble
                                                src={buildStorageDownloadUrl(msg.attachmentKey, "inline")}
                                                compact
                                                label="语音消息"
                                                testId={`teacher-msg-voice-${msg.id}`}
                                              />
                                            ) : null}
                                            {msg.isRecalled || msg.body.trim().length > 0 ? (
                                              <p className="whitespace-pre-wrap text-sm">{msg.body}</p>
                                            ) : null}
                                            <div className="flex items-center justify-between gap-3 text-xs text-ink-muted">
                                              <span>{formatShortDate(msg.createdAt)}</span>
                                              {isMine && !msg.isRecalled ? (
                                                <Button
                                                  type="button"
                                                  variant="ghost"
                                                  size="sm"
                                                  onClick={() => void handleRecallMessage(msg.id)}
                                                  className="h-auto gap-0.5 px-1 py-0 font-sans text-xs font-normal text-ink-muted hover:bg-transparent hover:text-red"
                                                >
                                                  <Undo2 className="size-3" />
                                                  <span>撤回</span>
                                                </Button>
                                              ) : null}
                                            </div>
                                          </BubbleContent>
                                        </Bubble>
                                      </BubbleGroup>
                                    </MessageScrollerItem>
                                  );
                                })
                              )}
                            </MessageScrollerContent>
                          </MessageScrollerViewport>
                          <MessageScrollerButton />
                        </MessageScroller>
                      </MessageScrollerProvider>
                    </div>

                    {showVoiceRecorder ? (
                      <div className="mb-2 space-y-2">
                        <VoiceRecorderBar
                          value={recordedVoice}
                          onChange={setRecordedVoice}
                          disabled={sendingVoice}
                          testIdPrefix="teacher-msg-voice-recorder"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={sendingVoice}
                            onClick={() => {
                              setRecordedVoice(null);
                              setShowVoiceRecorder(false);
                            }}
                          >
                            取消
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={sendingVoice || !recordedVoice}
                            data-testid="teacher-msg-voice-send-btn"
                            onClick={() => void handleSendVoiceMessage()}
                          >
                            <Send className="size-3.5" />
                            <span>{sendingVoice ? "发送中..." : "发送语音"}</span>
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    <PromptInput
                      value={messageDraft}
                      onValueChange={setMessageDraft}
                      status={sendingMsg ? "submitted" : "ready"}
                      onSubmit={(val) => void handleSendDirect(val)}
                      stock="slip"
                      seed="teacher-msg-input"
                      className="w-full"
                    >
                      <PromptInputBody>
                        <PromptInputTextarea placeholder="写一封温暖简洁的家校信笺（Enter 发送）..." />
                      </PromptInputBody>
                      <PromptInputFooter>
                        <PromptInputTools className="flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant={showVoiceRecorder ? "secondary" : "outline"}
                            className="h-7 gap-1 px-2 text-xs"
                            data-testid="teacher-msg-voice-toggle-btn"
                            onClick={() => setShowVoiceRecorder((prev) => !prev)}
                          >
                            <Mic className="size-3.5" />
                            <span>{showVoiceRecorder ? "收起语音" : "语音消息"}</span>
                          </Button>
                          <InlineTextAssistTrigger
                            role="teacher"
                            scenario="direct_message"
                            value={messageDraft}
                            onChange={setMessageDraft}
                            contextHint={`发送给 ${activeContact.parentName}（${activeContact.studentName}家长，${activeContact.className}）的家校私信`}
                            testIdPrefix="teacher-direct-msg-assist"
                          />
                          <span className="text-xs text-ink-muted">家校加密书信 · 支持消息撤回</span>
                        </PromptInputTools>
                        <PromptInputSubmit />
                      </PromptInputFooter>
                    </PromptInput>
                  </>
                )}
              </Paper>
            </div>
          </div>
        </TabsContent>

        {/* 班级公告 */}
        <TabsContent value="announcements" className="mt-4">
          <Paper stock="paper" rules="ruled" seed="ann-board-paper" className="space-y-4 p-5">
            {announcements.length === 0 ? (
              <Empty seed="ann-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="star" size={56} />
                  <EmptyTitle>暂无班级公告</EmptyTitle>
                  <EmptyDescription>点击右上角「发布班级公告」，支持置顶、家长已读回执与一键催读。</EmptyDescription>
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
                        </div>
                        <p className="text-xs text-ink-muted">发布于 {formatShortDate(ann.publishedAt)}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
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
      </Tabs>

      {/* 发布 / 编辑公告 Dialog */}
      <Dialog open={annDialogOpen} onOpenChange={setAnnDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editingAnn ? "编辑班级公告" : "发布班级公告"}</DialogTitle>
            <DialogDescription>公告发布后将自动开启家长已读回执统计。</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            <div className="grid gap-1.5">
              <Label htmlFor="ann-title">公告标题</Label>
              <Input
                id="ann-title"
                value={annTitle}
                onChange={(e) => setAnnTitle(e.target.value)}
                placeholder="例如：本周五下午家长开放日流程安排"
              />
            </div>
            <div className="grid gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor="ann-body">公告正文</Label>
                <InlineTextAssistTrigger
                  role="teacher"
                  scenario="announcement"
                  value={annBody}
                  onChange={setAnnBody}
                  contextHint={`${activeClass?.className ?? "班级"}公告${annTitle.trim() ? `，标题：${annTitle.trim()}` : ""}`}
                  testIdPrefix="teacher-ann-body-assist"
                />
              </div>
              <Textarea
                id="ann-body"
                rows={5}
                value={annBody}
                onChange={(e) => setAnnBody(e.target.value)}
                placeholder="请清晰写明时间、地点及需要家长配合的事项..."
              />
            </div>
            <div className="flex items-center gap-2 pt-1">
              <input
                type="checkbox"
                id="ann-allow-comments"
                data-testid="ann-allow-comments-checkbox"
                checked={annAllowComments}
                onChange={(e) => setAnnAllowComments(e.target.checked)}
                className="h-4 w-4 cursor-pointer rounded border-border accent-accent"
              />
              <Label htmlFor="ann-allow-comments" className="cursor-pointer text-sm text-ink">
                允许班级成员在公告下方追问评论
              </Label>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAnnDialogOpen(false)}>
              取消
            </Button>
            <Button type="button" disabled={savingAnn} onClick={() => void handleSaveAnnouncement()}>
              {savingAnn ? "发布中..." : "确认发布"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 批量通知家长 Dialog */}
      <Dialog open={batchOpen} onOpenChange={setBatchOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>批量发送家校通知 ({contacts.length} 位家长)</DialogTitle>
            <DialogDescription>将以独立私信形式发送给当前班级的每位已绑定家长，彼此互不可见。</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor="batch-notify-body" className="text-xs text-ink-muted">
                群发通知内容
              </Label>
              <InlineTextAssistTrigger
                role="teacher"
                scenario="batch_message"
                value={batchBody}
                onChange={setBatchBody}
                contextHint={`向 ${activeClass?.className ?? "当前班级"} 共 ${contacts.length} 位家长批量发送家校通知`}
                testIdPrefix="teacher-batch-msg-assist"
              />
            </div>
            <Textarea
              id="batch-notify-body"
              rows={5}
              value={batchBody}
              onChange={(e) => setBatchBody(e.target.value)}
              placeholder="各位家长好，提醒孩子今晚带齐圆规和直尺，明天课堂进行几何作图探究..."
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setBatchOpen(false)}>
              取消
            </Button>
            <Button type="button" disabled={sendingBatch || !batchBody.trim()} onClick={() => void handleBatchSend()}>
              <Send className="size-3.5" />
              <span>{sendingBatch ? "发送中..." : "批量发送"}</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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
                <div className="flex items-center gap-3">
                  <Badge variant="secondary" className="tabular-nums">
                    已确认 {receiptsData.acknowledgedCount} / {receiptsData.targetParentCount}
                  </Badge>
                </div>
                <Separator />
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
                    已签收家长 ({receiptsData.acknowledged?.length ?? 0})
                  </p>
                  {(receiptsData.acknowledged ?? []).map((a) => (
                    <div key={a.parentId} className="flex items-center justify-between rounded-sm border border-line-soft px-3 py-2 text-xs">
                      <span>{a.parentName}（{(a.studentNames ?? []).join("、")}家长）</span>
                      <span className="text-ink-muted">{formatShortDate(a.acknowledgedAt)}</span>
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
    </div>
  );
}
