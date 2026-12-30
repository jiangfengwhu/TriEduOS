export const OPEN_FAMILY_AI_PACK_EVENT = "trieduos:open-family-ai-pack";

export interface OpenFamilyAIPackEventDetail {
  studentId?: string | null;
}

export function requestOpenFamilyAIPackDialog(detail?: OpenFamilyAIPackEventDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<OpenFamilyAIPackEventDetail>(OPEN_FAMILY_AI_PACK_EVENT, {
      detail: detail ?? {},
    }),
  );
}
