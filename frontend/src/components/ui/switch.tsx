import React from 'react';
import * as SwitchPrimitive from '@radix-ui/react-switch';
import { cn } from '../../lib/utils';

export interface SwitchProps {
  checked?: boolean;
  defaultChecked?: boolean;
  disabled?: boolean;
  loading?: boolean;
  size?: 'small' | 'default';
  onChange?: (checked: boolean, e?: React.MouseEvent<HTMLButtonElement>) => void;
  className?: string;
  id?: string;
  title?: string;
  'aria-label'?: string;
  checkedChildren?: React.ReactNode;
  unCheckedChildren?: React.ReactNode;
}

export const Switch: React.FC<SwitchProps> = ({
  checked,
  defaultChecked,
  disabled,
  loading,
  size = 'default',
  onChange,
  className,
  id,
  title,
  'aria-label': ariaLabel,
}) => {
  const isSmall = size === 'small';
  return (
    <SwitchPrimitive.Root
      id={id}
      title={title}
      aria-label={ariaLabel}
      checked={checked}
      defaultChecked={defaultChecked}
      disabled={disabled || loading}
      onCheckedChange={(val) => onChange?.(val)}
      className={cn(
        'peer inline-flex shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-[var(--primary)] data-[state=unchecked]:bg-[var(--switch-off)]',
        isSmall ? 'h-[16px] w-[28px]' : 'h-[22px] w-[40px]',
        className
      )}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          'pointer-events-none block rounded-full bg-white shadow-sm ring-0 transition-transform',
          isSmall
            ? 'h-[12px] w-[12px] data-[state=checked]:translate-x-[12px] data-[state=unchecked]:translate-x-0'
            : 'h-[18px] w-[18px] data-[state=checked]:translate-x-[18px] data-[state=unchecked]:translate-x-0'
        )}
      />
    </SwitchPrimitive.Root>
  );
};
