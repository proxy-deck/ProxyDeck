import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Empty, Input, InputNumber, Modal, Select, Switch, Tag, Tooltip, useThemeToken } from '../components/ui';
import type { ColumnDef, SortingState } from '@tanstack/react-table';
import { Database, Edit3, Pin, Plus, Radio, ScrollText, Search, ShieldOff, Trash2 } from 'lucide-react';
import type { DNSCacheEntry, DNSConfig, DNSLogEntry, DNSLogQuery, DnsSubTab, StaticDNSRule } from '../types';
import { enNumericCollator, sortRows, useTableSort } from '../utils/sort';
import { VirtualDataTable } from '../components/VirtualDataTable';

const MAX_VISIBLE_DNS_LOGS = 100;

type DNSLogSortKey = 'time' | 'domain' | 'qtype' | 'mode' | 'replyIp' | 'detail' | 'latency';
type CacheSortKey = 'domain' | 'recordType' | 'ip' | 'ttl' | 'source';
type StaticSortKey = 'domain' | 'ip' | 'remark' | 'enabled';

interface DnsViewProps {
  activeTab: DnsSubTab;
  dnsConfig: DNSConfig;
  dnsLogs: DNSLogEntry[];
  dnsLogTotal: number;
  dnsLogAllTotal: number;
  onLogQueryChange: (q: DNSLogQuery) => void;
  dnsCache: DNSCacheEntry[];
  staticDns: StaticDNSRule[];
  excludedDomains: string[];
  onSetMode: (mode: 'fake-ip' | 'local-doh') => Promise<void>;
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
  activeTab,
  dnsConfig,
  dnsLogs,
  dnsLogTotal,
  dnsLogAllTotal,
  onLogQueryChange,
  dnsCache,
  staticDns,
  excludedDomains,
  onSetMode,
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
  const { token } = useThemeToken();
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

  useEffect(() => {
    const timer = window.setTimeout(() => {
      onLogQueryChange({
        search: logSearch.trim(),
        mode: logModeFilter,
        limit: MAX_VISIBLE_DNS_LOGS,
      });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [logSearch, logModeFilter, onLogQueryChange]);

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
      sortRows<DNSLogEntry, DNSLogSortKey>(
        dnsLogs,
        logSort.sort,
        (l, key) => {
          switch (key) {
            case 'time':
              return l.time;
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
        },
        (a, b) => enNumericCollator.compare(b.id, a.id)
      ),
    [dnsLogs, logSort.sort]
  );

  const sortedCache = useMemo(
    () =>
      sortRows<DNSCacheEntry, CacheSortKey>(
        filteredCache,
        cacheSort.sort,
        (c, key) => {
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
        },
        (a, b) =>
          enNumericCollator.compare(a.domain, b.domain) ||
          enNumericCollator.compare(a.id, b.id)
      ),
    [filteredCache, cacheSort.sort]
  );

  const sortedStatic = useMemo(
    () =>
      sortRows<StaticDNSRule, StaticSortKey>(
        staticDns,
        staticSort.sort,
        (r, key) => {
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
        },
        (a, b) =>
          enNumericCollator.compare(a.domain, b.domain) ||
          enNumericCollator.compare(a.id, b.id)
      ),
    [staticDns, staticSort.sort]
  );

  const logSorting = useMemo<SortingState>(
    () => [{ id: logSort.sort.key, desc: logSort.sort.dir === 'desc' }],
    [logSort.sort.key, logSort.sort.dir]
  );
  const cacheSorting = useMemo<SortingState>(
    () => [{ id: cacheSort.sort.key, desc: cacheSort.sort.dir === 'desc' }],
    [cacheSort.sort.key, cacheSort.sort.dir]
  );
  const staticSorting = useMemo<SortingState>(
    () => [{ id: staticSort.sort.key, desc: staticSort.sort.dir === 'desc' }],
    [staticSort.sort.key, staticSort.sort.dir]
  );

  const handleLogSortChange = useCallback(
    (colId: string) => logSort.onSort(colId as DNSLogSortKey),
    [logSort]
  );
  const handleCacheSortChange = useCallback(
    (colId: string) => cacheSort.onSort(colId as CacheSortKey),
    [cacheSort]
  );
  const handleStaticSortChange = useCallback(
    (colId: string) => staticSort.onSort(colId as StaticSortKey),
    [staticSort]
  );

  const logColumns = useMemo<ColumnDef<DNSLogEntry, unknown>[]>(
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
        id: 'domain',
        header: '查询域名',
        size: 190,
        minSize: 120,
        enableSorting: true,
        cell: ({ row }) => (
          <Tooltip title={row.original.domain}>
            <div className="font-mono text-xs truncate w-full">{row.original.domain}</div>
          </Tooltip>
        ),
      },
      {
        id: 'qtype',
        header: '类型',
        size: 72,
        minSize: 56,
        enableSorting: true,
        cell: ({ row }) => <Tag style={{ margin: 0 }}>{row.original.qtype}</Tag>,
      },
      {
        id: 'mode',
        header: '解析方式',
        size: 120,
        minSize: 88,
        enableSorting: true,
        cell: ({ row }) => {
          const badge = modeBadge(row.original.mode);
          return <Tag color={badge.color} style={{ margin: 0 }}>{badge.label}</Tag>;
        },
      },
      {
        id: 'replyIp',
        header: '返回 IP / Fake-IP',
        size: 140,
        minSize: 100,
        enableSorting: true,
        cell: ({ row }) => {
          const log = row.original;
          return (
            <Tooltip title={log.replyIp || undefined}>
              <span
                className="font-mono text-xs font-medium truncate w-full"
                style={{ color: log.mode === 'FAKE-IP' ? token.colorPrimary : '#389e0d' }}
              >
                {log.replyIp || '—'}
              </span>
            </Tooltip>
          );
        },
      },
      {
        id: 'detail',
        header: '说明 / 上游',
        size: 180,
        minSize: 100,
        enableSorting: true,
        cell: ({ row }) => (
          <Tooltip title={row.original.detail || undefined}>
            <div className="text-xs opacity-70 truncate w-full">{row.original.detail}</div>
          </Tooltip>
        ),
      },
      {
        id: 'latency',
        header: '耗时',
        size: 80,
        minSize: 64,
        enableSorting: true,
        meta: { align: 'right' },
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums opacity-75 whitespace-nowrap">{row.original.latencyMs} ms</span>
        ),
      },
    ],
    [token.colorPrimary]
  );

