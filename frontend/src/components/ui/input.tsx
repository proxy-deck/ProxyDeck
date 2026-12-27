import React, { useState } from 'react';
import { Eye, EyeOff, X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { useI18n } from '../../i18n';

export interface InputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size' | 'prefix'> {
  size?: 'small' | 'middle' | 'large';
  prefix?: React.ReactNode;
  suffix?: React.ReactNode;
  allowClear?: boolean;
  variant?: 'outlined' | 'borderless' | 'filled';
  onPressEnter?: React.KeyboardEventHandler<HTMLInputElement>;
}

const InputBase = React.forwardRef<HTMLInputElement, InputProps>(
  (
    {
      className,
      size = 'middle',
      prefix,
      suffix,
      allowClear = false,
      variant = 'outlined',
      value,
      onChange,
      onKeyDown,
      onPressEnter,
      style,
      disabled,
      type = 'text',
      ...props
    },
    ref
  ) => {
    const { t } = useI18n();
    const hasWrapper = Boolean(prefix || suffix || allowClear);
    const showClear = allowClear && value !== undefined && value !== null && String(value).length > 0 && !disabled;

    const handleKeyDown: React.KeyboardEventHandler<HTMLInputElement> = (e) => {
      onKeyDown?.(e);
      if (e.key === 'Enter') onPressEnter?.(e);
    };

    const handleClear = () => {
      if (!onChange) return;
      const synthetic = {
        target: { value: '' },
        currentTarget: { value: '' },
      } as React.ChangeEvent<HTMLInputElement>;
      onChange(synthetic);
    };

    const heightCls =
      size === 'small' ? 'h-[24px] text-[12px]' : size === 'large' ? 'h-[38px] text-[14px]' : 'h-[32px] text-[13px]';

    if (!hasWrapper) {
      return (
        <input
          ref={ref}
          type={type}
          value={value}
          disabled={disabled}
          onChange={onChange}
          onKeyDown={handleKeyDown}
          style={style}
          className={cn(
            'w-full rounded-md border border-[var(--border)] bg-[var(--card)] px-2.5 text-[var(--foreground)] placeholder:text-[var(--text-tertiary)] shadow-xs transition-colors focus:outline-none focus:ring-1 focus:ring-[var(--ring)] disabled:opacity-50 disabled:cursor-not-allowed',
            heightCls,
            className
          )}
          {...props}
        />
      );
    }

    return (
      <div
        className={cn(
          'inline-flex items-center gap-1.5 rounded-[6px] px-2.5 text-[var(--foreground)] transition-colors',
          variant === 'borderless'
            ? 'border border-transparent bg-transparent'
            : variant === 'filled'
            ? 'border border-transparent bg-[var(--fill-tertiary)] focus-within:ring-1 focus-within:ring-[var(--ring)]'
            : 'border border-[var(--border)] bg-[var(--card)] shadow-xs focus-within:ring-1 focus-within:ring-[var(--ring)]',
          disabled && 'opacity-50 cursor-not-allowed',
          heightCls,
          className
        )}
        style={style}
      >
        {prefix && <span className="shrink-0 flex items-center text-[var(--muted-foreground)]">{prefix}</span>}
        <input
          ref={ref}
          type={type}
          value={value}
          disabled={disabled}
          onChange={onChange}
          onKeyDown={handleKeyDown}
          className="flex-1 min-w-0 bg-transparent border-0 p-0 text-inherit placeholder:text-[var(--text-tertiary)] focus:outline-none"
          {...props}
        />
        {showClear && (
          <button
            type="button"
            tabIndex={-1}
            onClick={handleClear}
            className="shrink-0 inline-flex items-center justify-center rounded-full p-0.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)] bg-transparent border-0 cursor-pointer"
            aria-label={t('common.clear')}
          >
            <X className="w-3 h-3" />
          </button>
        )}
        {suffix && <span className="shrink-0 flex items-center text-[var(--muted-foreground)]">{suffix}</span>}
      </div>
    );
  }
);
InputBase.displayName = 'Input';

