import type {
  ClassTermReportCardsResponse,
  DraftTermReportCardCommentResponse,
  GenerateTermReportCardsPayload,
  PublishTermReportCardsPayload,
  PublishTermReportCardsResponse,
  TermReportCardRecord,
  UpdateTermReportCardCommentPayload,
} from "@shared/types";
import { requestJson } from "./api";

export async function listClassTermReportCardsApi(
  classId: string,
  termName?: string,
  signal?: AbortSignal,
): Promise<ClassTermReportCardsResponse> {
  const qs = termName && termName.trim() ? `?termName=${encodeURIComponent(termName.trim())}` : "";
  return requestJson<ClassTermReportCardsResponse>(
    `/classes/${encodeURIComponent(classId)}/report-cards${qs}`,
    { method: "GET", signal },
  );
}

export async function generateClassTermReportCardsApi(
  classId: string,
  payload: GenerateTermReportCardsPayload,
): Promise<ClassTermReportCardsResponse> {
  return requestJson<ClassTermReportCardsResponse>(
    `/classes/${encodeURIComponent(classId)}/report-cards/generate`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function updateTermReportCardCommentApi(
  classId: string,
  cardId: string,
  payload: UpdateTermReportCardCommentPayload,
): Promise<{ reportCard: TermReportCardRecord }> {
  return requestJson<{ reportCard: TermReportCardRecord }>(
    `/classes/${encodeURIComponent(classId)}/report-cards/${encodeURIComponent(cardId)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export async function draftTermReportCardCommentAiApi(
  classId: string,
  cardId: string,
): Promise<DraftTermReportCardCommentResponse> {
  return requestJson<DraftTermReportCardCommentResponse>(
    `/classes/${encodeURIComponent(classId)}/report-cards/${encodeURIComponent(cardId)}/ai-draft`,
    {
      method: "POST",
    },
  );
}

export async function publishTermReportCardsApi(
  classId: string,
  payload: PublishTermReportCardsPayload,
): Promise<PublishTermReportCardsResponse> {
  return requestJson<PublishTermReportCardsResponse>(
    `/classes/${encodeURIComponent(classId)}/report-cards/publish`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function recallTermReportCardApi(
  classId: string,
  cardId: string,
): Promise<{ reportCard: TermReportCardRecord }> {
  return requestJson<{ reportCard: TermReportCardRecord }>(
    `/classes/${encodeURIComponent(classId)}/report-cards/${encodeURIComponent(cardId)}/recall`,
    {
      method: "POST",
    },
  );
}

export async function listParentChildTermReportCardsApi(
  studentId: string,
  signal?: AbortSignal,
): Promise<{ reportCards: TermReportCardRecord[] }> {
  return requestJson<{ reportCards: TermReportCardRecord[] }>(
    `/parent/children/${encodeURIComponent(studentId)}/report-cards`,
    { method: "GET", signal },
  );
}

export async function acknowledgeParentTermReportCardApi(
  studentId: string,
  cardId: string,
): Promise<{ reportCard: TermReportCardRecord }> {
  return requestJson<{ reportCard: TermReportCardRecord }>(
    `/parent/children/${encodeURIComponent(studentId)}/report-cards/${encodeURIComponent(cardId)}/acknowledge`,
    {
      method: "POST",
    },
  );
}

export async function listStudentTermReportCardsApi(
  signal?: AbortSignal,
): Promise<{ reportCards: TermReportCardRecord[] }> {
  return requestJson<{ reportCards: TermReportCardRecord[] }>("/student/report-cards", {
    method: "GET",
    signal,
  });
}
