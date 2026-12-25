import { Toaster } from "sonner";
import { useTheme, type AppearanceTheme } from "../../theme/context";

export function resolveSonnerTheme(theme: AppearanceTheme): "light" | "dark" {
  return theme === "dark" ? "dark" : "light";
}

/**
 * Global Sonner Toaster synced with TriEduOS's 3-state theme (light / eyecare / dark).
 * Zero network requests, non-blocking mount, semantic CSS variable styling.
 */
export function SonnerToaster() {
  const { theme } = useTheme();
  const sonnerTheme = resolveSonnerTheme(theme);

  return (
    <Toaster
      theme={sonnerTheme}
      position="top-right"
      richColors
      closeButton
      toastOptions={{
        className: "k12-sonner-toast",
      }}
    />
  );
}
