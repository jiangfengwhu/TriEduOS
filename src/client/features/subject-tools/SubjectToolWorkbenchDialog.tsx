import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SubjectToolHost } from "./SubjectToolHost";
import type { SubjectToolWorkbenchLaunchPayload } from "./workbench-bus";

export interface SubjectToolWorkbenchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  payload: SubjectToolWorkbenchLaunchPayload | null;
  launchSeq?: number;
}

/**
 * 全局学科互动教具全尺寸演示工作台弹窗：
 * - 覆盖教师、学生、家长三端全角色，由对话流教具卡片点击「在工作台打开」唤起；
 * - 无损承接对话流中用户已调整的 state 与参数，在全尺寸交互空间继续深入探究；
 * - 严格遵循 TriEduOS Looseleaf 哑光纸感双主题与零红线规范。
 */
export function SubjectToolWorkbenchDialog({
  open,
  onOpenChange,
  payload,
  launchSeq = 0,
}: SubjectToolWorkbenchDialogProps) {
  const [, setLiveState] = useState<unknown>(null);

  return (
    <Dialog open={open && payload !== null} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="global-subject-tool-workbench-dialog"
        className="max-h-[90vh] max-w-5xl overflow-y-auto"
      >
        <DialogHeader>
          <DialogTitle className="font-hand text-xl font-bold text-ink">
            {payload?.title || "学科互动教具演示工作台"}
          </DialogTitle>
          <DialogDescription>
            已同步对话中的教具状态与参数，可在全尺寸空间继续动手调节与直观探究。
          </DialogDescription>
        </DialogHeader>

        {payload ? (
          <SubjectToolHost
            key={`${payload.toolId}-${launchSeq}`}
            toolId={payload.toolId}
            title={payload.title}
            subject={payload.subject}
            mode="interactive"
            initialState={
              payload.state && typeof payload.state === "object"
                ? (payload.state as Record<string, unknown>)
                : undefined
            }
            onStateChange={setLiveState}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
