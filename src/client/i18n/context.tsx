import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { Locale } from "../../shared/types";
import { zhCN } from "./dictionaries/zh-CN";
import type { TranslationDictionary } from "./types";

const STORAGE_KEY = "trieduos.locale";

const dictionaryCache: Partial<Record<Locale, TranslationDictionary>> = {
  "zh-CN": zhCN,
};

let activeLocale: Locale = detectInitialLocale();
let activeDictionary: TranslationDictionary = dictionaryCache[activeLocale] ?? zhCN;

export function getCurrentLocale(): Locale {
  return activeLocale;
}

export function getCurrentDictionary(): TranslationDictionary {
  if (activeLocale === "zh-CN") {
    return zhCN;
  }
  return dictionaryCache[activeLocale] ?? activeDictionary ?? zhCN;
}

export function setActiveI18nState(
  locale: Locale,
  dictionary?: TranslationDictionary | null,
): void {
  activeLocale = locale;
  if (dictionary === null && locale !== "zh-CN") {
    delete dictionaryCache[locale];
    activeDictionary = zhCN;
    return;
  }
  if (dictionary) {
    dictionaryCache[locale] = dictionary;
    activeDictionary = dictionary;
    return;
  }
  activeDictionary = dictionaryCache[locale] ?? zhCN;
}

async function loadLocaleDictionary(locale: Locale): Promise<TranslationDictionary> {
  const cached = dictionaryCache[locale];
  if (cached) return cached;

  if (locale === "en") {
    const mod = await import("./dictionaries/en");
    dictionaryCache.en = mod.en;
    if (activeLocale === "en") {
      activeDictionary = mod.en;
    }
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

export function detectInitialLocale(): Locale {
  if (typeof window === "undefined") return "zh-CN";
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved === "zh-CN" || saved === "en") {
    return saved;
  }
  return "zh-CN";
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
  const [locale, setLocaleState] = useState<Locale>(() => {
    const resolvedLocale = initialLocale ?? detectInitialLocale();
    activeLocale = resolvedLocale;
    return resolvedLocale;
  });
  const [dictionary, setDictionary] = useState<TranslationDictionary>(() => {
    const resolvedLocale = initialLocale ?? detectInitialLocale();
    if (initialDictionary) {
      dictionaryCache[resolvedLocale] = initialDictionary;
      activeDictionary = initialDictionary;
      return initialDictionary;
    }
    const resolvedDictionary = dictionaryCache[resolvedLocale] ?? zhCN;
    activeDictionary = resolvedDictionary;
    return resolvedDictionary;
  });

  const setLocale = useCallback((nextLocale: Locale) => {
    activeLocale = nextLocale;
    activeDictionary = dictionaryCache[nextLocale] ?? zhCN;
    setLocaleState(nextLocale);
  }, []);

  useEffect(() => {
    let active = true;
    activeLocale = locale;
    const cached = dictionaryCache[locale];
    if (cached) {
      activeDictionary = cached;
      setDictionary(cached);
    } else if (initialDictionary && locale === initialLocale) {
      dictionaryCache[locale] = initialDictionary;
      activeDictionary = initialDictionary;
      setDictionary(initialDictionary);
    } else {
      activeDictionary = zhCN;
      void loadLocaleDictionary(locale).then((loaded) => {
        if (active) {
          activeDictionary = loaded;
          setDictionary(loaded);
        }
      });
    }
    return () => {
      active = false;
    };
  }, [locale, initialDictionary, initialLocale]);

  useEffect(() => {
    activeLocale = locale;
    activeDictionary = dictionary;
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, locale);
      document.documentElement.lang = locale;
      document.title = dictionary.brand.pageTitle;
    }
  }, [locale, dictionary]);

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      setLocale,
      t: dictionary,
      pick: (zh?: string | null, enText?: string | null) =>
        pickLocalizedText(locale, zh, enText),
    }),
    [locale, setLocale, dictionary],
  );

  return <I18nContext value={value}>{children}</I18nContext>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
