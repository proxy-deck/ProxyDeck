import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type ColumnSizingState,
  type SortingState,
} from '@tanstack/react-table';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { useThemeToken } from './ui';
import { useI18n } from '../i18n';
import { ChevronDown, ChevronUp, ChevronsUpDown } from 'lucide-react';

const STORAGE_PREFIX = 'proxydeck.virtualColWidths.';
const MAX_ANIMATED_DIFF = 12;
const ENTER_DURATION_MS = 460;
const EXIT_DURATION_MS = 260;
const EMPTY_KEY_SET = new Set<string>();

interface ExitingRow<T> {
  item: T;
  index: number;
  key: string;
  expiresAt: number;
}

function loadColumnSizing(storageKey: string): ColumnSizingState {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: ColumnSizingState = {};
    Object.entries(parsed).forEach(([k, v]) => {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 48) {
        clean[k] = Math.round(v);
      }
    });
    return clean;
  } catch {
    return {};
  }
}

function saveColumnSizing(storageKey: string, sizing: ColumnSizingState) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(sizing));
  } catch {
    // Ignore storage errors
  }
}

export interface VirtualDataTableProps<T> {
  tableId: string;
  data: T[];
  columns: ColumnDef<T, unknown>[];
  getRowKey: (row: T) => string;
  estimateRowHeight: (row: T) => number;
  isGroupRow?: (row: T) => boolean;
  renderGroupRow?: (row: T, options: { isSticky: boolean; scrollToGroupTop: () => void }) => React.ReactNode;
  sorting?: SortingState;
  onSortChange?: (columnId: string) => void;
  emptyContent?: React.ReactNode;
  footer?: React.ReactNode;
  onRowClick?: (row: T) => void;
  getRowStyle?: (row: T) => React.CSSProperties | undefined;
  getRowProps?: (row: T) => React.HTMLAttributes<HTMLDivElement> | undefined;
  overscan?: number;
  flexColumnId?: string;
  stickyRightColumnId?: string;
  headerHeight?: number;
  /** Optional row key to scroll into view when set. */
  scrollToKey?: string | null;
  /** Animate row position swaps smoothly when existing rows are reordered. */
  animateReorder?: boolean;
  /** Freeze incoming data while left mouse button is pressed to prevent live refreshes shifting rows mid-click. */
  freezeOnPress?: boolean;
  /** Optional key to trigger a clean scroll-to-top or refresh when needed */
  className?: string;
}

