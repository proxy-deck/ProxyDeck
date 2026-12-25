import React from 'react';
import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import { Check } from 'lucide-react';
import { cn } from '../../lib/utils';

export interface CheckboxProps {
  checked?: boolean;
  defaultChecked?: boolean;
  disabled?: boolean;
  onChange?: (e: { target: { checked: boolean } }) => void;
  onCheckedChange?: (checked: boolean) => void;
  className?: string;
  children?: React.ReactNode;
  id?: string;
}

export const Checkbox: React.FC<CheckboxProps> = ({
  checked,
  defaultChecked,
  disabled,
  onChange,
  onCheckedChange,
  className,
  children,
  id,
}) => {
  const handleChange = (val: CheckboxPrimitive.CheckedState) => {
    const next = val === true;
    onCheckedChange?.(next);
    onChange?.({ target: { checked: next } });
  };

  const control = (
    <CheckboxPrimitive.Root
      id={id}
      checked={checked}
      defaultChecked={defaultChecked}
      disabled={disabled}
      onCheckedChange={handleChange}
      className={cn(
        'peer h-4 w-4 shrink-0 rounded-[4px] border border-[var(--border)] bg-[var(--card)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)] disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-[var(--primary)] data-[state=checked]:bg-[var(--primary)] data-[state=checked]:text-white flex items-center justify-center',
        !children && className
      )}
    >
      <CheckboxPrimitive.Indicator className="flex items-center justify-center text-current">
        <Check className="h-3 w-3 stroke-[3]" />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );

  if (!children) return control;
  return (
    <label
      className={cn(
        'inline-flex items-center gap-2 text-[13px] select-none cursor-pointer',
        disabled && 'opacity-50 cursor-not-allowed',
        className
      )}
    >
      {control}
      <span>{children}</span>
    </label>
  );
};
