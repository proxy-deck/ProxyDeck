import React from 'react';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import { cn } from '../../lib/utils';

export const TooltipProvider: React.FC<{
  children: React.ReactNode;
  delayDuration?: number;
}> = ({ children, delayDuration = 180 }) => (
  <TooltipPrimitive.Provider delayDuration={delayDuration} skipDelayDuration={120}>
    {children}
  </TooltipPrimitive.Provider>
);

export interface TooltipProps extends Omit<React.HTMLAttributes<HTMLElement>, 'title'> {
  title?: React.ReactNode;
  children: React.ReactNode;
  placement?: 'top' | 'bottom' | 'left' | 'right' | 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight';
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
}

const mapSide = (
  placement?: TooltipProps['placement'],
  side?: TooltipProps['side']
): { side: 'top' | 'bottom' | 'left' | 'right'; align: 'start' | 'center' | 'end' } => {
  if (side) return { side, align: 'center' };
  switch (placement) {
    case 'bottom':
      return { side: 'bottom', align: 'center' };
    case 'bottomLeft':
      return { side: 'bottom', align: 'start' };
    case 'bottomRight':
      return { side: 'bottom', align: 'end' };
    case 'left':
      return { side: 'left', align: 'center' };
    case 'right':
      return { side: 'right', align: 'center' };
    case 'topLeft':
      return { side: 'top', align: 'start' };
    case 'topRight':
      return { side: 'top', align: 'end' };
    default:
      return { side: 'top', align: 'center' };
  }
};

export const Tooltip = React.forwardRef<HTMLElement, TooltipProps>(
  ({ title, children, placement, side, className, ...triggerProps }, ref) => {
    const hasTriggerForwardProps = Boolean(ref) || Object.keys(triggerProps).length > 0;
    const isDisabledChild =
      React.isValidElement<{ disabled?: boolean; loading?: boolean }>(children) &&
      Boolean(children.props?.disabled || children.props?.loading);

    if (title === undefined || title === null || title === '' || title === false) {
      if (!hasTriggerForwardProps) {
        return <>{children}</>;
      }
      return (
        <TooltipPrimitive.Root open={false}>
          <TooltipPrimitive.Trigger
            asChild
            ref={ref as React.Ref<HTMLButtonElement>}
            {...(triggerProps as React.ButtonHTMLAttributes<HTMLButtonElement>)}
          >
            {React.isValidElement(children) ? children : <span>{children}</span>}
          </TooltipPrimitive.Trigger>
        </TooltipPrimitive.Root>
      );
    }

    const pos = mapSide(placement, side);
    const triggerChild =
      isDisabledChild && !('onClick' in triggerProps) ? (
        <span className="inline-flex">{children}</span>
      ) : React.isValidElement(children) ? (
        children
      ) : (
        <span>{children}</span>
      );

    return (
      <TooltipPrimitive.Root>
        <TooltipPrimitive.Trigger
          asChild
          ref={ref as React.Ref<HTMLButtonElement>}
          {...(triggerProps as React.ButtonHTMLAttributes<HTMLButtonElement>)}
        >
          {triggerChild}
        </TooltipPrimitive.Trigger>
        <TooltipPrimitive.Portal>
          <TooltipPrimitive.Content
            side={pos.side}
            align={pos.align}
            sideOffset={6}
            className={cn(
              'z-[1200] max-w-[360px] rounded-[6px] bg-neutral-900 px-2.5 py-1.5 text-[12px] leading-snug text-white shadow-md dark:bg-neutral-800 dark:border dark:border-white/10 break-words',
              className
            )}
          >
            {title}
            <TooltipPrimitive.Arrow className="fill-neutral-900 dark:fill-neutral-800" />
          </TooltipPrimitive.Content>
        </TooltipPrimitive.Portal>
      </TooltipPrimitive.Root>
    );
  }
);
Tooltip.displayName = 'Tooltip';
