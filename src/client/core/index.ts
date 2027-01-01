/**
 * TriEduOS Headless Core — Session, Theme, Density, Feature Flags, Sandbox, i18n, and SSE.
 * Zero legacy UI/CSS coupling.
 */
export * from "./sse";
export { ThemeProvider, useTheme, normalizeStoredTheme, normalizeStoredDensity, DENSITY_STORAGE_KEY } from "../theme/context";
export type { AppearanceTheme, VisualDensity } from "../theme/context";
export { SandboxProvider, useSandbox, useIsSandbox } from "../context/SandboxContext";
export type { SandboxContextValue, SandboxProviderProps } from "../context/SandboxContext";
export {
  I18nProvider,
  preloadI18nNamespace,
  useI18n,
  useI18nNamespace,
} from "../i18n/context";
export type { I18nNamespace, RoleI18nNamespace } from "../i18n/types";
export * from "../lib/featureFlags";
export * from "../lib/account-sync";
export * from "../lib/logout-cleanup";
export * from "../lib/url-routing";
