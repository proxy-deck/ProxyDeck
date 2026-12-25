import React from 'react';
import { cn } from '../../lib/utils';

export interface CardProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> {
  title?: React.ReactNode;
  extra?: React.ReactNode;
  size?: 'small' | 'default';
  styles?: {
    body?: React.CSSProperties;
    header?: React.CSSProperties;
  };
}

export const Card: React.FC<CardProps> = ({
  title,
  extra,
  size = 'default',
  styles,
  className,
  children,
  ...props
}) => {
  const hasHeader = title !== undefined || extra !== undefined;
  return (
    <div
      className={cn(
        'rounded-[8px] border border-[var(--border-secondary)] bg-[var(--card)] text-[var(--foreground)]',
        className
      )}
      {...props}
    >
      {hasHeader && (
        <div
          className={cn(
            'flex items-center justify-between gap-3 border-b border-[var(--border-secondary)]',
            size === 'small' ? 'px-4 py-2.5' : 'px-5 py-3.5'
          )}
          style={styles?.header}
        >
          <div className="font-semibold text-[14px] min-w-0 truncate">{title}</div>
          {extra && <div className="shrink-0 flex items-center gap-2">{extra}</div>}
        </div>
      )}
      <div className={cn(size === 'small' ? 'p-4' : 'p-5')} style={styles?.body}>
        {children}
      </div>
    </div>
  );
};
