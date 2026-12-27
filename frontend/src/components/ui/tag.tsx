import React from 'react';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { useI18n } from '../../i18n';

const TAG_COLOR_CLASSES: Record<string, string> = {
  default: 'border-transparent bg-[var(--fill-secondary)] text-[var(--foreground)]',
  blue: 'border-[var(--info-border)] bg-[var(--info-bg)] text-[var(--info-text)]',
  geekblue: 'border-transparent bg-[var(--fill-secondary)] text-[var(--foreground)]',
  purple: 'border-purple-500/20 bg-purple-500/10 text-purple-700 dark:border-purple-400/25 dark:bg-purple-400/10 dark:text-purple-300',
  cyan: 'border-transparent bg-[var(--fill-secondary)] text-[var(--muted-foreground)]',
  green: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300',
  success: 'border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300',
  orange: 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:border-amber-400/25 dark:bg-amber-400/10 dark:text-amber-300',
  gold: 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:border-amber-400/25 dark:bg-amber-400/10 dark:text-amber-300',
  warning: 'border-amber-500/25 bg-amber-500/10 text-amber-700 dark:border-amber-400/25 dark:bg-amber-400/10 dark:text-amber-300',
  red: 'border-rose-500/20 bg-rose-500/10 text-rose-700 dark:border-rose-400/25 dark:bg-rose-400/10 dark:text-rose-300',
  error: 'border-rose-500/20 bg-rose-500/10 text-rose-700 dark:border-rose-400/25 dark:bg-rose-400/10 dark:text-rose-300',
  volcano: 'border-orange-500/20 bg-orange-500/10 text-orange-700 dark:border-orange-400/25 dark:bg-orange-400/10 dark:text-orange-300',
  magenta: 'border-pink-500/20 bg-pink-500/10 text-pink-700 dark:border-pink-400/25 dark:bg-pink-400/10 dark:text-pink-300',
  lime: 'border-lime-500/25 bg-lime-500/10 text-lime-700 dark:border-lime-400/25 dark:bg-lime-400/10 dark:text-lime-300',
  processing: 'border-[var(--info-border)] bg-[var(--info-bg)] text-[var(--info-text)]',
};

export interface TagProps extends React.HTMLAttributes<HTMLSpanElement> {
  color?: string;
  closable?: boolean;
  bordered?: boolean;
  onClose?: (e: React.MouseEvent<HTMLElement>) => void;
}

export const Tag = React.forwardRef<HTMLSpanElement, TagProps>(
  (
    {
      color = 'default',
      closable = false,
      bordered = true,
      onClose,
      className,
      children,
      ...props
    },
    ref
  ) => {
    const { t } = useI18n();
    const colorCls = TAG_COLOR_CLASSES[color] || TAG_COLOR_CLASSES.default;
    return (
      <span
        ref={ref}
        className={cn(
          'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] leading-[16px] font-semibold whitespace-nowrap align-middle shrink-0',
          colorCls,
          !bordered && 'border-transparent',
          className
        )}
        {...props}
      >
        {children}
        {closable && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose?.(e);
            }}
            className="inline-flex items-center justify-center opacity-60 hover:opacity-100 cursor-pointer bg-transparent border-0 p-0 text-current"
            aria-label={t('common.close')}
          >
            <X className="w-2.5 h-2.5" />
          </button>
        )}
      </span>
    );
  }
);
Tag.displayName = 'Tag';
