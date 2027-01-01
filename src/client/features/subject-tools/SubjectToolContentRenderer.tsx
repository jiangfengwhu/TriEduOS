import { lazy, memo, Suspense, useMemo } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { RichMarkdownMath } from "@/components/ui/rich-markdown-math";
import { parseSubjectToolBlocks, type SubjectToolBlockMatch } from "./block-codec";
import type { SubjectToolMode, SubjectToolOpenInWorkbenchPayload } from "./types";

const LazySubjectToolHost = lazy(() =>
  import("./SubjectToolHost").then((m) => ({ default: m.SubjectToolHost })),
);

export interface SubjectToolContentRendererProps {
  /** 包含普通文本与 ```subject-tool``` 围栏块的活页正文 */
  content: string;
  /** 业务学科上下文 */
  subject?: string;
  /** 教具块的渲染交互模式（如学生作答中为 interactive，已提交为 readonly） */
  mode?: SubjectToolMode;
  /** 教具状态变化回调（传入对应的块位置与最新状态，供编辑态回写） */
  onBlockStateChange?: (match: SubjectToolBlockMatch, nextState: unknown) => void;
  /** 可选移除教具块回调（仅教师编辑态提供） */
  onRemoveBlock?: (match: SubjectToolBlockMatch) => void;
  /** 预留在工作台打开回调 */
  onOpenInWorkbench?: (payload: SubjectToolOpenInWorkbenchPayload) => void;
  /** 仅渲染教具块，隐藏文本段落（适用于编辑器下方作为独立教具实时预览区） */
  toolsOnly?: boolean;
  className?: string;
}

/**
 * 活页正文与学科互动教具块混合渲染器：
 * - 普通文本按段落原样展示；
 * - ```subject-tool``` 块自动解析为懒加载 SubjectToolHost，支持教师状态回写与学生权限边界控制。
 */
export const SubjectToolContentRenderer = memo(function SubjectToolContentRenderer({
  content,
  subject,
  mode = "interactive",
  onBlockStateChange,
  onRemoveBlock,
  onOpenInWorkbench,
  toolsOnly = false,
  className,
}: SubjectToolContentRendererProps) {
  const segments = useMemo(() => parseSubjectToolBlocks(content), [content]);

  if (segments.length === 0) return null;

  const hasToolBlocks = segments.some((s) => s.type === "tool");
  if (toolsOnly && !hasToolBlocks) return null;

  return (
    <div className={`space-y-3 ${className ?? ""}`} data-testid="subject-tool-content-renderer">
      {segments.map((seg, idx) => {
        if (seg.type === "text") {
          if (toolsOnly) return null;
          const trimmed = seg.text.trim();
          if (!trimmed) return null;
          return (
            <RichMarkdownMath
              key={`txt-${idx}`}
              content={trimmed}
              className="text-ink-soft"
            />
          );
        }

        const { match } = seg;
        return (
          <ErrorBoundary
            key={`tool-${match.block.toolId}-${match.index}`}
            variant="section"
            scope={`subject-tool-${match.block.toolId}`}
            resetKeys={[match.block.toolId, match.index, mode, content]}
          >
            <Suspense
              fallback={
                <div
                  data-testid={`subject-tool-host-loading-${match.block.toolId}`}
                  className="flex min-h-24 items-center justify-center gap-2 rounded-sm border border-dashed border-line-soft bg-paper-shade/40 p-4 text-xs text-ink-muted"
                >
                  <Loader2 className="size-4 animate-spin text-ink-you motion-reduce:animate-none" />
                  <span>正在按需加载历史教具视图...</span>
                </div>
              }
            >
              <LazySubjectToolHost
                toolId={match.block.toolId}
                title={match.block.title}
                subject={subject}
                mode={mode}
                initialState={match.block.state}
                onStateChange={
                  onBlockStateChange ? (nextState) => onBlockStateChange(match, nextState) : undefined
                }
                onOpenInWorkbench={onOpenInWorkbench}
                headerActions={
                  onRemoveBlock ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-testid={`subject-tool-remove-block-${match.index}`}
                      onClick={() => onRemoveBlock(match)}
                      className="h-7 gap-1 px-2 text-xs text-red"
                    >
                      <Trash2 className="size-3.5" />
                      <span>移除教具块</span>
                    </Button>
                  ) : null
                }
              />
            </Suspense>
          </ErrorBoundary>
        );
      })}
    </div>
  );
});
