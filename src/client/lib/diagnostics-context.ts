import type { WorkspaceRole } from "@shared/types";
import { getAppRelease, sanitizeErrorText, sanitizeUrl } from "./errorReporter";

let latestApiRequestId: string | null = null;
let latestApiRequestAt: string | null = null;

/**
 * Records the most recent X-Request-ID observed on any API response or error,
 * so users can attach it to a feedback ticket or copy a diagnostic summary.
 */
export function recordLastApiRequestId(requestId?: string | null): void {
  if (typeof requestId !== "string") return;
  const trimmed = requestId.trim();
  if (!trimmed) return;
  latestApiRequestId = sanitizeErrorText(trimmed, 128);
  latestApiRequestAt = new Date().toISOString();
}

export function getLastApiRequestId(): string | null {
  return latestApiRequestId;
}

export function resetLastApiRequestIdForTest(): void {
  latestApiRequestId = null;
  latestApiRequestAt = null;
}

export interface SafeDiagnosticSnapshot {
  route: string;
  activeTab: string;
  role: WorkspaceRole | "admin" | "anonymous";
  browserSummary: string;
  isOnline: boolean;
  offlineQueueCount: number;
  lastRequestId?: string;
  releaseVersion: string;
  viewport?: string;
  locale?: string;
  capturedAt: string;
}

function summarizeBrowser(): string {
  if (typeof navigator === "undefined") return "unknown";
  const ua = navigator.userAgent || "";
  let browser = "Browser";
  const edgeMatch = ua.match(/Edg\/([\d.]+)/);
  const chromeMatch = ua.match(/Chrome\/([\d.]+)/);
  const firefoxMatch = ua.match(/Firefox\/([\d.]+)/);
  const safariMatch = ua.match(/Version\/([\d.]+).*Safari/);
  if (edgeMatch) browser = `Edge ${edgeMatch[1]}`;
  else if (chromeMatch) browser = `Chrome ${chromeMatch[1]}`;
  else if (firefoxMatch) browser = `Firefox ${firefoxMatch[1]}`;
  else if (safariMatch) browser = `Safari ${safariMatch[1]}`;

  let os = "Unknown OS";
  if (/Windows/i.test(ua)) os = "Windows";
  else if (/Mac OS X|Macintosh/i.test(ua)) os = "macOS";
  else if (/iPhone|iPad|iOS/i.test(ua)) os = "iOS";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Linux/i.test(ua)) os = "Linux";

  return sanitizeErrorText(`${browser} · ${os}`, 120);
}

export function buildSafeDiagnosticSnapshot(input: {
  role: WorkspaceRole | "admin" | "anonymous";
  activeTab: string;
  isOnline: boolean;
  offlineQueueCount: number;
  locale?: string;
}): SafeDiagnosticSnapshot {
  const rawPath =
    typeof window !== "undefined" && window.location
      ? `${window.location.pathname}${window.location.search}`
      : "/";
  const viewport =
    typeof window !== "undefined" && window.innerWidth && window.innerHeight
      ? `${window.innerWidth}x${window.innerHeight}`
      : undefined;

  return {
    route: sanitizeUrl(rawPath),
    activeTab: sanitizeErrorText(input.activeTab || "overview", 64),
    role: input.role,
    browserSummary: summarizeBrowser(),
    isOnline: Boolean(input.isOnline),
    offlineQueueCount: Math.max(0, Math.floor(input.offlineQueueCount || 0)),
    lastRequestId: latestApiRequestId ?? undefined,
    releaseVersion: getAppRelease(),
    viewport,
    locale: input.locale ? sanitizeErrorText(input.locale, 16) : undefined,
    capturedAt: new Date().toISOString(),
  };
}

export function formatDiagnosticSummaryText(snapshot: SafeDiagnosticSnapshot): string {
  const lines = [
    "TriEduOS 诊断摘要（已自动脱敏，不含任何凭证或隐私数据）",
    `角色：${snapshot.role}`,
    `当前页面：${snapshot.route}（活页：${snapshot.activeTab}）`,
    `网络状态：${snapshot.isOnline ? "在线" : "离线"}`,
    `待同步离线队列：${snapshot.offlineQueueCount} 条`,
    `浏览器环境：${snapshot.browserSummary}${snapshot.viewport ? ` (${snapshot.viewport})` : ""}`,
    `应用版本：${snapshot.releaseVersion}`,
    snapshot.lastRequestId ? `最近 API 追踪号：${snapshot.lastRequestId}` : "最近 API 追踪号：无",
    latestApiRequestAt ? `追踪时间：${latestApiRequestAt}` : null,
    `采集时间：${snapshot.capturedAt}`,
  ].filter(Boolean);
  return lines.join("\n");
}
