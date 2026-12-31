import { useRef, type ReactNode } from "react";
import { Loader2, Lock, Mic, MicOff, Send } from "lucide-react";
import type { Locale } from "@shared/types";
import { Button } from "@/components/ui/button";
import type { PaperProps } from "@/components/ui/paper";
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@/components/ui/prompt-input";
import { VoiceDictationStatusBar } from "@/features/shared/VoiceDictationStatusBar";
import { VoiceRecorderBar, type RecordedVoicePayload } from "@/features/shared/VoiceRecorderBar";
import { useSpeechRecognition } from "@/hooks/useSpeechRecognition";
import { appendTranscriptText } from "@/lib/chat-attachments";

export interface VoiceComposeBarProps {
  draft: string;
  onDraftChange: (value: string) => void;
  sending: boolean;
  onSubmit: (value: string) => void | Promise<void>;
  isSandbox: boolean;
  sandboxNotice?: string;
  showVoiceRecorder: boolean;
  onShowVoiceRecorderChange: (next: boolean) => void;
  recordedVoice: RecordedVoicePayload | null;
  onRecordedVoiceChange: (next: RecordedVoicePayload | null) => void;
  sendingVoice: boolean;
  onSendVoice: () => void | Promise<void>;
  voiceRecorderTestIdPrefix: string;
  voiceSendTestId: string;
  voiceToggleTestId: string;
  voiceRecorderWrapperClassName?: string;
  promptStock: PaperProps["stock"];
  promptSeed: string;
  placeholder: string;
  textareaAriaLabel?: string;
  locale?: Locale;
  extraTools?: ReactNode;
  footerHint?: ReactNode;
}

export function VoiceComposeBar({
  draft,
  onDraftChange,
  sending,
  onSubmit,
  isSandbox,
  sandboxNotice,
  showVoiceRecorder,
  onShowVoiceRecorderChange,
  recordedVoice,
  onRecordedVoiceChange,
  sendingVoice,
  onSendVoice,
  voiceRecorderTestIdPrefix,
  voiceSendTestId,
  voiceToggleTestId,
  voiceRecorderWrapperClassName = "space-y-2",
  promptStock,
  promptSeed,
  placeholder,
  textareaAriaLabel,
  locale = "zh-CN",
  extraTools,
  footerHint,
}: VoiceComposeBarProps) {
  const isEn = locale === "en";
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const speech = useSpeechRecognition({
    locale,
    disabled: isSandbox || sending,
    onFinalTranscript: (transcript) => {
      onDraftChange(appendTranscriptText(draftRef.current, transcript));
    },
  });

  return (
    <>
      {isSandbox && sandboxNotice ? (
        <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
          <Lock className="size-3.5 shrink-0" />
          <span>{sandboxNotice}</span>
        </div>
      ) : null}

      {showVoiceRecorder ? (
        <div className={voiceRecorderWrapperClassName}>
          <VoiceRecorderBar
            value={recordedVoice}
            onChange={onRecordedVoiceChange}
            disabled={sendingVoice || isSandbox}
            testIdPrefix={voiceRecorderTestIdPrefix}
          />
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={sendingVoice}
              onClick={() => {
                onRecordedVoiceChange(null);
                onShowVoiceRecorderChange(false);
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={sendingVoice || !recordedVoice || isSandbox}
              data-testid={voiceSendTestId}
              onClick={() => void onSendVoice()}
            >
              <Send className="size-3.5" />
              <span>{sendingVoice ? "发送中..." : "发送语音"}</span>
            </Button>
          </div>
        </div>
      ) : null}

      <PromptInput
        value={draft}
        onValueChange={onDraftChange}
        status={sending ? "submitted" : "ready"}
        onSubmit={(val) => {
          if (speech.isListening) {
            speech.stop();
          }
          void onSubmit(val);
        }}
        stock={promptStock}
        seed={promptSeed}
        className="w-full"
      >
        <VoiceDictationStatusBar
          locale={locale}
          status={speech.status}
          isListening={speech.isListening}
          isLoadingModel={speech.isLoadingModel}
          loadProgress={speech.loadProgress}
          activeEngine={speech.activeEngine}
          enginePreference={speech.enginePreference}
          isTinyAsrAvailable={speech.isTinyAsrAvailable}
          isBrowserSpeechAvailable={speech.isBrowserSpeechAvailable}
          interimTranscript={speech.interimTranscript}
          fallbackNotice={speech.fallbackNotice}
          error={speech.error}
          onStop={speech.stop}
          onCancel={speech.cancel}
          onClearError={speech.clearError}
          onEnginePreferenceChange={speech.setEnginePreference}
          listeningTestId={`${voiceRecorderTestIdPrefix}-dictation-listening-bar`}
          errorTestId={`${voiceRecorderTestIdPrefix}-dictation-error-bar`}
          loadingTestId={`${voiceRecorderTestIdPrefix}-dictation-loading-bar`}
        />
        <PromptInputBody>
          <PromptInputTextarea placeholder={placeholder} aria-label={textareaAriaLabel} />
        </PromptInputBody>
        <PromptInputFooter>
          <PromptInputTools className="flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant={showVoiceRecorder ? "secondary" : "outline"}
              className="h-7 gap-1 px-2 text-xs"
              disabled={isSandbox}
              data-testid={voiceToggleTestId}
              onClick={() => onShowVoiceRecorderChange(!showVoiceRecorder)}
            >
              <Mic className="size-3.5" />
              <span>{showVoiceRecorder ? "收起语音" : "语音消息"}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant={speech.isListening || speech.isLoadingModel ? "secondary" : "ghost"}
              className="h-7 gap-1 px-2 text-xs text-ink-muted hover:text-ink"
              disabled={isSandbox || sending || !speech.isSupported}
              title={
                speech.unsupportedMessage ??
                (isEn
                  ? "Voice to text (TinyASR / Browser)"
                  : "语音转文字（本地 TinyASR / 浏览器语音）")
              }
              aria-pressed={speech.isListening || speech.isLoadingModel}
              data-testid={`${voiceRecorderTestIdPrefix}-dictate-btn`}
              onClick={speech.toggle}
            >
              {speech.isLoadingModel ? (
                <>
                  <Loader2 className="size-3.5 animate-spin text-ink-you motion-reduce:animate-none" />
                  <span className="tabular-nums">
                    {speech.status === "requesting_mic"
                      ? isEn
                        ? "Mic..."
                        : "权限中"
                      : `${Math.max(0, Math.min(100, Math.round(speech.loadProgress?.percent ?? 0)))}%`}
                  </span>
                </>
              ) : speech.isListening ? (
                <>
                  {/* motion-allow: pulse */}
                  <MicOff className="size-3.5 animate-pulse text-red motion-reduce:animate-none" />
                  <span className="text-red">{isEn ? "Stop" : "停止转写"}</span>
                </>
              ) : (
                <>
                  <Mic className="size-3.5 text-ink-you" />
                  <span>{isEn ? "Dictate" : "语音转文字"}</span>
                </>
              )}
            </Button>
            {extraTools}
            {footerHint ? <span className="text-xs text-ink-muted">{footerHint}</span> : null}
          </PromptInputTools>
          <PromptInputSubmit />
        </PromptInputFooter>
      </PromptInput>
    </>
  );
}
