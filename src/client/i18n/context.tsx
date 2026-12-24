import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Locale } from "../../shared/types";
import { en } from "./dictionaries/en";
import { zhCN } from "./dictionaries/zh-CN";
import type { TranslationDictionary } from "./types";

const STORAGE_KEY = "trieduos.locale";

const DICTIONARIES: Record<Locale, TranslationDictionary> = {
  "zh-CN": zhCN,
  en,
};

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: TranslationDictionary;
  pick: (zh: string, enText?: string | null) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function detectInitialLocale(): Locale {
  if (typeof window === "undefined") return "zh-CN";
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved === "zh-CN" || saved === "en") {
    return saved;
  }
  const browserLang = window.navigator.language.toLowerCase();
  return browserLang.startsWith("zh") ? "zh-CN" : "en";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, locale);
      document.documentElement.lang = locale;
      document.title = DICTIONARIES[locale].brand.pageTitle;
    }
  }, [locale]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale: setLocaleState,
      t: DICTIONARIES[locale],
      pick: (zh: string, enText?: string | null) =>
        locale === "zh-CN" ? zh || enText || "" : enText || zh,
    }),
    [locale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error("useI18n must be used within an I18nProvider");
  }
  return ctx;
}
