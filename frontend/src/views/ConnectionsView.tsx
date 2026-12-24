import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Card, Drawer, Empty, Input, Popconfirm, Segmented, Tag, Tooltip, theme } from 'antd';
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
  Power,
  Search,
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
import type { ActiveConnection, TrafficPoint } from '../types';
import { formatBytes, formatDuration } from '../utils/format';
import { enNumericCollator, sortRows, useTableSort } from '../utils/sort';
import { VirtualDataTable } from '../components/VirtualDataTable';

type ConnectionSortKey = 'process' | 'destination' | 'rule' | 'target' | 'duration' | 'traffic';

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

interface EndedConnectionGhost {
  conn: ActiveConnection;
  expiresAt: number;
}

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
}) => {
  const { token } = theme.useToken();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<ActiveConnection | null>(null);
  const [hiddenProcesses, setHiddenProcesses] = useState<Set<string>>(() => new Set());
  const [newUntil, setNewUntil] = useState<Record<string, number>>({});
  const [endedGhosts, setEndedGhosts] = useState<EndedConnectionGhost[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const prevIdsRef = useRef<Set<string> | null>(null);
  const prevMapRef = useRef<Map<string, ActiveConnection>>(new Map());
  const mountedAtRef = useRef(Date.now());
  // Default: shortest duration first, so newly established connections appear at the top.
  const { sort, onSort } = useTableSort<ConnectionSortKey>('duration', 'asc');

  useEffect(() => {
    const nowTs = Date.now();
    const currentMap = new Map(connections.map((c) => [c.id, c]));
    const prevIds = prevIdsRef.current;
    if (prevIds === null) {
      prevIdsRef.current = new Set(currentMap.keys());
      prevMapRef.current = currentMap;
      return;
    }

    const allowHighlight = nowTs - mountedAtRef.current > 1200;
    const added = connections.filter((c) => !prevIds.has(c.id));
    if (allowHighlight && added.length > 0) {
      setNewUntil((prev) => {
        const next: Record<string, number> = {};
        Object.entries(prev).forEach(([id, exp]) => {
          if (exp > nowTs) next[id] = exp;
        });
        added.forEach((c) => {
          next[c.id] = nowTs + 3000;
        });
        return next;
      });
      setNow(nowTs);
    }

    const ended: ActiveConnection[] = [];
    prevIds.forEach((id) => {
      if (!currentMap.has(id)) {
        const ghost = prevMapRef.current.get(id);
        if (ghost) ended.push(ghost);
      }
    });
    if (ended.length > 0) {
      setEndedGhosts((prev) => {
        const kept = prev.filter((g) => g.expiresAt > nowTs && !currentMap.has(g.conn.id));
        const existing = new Set(kept.map((g) => g.conn.id));
        ended.forEach((conn) => {
          if (!existing.has(conn.id)) {
            kept.push({ conn, expiresAt: nowTs + 3000 });
          }
        });
        return kept;
      });
      setNow(nowTs);
    } else {
      setEndedGhosts((prev) => {
        const kept = prev.filter((g) => g.expiresAt > nowTs && !currentMap.has(g.conn.id));
        return kept.length === prev.length ? prev : kept;
      });
    }

    prevIdsRef.current = new Set(currentMap.keys());
    prevMapRef.current = currentMap;
  }, [connections]);

  const hasTransient = endedGhosts.length > 0 || Object.keys(newUntil).length > 0;
  useEffect(() => {
    if (!hasTransient) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasTransient]);

  useEffect(() => {
    setEndedGhosts((prev) => {
      const next = prev.filter((g) => g.expiresAt > now);
      return next.length === prev.length ? prev : next;
    });
    setNewUntil((prev) => {
      let changed = false;
      const next: Record<string, number> = {};
      Object.entries(prev).forEach(([id, exp]) => {
        if (exp > now) next[id] = exp;
        else changed = true;
      });
      return changed ? next : prev;
    });
  }, [now]);

  const liveIds = useMemo(() => new Set(connections.map((c) => c.id)), [connections]);
  const visibleEnded = useMemo(
    () => endedGhosts.filter((g) => g.expiresAt > now && !liveIds.has(g.conn.id)),
    [endedGhosts, now, liveIds]
  );
  const endedIds = useMemo(() => new Set(visibleEnded.map((g) => g.conn.id)), [visibleEnded]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const source = [...connections, ...visibleEnded.map((g) => g.conn)];
    return source.filter((c) => {
      if (hiddenProcesses.has(c.process)) return false;
      const okQ =
        !q ||
        c.process.toLowerCase().includes(q) ||
        c.domain.toLowerCase().includes(q) ||
        c.fakeIp.includes(q) ||
        c.realIp.includes(q);
      return okQ;
    });
  }, [connections, visibleEnded, search, hiddenProcesses]);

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
          const isEnded = endedIds.has(c.id);
          if (isEnded) {
            return <span className="text-[11px] opacity-50">已结束</span>;
          }
          return (
            <div className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
              <Tooltip title="断开此连接">
                <Button type="text" size="small" icon={<XCircle className="w-4 h-4" />} onClick={() => onCloseConn(c.id)} />
              </Tooltip>
              <Popconfirm title={`结束进程 ${c.process} (PID ${c.pid})？`} onConfirm={() => onKillProcess(c)}>
                <Button type="text" danger size="small" icon={<Power className="w-4 h-4" />} />
              </Popconfirm>
            </div>
          );
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dnsMode, endedIds, onCloseConn, onKillProcess, primaryColor, resolveTargetColor, resolveTargetLabel]
  );

  const getConnRowStyle = useCallback(
    (c: ActiveConnection): React.CSSProperties | undefined => {
      const isEnded = endedIds.has(c.id);
      const isNew = !isEnded && (newUntil[c.id] || 0) > now;
      if (isEnded) return { cursor: 'default', backgroundColor: 'rgba(255,77,79,0.13)', opacity: 0.78 };
      if (isNew) return { backgroundColor: 'rgba(82,196,26,0.14)' };
      if (selected?.id === c.id) return { backgroundColor: `${token.colorPrimary}12` };
      return undefined;
    },
    [endedIds, newUntil, now, selected?.id, token.colorPrimary]
  );

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            活跃连接监控
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            实时观测 TUN + gVisor 拦截的进程连接、域名还原状态、连接时长与上下行流量
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button icon={livePaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />} onClick={onTogglePause}>
            {livePaused ? '恢复刷新' : '暂停刷新'}
          </Button>
          <Popconfirm title="确认断开全部活跃连接？" onConfirm={onCloseAll} disabled={connections.length === 0}>
            <Button danger icon={<XCircle className="w-3.5 h-3.5" />} disabled={connections.length === 0}>
              断开全部
            </Button>
          </Popconfirm>
        </div>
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

      {/* Table */}
      <Card
        className="flex-1 min-h-0 flex flex-col"
        title={`实时连接明细 (${filtered.length})`}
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
              placeholder="搜索进程、域名、Fake-IP..."
              allowClear
              style={{ width: 220 }}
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
            onRowClick={(c) => {
              if (!endedIds.has(c.id)) setSelected(c);
            }}
            getRowStyle={getConnRowStyle}
            emptyContent={<Empty description="当前没有活跃连接（开启 TUN 后将自动实时采集）" />}
          />
        </div>
      </Card>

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
