import type { BatchParentLinkItem, WorkspaceRole } from "../../shared/types";

export const PENDING_JOIN_CODE_KEY = "triedu:pendingJoinCode";
export const PENDING_LINK_CODE_KEY = "triedu:pendingLinkCode";

export interface StudentClaimDeepLink {
  isClaimTab: boolean;
  joinCode: string;
  studentNo: string;
}

/**
 * Builds a direct student account claim URL suitable for printable QR cards.
 * Privacy guardrail: only encodes class join code and student number — never
 * includes one-time personal claim codes or phone numbers in URL query params.
 */
export function buildStudentClaimUrl(
  origin: string,
  joinCode: string,
  studentNo?: string | null,
): string {
  const cleanOrigin = origin.trim().replace(/\/+$/, "");
  const cleanJoin = joinCode.trim().toUpperCase();
  if (!cleanJoin) return cleanOrigin || "/";
  const params = new URLSearchParams();
  params.set("tab", "claim");
  params.set("joinCode", cleanJoin);
  const cleanNo = studentNo?.trim();
  if (cleanNo) {
    params.set("studentNo", cleanNo);
  }
  return `${cleanOrigin}/?${params.toString()}`;
}

/**
 * Builds a direct parent bind/registration URL using ?linkCode= so AuthScreen
 * automatically locks to the parent registration flow via invite-codes.ts.
 */
export function buildParentBindUrl(origin: string, linkCode: string): string {
  const cleanOrigin = origin.trim().replace(/\/+$/, "");
  const cleanCode = linkCode.trim().toUpperCase();
  if (!cleanCode) return cleanOrigin || "/";
  const params = new URLSearchParams();
  params.set("linkCode", cleanCode);
  return `${cleanOrigin}/?${params.toString()}`;
}

/**
 * Parses URL search parameters for student claim deep links (?tab=claim&joinCode=...&studentNo=...).
 */
export function parseStudentClaimDeepLink(search: string): StudentClaimDeepLink {
  const params = new URLSearchParams(search);
  const tab = (params.get("tab") ?? params.get("mode") ?? "").trim().toLowerCase();
  const joinCode = (
    params.get("joinCode") ??
    params.get("classCode") ??
    params.get("schoolCode") ??
    ""
  )
    .trim()
    .toUpperCase();
  const studentNo = (params.get("studentNo") ?? params.get("student_no") ?? "").trim();
  const isClaimTab = tab === "claim" || Boolean(joinCode && studentNo);
  return {
    isClaimTab,
    joinCode,
    studentNo,
  };
}

function escapeCsvCell(value: string): string {
  const normalized = value.replace(/\r?\n/g, " ");
  const safe = /^[=+\-@\t\r]/.test(normalized) ? `'${normalized}` : normalized;
  if (/[",]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Builds a UTF-8 BOM CSV string for batch-generated class parent bind codes.
 */
export function buildParentLinksCsv(
  items: BatchParentLinkItem[],
  studentNoMap: Record<string, string>,
  origin: string,
): string {
  const header = ["学生姓名", "学号", "家长绑定码", "剩余可用次数", "总可用次数", "过期时间", "家长直达绑定链接"];
  const rows = items.map((item) => {
    const studentNo = studentNoMap[item.studentId] ?? "";
    const directUrl = item.code ? buildParentBindUrl(origin, item.code) : "";
    return [
      escapeCsvCell(item.displayName || ""),
      escapeCsvCell(studentNo),
      escapeCsvCell(item.code || ""),
      escapeCsvCell(String(item.remainingUses ?? 0)),
      escapeCsvCell(String(item.maxUses ?? 0)),
      escapeCsvCell(item.expiresAt || ""),
      escapeCsvCell(directUrl),
    ].join(",");
  });
  return `\uFEFF${header.join(",")}\n${rows.join("\n")}`;
}

export interface AuthDeepLinkLock {
  kind: "join" | "link" | null;
  code: string | null;
  lockedRole: WorkspaceRole | null;
  defaultMode: "register" | "login";
}

/**
 * Resolves role-locking and default auth view mode for ?joinCode= and ?linkCode= deep links.
 * joinCode locks to student registration; linkCode locks to parent registration.
 */
export function resolveAuthDeepLinkLock(
  pendingJoinCode?: string | null,
  pendingLinkCode?: string | null,
): AuthDeepLinkLock {
  const join = pendingJoinCode?.trim();
  if (join) {
    return {
      kind: "join",
      code: join,
      lockedRole: "student",
      defaultMode: "register",
    };
  }
  const link = pendingLinkCode?.trim();
  if (link) {
    return {
      kind: "link",
      code: link,
      lockedRole: "parent",
      defaultMode: "register",
    };
  }
  return {
    kind: null,
    code: null,
    lockedRole: null,
    defaultMode: "login",
  };
}

export function readPendingLinkCodeFromStorage(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get("linkCode")?.trim();
    if (fromUrl) {
      window.sessionStorage.setItem(PENDING_LINK_CODE_KEY, fromUrl);
      return fromUrl;
    }
    return window.sessionStorage.getItem(PENDING_LINK_CODE_KEY)?.trim() || null;
  } catch {
    return null;
  }
}

export function clearPendingCodeFromBrowser(kind: "join" | "link"): void {
  if (typeof window === "undefined") return;
  const key = kind === "join" ? PENDING_JOIN_CODE_KEY : PENDING_LINK_CODE_KEY;
  const param = kind === "join" ? "joinCode" : "linkCode";
  try {
    window.sessionStorage.removeItem(key);
    const url = new URL(window.location.href);
    if (url.searchParams.has(param)) {
      url.searchParams.delete(param);
      window.history.replaceState({}, "", url.toString());
    }
  } catch {
    // ignore storage/history errors
  }
}

/**
 * Converts a UTC ISO 8601 timestamp string into a local YYYY-MM-DDTHH:mm string
 * suitable for <input type="datetime-local" /> without timezone drift.
 */
export function utcIsoToLocalDatetimeInput(iso?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const hh = pad(date.getHours());
  const min = pad(date.getMinutes());
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

/**
 * Converts a local <input type="datetime-local" /> value (YYYY-MM-DDTHH:mm)
 * into a UTC ISO 8601 string, or null when empty/invalid.
 */
export function localDatetimeInputToUtcIso(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}
