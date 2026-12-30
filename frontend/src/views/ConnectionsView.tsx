import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Drawer, Empty, Input, Popconfirm, Segmented, Select, Tag, useApp, useThemeToken } from '../components/ui';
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
  RotateCcw,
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
import { useI18n } from '../i18n';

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

const TrafficChartCard: React.FC<{
  trafficHistory: TrafficPoint[];
  trafficRange: string;
  primaryColor: string;
  onChangeRange: (range: string) => void;
}> = React.memo(({ trafficHistory, trafficRange, primaryColor, onChangeRange }) => {
  const { token } = useThemeToken();
  const { t } = useI18n();
  return (
    <div className="lg:col-span-2 h-full flex flex-col rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-3.5 gap-2">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <span className="text-[13px] font-semibold" style={{ color: token.colorText }}>
          {t('conn.chartTitle')}
        </span>
        <div className="flex items-center gap-3 text-xs flex-wrap">
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ backgroundColor: primaryColor }} />
            {t('conn.up')}
          </span>
          <span className="flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" />
            {t('conn.down')}
          </span>
          <Segmented
            size="small"
            value={trafficRange}
            onChange={(v) => onChangeRange(String(v))}
            options={[
              { value: '1m', label: t('conn.range1m') },
              { value: '5m', label: t('conn.range5m') },
              { value: '15m', label: t('conn.range15m') },
              { value: '1h', label: t('conn.range1h') },
            ]}
          />
        </div>
      </div>
      {trafficHistory.length === 0 ? (
        <div className="flex-1 min-h-[112px] w-full flex items-center justify-center text-xs text-[var(--text-tertiary)]">
          {t('conn.chartEmpty')}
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
                name={t('conn.downRateUnit')}
                stroke="#52c41a"
                fill="#52c41a"
                fillOpacity={0.14}
                strokeWidth={2}
                isAnimationActive={false}
              />
              <Area
                type="monotone"
                dataKey="up"
                name={t('conn.upRateUnit')}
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
  );
});

