import React from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils';
import { useI18n } from '../../i18n';

export interface DrawerProps {
  open: boolean;
  title?: React.ReactNode;
  children?: React.ReactNode;
  size?: number | 'default' | 'large';
  width?: number | string;
  extra?: React.ReactNode;
  onClose?: () => void;
  destroyOnHidden?: boolean;
  className?: string;
}

export const Drawer: React.FC<DrawerProps> = ({
  open,
  title,
  children,
  size,
  width,
  extra,
  onClose,
  destroyOnHidden = false,
  className,
}) => {
  const { t } = useI18n();
  if (destroyOnHidden && !open) return null;

  const resolvedWidth =
    width !== undefined
      ? typeof width === 'number'
        ? `min(${width}px, 100vw)`
        : width
      : typeof size === 'number'
      ? `min(${size}px, 100vw)`
      : size === 'large'
      ? 'min(736px, 100vw)'
      : 'min(480px, 100vw)';

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => { if (!next) onClose?.(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[1000] bg-black/35 backdrop-blur-[1px]" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          style={{ width: resolvedWidth }}
          className={cn(
            'fixed right-0 top-0 bottom-0 z-[1001] flex flex-col border-l border-[var(--border-secondary)] bg-[var(--popover)] text-[var(--foreground)] shadow-2xl focus:outline-none',
            className
          )}
        >
          <div className="flex items-center justify-between gap-3 px-5 py-3.5 border-b border-[var(--border-secondary)] shrink-0">
            <DialogPrimitive.Title className="text-[15px] font-semibold m-0 truncate min-w-0">
              {title}
            </DialogPrimitive.Title>
            <div className="flex items-center gap-2 shrink-0">
              {extra}
              <button
                type="button"
                onClick={onClose}
                aria-label={t('common.close')}
                className="inline-flex items-center justify-center rounded-[6px] h-7 w-7 text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--fill-secondary)] bg-transparent border-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <div className="flex-1 min-h-0 overflow-y-auto px-5 py-4">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};
