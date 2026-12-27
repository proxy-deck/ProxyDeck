export interface FlagFontOption {
  id: string;
  label: string;
  labelKey?: 'flagFont.system.label';
  family: string | null;
  descriptionKey:
    | 'flagFont.system.desc'
    | 'flagFont.twemoji.desc'
    | 'flagFont.noto.desc'
    | 'flagFont.openmoji.desc';
}

/** Flag emoji font options; bundled flags-only web fonts are declared in src/index.css. */
export const FLAG_FONT_OPTIONS: FlagFontOption[] = [
  {
    id: 'system',
    label: 'Follow System',
    labelKey: 'flagFont.system.label',
    family: null,
    descriptionKey: 'flagFont.system.desc',
  },
  {
    id: 'twemoji',
    label: 'Twemoji',
    family: 'PD Flags Twemoji',
    descriptionKey: 'flagFont.twemoji.desc',
  },
  {
    id: 'noto',
    label: 'Noto Color Emoji',
    family: 'PD Flags Noto',
    descriptionKey: 'flagFont.noto.desc',
  },
  {
    id: 'openmoji',
    label: 'OpenMoji',
    family: 'PD Flags OpenMoji',
    descriptionKey: 'flagFont.openmoji.desc',
  },
];

export function defaultFlagFontId(os?: string): string {
  if (os) {
    return os === 'darwin' ? 'system' : 'twemoji';
  }
  if (typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent)) {
    return 'system';
  }
  return 'twemoji';
}

export const DEFAULT_FLAG_FONT_ID = defaultFlagFontId();

export const BASE_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

export function resolveFlagFont(id?: string, os?: string): FlagFontOption {
  const fallbackId = defaultFlagFontId(os);
  return (
    FLAG_FONT_OPTIONS.find((o) => o.id === id) ||
    FLAG_FONT_OPTIONS.find((o) => o.id === fallbackId) ||
    FLAG_FONT_OPTIONS[0]
  );
}

export function flagFontFamily(id?: string, os?: string): string | null {
  const family = resolveFlagFont(id, os).family;
  return family ? `"${family}"` : null;
}

export function flagFontStack(id?: string, os?: string): string {
  const family = flagFontFamily(id, os);
  return family ? `${family}, ${BASE_FONT_STACK}` : BASE_FONT_STACK;
}
