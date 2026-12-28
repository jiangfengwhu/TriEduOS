import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type AppearanceTheme = "light" | "dark";
export type VisualDensity = "calm" | "default" | "compact";

const STORAGE_KEY = "trieduos.theme";
export const DENSITY_STORAGE_KEY = "trieduos.density";

interface ThemeContextValue {
  theme: AppearanceTheme;
  setTheme: (theme: AppearanceTheme) => void;
  density: VisualDensity;
  setDensity: (density: VisualDensity) => void;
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

export function normalizeStoredDensity(raw: string | null | undefined): VisualDensity {
  if (!raw) return "default";
  const normalized = raw.trim().toLowerCase();
  if (normalized === "calm" || normalized === "compact") {
    return normalized;
  }
  return "default";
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

function detectInitialDensity(): VisualDensity {
  if (typeof window === "undefined") return "default";
  try {
    return normalizeStoredDensity(window.localStorage.getItem(DENSITY_STORAGE_KEY));
  } catch {
    return "default";
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<AppearanceTheme>(detectInitialTheme);
  const [density, setDensity] = useState<VisualDensity>(detectInitialDensity);

  useEffect(() => {
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(STORAGE_KEY, theme);
      } catch {
        // Ignore storage write errors in restricted environments
      }
      document.documentElement.dataset.theme = theme;
      document.documentElement.classList.toggle("dark", theme === "dark");
    }
  }, [theme]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(DENSITY_STORAGE_KEY, density);
      } catch {
        // Ignore storage write errors in restricted environments
      }
      if (density === "default") {
        delete document.documentElement.dataset.density;
      } else {
        document.documentElement.dataset.density = density;
      }
    }
  }, [density]);

  const value = useMemo(() => ({ theme, setTheme, density, setDensity }), [theme, density]);

  return <ThemeContext value={value}>{children}</ThemeContext>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return ctx;
}

export function useOptionalTheme(): ThemeContextValue | null {
  return useContext(ThemeContext);
}
