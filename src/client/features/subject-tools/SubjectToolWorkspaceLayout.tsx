import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface SubjectToolWorkspaceLayoutProps {
  /** 置顶全宽主舞台（画布、原理图、示波器、周期表主网格等） */
  stage: ReactNode;
  /** 画布下方宽屏控制区（默认采用 lg:grid-cols-2 等宽双栏） */
  controls?: ReactNode;
  /** 控制区列布局模式（默认 two-col） */
  controlsLayout?: "two-col" | "single";
  /** 可选底部扩展面板（例如函数图像器科学计算器） */
  footer?: ReactNode;
  /** 根容器 data-testid */
  testId?: string;
  /** 控制区 data-testid */
  controlsTestId?: string;
  className?: string;
  stageClassName?: string;
  controlsClassName?: string;
}

/**
 * 学科工具统一宽屏工作台容器：
 * - 上方全宽展示核心画布 / 实验舞台，最大化视觉空间；
 * - 下方采用自适应宽屏双栏（lg:grid-cols-2）承载全部输入控件与参数滑块；
 * - 彻底杜绝右侧窄侧栏（lg:col-span-4 / lg:col-span-5 / xl:col-span-5）放置输入框与滑块。
 */
export function SubjectToolWorkspaceLayout({
  stage,
  controls,
  controlsLayout = "two-col",
  footer,
  testId,
  controlsTestId,
  className,
  stageClassName,
  controlsClassName,
}: SubjectToolWorkspaceLayoutProps) {
  return (
    <div
      data-testid={testId}
      data-workspace-layout="canvas-top-two-col"
      className={cn("space-y-4", className)}
    >
      <div className={cn("space-y-3", stageClassName)}>{stage}</div>

      {controls ? (
        <div
          data-testid={controlsTestId}
          className={cn(
            controlsLayout === "single"
              ? "space-y-3"
              : "grid grid-cols-1 gap-4 lg:grid-cols-2",
            controlsClassName,
          )}
        >
          {controls}
        </div>
      ) : null}

      {footer ? <div>{footer}</div> : null}
    </div>
  );
}
