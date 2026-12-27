import React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { Button } from './button';
import { useI18n } from '../../i18n';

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
  okText,
  cancelText,
  confirmLoading = false,
  okButtonProps,
  onOk,
  onCancel,
  destroyOnHidden = false,
  className,
  styles,
}) => {
  const { t } = useI18n();
  const contentRef = React.useRef<HTMLDivElement>(null);
  const resolvedOkText = okText ?? t('common.ok');
  const resolvedCancelText = cancelText ?? t('common.cancel');

  if (destroyOnHidden && !open) return null;

  const handleOpenAutoFocus = (e: Event) => {
    const content = contentRef.current;
    const active = document.activeElement;
    // Respect autoFocus already applied to an inner control (e.g. <Input autoFocus />)
    if (content && active && active !== content && content.contains(active)) {
      e.preventDefault();
      return;
    }
    // Avoid Radix focusing the top-right close button by default when the modal has a confirm action
    if (onOk && content) {
      e.preventDefault();
      content.focus();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter') return;
    if (e.defaultPrevented) return;
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.altKey || e.shiftKey) return;
    if (!onOk || confirmLoading || okButtonProps?.disabled) return;

    const target = e.target as HTMLElement | null;
    if (target) {
      if (target.isContentEditable) return;
      const tag = target.tagName;
      if (tag === 'TEXTAREA') {
        if (!e.metaKey && !e.ctrlKey) return;
      } else if (tag === 'BUTTON' || tag === 'A') {
        return;
      } else if (
        target.closest('[role="combobox"], [role="listbox"], [role="menu"], [aria-expanded="true"]')
      ) {
        return;
      }
    }

    e.preventDefault();
    onOk();
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => { if (!next) onCancel?.(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[1000] bg-black/45 backdrop-blur-[1px]" />
        <DialogPrimitive.Content
          ref={contentRef}
          tabIndex={-1}
          aria-describedby={undefined}
          onOpenAutoFocus={handleOpenAutoFocus}
          onKeyDown={handleKeyDown}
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
                aria-label={t('common.close')}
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
                  <Button onClick={onCancel}>{resolvedCancelText}</Button>
                  <Button
                    type="primary"
                    danger={okButtonProps?.danger}
                    disabled={okButtonProps?.disabled}
                    loading={confirmLoading}
                    onClick={onOk}
                  >
                    {resolvedOkText}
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
