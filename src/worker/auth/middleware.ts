import type { Context } from "hono";
import type { AuthUser, UserRole } from "../../shared/types";
import type { Env } from "../env";
import { AuthService } from "./service";

export const SESSION_COOKIE_NAME = "trieduos_session";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days

export function extractSessionToken(c: Context): string | null {
  const authHeader = c.req.header("Authorization");
  if (authHeader && authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const cookieHeader = c.req.header("Cookie");
  if (!cookieHeader) return null;

  for (const part of cookieHeader.split(";")) {
    const [rawKey, ...rest] = part.trim().split("=");
    if (rawKey === SESSION_COOKIE_NAME) {
      const val = rest.join("=").trim();
      if (val) return decodeURIComponent(val);
    }
  }
  return null;
}

export function buildSessionCookie(token: string, requestUrl: string, forwardedProto?: string): string {
  let isSecure = forwardedProto === "https";
  if (!isSecure) {
    try {
      isSecure = new URL(requestUrl).protocol === "https:";
    } catch {
      isSecure = false;
    }
  }
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ];
  if (isSecure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearSessionCookie(requestUrl: string, forwardedProto?: string): string {
  let isSecure = forwardedProto === "https";
  if (!isSecure) {
    try {
      isSecure = new URL(requestUrl).protocol === "https:";
    } catch {
      isSecure = false;
    }
  }
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (isSecure) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export async function resolveOptionalAuthUser(c: Context<{ Bindings: Env }>): Promise<AuthUser | null> {
  const token = extractSessionToken(c);
  if (!token) return null;
  const authService = new AuthService(c.env.DB);
  return authService.getUserBySessionToken(token);
}

export async function requireAuthUser(
  c: Context<{ Bindings: Env }>,
  allowedRoles?: readonly UserRole[],
): Promise<{ user: AuthUser } | { response: Response }> {
  const user = await resolveOptionalAuthUser(c);
  if (!user) {
    return {
      response: c.json(
        { error: { code: "UNAUTHORIZED", message: "Authentication required" } },
        401,
      ),
    };
  }

  if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
    return {
      response: c.json(
        {
          error: {
            code: "FORBIDDEN",
            message: `Role "${user.role}" is not authorized for this resource`,
          },
        },
        403,
      ),
    };
  }

  return { user };
}
