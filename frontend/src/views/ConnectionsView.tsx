import React, { useMemo, useState } from 'react';
import { Button, Card, Drawer, Empty, Input, Popconfirm, Segmented, Select, Tag, Tooltip, theme } from 'antd';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Clock,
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
import type { ActiveConnection, ProxyGroup, ProxyNode, TrafficPoint } from '../types';
import { formatBytes, formatDuration } from '../utils/format';

interface ConnectionsViewProps {
  connections: ActiveConnection[];
  proxies: ProxyNode[];
  proxyGroups: ProxyGroup[];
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
  proxies,
  proxyGroups,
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
  const [targetFilter, setTargetFilter] = useState('ALL');
  const [selected, setSelected] = useState<ActiveConnection | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return connections.filter((c) => {
      const okTarget = targetFilter === 'ALL' || c.target === targetFilter;
      const okQ =
        !q ||
        c.process.toLowerCase().includes(q) ||
        c.domain.toLowerCase().includes(q) ||
        c.fakeIp.includes(q) ||
        c.realIp.includes(q);
      return okTarget && okQ;
    });
  }, [connections, search, targetFilter]);

  return (
    <div className="space-y-4 w-full">
      <div className="flex flex-wrap items-center justify-between gap-3">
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
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch">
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
        title={`实时连接明细 (${filtered.length})`}
        extra={
          <div className="flex items-center gap-2 flex-nowrap shrink-0">
            <Input
              prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索进程、域名、Fake-IP..."
              allowClear
              style={{ width: 220 }}
            />
            <Select
              value={targetFilter}
              onChange={setTargetFilter}
              style={{ width: 156 }}
              options={[
                { value: 'ALL', label: '全部出口' },
                { value: 'DIRECT', label: 'DIRECT · 直连' },
                ...(proxyGroups.length > 0
                  ? [
                      {
                        label: '代理组',
                        options: proxyGroups.map((g) => ({ value: g.id, label: g.name })),
                      },
                    ]
                  : []),
                ...(proxies.length > 0
                  ? [
                      {
                        label: '代理节点',
                        options: proxies.map((p) => ({ value: p.id, label: p.name })),
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        }
        styles={{ body: { padding: 0 } }}
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr
                className="border-b text-xs font-medium"
                style={{
                  backgroundColor: token.colorFillAlter,
                  borderColor: token.colorBorderSecondary,
                  color: token.colorText,
                }}
              >
                <th className="py-3 px-4">进程 / PID</th>
                <th className="py-3 px-3">目标域名与解析</th>
                <th className="py-3 px-3">命中规则</th>
                <th className="py-3 px-3">出口代理</th>
                <th className="py-3 px-3">连接时长</th>
                <th className="py-3 px-3 text-right">上行 / 下行流量</th>
                <th className="py-3 px-4 w-24 text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((c) => (
                <tr
                  key={c.id}
                  onClick={() => setSelected(c)}
                  className="border-b cursor-pointer transition-colors"
                  style={{
                    borderColor: token.colorBorderSecondary,
                    backgroundColor: selected?.id === c.id ? `${token.colorPrimary}12` : 'transparent',
                  }}
                >
                  <td className="py-3 px-4">
                    <div className="font-medium font-mono text-xs">{c.process}</div>
                    <div className="text-[11px] opacity-60 tabular-nums">
                      PID {c.pid} · {c.protocol}
                    </div>
                  </td>
                  <td className="py-3 px-3">
                    <div className="font-mono text-xs">
                      {c.domain}:{c.port}
                    </div>
                    <div className="text-[11px] opacity-60 font-mono mt-0.5">
                      {c.fakeIp ? `Fake-IP ${c.fakeIp} → 远端解析` : dnsMode === 'local-doh' ? `DoH → ${c.realIp}` : c.realIp}
                    </div>
                  </td>
                  <td className="py-3 px-3 font-mono text-xs opacity-75">{c.ruleLabel}</td>
                  <td className="py-3 px-3">
                    <Tag color={resolveTargetColor(c.target)} style={{ margin: 0 }}>
                      {resolveTargetLabel(c.target)}
                    </Tag>
                  </td>
                  <td className="py-3 px-3 font-mono text-xs opacity-75 tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3 h-3 opacity-60" />
                      {formatDuration(c.durationSec)}
                    </span>
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums text-xs">
                    <div style={{ color: primaryColor }}>↑ {formatBytes(c.upBytes)}</div>
                    <div className="text-[#389e0d]">↓ {formatBytes(c.downBytes)}</div>
                  </td>
                  <td className="py-3 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                    <div className="inline-flex items-center gap-1">
                      <Tooltip title="断开此连接">
                        <Button type="text" size="small" icon={<XCircle className="w-4 h-4" />} onClick={() => onCloseConn(c.id)} />
                      </Tooltip>
                      <Popconfirm title={`结束进程 ${c.process} (PID ${c.pid})？`} onConfirm={() => onKillProcess(c)}>
                        <Button type="text" danger size="small" icon={<Power className="w-4 h-4" />} />
                      </Popconfirm>
                    </div>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-10">
                    <Empty description="当前没有活跃连接（开启 TUN 后将自动实时采集）" />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Drawer
        open={Boolean(selected)}
        title={
          selected ? (
            <div>
              <div className="text-[15px] font-semibold">连接链路详情</div>
              <div className="text-xs font-mono opacity-60 font-normal">
                {selected.process} (PID {selected.pid})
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
