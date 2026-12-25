import React from 'react';
import * as ProgressPrimitive from '@radix-ui/react-progress';
import { cn } from '../../lib/utils';

export interface ProgressProps {
  percent?: number;
  showInfo?: boolean;
  size?: 'small' | 'default' | number;
  strokeColor?: string;
  status?: 'normal' | 'exception' | 'active' | 'success';
  className?: string;
}

export const Progress: React.FC<ProgressProps> = ({
  percent = 0,
  showInfo = false,
  size = 'default',
  strokeColor,
  status,
  className,
}) => {
  const resolvedColor =
    strokeColor ||
    (status === 'exception' ? 'var(--destructive)' : status === 'success' ? 'var(--success)' : 'var(--primary)');
  const clamped = Math.max(0, Math.min(100, percent));
  const h = typeof size === 'number' ? size : size === 'small' ? 6 : 8;
  return (
    <div className={cn('flex items-center gap-2 w-full', className)}>
      <ProgressPrimitive.Root
        value={clamped}
        className="relative w-full overflow-hidden rounded-full bg-[var(--fill-secondary)]"
        style={{ height: h }}
      >
        <ProgressPrimitive.Indicator
          className="h-full w-full flex-1 rounded-full transition-transform duration-300"
          style={{
            transform: `translateX(-${100 - clamped}%)`,
            backgroundColor: resolvedColor,
          }}
        />
      </ProgressPrimitive.Root>
      {showInfo && (
        <span className="text-xs tabular-nums text-[var(--muted-foreground)] shrink-0">
          {Math.round(clamped)}%
        </span>
      )}
    </div>
  );
};
