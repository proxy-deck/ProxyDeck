import { useCallback, useState } from 'react';

export type SortDir = 'asc' | 'desc';
export type SortValue = string | number | boolean | null | undefined;

export interface SortState<K extends string> {
  key: K;
  dir: SortDir;
}

export function useTableSort<K extends string>(initialKey: K, initialDir: SortDir = 'asc') {
  const [sort, setSort] = useState<SortState<K>>({ key: initialKey, dir: initialDir });
  const onSort = useCallback((key: K) => {
    setSort((prev) =>
      prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }
    );
  }, []);
  return { sort, onSort };
}

function normalizeSortValue(value: SortValue): string | number {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  return value;
}

export function sortRows<T, K extends string>(
  rows: T[],
  sort: SortState<K>,
  getValue: (row: T, key: K) => SortValue,
  tieBreak?: (a: T, b: T) => number
): T[] {
  const dir = sort.dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = normalizeSortValue(getValue(a, sort.key));
    const vb = normalizeSortValue(getValue(b, sort.key));
    let primary = 0;
    if (typeof va === 'number' && typeof vb === 'number') {
      primary = va - vb;
    } else {
      primary = String(va).localeCompare(String(vb), 'zh-CN', { numeric: true, sensitivity: 'base' });
    }
    if (primary !== 0) return primary * dir;
    return tieBreak ? tieBreak(a, b) : 0;
  });
}