const PasswordInput = React.forwardRef<HTMLInputElement, InputProps>((props, ref) => {
  const { t } = useI18n();
  const [visible, setVisible] = useState(false);
  return (
    <InputBase
      ref={ref}
      {...props}
      type={visible ? 'text' : 'password'}
      suffix={
        <button
          type="button"
          tabIndex={-1}
          onClick={() => setVisible((v) => !v)}
          className="inline-flex items-center justify-center text-[var(--muted-foreground)] hover:text-[var(--foreground)] bg-transparent border-0 p-0 cursor-pointer"
          aria-label={visible ? t('common.hidePassword') : t('common.showPassword')}
        >
          {visible ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
        </button>
      }
    />
  );
});
PasswordInput.displayName = 'Input.Password';

export interface TextAreaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  autoSize?: boolean | { minRows?: number; maxRows?: number };
}

const TextArea = React.forwardRef<HTMLTextAreaElement, TextAreaProps>(
  ({ className, autoSize, rows, ...props }, ref) => {
    const resolvedRows = rows ?? (typeof autoSize === 'object' ? autoSize.minRows : undefined) ?? 3;
    return (
      <textarea
        ref={ref}
        rows={resolvedRows}
        className={cn(
          'w-full rounded-[6px] border border-[var(--border)] bg-[var(--card)] px-2.5 py-1.5 text-[13px] text-[var(--foreground)] placeholder:text-[var(--text-tertiary)] transition-colors focus:border-[var(--primary)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]/25 disabled:opacity-50 disabled:cursor-not-allowed',
          className
        )}
        {...props}
      />
    );
  }
);
TextArea.displayName = 'Input.TextArea';

export const Input = Object.assign(InputBase, {
  Password: PasswordInput,
  TextArea,
});

export interface InputNumberProps {
  value?: number | null;
  defaultValue?: number;
  min?: number;
  max?: number;
  step?: number;
  size?: 'small' | 'middle' | 'large';
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  style?: React.CSSProperties;
  addonAfter?: React.ReactNode;
  suffix?: React.ReactNode;
  onChange?: (value: number | null) => void;
}

export const InputNumber: React.FC<InputNumberProps> = ({
  value,
  defaultValue,
  min,
  max,
  step = 1,
  size = 'middle',
  disabled,
  placeholder,
  className,
  style,
  addonAfter,
  suffix,
  onChange,
}) => {
  const heightCls =
    size === 'small' ? 'h-[24px] text-[12px]' : size === 'large' ? 'h-[38px] text-[14px]' : 'h-[32px] text-[13px]';
  const endAdornment = addonAfter ?? suffix;
  const input = (
    <input
      type="number"
      value={value === null || value === undefined ? '' : value}
      defaultValue={value === undefined ? defaultValue : undefined}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      placeholder={placeholder}
      style={endAdornment ? undefined : style}
      onChange={(e) => {
        const raw = e.target.value;
        if (raw === '') {
          onChange?.(null);
          return;
        }
        const n = Number(raw);
        if (!Number.isNaN(n)) onChange?.(n);
      }}
      className={cn(
        'w-full rounded-[6px] border border-[var(--border)] bg-[var(--card)] px-2.5 text-[var(--foreground)] placeholder:text-[var(--text-tertiary)] tabular-nums transition-colors focus:border-[var(--primary)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]/25 disabled:opacity-50 disabled:cursor-not-allowed',
        heightCls,
        endAdornment && 'rounded-r-none border-r-0',
        className
      )}
    />
  );

  if (!endAdornment) return input;
  return (
    <div className={cn('inline-flex items-stretch', className)} style={style}>
      {input}
      <span
        className={cn(
          'inline-flex items-center px-2.5 rounded-r-[6px] border border-[var(--border)] bg-[var(--fill-alter)] text-[var(--muted-foreground)] whitespace-nowrap',
          heightCls
        )}
      >
        {endAdornment}
      </span>
    </div>
  );
};
