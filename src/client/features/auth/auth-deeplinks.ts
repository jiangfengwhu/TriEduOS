import {
  extractTeacherActivationTokenFromLocation,
  stripTeacherActivationTokenFromURL,
} from "@/api";
import {
  parseStudentClaimDeepLink,
  resolveAuthDeepLinkLock,
} from "@/lib/invite-codes";

/**
 * Extracts a password reset token from the URL fragment (`/#resetToken=<token>`).
 * Supports both `#resetToken=...` and `#?resetToken=...`.
 */
export function extractPasswordResetTokenFromLocation(loc: { hash?: string }): string {
  const rawHash = (loc.hash ?? "").trim();
  if (!rawHash) return "";
  const cleaned = rawHash.replace(/^#/, "").replace(/^\?/, "");
  const params = new URLSearchParams(cleaned);
  return (params.get("resetToken") ?? "").trim();
}

/**
 * Removes `resetToken` from the URL fragment so sensitive one-time reset tokens
 * do not remain in browser history or the address bar.
 */
export function stripPasswordResetTokenFromURL(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (!url.hash) return null;
  const cleaned = url.hash.replace(/^#/, "").replace(/^\?/, "");
  const params = new URLSearchParams(cleaned);
  if (!params.has("resetToken")) {
    return null;
  }
  params.delete("resetToken");
  const nextHash = params.toString();
  url.hash = nextHash ? `#${nextHash}` : "";
  return `${url.pathname}${url.search}${url.hash}`;
}

export type AuthEntryDeepLink =
  | { kind: "activate"; token: string; cleanedUrl: string | null }
  | { kind: "reset"; token: string; cleanedUrl: string | null }
  | { kind: "claim"; joinCode: string; studentNo: string }
  | { kind: "parent-link"; linkCode: string }
  | { kind: "default" };

/**
 * Resolves initial AuthScreen entry deep link using strict priority:
 * 1. Teacher activation token (`#activateToken=` / `#token=`)
 * 2. Password reset token (`#resetToken=`)
 * 3. Student claim QR deep link (`?tab=claim&joinCode=...&studentNo=...`)
 * 4. Parent bind code lock (`?linkCode=` or sessionStorage)
 */
export function resolveAuthEntryDeepLink(
  loc: { href: string; hash?: string; search?: string },
  storedParentLinkCode?: string | null,
): AuthEntryDeepLink {
  const activationToken = extractTeacherActivationTokenFromLocation(loc);
  if (activationToken) {
    return {
      kind: "activate",
      token: activationToken,
      cleanedUrl: stripTeacherActivationTokenFromURL(loc.href),
    };
  }

  const resetToken = extractPasswordResetTokenFromLocation(loc);
  if (resetToken) {
    return {
      kind: "reset",
      token: resetToken,
      cleanedUrl: stripPasswordResetTokenFromURL(loc.href),
    };
  }

  const claimLink = parseStudentClaimDeepLink(loc.search ?? "");
  if (claimLink.isClaimTab) {
    return {
      kind: "claim",
      joinCode: claimLink.joinCode,
      studentNo: claimLink.studentNo,
    };
  }

  if (storedParentLinkCode) {
    const lock = resolveAuthDeepLinkLock(null, storedParentLinkCode);
    if (lock.kind === "link" && lock.code) {
      return {
        kind: "parent-link",
        linkCode: lock.code.toUpperCase(),
      };
    }
  }

  return { kind: "default" };
}
