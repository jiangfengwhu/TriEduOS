import { requestJson, type RequestJsonInit } from "./api";

export const AI_CUSTOM_PROMPTS_UPDATED_EVENT = "trieduos:ai-custom-prompts-updated";

export const MAX_CUSTOM_INSTRUCTION_LENGTH = 1000;
export const MAX_PROMPT_TEMPLATE_LENGTH = 2000;
export const MAX_PROMPT_COMMAND_LENGTH = 32;

export interface AICustomInstructionItem {
  id: string;
  schoolId: string;
  userId: string;
  scope: "user" | "class";
  classId?: string;
  className?: string;
  content: string;
  isEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AccessibleClassOption {
  id: string;
  name: string;
  gradeLevel: number;
}

export interface AIInstructionsResponse {
  personal: AICustomInstructionItem | null;
  classes: AICustomInstructionItem[];
  accessibleClasses: AccessibleClassOption[];
}

export interface AIPromptTemplateItem {
  id: string;
  schoolId: string;
  userId: string;
  command: string;
  title: string;
  description: string;
  content: string;
  keywords: string[];
  isPinned: boolean;
  useCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertAIInstructionInput {
  content: string;
  isEnabled?: boolean;
}

export interface SaveAIPromptTemplateInput {
  command: string;
  title: string;
  description?: string;
  content: string;
  keywords?: string[];
  isPinned?: boolean;
}

export function dispatchCustomPromptsUpdated(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(AI_CUSTOM_PROMPTS_UPDATED_EVENT));
}

export function fetchAIInstructions(signal?: AbortSignal): Promise<AIInstructionsResponse> {
  const init: RequestJsonInit = { method: "GET", signal };
  return requestJson<AIInstructionsResponse>("/ai/instructions", init);
}

export function savePersonalAIInstruction(
  input: UpsertAIInstructionInput,
): Promise<{ instruction: AICustomInstructionItem }> {
  return requestJson<{ instruction: AICustomInstructionItem }>("/ai/instructions/personal", {
    method: "PUT",
    body: JSON.stringify(input),
  });
}

export function deletePersonalAIInstruction(): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>("/ai/instructions/personal", {
    method: "DELETE",
  });
}

export function saveClassAIInstruction(
  classId: string,
  input: UpsertAIInstructionInput,
): Promise<{ instruction: AICustomInstructionItem }> {
  return requestJson<{ instruction: AICustomInstructionItem }>(
    `/ai/instructions/classes/${encodeURIComponent(classId)}`,
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );
}

export function deleteClassAIInstruction(classId: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/ai/instructions/classes/${encodeURIComponent(classId)}`,
    {
      method: "DELETE",
    },
  );
}

export function fetchAIPromptTemplates(
  signal?: AbortSignal,
): Promise<{ items: AIPromptTemplateItem[] }> {
  return requestJson<{ items: AIPromptTemplateItem[] }>("/ai/prompt-templates", {
    method: "GET",
    signal,
  });
}

export function createAIPromptTemplate(
  input: SaveAIPromptTemplateInput,
): Promise<{ template: AIPromptTemplateItem }> {
  return requestJson<{ template: AIPromptTemplateItem }>("/ai/prompt-templates", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateAIPromptTemplate(
  id: string,
  input: SaveAIPromptTemplateInput,
): Promise<{ template: AIPromptTemplateItem }> {
  return requestJson<{ template: AIPromptTemplateItem }>(
    `/ai/prompt-templates/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );
}

export function deleteAIPromptTemplate(id: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(
    `/ai/prompt-templates/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
    },
  );
}

export function recordAIPromptTemplateUse(
  id: string,
): Promise<{ template: AIPromptTemplateItem }> {
  return requestJson<{ template: AIPromptTemplateItem }>(
    `/ai/prompt-templates/${encodeURIComponent(id)}/use`,
    {
      method: "POST",
    },
  );
}
