import { useCallback, useEffect, useRef, useState } from "react";
import type { HomeSchoolThreadMessage, Locale } from "@shared/types";
import type { MessageTranslationViewState } from "@/features/messaging/MessageTimelineBubbleList";
import {
  loadAutoTranslatePreference,
  resolveDefaultTranslationTargetLocale,
  saveAutoTranslatePreference,
  shouldAutoTranslateMessage,
} from "@/lib/messaging-utils";

export interface UseAutoTranslateMessagesOptions {
  userId?: string | null;
  threadKey: string | null;
  locale: Locale;
  messages: readonly HomeSchoolThreadMessage[];
  loading?: boolean;
  isMine: (msg: HomeSchoolThreadMessage) => boolean;
  translationsByMessageId: Record<string, MessageTranslationViewState>;
  translateMessage: (
    msg: HomeSchoolThreadMessage,
    options: { silent: boolean; expectedThreadKey: string | null },
  ) => Promise<void>;
}

export interface UseAutoTranslateMessagesResult {
  autoTranslateEnabled: boolean;
  toggleAutoTranslate: () => void;
  setAutoTranslateEnabled: (enabled: boolean) => void;
  markManualVisibility: (messageId: string, visible: boolean) => void;
}

/**
 * Shared thread-level auto-translation controller for home-school messaging.
 * - Persists user preference in localStorage per userId.
 * - Deduplicates auto-translation requests across polling updates via Refs.
 * - Translates eligible incoming foreign-language messages sequentially.
 * - Guards against cross-thread writes on rapid contact switching.
 * - Respects user's manual collapse ("收起译文") state.
 */
export function useAutoTranslateMessages({
  userId,
  threadKey,
  locale,
  messages,
  loading = false,
  isMine,
  translationsByMessageId,
  translateMessage,
}: UseAutoTranslateMessagesOptions): UseAutoTranslateMessagesResult {
  const [autoTranslateEnabled, setAutoTranslateEnabledState] = useState<boolean>(() =>
    loadAutoTranslatePreference(userId),
  );

  const attemptedKeysRef = useRef<Set<string>>(new Set());
  const inFlightKeysRef = useRef<Set<string>>(new Set());
  const manuallyCollapsedIdsRef = useRef<Set<string>>(new Set());
  const activeThreadKeyRef = useRef<string | null>(threadKey);
  activeThreadKeyRef.current = threadKey;

  const translationsRef = useRef<Record<string, MessageTranslationViewState>>(
    translationsByMessageId,
  );
  translationsRef.current = translationsByMessageId;

  const isMineRef = useRef(isMine);
  isMineRef.current = isMine;

  const translateMessageRef = useRef(translateMessage);
  translateMessageRef.current = translateMessage;

  useEffect(() => {
    setAutoTranslateEnabledState(loadAutoTranslatePreference(userId));
  }, [userId]);

  useEffect(() => {
    attemptedKeysRef.current.clear();
    inFlightKeysRef.current.clear();
    manuallyCollapsedIdsRef.current.clear();
  }, [threadKey, locale]);

  const setAutoTranslateEnabled = useCallback(
    (enabled: boolean) => {
      if (enabled) {
        // Re-enabling allows retrying messages that previously failed silently,
        // while keeping manuallyCollapsedIdsRef intact.
        attemptedKeysRef.current.clear();
      }
      setAutoTranslateEnabledState(enabled);
      saveAutoTranslatePreference(userId, enabled);
    },
    [userId],
  );

  const toggleAutoTranslate = useCallback(() => {
    setAutoTranslateEnabled(!autoTranslateEnabled);
  }, [autoTranslateEnabled, setAutoTranslateEnabled]);

  const markManualVisibility = useCallback((messageId: string, visible: boolean) => {
    if (visible) {
      manuallyCollapsedIdsRef.current.delete(messageId);
    } else {
      manuallyCollapsedIdsRef.current.add(messageId);
    }
  }, []);

  useEffect(() => {
    if (!autoTranslateEnabled || !threadKey || loading || messages.length === 0) {
      return;
    }

    const expectedThreadKey = threadKey;
    const candidates = messages.filter((msg) => {
      if (!shouldAutoTranslateMessage(msg, locale, isMineRef.current(msg))) {
        return false;
      }
      if (manuallyCollapsedIdsRef.current.has(msg.id)) {
        return false;
      }
      const targetLocale = resolveDefaultTranslationTargetLocale(msg.body, locale);
      const attemptKey = `${expectedThreadKey}:${msg.id}:${targetLocale}`;
      if (attemptedKeysRef.current.has(attemptKey) || inFlightKeysRef.current.has(attemptKey)) {
        return false;
      }
      const existing = translationsRef.current[msg.id];
      if (
        existing &&
        (existing.loading ||
          (existing.translatedText.trim().length > 0 && existing.targetLocale === targetLocale))
      ) {
        return false;
      }
      return true;
    });

    if (candidates.length === 0) {
      return;
    }

    let cancelled = false;

    void (async () => {
      for (const msg of candidates) {
        if (cancelled || activeThreadKeyRef.current !== expectedThreadKey) {
          break;
        }
        if (manuallyCollapsedIdsRef.current.has(msg.id)) {
          continue;
        }
        const targetLocale = resolveDefaultTranslationTargetLocale(msg.body, locale);
        const attemptKey = `${expectedThreadKey}:${msg.id}:${targetLocale}`;
        if (attemptedKeysRef.current.has(attemptKey) || inFlightKeysRef.current.has(attemptKey)) {
          continue;
        }
        attemptedKeysRef.current.add(attemptKey);
        inFlightKeysRef.current.add(attemptKey);
        try {
          await translateMessageRef.current(msg, {
            silent: true,
            expectedThreadKey,
          });
        } catch {
          // Silent degradation on auto-translate failure; manual button remains available.
        } finally {
          inFlightKeysRef.current.delete(attemptKey);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [autoTranslateEnabled, loading, locale, messages, threadKey]);

  return {
    autoTranslateEnabled,
    toggleAutoTranslate,
    setAutoTranslateEnabled,
    markManualVisibility,
  };
}
