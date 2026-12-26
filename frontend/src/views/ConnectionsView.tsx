import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Drawer, Empty, Input, Popconfirm, Segmented, Select, Tag, Tooltip, useApp, useThemeToken } from '../components/ui';
import type { ColumnDef, SortingState } from '@tanstack/react-table';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  EyeOff,
  Layers,
  Pause,
  Play,
  Plus,
  Power,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  ActiveConnection,
  ConnectionLog,
  ConnectionLogDestination,
  ConnectionLogQuery,
  ConnectionsSubTab,
  TrafficPoint,
} from '../types';
import { formatBytes, formatDuration } from '../utils/format';
import { enNumericCollator, sortRows, useTableSort } from '../utils/sort';
import { VirtualDataTable } from '../components/VirtualDataTable';
import { CopyButton } from '../components/CopyButton';

type ConnectionSortKey = 'process' | 'destination' | 'rule' | 'target' | 'duration' | 'traffic';
type LogSortKey = 'time' | 'process' | 'destination' | 'action' | 'reason';

const MAX_VISIBLE_LOGS = 100;

type LogTableRow =
  | { kind: 'group'; key: string; log: ConnectionLog; expanded: boolean }
  | { kind: 'dest'; key: string; groupKey: string; log: ConnectionLog; dest: ConnectionLogDestination };

interface ActiveConnGroup {
  key: string;
  process: string;
  items: ActiveConnection[];
  pids: number[];
  protocols: string[];
  destinations: string[];
  ruleLabels: string[];
  targets: string[];
  topDestination: ActiveConnection;
  upBytes: number;
  downBytes: number;
  maxDuration: number;
  minDuration: number;
}

type ConnTableRow =
  | { kind: 'group'; key: string; group: ActiveConnGroup; expanded: boolean }
  | { kind: 'conn'; key: string; conn: ActiveConnection };

/** Stable identity for a folded log group: same process matched by the same rule + action. */
const logGroupKey = (log: ConnectionLog) =>
  `${log.process}\u0000${log.action}\u0000${log.reasonType}\u0000${log.reason}`;

const ActionTag: React.FC<{ action: string }> = ({ action }) => {
  if (action === 'REJECT') {
    return <Tag color="red" style={{ margin: 0 }}>REJECT · 阻断</Tag>;
  }
  if (action === 'DIRECT') {
    return <Tag color="green" style={{ margin: 0 }}>DIRECT · 直连</Tag>;
  }
  return <Tag color="blue" style={{ margin: 0 }}>PROXY · 代理</Tag>;
};

interface ConnectionsViewProps {
  activeTab: ConnectionsSubTab;
  connections: ActiveConnection[];
  dnsMode: string;
  upRate: number;
  downRate: number;
  totalUpBytes: number;
  totalDownBytes: number;
  trafficRange: string;
  trafficHistory: TrafficPoint[];
  livePaused: boolean;
  primaryColor: string;
  onTogglePause: () => void;
  onChangeRange: (range: string) => void;
  onCloseConn: (id: string) => Promise<void>;
  onCloseAll: () => Promise<void>;
  onKillProcess: (conn: ActiveConnection) => Promise<void>;
  onQuickAddRule: (conn: ActiveConnection) => void;
  resolveTargetLabel: (id: string) => string;
  resolveTargetColor: (id: string) => string;
  logs: ConnectionLog[];
  totalLogCount: number;
  groupTotal: number;
  allTotalLogCount: number;
  blockedCount: number;
  proxyCount: number;
  directCount: number;
  onLogQueryChange: (q: ConnectionLogQuery) => void;
  onClearLogs: () => Promise<void>;
  onQuickAddLogRule: (log: ConnectionLog, mode: 'PROCESS' | 'DOMAIN') => void;
}

