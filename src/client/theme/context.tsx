import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type AppearanceTheme = "light" | "dark";

const STORAGE_KEY = "trieduos.theme";

interface ThemeContextValue {
  theme: AppearanceTheme;
  setTheme: (theme: AppearanceTheme) => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function normalizeStoredTheme(raw: string | null | undefined): AppearanceTheme | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "dark") return "dark";
  if (normalized === "light" || normalized === "eyecare" || normalized === "eye-care") {
    return "light";
  }
  return null;
}

function detectInitialTheme(): AppearanceTheme {
  if (typeof window === "undefined") return "light";
  const saved = window.localStorage.getItem(STORAGE_KEY);
  const normalized = normalizeStoredTheme(saved);
  if (normalized) {
    if (saved !== normalized) {
      try {
        window.localStorage.setItem(STORAGE_KEY, normalized);
      } catch {
        // Ignore storage write errors in restricted environments
      }
    }
    return normalized;
  }
  if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) {
    return "dark";
  }
  return "light";
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<AppearanceTheme>(detectInitialTheme);

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, theme);
      document.documentElement.dataset.theme = theme;
    }
  }, [theme]);

  const value = useMemo(() => ({ theme, setTheme }), [theme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return ctx;
}
