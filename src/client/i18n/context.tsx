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
import type {
  I18nNamespace,
  LazyI18nNamespace,
  NamespaceDictionary,
  TranslationDictionary,
} from "./types";

const STORAGE_KEY = "trieduos.locale";
const CJK_RE = /[\u3400-\u9fff]/;

const dictionaryCache: Partial<Record<Locale, TranslationDictionary>> = {
  "zh-CN": zhCN,
};

const namespaceCache: Record<LazyI18nNamespace, Partial<Record<Locale, NamespaceDictionary>>> = {
  auth: {},
  teacher: {},
  student: {},
  parent: {},
};

const namespaceInflight = new Map<string, Promise<NamespaceDictionary>>();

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

export function isLazyI18nNamespace(namespace: I18nNamespace): namespace is LazyI18nNamespace {
  return (
    namespace === "auth" ||
    namespace === "teacher" ||
    namespace === "student" ||
    namespace === "parent"
  );
}

export function getLoadedNamespaceDictionary(
  namespace: LazyI18nNamespace,
  locale: Locale = activeLocale,
): NamespaceDictionary | null {
  return namespaceCache[namespace][locale] ?? null;
}

export function setActiveNamespaceDictionary(
  namespace: LazyI18nNamespace,
  locale: Locale,
  dictionary: NamespaceDictionary | null,
): void {
  if (dictionary === null) {
    delete namespaceCache[namespace][locale];
    return;
  }
  namespaceCache[namespace][locale] = dictionary;
}

export function interpolateI18nText(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    const val = params[key];
    return val === undefined ? match : String(val);
  });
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

async function loadNamespaceDictionary(
  namespace: LazyI18nNamespace,
  locale: Locale,
): Promise<NamespaceDictionary> {
  const cached = namespaceCache[namespace][locale];
  if (cached) return cached;

  const inflightKey = `${namespace}:${locale}`;
  const existing = namespaceInflight.get(inflightKey);
  if (existing) return existing;

  const promise = (async () => {
    let loaded: NamespaceDictionary;
    if (namespace === "auth") {
      loaded =
        locale === "en"
          ? (await import("./namespaces/auth/en")).authEn
          : (await import("./namespaces/auth/zh-CN")).authZhCN;
    } else if (namespace === "teacher") {
      loaded =
        locale === "en"
          ? (await import("./namespaces/teacher/en")).teacherEn
          : (await import("./namespaces/teacher/zh-CN")).teacherZhCN;
    } else if (namespace === "student") {
      loaded =
        locale === "en"
          ? (await import("./namespaces/student/en")).studentEn
          : (await import("./namespaces/student/zh-CN")).studentZhCN;
    } else {
      loaded =
        locale === "en"
          ? (await import("./namespaces/parent/en")).parentEn
          : (await import("./namespaces/parent/zh-CN")).parentZhCN;
    }
    namespaceCache[namespace][locale] = loaded;
    return loaded;
  })().finally(() => {
    namespaceInflight.delete(inflightKey);
  });

  namespaceInflight.set(inflightKey, promise);
  return promise;
}

export async function preloadI18nNamespace(
  namespace: I18nNamespace,
  locale: Locale = activeLocale,
): Promise<void> {
  if (isLazyI18nNamespace(namespace)) {
    await loadNamespaceDictionary(namespace, locale);
    return;
  }
  await loadLocaleDictionary(locale);
}

export function pickLocalizedText(
  locale: Locale,
  zh?: string | null,
  enText?: string | null,
): string {
  return locale === "zh-CN" ? zh || enText || "" : enText || zh || "";
}

export interface I18nContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: TranslationDictionary;
  pick: (zh?: string | null, enText?: string | null) => string;
}

export interface I18nNamespaceValue extends I18nContextValue {
  namespace: I18nNamespace;
  ready: boolean;
  messages: NamespaceDictionary;
  tn: (key: string, fallback?: string, params?: Record<string, string | number>) => string;
}

const DEFAULT_I18N_VALUE: I18nContextValue = {
  locale: "zh-CN",
  setLocale: () => {},
  t: zhCN,
  pick: (zh?: string | null, enText?: string | null) =>
    pickLocalizedText("zh-CN", zh, enText),
};

const EMPTY_NAMESPACE_DICT: NamespaceDictionary = {};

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

export function useI18nNamespace(namespace: I18nNamespace): I18nNamespaceValue {
  const base = useI18n();
  const isLazy = isLazyI18nNamespace(namespace);
  const cached = isLazy ? (namespaceCache[namespace][base.locale] ?? null) : null;

  const [loadedState, setLoadedState] = useState<{
    namespace: I18nNamespace;
    locale: Locale;
    messages: NamespaceDictionary | null;
  }>(() => ({
    namespace,
    locale: base.locale,
    messages: cached,
  }));

  useEffect(() => {
    if (!isLazy || base.locale === "zh-CN") return;
    const hit = namespaceCache[namespace][base.locale];
    if (hit) {
      setLoadedState((prev) =>
        prev.namespace === namespace && prev.locale === base.locale && prev.messages === hit
          ? prev
          : { namespace, locale: base.locale, messages: hit },
      );
      return;
    }
    let active = true;
    void loadNamespaceDictionary(namespace, base.locale).then((loaded) => {
      if (active) {
        setLoadedState({ namespace, locale: base.locale, messages: loaded });
      }
    });
    return () => {
      active = false;
    };
  }, [isLazy, namespace, base.locale]);

  const activeMessages = useMemo<NamespaceDictionary>(() => {
    if (!isLazy) return EMPTY_NAMESPACE_DICT;
    if (cached) return cached;
    if (
      loadedState.namespace === namespace &&
      loadedState.locale === base.locale &&
      loadedState.messages
    ) {
      return loadedState.messages;
    }
    return EMPTY_NAMESPACE_DICT;
  }, [isLazy, cached, loadedState, namespace, base.locale]);

  const ready = useMemo(() => {
    if (base.locale === "zh-CN") return true;
    if (!isLazy) {
      return Boolean(dictionaryCache[base.locale]);
    }
    return activeMessages !== EMPTY_NAMESPACE_DICT;
  }, [isLazy, base.locale, activeMessages]);

  const tn = useCallback(
    (key: string, fallback?: string, params?: Record<string, string | number>): string => {
      const hit = activeMessages[key];
      if (hit !== undefined) {
        return interpolateI18nText(hit, params);
      }
      if (base.locale === "zh-CN") {
        return interpolateI18nText(fallback ?? key, params);
      }
      if (fallback && !CJK_RE.test(fallback)) {
        return interpolateI18nText(fallback, params);
      }
      return "\u00A0";
    },
    [activeMessages, base.locale],
  );

  return useMemo<I18nNamespaceValue>(
    () => ({
      ...base,
      namespace,
      ready,
      messages: activeMessages,
      tn,
    }),
    [base, namespace, ready, activeMessages, tn],
  );
}