const ActionTag: React.FC<{ action: string }> = ({ action }) => {
  const { t } = useI18n();
  if (action === 'REJECT') {
    return <Tag color="red" style={{ margin: 0 }}>{t('conn.tagReject')}</Tag>;
  }
  if (action === 'DIRECT') {
    return <Tag color="green" style={{ margin: 0 }}>{t('conn.tagDirect')}</Tag>;
  }
  return <Tag color="blue" style={{ margin: 0 }}>{t('conn.tagProxy')}</Tag>;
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
  onResetTrafficStats: () => Promise<void>;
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
  onResetTrafficStats,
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
  const { t } = useI18n();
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

  // Fold active connections from the same process into one expandable group row in a single pass.
  const connGroups = useMemo<ActiveConnGroup[]>(() => {
    interface Acc {
      process: string;
      items: ActiveConnection[];
      pidSet: Set<number>;
      protoSet: Set<string>;
      destSet: Set<string>;
      ruleSet: Set<string>;
      targetSet: Set<string>;
      top: ActiveConnection;
      upBytes: number;
      downBytes: number;
      maxDuration: number;
      minDuration: number;
    }
    const map = new Map<string, Acc>();
    for (const c of filtered) {
      let acc = map.get(c.process);
      if (!acc) {
        acc = {
          process: c.process,
          items: [],
          pidSet: new Set(),
          protoSet: new Set(),
          destSet: new Set(),
          ruleSet: new Set(),
          targetSet: new Set(),
          top: c,
          upBytes: 0,
          downBytes: 0,
          maxDuration: 0,
          minDuration: Number.MAX_SAFE_INTEGER,
        };
        map.set(c.process, acc);
      }
      acc.items.push(c);
      acc.pidSet.add(c.pid);
      acc.protoSet.add(c.protocol);
      acc.destSet.add(`${c.domain}:${c.port}`);
      acc.ruleSet.add(c.ruleLabel || '—');
      acc.targetSet.add(c.target);
      acc.upBytes += c.upBytes;
      acc.downBytes += c.downBytes;
      if (c.durationSec > acc.maxDuration) acc.maxDuration = c.durationSec;
      if (c.durationSec < acc.minDuration) acc.minDuration = c.durationSec;
      if (c.upBytes + c.downBytes > acc.top.upBytes + acc.top.downBytes) acc.top = c;
    }
    const groups: ActiveConnGroup[] = [];
    map.forEach((acc) => {
      groups.push({
        key: acc.process,
        process: acc.process,
        items: acc.items,
        pids: Array.from(acc.pidSet).sort((a, b) => a - b),
        protocols: Array.from(acc.protoSet),
        destinations: Array.from(acc.destSet),
        ruleLabels: Array.from(acc.ruleSet),
        targets: Array.from(acc.targetSet),
        topDestination: acc.top,
        upBytes: acc.upBytes,
        downBytes: acc.downBytes,
        maxDuration: acc.maxDuration,
        minDuration: acc.minDuration,
      });
    });
    return groups;
  }, [filtered]);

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
      // Sort child connections only when the group is expanded.
      const items = sortRows<ActiveConnection, ConnectionSortKey>(
        g.items,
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
      );
      for (const conn of items) {
        rows.push({ kind: 'conn', key: `c:${conn.id}`, conn });
      }
    }
    return rows;
  }, [sortedConnGroups, expandedConnGroups, sort, resolveTargetLabel]);

  const columns = useMemo<ColumnDef<ConnTableRow, unknown>[]>(
    () => [
      {
        id: 'process',
        header: t('conn.colProcess'),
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
                    <span className="min-w-0 flex-1 truncate" title={g.process}>
                      {g.process}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 mt-0.5 pl-10 min-w-0">
                    <span
                      className="text-[11px] opacity-60 tabular-nums truncate"
                      title={`PID ${pidLabel}`}
                    >
                      {t('conn.groupConnCount', { n: g.items.length, pid: pidLabel })}
                    </span>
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
                <button
                  type="button"
                  title={t('conn.hideProcess', { process: g.process })}
                  onClick={(e) => {
                    e.stopPropagation();
                    hideProcess(g.process);
                  }}
                  aria-label={t('conn.hideProcessAria', { process: g.process })}
                  className="inline-flex items-center justify-center rounded p-0.5 opacity-0 group-hover:opacity-60 hover:!opacity-100 focus-visible:opacity-100 cursor-pointer transition-opacity shrink-0"
                  style={{ color: 'inherit', background: 'none', border: 0 }}
                >
                  <EyeOff className="w-3.5 h-3.5" />
                </button>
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
                  <span className="min-w-0 flex-1 truncate" title={c.process}>
                    {c.process}
                  </span>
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
              <button
                type="button"
                title={t('conn.hideProcess', { process: c.process })}
                onClick={(e) => {
                  e.stopPropagation();
                  hideProcess(c.process);
                }}
                aria-label={t('conn.hideProcessAria', { process: c.process })}
                className="inline-flex items-center justify-center rounded p-0.5 opacity-0 group-hover:opacity-60 hover:!opacity-100 focus-visible:opacity-100 cursor-pointer transition-opacity shrink-0"
                style={{ color: 'inherit', background: 'none', border: 0 }}
              >
                <EyeOff className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        },
      },
      {
        id: 'destination',
        header: t('conn.colDest'),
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
                  <span className="font-medium whitespace-nowrap shrink-0">{t('conn.destCount', { n: g.destinations.length })}</span>
                  <span className="font-mono text-[11px] opacity-60 truncate" title={`${top.domain}:${top.port}`}>
                    {top.domain}:{top.port}
                  </span>
                </div>
                <div className="text-[11px] opacity-50 mt-0.5 truncate">
                  {item.expanded ? t('conn.collapseConns') : t('conn.expandConns', { n: g.items.length })}
                </div>
              </div>
            );
          }
          const c = item.conn;
          return (
            <div className="min-w-0 w-full pl-2">
              <div className="font-mono text-xs truncate" title={`${c.domain}:${c.port}`}>
                {c.domain}:{c.port}
              </div>
              <div
                className="text-[11px] opacity-60 font-mono mt-0.5 truncate"
                title={c.fakeIp || c.realIp || undefined}
              >
                {c.fakeIp
                  ? t('conn.fakeIpRemote', { ip: c.fakeIp })
                  : dnsMode === 'local-doh'
                    ? t('conn.dohResolved', { ip: c.realIp })
                    : c.realIp}
              </div>
            </div>
          );
        },
      },
      {
        id: 'rule',
        header: t('conn.colRule'),
        size: 140,
        minSize: 80,
        enableSorting: true,
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'group') {
            const g = item.group;
            const label =
              g.ruleLabels.length > 1
                ? t('conn.multiRules', { first: g.ruleLabels[0], n: g.ruleLabels.length })
                : g.ruleLabels[0] || '—';
            return (
              <div className="min-w-0 w-full">
                <div
                  className="font-mono text-xs opacity-75 truncate w-full"
                  title={g.ruleLabels.join(' / ') || undefined}
                >
                  {label}
                </div>
              </div>
            );
          }
          const c = item.conn;
          return (
            <div className="min-w-0 w-full pl-2">
              <div
                className="font-mono text-xs opacity-75 truncate w-full"
                title={c.resolutionPath ? `${c.ruleLabel} · ${c.resolutionPath}` : c.ruleLabel}
              >
                {c.ruleLabel}
              </div>
              {c.subRule && (
                <div className="font-mono text-[10px] opacity-50 truncate w-full" title={c.subRule}>
                  {c.subRule}
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: 'target',
        header: t('conn.colTarget'),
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
                <span
                  className="text-[10px] opacity-60 whitespace-nowrap shrink-0"
                  title={group.targets.map((t) => resolveTargetLabel(t)).join(' / ')}
                >
                  +{extra}
                </span>
              )}
            </div>
          );
        },
      },
      {
        id: 'duration',
        header: t('conn.colDuration'),
        size: 96,
        minSize: 72,
        enableSorting: true,
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'group') {
            const g = item.group;
            return (
              <span
                className="inline-flex items-center gap-1 font-mono text-xs opacity-75 tabular-nums whitespace-nowrap"
                title={t('conn.durationRange', { max: formatDuration(g.maxDuration), min: formatDuration(g.minDuration) })}
              >
                <Clock className="w-3 h-3 opacity-60" />
                {t('conn.durationMax', { max: formatDuration(g.maxDuration) })}
              </span>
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
        header: t('conn.colTraffic'),
        size: 120,
        minSize: 90,
        enableSorting: true,
        meta: { align: 'right' },
        cell: ({ row }) => {
          const item = row.original;
          const up = item.kind === 'group' ? item.group.upBytes : item.conn.upBytes;
          const down = item.kind === 'group' ? item.group.downBytes : item.conn.downBytes;
          return (
            <div
              className="tabular-nums text-xs whitespace-nowrap text-right"
              title={item.kind === 'group' ? t('conn.trafficSumTip', { n: item.group.items.length }) : undefined}
            >
              <div style={{ color: primaryColor }}>↑ {formatBytes(up)}</div>
              <div className="text-[#389e0d]">↓ {formatBytes(down)}</div>
            </div>
          );
        },
      },
      {
        id: 'actions',
        header: t('conn.colActions'),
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
                  {t('conn.pidCount', { n: g.pids.length })}
                </div>
              );
            }
            const pid = g.pids[0];
            return (
              <div className="inline-flex items-center justify-end w-full" onClick={(e) => e.stopPropagation()}>
                <Button
                  type="text"
                  danger
                  size="small"
                  title={t('conn.killProcessTip', { process: g.process, pid })}
                  icon={<Power className="w-4 h-4" />}
                  onClick={() => {
                    modal.confirm({
                      title: t('conn.killProcessTitle', { process: g.process, pid }),
                      content: t('conn.killProcessDesc', { n: g.items.length }),
                      okText: t('conn.killProcessOk'),
                      okButtonProps: { danger: true },
                      cancelText: t('common.cancel'),
                      onOk: () => onKillProcessRef.current(g.items[0]),
                    });
                  }}
                />
              </div>
            );
          }
          const c = item.conn;
          return (
            <div className="inline-flex items-center gap-1 pl-2" onClick={(e) => e.stopPropagation()}>
              <Button
                type="text"
                size="small"
                title={t('conn.closeConnTip')}
                icon={<XCircle className="w-4 h-4" />}
                onClick={() => onCloseConnRef.current(c.id)}
              />
              <Button
                type="text"
                danger
                size="small"
                title={t('conn.killProcessShort')}
                icon={<Power className="w-4 h-4" />}
                onClick={() => {
                  modal.confirm({
                    title: t('conn.killProcessTitle', { process: c.process, pid: c.pid }),
                    okText: t('conn.killProcessOk'),
                    okButtonProps: { danger: true },
                    cancelText: t('common.cancel'),
                    onOk: () => onKillProcessRef.current(c),
                  });
                }}
              />
            </div>
          );
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dnsMode, modal, primaryColor, resolveTargetColor, resolveTargetLabel, t]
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
        return enNumericCollator.compare(b.time || '', a.time || '');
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
    [logSort.onSort]
  );

  const logColumns = useMemo<ColumnDef<LogTableRow, unknown>[]>(
    () => [
      {
        id: 'time',
        header: t('conn.colTime'),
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
                <div
                  className="flex flex-col min-w-0"
                  title={t('conn.destRepeatTip', { count: d.count, first: d.firstTime || d.time || '' })}
                >
                  <span className="font-mono text-xs opacity-70 tabular-nums whitespace-nowrap">{d.time}</span>
                  <span
                    className="text-[10px] font-medium tabular-nums leading-tight whitespace-nowrap"
                    style={{ color: token.colorPrimary }}
                  >
                    {t('conn.timesCount', { n: d.count })}
                  </span>
                </div>
              </div>
            );
          }
          const log = item.log;
          const count = log.count ?? 1;
          const firstTime = log.firstTime || log.time;
          return (
            <div
              className="flex items-center gap-1 min-w-0"
              title={count > 1 ? t('conn.mergedTip', { count, first: firstTime }) : t('conn.toggleDestTip')}
            >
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
                    {t('conn.timesCount', { n: count })}
                  </span>
                )}
              </div>
            </div>
          );
        },
      },
      {
        id: 'process',
        header: t('conn.colProcess'),
        size: 170,
        minSize: 100,
        enableSorting: true,
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'dest') {
            return (
              <div className="flex items-center gap-1.5 min-w-0 w-full pl-2">
                <span className="min-w-0 flex-1 truncate font-mono text-xs opacity-55" title={item.log.process}>
                  {item.log.process}
                </span>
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
                <span className="min-w-0 flex-1 truncate" title={log.process}>
                  {log.process}
                </span>
                <button
                  type="button"
                  title={t('conn.hideProcess', { process: log.process })}
                  onClick={(e) => {
                    e.stopPropagation();
                    hideLogProcess(log.process);
                  }}
                  aria-label={t('conn.hideProcessAria', { process: log.process })}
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
        header: t('conn.colDestAddr'),
        size: 220,
        minSize: 120,
        enableSorting: true,
        cell: ({ row }) => {
          const item = row.original;
          if (item.kind === 'dest') {
            const d = item.dest;
            return (
              <div className="min-w-0 w-full pl-2">
                <div className="font-mono text-xs truncate" title={`${d.domain}:${d.port}`}>
                  {d.domain}:{d.port}
                </div>
                <div className="text-[11px] font-mono opacity-60 truncate" title={d.ip || undefined}>
                  {d.ip}
                </div>
              </div>
            );
          }
          const log = item.log;
          const dests = log.destinations || [];
          const top = dests[0];
          if (!top) {
            return (
              <div className="min-w-0 w-full">
                <div className="font-mono text-xs truncate" title={`${log.domain}:${log.port}`}>
                  {log.domain}:{log.port}
                </div>
                <div className="text-[11px] font-mono opacity-60 truncate" title={log.ip || undefined}>
                  {log.ip}
                </div>
              </div>
            );
          }
          const total = dests.reduce((sum, d) => sum + d.count, 0);
          return (
            <div className="min-w-0 w-full">
              <div className="flex items-center gap-1.5 min-w-0 text-xs">
                <span className="font-medium whitespace-nowrap shrink-0">{t('conn.destCount', { n: dests.length })}</span>
                <span
                  className="font-mono text-[11px] opacity-60 truncate"
                  title={`${top.domain}:${top.port} (×${top.count})`}
                >
                  {top.domain}:{top.port} ×{top.count}
                </span>
              </div>
              <div className="text-[11px] opacity-50 mt-0.5 truncate">
                {item.expanded ? t('conn.collapseDests') : t('conn.expandDests', { n: total })}
              </div>
            </div>
          );
        },
      },
      {
        id: 'action',
        header: t('conn.colAction'),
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
        header: t('conn.colReason'),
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
              <span
                className={`truncate ${isRejected && !isChild ? 'text-[#cf1322]' : ''}`}
                style={!isRejected || isChild ? { color: token.colorTextSecondary } : undefined}
                title={log.reason || undefined}
              >
                {log.reason}
              </span>
            </div>
          );
        },
      },
      {
        id: 'quickAdd',
        header: t('conn.colQuickRule'),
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
                  {t('conn.byDomain')}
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
                {t('conn.addRule')}
              </Button>
            </div>
          );
        },
      },
    ],
    [handleQuickAddClick, handleQuickAddMouseDown, t, token.colorPrimary, token.colorTextSecondary]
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

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="shrink-0 flex items-center justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            {activeTab === 'active' ? t('conn.titleActive') : t('conn.titleLogs')}
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            {activeTab === 'active'
              ? t('conn.subtitleActive')
              : t('conn.subtitleLogs')}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {activeTab === 'active' ? (
            <>
              <Button icon={livePaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />} onClick={onTogglePause}>
                {livePaused ? t('conn.resume') : t('conn.pause')}
              </Button>
              <Popconfirm title={t('conn.closeAllConfirm')} onConfirm={onCloseAll} disabled={connections.length === 0}>
                <Button danger icon={<XCircle className="w-3.5 h-3.5" />} disabled={connections.length === 0}>
                  {t('conn.closeAll')}
                </Button>
              </Popconfirm>
            </>
          ) : (
            <Button danger icon={<Trash2 className="w-3.5 h-3.5" />} disabled={allTotalLogCount === 0} onClick={onClearLogs}>
              {t('conn.clearLogs')}
            </Button>
          )}
        </div>
      </div>

      {/* Unified KPI Surface + Flat AreaChart */}
      {activeTab === 'active' && (
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch shrink-0">
        <div className="relative rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 grid grid-cols-2 gap-x-5 gap-y-3 content-between">
          <div className="absolute top-2.5 right-2.5">
            <Popconfirm
              title={t('conn.resetStatsConfirm')}
              onConfirm={onResetTrafficStats}
              disabled={totalUpBytes === 0 && totalDownBytes === 0}
            >
              <Button
                type="text"
                size="small"
                icon={<RotateCcw className="w-3.5 h-3.5" />}
                disabled={totalUpBytes === 0 && totalDownBytes === 0}
                title={t('conn.resetStats')}
                aria-label={t('conn.resetStats')}
              />
            </Popconfirm>
          </div>
          <div>
            <div className="text-xs" style={{ color: token.colorTextSecondary }}>
              {t('conn.kpiActive')}
            </div>
            <div className="text-2xl font-semibold mt-1 tabular-nums leading-tight" style={{ color: token.colorText }}>
              {connections.length}
            </div>
            <div className="text-[11px] text-emerald-600 dark:text-emerald-400 mt-0.5">gVisor Netstack</div>
          </div>
          <div>
            <div className="text-xs" style={{ color: token.colorTextSecondary }}>
              {t('conn.kpiTotalRate')}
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
              {t('conn.kpiTotalUp')}
            </div>
            <div className="text-lg font-semibold mt-1 tabular-nums leading-tight" style={{ color: token.colorText }}>
              {formatBytes(totalUpBytes)}
            </div>
          </div>
          <div>
            <div className="text-xs" style={{ color: token.colorTextSecondary }}>
              {t('conn.kpiTotalDown')}
            </div>
            <div className="text-lg font-semibold mt-1 tabular-nums leading-tight" style={{ color: token.colorText }}>
              {formatBytes(totalDownBytes)}
            </div>
          </div>
        </div>

        <TrafficChartCard
          trafficHistory={trafficHistory}
          trafficRange={trafficRange}
          primaryColor={primaryColor}
          onChangeRange={onChangeRange}
        />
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
                placeholder={t('conn.searchActive')}
                allowClear
                style={{ width: 220 }}
              />
              {hiddenProcesses.size > 0 && (
                <Button
                  type="link"
                  size="small"
                  title={t('conn.unhideTip', { n: hiddenProcesses.size })}
                  onClick={clearHiddenProcesses}
                  style={{ paddingInline: 2 }}
                >
                  {t('conn.unhideBtn', { n: hiddenProcesses.size })}
                </Button>
              )}
            </div>
            <span className="text-xs text-[var(--text-tertiary)] tabular-nums shrink-0">
              {t('conn.activeCount', { n: filtered.length })}
            </span>
          </>
        ) : (
          <>
            <div className="flex items-center gap-2 flex-wrap">
              <Input
                prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder={t('conn.searchLogs')}
                allowClear
                style={{ width: 250 }}
              />
              <Select
                value={logActionFilter}
                onChange={setLogActionFilter}
                style={{ width: 200 }}
                options={[
                  { value: 'ALL', label: t('conn.filterAll', { n: allTotalLogCount }) },
                  { value: 'REJECT', label: t('conn.filterReject', { n: blockedCount }) },
                  { value: 'PROXY', label: t('conn.filterProxy', { n: proxyCount }) },
                  { value: 'DIRECT', label: t('conn.filterDirect', { n: directCount }) },
                ]}
              />
              {hiddenLogProcesses.size > 0 && (
                <Button
                  type="link"
                  size="small"
                  title={t('conn.unhideTip', { n: hiddenLogProcesses.size })}
                  onClick={clearHiddenLogProcesses}
                  style={{ paddingInline: 2 }}
                >
                  {t('conn.unhideBtn', { n: hiddenLogProcesses.size })}
                </Button>
              )}
            </div>
            <div className="flex items-center gap-1.5 text-xs text-[var(--text-tertiary)] tabular-nums shrink-0">
              {blockedCount > 0 && (
                <>
                  <span className="text-rose-600 dark:text-rose-400 font-medium">
                    {t('conn.blockedCount', { n: blockedCount })}
                  </span>
                  <span className="opacity-35 select-none">·</span>
                </>
              )}
              <span>
                {groupTotal > MAX_VISIBLE_LOGS
                  ? t('conn.logsShowing', { visible: visibleLogs.length, groups: groupTotal, total: totalLogCount })
                  : t('conn.logsTotal', { groups: groupTotal, total: totalLogCount })}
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
              freezeOnPress
              onRowClick={(row) => {
                if (row.kind === 'group') toggleConnGroup(row.group.key);
                else setSelected(row.conn);
              }}
              getRowStyle={getConnRowStyle}
              emptyContent={<Empty description={t('conn.emptyActive')} />}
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
              freezeOnPress
              onRowClick={(row) => {
                if (row.kind === 'group') toggleLogGroup(logGroupKey(row.log));
              }}
              getRowProps={(row) => (row.kind === 'dest' ? { style: { cursor: 'default' } } : undefined)}
              getRowStyle={getLogRowStyle}
              emptyContent={<Empty description={t('conn.emptyLogs')} />}
              footer={
                groupTotal > MAX_VISIBLE_LOGS
                  ? t('conn.logsLimitNote', { max: MAX_VISIBLE_LOGS, groups: groupTotal, total: totalLogCount })
                  : totalLogCount > 0
                    ? t('conn.logsGroupNote', { groups: groupTotal, total: totalLogCount })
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
              <div className="text-[15px] font-semibold">{t('conn.drawerTitle')}</div>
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
                <span className="opacity-60 shrink-0">{t('conn.fieldProcess')}</span>
                <span className="inline-flex items-center gap-1.5 font-medium min-w-0">
                  <Cpu className="w-3.5 h-3.5 opacity-60 shrink-0" />
                  <span className="truncate">{selected.process}</span>
                  <CopyButton text={selected.process} label={t('conn.copyProcess')} />
                </span>
              </div>
              <div className="flex justify-between items-center gap-2">
                <span className="opacity-60 shrink-0">{t('conn.fieldDomain')}</span>
                <span className="inline-flex items-center gap-1.5 font-medium min-w-0">
                  <span className="truncate" title={`${selected.domain}:${selected.port}`}>
                    {selected.domain}:{selected.port}
                  </span>
                  <CopyButton text={selected.domain} label={t('conn.copyDomain')} />
                </span>
              </div>
              <div className="flex justify-between">
                <span className="opacity-60">{t('conn.fieldProto')}</span>
                <span>{selected.protocol} (gVisor)</span>
              </div>
              <div className="flex justify-between">
                <span className="opacity-60">{t('conn.fieldFakeIp')}</span>
                <span style={{ color: primaryColor }}>{selected.fakeIp || '—'}</span>
              </div>
              <div className="flex justify-between">
                <span className="opacity-60">{t('conn.fieldRealIp')}</span>
                <span>{selected.realIp || t('conn.remoteResolve')}</span>
              </div>
              <div className="flex justify-between">
                <span className="opacity-60">{t('conn.fieldRule')}</span>
                <span>{selected.ruleLabel}</span>
              </div>
              {selected.subRule && (
                <div className="flex justify-between gap-2">
                  <span className="opacity-60 shrink-0">{t('conn.fieldSubRule')}</span>
                  <span className="font-mono text-right break-all">{selected.subRule}</span>
                </div>
              )}
              {selected.resolutionPath && (
                <div className="flex justify-between gap-2">
                  <span className="opacity-60 shrink-0">{t('conn.fieldPath')}</span>
                  <span className="text-right break-all">{selected.resolutionPath}</span>
                </div>
              )}
              <div className="flex justify-between items-center">
                <span className="opacity-60">{t('conn.fieldTarget')}</span>
                <Tag color={resolveTargetColor(selected.target)} style={{ margin: 0 }}>
                  {resolveTargetLabel(selected.target)}
                </Tag>
              </div>
            </div>

            <div className="space-y-2">
              <div className="font-medium opacity-85">{t('conn.pipelineTitle')}</div>
              <div className="space-y-1.5 text-[11px] font-mono">
                <div className="p-2 rounded bg-zinc-50/90 dark:bg-white/[0.03]">
                  {t('conn.step1', { process: selected.process })}
                </div>
                <div className="p-2 rounded bg-zinc-50/90 dark:bg-white/[0.03]">
                  {t('conn.step2')}
                </div>
                <div className="p-2 rounded" style={{ backgroundColor: `${token.colorPrimary}18`, color: primaryColor }}>
                  3.{' '}
                  {selected.fakeIp
                    ? t('conn.step3FakeIp', { ip: selected.fakeIp, domain: selected.domain })
                    : t('conn.step3Direct', { addr: selected.realIp || selected.domain })}
                </div>
                <div className="p-2 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400">
                  {t('conn.step4', { rule: selected.ruleLabel })}
                  {selected.subRule ? ` → ${selected.subRule}` : ''}
                  {' → '}
                  {t('conn.step5', { path: selected.resolutionPath || resolveTargetLabel(selected.target) })}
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
                {t('conn.newRuleBtn')}
              </Button>
              <Button
                danger
                className="flex-1"
                onClick={async () => {
                  await onCloseConn(selected.id);
                  setSelected(null);
                }}
              >
                {t('conn.closeThisConn')}
              </Button>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
};
