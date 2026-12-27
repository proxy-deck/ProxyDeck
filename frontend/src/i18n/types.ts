export type SupportedLocale = 'zh-CN' | 'en' | 'ja' | 'ko' | 'fr' | 'ru';

export type LanguageSetting = 'system' | SupportedLocale;

export const SUPPORTED_LOCALES: readonly SupportedLocale[] = [
  'zh-CN',
  'en',
  'ja',
  'ko',
  'fr',
  'ru',
] as const;

export const NATIVE_LOCALE_NAMES: Record<SupportedLocale, string> = {
  'zh-CN': '简体中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  fr: 'Français',
  ru: 'Русский',
};

export type TranslationParams = Record<string, string | number | undefined>;
