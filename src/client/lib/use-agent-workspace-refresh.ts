import { useEffect, useRef } from "react";
import {
  AGENT_WORKSPACE_REFRESH_EVENT,
  hasRefreshDomainIntersection,
  type AgentWorkspaceRefreshDetail,
  type AgentWorkspaceRefreshDomain,
} from "./agent-store";

export interface UseAgentWorkspaceRefreshOptions {
  /** 防抖毫秒数（默认 120ms），合并短时间内连续审批触发的同域刷新 */
  debounceMs?: number;
  /** 是否启用订阅（默认 true） */
  enabled?: boolean;
}

/**
 * 统一域级刷新订阅 Hook：
 * 监听 `trieduos:agent-workspace-refresh` 事件，仅当事件 `detail.domains` 与当前视图订阅域
 * 存在交集时触发防抖回调，使已挂载业务子视图自动局部同步最新服务端数据。
 */
export function useAgentWorkspaceRefresh(
  domains: readonly AgentWorkspaceRefreshDomain[],
  onRefresh: (detail: AgentWorkspaceRefreshDetail) => void | Promise<void>,
  options?: UseAgentWorkspaceRefreshOptions,
): void {
  const enabled = options?.enabled ?? true;
  const debounceMs = options?.debounceMs ?? 120;
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const domainsKey = domains.join(",");
  const domainsRef = useRef<readonly AgentWorkspaceRefreshDomain[]>(domains);
  domainsRef.current = domains;

  useEffect(() => {
    if (!enabled || typeof window === "undefined" || domainsRef.current.length === 0) {
      return;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    let latestDetail: AgentWorkspaceRefreshDetail | null = null;

    const handleRefreshEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<AgentWorkspaceRefreshDetail>).detail;
      if (!detail || !hasRefreshDomainIntersection(detail.domains, domainsRef.current)) {
        return;
      }
      latestDetail = detail;
      if (debounceMs <= 0) {
        const snapshot = latestDetail;
        latestDetail = null;
        if (snapshot) {
          void onRefreshRef.current(snapshot);
        }
        return;
      }
      if (timer !== null) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        timer = null;
        const snapshot = latestDetail;
        latestDetail = null;
        if (snapshot) {
          void onRefreshRef.current(snapshot);
        }
      }, debounceMs);
    };

    window.addEventListener(AGENT_WORKSPACE_REFRESH_EVENT, handleRefreshEvent);
    return () => {
      window.removeEventListener(AGENT_WORKSPACE_REFRESH_EVENT, handleRefreshEvent);
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
  }, [debounceMs, domainsKey, enabled]);
}
