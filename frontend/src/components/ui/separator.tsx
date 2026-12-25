import React from 'react';
import * as SeparatorPrimitive from '@radix-ui/react-separator';
import { cn } from '../../lib/utils';

export interface DividerProps {
  orientation?: 'horizontal' | 'vertical';
  className?: string;
  style?: React.CSSProperties;
}

export const Divider: React.FC<DividerProps> = ({
  orientation = 'horizontal',
  className,
  style,
}) => (
  <SeparatorPrimitive.Root
    decorative
    orientation={orientation}
    className={cn(
      'shrink-0 bg-[var(--border-secondary)]',
      orientation === 'horizontal' ? 'h-px w-full my-4' : 'h-4 w-px mx-2',
      className
    )}
    style={style}
  />
);
