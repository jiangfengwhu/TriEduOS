import { useState } from "react";
import { Maximize2, Minimize2, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { StudentTutorView } from "./StudentTutorView";
import type { TutorLaunchContext } from "./shared";

export interface StudentTutorDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeTab: string;
  activeTabLabel: string;
  examLocked?: boolean;
  launchContext?: TutorLaunchContext | null;
  onClearLaunchContext?: () => void;
  activeSessionId?: string | null;
  onActiveSessionChange?: (sessionId: string | null) => void;
}

/**
 * 统一上下文感知持久化苏格拉底助教抽屉：
 * 替代原独立助教导航页、学生端页底 InlineContextualAgentBar 与教材页边伴学浮层，
 * 支持右侧折叠抽屉与全屏展开双形态，并严格遵守考试防作弊锁与只读沙盒写保护。
 */
export function StudentTutorDrawer({
  open,
  onOpenChange,
  activeTab,
  activeTabLabel,
  examLocked = false,
  launchContext,
  onClearLaunchContext,
  activeSessionId,
  onActiveSessionChange,
}: StudentTutorDrawerProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-testid="student-tutor-drawer"
        data-tutor-expanded={expanded ? "true" : "false"}
        className={
          expanded
            ? "flex h-full w-full max-w-none flex-col overflow-y-auto sm:max-w-[min(96vw,72rem)]"
            : "flex h-full w-full flex-col overflow-y-auto sm:max-w-xl lg:max-w-2xl"
        }
      >
        <SheetHeader className="pr-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SheetTitle className="flex items-center gap-2 font-hand text-xl text-ink">
              <Sparkles className="size-5 text-marker" />
              <span>苏格拉底启发式助教</span>
              <Badge variant="outline" className="text-xs font-normal">
                当前位置：{activeTabLabel}
              </Badge>
            </SheetTitle>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="student-tutor-expand-toggle"
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded ? (
                <>
                  <Minimize2 className="size-3.5" />
                  <span>收起为抽屉</span>
                </>
              ) : (
                <>
                  <Maximize2 className="size-3.5" />
                  <span>全屏展开</span>
                </>
              )}
            </Button>
          </div>
          <SheetDescription>
            跨页面保留完整启发对话历史，自动携带当前学习上下文；循序追问、绝不直接剧透答案。
          </SheetDescription>
        </SheetHeader>

        <div className="mt-4 flex-1">
          <StudentTutorView
            variant={expanded ? "page" : "drawer"}
            activeTab={activeTab}
            activeTabLabel={activeTabLabel}
            examLocked={examLocked}
            launchContext={launchContext}
            onClearLaunchContext={onClearLaunchContext}
            activeSessionId={activeSessionId}
            onActiveSessionChange={onActiveSessionChange}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
