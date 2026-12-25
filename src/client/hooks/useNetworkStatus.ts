import { useEffect, useState } from "react";

export interface NetworkStatusState {
  isOnline: boolean;
  justReconnected: boolean;
}

export function getInitialOnlineStatus(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.onLine !== "boolean") {
    return true;
  }
  return navigator.onLine;
}

/**
 * Subscribes to browser `online` / `offline` events and exposes current connectivity
 * along with a transient `justReconnected` flag when transitioning from offline -> online.
 */
export function useNetworkStatus(reconnectedBannerMs = 4000): NetworkStatusState {
  const [isOnline, setIsOnline] = useState<boolean>(getInitialOnlineStatus);
  const [justReconnected, setJustReconnected] = useState<boolean>(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const handleOffline = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      setIsOnline(false);
      setJustReconnected(false);
    };

    const handleOnline = () => {
      setIsOnline((wasOnline) => {
        if (!wasOnline) {
          setJustReconnected(true);
          if (reconnectTimer !== null) {
            clearTimeout(reconnectTimer);
          }
          reconnectTimer = setTimeout(() => {
            setJustReconnected(false);
            reconnectTimer = null;
          }, reconnectedBannerMs);
        }
        return true;
      });
    };

    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);

    return () => {
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
      }
    };
  }, [reconnectedBannerMs]);

  return { isOnline, justReconnected };
}
