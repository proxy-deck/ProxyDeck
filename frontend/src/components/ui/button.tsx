import React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '../../lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-[13px] font-medium transition-colors cursor-pointer select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ring)] disabled:pointer-events-none disabled:opacity-50 shrink-0',
  {
    variants: {
      variant: {
        default:
          'border border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] shadow-xs hover:bg-[var(--fill-secondary)]',
        primary:
          'border border-transparent bg-[var(--primary)] text-[var(--primary-foreground)] shadow-xs hover:opacity-90',
        dashed:
          'border border-dashed border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--fill-secondary)]',
        text: 'border border-transparent bg-transparent text-[var(--foreground)] hover:bg-[var(--fill-secondary)]',
        link: 'border border-transparent bg-transparent text-[var(--primary)] hover:opacity-80 underline-offset-4 hover:underline',
        ghost:
          'border border-transparent bg-transparent text-[var(--foreground)] hover:bg-[var(--fill-secondary)]',
        destructive:
          'border border-transparent bg-[var(--destructive)] text-white shadow-xs hover:opacity-90',
      },
      size: {
        small: 'h-[26px] px-2.5 text-[12px] rounded-md',
        middle: 'h-[32px] px-3 text-[13px]',
        large: 'h-[38px] px-4 text-[14px]',
        icon: 'h-[28px] w-[28px] p-0',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'middle',
    },
  }
);

export interface ButtonProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'type'>,
    VariantProps<typeof buttonVariants> {
  type?: 'default' | 'primary' | 'dashed' | 'text' | 'link' | 'ghost';
  htmlType?: 'button' | 'submit' | 'reset';
  danger?: boolean;
  loading?: boolean;
  icon?: React.ReactNode;
  block?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      type = 'default',
      htmlType,
      variant,
      size = 'middle',
      danger = false,
      loading = false,
      disabled = false,
      icon,
      block = false,
      children,
      ...props
    },
    ref
  ) => {
    const isNativeButtonType =
      (type as string) === 'button' ||
      (type as string) === 'submit' ||
      (type as string) === 'reset';
    const resolvedVariant = variant ?? (isNativeButtonType ? 'default' : type);
    const resolvedHtmlType =
      htmlType ?? (isNativeButtonType ? (type as 'button' | 'submit' | 'reset') : 'button');
    const isIconOnly = !children && children !== 0;

    return (
      <button
        ref={ref}
        type={resolvedHtmlType}
        disabled={disabled || loading}
        className={cn(
          buttonVariants({ variant: resolvedVariant, size }),
          isIconOnly && size === 'small' && 'w-[24px] px-0',
          isIconOnly && size === 'middle' && 'w-[32px] px-0',
          danger && resolvedVariant === 'primary' && 'bg-[var(--destructive)] text-white hover:opacity-90',
          danger && resolvedVariant !== 'primary' && 'text-[var(--destructive)] hover:text-[var(--destructive)] hover:border-[var(--destructive)] hover:bg-[var(--error-bg)]',
          danger && resolvedVariant === 'text' && 'border-transparent hover:border-transparent',
          block && 'w-full',
          className
        )}
        {...props}
      >
        {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : icon}
        {children}
      </button>
    );
  }
);
Button.displayName = 'Button';
