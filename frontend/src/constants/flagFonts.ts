export interface FlagFontOption {
  id: string;
  label: string;
  family: string;
  description: string;
}

/** Bundled flags-only web fonts declared in src/index.css. */
export const FLAG_FONT_OPTIONS: FlagFontOption[] = [
  {
    id: 'twemoji',
    label: 'Twemoji',
    family: 'PD Flags Twemoji',
    description: 'Twitter 风格，圆润扁平',
  },
  {
    id: 'noto',
    label: 'Noto Color Emoji',
    family: 'PD Flags Noto',
    description: 'Google 风格，波浪旗面',
  },
  {
    id: 'openmoji',
    label: 'OpenMoji',
    family: 'PD Flags OpenMoji',
    description: '几何描边风格，配色鲜亮',
  },
];

export const DEFAULT_FLAG_FONT_ID = 'twemoji';

export const BASE_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

export function resolveFlagFont(id?: string): FlagFontOption {
  return FLAG_FONT_OPTIONS.find((o) => o.id === id) || FLAG_FONT_OPTIONS[0];
}

export function flagFontFamily(id?: string): string {
  return `"${resolveFlagFont(id).family}"`;
}

export function flagFontStack(id?: string): string {
  return `${flagFontFamily(id)}, ${BASE_FONT_STACK}`;
}
