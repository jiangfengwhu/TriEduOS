import type { WorkspaceRole } from "../../shared/types";

export const PENDING_JOIN_CODE_KEY = "triedu:pendingJoinCode";
export const PENDING_LINK_CODE_KEY = "triedu:pendingLinkCode";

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
