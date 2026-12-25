import React from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '../../lib/utils';

export interface TabItem {
  key: string;
  label: React.ReactNode;
  children: React.ReactNode;
  disabled?: boolean;
}

export interface TabsProps {
  items: TabItem[];
  defaultActiveKey?: string;
  activeKey?: string;
  onChange?: (key: string) => void;
  className?: string;
}

export const Tabs: React.FC<TabsProps> = ({
  items,
  defaultActiveKey,
  activeKey,
  onChange,
  className,
}) => {
  const initialKey = defaultActiveKey ?? items[0]?.key;
  return (
    <TabsPrimitive.Root
      defaultValue={activeKey === undefined ? initialKey : undefined}
      value={activeKey}
      onValueChange={onChange}
      className={cn('w-full', className)}
    >
      <TabsPrimitive.List className="flex items-center gap-5 border-b border-[var(--border-secondary)] mb-4">
        {items.map((item) => (
          <TabsPrimitive.Trigger
            key={item.key}
            value={item.key}
            disabled={item.disabled}
            className="relative py-2.5 text-[13px] font-medium text-[var(--muted-foreground)] transition-colors cursor-pointer bg-transparent border-0 border-b-2 border-transparent -mb-px hover:text-[var(--foreground)] data-[state=active]:text-[var(--primary)] data-[state=active]:border-[var(--primary)] disabled:opacity-50"
          >
            {item.label}
          </TabsPrimitive.Trigger>
        ))}
      </TabsPrimitive.List>
      {items.map((item) => (
        <TabsPrimitive.Content
          key={item.key}
          value={item.key}
          className="focus:outline-none"
        >
          {item.children}
        </TabsPrimitive.Content>
      ))}
    </TabsPrimitive.Root>
  );
};
