import React from 'react';
import { Inbox } from 'lucide-react';
import { cn } from '../../lib/utils';
import { useI18n } from '../../i18n';

export interface EmptyProps {
  description?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}

export const Empty: React.FC<EmptyProps> = ({
  description,
  className,
  children,
}) => {
  const { t } = useI18n();
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 py-8 px-4 text-center text-[var(--muted-foreground)]',
        className
      )}
    >
      <Inbox className="w-9 h-9 opacity-30 stroke-[1.5]" />
      <div className="text-[13px] opacity-80">{description ?? t('common.noData')}</div>
      {children && <div className="mt-2">{children}</div>}
    </div>
  );
};
