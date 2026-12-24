import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Card, Empty, Input, Select, Tag, theme } from 'antd';
import type { ColumnDef, SortingState } from '@tanstack/react-table';
import { EyeOff, Plus, Search, Trash2 } from 'lucide-react';
import type { ConnectionLog, ConnectionLogQuery } from '../types';
import { enNumericCollator, sortRows, useTableSort } from '../utils/sort';
import { VirtualDataTable } from '../components/VirtualDataTable';

type LogSortKey = 'time' | 'process' | 'destination' | 'action' | 'reason';

const MAX_VISIBLE_LOGS = 100;

interface LogsViewProps {
  logs: ConnectionLog[];
  totalCount: number;
  allTotalCount: number;
  blockedCount: number;
  onQueryChange: (q: ConnectionLogQuery) => void;
  onClearLogs: () => Promise<void>;
  onQuickAddRule: (log: ConnectionLog, mode: 'PROCESS' | 'DOMAIN') => void;
}

export const LogsView: React.FC<LogsViewProps> = ({
  logs,
  totalCount,
  allTotalCount,
  blockedCount,
  onQueryChange,
  onClearLogs,
  onQuickAddRule,
}) => {
  const { token } = theme.useToken();
  const [search, setSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('ALL');
  const [hiddenProcesses, setHiddenProcesses] = useState<Set<string>>(() => new Set());
  const { sort, onSort } = useTableSort<LogSortKey>('time', 'desc');

  // Notify parent to query SQLite across all stored logs when filters change.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      onQueryChange({
        search: search.trim(),
        action: actionFilter,
        hiddenProcesses: Array.from(hiddenProcesses),
        limit: MAX_VISIBLE_LOGS,
      });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [search, actionFilter, hiddenProcesses, onQueryChange]);

  const hideProcess = (processName: string) => {
    setHiddenProcesses((prev) => {
      if (prev.has(processName)) return prev;
      const next = new Set(prev);
      next.add(processName);
      return next;
    });
  };

  const clearHiddenProcesses = () => {
    setHiddenProcesses(new Set());
  };

  const sorted = useMemo(
    () =>
      sortRows<ConnectionLog, LogSortKey>(
        logs,
        sort,
        (l, key) => {
          switch (key) {
            case 'time':
              return l.time;
            case 'process':
              return `${l.process}:${String(l.pid).padStart(8, '0')}`;
            case 'destination':
              return `${l.domain}:${String(l.port).padStart(5, '0')}`;
            case 'action':
              return l.action;
            case 'reason':
              return l.reason;
          }
        },
        (a, b) => enNumericCollator.compare(b.id, a.id)
      ),
    [logs, sort]
  );

  const visible = useMemo(() => sorted.slice(0, MAX_VISIBLE_LOGS), [sorted]);

  const tableSorting = useMemo<SortingState>(
    () => [{ id: sort.key, desc: sort.dir === 'desc' }],
    [sort.key, sort.dir]
  );

  const handleSortChange = useCallback(
    (columnId: string) => {
      onSort(columnId as LogSortKey);
    },
    [onSort]
  );

  const columns = useMemo<ColumnDef<ConnectionLog, unknown>[]>(
    () => [
      {
        id: 'time',
        header: '时间',
        size: 96,
        minSize: 72,
        enableSorting: true,
        cell: ({ row }) => (
          <span className="font-mono text-xs opacity-60 tabular-nums whitespace-nowrap">{row.original.time}</span>
        ),
      },
      {
        id: 'process',
        header: '进程 / PID',
        size: 170,
        minSize: 100,
        enableSorting: true,
        cell: ({ row }) => {
          const log = row.original;
          return (
            <div className="min-w-0 w-full">
              <div className="flex items-center gap-1.5 min-w-0 font-mono text-xs font-medium">
                <span className="min-w-0 flex-1 truncate" title={log.process}>
                  {log.process}
                </span>
                <button
                  type="button"
                  onClick={() => hideProcess(log.process)}
                  title={`隐藏进程「${log.process}」`}
                  aria-label={`隐藏进程 ${log.process}`}
                  className="inline-flex items-center justify-center rounded p-0.5 opacity-0 group-hover:opacity-60 hover:!opacity-100 focus-visible:opacity-100 cursor-pointer transition-opacity shrink-0"
                  style={{ color: 'inherit', background: 'none', border: 0 }}
                >
                  <EyeOff className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="text-[11px] opacity-60 tabular-nums">PID {log.pid}</span>
                <Tag
                  color={log.protocol === 'TCP' ? 'blue' : 'purple'}
                  style={{ margin: 0, fontSize: 10, lineHeight: '15px', paddingInline: 4, height: 16 }}
                >
                  {log.protocol}
                </Tag>
              </div>
            </div>
          );
        },
      },
      {
        id: 'destination',
        header: '目标地址',
        size: 220,
        minSize: 120,
        enableSorting: true,
        cell: ({ row }) => {
          const log = row.original;
          return (
            <div className="min-w-0 w-full">
              <div className="font-mono text-xs truncate" title={`${log.domain}:${log.port}`}>
                {log.domain}:{log.port}
              </div>
              <div className="text-[11px] font-mono opacity-60 truncate" title={log.ip}>{log.ip}</div>
            </div>
          );
        },
      },
      {
        id: 'action',
        header: '动作',
        size: 118,
        minSize: 84,
        enableSorting: true,
        cell: ({ row }) => {
          const log = row.original;
          if (log.action === 'REJECT') {
            return <Tag color="red" style={{ margin: 0 }}>REJECT · 阻断</Tag>;
          }
          if (log.action === 'DIRECT') {
            return <Tag color="green" style={{ margin: 0 }}>DIRECT · 直连</Tag>;
          }
          return <Tag color="blue" style={{ margin: 0 }}>PROXY · 代理</Tag>;
        },
      },
      {
        id: 'reason',
        header: '原因 / 命中规则',
        size: 200,
        minSize: 120,
        enableSorting: true,
        cell: ({ row }) => {
          const log = row.original;
          const isRejected = log.action === 'REJECT';
          return (
            <div className="flex items-center gap-1.5 text-xs min-w-0 w-full">
              {log.reasonType === 'FALLBACK' && (
                <Tag color="orange" style={{ margin: 0, flexShrink: 0 }}>
                  Fallback
                </Tag>
              )}
              <span
                className={`truncate ${isRejected ? 'text-[#cf1322]' : ''}`}
                style={!isRejected ? { color: token.colorTextSecondary } : undefined}
                title={log.reason}
              >
                {log.reason}
              </span>
            </div>
          );
        },
      },
      {
        id: 'quickAdd',
        header: '一键加规则',
        size: 156,
        minSize: 140,
        enableSorting: false,
        enableResizing: false,
        meta: { align: 'right' },
        cell: ({ row }) => {
          const log = row.original;
          const isRejected = log.action === 'REJECT';
          return (
            <div className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <Button
                size="small"
                type={isRejected ? 'primary' : 'default'}
                icon={<Plus className="w-3 h-3" />}
                onClick={() => onQuickAddRule(log, 'PROCESS')}
              >
                按进程
              </Button>
              <Button size="small" onClick={() => onQuickAddRule(log, 'DOMAIN')}>
                按域名
              </Button>
            </div>
          );
        },
      },
    ],
    [onQuickAddRule, token.colorTextSecondary]
  );

  const getLogRowStyle = useCallback(
    (log: ConnectionLog): React.CSSProperties | undefined =>
      log.action === 'REJECT' ? { backgroundColor: 'rgba(255,77,79,0.06)' } : undefined,
    []
  );

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            连接日志
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            追踪已放行与已阻断（REJECT）的连接及命中原因；若某个程序因兜底被拦截，可一键补充规则
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Tag color="red" style={{ margin: 0 }}>
            阻断 {blockedCount} 条
          </Tag>
          <Button danger icon={<Trash2 className="w-3.5 h-3.5" />} disabled={allTotalCount === 0} onClick={onClearLogs}>
            清空日志
          </Button>
        </div>
      </div>

      <Card
        className="flex-1 min-h-0 flex flex-col"
        title={
          totalCount > MAX_VISIBLE_LOGS
            ? `历史连接记录 (显示 ${visible.length} / ${totalCount})`
            : `历史连接记录 (${totalCount})`
        }
        extra={
          <div className="flex items-center gap-2 flex-nowrap shrink-0">
            {hiddenProcesses.size > 0 && (
              <Button
                type="link"
                size="small"
                onClick={clearHiddenProcesses}
                style={{ paddingInline: 2 }}
                title={`取消隐藏 ${hiddenProcesses.size} 个进程`}
              >
                取消隐藏 ({hiddenProcesses.size})
              </Button>
            )}
            <Input
              prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索进程、域名或阻断原因..."
              allowClear
              style={{ width: 224 }}
            />
            <Select
              value={actionFilter}
              onChange={setActionFilter}
              style={{ width: 224 }}
              options={[
                { value: 'ALL', label: `全部状态 (${allTotalCount})` },
                { value: 'REJECT', label: `仅阻断 / REJECT (${blockedCount})` },
                { value: 'ALLOW', label: `已放行 / PROXY / DIRECT (${Math.max(0, allTotalCount - blockedCount)})` },
              ]}
            />
          </div>
        }
        styles={{
          body: {
            padding: 0,
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
          },
        }}
      >
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <VirtualDataTable<ConnectionLog>
            tableId="logs"
            data={visible}
            columns={columns}
            getRowKey={(log) => log.id}
            estimateRowHeight={() => 54}
            sorting={tableSorting}
            onSortChange={handleSortChange}
            flexColumnId="reason"
            stickyRightColumnId="quickAdd"
            getRowStyle={getLogRowStyle}
            emptyContent={<Empty description="当前没有符合筛选条件的连接日志" />}
            footer={
              totalCount > MAX_VISIBLE_LOGS
                ? `仅显示前 ${MAX_VISIBLE_LOGS} 条（SQLite 共匹配 ${totalCount} 条），可通过搜索或筛选查询全部日志`
                : undefined
            }
          />
        </div>
      </Card>
    </div>
  );
};
