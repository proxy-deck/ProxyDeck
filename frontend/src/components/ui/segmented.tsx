import React from 'react';
import { cn } from '../../lib/utils';

export interface SegmentedOption<T extends string | number = string> {
  label: React.ReactNode;
  value: T;
  disabled?: boolean;
}

export interface SegmentedProps<T extends string | number = string> {
  options: (T | SegmentedOption<T>)[];
  value: T;
  onChange?: (value: T) => void;
  size?: 'small' | 'middle' | 'large';
  block?: boolean;
  className?: string;
}

export function Segmented<T extends string | number = string>({
  options,
  value,
  onChange,
  size = 'middle',
  block = false,
  className,
}: SegmentedProps<T>) {
  return (
    <div
      className={cn(
        'inline-flex items-center rounded-[6px] bg-[var(--fill-secondary)] p-0.5 gap-0.5',
        block && 'flex w-full',
        className
      )}
    >
      {options.map((opt) => {
        const normalized: SegmentedOption<T> =
          typeof opt === 'object' && opt !== null && 'value' in opt
            ? opt
            : { label: String(opt), value: opt as T };
        const active = normalized.value === value;
        return (
          <button
            key={String(normalized.value)}
            type="button"
            disabled={normalized.disabled}
            onClick={() => onChange?.(normalized.value)}
            className={cn(
              'inline-flex items-center justify-center rounded-[5px] font-medium transition-all cursor-pointer select-none whitespace-nowrap border-0 disabled:opacity-50 disabled:cursor-not-allowed',
              block && 'flex-1',
              size === 'small'
                ? 'h-[22px] px-2 text-[12px]'
                : size === 'large'
                ? 'h-[32px] px-3.5 text-[14px]'
                : 'h-[26px] px-2.5 text-[13px]',
              active
                ? 'bg-[var(--card)] text-[var(--foreground)] shadow-xs'
                : 'bg-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
            )}
          >
            {normalized.label}
          </button>
        );
      })}
    </div>
  );
}
