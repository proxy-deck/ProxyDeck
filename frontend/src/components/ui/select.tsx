import React, { useMemo, useState } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { Check, ChevronDown, Loader2, Search } from 'lucide-react';
import { cn } from '../../lib/utils';
import { useI18n } from '../../i18n';

export interface SelectOption {
  value?: string | number;
  label: React.ReactNode;
  disabled?: boolean;
  title?: string;
  options?: SelectOption[];
}

export interface SelectProps {
  value?: string | number;
  defaultValue?: string | number;
  options?: SelectOption[];
  placeholder?: string;
  size?: 'small' | 'middle' | 'large';
  showSearch?: boolean;
  disabled?: boolean;
  loading?: boolean;
  allowClear?: boolean;
  defaultOpen?: boolean;
  autoFocus?: boolean;
  suffixIcon?: React.ReactNode;
  className?: string;
  style?: React.CSSProperties;
  popupMatchSelectWidth?: boolean | number;
  onChange?: (value: any) => void;
  onOpenChange?: (open: boolean) => void;
}

export const Select: React.FC<SelectProps> = ({
  value,
  defaultValue,
  options = [],
  placeholder,
  size = 'middle',
  showSearch = false,
  disabled = false,
  loading = false,
  defaultOpen = false,
  suffixIcon,
  className,
  style,
  onChange,
  onOpenChange,
}) => {
  const { t } = useI18n();
  const resolvedPlaceholder = placeholder ?? t('common.selectPlaceholder');
  const [internalVal, setInternalVal] = useState<string | number | undefined>(defaultValue);
  const [open, setOpen] = useState(defaultOpen);
  const [query, setQuery] = useState('');

  const selectedVal = value !== undefined ? value : internalVal;

  const flatOptions = useMemo(() => {
    const list: SelectOption[] = [];
    for (const o of options) {
      if (o.options && Array.isArray(o.options)) {
        list.push(...o.options);
      } else {
        list.push(o);
      }
    }
    return list;
  }, [options]);

  const selectedOpt = useMemo(
    () => flatOptions.find((o) => o.value === selectedVal),
    [flatOptions, selectedVal]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    const matchOpt = (o: SelectOption) => {
      const text = typeof o.label === 'string' || typeof o.label === 'number' ? String(o.label) : String(o.value ?? '');
      return text.toLowerCase().includes(q) || String(o.value ?? '').toLowerCase().includes(q);
    };
    const result: SelectOption[] = [];
    for (const o of options) {
      if (o.options && Array.isArray(o.options)) {
        const sub = o.options.filter(matchOpt);
        if (sub.length > 0) result.push({ ...o, options: sub });
      } else if (matchOpt(o)) {
        result.push(o);
      }
    }
    return result;
  }, [options, query]);

  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery('');
    onOpenChange?.(next);
  };

  const handleSelect = (opt: SelectOption) => {
    if (opt.disabled) return;
    if (value === undefined) setInternalVal(opt.value);
    onChange?.(opt.value);
    handleOpenChange(false);
  };

  const heightCls =
    size === 'small' ? 'h-[24px] px-[7px] text-[12px] rounded-[5px]' : size === 'large' ? 'h-[38px] px-3 text-[14px]' : 'h-[32px] px-2.5 text-[13px]';

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <PopoverPrimitive.Trigger asChild disabled={disabled}>
        <button
          type="button"
          disabled={disabled}
          style={style}
          className={cn(
            'inline-flex items-center justify-between gap-1.5 rounded-md border border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] text-left shadow-xs transition-colors cursor-pointer hover:bg-[var(--fill-secondary)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ring)] disabled:opacity-50 disabled:cursor-not-allowed min-w-0',
            heightCls,
            className
          )}
        >
          <span className={cn('truncate min-w-0 flex-1', !selectedOpt && !selectedVal && 'text-[var(--text-tertiary)]')}>
            {selectedOpt ? selectedOpt.label : selectedVal !== undefined && selectedVal !== '' ? String(selectedVal) : resolvedPlaceholder}
          </span>
          {loading ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 opacity-60" />
          ) : suffixIcon !== undefined ? (
            <span className="shrink-0 flex items-center">{suffixIcon}</span>
          ) : (
            <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-45" />
          )}
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          align="start"
          sideOffset={4}
          className="z-[1150] min-w-[var(--radix-popover-trigger-width)] max-w-[360px] rounded-[8px] border border-[var(--border-secondary)] bg-[var(--popover)] p-1 text-[var(--foreground)] shadow-lg"
        >
          {showSearch && (
            <div className="flex items-center gap-1.5 px-2 py-1.5 mb-1 border-b border-[var(--border-secondary)]">
              <Search className="w-3.5 h-3.5 opacity-45 shrink-0" />
              <input
                autoFocus
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('common.search')}
                className="flex-1 min-w-0 bg-transparent border-0 p-0 text-[12px] text-[var(--foreground)] placeholder:text-[var(--text-tertiary)] focus:outline-none"
              />
            </div>
          )}
          <div className="max-h-[260px] overflow-y-auto flex flex-col gap-0.5">
            {filtered.length === 0 ? (
              <div className="py-4 text-center text-[12px] text-[var(--muted-foreground)]">{t('common.noMatches')}</div>
            ) : (
              filtered.map((opt, idx) => {
                if (opt.options && Array.isArray(opt.options)) {
                  return (
                    <div key={`grp-${idx}`} className="py-1">
                      <div className="px-2 py-1 text-[11px] font-medium text-[var(--muted-foreground)]">
                        {opt.label}
                      </div>
                      {opt.options.map((child) => {
                        const active = child.value === selectedVal;
                        return (
                          <button
                            key={String(child.value)}
                            type="button"
                            disabled={child.disabled}
                            onClick={() => handleSelect(child)}
                            className={cn(
                              'w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-[5px] text-left text-[12px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--fill-secondary)] disabled:opacity-45 disabled:cursor-not-allowed',
                              active && 'bg-[var(--info-bg)] text-[var(--info-text)] font-medium'
                            )}
                          >
                            <span className="truncate min-w-0">{child.label}</span>
                            {active && <Check className="w-3.5 h-3.5 shrink-0 text-[var(--primary)]" />}
                          </button>
                        );
                      })}
                    </div>
                  );
                }
                const active = opt.value === selectedVal;
                return (
                  <button
                    key={String(opt.value)}
                    type="button"
                    disabled={opt.disabled}
                    onClick={() => handleSelect(opt)}
                    className={cn(
                      'w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-[5px] text-left text-[12px] border-0 bg-transparent cursor-pointer transition-colors hover:bg-[var(--fill-secondary)] disabled:opacity-45 disabled:cursor-not-allowed',
                      active && 'bg-[var(--info-bg)] text-[var(--info-text)] font-medium'
                    )}
                  >
                    <span className="truncate min-w-0">{opt.label}</span>
                    {active && <Check className="w-3.5 h-3.5 shrink-0 text-[var(--primary)]" />}
                  </button>
                );
              })
            )}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
};
