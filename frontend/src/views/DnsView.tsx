import React, { useEffect, useMemo, useState } from 'react';
import { Button, Empty, Input, InputNumber, Modal, Select, Switch, Tag, theme } from 'antd';
import { Database, Edit3, Plus, Radio, Search, Settings, Trash2 } from 'lucide-react';
import type { DNSCacheEntry, DNSConfig, DNSLogEntry, StaticDNSRule } from '../types';
import { sortRows, useTableSort } from '../utils/sort';
import { SortHeader } from '../components/SortHeader';

type DNSLogSortKey = 'time' | 'process' | 'domain' | 'qtype' | 'mode' | 'replyIp' | 'detail' | 'latency';
type CacheSortKey = 'domain' | 'recordType' | 'ip' | 'ttl' | 'source';
type StaticSortKey = 'domain' | 'ip' | 'remark' | 'enabled';

interface DnsViewProps {
  dnsConfig: DNSConfig;
  dnsLogs: DNSLogEntry[];
  dnsCache: DNSCacheEntry[];
  staticDns: StaticDNSRule[];
  excludedDomains: string[];
  onSetMode: (mode: 'fake-ip' | 'local-doh') => Promise<void>;
  onOpenSettings: () => void;
  onClearLogs: () => Promise<void>;
  onEditCache: (domain: string, ip: string, ttl: number) => Promise<void>;
  onDeleteCache: (domain: string) => Promise<void>;
  onClearCache: () => Promise<void>;
  onAddStatic: (rule: StaticDNSRule) => Promise<void>;
  onToggleStatic: (id: string, enabled: boolean) => Promise<void>;
  onDeleteStatic: (id: string) => Promise<void>;
  onAddExcluded: (pattern: string) => Promise<void>;
  onRemoveExcluded: (pattern: string) => Promise<void>;
}

