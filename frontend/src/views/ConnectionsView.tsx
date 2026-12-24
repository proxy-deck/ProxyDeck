import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { App, Button, Card, Drawer, Empty, Input, Popconfirm, Segmented, Select, Tag, Tooltip, theme } from 'antd';
import type { ColumnDef, SortingState } from '@tanstack/react-table';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  Clock,
  Copy,
  Cpu,
  EyeOff,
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
import type { ActiveConnection, ConnectionLog, ConnectionLogQuery, TrafficPoint } from '../types';
import { formatBytes, formatDuration } from '../utils/format';
import { enNumericCollator, sortRows, useTableSort } from '../utils/sort';
import { VirtualDataTable } from '../components/VirtualDataTable';

type ConnectionSortKey = 'process' | 'destination' | 'rule' | 'target' | 'duration' | 'traffic';
type LogSortKey = 'time' | 'process' | 'destination' | 'action' | 'reason';

const MAX_VISIBLE_LOGS = 100;

const copyTextToClipboard = (text: string) => {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
};

const ProcessCopyButton: React.FC<{ text: string }> = ({ text }) => {
  const [copied, setCopied] = useState(false);
  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        copyTextToClipboard(text);
      }
    } catch {
      copyTextToClipboard(text);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  };
  return (
    <button
      type="button"
      onClick={handleCopy}
      title={copied ? '已复制' : '复制进程名'}
      aria-label="复制进程名"
      className="inline-flex items-center justify-center rounded p-0.5 opacity-60 hover:opacity-100 cursor-pointer transition-opacity shrink-0"
      style={{ color: 'inherit', background: 'none', border: 0 }}
    >
      {copied ? <Check className="w-3.5 h-3.5 text-[#389e0d]" /> : <Copy className="w-3.5 h-3.5" />}
    </button>
  );
};

interface ConnectionsViewProps {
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
  allTotalLogCount: number;
  blockedCount: number;
  onLogQueryChange: (q: ConnectionLogQuery) => void;
  onClearLogs: () => Promise<void>;
  onQuickAddLogRule: (log: ConnectionLog, mode: 'PROCESS' | 'DOMAIN') => void;
}

