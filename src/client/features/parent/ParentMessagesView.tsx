import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Lock, Mail, Mic, RotateCcw, Send, UserCheck } from "lucide-react";
import type {
  HomeSchoolContactTeacher,
  HomeSchoolThreadMessage,
  LinkedChildSummary,
} from "@shared/types";
import {
  buildStorageDownloadUrl,
  fetchParentThreadMessages,
  recallMessageApi,
  sendParentThreadMessageApi,
  uploadStorageFile,
} from "@/api";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent, BubbleGroup } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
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
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { InlineTextAssistTrigger } from "@/features/agent/InlineTextAssistTrigger";
import { VoiceAudioBubble } from "@/features/shared/VoiceAudioBubble";
import { VoiceRecorderBar, type RecordedVoicePayload } from "@/features/shared/VoiceRecorderBar";
import { isAudioAttachmentMime } from "@/lib/messaging-utils";
import { formatParentDate, useParentSandboxWriteGuard } from "./shared";

export interface ParentMessagesViewProps {
  activeChild: LinkedChildSummary;
  currentUserId: string;
  teachers: HomeSchoolContactTeacher[];
  onRefreshThreads?: () => void;
}

export function ParentMessagesView({
  activeChild,
  currentUserId,
  teachers,
  onRefreshThreads,
}: ParentMessagesViewProps) {
  const { isSandbox, guardWrite } = useParentSandboxWriteGuard();
  const [selectedTeacherId, setSelectedTeacherId] = useState<string | null>(
    teachers[0]?.teacherId ?? null,
  );
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [messages, setMessages] = useState<HomeSchoolThreadMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [showVoiceRecorder, setShowVoiceRecorder] = useState(false);
  const [recordedVoice, setRecordedVoice] = useState<RecordedVoicePayload | null>(null);
  const [sendingVoice, setSendingVoice] = useState(false);

  const threadReqSeqRef = useRef<number>(0);
  const activeStudentIdRef = useRef<string>(activeChild.studentId);

  // 切换子女时清空当前选中的教师会话与未发送草稿，确保发信对象始终归属当前子女
  useEffect(() => {
    threadReqSeqRef.current += 1;
    activeStudentIdRef.current = activeChild.studentId;
    setSelectedTeacherId(null);
    setMobileShowDetail(false);
    setMessages([]);
    setLoadingMessages(false);
    setDraft("");
    setSending(false);
    setShowVoiceRecorder(false);
    setRecordedVoice(null);
    setSendingVoice(false);
  }, [activeChild.studentId]);

  const selectedTeacher =
    teachers.find((t) => t.teacherId === selectedTeacherId) ?? teachers[0] ?? null;

  const loadMessages = useCallback(
    async (studentId: string, teacherId: string) => {
      const seq = ++threadReqSeqRef.current;
      setLoadingMessages(true);
      try {
        const res = await fetchParentThreadMessages(studentId, teacherId);
        if (seq !== threadReqSeqRef.current || activeStudentIdRef.current !== studentId) {
          return;
        }
        setMessages(res.messages ?? []);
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

  useEffect(() => {
    setShowVoiceRecorder(false);
    setRecordedVoice(null);
    if (!activeTeacherId) {
      threadReqSeqRef.current += 1;
      setMessages([]);
      setLoadingMessages(false);
      return;
    }
    void loadMessages(activeChild.studentId, activeTeacherId);
  }, [activeChild.studentId, activeTeacherId, loadMessages]);

  const handleSelectTeacher = (teacher: HomeSchoolContactTeacher) => {
    setSelectedTeacherId(teacher.teacherId);
    setMobileShowDetail(true);
  };

  const handleSend = async (rawText: string) => {
    const body = rawText.trim();
    if (!body || !selectedTeacher) return;
    if (!guardWrite("发送家校信笺")) return;

    const targetStudentId = activeChild.studentId;
    const targetTeacherId = selectedTeacher.teacherId;

    setSending(true);
    try {
      const res = await sendParentThreadMessageApi(
        targetStudentId,
        targetTeacherId,
        {
          classId: selectedTeacher.classId,
          body,
        },
      );
      if (activeStudentIdRef.current === targetStudentId) {
        setMessages((prev) => [...prev, res.message]);
        setDraft("");
      }
      toast.success(`已寄给 ${selectedTeacher.displayName} 老师`);
      onRefreshThreads?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发送信笺失败");
    } finally {
      if (activeStudentIdRef.current === targetStudentId) {
        setSending(false);
      }
    }
  };

  const handleSendVoiceMessage = async () => {
    if (!recordedVoice || !selectedTeacher) return;
    if (!guardWrite("发送家校语音消息")) return;

    const targetStudentId = activeChild.studentId;
    const targetTeacherId = selectedTeacher.teacherId;

    setSendingVoice(true);
    try {
      const uploaded = await uploadStorageFile({
        file: recordedVoice.file,
        category: "messages",
        scopeId: currentUserId,
      });
      const res = await sendParentThreadMessageApi(
        targetStudentId,
        targetTeacherId,
        {
          classId: selectedTeacher.classId,
          body: "",
          attachmentKey: uploaded.object.key,
          attachmentName: uploaded.object.filename || recordedVoice.file.name,
          attachmentMime: uploaded.object.contentType || recordedVoice.mime,
          attachmentSize: uploaded.object.size || recordedVoice.file.size,
        },
      );
      if (activeStudentIdRef.current === targetStudentId) {
        setMessages((prev) => [...prev, res.message]);
        setRecordedVoice(null);
        setShowVoiceRecorder(false);
      }
      toast.success(`已向 ${selectedTeacher.displayName} 老师发送语音消息`);
      onRefreshThreads?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发送语音消息失败");
    } finally {
      if (activeStudentIdRef.current === targetStudentId) {
        setSendingVoice(false);
      }
    }
  };

  const handleRecall = async (messageId: string) => {
    if (!guardWrite("撤回已发送消息")) return;
    try {
      await recallMessageApi(messageId);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                isRecalled: true,
                body: "",
                attachmentKey: null,
                attachmentMime: null,
                attachmentName: null,
                attachmentSize: null,
              }
            : m,
        ),
      );
      toast.success("已撤回该条留言");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "撤回失败");
    }
  };

  return (
    <div className="flex flex-col gap-5" data-parent-view="messages">
      <Paper stock="paper" rules="ruled" seed="parent-messages-header" className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 font-hand text-2xl font-bold text-ink">
              <Mail className="size-5 text-ink-you" />
              <span>家校纸质信笺沟通 · {activeChild.displayName}</span>
            </h2>
            <p className="text-sm text-ink-muted">
              与班主任及任课老师一对一安心通信，支持随时沟通作业、作息与课堂情况
            </p>
          </div>
          <Stamp
            text="LETTERBOX"
            shape="rect"
            ink="green"
            w={94}
            h={28}
            tilt={-2}
            seed="parent-mail-stamp"
          />
        </div>
      </Paper>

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
                          <p className="truncate font-hand text-base font-bold text-ink">
                            {teacher.displayName}
                          </p>
                          <p className="truncate text-xs text-ink-muted">
                            {teacher.className} · {teacher.subjects.join(" / ") || "班主任"}
                          </p>
                        </div>
                      </div>
                      {teacher.unreadCount > 0 ? (
                        <Stamp
                          text={`${teacher.unreadCount} UNREAD`}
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

          {/* 右栏：纸质信笺对话 */}
          <Paper
            stock="paper"
            rules="ruled"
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
                      <h3 className="font-hand text-lg font-bold text-ink">
                        致 {selectedTeacher.displayName} 老师的信笺
                      </h3>
                      <p className="text-xs text-ink-muted">
                        {selectedTeacher.className} ·{" "}
                        {selectedTeacher.subjects.join(" / ") || "班主任"}
                      </p>
                    </div>
                  </div>
                  <Badge variant="outline">{messages.length} 条来往记录</Badge>
                </div>

                <MessageScrollerProvider>
                  <MessageScroller className="relative min-h-64 max-h-96 rounded-sm border border-line-soft bg-paper/60 p-3">
                    <MessageScrollerViewport>
                      <MessageScrollerContent className="flex flex-col gap-3">
                        {loadingMessages ? (
                          <p className="py-8 text-center text-sm text-ink-muted">
                            正在翻阅往来信笺...
                          </p>
                        ) : messages.length === 0 ? (
                          <p className="py-8 text-center text-sm text-ink-muted">
                            还没有往来留言，写下第一封温暖的家校信笺吧。
                          </p>
                        ) : (
                          messages.map((msg) => {
                            const isMine = msg.senderId === currentUserId;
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
                                      <p className="text-xs font-bold text-ink-muted">
                                        {msg.senderName} · {formatParentDate(msg.createdAt)}
                                      </p>
                                      {msg.isRecalled ? (
                                        <p className="italic text-xs text-ink-muted">
                                          （此条留言已撤回）
                                        </p>
                                      ) : (
                                        <>
                                          {isVoiceMessage && msg.attachmentKey ? (
                                            <VoiceAudioBubble
                                              src={buildStorageDownloadUrl(msg.attachmentKey, "inline")}
                                              compact
                                              label="语音消息"
                                              testId={`parent-msg-voice-${msg.id}`}
                                            />
                                          ) : null}
                                          {msg.body.trim().length > 0 ? (
                                            <p className="whitespace-pre-wrap text-sm text-ink">
                                              {msg.body}
                                            </p>
                                          ) : null}
                                        </>
                                      )}
                                      {isMine && !msg.isRecalled ? (
                                        <div className="flex justify-end">
                                          <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            className="h-6 px-1.5 text-xs text-ink-muted"
                                            onClick={() => void handleRecall(msg.id)}
                                          >
                                            <RotateCcw className="size-3" />
                                            <span>撤回</span>
                                          </Button>
                                        </div>
                                      ) : null}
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

                {isSandbox ? (
                  <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
                    <Lock className="size-3.5 shrink-0" />
                    <span>当前处于只读沙盒模式（SANDBOX_READ_ONLY），发送信笺将被安全拦截。</span>
                  </div>
                ) : null}

                {showVoiceRecorder ? (
                  <div className="space-y-2">
                    <VoiceRecorderBar
                      value={recordedVoice}
                      onChange={setRecordedVoice}
                      disabled={sendingVoice || isSandbox}
                      testIdPrefix="parent-msg-voice-recorder"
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
                        disabled={sendingVoice || !recordedVoice || isSandbox}
                        data-testid="parent-msg-voice-send-btn"
                        onClick={() => void handleSendVoiceMessage()}
                      >
                        <Send className="size-3.5" />
                        <span>{sendingVoice ? "发送中..." : "发送语音"}</span>
                      </Button>
                    </div>
                  </div>
                ) : null}

                <PromptInput
                  value={draft}
                  onValueChange={setDraft}
                  status={sending ? "submitted" : "ready"}
                  onSubmit={(val) => void handleSend(val)}
                  stock="paper"
                  seed="parent-message-composer"
                  className="w-full"
                >
                  <PromptInputBody>
                    <PromptInputTextarea
                      placeholder={`给 ${selectedTeacher.displayName} 老师写一封简短温暖的信笺...`}
                      aria-label="输入家校信笺内容"
                    />
                  </PromptInputBody>
                  <PromptInputFooter>
                    <PromptInputTools className="flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant={showVoiceRecorder ? "secondary" : "outline"}
                        className="h-7 gap-1 px-2 text-xs"
                        disabled={isSandbox}
                        data-testid="parent-msg-voice-toggle-btn"
                        onClick={() => setShowVoiceRecorder((prev) => !prev)}
                      >
                        <Mic className="size-3.5" />
                        <span>{showVoiceRecorder ? "收起语音" : "语音消息"}</span>
                      </Button>
                      <InlineTextAssistTrigger
                        role="parent"
                        scenario="parent_message"
                        value={draft}
                        onChange={setDraft}
                        contextHint={`学生 ${activeChild.displayName} 的家长致 ${selectedTeacher.displayName} 老师（${selectedTeacher.className}）的家校私信`}
                        testIdPrefix="parent-direct-msg-assist"
                      />
                      <span className="text-xs text-ink-muted">
                        关于 {activeChild.displayName} 的家校私信
                      </span>
                    </PromptInputTools>
                    <PromptInputSubmit />
                  </PromptInputFooter>
                </PromptInput>
              </>
            ) : null}
          </Paper>
        </div>
      )}
    </div>
  );
}
