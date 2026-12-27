import { useCallback } from 'react';
import { useConfigStore } from '../stores/useConfigStore';
import {
  SUPPORTED_LOCALES,
  NATIVE_LOCALE_NAMES,
  type LanguageSetting,
  type SupportedLocale,
  type TranslationParams,
} from './types';
import { zhCN, type TranslationDict, type TranslationKey } from './locales/zh-CN';
import { en } from './locales/en';
import { ja } from './locales/ja';
import { ko } from './locales/ko';
import { fr } from './locales/fr';
import { ru } from './locales/ru';

export { SUPPORTED_LOCALES, NATIVE_LOCALE_NAMES };
export type { LanguageSetting, SupportedLocale, TranslationParams, TranslationKey, TranslationDict };

const LOCALE_DICTS: Record<SupportedLocale, TranslationDict> = {
  'zh-CN': zhCN,
  en,
  ja,
  ko,
  fr,
  ru,
};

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
  const dict = LOCALE_DICTS[locale];
  const raw = dict?.[key] ?? en[key] ?? zhCN[key] ?? key;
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
  const boundT = useCallback<TFunction>(
    (key, params) => translate(locale, key, params),
    [locale]
  );
  return { language, locale, t: boundT };
}
