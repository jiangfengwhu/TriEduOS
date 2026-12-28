import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useMemo,
  useState,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { AlertTriangle, ExternalLink, Loader2, RotateCcw } from "lucide-react";
import { haveResetKeysChanged } from "@/components/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import {
  markErrorReportedByBoundary,
  reportClientError,
  sanitizeErrorText,
} from "@/lib/errorReporter";
import { useOptionalTheme } from "@/theme/context";
import { getSubjectTagLabel, getSubjectToolPlugin } from "./registry";
import type {
  SubjectToolContextProps,
  SubjectToolId,
  SubjectToolMode,
  SubjectToolOpenInWorkbenchPayload,
  SubjectToolPlugin,
  SubjectToolTheme,
} from "./types";

// 缓存每个插件 ID 对应的 React.lazy 组件，避免重复挂载闪烁
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const lazyPluginCache = new Map<string, ComponentType<SubjectToolContextProps<any>>>();

function getLazyPluginComponent(
  plugin: SubjectToolPlugin,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): ComponentType<SubjectToolContextProps<any>> {
  const cached = lazyPluginCache.get(plugin.id);
  if (cached) return cached;
  const LazyComp = lazy(plugin.lazyLoader);
  lazyPluginCache.set(plugin.id, LazyComp);
  return LazyComp;
}

export interface HostErrorBoundaryProps {
  toolId: string;
  toolName: string;
  mode: SubjectToolMode;
  resetKeys?: ReadonlyArray<unknown>;
  onReset?: () => void;
  children: ReactNode;
}

export interface HostErrorBoundaryState {
  hasError: boolean;
  message: string;
  eventId?: string;
}

export class SubjectToolErrorBoundary extends Component<
  HostErrorBoundaryProps,
  HostErrorBoundaryState
