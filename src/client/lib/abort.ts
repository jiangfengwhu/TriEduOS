/**
 * Shared AbortError construction and detection helpers for frontend transport & prefetch modules.
 * Zero internal dependencies to avoid circular imports.
 */

export function createAbortError(message = "The operation was aborted"): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException(message, "AbortError");
  }
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  return (err as { name?: unknown }).name === "AbortError";
}

export function isAbortLikeError(err: unknown): boolean {
  if (isAbortError(err)) return true;
  if (!err || typeof err !== "object") return false;
  const message = (err as { message?: unknown }).message;
  return typeof message === "string" && message.toLowerCase().includes("aborted");
}
