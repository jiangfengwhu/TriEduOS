import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { HomeSchoolThreadMessage } from "@shared/types";
import { recallMessageApi, uploadStorageFile } from "@/api";
import { toast } from "@/components/ui/sonner";
import type { RecordedVoicePayload } from "@/features/shared/VoiceRecorderBar";

export interface UploadedVoiceAttachment {
  attachmentKey: string;
  attachmentName: string;
  attachmentMime: string;
  attachmentSize: number;
}

export interface UseHomeSchoolMessageActionsOptions {
  threadKey: string | null;
  currentUserId: string;
  guardWrite: (actionLabel?: string) => boolean;
  setMessages: Dispatch<SetStateAction<HomeSchoolThreadMessage[]>>;
  sendVoiceMessage: (
    attachment: UploadedVoiceAttachment,
  ) => Promise<{ message: HomeSchoolThreadMessage }>;
  onVoiceSent?: (result: {
    message: HomeSchoolThreadMessage;
    isCurrentThread: boolean;
  }) => void;
  voiceGuardLabel?: string;
  voiceSuccessMessage?: string | (() => string);
  voiceErrorMessage?: string;
  recallGuardLabel?: string;
  recallSuccessMessage?: string;
  recallErrorMessage?: string;
}

export interface UseHomeSchoolMessageActionsResult {
  showVoiceRecorder: boolean;
  setShowVoiceRecorder: Dispatch<SetStateAction<boolean>>;
  recordedVoice: RecordedVoicePayload | null;
  setRecordedVoice: Dispatch<SetStateAction<RecordedVoicePayload | null>>;
  sendingVoice: boolean;
  resetVoiceComposer: () => void;
  handleSendVoiceMessage: () => Promise<void>;
  handleRecallMessage: (messageId: string) => Promise<void>;
}

export function useHomeSchoolMessageActions({
  threadKey,
  currentUserId,
  guardWrite,
  setMessages,
  sendVoiceMessage,
  onVoiceSent,
  voiceGuardLabel = "发送家校语音消息",
  voiceSuccessMessage = "已发送语音消息",
  voiceErrorMessage = "发送语音消息失败",
  recallGuardLabel = "撤回家校消息",
  recallSuccessMessage = "已撤回消息",
  recallErrorMessage = "撤回失败",
}: UseHomeSchoolMessageActionsOptions): UseHomeSchoolMessageActionsResult {
  const [showVoiceRecorder, setShowVoiceRecorder] = useState(false);
  const [recordedVoice, setRecordedVoice] = useState<RecordedVoicePayload | null>(null);
  const [sendingVoice, setSendingVoice] = useState(false);
  const activeThreadKeyRef = useRef<string | null>(threadKey);

  const resetVoiceComposer = useCallback(() => {
    setShowVoiceRecorder(false);
    setRecordedVoice(null);
    setSendingVoice(false);
  }, []);

  useEffect(() => {
    activeThreadKeyRef.current = threadKey;
    setShowVoiceRecorder(false);
    setRecordedVoice(null);
    setSendingVoice(false);
  }, [threadKey]);

  const handleSendVoiceMessage = useCallback(async () => {
    if (sendingVoice || !recordedVoice || !threadKey) return;
    if (!guardWrite(voiceGuardLabel)) return;

    const targetThreadKey = threadKey;
    const voiceSnapshot = recordedVoice;
    const resolvedSuccessMessage =
      typeof voiceSuccessMessage === "function" ? voiceSuccessMessage() : voiceSuccessMessage;

    setSendingVoice(true);
    try {
      const uploaded = await uploadStorageFile({
        file: voiceSnapshot.file,
        category: "messages",
        scopeId: currentUserId,
      });
      const res = await sendVoiceMessage({
        attachmentKey: uploaded.object.key,
        attachmentName: uploaded.object.filename || voiceSnapshot.file.name,
        attachmentMime: uploaded.object.contentType || voiceSnapshot.mime,
        attachmentSize: uploaded.object.size || voiceSnapshot.file.size,
      });
      const isCurrentThread = activeThreadKeyRef.current === targetThreadKey;
      if (isCurrentThread) {
        setMessages((prev) => [...prev, res.message]);
        setRecordedVoice(null);
        setShowVoiceRecorder(false);
      }
      onVoiceSent?.({ message: res.message, isCurrentThread });
      toast.success(resolvedSuccessMessage);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : voiceErrorMessage);
    } finally {
      if (activeThreadKeyRef.current === targetThreadKey) {
        setSendingVoice(false);
      }
    }
  }, [
    currentUserId,
    guardWrite,
    onVoiceSent,
    recordedVoice,
    sendVoiceMessage,
    sendingVoice,
    setMessages,
    threadKey,
    voiceErrorMessage,
    voiceGuardLabel,
    voiceSuccessMessage,
  ]);

  const handleRecallMessage = useCallback(
    async (messageId: string) => {
      if (!guardWrite(recallGuardLabel)) return;
      const targetThreadKey = activeThreadKeyRef.current;
      try {
        await recallMessageApi(messageId);
        if (activeThreadKeyRef.current === targetThreadKey) {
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
        }
        toast.success(recallSuccessMessage);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : recallErrorMessage);
      }
    },
    [guardWrite, recallErrorMessage, recallGuardLabel, recallSuccessMessage, setMessages],
  );

  return {
    showVoiceRecorder,
    setShowVoiceRecorder,
    recordedVoice,
    setRecordedVoice,
    sendingVoice,
    resetVoiceComposer,
    handleSendVoiceMessage,
    handleRecallMessage,
  };
}
