export const OPEN_AI_AUTOMATION_HUB_EVENT = "trieduos:open-ai-automation-hub";

export const PARENT_WORKFLOWS_UPDATED_EVENT = "trieduos:parent-workflows-updated";

export type AIAutomationHubSection =
  | "instructions"
  | "automation"
  | "parent-companion"
  | "student-rhythm";

export interface OpenAIAutomationHubOptions {
  section?: AIAutomationHubSection;
  prefillTemplateContent?: string;
  studentId?: string | null;
  studentName?: string | null;
  isExamLocked?: boolean;
}

export function openAIAutomationHub(options?: OpenAIAutomationHubOptions): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<OpenAIAutomationHubOptions>(OPEN_AI_AUTOMATION_HUB_EVENT, {
      detail: options ?? {},
    }),
  );
}

export function dispatchParentWorkflowsUpdated(studentId?: string | null): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<{ studentId?: string | null }>(PARENT_WORKFLOWS_UPDATED_EVENT, {
      detail: { studentId: studentId ?? null },
    }),
  );
}
