export interface ThemeToken {
  colorPrimary: string;
  colorText: string;
  colorTextSecondary: string;
  colorTextTertiary: string;
  colorTextDisabled: string;
  colorBgLayout: string;
  colorBgContainer: string;
  colorBgElevated: string;
  colorBorder: string;
  colorBorderSecondary: string;
  colorFillAlter: string;
  colorFillSecondary: string;
  colorFillTertiary: string;
  colorFillQuaternary: string;
  colorSuccess: string;
  colorSuccessBg: string;
  colorSuccessBorder: string;
  colorSuccessText: string;
  colorWarning: string;
  colorWarningBg: string;
  colorWarningBorder: string;
  colorWarningText: string;
  colorError: string;
  colorErrorBg: string;
  colorErrorBorder: string;
  colorErrorText: string;
  colorInfo: string;
  colorInfoBg: string;
  colorInfoBorder: string;
  colorInfoText: string;
  boxShadowTertiary: string;
  borderRadius: number;
}

const CSS_TOKEN: ThemeToken = {
  colorPrimary: 'var(--primary)',
  colorText: 'var(--foreground)',
  colorTextSecondary: 'var(--muted-foreground)',
  colorTextTertiary: 'var(--text-tertiary)',
  colorTextDisabled: 'var(--text-disabled)',
  colorBgLayout: 'var(--bg-layout)',
  colorBgContainer: 'var(--card)',
  colorBgElevated: 'var(--popover)',
  colorBorder: 'var(--border)',
  colorBorderSecondary: 'var(--border-secondary)',
  colorFillAlter: 'var(--fill-alter)',
  colorFillSecondary: 'var(--fill-secondary)',
  colorFillTertiary: 'var(--fill-tertiary)',
  colorFillQuaternary: 'var(--fill-quaternary)',
  colorSuccess: 'var(--success)',
  colorSuccessBg: 'var(--success-bg)',
  colorSuccessBorder: 'var(--success-border)',
  colorSuccessText: 'var(--success-text)',
  colorWarning: 'var(--warning)',
  colorWarningBg: 'var(--warning-bg)',
  colorWarningBorder: 'var(--warning-border)',
  colorWarningText: 'var(--warning-text)',
  colorError: 'var(--destructive)',
  colorErrorBg: 'var(--error-bg)',
  colorErrorBorder: 'var(--error-border)',
  colorErrorText: 'var(--error-text)',
  colorInfo: 'var(--info)',
  colorInfoBg: 'var(--info-bg)',
  colorInfoBorder: 'var(--info-border)',
  colorInfoText: 'var(--info-text)',
  boxShadowTertiary: '0 1px 2px 0 rgba(0, 0, 0, 0.03), 0 1px 6px -1px rgba(0, 0, 0, 0.02), 0 2px 4px 0 rgba(0, 0, 0, 0.02)',
  borderRadius: 6,
};

export function useThemeToken(): { token: ThemeToken } {
  return { token: CSS_TOKEN };
}
