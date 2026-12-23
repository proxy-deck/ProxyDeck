import React from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import type { SortState } from '../utils/sort';

interface SortHeaderProps<K extends string> {
  column: K;
  sort: SortState<K>;
  onSort: (key: K) => void;
  className?: string;
  children: React.ReactNode;
}

export function SortHeader<K extends string>({
  column,
  sort,
  onSort,
  className,
  children,
}: SortHeaderProps<K>) {
  const active = sort.key === column;
  const Icon = active ? (sort.dir === 'asc' ? ArrowUp : ArrowDown) : ChevronsUpDown;
  return (
    <th
      className={className}
      aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        onClick={() => onSort(column)}
        className="inline-flex items-center gap-1 whitespace-nowrap cursor-pointer select-none hover:opacity-100"
        style={{
          color: 'inherit',
          background: 'none',
          border: 0,
          padding: 0,
          font: 'inherit',
          fontWeight: 'inherit',
          opacity: active ? 1 : 0.8,
        }}
      >
        <span>{children}</span>
        <Icon className="w-3 h-3 shrink-0" aria-hidden="true" />
      </button>
    </th>
  );
}
