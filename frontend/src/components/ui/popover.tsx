import React, { useState } from 'react';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import { AlertCircle } from 'lucide-react';
import { Button } from './button';
import { cn } from '../../lib/utils';

export interface PopconfirmProps {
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

export const Popconfirm: React.FC<PopconfirmProps> = ({
  title,
  description,
  okText = '确定',
  cancelText = '取消',
  okButtonProps,
  onConfirm,
  onCancel,
  disabled = false,
  children,
  className,
}) => {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  const handleConfirm = async () => {
    try {
      const res = onConfirm?.();
      if (res && typeof (res as Promise<unknown>).then === 'function') {
        setLoading(true);
        await res;
      }
      setOpen(false);
    } finally {
      setLoading(false);
    }
  };

  if (disabled) return <>{children}</>;

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>{children}</PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="top"
          align="center"
          sideOffset={6}
          onClick={(e) => e.stopPropagation()}
          className={cn(
            'z-[1150] w-max max-w-[300px] rounded-[8px] border border-[var(--border-secondary)] bg-[var(--popover)] p-3 text-[var(--foreground)] shadow-lg',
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
              {cancelText}
            </Button>
            <Button
              size="small"
              type="primary"
              danger={okButtonProps?.danger ?? true}
              loading={loading}
              onClick={handleConfirm}
            >
              {okText}
            </Button>
          </div>
          <PopoverPrimitive.Arrow className="fill-[var(--popover)]" />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
};
