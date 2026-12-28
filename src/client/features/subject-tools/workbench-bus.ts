import type { SubjectToolId, SubjectToolOpenInWorkbenchPayload } from "./types";

/**
 * 全局学科教具工作台打开事件名。
 * 供全局个人助手与学生苏格拉底导学流中的 GenUI 教具卡片触发「在工作台打开」联动。
 */
export const OPEN_SUBJECT_TOOL_WORKBENCH_EVENT = "trieduos:open-subject-tool-workbench";

export interface SubjectToolWorkbenchLaunchPayload<TState = unknown>
  extends SubjectToolOpenInWorkbenchPayload<TState> {
  /** 可选自定义标题（透传自对话流卡片） */
  title?: string;
}

/**
 * 触发全局学科教具全尺寸演示工作台弹窗，无损传递当前 toolId 与用户最新交互状态 state。
 */
export function openSubjectToolWorkbench<TState = unknown>(
  payload: SubjectToolWorkbenchLaunchPayload<TState>,
): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<SubjectToolWorkbenchLaunchPayload<TState>>(
      OPEN_SUBJECT_TOOL_WORKBENCH_EVENT,
      {
        detail: {
          toolId: payload.toolId as SubjectToolId,
          state: payload.state,
          subject: payload.subject,
          title: payload.title,
        },
      },
    ),
  );
}
