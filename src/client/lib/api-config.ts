import type { AuthUser } from "../../shared/types";

export const API_BASE =
  (import.meta as { env?: { VITE_API_BASE_URL?: string } }).env?.VITE_API_BASE_URL || "/api";

export type SessionRecoveryOutcome = "recovered" | "aborted";

export interface UnauthorizedContext {
  path: string;
  method: string;
  background?: boolean;
  retryable?: boolean;
  signal?: AbortSignal | null;
}

export interface SessionRefreshExecutionResult {
  ok: boolean;
  user?: AuthUser;
}

export interface SessionRecoveryCoordinator {
  onSilentRefreshSuccess?: (user?: AuthUser) => void;
  onReauthRequired: (ctx: UnauthorizedContext) => void;
}

let unauthorizedHandler: (() => void) | null = null;
let sessionRecoveryCoordinator: SessionRecoveryCoordinator | null = null;
let sessionRefreshExecutor: (() => Promise<SessionRefreshExecutionResult>) | null = null;

let silentRefreshPromise: Promise<SessionRefreshExecutionResult> | null = null;
let reauthPromise: Promise<SessionRecoveryOutcome> | null = null;
let resolveReauthPromise: ((outcome: SessionRecoveryOutcome) => void) | null = null;
let awaitingReauth = false;
let backgroundPollingPaused = false;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function setSessionRecoveryCoordinator(
  coordinator: SessionRecoveryCoordinator | null,
): void {
  sessionRecoveryCoordinator = coordinator;
}

export function hasSessionRecoveryCoordinator(): boolean {
  return sessionRecoveryCoordinator !== null;
}

export function setSessionRefreshExecutor(
  executor: (() => Promise<SessionRefreshExecutionResult>) | null,
): void {
  sessionRefreshExecutor = executor;
}

export function isBackgroundPollingPaused(): boolean {
  return backgroundPollingPaused || awaitingReauth;
}

export function isAwaitingSessionReauth(): boolean {
  return awaitingReauth;
}

export function notifyUnauthorized(): void {
  if (unauthorizedHandler) {
    unauthorizedHandler();
    return;
  }
  if (sessionRecoveryCoordinator) {
    requestInPlaceReauth({ path: "", method: "GET" });
  }
}

function ensureReauthPromise(): Promise<SessionRecoveryOutcome> {
  if (!reauthPromise) {
    reauthPromise = new Promise<SessionRecoveryOutcome>((resolve) => {
      resolveReauthPromise = resolve;
    });
  }
  return reauthPromise;
}

function waitWithOptionalAbort(
  promise: Promise<SessionRecoveryOutcome>,
  signal?: AbortSignal | null,
): Promise<SessionRecoveryOutcome> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.resolve("aborted");
  }
  return new Promise<SessionRecoveryOutcome>((resolve) => {
    const onAbort = () => {
      resolve("aborted");
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (outcome) => {
        signal.removeEventListener("abort", onAbort);
        resolve(outcome);
      },
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve("aborted");
      },
    );
  });
}

/**
 * Explicitly opens the in-place re-authentication modal (e.g. from OfflineStatusBar
 * when paused_auth items are present) without unmounting the workbench.
 */
export function requestInPlaceReauth(
  ctx: UnauthorizedContext = { path: "/offline-queue", method: "POST" },
): void {
  backgroundPollingPaused = true;
  if (!awaitingReauth) {
    awaitingReauth = true;
    ensureReauthPromise();
    sessionRecoveryCoordinator?.onReauthRequired(ctx);
  }
}

/**
 * Resolves all suspended interactive requests after the user completes or cancels
 * in-place re-authentication.
 */
export function resolveSessionReauth(outcome: SessionRecoveryOutcome): void {
  awaitingReauth = false;
  backgroundPollingPaused = false;
  const resolver = resolveReauthPromise;
  reauthPromise = null;
  resolveReauthPromise = null;
  resolver?.(outcome);
}

/**
 * Resets internal single-flight coordinator state (primarily for unit tests).
 */
export function resetSessionRecoveryState(): void {
  const resolver = resolveReauthPromise;
  silentRefreshPromise = null;
  reauthPromise = null;
  resolveReauthPromise = null;
  awaitingReauth = false;
  backgroundPollingPaused = false;
  resolver?.("aborted");
}

/**
 * Single-flight 401 session recovery coordinator:
 * 1. If a silent refresh is not already in flight and we are not already awaiting interactive reauth,
 *    attempts a single POST /api/auth/refresh shared across all concurrent 401 callers.
 * 2. If silent refresh succeeds, returns "recovered" so interactive callers replay automatically.
 * 3. If silent refresh fails, pauses background polling, invokes onReauthRequired once to display
 *    the in-place re-auth modal, and suspends retryable interactive callers until resolveSessionReauth.
 *    Background polling requests and non-retryable requests return "aborted" immediately to avoid retry storms.
 */
export async function handleUnauthorizedResponse(
  ctx: UnauthorizedContext,
): Promise<SessionRecoveryOutcome> {
  if (!sessionRecoveryCoordinator) {
    unauthorizedHandler?.();
    return "aborted";
  }

  // Step 1: If not already awaiting interactive reauth, run/join single-flight silent refresh
  if (!awaitingReauth && sessionRefreshExecutor) {
    if (!silentRefreshPromise) {
      const executor = sessionRefreshExecutor;
      silentRefreshPromise = executor()
        .catch((): SessionRefreshExecutionResult => ({ ok: false }))
        .finally(() => {
          silentRefreshPromise = null;
        });
    }
    const refreshRes = await silentRefreshPromise;
    if (refreshRes.ok) {
      backgroundPollingPaused = false;
      sessionRecoveryCoordinator.onSilentRefreshSuccess?.(refreshRes.user);
      return "recovered";
    }
  }

  // Step 2: Silent refresh failed (or already awaiting reauth) -> pause background polling & open modal once
  backgroundPollingPaused = true;
  const pendingReauth = ensureReauthPromise();
  if (!awaitingReauth) {
    awaitingReauth = true;
    sessionRecoveryCoordinator.onReauthRequired(ctx);
  }

  // Background polling or explicitly non-retryable requests must not pile up in the retry queue
  if (ctx.background || ctx.retryable === false) {
    return "aborted";
  }

  return waitWithOptionalAbort(pendingReauth, ctx.signal);
}
