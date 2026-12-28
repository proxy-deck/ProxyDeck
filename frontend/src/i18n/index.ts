import { useCallback, useEffect, useState } from 'react';
import { useConfigStore } from '../stores/useConfigStore';
import {
  SUPPORTED_LOCALES,
  NATIVE_LOCALE_NAMES,
  type LanguageSetting,
  type SupportedLocale,
  type TranslationParams,
} from './types';
import { zhCN, type TranslationDict, type TranslationKey } from './locales/zh-CN';

export { SUPPORTED_LOCALES, NATIVE_LOCALE_NAMES };
export type { LanguageSetting, SupportedLocale, TranslationParams, TranslationKey, TranslationDict };

const LOCALE_CACHE: Partial<Record<SupportedLocale, TranslationDict>> = {
  'zh-CN': zhCN,
};

const LOCALE_LOADERS: Record<Exclude<SupportedLocale, 'zh-CN'>, () => Promise<TranslationDict>> = {
  en: () => import('./locales/en').then((m) => m.en),
  ja: () => import('./locales/ja').then((m) => m.ja),
  ko: () => import('./locales/ko').then((m) => m.ko),
  fr: () => import('./locales/fr').then((m) => m.fr),
  ru: () => import('./locales/ru').then((m) => m.ru),
};

const pendingLoads = new Map<SupportedLocale, Promise<TranslationDict>>();
const localeListeners = new Set<() => void>();

function ensureLocaleLoaded(locale: SupportedLocale): Promise<TranslationDict> {
  const cached = LOCALE_CACHE[locale];
  if (cached) return Promise.resolve(cached);
  const existing = pendingLoads.get(locale);
  if (existing) return existing;
  const loader = LOCALE_LOADERS[locale as Exclude<SupportedLocale, 'zh-CN'>];
  if (!loader) return Promise.resolve(zhCN);
  const promise = loader()
    .then((dict) => {
      LOCALE_CACHE[locale] = dict;
      pendingLoads.delete(locale);
      localeListeners.forEach((cb) => cb());
      return dict;
    })
    .catch((err) => {
      pendingLoads.delete(locale);
      console.error('Failed to load locale:', locale, err);
      return zhCN;
    });
  pendingLoads.set(locale, promise);
  return promise;
}

function matchLocaleTag(tag?: string): SupportedLocale | null {
  if (!tag) return null;
  const normalized = tag.trim().toLowerCase();
  if (!normalized) return null;
  const primary = normalized.split(/[-_]/)[0];
  switch (primary) {
    case 'zh':
      return 'zh-CN';
    case 'en':
      return 'en';
    case 'ja':
      return 'ja';
    case 'ko':
      return 'ko';
    case 'fr':
      return 'fr';
    case 'ru':
      return 'ru';
    default:
      return null;
  }
}

export function detectSystemLocale(): SupportedLocale {
  if (typeof navigator !== 'undefined') {
    if (Array.isArray(navigator.languages)) {
      for (const lang of navigator.languages) {
        const matched = matchLocaleTag(lang);
        if (matched) return matched;
      }
    }
    const single = matchLocaleTag(navigator.language);
    if (single) return single;
  }
  return 'en';
}

export function resolveLocale(setting?: string): SupportedLocale {
  if (setting && (SUPPORTED_LOCALES as readonly string[]).includes(setting)) {
    return setting as SupportedLocale;
  }
  return detectSystemLocale();
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (match, key) => {
    const val = params[key];
    return val === undefined ? match : String(val);
  });
}

export function translate(
  locale: SupportedLocale,
  key: TranslationKey,
  params?: TranslationParams
): string {
  const dict = LOCALE_CACHE[locale];
  if (!dict && locale !== 'zh-CN') {
    void ensureLocaleLoaded(locale);
  }
  const raw = dict?.[key] ?? LOCALE_CACHE.en?.[key] ?? zhCN[key] ?? key;
  return interpolate(raw, params);
}

/** Non-React translation helper reading the current language setting from the store. */
export function t(key: TranslationKey, params?: TranslationParams): string {
  const setting = useConfigStore.getState().settings.language;
  const locale = resolveLocale(setting);
  return translate(locale, key, params);
}

export type TFunction = (key: TranslationKey, params?: TranslationParams) => string;

/** React hook subscribing to the configured language and returning a memoized translator. */
export function useI18n(): {
  language: LanguageSetting;
  locale: SupportedLocale;
  t: TFunction;
} {
  const rawLang = useConfigStore((s) => s.settings.language);
  const language: LanguageSetting =
    rawLang && (SUPPORTED_LOCALES as readonly string[]).includes(rawLang)
      ? (rawLang as SupportedLocale)
      : 'system';
  const locale = resolveLocale(language);
  const [loadedVersion, setLoadedVersion] = useState(0);

  useEffect(() => {
    if (LOCALE_CACHE[locale]) return;
    let cancelled = false;
    const listener = () => {
      if (!cancelled) setLoadedVersion((v) => v + 1);
    };
    localeListeners.add(listener);
    void ensureLocaleLoaded(locale);
    return () => {
      cancelled = true;
      localeListeners.delete(listener);
    };
  }, [locale]);

  const boundT = useCallback<TFunction>(
    (key, params) => translate(locale, key, params),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, loadedVersion]
  );
  return { language, locale, t: boundT };
}
