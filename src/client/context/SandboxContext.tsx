import { createContext, useContext, useMemo, type ReactNode } from "react";

export interface SandboxContextValue {
  isSandbox: boolean;
  onUpgradeToAuth: () => void;
}

const DEFAULT_SANDBOX_CONTEXT: SandboxContextValue = {
  isSandbox: false,
  onUpgradeToAuth: () => {},
};

const SandboxContext = createContext<SandboxContextValue>(DEFAULT_SANDBOX_CONTEXT);

export interface SandboxProviderProps {
  isSandbox: boolean;
  onUpgradeToAuth: () => void;
  children: ReactNode;
}

export function SandboxProvider({
  isSandbox,
  onUpgradeToAuth,
  children,
}: SandboxProviderProps) {
  const value = useMemo(
    () => ({ isSandbox, onUpgradeToAuth }),
    [isSandbox, onUpgradeToAuth],
  );
  return <SandboxContext.Provider value={value}>{children}</SandboxContext.Provider>;
}

export function useSandbox(): SandboxContextValue {
  return useContext(SandboxContext);
}

export function useIsSandbox(): boolean {
  return useContext(SandboxContext).isSandbox;
}