export const ConnectionsView: React.FC<ConnectionsViewProps> = ({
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
  allTotalLogCount,
  blockedCount,
  onLogQueryChange,
  onClearLogs,
  onQuickAddLogRule,
}) => {
  const { token } = theme.useToken();
  const { modal } = App.useApp();
  const [subTab, setSubTab] = useState<'active' | 'logs'>('active');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<ActiveConnection | null>(null);
  const [hiddenProcesses, setHiddenProcesses] = useState<Set<string>>(() => new Set());
  // Default: shortest duration first, so newly established connections appear at the top.
  const { sort, onSort } = useTableSort<ConnectionSortKey>('duration', 'asc');

  const [logSearch, setLogSearch] = useState('');
  const [logActionFilter, setLogActionFilter] = useState('ALL');
  const [hiddenLogProcesses, setHiddenLogProcesses] = useState<Set<string>>(() => new Set());
  const logSort = useTableSort<LogSortKey>('time', 'desc');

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

  const columns = useMemo<ColumnDef<ActiveConnection, unknown>[]>(
    () => [
      {
        id: 'process',
        header: '进程 / PID',
        size: 200,
        minSize: 120,
        enableSorting: true,
        cell: ({ row }) => {
          const c = row.original;
          return (
            <div className="min-w-0 w-full">
              <div className="flex items-center gap-1.5 font-medium font-mono text-xs">
                <Cpu className="w-3.5 h-3.5 opacity-50 shrink-0" />
                <span className="min-w-0 flex-1 truncate" title={c.process}>
                  {c.process}
                </span>
                <ProcessCopyButton text={c.process} />
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    hideProcess(c.process);
                  }}
                  title={`隐藏进程「${c.process}」`}
                  aria-label={`隐藏进程 ${c.process}`}
                  className="inline-flex items-center justify-center rounded p-0.5 opacity-0 group-hover:opacity-60 hover:!opacity-100 focus-visible:opacity-100 cursor-pointer transition-opacity shrink-0"
                  style={{ color: 'inherit', background: 'none', border: 0 }}
                >
                  <EyeOff className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex items-center gap-1.5 mt-0.5">
                <span className="text-[11px] opacity-60 tabular-nums">PID {c.pid}</span>
                <Tag
                  color={c.protocol === 'TCP' ? 'blue' : 'purple'}
                  style={{ margin: 0, fontSize: 10, lineHeight: '15px', paddingInline: 4, height: 16 }}
                >
                  {c.protocol}
                </Tag>
              </div>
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
          const c = row.original;
          return (
            <div className="min-w-0 w-full">
              <div className="font-mono text-xs truncate" title={`${c.domain}:${c.port}`}>
                {c.domain}:{c.port}
              </div>
              <div className="text-[11px] opacity-60 font-mono mt-0.5 truncate" title={c.fakeIp || c.realIp}>
                {c.fakeIp ? `Fake-IP ${c.fakeIp} → 远端解析` : dnsMode === 'local-doh' ? `DoH → ${c.realIp}` : c.realIp}
              </div>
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
          const c = row.original;
          return (
            <div className="font-mono text-xs opacity-75 truncate w-full" title={c.ruleLabel}>
              {c.ruleLabel}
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
          const c = row.original;
          return (
            <Tag
              color={resolveTargetColor(c.target)}
              style={{ margin: 0, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              {resolveTargetLabel(c.target)}
            </Tag>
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
          const c = row.original;
          return (
            <span className="inline-flex items-center gap-1 font-mono text-xs opacity-75 tabular-nums whitespace-nowrap">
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
          const c = row.original;
          return (
            <div className="tabular-nums text-xs whitespace-nowrap text-right">
              <div style={{ color: primaryColor }}>↑ {formatBytes(c.upBytes)}</div>
              <div className="text-[#389e0d]">↓ {formatBytes(c.downBytes)}</div>
            </div>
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
          const c = row.original;
          return (
            <div className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
              <Tooltip title="断开此连接">
                <Button type="text" size="small" icon={<XCircle className="w-4 h-4" />} onClick={() => onCloseConn(c.id)} />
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
                      onOk: () => onKillProcess(c),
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
    [dnsMode, modal, onCloseConn, onKillProcess, primaryColor, resolveTargetColor, resolveTargetLabel]
  );

  const getConnRowStyle = useCallback(
    (c: ActiveConnection): React.CSSProperties | undefined =>
      selected?.id === c.id ? { backgroundColor: `${token.colorPrimary}12` } : undefined,
    [selected?.id, token.colorPrimary]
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
    [logs, logSort.sort]
  );

  const visibleLogs = useMemo(() => sortedLogs.slice(0, MAX_VISIBLE_LOGS), [sortedLogs]);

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

  const logColumns = useMemo<ColumnDef<ConnectionLog, unknown>[]>(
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
                  onClick={() => hideLogProcess(log.process)}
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
                onClick={() => onQuickAddLogRule(log, 'PROCESS')}
              >
                按进程
              </Button>
              <Button size="small" onClick={() => onQuickAddLogRule(log, 'DOMAIN')}>
                按域名
              </Button>
            </div>
          );
        },
      },
    ],
    [onQuickAddLogRule, token.colorTextSecondary]
  );

  const getLogRowStyle = useCallback(
    (log: ConnectionLog): React.CSSProperties | undefined =>
      log.action === 'REJECT' ? { backgroundColor: 'rgba(255,77,79,0.06)' } : undefined,
    []
  );

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="shrink-0">
        <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
          连接监控与日志
        </h1>
        <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
          实时观测 TUN + gVisor 拦截的活跃连接、流量吞吐趋势，并追踪历史放行与阻断（REJECT）记录
        </p>
      </div>

      {/* KPI Cards + AreaChart */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch shrink-0">
        <div className="grid grid-cols-2 gap-3 h-full">
          <Card size="small" className="h-full">
            <div className="text-xs" style={{ color: token.colorTextSecondary }}>
              当前活跃连接
            </div>
            <div className="text-2xl font-semibold mt-1 tabular-nums" style={{ color: token.colorText }}>
              {connections.length}
            </div>
            <div className="text-[11px] text-[#389e0d] mt-1">gVisor Netstack</div>
          </Card>
          <Card size="small" className="h-full">
            <div className="text-xs" style={{ color: token.colorTextSecondary }}>
              实时总速率
            </div>
            <div className="text-sm font-semibold mt-1.5 tabular-nums flex items-center gap-1" style={{ color: primaryColor }}>
              <ArrowUpRight className="w-3.5 h-3.5" />
              {formatBytes(upRate)}/s
            </div>
            <div className="text-sm font-semibold text-[#52c41a] mt-0.5 tabular-nums flex items-center gap-1">
              <ArrowDownLeft className="w-3.5 h-3.5" />
              {formatBytes(downRate)}/s
            </div>
          </Card>
          <Card size="small" className="h-full">
            <div className="text-xs" style={{ color: token.colorTextSecondary }}>
              累计上行流量
            </div>
            <div className="text-lg font-semibold mt-1 tabular-nums" style={{ color: token.colorText }}>
              {formatBytes(totalUpBytes)}
            </div>
          </Card>
          <Card size="small" className="h-full">
            <div className="text-xs" style={{ color: token.colorTextSecondary }}>
              累计下行流量
            </div>
            <div className="text-lg font-semibold mt-1 tabular-nums" style={{ color: token.colorText }}>
              {formatBytes(totalDownBytes)}
            </div>
          </Card>
        </div>

        <Card
          className="lg:col-span-2 h-full flex flex-col"
          styles={{ body: { flex: 1, display: 'flex', flexDirection: 'column', padding: 12 } }}
          title="实时吞吐趋势 (KB/s)"
          size="small"
          extra={
            <div className="flex items-center gap-3 text-xs flex-wrap">
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm inline-block" style={{ backgroundColor: primaryColor }} />
                上行
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#52c41a] inline-block" />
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
          }
        >
          <div className="flex-1 min-h-[144px] w-full">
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
        </Card>
      </div>

      {/* Tabs Container: Active Connections & Connection Logs */}
      <div
        className="flex-1 min-h-0 flex flex-col rounded-[8px] border overflow-hidden"
        style={{ backgroundColor: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
      >
        <div
          className="flex items-center justify-between gap-3 px-4 border-b min-h-[46px] shrink-0"
          style={{ borderColor: token.colorBorderSecondary }}
        >
          <div className="flex items-center gap-6 shrink-0">
            {(
              [
                { key: 'active', label: `活跃连接 (${filtered.length})` },
                {
                  key: 'logs',
                  label:
                    totalLogCount > MAX_VISIBLE_LOGS
                      ? `连接日志 (显示 ${visibleLogs.length} / ${totalLogCount})`
                      : `连接日志 (${allTotalLogCount})`,
                },
              ] as const
            ).map((tab) => {
              const active = subTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setSubTab(tab.key)}
                  style={{
                    color: active ? token.colorPrimary : token.colorTextSecondary,
                    borderBottomColor: active ? token.colorPrimary : 'transparent',
                  }}
                  className={`py-3 text-[14px] border-b-2 transition-colors whitespace-nowrap cursor-pointer focus:outline-none ${
                    active ? 'font-medium' : 'hover:opacity-80'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {subTab === 'active' && (
            <div className="flex items-center gap-2 py-2 flex-nowrap shrink-0">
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
                placeholder="搜索进程、域名、Fake-IP..."
                allowClear
                style={{ width: 220 }}
              />
              <Button icon={livePaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />} onClick={onTogglePause}>
                {livePaused ? '恢复刷新' : '暂停刷新'}
              </Button>
              <Popconfirm title="确认断开全部活跃连接？" onConfirm={onCloseAll} disabled={connections.length === 0}>
                <Button danger icon={<XCircle className="w-3.5 h-3.5" />} disabled={connections.length === 0}>
                  断开全部
                </Button>
              </Popconfirm>
            </div>
          )}

          {subTab === 'logs' && (
            <div className="flex items-center gap-2 py-2 flex-nowrap shrink-0">
              {blockedCount > 0 && (
                <Tag color="red" style={{ margin: 0 }}>
                  阻断 {blockedCount} 条
                </Tag>
              )}
              {hiddenLogProcesses.size > 0 && (
                <Button
                  type="link"
                  size="small"
                  onClick={clearHiddenLogProcesses}
                  style={{ paddingInline: 2 }}
                  title={`取消隐藏 ${hiddenLogProcesses.size} 个进程`}
                >
                  取消隐藏 ({hiddenLogProcesses.size})
                </Button>
              )}
              <Input
                prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="搜索进程、域名或阻断原因..."
                allowClear
                style={{ width: 210 }}
              />
              <Select
                value={logActionFilter}
                onChange={setLogActionFilter}
                style={{ width: 200 }}
                options={[
                  { value: 'ALL', label: `全部状态 (${allTotalLogCount})` },
                  { value: 'REJECT', label: `仅阻断 / REJECT (${blockedCount})` },
                  { value: 'ALLOW', label: `已放行 / PROXY / DIRECT (${Math.max(0, allTotalLogCount - blockedCount)})` },
                ]}
              />
              <Button danger icon={<Trash2 className="w-3.5 h-3.5" />} disabled={allTotalLogCount === 0} onClick={onClearLogs}>
                清空日志
              </Button>
            </div>
          )}
        </div>

        {subTab === 'active' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <VirtualDataTable<ActiveConnection>
              tableId="connections"
              data={sorted}
              columns={columns}
              getRowKey={(c) => c.id}
              estimateRowHeight={() => 54}
              sorting={tableSorting}
              onSortChange={handleSortChange}
              flexColumnId="destination"
              stickyRightColumnId="actions"
              onRowClick={(c) => setSelected(c)}
              getRowStyle={getConnRowStyle}
              emptyContent={<Empty description="当前没有活跃连接（开启 TUN 后将自动实时采集）" />}
            />
          </div>
        )}

        {subTab === 'logs' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <VirtualDataTable<ConnectionLog>
              tableId="logs"
              data={visibleLogs}
              columns={logColumns}
              getRowKey={(log) => log.id}
              estimateRowHeight={() => 54}
              sorting={logTableSorting}
              onSortChange={handleLogSortChange}
              flexColumnId="reason"
              stickyRightColumnId="quickAdd"
              getRowStyle={getLogRowStyle}
              emptyContent={<Empty description="当前没有符合筛选条件的连接日志" />}
              footer={
                totalLogCount > MAX_VISIBLE_LOGS
                  ? `仅显示前 ${MAX_VISIBLE_LOGS} 条（SQLite 共匹配 ${totalLogCount} 条），可通过搜索或筛选查询全部日志`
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
                <ProcessCopyButton text={selected.process} />
              </div>
            </div>
          ) : null
        }
        onClose={() => setSelected(null)}
        size="default"
      >
        {selected && (
          <div className="space-y-4 text-xs">
            <div
              className="p-3 rounded-[8px] border space-y-2 font-mono"
              style={{ backgroundColor: token.colorFillAlter, borderColor: token.colorBorderSecondary }}
            >
              <div className="flex justify-between items-center gap-2">
                <span className="opacity-60 shrink-0">进程名</span>
                <span className="inline-flex items-center gap-1.5 font-medium min-w-0">
                  <Cpu className="w-3.5 h-3.5 opacity-60 shrink-0" />
                  <span className="truncate">{selected.process}</span>
                  <ProcessCopyButton text={selected.process} />
                </span>
              </div>
              <div className="flex justify-between">
                <span className="opacity-60">目标域名</span>
                <span className="font-medium">
                  {selected.domain}:{selected.port}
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
                <div className="p-2 rounded" style={{ backgroundColor: token.colorFillAlter }}>
                  1. {selected.process} 发起 Socket 连接
                </div>
                <div className="p-2 rounded" style={{ backgroundColor: token.colorFillAlter }}>
                  2. TUN 虚拟网卡拦截 L3 数据包 → gVisor Netstack
                </div>
                <div className="p-2 rounded" style={{ backgroundColor: `${token.colorPrimary}18`, color: primaryColor }}>
                  3.{' '}
                  {selected.fakeIp
                    ? `查 Fake-IP 表 (${selected.fakeIp} → ${selected.domain})`
                    : `直连 / DoH 地址 (${selected.realIp || selected.domain})`}
                </div>
                <div className="p-2 rounded bg-[#52c41a]/15 text-[#389e0d]">
                  4. 命中 {selected.ruleLabel} → 经 {resolveTargetLabel(selected.target)} 转发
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
                按域名建规则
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
