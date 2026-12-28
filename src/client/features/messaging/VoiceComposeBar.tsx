import type { ReactNode } from "react";
import { Lock, Mic, Send } from "lucide-react";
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
import { VoiceRecorderBar, type RecordedVoicePayload } from "@/features/shared/VoiceRecorderBar";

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
  extraTools,
  footerHint,
}: VoiceComposeBarProps) {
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
        onSubmit={(val) => void onSubmit(val)}
        stock={promptStock}
        seed={promptSeed}
        className="w-full"
      >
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
            {extraTools}
            {footerHint ? <span className="text-xs text-ink-muted">{footerHint}</span> : null}
          </PromptInputTools>
          <PromptInputSubmit />
        </PromptInputFooter>
      </PromptInput>
    </>
  );
}