> {
  override state: HostErrorBoundaryState = { hasError: false, message: "", eventId: undefined };

  static getDerivedStateFromError(error: Error): HostErrorBoundaryState {
    markErrorReportedByBoundary(error);
    const safeMessage =
      sanitizeErrorText(error?.message || "学科教具加载异常", 300).trim() || "学科教具加载异常";
    return {
      hasError: true,
      message: safeMessage,
      eventId: undefined,
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    markErrorReportedByBoundary(error);
    const eventId = reportClientError({
      error,
      errorType: "ReactErrorBoundary",
      message: error?.message || `Subject tool "${this.props.toolId}" render error`,
      stack: error?.stack,
      componentStack: info.componentStack ?? undefined,
      metadata: {
        scope: "subject-tool",
        toolId: this.props.toolId,
        mode: this.props.mode,
      },
    });
    this.setState({ eventId });
  }

  override componentDidUpdate(prevProps: HostErrorBoundaryProps): void {
    if (this.state.hasError && haveResetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.setState({ hasError: false, message: "", eventId: undefined });
    }
  }

  override render() {
    if (this.state.hasError) {
      return (
        <Paper
          stock="paper"
          seed={`subject-tool-err-${this.props.toolId}`}
          role="alert"
          data-testid={`subject-tool-error-${this.props.toolId}`}
          className="flex flex-col items-start gap-3 p-4"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-red">
            <AlertTriangle className="size-4 shrink-0" />
            <span>「{this.props.toolName}」暂时无法渲染</span>
          </div>
          <p className="text-xs text-ink-muted">{this.state.message}</p>
          {this.state.eventId ? (
            <div className="flex items-center gap-1.5 rounded-sm border border-line-soft bg-paper-shade/60 px-2.5 py-1 text-xs text-ink-muted">
              <span>故障追踪号：</span>
              <code className="font-mono text-ink" data-testid="subject-tool-error-event-id">
                {this.state.eventId}
              </code>
            </div>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              this.setState({ hasError: false, message: "", eventId: undefined });
              this.props.onReset?.();
            }}
          >
            <RotateCcw className="size-3.5" />
            <span>重新加载教具</span>
          </Button>
        </Paper>
      );
    }
    return this.props.children;
  }
}

export interface SubjectToolHostProps<TState = unknown> {
  /** 要渲染的学科教具插件 ID */
  toolId: SubjectToolId;
  /** 可选主题覆盖；未传时自动跟随全局 ThemeProvider（默认 light） */
  theme?: SubjectToolTheme;
  /** 当前业务学科上下文 */
  subject?: string;
  /** 交互模式边界 */
  mode?: SubjectToolMode;
  /** 初始状态（支持局部或序列化 JSON，宿主会自动容错反序列化） */
  initialState?: Partial<TState> | Record<string, unknown> | null;
  /** 状态变更回调 */
  onStateChange?: (nextState: TState) => void;
  /** 预留给第二阶段 AI GenUI 卡片的一键在工作台打开回调 */
  onOpenInWorkbench?: (payload: SubjectToolOpenInWorkbenchPayload<TState>) => void;
  /** 可选标题覆盖 */
  title?: string;
  /** 是否显示宿主外框标题栏（默认 true） */
  showHeader?: boolean;
  /** 标题栏右侧额外操作区 */
  headerActions?: ReactNode;
  className?: string;
}

const MODE_BADGE_LABELS: Record<SubjectToolMode, string> = {
  interactive: "互动操作",
  readonly: "只读查看",
  embedded: "活页嵌入",
};

/**
 * 通用学科教具宿主渲染组件：
 * - 严格通过 React.lazy + Suspense 按需异步加载插件分包；
 * - 统一注入 theme / subject / mode / initialState / onStateChange / onOpenInWorkbench；
 * - 供教师工具箱、活页备课/作业块与第二阶段 AI GenUI 卡片直接复用。
 */
export function SubjectToolHost<TState = unknown>({
  toolId,
  theme,
  subject,
  mode = "interactive",
  initialState,
  onStateChange,
  onOpenInWorkbench,
  title,
  showHeader = true,
  headerActions,
  className,
}: SubjectToolHostProps<TState>) {
  const themeCtx = useOptionalTheme();
  const resolvedTheme: SubjectToolTheme = theme ?? themeCtx?.theme ?? "light";
  const plugin = getSubjectToolPlugin(toolId);

  const normalizedInitialState = useMemo(() => {
    if (!plugin) return null;
    return plugin.deserializeState(initialState) as TState;
  }, [plugin, initialState]);

  const [latestState, setLatestState] = useState<TState | null>(normalizedInitialState);
  const [retryKey, setRetryKey] = useState(0);

  const handlePluginStateChange = useCallback(
    (nextState: TState) => {
      setLatestState(nextState);
      onStateChange?.(nextState);
    },
    [onStateChange],
  );

  if (!plugin) {
    return (
      <Paper
        stock="paper"
        seed={`subject-tool-missing-${toolId}`}
        data-testid={`subject-tool-missing-${toolId}`}
        className={`space-y-2 p-4 ${className ?? ""}`}
      >
        <div className="flex items-center gap-2 text-sm font-bold text-red">
          <AlertTriangle className="size-4 shrink-0" />
          <span>未找到学科教具插件：{toolId}</span>
        </div>
        <p className="text-xs text-ink-muted">
          该教具可能尚未注册或标识已变更，请检查插件注册表配置。
        </p>
      </Paper>
    );
  }

  const PluginIcon = plugin.icon;
  const LazyPlugin = getLazyPluginComponent(plugin);
  const currentState = (latestState ?? normalizedInitialState ?? plugin.createDefaultState()) as TState;

  return (
    <Paper
      stock="paper"
      seed={`subject-tool-host-${plugin.id}`}
      data-testid={`subject-tool-host-${plugin.id}`}
      data-subject-tool-id={plugin.id}
      data-subject-tool-mode={mode}
      data-subject-tool-theme={resolvedTheme}
      className={`space-y-3 p-4 ${className ?? ""}`}
    >
      {showHeader ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-2.5">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-sm border border-line-soft bg-paper-shade text-ink-you">
              <PluginIcon className="size-4" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h4 className="truncate font-hand text-base font-bold text-ink">
                  {title || plugin.name}
                </h4>
                {plugin.subjects.map((tag) => (
                  <Badge key={tag} variant="secondary" className="text-xs">
                    {getSubjectTagLabel(tag)}
                  </Badge>
                ))}
                <Badge variant="outline" className="text-xs">
                  {MODE_BADGE_LABELS[mode]}
                </Badge>
              </div>
              <p className="truncate text-xs text-ink-muted">{plugin.description}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {headerActions}
            {onOpenInWorkbench ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid={`subject-tool-open-workbench-${plugin.id}`}
                onClick={() =>
                  onOpenInWorkbench({
                    toolId: plugin.id,
                    state: currentState,
                    subject,
                  })
                }
                className="h-7 gap-1 px-2 text-xs"
              >
                <ExternalLink className="size-3.5" />
                <span>在工作台打开</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <SubjectToolErrorBoundary
        toolId={plugin.id}
        toolName={plugin.name}
        mode={mode}
        resetKeys={[plugin.id, mode]}
        onReset={() => setRetryKey((k) => k + 1)}
      >
        <Suspense
          fallback={
            <div
              data-testid={`subject-tool-loading-${plugin.id}`}
              className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-sm border border-dashed border-line-soft bg-paper-shade/40 p-6 text-xs text-ink-muted"
            >
              <Loader2 className="size-5 animate-spin text-ink-you motion-reduce:animate-none" />
              <span>正在按需加载「{plugin.name}」...</span>
            </div>
          }
        >
          <LazyPlugin
            key={`${plugin.id}-${retryKey}`}
            theme={resolvedTheme}
            subject={subject}
            mode={mode}
            initialState={normalizedInitialState as Record<string, unknown>}
            onStateChange={handlePluginStateChange}
            onOpenInWorkbench={
              onOpenInWorkbench
                ? (payload) =>
                    onOpenInWorkbench(payload as SubjectToolOpenInWorkbenchPayload<TState>)
                : undefined
            }
          />
        </Suspense>
      </SubjectToolErrorBoundary>
    </Paper>
  );
}
