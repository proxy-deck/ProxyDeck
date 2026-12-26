import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Empty, Input, InputNumber, Modal, Select, Switch, Tag, Tooltip, useThemeToken } from '../components/ui';
import type { ColumnDef, SortingState } from '@tanstack/react-table';
import { Database, Edit3, Plus, Radio, Search, Trash2 } from 'lucide-react';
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
  onUpdateStatic: (rule: StaticDNSRule) => Promise<void>;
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
  onUpdateStatic,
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
  const [editingStatic, setEditingStatic] = useState<StaticDNSRule | null>(null);
  const [staticSaving, setStaticSaving] = useState(false);
  const [staticDomain, setStaticDomain] = useState('');
  const [staticIp, setStaticIp] = useState('');
  const [staticRemark, setStaticRemark] = useState('');

  const openAddStatic = useCallback(() => {
    setEditingStatic(null);
    setStaticDomain('');
    setStaticIp('');
    setStaticRemark('');
    setStaticOpen(true);
  }, []);

  const openEditStatic = useCallback((item: StaticDNSRule) => {
    setEditingStatic(item);
    setStaticDomain(item.domain);
    setStaticIp(item.ip);
    setStaticRemark(item.remark || '');
    setStaticOpen(true);
  }, []);

  const closeStaticModal = useCallback(() => {
    setStaticOpen(false);
    setEditingStatic(null);
  }, []);

  const handleSubmitStatic = useCallback(async () => {
    const domain = staticDomain.trim();
    const ip = staticIp.trim();
    const remark = staticRemark.trim();
    if (!domain || !ip || staticSaving) return;
    setStaticSaving(true);
    try {
      if (editingStatic) {
        await onUpdateStatic({
          ...editingStatic,
          domain,
          ip,
          remark,
        });
      } else {
        await onAddStatic({
          id: '',
          domain,
          ip,
          enabled: true,
          remark,
        });
      }
      setStaticDomain('');
      setStaticIp('');
      setStaticRemark('');
      setStaticOpen(false);
      setEditingStatic(null);
    } catch {
      // Error already toasted by caller; keep modal open.
    } finally {
      setStaticSaving(false);
    }
  }, [editingStatic, onAddStatic, onUpdateStatic, staticDomain, staticIp, staticRemark, staticSaving]);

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
            <span className="font-mono text-xs text-emerald-600 dark:text-emerald-400 truncate w-full">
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
        size: 132,
        minSize: 112,
        enableSorting: true,
        enableResizing: false,
        meta: { align: 'right' },
        cell: ({ row }) => {
          const item = row.original;
          return (
            <div className="inline-flex items-center justify-end gap-2 whitespace-nowrap">
              <Switch size="small" checked={item.enabled} onChange={(c) => onToggleStatic(item.id, c)} />
              <div className="inline-flex items-center gap-0.5">
                <Tooltip title="编辑">
                  <Button
                    type="text"
                    size="small"
                    icon={<Edit3 className="w-3.5 h-3.5" />}
                    onClick={() => openEditStatic(item)}
                  />
                </Tooltip>
                <Tooltip title="删除">
                  <Button
                    type="text"
                    danger
                    size="small"
                    icon={<Trash2 className="w-3.5 h-3.5" />}
                    onClick={() => onDeleteStatic(item.id)}
                  />
                </Tooltip>
              </div>
            </div>
          );
        },
      },
    ],
    [onDeleteStatic, onToggleStatic, openEditStatic]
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
      <div className="shrink-0 flex items-center justify-between gap-4 flex-wrap">
        <div className="min-w-0">
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            {pageHeader.title}
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            {pageHeader.subtitle}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {activeTab === 'logs' && (
            <Button danger icon={<Trash2 className="w-3.5 h-3.5" />} disabled={dnsLogAllTotal === 0} onClick={onClearLogs}>
              清空日志
            </Button>
          )}
          {activeTab === 'cache' && (
            <Button danger icon={<Trash2 className="w-3.5 h-3.5" />} disabled={dnsCache.length === 0} onClick={onClearCache}>
              清空缓存
            </Button>
          )}
          {activeTab === 'static' && (
            <Button type="primary" icon={<Plus className="w-3.5 h-3.5" />} onClick={openAddStatic}>
              新增固定解析
            </Button>
          )}
        </div>
      </div>

      {/* Mode Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 shrink-0">
        <div
          onClick={() => onSetMode('fake-ip')}
          className={`rounded-[10px] border p-3.5 cursor-pointer transition-colors ${
            dnsConfig.mode === 'fake-ip'
              ? 'border-[var(--primary)]/55 bg-[var(--info-bg)]'
              : 'border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 hover:border-zinc-300 dark:hover:border-white/[0.14]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-[14px]">
              <Radio className="w-4 h-4 shrink-0" style={{ color: token.colorPrimary }} />
              <span>模式一：DNS via Proxy（Fake-IP）</span>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 text-[11px] font-medium shrink-0 ${
                dnsConfig.mode === 'fake-ip'
                  ? 'text-[var(--info-text)]'
                  : 'text-[var(--text-tertiary)]'
              }`}
            >
              {dnsConfig.mode === 'fake-ip' && (
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--primary)] shrink-0" />
              )}
              {dnsConfig.mode === 'fake-ip' ? '当前生效' : '点击启用'}
            </span>
          </div>
          <p className="text-xs mt-1.5 leading-relaxed mb-0" style={{ color: token.colorTextSecondary }}>
            本地即时返回保留网段假 IP（如 198.18.x.x）；TUN 拦截到数据包后查表还原真实域名，直接经代理交由远端解析，零 DNS 泄露。
          </p>
          <div className="mt-2.5 text-[11px] font-mono flex flex-wrap items-center gap-1.5 text-[var(--muted-foreground)]">
            <span>发起查询</span>
            <span className="opacity-40">→</span>
            <span>返回 Fake-IP</span>
            <span className="opacity-40">→</span>
            <span>查表还原</span>
            <span className="opacity-40">→</span>
            <span>远端解析</span>
          </div>
        </div>

        <div
          onClick={() => onSetMode('local-doh')}
          className={`rounded-[10px] border p-3.5 cursor-pointer transition-colors ${
            dnsConfig.mode === 'local-doh'
              ? 'border-emerald-500/45 bg-emerald-500/[0.07] dark:border-emerald-400/40 dark:bg-emerald-400/[0.06]'
              : 'border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 hover:border-zinc-300 dark:hover:border-white/[0.14]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-[14px]">
              <Database className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>模式二：本地 DoH + 智能缓存</span>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 text-[11px] font-medium shrink-0 ${
                dnsConfig.mode === 'local-doh'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-[var(--text-tertiary)]'
              }`}
            >
              {dnsConfig.mode === 'local-doh' && (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
              )}
              {dnsConfig.mode === 'local-doh' ? '当前生效' : '点击启用'}
            </span>
          </div>
          <p className="text-xs mt-1.5 leading-relaxed mb-0" style={{ color: token.colorTextSecondary }}>
            通过指定代理节点发起加密 DoH（DNS over HTTPS）查询，获取真实 IP 后写入本地高速缓存，可精细配置 TTL 并手动编辑或清理记录。
          </p>
          <div className="mt-2.5 text-[11px] font-mono flex flex-wrap items-center gap-1.5 text-[var(--muted-foreground)]">
            <span>发起查询</span>
            <span className="opacity-40">→</span>
            <span>查本地缓存</span>
            <span className="opacity-40">→</span>
            <span>经代理走 DoH</span>
            <span className="opacity-40">→</span>
            <span>写入 TTL 缓存</span>
          </div>
        </div>
      </div>

      {/* Borderless Toolbar for Logs / Cache */}
      {(activeTab === 'logs' || activeTab === 'cache') && (
        <div className="shrink-0 flex items-center justify-between gap-2 flex-wrap">
          {activeTab === 'logs' ? (
            <>
              <div className="flex items-center gap-2 flex-wrap">
                <Input
                  prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="搜索域名或 IP..."
                  allowClear
                  className="w-52"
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
              </div>
              <span className="text-xs text-[var(--text-tertiary)] tabular-nums shrink-0">
                {dnsLogTotal > MAX_VISIBLE_DNS_LOGS
                  ? `显示 ${sortedLogs.length} / ${dnsLogTotal} 条`
                  : `共 ${dnsLogAllTotal} 条`}
              </span>
            </>
          ) : (
            <>
              <Input
                prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                value={cacheSearch}
                onChange={(e) => setCacheSearch(e.target.value)}
                placeholder="搜索域名或 IP..."
                allowClear
                className="w-52"
              />
              <span className="text-xs text-[var(--text-tertiary)] tabular-nums shrink-0">
                共 {filteredCache.length} 条缓存
              </span>
            </>
          )}
        </div>
      )}

      {/* Sub-Tab Content */}
      {activeTab === 'exclude' ? (
        <div className="flex-1 min-h-0 overflow-y-auto rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 space-y-4">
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
      ) : (
        <div className="flex-1 min-h-0 flex flex-col rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/40 overflow-hidden">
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
        </div>
      )}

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

      {/* Add / Edit Static DNS Modal */}
      <Modal
        open={staticOpen}
        title={editingStatic ? '编辑固定 DNS 解析' : '新增固定 DNS 解析'}
        okText={editingStatic ? '保存修改' : '添加解析'}
        cancelText="取消"
        width={400}
        okButtonProps={{ disabled: staticSaving || !staticDomain.trim() || !staticIp.trim() }}
        onCancel={closeStaticModal}
        onOk={handleSubmitStatic}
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
            <Input
              value={staticRemark}
              onChange={(e) => setStaticRemark(e.target.value)}
              placeholder="可选说明"
            />
          </div>
        </div>
      </Modal>
    </div>
  );
};
