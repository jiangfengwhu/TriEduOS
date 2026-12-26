import { Toaster } from "sonner";
import { useTheme, type AppearanceTheme } from "../../theme/context";

export function resolveSonnerTheme(theme: AppearanceTheme): "light" | "dark" {
  return theme === "dark" ? "dark" : "light";
}

/**
 * Global Sonner Toaster synced with TriEduOS's 2-state theme (light / dark).
 * Zero network requests, non-blocking mount, semantic CSS variable styling.
 */
export function SonnerToaster() {
  const { theme } = useTheme();
  const sonnerTheme = resolveSonnerTheme(theme);

  return (
    <Toaster
      theme={sonnerTheme}
      position="top-right"
      offset={{ top: 16, right: 16 }}
      mobileOffset={{ top: 12, left: 12, right: 12, bottom: 88 }}
      richColors
      closeButton
      toastOptions={{
        className: "k12-sonner-toast",
      }}
    />
  );
}