export function VirtualDataTable<T>({
  tableId,
  data,
  columns,
  getRowKey,
  estimateRowHeight,
  isGroupRow,
  renderGroupRow,
  sorting = [],
  onSortChange,
  emptyContent,
  footer,
  onRowClick,
  getRowStyle,
  getRowProps,
  overscan = 8,
  flexColumnId,
  stickyRightColumnId,
  headerHeight = 38,
  scrollToKey,
  animateReorder = false,
  freezeOnPress = false,
  className = '',
}: VirtualDataTableProps<T>) {
  const { token } = useThemeToken();
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const storageKey = STORAGE_PREFIX + tableId;

  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>(() => loadColumnSizing(storageKey));

  // Freeze incoming data while the pointer is pressed inside the table so live
  // refreshes cannot shift rows out from under an in-progress click.
  const [pressSnapshot, setPressSnapshot] = useState<T[] | null>(null);
  const effectiveData = pressSnapshot ?? data;

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!freezeOnPress || e.button !== 0 || pressSnapshot !== null) return;
      if ((e.target as HTMLElement | null)?.closest('[draggable="true"]')) return;
      setPressSnapshot(data);
    },
    [data, freezeOnPress, pressSnapshot]
  );

  useEffect(() => {
    if (pressSnapshot === null) return;
    const release = () => setPressSnapshot(null);
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    window.addEventListener('mouseup', release, true);
    window.addEventListener('dragstart', release, true);
    window.addEventListener('drop', release, true);
    window.addEventListener('dragend', release, true);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('pointerup', release, true);
      window.removeEventListener('pointercancel', release, true);
      window.removeEventListener('mouseup', release, true);
      window.removeEventListener('dragstart', release, true);
      window.removeEventListener('drop', release, true);
      window.removeEventListener('dragend', release, true);
      window.removeEventListener('blur', release);
    };
  }, [pressSnapshot]);

  // Track entering & exiting rows to animate additions, removals, and position shifts smoothly across all tables.
  const getRowKeyRef = useRef(getRowKey);
  getRowKeyRef.current = getRowKey;
  const isGroupRowRef = useRef(isGroupRow);
  isGroupRowRef.current = isGroupRow;

  const prevDataRef = useRef<{ tableId: string; map: Map<string, { item: T; index: number }> } | null>(null);
  const [enteringKeys, setEnteringKeys] = useState<Set<string>>(() => new Set());
  const [exitingRows, setExitingRows] = useState<ExitingRow<T>[]>([]);
  const enterTimersRef = useRef<number[]>([]);
  const exitTimersRef = useRef<number[]>([]);

  useEffect(() => {
    return () => {
      enterTimersRef.current.forEach((t) => window.clearTimeout(t));
      exitTimersRef.current.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  useEffect(() => {
    const keyFn = getRowKeyRef.current;
    const groupFn = isGroupRowRef.current;
    const nextMap = new Map<string, { item: T; index: number }>();
    effectiveData.forEach((item, index) => {
      nextMap.set(keyFn(item), { item, index });
    });

    const prev = prevDataRef.current;
    prevDataRef.current = { tableId, map: nextMap };

    // Skip animation on initial mount, table switch, or initial population from empty.
    if (!prev || prev.tableId !== tableId || prev.map.size === 0 || nextMap.size === 0) {
      setEnteringKeys((cur) => (cur.size === 0 ? cur : new Set()));
      setExitingRows((cur) => (cur.length === 0 ? cur : []));
      return;
    }

    const addedKeys: string[] = [];
    nextMap.forEach(({ item }, key) => {
      if (!prev.map.has(key) && !(groupFn && groupFn(item))) {
        addedKeys.push(key);
      }
    });

    const removed: { item: T; index: number; key: string }[] = [];
    prev.map.forEach(({ item, index }, key) => {
      if (!nextMap.has(key) && !(groupFn && groupFn(item))) {
        removed.push({ item, index, key });
      }
    });

    if (addedKeys.length === 0 && removed.length === 0) return;

    // Skip distracting animations on bulk changes (e.g., search/filter switch or group collapse/expand).
    if (addedKeys.length + removed.length > MAX_ANIMATED_DIFF) {
      setEnteringKeys((cur) => (cur.size === 0 ? cur : new Set()));
      setExitingRows((cur) => (cur.length === 0 ? cur : []));
      return;
    }

    const nowTs = Date.now();

    if (addedKeys.length > 0) {
      setEnteringKeys((cur) => {
        const next = new Set(cur);
        addedKeys.forEach((k) => next.add(k));
        return next;
      });
      const timer = window.setTimeout(() => {
        setEnteringKeys((cur) => {
          let changed = false;
          const next = new Set(cur);
          addedKeys.forEach((k) => {
            if (next.delete(k)) changed = true;
          });
          return changed ? next : cur;
        });
      }, ENTER_DURATION_MS);
      enterTimersRef.current.push(timer);
    }

    if (removed.length > 0) {
      const expiresAt = nowTs + EXIT_DURATION_MS;
      const newExiting: ExitingRow<T>[] = removed.map((r) => ({ ...r, expiresAt }));
      setExitingRows((cur) => {
        const kept = cur.filter((r) => !nextMap.has(r.key) && r.expiresAt > nowTs);
        const existingKeys = new Set(kept.map((r) => r.key));
        newExiting.forEach((r) => {
          if (!existingKeys.has(r.key)) kept.push(r);
        });
        return kept;
      });
      const timer = window.setTimeout(() => {
        const checkTs = Date.now();
        setExitingRows((cur) => {
          const next = cur.filter((r) => r.expiresAt > checkTs);
          return next.length === cur.length ? cur : next;
        });
      }, EXIT_DURATION_MS + 20);
      exitTimersRef.current.push(timer);
    }
  }, [effectiveData, tableId]);

  const { displayData, exitingKeySet } = useMemo(() => {
    if (exitingRows.length === 0) {
      return { displayData: effectiveData, exitingKeySet: EMPTY_KEY_SET };
    }
    const keyFn = getRowKeyRef.current;
    const liveKeys = new Set(effectiveData.map((item) => keyFn(item)));
    const activeExiting = exitingRows
      .filter((r) => !liveKeys.has(r.key))
      .sort((a, b) => a.index - b.index);
    if (activeExiting.length === 0) {
      return { displayData: effectiveData, exitingKeySet: new Set<string>() };
    }
    const merged = [...effectiveData];
    const keySet = new Set<string>();
    activeExiting.forEach((r) => {
      keySet.add(r.key);
      const insertAt = Math.min(Math.max(0, r.index), merged.length);
      merged.splice(insertAt, 0, r.item);
    });
    return { displayData: merged, exitingKeySet: keySet };
  }, [effectiveData, exitingRows]);

  const didMountSizingRef = useRef(false);
  useEffect(() => {
    if (!didMountSizingRef.current) {
      didMountSizingRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      saveColumnSizing(storageKey, columnSizing);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [storageKey, columnSizing]);

  const handleColumnSizingChange = useCallback(
    (updater: ColumnSizingState | ((old: ColumnSizingState) => ColumnSizingState)) => {
      setColumnSizing((prev) => (typeof updater === 'function' ? updater(prev) : updater));
    },
    []
  );

  const resetColumnSizing = useCallback(() => {
    setColumnSizing({});
    try {
      localStorage.removeItem(storageKey);
    } catch {
      // Ignore storage errors
    }
  }, [storageKey]);

  const table = useReactTable({
    data: displayData,
    columns,
    state: {
      sorting,
      columnSizing,
    },
    enableColumnResizing: true,
    columnResizeMode: 'onChange',
    manualSorting: true,
    onColumnSizingChange: handleColumnSizingChange,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => getRowKey(row),
  });

  const rows = table.getRowModel().rows;
  const stickyGroupIndices = useMemo(() => {
    if (!isGroupRow || !renderGroupRow) return [];
    const list: number[] = [];
    for (let i = 0; i < displayData.length; i += 1) {
      if (isGroupRow(displayData[i])) list.push(i);
    }
    return list;
  }, [displayData, isGroupRow, renderGroupRow]);

  const activeStickyIndexRef = useRef<number>(-1);

  const rangeExtractor = useCallback(
    (range: Range) => {
      const defaultRange = defaultRangeExtractor(range);
      if (stickyGroupIndices.length === 0) {
        activeStickyIndexRef.current = -1;
        return defaultRange;
      }
      let activeIdx = -1;
      for (let i = stickyGroupIndices.length - 1; i >= 0; i -= 1) {
        if (stickyGroupIndices[i] <= range.startIndex) {
          activeIdx = stickyGroupIndices[i];
          break;
        }
      }
      activeStickyIndexRef.current = activeIdx;
      if (activeIdx !== -1 && !defaultRange.includes(activeIdx)) {
        return [activeIdx, ...defaultRange];
      }
      return defaultRange;
    },
    [stickyGroupIndices]
  );

  const getItemKey = useCallback(
    (index: number) => {
      const item = displayData[index];
      return item !== undefined ? getRowKeyRef.current(item) : index;
    },
    [displayData]
  );

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    estimateSize: (index) => estimateRowHeight(displayData[index]),
    overscan,
    rangeExtractor,
  });

  const lastScrolledKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!scrollToKey) {
      lastScrolledKeyRef.current = null;
      return;
    }
    if (lastScrolledKeyRef.current === scrollToKey) return;
    const keyFn = getRowKeyRef.current;
    const idx = displayData.findIndex((item) => keyFn(item) === scrollToKey);
    if (idx !== -1) {
      lastScrolledKeyRef.current = scrollToKey;
      rowVirtualizer.scrollToIndex(idx, { align: 'center', behavior: 'smooth' });
    }
  }, [scrollToKey, displayData, rowVirtualizer]);

  // Update body class while resizing columns
  const resizingInfo = table.getState().columnSizingInfo;
  useEffect(() => {
    if (resizingInfo.isResizingColumn) {
      document.body.classList.add('is-resizing-columns');
    } else {
      document.body.classList.remove('is-resizing-columns');
    }
    return () => {
      document.body.classList.remove('is-resizing-columns');
    };
  }, [resizingInfo.isResizingColumn]);

  const leafColumns = table.getVisibleLeafColumns();
  const minTotalWidth = useMemo(
    () => leafColumns.reduce((sum, col) => sum + col.getSize(), 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [leafColumns, columnSizing]
  );

  const getCellStyle = useCallback(
    (colId: string, size: number, isHeader = false): React.CSSProperties => {
      const isFlex = flexColumnId === colId;
      const isStickyRight = stickyRightColumnId === colId;
      const base: React.CSSProperties = isFlex
        ? { flex: '1 1 0%', minWidth: size }
        : { flex: `0 0 ${size}px`, width: size, minWidth: size };
      if (isStickyRight) {
        base.position = 'sticky';
        base.right = 0;
        base.zIndex = isHeader ? 25 : 5;
        if (!isHeader) {
          base.backgroundColor = token.colorBgContainer;
        }
      }
      return base;
    },
    [flexColumnId, stickyRightColumnId, token.colorBgContainer]
  );

  const sortById = useMemo(() => {
    const map = new Map<string, 'asc' | 'desc'>();
    sorting.forEach((s) => map.set(s.id, s.desc ? 'desc' : 'asc'));
    return map;
  }, [sorting]);

  const virtualItems = rowVirtualizer.getVirtualItems();
  const totalSize = rowVirtualizer.getTotalSize();

  const rowElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const prevRowPositionsRef = useRef<{ tableId: string; order: Map<string, number>; y: Map<string, number> } | null>(
    null
  );

  const setRowRef = useCallback((rowKey: string, el: HTMLDivElement | null) => {
    if (el) {
      rowElementsRef.current.set(rowKey, el);
    } else {
      rowElementsRef.current.delete(rowKey);
    }
  }, []);

  React.useLayoutEffect(() => {
    if (!animateReorder) return;
    const nextOrder = new Map<string, number>();
    const nextY = new Map<string, number>();
    virtualItems.forEach((vItem) => {
      const row = rows[vItem.index];
      if (!row) return;
      nextOrder.set(row.id, vItem.index);
      nextY.set(row.id, vItem.start);
    });

    const prev = prevRowPositionsRef.current;
    prevRowPositionsRef.current = { tableId, order: nextOrder, y: nextY };

    if (!prev || prev.tableId !== tableId) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;

    let movedCount = 0;
    const moves: { el: HTMLDivElement; fromY: number; toY: number }[] = [];

    nextOrder.forEach((newIdx, key) => {
      const oldIdx = prev.order.get(key);
      if (oldIdx === undefined || oldIdx === newIdx) return;
      const toY = nextY.get(key);
      const oldY = prev.y.get(key);
      const el = rowElementsRef.current.get(key);
      if (toY === undefined || oldY === undefined || !el) return;

      let fromY = oldY;
      const runningAnims =
        typeof el.getAnimations === 'function' ? el.getAnimations().filter((a) => a.id === 'vdt-reorder') : [];
      if (runningAnims.length > 0) {
        const computed = window.getComputedStyle(el).transform;
        if (computed && computed !== 'none') {
          const match = computed.match(/matrix\([^,]+,[^,]+,[^,]+,[^,]+,[^,]+,\s*([^)]+)\)/);
          if (match) {
            const parsed = Number.parseFloat(match[1]);
            if (Number.isFinite(parsed)) fromY = parsed;
          }
        }
        runningAnims.forEach((a) => a.cancel());
      }

      if (Math.abs(fromY - toY) < 1) return;
      movedCount += 1;
      moves.push({ el, fromY, toY });
    });

    if (movedCount === 0 || movedCount > MAX_ANIMATED_DIFF) return;

    moves.forEach(({ el, fromY, toY }) => {
      if (typeof el.animate !== 'function') return;
      el.animate(
        [
          { transform: `translateY(${fromY}px)`, zIndex: 10 },
          { transform: `translateY(${toY}px)`, zIndex: 10 },
        ],
        {
          id: 'vdt-reorder',
          duration: 240,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        }
      );
    });
  }, [animateReorder, rows, tableId, virtualItems]);

  const headerGroups = table.getHeaderGroups();

  return (
    <div
      ref={scrollRef}
      onPointerDown={handlePointerDown}
      className={`flex-1 min-h-0 overflow-auto relative w-full ${className}`}
      style={{ backgroundColor: token.colorBgContainer }}
    >
      <div style={{ minWidth: minTotalWidth, width: '100%' }}>
        {/* Sticky Table Header */}
        <div
          className="vdt-header sticky top-0 z-30 flex items-stretch border-b select-none"
          style={
            {
              height: headerHeight,
              borderColor: token.colorBorderSecondary,
              '--vdt-primary': token.colorPrimary,
            } as React.CSSProperties
          }
        >
          {headerGroups[0]?.headers.map((header, idx) => {
            const colId = header.column.id;
            const size = header.getSize();
            const canSort = Boolean(header.column.columnDef.enableSorting);
            const sortDir = sortById.get(colId);
            const meta = header.column.columnDef.meta as { align?: 'left' | 'right' | 'center' } | undefined;
            const align = meta?.align ?? 'left';
            const isLast = idx === headerGroups[0].headers.length - 1;
            const isResizing = header.column.getIsResizing();
            const isStickyRight = stickyRightColumnId === colId;

            return (
              <div
                key={header.id}
                style={{
                  ...getCellStyle(colId, size, true),
                  color: sortDir ? token.colorText : token.colorTextSecondary,
                  letterSpacing: '0.02em',
                }}
                onClick={canSort && onSortChange ? () => onSortChange(colId) : undefined}
                className={`relative flex items-center px-3 text-[12px] font-semibold whitespace-nowrap ${
                  align === 'right' ? 'justify-end' : align === 'center' ? 'justify-center' : 'justify-start'
                } ${canSort ? 'vdt-header-cell-sortable cursor-pointer' : ''} ${
                  isStickyRight ? 'vdt-header-cell-sticky' : ''
                }`}
              >
                <span className="truncate flex items-center gap-1">
                  {flexRender(header.column.columnDef.header, header.getContext())}
                  {canSort && (
                    <span className="inline-flex items-center shrink-0 opacity-60">
                      {sortDir === 'asc' ? (
                        <ChevronUp className="w-3.5 h-3.5" style={{ color: token.colorPrimary }} />
                      ) : sortDir === 'desc' ? (
                        <ChevronDown className="w-3.5 h-3.5" style={{ color: token.colorPrimary }} />
                      ) : (
                        <ChevronsUpDown className="w-3 h-3 opacity-50" />
                      )}
                    </span>
                  )}
                </span>
                {header.column.getCanResize() && (
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    title={t('common.dragResizeColumn')}
                    aria-label={t('common.resizeColumnAria')}
                    className={`col-resize-handle${isResizing ? ' is-resizing' : ''}${isLast ? ' is-last' : ''}`}
                    onMouseDown={header.getResizeHandler()}
                    onTouchStart={header.getResizeHandler()}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onDoubleClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      resetColumnSizing();
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Virtual Body */}
        {rows.length === 0 ? (
          <div className="py-12 flex items-center justify-center w-full">{emptyContent}</div>
        ) : (
          <div style={{ height: totalSize, position: 'relative', width: '100%', zIndex: 1, isolation: 'isolate' }}>
            {virtualItems.map((virtualRow) => {
              const row = rows[virtualRow.index];
              const original = row.original;
              const isGroup = Boolean(isGroupRow && isGroupRow(original));
              const isStickyGroup =
                isGroup &&
                activeStickyIndexRef.current === virtualRow.index &&
                (scrollRef.current?.scrollTop ?? 0) > virtualRow.start;

              const scrollToGroupTop = () => {
                rowVirtualizer.scrollToIndex(virtualRow.index, { align: 'start', behavior: 'smooth' });
              };

              if (isGroup && renderGroupRow) {
                return (
                  <div
                    key={row.id}
                    style={{
                      position: isStickyGroup ? 'sticky' : 'absolute',
                      top: isStickyGroup ? headerHeight : 0,
                      left: 0,
                      right: 0,
                      height: virtualRow.size,
                      transform: isStickyGroup ? undefined : `translateY(${virtualRow.start}px)`,
                      zIndex: isStickyGroup ? 15 : 2,
                      backgroundColor: token.colorFillQuaternary,
                      borderBottom: `1px solid ${token.colorBorderSecondary}`,
                      boxShadow: isStickyGroup ? '0 2px 8px rgba(0, 0, 0, 0.08)' : undefined,
                    }}
                    className="vdt-hoverable flex items-center px-4"
                  >
                    {renderGroupRow(original, { isSticky: isStickyGroup, scrollToGroupTop })}
                  </div>
                );
              }

              const customStyle = getRowStyle?.(original);
              const extraProps = getRowProps?.(original);
              const rowKey = row.id;
              const isExiting = exitingKeySet.has(rowKey);
              const isEntering = !isExiting && enteringKeys.has(rowKey);
              const rowBg =
                (extraProps?.style?.backgroundColor as string | undefined) ??
                (customStyle?.backgroundColor as string | undefined) ??
                token.colorBgContainer;
              return (
                <div
                  key={rowKey}
                  ref={(el) => setRowRef(rowKey, el)}
                  {...extraProps}
                  onClick={(e) => {
                    if (isExiting) return;
                    extraProps?.onClick?.(e);
                    if (onRowClick) onRowClick(original);
                  }}
                  style={
                    {
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      right: 0,
                      height: virtualRow.size,
                      transform: `translateY(${virtualRow.start}px)`,
                      borderBottom: `1px solid ${token.colorBorderSecondary}`,
                      backgroundColor: rowBg,
                      cursor: isExiting ? 'default' : onRowClick ? 'pointer' : undefined,
                      ...customStyle,
                      ...extraProps?.style,
                      '--vdt-row-bg': rowBg,
                    } as React.CSSProperties
                  }
                  className={`vdt-row vdt-hoverable group flex items-center${
                    isExiting ? ' vdt-row-exit' : isEntering ? ' vdt-row-enter' : ''
                  }${extraProps?.className ? ` ${extraProps.className}` : ''}`}
                >
                  {row.getVisibleCells().map((cell) => {
                    const colId = cell.column.id;
                    const size = cell.column.getSize();
                    const meta = cell.column.columnDef.meta as { align?: 'left' | 'right' | 'center' } | undefined;
                    const align = meta?.align ?? 'left';

                    return (
                      <div
                        key={cell.id}
                        style={getCellStyle(colId, size, false)}
                        className={`flex items-center px-3 h-full min-w-0 overflow-hidden ${
                          colId === stickyRightColumnId ? 'vdt-sticky-cell ' : ''
                        }${
                          align === 'right'
                            ? 'justify-end'
                            : align === 'center'
                            ? 'justify-center'
                            : 'justify-start'
                        }`}
                      >
                        {typeof cell.column.columnDef.cell === 'function'
                          ? cell.column.columnDef.cell(cell.getContext())
                          : flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
        {footer && (
          <div
            className="px-4 py-2 border-t text-center text-xs"
            style={{
              borderColor: token.colorBorderSecondary,
              color: token.colorTextSecondary,
              backgroundColor: token.colorBgContainer,
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
