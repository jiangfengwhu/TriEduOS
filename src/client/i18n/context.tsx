import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Locale } from "../../shared/types";
import { zhCN } from "./dictionaries/zh-CN";
import type { TranslationDictionary } from "./types";

const STORAGE_KEY = "trieduos.locale";

const dictionaryCache: Partial<Record<Locale, TranslationDictionary>> = {
  "zh-CN": zhCN,
};

async function loadLocaleDictionary(locale: Locale): Promise<TranslationDictionary> {
  const cached = dictionaryCache[locale];
  if (cached) return cached;

  if (locale === "en") {
    const mod = await import("./dictionaries/en");
    dictionaryCache.en = mod.en;
    return mod.en;
  }

  return zhCN;
}

export function pickLocalizedText(
  locale: Locale,
  zh?: string | null,
  enText?: string | null,
): string {
  return locale === "zh-CN" ? zh || enText || "" : enText || zh || "";
}

interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: TranslationDictionary;
  pick: (zh?: string | null, enText?: string | null) => string;
}

const DEFAULT_I18N_VALUE: I18nContextValue = {
  locale: "zh-CN",
  setLocale: () => {},
  t: zhCN,
  pick: (zh?: string | null, enText?: string | null) =>
    pickLocalizedText("zh-CN", zh, enText),
};

const I18nContext = createContext<I18nContextValue>(DEFAULT_I18N_VALUE);

function detectInitialLocale(): Locale {
  if (typeof window === "undefined") return "zh-CN";
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved === "zh-CN" || saved === "en") {
    return saved;
  }
  const browserLang = window.navigator.language.toLowerCase();
  return browserLang.startsWith("zh") ? "zh-CN" : "en";
}

export function I18nProvider({
  children,
  initialLocale,
  initialDictionary,
}: {
  children: ReactNode;
  initialLocale?: Locale;
  initialDictionary?: TranslationDictionary;
}) {
  const [locale, setLocaleState] = useState<Locale>(() => initialLocale ?? detectInitialLocale());
  const [dictionary, setDictionary] = useState<TranslationDictionary>(() => {
    if (initialDictionary) return initialDictionary;
    return dictionaryCache[initialLocale ?? detectInitialLocale()] ?? zhCN;
  });

  useEffect(() => {
    let active = true;
    const cached = dictionaryCache[locale];
    if (cached) {
      setDictionary(cached);
    } else if (initialDictionary && locale === initialLocale) {
      setDictionary(initialDictionary);
    } else {
      void loadLocaleDictionary(locale).then((loaded) => {
        if (active) {
          setDictionary(loaded);
        }
      });
    }
    return () => {
      active = false;
    };
  }, [locale, initialDictionary, initialLocale]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, locale);
      document.documentElement.lang = locale;
      document.title = dictionary.brand.pageTitle;
    }
  }, [locale, dictionary]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale: setLocaleState,
      t: dictionary,
      pick: (zh?: string | null, enText?: string | null) =>
        pickLocalizedText(locale, zh, enText),
    }),
    [locale, dictionary],
  );

  return <I18nContext value={value}>{children}</I18nContext>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