  const cacheColumns = useMemo<ColumnDef<DNSCacheEntry, unknown>[]>(
    () => [
      {
        id: 'domain',
        header: '域名',
        size: 240,
        minSize: 140,
        enableSorting: true,
        cell: ({ row }) => (
          <Tooltip title={row.original.domain}>
            <span className="font-mono text-xs truncate w-full">{row.original.domain}</span>
          </Tooltip>
        ),
      },
      {
        id: 'recordType',
        header: '类型',
        size: 90,
        minSize: 64,
        enableSorting: true,
        cell: ({ row }) => <Tag color="blue" style={{ margin: 0 }}>{row.original.recordType}</Tag>,
      },
      {
        id: 'ip',
        header: '缓存解析 IP',
        size: 190,
        minSize: 110,
        enableSorting: true,
        cell: ({ row }) => (
          <Tooltip title={row.original.ip}>
            <span className="font-mono text-xs truncate w-full" style={{ color: token.colorPrimary }}>
              {row.original.ip}
            </span>
          </Tooltip>
        ),
      },
      {
        id: 'ttl',
        header: '剩余 TTL',
        size: 100,
        minSize: 72,
        enableSorting: true,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums opacity-75 whitespace-nowrap">{row.original.ttl}s</span>
        ),
      },
      {
        id: 'source',
        header: '来源',
        size: 140,
        minSize: 80,
        enableSorting: true,
        cell: ({ row }) => (
          <Tooltip title={row.original.source}>
            <span className="text-xs opacity-65 truncate w-full">{row.original.source}</span>
          </Tooltip>
        ),
      },
      {
        id: 'actions',
        header: '操作',
        size: 112,
        minSize: 100,
        enableSorting: false,
        enableResizing: false,
        meta: { align: 'right' },
        cell: ({ row }) => {
          const item = row.original;
          return (
            <div className="inline-flex items-center gap-1 whitespace-nowrap">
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
          );
        },
      },
    ],
    [onDeleteCache, token.colorPrimary]
  );

  const staticColumns = useMemo<ColumnDef<StaticDNSRule, unknown>[]>(
    () => [
      {
        id: 'domain',
        header: '特定域名',
        size: 220,
        minSize: 120,
        enableSorting: true,
        cell: ({ row }) => (
          <Tooltip title={row.original.domain}>
            <span className="font-mono text-xs font-medium truncate w-full">
              {row.original.domain}
            </span>
          </Tooltip>
        ),
      },
      {
        id: 'ip',
        header: '固定解析 IP',
        size: 180,
        minSize: 110,
        enableSorting: true,
        cell: ({ row }) => (
          <Tooltip title={row.original.ip}>
            <span className="font-mono text-xs text-[#389e0d] truncate w-full">
              {row.original.ip}
            </span>
          </Tooltip>
        ),
      },
      {
        id: 'remark',
        header: '备注',
        size: 200,
        minSize: 100,
        enableSorting: true,
        cell: ({ row }) => (
          <Tooltip title={row.original.remark || undefined}>
            <span className="text-xs opacity-65 truncate w-full">
              {row.original.remark || '—'}
            </span>
          </Tooltip>
        ),
      },
      {
        id: 'enabled',
        header: '启用 / 操作',
        size: 112,
        minSize: 96,
        enableSorting: true,
        enableResizing: false,
        meta: { align: 'right' },
        cell: ({ row }) => {
          const item = row.original;
          return (
            <div className="inline-flex items-center justify-end gap-2 whitespace-nowrap">
              <Switch size="small" checked={item.enabled} onChange={(c) => onToggleStatic(item.id, c)} />
              <Button
                type="text"
                danger
                size="small"
                icon={<Trash2 className="w-3.5 h-3.5" />}
                onClick={() => onDeleteStatic(item.id)}
              />
            </div>
          );
        },
      },
    ],
    [onDeleteStatic, onToggleStatic]
  );

  const pageHeader =
    activeTab === 'logs'
      ? {
          title: 'DNS 请求日志',
          subtitle: '在 TUN 拦截层实时记录系统 DNS 查询、解析方式与响应耗时',
        }
      : activeTab === 'cache'
        ? {
            title: '本地 DNS 缓存',
            subtitle: '查看、编辑或清理当前模式下的本地解析缓存与 Fake-IP 映射记录',
          }
        : activeTab === 'static'
          ? {
              title: '固定 DNS 解析',
              subtitle: '为特定域名指定静态 IP 映射，优先于 Fake-IP 与 DoH 上游解析生效',
            }
          : {
              title: '排除域名',
              subtitle: '匹配的域名将绕过 Fake-IP 与 DoH 拦截，直接交由操作系统本地 DNS 解析',
            };

  const logSummaryLabel =
    dnsLogTotal > MAX_VISIBLE_DNS_LOGS
      ? `DNS 请求日志 (显示 ${sortedLogs.length} / ${dnsLogTotal})`
      : `DNS 请求日志 (${dnsLogAllTotal})`;

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="shrink-0">
        <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
          {pageHeader.title}
        </h1>
        <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
          {pageHeader.subtitle}
        </p>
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
            <Tag color="blue" style={{ margin: 0 }}>发起查询</Tag>→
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
            <Tag color="green" style={{ margin: 0 }}>发起查询</Tag>→
            <Tag color="green" style={{ margin: 0 }}>查本地缓存</Tag>→
            <Tag color="green" style={{ margin: 0 }}>经代理走 DoH</Tag>→
            <Tag color="green" style={{ margin: 0 }}>写入 TTL 缓存</Tag>
          </div>
        </div>
      </div>

      {/* Sub-Tab Content */}
      <div
        className="flex-1 min-h-0 flex flex-col rounded-[8px] border overflow-hidden"
        style={{ backgroundColor: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
      >
        <div
          className="flex items-center justify-between gap-3 px-4 border-b min-h-[46px] shrink-0"
          style={{ borderColor: token.colorBorderSecondary }}
        >
          <div className="flex items-center gap-2 min-w-0">
            {activeTab === 'logs' && (
              <>
                <ScrollText className="w-4 h-4 shrink-0" style={{ color: token.colorPrimary }} />
                <span className="font-medium text-[14px] truncate" style={{ color: token.colorText }}>
                  {logSummaryLabel}
                </span>
              </>
            )}
            {activeTab === 'cache' && (
              <>
                <Database className="w-4 h-4 shrink-0" style={{ color: token.colorPrimary }} />
                <span className="font-medium text-[14px] truncate" style={{ color: token.colorText }}>
                  本地 DNS 缓存 ({filteredCache.length})
                </span>
              </>
            )}
            {activeTab === 'static' && (
              <>
                <Pin className="w-4 h-4 shrink-0" style={{ color: token.colorPrimary }} />
                <span className="font-medium text-[14px] truncate" style={{ color: token.colorText }}>
                  固定 DNS 解析 ({staticDns.length})
                </span>
              </>
            )}
            {activeTab === 'exclude' && (
              <>
                <ShieldOff className="w-4 h-4 shrink-0" style={{ color: token.colorPrimary }} />
                <span className="font-medium text-[14px] truncate" style={{ color: token.colorText }}>
                  排除域名 ({excludedDomains.length})
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2 py-2 shrink-0 flex-nowrap">
            {activeTab === 'logs' && (
              <>
                <Input
                  prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="搜索域名或 IP..."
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
                <Button danger icon={<Trash2 className="w-3.5 h-3.5" />} disabled={dnsLogAllTotal === 0} onClick={onClearLogs}>
                  清空日志
                </Button>
              </>
            )}

            {activeTab === 'cache' && (
              <>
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
              </>
            )}

            {activeTab === 'static' && (
              <Button type="primary" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => setStaticOpen(true)}>
                新增固定解析
              </Button>
            )}
          </div>
        </div>

        {/* Sub-Tab 0: DNS Request Logs */}
        {activeTab === 'logs' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <VirtualDataTable<DNSLogEntry>
              tableId="dns-logs"
              data={sortedLogs}
              columns={logColumns}
              getRowKey={(l) => l.id}
              estimateRowHeight={() => 40}
              sorting={logSorting}
              onSortChange={handleLogSortChange}
              flexColumnId="detail"
              emptyContent={<Empty description="暂无 DNS 请求日志" />}
              footer={
                dnsLogTotal > MAX_VISIBLE_DNS_LOGS
                  ? `仅显示前 ${MAX_VISIBLE_DNS_LOGS} 条（SQLite 共匹配 ${dnsLogTotal} 条），可通过搜索或筛选查询全部日志`
                  : undefined
              }
            />
          </div>
        )}

        {/* Sub-Tab 1: Local DNS Cache Table */}
        {activeTab === 'cache' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <VirtualDataTable<DNSCacheEntry>
              tableId="dns-cache"
              data={sortedCache}
              columns={cacheColumns}
              getRowKey={(c) => c.id}
              estimateRowHeight={() => 46}
              sorting={cacheSorting}
              onSortChange={handleCacheSortChange}
              flexColumnId="domain"
              stickyRightColumnId="actions"
              emptyContent={<Empty description="当前缓存为空" />}
            />
          </div>
        )}

        {/* Sub-Tab 2: Static DNS */}
        {activeTab === 'static' && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <VirtualDataTable<StaticDNSRule>
              tableId="dns-static"
              data={sortedStatic}
              columns={staticColumns}
              getRowKey={(r) => r.id}
              estimateRowHeight={() => 46}
              sorting={staticSorting}
              onSortChange={handleStaticSortChange}
              flexColumnId="remark"
              stickyRightColumnId="enabled"
              emptyContent={<Empty description="暂无固定 DNS 解析规则" />}
            />
          </div>
        )}

        {/* Sub-Tab 3: Excluded Domains */}
        {activeTab === 'exclude' && (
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
                  try {
                    await onAddExcluded(newExcluded.trim());
                    setNewExcluded('');
                  } catch {
                    // Error already toasted by caller; keep input open.
                  }
                }}
                placeholder="输入排除域名模式，例如 *.corp.lan"
                className="w-72 font-mono"
              />
              <Button
                type="primary"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={async () => {
                  if (!newExcluded.trim()) return;
                  try {
                    await onAddExcluded(newExcluded.trim());
                    setNewExcluded('');
                  } catch {
                    // Error already toasted by caller; keep input open.
                  }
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
          try {
            await onEditCache(cacheEdit.domain, cacheEdit.ip, cacheEdit.ttl);
            setCacheEdit(null);
          } catch {
            // Error already toasted by caller; keep modal open.
          }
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
          try {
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
          } catch {
            // Error already toasted by caller; keep modal open.
          }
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
