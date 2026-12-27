import { Toaster } from "sonner";
import { useTheme, type AppearanceTheme } from "../../theme/context";

export function resolveSonnerTheme(theme: AppearanceTheme): "light" | "dark" {
  return theme === "dark" ? "dark" : "light";
}

/**
 * Global Sonner Toaster synced with TriEduOS's 2-state theme (light / dark)
 * and 3-state density (calm / default / compact) using Looseleaf paper-slip styling.
 * Zero network requests, non-blocking mount, semantic CSS variable styling.
 */
export function SonnerToaster() {
  const { theme, density } = useTheme();
  const sonnerTheme = resolveSonnerTheme(theme);

  return (
    <Toaster
      theme={sonnerTheme}
      position="top-right"
      gap={density === "compact" ? 8 : density === "calm" ? 14 : 10}
      offset={{ top: 16, right: 16 }}
      mobileOffset={{ top: 12, left: 12, right: 12, bottom: 88 }}
      richColors
      closeButton
      toastOptions={{
        className: "k12-sonner-toast ll-paper-slip",
      }}
    />
  );
}
