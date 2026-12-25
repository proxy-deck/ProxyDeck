import React from 'react';
import { AlertCircle, CheckCircle2, Info, AlertTriangle } from 'lucide-react';
import { cn } from '../../lib/utils';

export interface AlertProps {
  type?: 'info' | 'success' | 'warning' | 'error';
  title?: React.ReactNode;
  message?: React.ReactNode;
  description?: React.ReactNode;
  showIcon?: boolean;
  action?: React.ReactNode;
  className?: string;
}

const ALERT_STYLES = {
  info: 'border-[var(--info-border)] bg-[var(--info-bg)] text-[var(--info-text)]',
  success: 'border-[var(--success-border)] bg-[var(--success-bg)] text-[var(--success-text)]',
  warning: 'border-[var(--warning-border)] bg-[var(--warning-bg)] text-[var(--warning-text)]',
  error: 'border-[var(--error-border)] bg-[var(--error-bg)] text-[var(--error-text)]',
};

export const Alert: React.FC<AlertProps> = ({
  type = 'info',
  title,
  message,
  description,
  showIcon = false,
  action,
  className,
}) => {
  const Icon =
    type === 'success'
      ? CheckCircle2
      : type === 'warning'
      ? AlertTriangle
      : type === 'error'
      ? AlertCircle
      : Info;
  const heading = title ?? message;

  return (
    <div
      role="alert"
      className={cn(
        'flex items-start gap-2.5 rounded-[8px] border px-3 py-2.5 text-[13px]',
        ALERT_STYLES[type],
        className
      )}
    >
      {showIcon && <Icon className="w-4 h-4 shrink-0 mt-0.5" />}
      <div className="flex-1 min-w-0">
        {heading && <div className="font-medium leading-snug">{heading}</div>}
        {description && <div className="text-[12px] opacity-90 mt-0.5 leading-relaxed">{description}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
};
