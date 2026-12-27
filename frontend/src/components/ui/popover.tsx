import React, { useState } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { AlertCircle } from 'lucide-react';
import { Button } from './button';
import { cn } from '../../lib/utils';
import { useI18n } from '../../i18n';

export interface PopoverProps extends Omit<React.HTMLAttributes<HTMLElement>, 'content'> {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  content: React.ReactNode;
  children: React.ReactNode;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  className?: string;
}

export const Popover = React.forwardRef<HTMLElement, PopoverProps>(
  (
    {
      open,
      onOpenChange,
      content,
      children,
      side = 'bottom',
      align = 'end',
      sideOffset = 6,
      className,
      ...triggerProps
    },
    ref
  ) => (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <PopoverPrimitive.Trigger
        asChild
        ref={ref as React.Ref<HTMLButtonElement>}
        {...(triggerProps as React.ButtonHTMLAttributes<HTMLButtonElement>)}
      >
        {React.isValidElement(children) ? children : <span>{children}</span>}
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side={side}
          align={align}
          sideOffset={sideOffset}
          className={cn(
            'z-[1150] rounded-[10px] border border-[var(--border-secondary)] bg-[var(--popover)] p-3 text-[var(--foreground)] shadow-xl outline-none',
            className
          )}
        >
          {content}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  )
);
Popover.displayName = 'Popover';

export interface PopconfirmProps extends Omit<React.HTMLAttributes<HTMLElement>, 'title'> {
  title: React.ReactNode;
  description?: React.ReactNode;
  okText?: string;
  cancelText?: string;
  okButtonProps?: { danger?: boolean };
  onConfirm?: () => void | Promise<unknown>;
  onCancel?: () => void;
  disabled?: boolean;
  children: React.ReactNode;
  className?: string;
}

export const Popconfirm = React.forwardRef<HTMLElement, PopconfirmProps>(
  (
    {
      title,
      description,
      okText,
      cancelText,
      okButtonProps,
      onConfirm,
      onCancel,
      disabled = false,
      children,
      className,
      ...triggerProps
    },
    ref
  ) => {
    const { t } = useI18n();
    const [open, setOpen] = useState(false);
    const [loading, setLoading] = useState(false);
    const contentRef = React.useRef<HTMLDivElement>(null);
    const resolvedOkText = okText ?? t('common.ok');
    const resolvedCancelText = cancelText ?? t('common.cancel');
    const hasTriggerForwardProps = Boolean(ref) || Object.keys(triggerProps).length > 0;

    const handleConfirm = async () => {
      if (loading) return;
      try {
        const res = onConfirm?.();
        if (res && typeof (res as Promise<unknown>).then === 'function') {
          setLoading(true);
          await res;
        }
        setOpen(false);
      } catch (err) {
        console.error('Popconfirm onConfirm failed:', err);
      } finally {
        setLoading(false);
      }
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key !== 'Enter') return;
      if (e.defaultPrevented) return;
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      if (e.altKey || e.shiftKey || loading) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'BUTTON' || target.tagName === 'A')) return;
      e.preventDefault();
      void handleConfirm();
    };

    if (disabled) {
      if (!hasTriggerForwardProps) return <>{children}</>;
      return (
        <PopoverPrimitive.Root open={false}>
          <PopoverPrimitive.Trigger
            asChild
            ref={ref as React.Ref<HTMLButtonElement>}
            {...(triggerProps as React.ButtonHTMLAttributes<HTMLButtonElement>)}
          >
            {React.isValidElement(children) ? children : <span>{children}</span>}
          </PopoverPrimitive.Trigger>
        </PopoverPrimitive.Root>
      );
    }

    return (
      <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
        <PopoverPrimitive.Trigger
          asChild
          ref={ref as React.Ref<HTMLButtonElement>}
          {...(triggerProps as React.ButtonHTMLAttributes<HTMLButtonElement>)}
        >
          {React.isValidElement(children) ? children : <span>{children}</span>}
        </PopoverPrimitive.Trigger>
        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            ref={contentRef}
            tabIndex={-1}
            side="top"
            align="center"
            sideOffset={6}
            onOpenAutoFocus={(e) => {
              e.preventDefault();
              contentRef.current?.focus();
            }}
            onKeyDown={handleKeyDown}
            onClick={(e) => e.stopPropagation()}
            className={cn(
              'z-[1150] w-max max-w-[300px] rounded-[8px] border border-[var(--border-secondary)] bg-[var(--popover)] p-3 text-[var(--foreground)] shadow-lg focus:outline-none',
              className
            )}
          >
            <div className="flex items-start gap-2 text-[13px]">
              <AlertCircle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <div className="font-medium leading-snug">{title}</div>
                {description && (
                  <div className="text-[12px] text-[var(--muted-foreground)] mt-1">{description}</div>
                )}
              </div>
            </div>
            <div className="flex items-center justify-end gap-1.5 mt-3">
              <Button
                size="small"
                onClick={() => {
                  setOpen(false);
                  onCancel?.();
                }}
              >
                {resolvedCancelText}
              </Button>
              <Button
                size="small"
                type="primary"
                danger={okButtonProps?.danger ?? true}
                loading={loading}
                onClick={handleConfirm}
              >
                {resolvedOkText}
              </Button>
            </div>
            <PopoverPrimitive.Arrow className="fill-[var(--popover)]" />
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    );
  }
);
Popconfirm.displayName = 'Popconfirm';