export const ConnectionsView: React.FC<ConnectionsViewProps> = ({
  activeTab,
  connections,
  dnsMode,
  upRate,
  downRate,
  totalUpBytes,
  totalDownBytes,
  trafficRange,
  trafficHistory,
  livePaused,
  primaryColor,
  onTogglePause,
  onChangeRange,
  onCloseConn,
  onCloseAll,
  onKillProcess,
  onQuickAddRule,
  resolveTargetLabel,
  resolveTargetColor,
  logs,
  totalLogCount,
  groupTotal,
  allTotalLogCount,
  blockedCount,
  proxyCount,
  directCount,
  onLogQueryChange,
  onClearLogs,
  onQuickAddLogRule,
}) => {
  const { token } = useThemeToken();
  const { modal } = useApp();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<ActiveConnection | null>(null);
  const [hiddenProcesses, setHiddenProcesses] = useState<Set<string>>(() => new Set());
  // Default: shortest duration first, so newly established connections appear at the top.
  const { sort, onSort } = useTableSort<ConnectionSortKey>('duration', 'asc');
  const [expandedConnGroups, setExpandedConnGroups] = useState<Set<string>>(() => new Set());

  const toggleConnGroup = useCallback((key: string) => {
    setExpandedConnGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const onCloseConnRef = useRef(onCloseConn);
  onCloseConnRef.current = onCloseConn;
  const onKillProcessRef = useRef(onKillProcess);
  onKillProcessRef.current = onKillProcess;

  const [logSearch, setLogSearch] = useState('');
  const [logActionFilter, setLogActionFilter] = useState('ALL');
  const [hiddenLogProcesses, setHiddenLogProcesses] = useState<Set<string>>(() => new Set());
  const logSort = useTableSort<LogSortKey>('time', 'desc');
  const [expandedLogGroups, setExpandedLogGroups] = useState<Set<string>>(() => new Set());

  const toggleLogGroup = useCallback((key: string) => {
    setExpandedLogGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // Notify parent to query SQLite across all stored logs when filters change.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      onLogQueryChange({
        search: logSearch.trim(),
        action: logActionFilter,
        hiddenProcesses: Array.from(hiddenLogProcesses),
        limit: MAX_VISIBLE_LOGS,
      });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [logSearch, logActionFilter, hiddenLogProcesses, onLogQueryChange]);

  const hideLogProcess = (processName: string) => {
    setHiddenLogProcesses((prev) => {
      if (prev.has(processName)) return prev;
      const next = new Set(prev);
      next.add(processName);
      return next;
    });
  };

  const clearHiddenLogProcesses = () => {
    setHiddenLogProcesses(new Set());
  };

  // Fire quick-add actions on mouse down so a row shifting mid-click (live logs refresh)
  // cannot swallow the activation. Plain clicks (keyboard activation) are deduped below.
  const lastQuickAddPointerRef = useRef(0);
  const triggerQuickAdd = useCallback(
    (log: ConnectionLog, mode: 'PROCESS' | 'DOMAIN') => {
      lastQuickAddPointerRef.current = performance.now();
      onQuickAddLogRule(log, mode);
    },
    [onQuickAddLogRule]
  );
  const handleQuickAddMouseDown = useCallback(
    (log: ConnectionLog, mode: 'PROCESS' | 'DOMAIN') => (e: React.MouseEvent) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      triggerQuickAdd(log, mode);
    },
    [triggerQuickAdd]
  );
  const handleQuickAddClick = useCallback(
    (log: ConnectionLog, mode: 'PROCESS' | 'DOMAIN') => () => {
      if (performance.now() - lastQuickAddPointerRef.current < 500) return;
      triggerQuickAdd(log, mode);
    },
    [triggerQuickAdd]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return connections.filter((c) => {
      if (hiddenProcesses.has(c.process)) return false;
      const okQ =
        !q ||
        c.process.toLowerCase().includes(q) ||
        c.domain.toLowerCase().includes(q) ||
        c.fakeIp.includes(q) ||
        c.realIp.includes(q);
      return okQ;
    });
  }, [connections, search, hiddenProcesses]);

  const hideProcess = (processName: string) => {
    setHiddenProcesses((prev) => {
      if (prev.has(processName)) return prev;
      const next = new Set(prev);
      next.add(processName);
      return next;
    });
    if (selected?.process === processName) {
      setSelected(null);
    }
  };

  const clearHiddenProcesses = () => {
    setHiddenProcesses(new Set());
  };

  const sorted = useMemo(
    () =>
      sortRows<ActiveConnection, ConnectionSortKey>(
        filtered,
        sort,
        (c, key) => {
          switch (key) {
            case 'process':
              return `${c.process}:${String(c.pid).padStart(8, '0')}`;
            case 'destination':
              return `${c.domain}:${String(c.port).padStart(5, '0')}`;
            case 'rule':
              return c.ruleLabel || '';
            case 'target':
              return resolveTargetLabel(c.target);
            case 'duration':
              return c.durationSec;
            case 'traffic':
              return c.upBytes + c.downBytes;
          }
        },
        (a, b) => {
          const dt = b.startTimeUnix - a.startTimeUnix;
          if (dt !== 0) return dt;
          return enNumericCollator.compare(b.id, a.id);
        }
      ),
    [filtered, sort, resolveTargetLabel]
  );

  const tableSorting = useMemo<SortingState>(
    () => [{ id: sort.key, desc: sort.dir === 'desc' }],
    [sort.key, sort.dir]
  );

  const handleSortChange = useCallback(
    (columnId: string) => {
      onSort(columnId as ConnectionSortKey);
    },
    [onSort]
  );

  // Fold active connections from the same process into one expandable group row.
  const connGroups = useMemo<ActiveConnGroup[]>(() => {
    const map = new Map<string, ActiveConnection[]>();
    for (const c of sorted) {
      const list = map.get(c.process);
      if (list) list.push(c);
      else map.set(c.process, [c]);
    }
    const groups: ActiveConnGroup[] = [];
    map.forEach((items, process) => {
      const pids = Array.from(new Set(items.map((c) => c.pid))).sort((a, b) => a - b);
      const protocols = Array.from(new Set(items.map((c) => c.protocol)));
      const destinations = Array.from(new Set(items.map((c) => `${c.domain}:${c.port}`)));
      const ruleLabels = Array.from(new Set(items.map((c) => c.ruleLabel || '—')));
      const targets = Array.from(new Set(items.map((c) => c.target)));
      let top = items[0];
      let upBytes = 0;
      let downBytes = 0;
      let maxDuration = 0;
      let minDuration = Number.MAX_SAFE_INTEGER;
      for (const c of items) {
        upBytes += c.upBytes;
        downBytes += c.downBytes;
        maxDuration = Math.max(maxDuration, c.durationSec);
        minDuration = Math.min(minDuration, c.durationSec);
        if (c.upBytes + c.downBytes > top.upBytes + top.downBytes) top = c;
      }
      groups.push({
        key: process,
        process,
        items,
        pids,
        protocols,
        destinations,
        ruleLabels,
        targets,
        topDestination: top,
        upBytes,
        downBytes,
        maxDuration,
        minDuration,
      });
    });
    return groups;
  }, [sorted]);

  const sortedConnGroups = useMemo(
    () =>
      sortRows<ActiveConnGroup, ConnectionSortKey>(
        connGroups,
        sort,
        (g, key) => {
          switch (key) {
            case 'process':
              return g.process;
            case 'destination':
              return `${g.topDestination.domain}:${String(g.topDestination.port).padStart(5, '0')}`;
            case 'rule':
              return g.ruleLabels[0] || '';
            case 'target':
              return resolveTargetLabel(g.topDestination.target);
            case 'duration':
              return g.minDuration;
            case 'traffic':
              return g.upBytes + g.downBytes;
          }
        },
        (a, b) => {
          const dt = b.upBytes + b.downBytes - (a.upBytes + a.downBytes);
          if (dt !== 0) return dt;
          return enNumericCollator.compare(a.process, b.process);
        }
      ),
    [connGroups, sort, resolveTargetLabel]
  );

  const visibleConnRows = useMemo<ConnTableRow[]>(() => {
    const rows: ConnTableRow[] = [];
    for (const g of sortedConnGroups) {
      const expanded = expandedConnGroups.has(g.key);
      rows.push({ kind: 'group', key: `g:${g.key}`, group: g, expanded });
      if (!expanded) continue;
      for (const conn of g.items) {
        rows.push({ kind: 'conn', key: `c:${conn.id}`, conn });
      }
    }
    return rows;
  }, [sortedConnGroups, expandedConnGroups]);

  const columns = useMemo<ColumnDef<ConnTableRow, unknown>[]>(
    () => [
      {
        id: 'process',
        header: '进程 / PID',
        size: 200,
        minSize: 120,
        enableSorting: true,
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'group') {
            const g = item.group;
            const pidLabel = g.pids.join(' / ');
            return (
              <div className="flex items-center justify-between gap-2 min-w-0 w-full">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 font-medium font-mono text-xs">
                    <span className="inline-flex items-center justify-center shrink-0 opacity-60" aria-hidden>
                      {item.expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                    </span>
                    <Layers className="w-3.5 h-3.5 opacity-60 shrink-0" />
                    <Tooltip title={g.process}>
                      <span className="min-w-0 flex-1 truncate">
                        {g.process}
                      </span>
                    </Tooltip>
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5 pl-10 min-w-0">
                    <Tooltip title={`PID ${pidLabel}`}>
                      <span className="text-[11px] opacity-60 tabular-nums truncate">
                        {g.items.length} 个连接 · PID {pidLabel}
                      </span>
                    </Tooltip>
                    <span className="inline-flex items-center gap-1 shrink-0">
                      {g.protocols.map((p) => (
                        <Tag
                          key={p}
                          color={p === 'TCP' ? 'blue' : 'purple'}
                          style={{ margin: 0, fontSize: 10, lineHeight: '15px', paddingInline: 4, height: 16 }}
                        >
                          {p}
                        </Tag>
                      ))}
                    </span>
                  </div>
                </div>
                <Tooltip title={`隐藏进程「${g.process}」`}>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      hideProcess(g.process);
                    }}
                    aria-label={`隐藏进程 ${g.process}`}
                    className="inline-flex items-center justify-center rounded p-0.5 opacity-0 group-hover:opacity-60 hover:!opacity-100 focus-visible:opacity-100 cursor-pointer transition-opacity shrink-0"
                    style={{ color: 'inherit', background: 'none', border: 0 }}
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                  </button>
                </Tooltip>
              </div>
            );
          }
          const c = item.conn;
          return (
            <div className="flex items-center justify-between gap-2 min-w-0 w-full pl-5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 font-medium font-mono text-xs">
                  <span className="opacity-30 select-none text-[11px] leading-none shrink-0">└</span>
                  <Cpu className="w-3.5 h-3.5 opacity-50 shrink-0" />
                  <Tooltip title={c.process}>
                    <span className="min-w-0 flex-1 truncate">
                      {c.process}
                    </span>
                  </Tooltip>
                </div>
                <div className="flex items-center gap-1.5 mt-0.5 pl-8">
                  <span className="text-[11px] opacity-60 tabular-nums">PID {c.pid}</span>
                  <Tag
                    color={c.protocol === 'TCP' ? 'blue' : 'purple'}
                    style={{ margin: 0, fontSize: 10, lineHeight: '15px', paddingInline: 4, height: 16 }}
                  >
                    {c.protocol}
                  </Tag>
                </div>
              </div>
              <Tooltip title={`隐藏进程「${c.process}」`}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    hideProcess(c.process);
                  }}
                  aria-label={`隐藏进程 ${c.process}`}
                  className="inline-flex items-center justify-center rounded p-0.5 opacity-0 group-hover:opacity-60 hover:!opacity-100 focus-visible:opacity-100 cursor-pointer transition-opacity shrink-0"
                  style={{ color: 'inherit', background: 'none', border: 0 }}
                >
                  <EyeOff className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
            </div>
          );
        },
      },
      {
        id: 'destination',
        header: '目标域名与解析',
        size: 240,
        minSize: 140,
        enableSorting: true,
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'group') {
            const g = item.group;
            const top = g.topDestination;
            return (
              <div className="min-w-0 w-full">
                <div className="flex items-center gap-1.5 min-w-0 text-xs">
                  <span className="font-medium whitespace-nowrap shrink-0">{g.destinations.length} 个目标</span>
                  <Tooltip title={`${top.domain}:${top.port}`}>
                    <span className="font-mono text-[11px] opacity-60 truncate">
                      {top.domain}:{top.port}
                    </span>
                  </Tooltip>
                </div>
                <div className="text-[11px] opacity-50 mt-0.5 truncate">
                  {item.expanded ? '点击收起各连接明细' : `点击展开查看每个连接（共 ${g.items.length} 个）`}
                </div>
              </div>
            );
          }
          const c = item.conn;
          return (
            <div className="min-w-0 w-full pl-2">
              <Tooltip title={`${c.domain}:${c.port}`}>
                <div className="font-mono text-xs truncate">
                  {c.domain}:{c.port}
                </div>
              </Tooltip>
              <Tooltip title={c.fakeIp || c.realIp || undefined}>
                <div className="text-[11px] opacity-60 font-mono mt-0.5 truncate">
                  {c.fakeIp ? `Fake-IP ${c.fakeIp} → 远端解析` : dnsMode === 'local-doh' ? `DoH → ${c.realIp}` : c.realIp}
                </div>
              </Tooltip>
            </div>
          );
        },
      },
      {
        id: 'rule',
        header: '命中规则',
        size: 140,
        minSize: 80,
        enableSorting: true,
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'group') {
            const g = item.group;
            const label =
              g.ruleLabels.length > 1 ? `${g.ruleLabels[0]} 等 ${g.ruleLabels.length} 个规则` : g.ruleLabels[0] || '—';
            return (
              <div className="min-w-0 w-full">
                <Tooltip title={g.ruleLabels.join(' / ') || undefined}>
                  <div className="font-mono text-xs opacity-75 truncate w-full">
                    {label}
                  </div>
                </Tooltip>
              </div>
            );
          }
          const c = item.conn;
          return (
            <div className="min-w-0 w-full pl-2">
              <Tooltip title={c.resolutionPath ? `${c.ruleLabel} · ${c.resolutionPath}` : c.ruleLabel}>
                <div className="font-mono text-xs opacity-75 truncate w-full">
                  {c.ruleLabel}
                </div>
              </Tooltip>
              {c.subRule && (
                <Tooltip title={c.subRule}>
                  <div className="font-mono text-[10px] opacity-50 truncate w-full">
                    {c.subRule}
                  </div>
                </Tooltip>
              )}
            </div>
          );
        },
      },
      {
        id: 'target',
        header: '出口代理',
        size: 140,
        minSize: 80,
        enableSorting: true,
        cell: ({ row }) => {
          const item = row.original;
          const group = item.kind === 'group' ? item.group : null;
          const target = item.kind === 'group' ? item.group.topDestination.target : item.conn.target;
          const extra = group ? group.targets.length - 1 : 0;
          return (
            <div className={`flex items-center gap-1 min-w-0 ${item.kind === 'conn' ? 'pl-2' : ''}`}>
              <Tag
                color={resolveTargetColor(target)}
                style={{ margin: 0, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              >
                {resolveTargetLabel(target)}
              </Tag>
              {group && extra > 0 && (
                <Tooltip title={group.targets.map((t) => resolveTargetLabel(t)).join(' / ')}>
                  <span className="text-[10px] opacity-60 whitespace-nowrap shrink-0">
                    +{extra}
                  </span>
                </Tooltip>
              )}
            </div>
          );
        },
      },
      {
        id: 'duration',
        header: '连接时长',
        size: 96,
        minSize: 72,
        enableSorting: true,
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'group') {
            const g = item.group;
            return (
              <Tooltip title={`最长 ${formatDuration(g.maxDuration)} / 最短 ${formatDuration(g.minDuration)}`}>
                <span className="inline-flex items-center gap-1 font-mono text-xs opacity-75 tabular-nums whitespace-nowrap">
                  <Clock className="w-3 h-3 opacity-60" />
                  最长 {formatDuration(g.maxDuration)}
                </span>
              </Tooltip>
            );
          }
          const c = item.conn;
          return (
            <span className="inline-flex items-center gap-1 font-mono text-xs opacity-75 tabular-nums whitespace-nowrap pl-2">
              <Clock className="w-3 h-3 opacity-60" />
              {formatDuration(c.durationSec)}
            </span>
          );
        },
      },
      {
        id: 'traffic',
        header: '上行 / 下行流量',
        size: 120,
        minSize: 90,
        enableSorting: true,
        meta: { align: 'right' },
        cell: ({ row }) => {
          const item = row.original;
          const up = item.kind === 'group' ? item.group.upBytes : item.conn.upBytes;
          const down = item.kind === 'group' ? item.group.downBytes : item.conn.downBytes;
          return (
            <Tooltip title={item.kind === 'group' ? `${item.group.items.length} 个连接合计` : undefined}>
              <div className="tabular-nums text-xs whitespace-nowrap text-right">
                <div style={{ color: primaryColor }}>↑ {formatBytes(up)}</div>
                <div className="text-[#389e0d]">↓ {formatBytes(down)}</div>
              </div>
            </Tooltip>
          );
        },
      },
      {
        id: 'actions',
        header: '操作',
        size: 84,
        minSize: 76,
        enableSorting: false,
        enableResizing: false,
        meta: { align: 'right' },
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'group') {
            const g = item.group;
            if (g.pids.length !== 1) {
              return (
                <div className="inline-flex items-center justify-end w-full text-[10px] opacity-45 whitespace-nowrap">
                  {g.pids.length} 个 PID
                </div>
              );
            }
            const pid = g.pids[0];
            return (
              <div className="inline-flex items-center justify-end w-full" onClick={(e) => e.stopPropagation()}>
                <Tooltip title={`结束进程 ${g.process} (PID ${pid})`}>
                  <Button
                    type="text"
                    danger
                    size="small"
                    icon={<Power className="w-4 h-4" />}
                    onClick={() => {
                      modal.confirm({
                        title: `结束进程 ${g.process} (PID ${pid})？`,
                        content: `将断开该进程的 ${g.items.length} 个活跃连接`,
                        okText: '结束进程',
                        okButtonProps: { danger: true },
                        cancelText: '取消',
                        onOk: () => onKillProcessRef.current(g.items[0]),
                      });
                    }}
                  />
                </Tooltip>
              </div>
            );
          }
          const c = item.conn;
          return (
            <div className="inline-flex items-center gap-1 pl-2" onClick={(e) => e.stopPropagation()}>
              <Tooltip title="断开此连接">
                <Button type="text" size="small" icon={<XCircle className="w-4 h-4" />} onClick={() => onCloseConnRef.current(c.id)} />
              </Tooltip>
              <Tooltip title="结束进程">
                <Button
                  type="text"
                  danger
                  size="small"
                  icon={<Power className="w-4 h-4" />}
                  onClick={() => {
                    modal.confirm({
                      title: `结束进程 ${c.process} (PID ${c.pid})？`,
                      okText: '结束进程',
                      okButtonProps: { danger: true },
                      cancelText: '取消',
                      onOk: () => onKillProcessRef.current(c),
                    });
                  }}
                />
              </Tooltip>
            </div>
          );
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dnsMode, modal, primaryColor, resolveTargetColor, resolveTargetLabel]
  );

  const getConnRowStyle = useCallback(
    (row: ConnTableRow): React.CSSProperties | undefined => {
      if (row.kind === 'group') return undefined;
      const c = row.conn;
      if (selected?.id === c.id) return { backgroundColor: `${token.colorPrimary}12` };
      return { backgroundColor: token.colorFillQuaternary };
    },
    [selected?.id, token.colorPrimary, token.colorFillQuaternary]
  );

  const sortedLogs = useMemo(
    () =>
      sortRows<ConnectionLog, LogSortKey>(
        logs,
        logSort.sort,
        (l, key) => {
          switch (key) {
            case 'time':
              return l.time;
            case 'process':
              return `${l.process}:${String(l.pid).padStart(8, '0')}`;
            case 'destination': {
              const top = l.destinations?.[0];
              return top
                ? `${top.domain}:${String(top.port).padStart(5, '0')}`
                : `${l.domain}:${String(l.port).padStart(5, '0')}`;
            }
            case 'action':
              return l.action;
            case 'reason':
              return l.reason;
          }
        },
        (a, b) => enNumericCollator.compare(b.id, a.id)
      ),
    [logs, logSort.sort]
  );

  const visibleLogs = useMemo(() => sortedLogs.slice(0, MAX_VISIBLE_LOGS), [sortedLogs]);

  // Flatten visible groups + expanded destination rows into the virtual table's row list.
  const visibleLogRows = useMemo<LogTableRow[]>(() => {
    const rows: LogTableRow[] = [];
    for (const log of visibleLogs) {
      const gk = logGroupKey(log);
      const expanded = expandedLogGroups.has(gk);
      rows.push({ kind: 'group', key: `g:${gk}`, log, expanded });
      if (!expanded) continue;
      const dests = [...(log.destinations || [])].sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        return (b.time || '').localeCompare(a.time || '');
      });
      for (const dest of dests) {
        rows.push({
          kind: 'dest',
          key: `d:${gk}:${dest.domain}:${dest.port}:${dest.protocol}`,
          groupKey: gk,
          log,
          dest,
        });
      }
    }
    return rows;
  }, [visibleLogs, expandedLogGroups]);

  const logTableSorting = useMemo<SortingState>(
    () => [{ id: logSort.sort.key, desc: logSort.sort.dir === 'desc' }],
    [logSort.sort.key, logSort.sort.dir]
  );

  const handleLogSortChange = useCallback(
    (columnId: string) => {
      logSort.onSort(columnId as LogSortKey);
    },
    [logSort]
  );

  const logColumns = useMemo<ColumnDef<LogTableRow, unknown>[]>(
    () => [
      {
        id: 'time',
        header: '时间',
        size: 112,
        minSize: 96,
        enableSorting: true,
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'dest') {
            const d = item.dest;
            return (
              <div className="flex items-center gap-1 min-w-0 pl-2">
                <span className="opacity-30 select-none text-[11px] leading-none shrink-0">└</span>
                <Tooltip title={`该目标地址共 ${d.count} 次，首次出现 ${d.firstTime || d.time || ''}`}>
                  <div className="flex flex-col min-w-0">
                    <span className="font-mono text-xs opacity-70 tabular-nums whitespace-nowrap">{d.time}</span>
                    <span
                      className="text-[10px] font-medium tabular-nums leading-tight whitespace-nowrap"
                      style={{ color: token.colorPrimary }}
                    >
                      ×{d.count} 次
                    </span>
                  </div>
                </Tooltip>
              </div>
            );
          }
          const log = item.log;
          const count = log.count ?? 1;
          const firstTime = log.firstTime || log.time;
          return (
            <Tooltip title={count > 1 ? `已合并 ${count} 条同进程、同命中规则日志，首次出现 ${firstTime}` : '点击展开/收起各域名次数'}>
              <div className="flex items-center gap-1 min-w-0">
                <span className="inline-flex items-center justify-center shrink-0 opacity-55" aria-hidden>
                  {item.expanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                </span>
                <div className="flex flex-col min-w-0">
                  <span className="font-mono text-xs opacity-60 tabular-nums whitespace-nowrap">{log.time}</span>
                  {count > 1 && (
                    <span
                      className="text-[10px] font-medium tabular-nums leading-tight whitespace-nowrap"
                      style={{ color: token.colorPrimary }}
                    >
                      ×{count} 次
                    </span>
                  )}
                </div>
              </div>
            </Tooltip>
          );
        },
      },
      {
        id: 'process',
        header: '进程 / PID',
        size: 170,
        minSize: 100,
        enableSorting: true,
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'dest') {
            return (
              <div className="flex items-center gap-1.5 min-w-0 w-full pl-2">
                <Tooltip title={item.log.process}>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs opacity-55">
                    {item.log.process}
                  </span>
                </Tooltip>
                <Tag
                  color={item.dest.protocol === 'TCP' ? 'blue' : 'purple'}
                  style={{ margin: 0, fontSize: 10, lineHeight: '15px', paddingInline: 4, height: 16 }}
                >
                  {item.dest.protocol}
                </Tag>
              </div>
            );
          }
          const log = item.log;
          return (
            <div className="min-w-0 w-full">
              <div className="flex items-center gap-1.5 min-w-0 font-mono text-xs font-medium">
                <Tooltip title={log.process}>
                  <span className="min-w-0 flex-1 truncate">
                    {log.process}
                  </span>
                </Tooltip>
                <Tooltip title={`隐藏进程「${log.process}」`}>
                  <button
                    type="button"
                    onClick={() => hideLogProcess(log.process)}
                    aria-label={`隐藏进程 ${log.process}`}
                    className="inline-flex items-center justify-center rounded p-0.5 opacity-0 group-hover:opacity-60 hover:!opacity-100 focus-visible:opacity-100 cursor-pointer transition-opacity shrink-0"
                    style={{ color: 'inherit', background: 'none', border: 0 }}
                  >
                    <EyeOff className="w-3.5 h-3.5" />
                  </button>
                </Tooltip>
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
          const item = row.original;
          if (item.kind === 'dest') {
            const d = item.dest;
            return (
              <div className="min-w-0 w-full pl-2">
                <Tooltip title={`${d.domain}:${d.port}`}>
                  <div className="font-mono text-xs truncate">
                    {d.domain}:{d.port}
                  </div>
                </Tooltip>
                <Tooltip title={d.ip || undefined}>
                  <div className="text-[11px] font-mono opacity-60 truncate">
                    {d.ip}
                  </div>
                </Tooltip>
              </div>
            );
          }
          const log = item.log;
          const dests = log.destinations || [];
          const top = dests[0];
          if (!top) {
            return (
              <div className="min-w-0 w-full">
                <Tooltip title={`${log.domain}:${log.port}`}>
                  <div className="font-mono text-xs truncate">
                    {log.domain}:{log.port}
                  </div>
                </Tooltip>
                <Tooltip title={log.ip || undefined}>
                  <div className="text-[11px] font-mono opacity-60 truncate">
                    {log.ip}
                  </div>
                </Tooltip>
              </div>
            );
          }
          const total = dests.reduce((sum, d) => sum + d.count, 0);
          return (
            <div className="min-w-0 w-full">
              <div className="flex items-center gap-1.5 min-w-0 text-xs">
                <span className="font-medium whitespace-nowrap shrink-0">{dests.length} 个目标</span>
                <Tooltip title={`${top.domain}:${top.port}（×${top.count}）`}>
                  <span className="font-mono text-[11px] opacity-60 truncate">
                    {top.domain}:{top.port} ×{top.count}
                  </span>
                </Tooltip>
              </div>
              <div className="text-[11px] opacity-50 mt-0.5 truncate">
                {item.expanded ? '点击收起域名明细' : `点击展开查看各域名次数（共 ${total} 次）`}
              </div>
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
          const item = row.original;
          const action = item.kind === 'dest' ? item.dest.action || item.log.action : item.log.action;
          return <ActionTag action={action} />;
        },
      },
      {
        id: 'reason',
        header: '原因 / 命中规则',
        size: 200,
        minSize: 120,
        enableSorting: true,
        cell: ({ row }) => {
          const item = row.original;
          const log = item.log;
          const isChild = item.kind === 'dest';
          const isRejected = log.action === 'REJECT';
          return (
            <div className={`flex items-center gap-1.5 text-xs min-w-0 w-full ${isChild ? 'pl-2' : ''}`}>
              {log.reasonType === 'FALLBACK' && (
                <Tag color="orange" style={{ margin: 0, flexShrink: 0 }}>
                  Fallback
                </Tag>
              )}
              <Tooltip title={log.reason || undefined}>
                <span
                  className={`truncate ${isRejected && !isChild ? 'text-[#cf1322]' : ''}`}
                  style={!isRejected || isChild ? { color: token.colorTextSecondary } : undefined}
                >
                  {log.reason}
                </span>
              </Tooltip>
            </div>
          );
        },
      },
      {
        id: 'quickAdd',
        header: '一键加规则',
        size: 132,
        minSize: 120,
        enableSorting: false,
        enableResizing: false,
        meta: { align: 'right' },
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'dest') {
            const d = item.dest;
            const destLog: ConnectionLog = { ...item.log, domain: d.domain, port: d.port };
            return (
              <div className="inline-flex items-center gap-1.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                <Button
                  size="small"
                  icon={<Plus className="w-3 h-3" />}
                  onMouseDown={handleQuickAddMouseDown(destLog, 'DOMAIN')}
                  onClick={handleQuickAddClick(destLog, 'DOMAIN')}
                >
                  按域名
                </Button>
              </div>
            );
          }
          const log = item.log;
          return (
            <div className="inline-flex items-center gap-1.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
              <Button
                size="small"
                icon={<Plus className="w-3 h-3" />}
                onMouseDown={handleQuickAddMouseDown(log, 'PROCESS')}
                onClick={handleQuickAddClick(log, 'PROCESS')}
              >
                添加规则
              </Button>
            </div>
          );
        },
      },
    ],
    [handleQuickAddClick, handleQuickAddMouseDown, token.colorPrimary, token.colorTextSecondary]
  );

  const getLogRowStyle = useCallback(
    (row: LogTableRow): React.CSSProperties | undefined => {
      if (row.kind === 'dest') {
        return { backgroundColor: token.colorFillQuaternary };
      }
      return row.log.action === 'REJECT' ? { backgroundColor: 'rgba(255,77,79,0.06)' } : undefined;
    },
    [token.colorFillQuaternary]
  );

  const logSummaryLabel =
    groupTotal > MAX_VISIBLE_LOGS
      ? `连接日志 (显示 ${visibleLogs.length} / ${groupTotal} 组 · ${totalLogCount} 条)`
      : `连接日志 (${groupTotal} 组 · ${totalLogCount} 条)`;

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="shrink-0 flex items-center justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            {activeTab === 'active' ? '活跃连接' : '连接日志'}
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            {activeTab === 'active'
              ? '实时观测 TUN + gVisor 拦截的活跃连接与上下行流量吞吐趋势'
              : '追踪历史放行与阻断（REJECT）记录，同进程同命中规则自动合并，支持一键创建规则'}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {activeTab === 'active' ? (
            <>
              <Button icon={livePaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />} onClick={onTogglePause}>
                {livePaused ? '恢复刷新' : '暂停刷新'}
              </Button>
              <Popconfirm title="确认断开全部活跃连接？" onConfirm={onCloseAll} disabled={connections.length === 0}>
                <Button danger icon={<XCircle className="w-3.5 h-3.5" />} disabled={connections.length === 0}>
                  断开全部
                </Button>
              </Popconfirm>
            </>
          ) : (
            <Button danger icon={<Trash2 className="w-3.5 h-3.5" />} disabled={allTotalLogCount === 0} onClick={onClearLogs}>
              清空日志
            </Button>
          )}
        </div>
      </div>

      {/* Unified KPI Surface + Flat AreaChart */}
      {activeTab === 'active' && (
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch shrink-0">
        <div className="rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 grid grid-cols-2 gap-x-5 gap-y-3 content-between">
          <div>
            <div className="text-xs" style={{ color: token.colorTextSecondary }}>
              当前活跃连接
            </div>
            <div className="text-2xl font-semibold mt-1 tabular-nums leading-tight" style={{ color: token.colorText }}>
              {connections.length}
            </div>
            <div className="text-[11px] text-emerald-600 dark:text-emerald-400 mt-0.5">gVisor Netstack</div>
          </div>
          <div>
            <div className="text-xs" style={{ color: token.colorTextSecondary }}>
              实时总速率
            </div>
            <div className="text-sm font-semibold mt-1.5 tabular-nums flex items-center gap-1" style={{ color: primaryColor }}>
              <ArrowUpRight className="w-3.5 h-3.5" />
              {formatBytes(upRate)}/s
            </div>
            <div className="text-sm font-semibold text-emerald-600 dark:text-emerald-400 mt-0.5 tabular-nums flex items-center gap-1">
              <ArrowDownLeft className="w-3.5 h-3.5" />
              {formatBytes(downRate)}/s
            </div>
          </div>
          <div>
            <div className="text-xs" style={{ color: token.colorTextSecondary }}>
              累计上行流量
            </div>
            <div className="text-lg font-semibold mt-1 tabular-nums leading-tight" style={{ color: token.colorText }}>
              {formatBytes(totalUpBytes)}
            </div>
          </div>
          <div>
            <div className="text-xs" style={{ color: token.colorTextSecondary }}>
              累计下行流量
            </div>
            <div className="text-lg font-semibold mt-1 tabular-nums leading-tight" style={{ color: token.colorText }}>
              {formatBytes(totalDownBytes)}
            </div>
          </div>
        </div>

        <div className="lg:col-span-2 h-full flex flex-col rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-3.5 gap-2">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-[13px] font-semibold" style={{ color: token.colorText }}>
              实时吞吐趋势 (KB/s)
            </span>
            <div className="flex items-center gap-3 text-xs flex-wrap">
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ backgroundColor: primaryColor }} />
                上行
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" />
                下行
              </span>
              <Segmented
                size="small"
                value={trafficRange}
                onChange={(v) => onChangeRange(String(v))}
                options={[
                  { value: '1m', label: '1分钟' },
                  { value: '5m', label: '5分钟' },
                  { value: '15m', label: '15分钟' },
                  { value: '1h', label: '1小时' },
                ]}
              />
            </div>
          </div>
          {trafficHistory.length === 0 ? (
            <div className="flex-1 min-h-[112px] w-full flex items-center justify-center text-xs text-[var(--text-tertiary)]">
              开启 TUN 后将实时绘制上下行吞吐趋势
            </div>
          ) : (
            <div className="flex-1 min-h-[112px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={trafficHistory} margin={{ top: 4, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={token.colorBorderSecondary} />
                  <XAxis dataKey="time" tick={{ fontSize: 10, fill: token.colorTextSecondary }} />
                  <YAxis tick={{ fontSize: 10, fill: token.colorTextSecondary }} />
                  <RechartsTooltip
                    contentStyle={{
                      fontSize: '12px',
                      borderRadius: '6px',
                      backgroundColor: token.colorBgElevated,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      color: token.colorText,
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="down"
                    name="下行 (KB/s)"
                    stroke="#52c41a"
                    fill="#52c41a"
                    fillOpacity={0.14}
                    strokeWidth={2}
                    isAnimationActive={false}
                  />
                  <Area
                    type="monotone"
                    dataKey="up"
                    name="上行 (KB/s)"
                    stroke={primaryColor}
                    fill={primaryColor}
                    fillOpacity={0.16}
                    strokeWidth={2}
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
      )}

      {/* Borderless Toolbar */}
      <div className="shrink-0 flex items-center justify-between gap-2 flex-wrap">
        {activeTab === 'active' ? (
          <>
            <div className="flex items-center gap-2 flex-wrap">
              <Input
                prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索进程、域名、Fake-IP..."
                allowClear
                style={{ width: 220 }}
              />
              {hiddenProcesses.size > 0 && (
                <Tooltip title={`取消隐藏 ${hiddenProcesses.size} 个进程`}>
                  <Button
                    type="link"
                    size="small"
                    onClick={clearHiddenProcesses}
                    style={{ paddingInline: 2 }}
                  >
                    取消隐藏 ({hiddenProcesses.size})
                  </Button>
                </Tooltip>
              )}
            </div>
            <span className="text-xs text-[var(--text-tertiary)] tabular-nums shrink-0">
              {filtered.length} 个活跃连接
            </span>
          </>
        ) : (
          <>
            <div className="flex items-center gap-2 flex-wrap">
              <Input
                prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="搜索进程、域名或阻断原因..."
                allowClear
                style={{ width: 250 }}
              />
              <Select
                value={logActionFilter}
                onChange={setLogActionFilter}
                style={{ width: 200 }}
                options={[
                  { value: 'ALL', label: `全部状态 (${allTotalLogCount})` },
                  { value: 'REJECT', label: `仅阻断 / REJECT (${blockedCount})` },
                  { value: 'PROXY', label: `仅代理 / PROXY (${proxyCount})` },
                  { value: 'DIRECT', label: `仅直连 / DIRECT (${directCount})` },
                ]}
              />
              {hiddenLogProcesses.size > 0 && (
                <Tooltip title={`取消隐藏 ${hiddenLogProcesses.size} 个进程`}>
                  <Button
                    type="link"
                    size="small"
                    onClick={clearHiddenLogProcesses}
                    style={{ paddingInline: 2 }}
                  >
                    取消隐藏 ({hiddenLogProcesses.size})
                  </Button>
                </Tooltip>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-xs text-[var(--text-tertiary)] tabular-nums shrink-0">
              {blockedCount > 0 && (
                <>
                  <span className="text-rose-600 dark:text-rose-400 font-medium">
                    阻断 {blockedCount}
                  </span>
                  <span className="opacity-35 select-none">·</span>
                </>
              )}
              <span>
                {groupTotal > MAX_VISIBLE_LOGS
                  ? `显示 ${visibleLogs.length} / ${groupTotal} 组 · ${totalLogCount} 条`
                  : `${groupTotal} 组 · ${totalLogCount} 条`}
              </span>
            </div>
          </>
        )}
      </div>

      {/* Flat Table Frame */}
      <div className="flex-1 min-h-0 flex flex-col rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/40 overflow-hidden">
        {activeTab === 'active' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <VirtualDataTable<ConnTableRow>
              tableId="connections"
              data={visibleConnRows}
              columns={columns}
              getRowKey={(row) => row.key}
              estimateRowHeight={() => 54}
              sorting={tableSorting}
              onSortChange={handleSortChange}
              flexColumnId="destination"
              stickyRightColumnId="actions"
              onRowClick={(row) => {
                if (row.kind === 'group') toggleConnGroup(row.group.key);
                else setSelected(row.conn);
              }}
              getRowStyle={getConnRowStyle}
              emptyContent={<Empty description="当前没有活跃连接（开启 TUN 后将自动实时采集）" />}
            />
          </div>
        )}

        {activeTab === 'logs' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <VirtualDataTable<LogTableRow>
              tableId="logs"
              data={visibleLogRows}
              columns={logColumns}
              getRowKey={(row) => row.key}
              estimateRowHeight={() => 54}
              sorting={logTableSorting}
              onSortChange={handleLogSortChange}
              flexColumnId="reason"
              stickyRightColumnId="quickAdd"
              onRowClick={(row) => {
                if (row.kind === 'group') toggleLogGroup(logGroupKey(row.log));
              }}
              getRowProps={(row) => (row.kind === 'dest' ? { style: { cursor: 'default' } } : undefined)}
              getRowStyle={getLogRowStyle}
              emptyContent={<Empty description="当前没有符合筛选条件的连接日志" />}
              footer={
                groupTotal > MAX_VISIBLE_LOGS
                  ? `仅显示前 ${MAX_VISIBLE_LOGS} 组（共匹配 ${groupTotal} 组 / ${totalLogCount} 条日志），同进程同命中规则已合并，可通过搜索或筛选缩小范围`
                  : totalLogCount > 0
                    ? `同进程同命中规则的日志已合并为组（共 ${groupTotal} 组 / ${totalLogCount} 条），点击组行可展开查看各目标域名次数`
                    : undefined
              }
            />
          </div>
        )}
      </div>

      <Drawer
        open={Boolean(selected)}
        title={
          selected ? (
            <div>
              <div className="text-[15px] font-semibold">连接链路详情</div>
              <div className="text-xs font-mono opacity-60 font-normal inline-flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {selected.process} (PID {selected.pid})
                </span>
              </div>
            </div>
          ) : null
        }
        onClose={() => setSelected(null)}
        size="default"
      >
        {selected && (
          <div className="space-y-4 text-xs">
            <div className="p-3 rounded-[8px] space-y-2 font-mono bg-zinc-50/90 dark:bg-white/[0.03]">
              <div className="flex justify-between items-center gap-2">
                <span className="opacity-60 shrink-0">进程名</span>
                <span className="inline-flex items-center gap-1.5 font-medium min-w-0">
                  <Cpu className="w-3.5 h-3.5 opacity-60 shrink-0" />
                  <span className="truncate">{selected.process}</span>
                  <CopyButton text={selected.process} label="复制进程名" />
                </span>
              </div>
              <div className="flex justify-between items-center gap-2">
                <span className="opacity-60 shrink-0">目标域名</span>
                <span className="inline-flex items-center gap-1.5 font-medium min-w-0">
                  <Tooltip title={`${selected.domain}:${selected.port}`}>
                    <span className="truncate">
                      {selected.domain}:{selected.port}
                    </span>
                  </Tooltip>
                  <CopyButton text={selected.domain} label="复制域名" />
                </span>
              </div>
              <div className="flex justify-between">
                <span className="opacity-60">传输协议</span>
                <span>{selected.protocol} (gVisor)</span>
              </div>
              <div className="flex justify-between">
                <span className="opacity-60">Fake-IP 映射</span>
                <span style={{ color: primaryColor }}>{selected.fakeIp || '—'}</span>
              </div>
              <div className="flex justify-between">
                <span className="opacity-60">真实 IP</span>
                <span>{selected.realIp || '远端解析'}</span>
              </div>
              <div className="flex justify-between">
                <span className="opacity-60">命中规则</span>
                <span>{selected.ruleLabel}</span>
              </div>
              {selected.subRule && (
                <div className="flex justify-between gap-2">
                  <span className="opacity-60 shrink-0">订阅规则</span>
                  <span className="font-mono text-right break-all">{selected.subRule}</span>
                </div>
              )}
              {selected.resolutionPath && (
                <div className="flex justify-between gap-2">
                  <span className="opacity-60 shrink-0">决策路径</span>
                  <span className="text-right break-all">{selected.resolutionPath}</span>
                </div>
              )}
              <div className="flex justify-between items-center">
                <span className="opacity-60">出口代理</span>
                <Tag color={resolveTargetColor(selected.target)} style={{ margin: 0 }}>
                  {resolveTargetLabel(selected.target)}
                </Tag>
              </div>
            </div>

            <div className="space-y-2">
              <div className="font-medium opacity-85">TUN + gVisor 处理路径</div>
              <div className="space-y-1.5 text-[11px] font-mono">
                <div className="p-2 rounded bg-zinc-50/90 dark:bg-white/[0.03]">
                  1. {selected.process} 发起 Socket 连接
                </div>
                <div className="p-2 rounded bg-zinc-50/90 dark:bg-white/[0.03]">
                  2. TUN 虚拟网卡拦截 L3 数据包 → gVisor Netstack
                </div>
                <div className="p-2 rounded" style={{ backgroundColor: `${token.colorPrimary}18`, color: primaryColor }}>
                  3.{' '}
                  {selected.fakeIp
                    ? `查 Fake-IP 表 (${selected.fakeIp} → ${selected.domain})`
                    : `直连 / DoH 地址 (${selected.realIp || selected.domain})`}
                </div>
                <div className="p-2 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                  4. 命中 {selected.ruleLabel}
                  {selected.subRule ? ` → ${selected.subRule}` : ''}
                  {' → '}
                  经 {selected.resolutionPath || resolveTargetLabel(selected.target)} 转发
                </div>
              </div>
            </div>

            <div className="flex gap-2 pt-2">
              <Button
                className="flex-1"
                onClick={() => {
                  const c = selected;
                  setSelected(null);
                  onQuickAddRule(c);
                }}
              >
                新建规则
              </Button>
              <Button
                danger
                className="flex-1"
                onClick={async () => {
                  await onCloseConn(selected.id);
                  setSelected(null);
                }}
              >
                断开此连接
              </Button>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
};
