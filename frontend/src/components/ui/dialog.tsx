import React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { Button } from './button';

export interface ModalProps {
  open: boolean;
  title?: React.ReactNode;
  children?: React.ReactNode;
  width?: number | string;
  footer?: React.ReactNode | null;
  okText?: string;
  cancelText?: string;
  confirmLoading?: boolean;
  okButtonProps?: { danger?: boolean; disabled?: boolean };
  onOk?: () => void;
  onCancel?: () => void;
  destroyOnHidden?: boolean;
  centered?: boolean;
  className?: string;
  styles?: {
    body?: React.CSSProperties;
    container?: React.CSSProperties;
  };
}

export const Modal: React.FC<ModalProps> = ({
  open,
  title,
  children,
  width = 520,
  footer,
  okText = '确定',
  cancelText = '取消',
  confirmLoading = false,
  okButtonProps,
  onOk,
  onCancel,
  destroyOnHidden = false,
  className,
  styles,
}) => {
  if (destroyOnHidden && !open) return null;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => { if (!next) onCancel?.(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[1000] bg-black/45 backdrop-blur-[1px]" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          style={{
            width: typeof width === 'number' ? `min(${width}px, calc(100vw - 32px))` : width,
            ...styles?.container,
          }}
          className={cn(
            'fixed left-1/2 top-1/2 z-[1001] -translate-x-1/2 -translate-y-1/2 rounded-[10px] border border-[var(--border-secondary)] bg-[var(--popover)] text-[var(--foreground)] shadow-xl flex flex-col max-h-[calc(100vh-48px)] focus:outline-none',
            className
          )}
        >
          {(title !== undefined || onCancel) && (
            <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--border-secondary)] shrink-0">
              <DialogPrimitive.Title className="text-[15px] font-semibold m-0 leading-snug truncate">
                {title}
              </DialogPrimitive.Title>
              <button
                type="button"
                onClick={onCancel}
                aria-label="关闭"
                className="inline-flex items-center justify-center rounded-[6px] h-7 w-7 text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--fill-secondary)] bg-transparent border-0 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <div
            className="flex-1 min-h-0 overflow-y-auto px-5 py-4"
            style={styles?.body}
          >
            {children}
          </div>

          {footer !== null && (
            <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-[var(--border-secondary)] shrink-0">
              {footer !== undefined ? (
                footer
              ) : (
                <>
                  <Button onClick={onCancel}>{cancelText}</Button>
                  <Button
                    type="primary"
                    danger={okButtonProps?.danger}
                    disabled={okButtonProps?.disabled}
                    loading={confirmLoading}
                    onClick={onOk}
                  >
                    {okText}
                  </Button>
                </>
              )}
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};
