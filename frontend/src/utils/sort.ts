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

export const zhCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
export const enNumericCollator = new Intl.Collator('en', { numeric: true });

export function sortRows<T, K extends string>(
  rows: T[],
  sort: SortState<K>,
  getValue: (row: T, key: K) => SortValue,
  tieBreak?: (a: T, b: T) => number
): T[] {
  const dir = sort.dir === 'asc' ? 1 : -1;
  const keyed = rows.map((row) => ({
    row,
    val: normalizeSortValue(getValue(row, sort.key)),
  }));
  keyed.sort((a, b) => {
    const va = a.val;
    const vb = b.val;
    let primary = 0;
    if (typeof va === 'number' && typeof vb === 'number') {
      primary = va - vb;
    } else {
      primary = zhCollator.compare(String(va), String(vb));
    }
    if (primary !== 0) return primary * dir;
    return tieBreak ? tieBreak(a.row, b.row) : 0;
  });
  return keyed.map((entry) => entry.row);
}