export const DnsView: React.FC<DnsViewProps> = ({
  dnsConfig,
  dnsLogs,
  dnsCache,
  staticDns,
  excludedDomains,
  onSetMode,
  onOpenSettings,
  onClearLogs,
  onEditCache,
  onDeleteCache,
  onClearCache,
  onAddStatic,
  onToggleStatic,
  onDeleteStatic,
  onAddExcluded,
  onRemoveExcluded,
}) => {
  const { token } = theme.useToken();
  const [subTab, setSubTab] = useState<'logs' | 'cache' | 'static' | 'exclude'>('logs');
  const [logSearch, setLogSearch] = useState('');
  const [logModeFilter, setLogModeFilter] = useState('ALL');
  const [cacheSearch, setCacheSearch] = useState('');
  const [newExcluded, setNewExcluded] = useState('');
  const logSort = useTableSort<DNSLogSortKey>('time', 'desc');
  const cacheSort = useTableSort<CacheSortKey>('domain', 'asc');
  const staticSort = useTableSort<StaticSortKey>('domain', 'asc');

  const [cacheEdit, setCacheEdit] = useState<{ domain: string; ip: string; ttl: number } | null>(null);
  useEffect(() => {
    setCacheEdit(null);
  }, [dnsConfig.mode]);
  const [staticOpen, setStaticOpen] = useState(false);
  const [staticDomain, setStaticDomain] = useState('');
  const [staticIp, setStaticIp] = useState('');
  const [staticRemark, setStaticRemark] = useState('');

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return dnsLogs.filter((item) => {
      const okMode =
        logModeFilter === 'ALL' ||
        (logModeFilter === 'FAKE-IP' && item.mode === 'FAKE-IP') ||
        (logModeFilter === 'DOH' && (item.mode === 'DOH_CACHE' || item.mode === 'DOH_UPSTREAM')) ||
        (logModeFilter === 'STATIC' && item.mode === 'STATIC') ||
        (logModeFilter === 'EXCLUDED' && item.mode === 'EXCLUDED');
      const okQ =
        !q ||
        item.process.toLowerCase().includes(q) ||
        item.domain.toLowerCase().includes(q) ||
        item.replyIp.toLowerCase().includes(q) ||
        item.detail.toLowerCase().includes(q);
      return okMode && okQ;
    });
  }, [dnsLogs, logSearch, logModeFilter]);

  const filteredCache = useMemo(() => {
    const q = cacheSearch.trim().toLowerCase();
    return dnsCache.filter((d) => !q || d.domain.toLowerCase().includes(q) || d.ip.includes(q) || d.fakeIp.includes(q));
  }, [dnsCache, cacheSearch]);

  const modeBadge = (mode: string) => {
    const map: Record<string, { color: string; label: string }> = {
      'FAKE-IP': { color: 'blue', label: 'Fake-IP' },
      DOH_CACHE: { color: 'green', label: 'DoH 缓存命中' },
      DOH_UPSTREAM: { color: 'cyan', label: 'DoH 上游查询' },
      STATIC: { color: 'purple', label: '固定解析' },
      EXCLUDED: { color: 'orange', label: '排除直连' },
    };
    return map[mode] || { color: 'default', label: mode };
  };

  const sortedLogs = useMemo(
    () =>
      sortRows<DNSLogEntry, DNSLogSortKey>(filteredLogs, logSort.sort, (l, key) => {
        switch (key) {
          case 'time':
            return l.time;
          case 'process':
            return `${l.process}:${String(l.pid).padStart(8, '0')}`;
          case 'domain':
            return l.domain;
          case 'qtype':
            return l.qtype;
          case 'mode':
            return modeBadge(l.mode).label;
          case 'replyIp':
            return l.replyIp;
          case 'detail':
            return l.detail;
          case 'latency':
            return l.latencyMs;
        }
      }),
    [filteredLogs, logSort.sort]
  );

  const sortedCache = useMemo(
    () =>
      sortRows<DNSCacheEntry, CacheSortKey>(filteredCache, cacheSort.sort, (c, key) => {
        switch (key) {
          case 'domain':
            return c.domain;
          case 'recordType':
            return c.recordType;
          case 'ip':
            return c.ip;
          case 'ttl':
            return c.ttl;
          case 'source':
            return c.source;
        }
      }),
    [filteredCache, cacheSort.sort]
  );

  const sortedStatic = useMemo(
    () =>
      sortRows<StaticDNSRule, StaticSortKey>(staticDns, staticSort.sort, (r, key) => {
        switch (key) {
          case 'domain':
            return r.domain;
          case 'ip':
            return r.ip;
          case 'remark':
            return r.remark || '';
          case 'enabled':
            return r.enabled ? 1 : 0;
        }
      }),
    [staticDns, staticSort.sort]
  );

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            DNS 拦截与解析引擎
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            在 TUN 拦截层接管系统 DNS 查询，切换工作模式或查看请求日志与缓存
          </p>
        </div>
        <Button icon={<Settings className="w-3.5 h-3.5" />} onClick={onOpenSettings}>
          模式详细配置
        </Button>
      </div>

      {/* Mode Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 shrink-0">
        <div
          onClick={() => onSetMode('fake-ip')}
          className="rounded-[8px] border-2 p-4 cursor-pointer transition-all"
          style={{
            backgroundColor: token.colorBgContainer,
            borderColor: dnsConfig.mode === 'fake-ip' ? token.colorPrimary : token.colorBorderSecondary,
          }}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 font-semibold text-[14px]">
              <Radio className="w-4 h-4" style={{ color: token.colorPrimary }} />
              <span>模式一：DNS via Proxy（Fake-IP）</span>
            </div>
            <Tag color={dnsConfig.mode === 'fake-ip' ? 'blue' : 'default'} style={{ margin: 0 }}>
              {dnsConfig.mode === 'fake-ip' ? '当前生效' : '点击启用'}
            </Tag>
          </div>
          <p className="text-xs mt-2 leading-relaxed mb-0" style={{ color: token.colorTextSecondary }}>
            本地即时返回保留网段假 IP（如 198.18.x.x）；TUN 拦截到数据包后查表还原真实域名，直接经代理交由远端解析，零 DNS 泄露。
          </p>
          <div
            className="mt-3 pt-3 border-t flex flex-wrap items-center gap-1.5 text-[11px] font-mono"
            style={{ borderColor: token.colorBorderSecondary, color: token.colorPrimary }}
          >
            <Tag color="blue" style={{ margin: 0 }}>进程查询</Tag>→
            <Tag color="blue" style={{ margin: 0 }}>返回 Fake-IP</Tag>→
            <Tag color="blue" style={{ margin: 0 }}>查表还原</Tag>→
            <Tag color="blue" style={{ margin: 0 }}>远端解析</Tag>
          </div>
        </div>

        <div
          onClick={() => onSetMode('local-doh')}
          className="rounded-[8px] border-2 p-4 cursor-pointer transition-all"
          style={{
            backgroundColor: token.colorBgContainer,
            borderColor: dnsConfig.mode === 'local-doh' ? token.colorPrimary : token.colorBorderSecondary,
          }}
        >
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 font-semibold text-[14px]">
              <Database className="w-4 h-4 text-[#52c41a]" />
              <span>模式二：本地 DoH + 智能缓存</span>
            </div>
            <Tag color={dnsConfig.mode === 'local-doh' ? 'green' : 'default'} style={{ margin: 0 }}>
              {dnsConfig.mode === 'local-doh' ? '当前生效' : '点击启用'}
            </Tag>
          </div>
          <p className="text-xs mt-2 leading-relaxed mb-0" style={{ color: token.colorTextSecondary }}>
            通过指定代理节点发起加密 DoH（DNS over HTTPS）查询，获取真实 IP 后写入本地高速缓存，可精细配置 TTL 并手动编辑或清理记录。
          </p>
          <div
            className="mt-3 pt-3 border-t flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-[#389e0d]"
            style={{ borderColor: token.colorBorderSecondary }}
          >
            <Tag color="green" style={{ margin: 0 }}>进程查询</Tag>→
            <Tag color="green" style={{ margin: 0 }}>查本地缓存</Tag>→
            <Tag color="green" style={{ margin: 0 }}>经代理走 DoH</Tag>→
            <Tag color="green" style={{ margin: 0 }}>写入 TTL 缓存</Tag>
          </div>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div
        className="flex-1 min-h-0 flex flex-col rounded-[8px] border overflow-hidden"
        style={{ backgroundColor: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
      >
        {/* Single-row tab header matching prototype */}
        <div
          className="flex items-center justify-between gap-3 px-4 border-b min-h-[46px] shrink-0"
          style={{ borderColor: token.colorBorderSecondary }}
        >
          <div className="flex items-center gap-6 shrink-0">
            {(
              [
                { key: 'logs', label: `DNS 请求日志 (${dnsLogs.length})` },
                { key: 'cache', label: `本地 DNS 缓存 (${dnsCache.length})` },
                { key: 'static', label: `固定 DNS 解析 (${staticDns.length})` },
                { key: 'exclude', label: `排除域名 (${excludedDomains.length})` },
              ] as { key: 'logs' | 'cache' | 'static' | 'exclude'; label: string }[]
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
                  className={`py-3 text-[13px] border-b-2 transition-colors whitespace-nowrap cursor-pointer focus:outline-none ${
                    active ? 'font-medium' : 'hover:opacity-80'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {subTab === 'logs' && (
            <div className="flex items-center gap-2 py-2 shrink-0 flex-nowrap">
              <Input
                prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="搜索进程、域名或 IP..."
                allowClear
                className="w-48"
              />
              <Select
                value={logModeFilter}
                onChange={setLogModeFilter}
                className="w-32"
                options={[
                  { value: 'ALL', label: '全部方式' },
                  { value: 'FAKE-IP', label: 'Fake-IP' },
                  { value: 'DOH', label: 'DoH / 缓存' },
                  { value: 'STATIC', label: '固定解析' },
                  { value: 'EXCLUDED', label: '排除直连' },
                ]}
              />
              <Button danger icon={<Trash2 className="w-3.5 h-3.5" />} disabled={dnsLogs.length === 0} onClick={onClearLogs}>
                清空日志
              </Button>
            </div>
          )}

          {subTab === 'cache' && (
            <div className="flex items-center gap-2 py-2 shrink-0 flex-nowrap">
              <Input
                prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                value={cacheSearch}
                onChange={(e) => setCacheSearch(e.target.value)}
                placeholder="搜索域名或 IP..."
                allowClear
                className="w-44"
              />
              <Button danger icon={<Trash2 className="w-3.5 h-3.5" />} disabled={dnsCache.length === 0} onClick={onClearCache}>
                清空缓存
              </Button>
            </div>
          )}

          {subTab === 'static' && (
            <div className="py-2 shrink-0">
              <Button type="primary" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => setStaticOpen(true)}>
                新增固定解析
              </Button>
            </div>
          )}
        </div>

        {/* Sub-Tab 0: DNS Request Logs */}
        {subTab === 'logs' && (
          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
            <table className="w-full table-fixed text-left border-collapse text-[13px]">
              <colgroup>
                <col style={{ width: '9%' }} />
                <col style={{ width: '15%' }} />
                <col style={{ width: '19%' }} />
                <col style={{ width: '7%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '14%' }} />
                <col style={{ width: '18%' }} />
                <col style={{ width: '6%' }} />
              </colgroup>
              <thead className="sticky top-0 z-10" style={{ backgroundColor: token.colorBgContainer }}>
                <tr
                  className="border-b text-xs font-medium"
                  style={{ backgroundColor: token.colorFillAlter, borderColor: token.colorBorderSecondary }}
                >
                  <SortHeader column="time" sort={logSort.sort} onSort={logSort.onSort} className="py-3 px-4">时间</SortHeader>
                  <SortHeader column="process" sort={logSort.sort} onSort={logSort.onSort} className="py-3 px-3">请求进程 / PID</SortHeader>
                  <SortHeader column="domain" sort={logSort.sort} onSort={logSort.onSort} className="py-3 px-3">查询域名</SortHeader>
                  <SortHeader column="qtype" sort={logSort.sort} onSort={logSort.onSort} className="py-3 px-3">类型</SortHeader>
                  <SortHeader column="mode" sort={logSort.sort} onSort={logSort.onSort} className="py-3 px-3">解析方式</SortHeader>
                  <SortHeader column="replyIp" sort={logSort.sort} onSort={logSort.onSort} className="py-3 px-3">返回 IP / Fake-IP</SortHeader>
                  <SortHeader column="detail" sort={logSort.sort} onSort={logSort.onSort} className="py-3 px-3">说明 / 上游</SortHeader>
                  <SortHeader column="latency" sort={logSort.sort} onSort={logSort.onSort} className="py-3 px-4 text-right">耗时</SortHeader>
                </tr>
              </thead>
              <tbody>
                {sortedLogs.map((log) => {
                  const badge = modeBadge(log.mode);
                  return (
                    <tr key={log.id} className="border-b" style={{ borderColor: token.colorBorderSecondary }}>
                      <td className="py-2.5 px-4 font-mono text-xs opacity-60 tabular-nums whitespace-nowrap">{log.time}</td>
                      <td className="py-2.5 px-3">
                        <div className="font-mono text-xs font-medium truncate" title={log.process}>{log.process}</div>
                        <div className="text-[11px] opacity-60 tabular-nums whitespace-nowrap">PID {log.pid}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-mono text-xs truncate" title={log.domain}>{log.domain}</div>
                      </td>
                      <td className="py-2.5 px-3">
                        <Tag style={{ margin: 0 }}>{log.qtype}</Tag>
                      </td>
                      <td className="py-2.5 px-3">
                        <Tag color={badge.color} style={{ margin: 0 }}>
                          {badge.label}
                        </Tag>
                      </td>
                      <td
                        className="py-2.5 px-3 font-mono text-xs font-medium truncate"
                        style={{ color: log.mode === 'FAKE-IP' ? token.colorPrimary : '#389e0d' }}
                        title={log.replyIp}
                      >
                        {log.replyIp || '—'}
                      </td>
                      <td className="py-2.5 px-3 text-xs opacity-70">
                        <div className="truncate" title={log.detail}>{log.detail}</div>
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs tabular-nums opacity-75 whitespace-nowrap">
                        {log.latencyMs} ms
                      </td>
                    </tr>
                  );
                })}
                {sortedLogs.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-10">
                      <Empty description="暂无 DNS 请求日志" />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Sub-Tab 1: Local DNS Cache Table (local-doh mode only) */}
        {subTab === 'cache' && (
          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
            <table className="w-full table-fixed text-left border-collapse text-[13px]">
              <colgroup>
                <col style={{ width: '28%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '22%' }} />
                <col style={{ width: '12%' }} />
                <col style={{ width: '16%' }} />
                <col style={{ width: '12%' }} />
              </colgroup>
              <thead className="sticky top-0 z-10" style={{ backgroundColor: token.colorBgContainer }}>
                <tr
                  className="border-b text-xs font-medium"
                  style={{ backgroundColor: token.colorFillAlter, borderColor: token.colorBorderSecondary }}
                >
                  <SortHeader column="domain" sort={cacheSort.sort} onSort={cacheSort.onSort} className="py-3 px-4">域名</SortHeader>
                  <SortHeader column="recordType" sort={cacheSort.sort} onSort={cacheSort.onSort} className="py-3 px-3">类型</SortHeader>
                  <SortHeader column="ip" sort={cacheSort.sort} onSort={cacheSort.onSort} className="py-3 px-3">缓存解析 IP</SortHeader>
                  <SortHeader column="ttl" sort={cacheSort.sort} onSort={cacheSort.onSort} className="py-3 px-3">剩余 TTL</SortHeader>
                  <SortHeader column="source" sort={cacheSort.sort} onSort={cacheSort.onSort} className="py-3 px-3">来源</SortHeader>
                  <th className="py-3 px-4 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {sortedCache.map((item) => (
                  <tr key={item.id} className="border-b" style={{ borderColor: token.colorBorderSecondary }}>
                    <td className="py-2.5 px-4 font-mono text-xs truncate" title={item.domain}>{item.domain}</td>
                    <td className="py-2.5 px-3">
                      <Tag color="blue" style={{ margin: 0 }}>
                        {item.recordType}
                      </Tag>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-xs truncate" style={{ color: token.colorPrimary }} title={item.ip}>
                      {item.ip}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-xs tabular-nums opacity-75 whitespace-nowrap">{item.ttl}s</td>
                    <td className="py-2.5 px-3 text-xs opacity-65 truncate" title={item.source}>{item.source}</td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <Button
                          type="text"
                          size="small"
                          icon={<Edit3 className="w-3.5 h-3.5" />}
                          onClick={() => setCacheEdit({ domain: item.domain, ip: item.ip, ttl: item.ttl })}
                        >
                          编辑
                        </Button>
                        <Button
                          type="text"
                          danger
                          size="small"
                          icon={<Trash2 className="w-3.5 h-3.5" />}
                          onClick={() => onDeleteCache(item.domain)}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
                {sortedCache.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-10">
                      <Empty description="当前缓存为空" />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Sub-Tab 2: Static DNS */}
        {subTab === 'static' && (
          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
            <table className="w-full table-fixed text-left border-collapse text-[13px]">
              <colgroup>
                <col style={{ width: '28%' }} />
                <col style={{ width: '22%' }} />
                <col style={{ width: '28%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '12%' }} />
              </colgroup>
              <thead className="sticky top-0 z-10" style={{ backgroundColor: token.colorBgContainer }}>
                <tr
                  className="border-b text-xs font-medium"
                  style={{ backgroundColor: token.colorFillAlter, borderColor: token.colorBorderSecondary }}
                >
                  <SortHeader column="domain" sort={staticSort.sort} onSort={staticSort.onSort} className="py-3 px-4">特定域名</SortHeader>
                  <SortHeader column="ip" sort={staticSort.sort} onSort={staticSort.onSort} className="py-3 px-3">固定解析 IP</SortHeader>
                  <SortHeader column="remark" sort={staticSort.sort} onSort={staticSort.onSort} className="py-3 px-3">备注</SortHeader>
                  <SortHeader column="enabled" sort={staticSort.sort} onSort={staticSort.onSort} className="py-3 px-3 text-center">启用</SortHeader>
                  <th className="py-3 px-4 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {sortedStatic.map((row) => (
                  <tr key={row.id} className="border-b" style={{ borderColor: token.colorBorderSecondary }}>
                    <td className="py-2.5 px-4 font-mono text-xs font-medium truncate" title={row.domain}>{row.domain}</td>
                    <td className="py-2.5 px-3 font-mono text-xs text-[#389e0d] truncate" title={row.ip}>{row.ip}</td>
                    <td className="py-2.5 px-3 text-xs opacity-65 truncate" title={row.remark}>{row.remark || '—'}</td>
                    <td className="py-2.5 px-3 text-center">
                      <Switch size="small" checked={row.enabled} onChange={(c) => onToggleStatic(row.id, c)} />
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <Button
                        type="text"
                        danger
                        size="small"
                        icon={<Trash2 className="w-3.5 h-3.5" />}
                        onClick={() => onDeleteStatic(row.id)}
                      />
                    </td>
                  </tr>
                ))}
                {sortedStatic.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-10">
                      <Empty description="暂无固定 DNS 解析规则" />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Sub-Tab 3: Excluded Domains */}
        {subTab === 'exclude' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
            <p className="text-xs mb-0" style={{ color: token.colorTextSecondary }}>
              匹配以下模式的域名将绕过 Fake-IP 分配与 DoH 代理拦截，直接交由操作系统本地 DNS 解析（如{' '}
              <code className="font-mono">*.lan</code>、<code className="font-mono">*.local</code>）。
            </p>
            <div className="flex flex-wrap gap-2">
              <Input
                value={newExcluded}
                onChange={(e) => setNewExcluded(e.target.value)}
                onPressEnter={async () => {
                  if (!newExcluded.trim()) return;
                  await onAddExcluded(newExcluded.trim());
                  setNewExcluded('');
                }}
                placeholder="输入排除域名模式，例如 *.corp.lan"
                className="w-72 font-mono"
              />
              <Button
                type="primary"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={async () => {
                  if (!newExcluded.trim()) return;
                  await onAddExcluded(newExcluded.trim());
                  setNewExcluded('');
                }}
              >
                添加排除
              </Button>
            </div>
            <div className="flex flex-wrap gap-2 pt-1">
              {excludedDomains.map((pat) => (
                <Tag
                  key={pat}
                  color="orange"
                  closable
                  onClose={(e) => {
                    e.preventDefault();
                    onRemoveExcluded(pat);
                  }}
                  style={{ fontFamily: 'monospace', padding: '2px 8px' }}
                >
                  {pat}
                </Tag>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Edit DNS Cache Modal */}
      <Modal
        open={Boolean(cacheEdit)}
        title="编辑本地 DNS 缓存条目"
        okText="更新缓存"
        cancelText="取消"
        width={400}
        onCancel={() => setCacheEdit(null)}
        onOk={async () => {
          if (!cacheEdit) return;
          await onEditCache(cacheEdit.domain, cacheEdit.ip, cacheEdit.ttl);
          setCacheEdit(null);
        }}
      >
        {cacheEdit && (
          <div className="space-y-3 mt-3 text-xs">
            <div>
              <div className="mb-1 opacity-75">域名</div>
              <Input disabled value={cacheEdit.domain} className="font-mono" />
            </div>
            <div>
              <div className="mb-1 opacity-75">解析 IP</div>
              <Input
                value={cacheEdit.ip}
                onChange={(e) => setCacheEdit({ ...cacheEdit, ip: e.target.value })}
                className="font-mono"
              />
            </div>
            <div>
              <div className="mb-1 opacity-75">剩余 TTL (秒)</div>
              <InputNumber
                min={1}
                className="w-full font-mono"
                value={cacheEdit.ttl}
                onChange={(v) => setCacheEdit({ ...cacheEdit, ttl: Number(v) || 60 })}
              />
            </div>
          </div>
        )}
      </Modal>

      {/* Add Static DNS Modal */}
      <Modal
        open={staticOpen}
        title="新增固定 DNS 解析"
        okText="添加解析"
        cancelText="取消"
        width={400}
        onCancel={() => setStaticOpen(false)}
        onOk={async () => {
          if (!staticDomain.trim() || !staticIp.trim()) return;
          await onAddStatic({
            id: '',
            domain: staticDomain.trim(),
            ip: staticIp.trim(),
            enabled: true,
            remark: staticRemark.trim(),
          });
          setStaticDomain('');
          setStaticIp('');
          setStaticRemark('');
          setStaticOpen(false);
        }}
      >
        <div className="space-y-3 mt-3 text-xs">
          <div>
            <div className="mb-1 opacity-75">特定域名 *</div>
            <Input
              value={staticDomain}
              onChange={(e) => setStaticDomain(e.target.value)}
              placeholder="例如：api.internal.dev"
              className="font-mono"
            />
          </div>
          <div>
            <div className="mb-1 opacity-75">固定解析 IP *</div>
            <Input
              value={staticIp}
              onChange={(e) => setStaticIp(e.target.value)}
              placeholder="例如：10.0.8.22"
              className="font-mono"
            />
          </div>
          <div>
            <div className="mb-1 opacity-75">备注</div>
            <Input value={staticRemark} onChange={(e) => setStaticRemark(e.target.value)} placeholder="可选说明" />
          </div>
        </div>
      </Modal>
    </div>
  );
};
