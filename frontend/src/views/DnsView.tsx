import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Empty, Input, InputNumber, Modal, Select, Switch, Tag, Tooltip, useThemeToken } from '../components/ui';
import type { ColumnDef, SortingState } from '@tanstack/react-table';
import { Database, Edit3, Plus, Radio, Search, Trash2 } from 'lucide-react';
import type { DNSCacheEntry, DNSConfig, DNSLogEntry, DNSLogQuery, DnsSubTab, StaticDNSRule } from '../types';
import { enNumericCollator, sortRows, useTableSort } from '../utils/sort';
import { VirtualDataTable } from '../components/VirtualDataTable';
import { useI18n } from '../i18n';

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
  const { t } = useI18n();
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

  const modeBadge = useCallback(
    (mode: string) => {
      const map: Record<string, { color: string; label: string }> = {
        'FAKE-IP': { color: 'blue', label: 'Fake-IP' },
        DOH_CACHE: { color: 'green', label: t('dns.modeDohCache') },
        DOH_UPSTREAM: { color: 'cyan', label: t('dns.modeDohUpstream') },
        STATIC: { color: 'purple', label: t('dns.modeStatic') },
        EXCLUDED: { color: 'orange', label: t('dns.modeExcluded') },
      };
      return map[mode] || { color: 'default', label: mode };
    },
    [t]
  );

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
    [dnsLogs, logSort.sort, modeBadge]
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
    [logSort.onSort]
  );
  const handleCacheSortChange = useCallback(
    (colId: string) => cacheSort.onSort(colId as CacheSortKey),
    [cacheSort.onSort]
  );
  const handleStaticSortChange = useCallback(
    (colId: string) => staticSort.onSort(colId as StaticSortKey),
    [staticSort.onSort]
  );

  const logColumns = useMemo<ColumnDef<DNSLogEntry, unknown>[]>(
    () => [
      {
        id: 'time',
        header: t('dns.colTime'),
        size: 96,
        minSize: 72,
        enableSorting: true,
        cell: ({ row }) => (
          <span className="font-mono text-xs opacity-60 tabular-nums whitespace-nowrap">{row.original.time}</span>
        ),
      },
      {
        id: 'domain',
        header: t('dns.colQueryDomain'),
        size: 190,
        minSize: 120,
        enableSorting: true,
        cell: ({ row }) => (
          <div className="font-mono text-xs truncate w-full" title={row.original.domain}>
            {row.original.domain}
          </div>
        ),
      },
      {
        id: 'qtype',
        header: t('dns.colType'),
        size: 72,
        minSize: 56,
        enableSorting: true,
        cell: ({ row }) => <Tag style={{ margin: 0 }}>{row.original.qtype}</Tag>,
      },
      {
        id: 'mode',
        header: t('dns.colMode'),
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
        header: t('dns.colReplyIp'),
        size: 140,
        minSize: 100,
        enableSorting: true,
        cell: ({ row }) => {
          const log = row.original;
          return (
            <span
              className="font-mono text-xs font-medium truncate w-full"
              style={{ color: log.mode === 'FAKE-IP' ? token.colorPrimary : '#389e0d' }}
              title={log.replyIp || undefined}
            >
              {log.replyIp || '—'}
            </span>
          );
        },
      },
      {
        id: 'detail',
        header: t('dns.colDetail'),
        size: 180,
        minSize: 100,
        enableSorting: true,
        cell: ({ row }) => (
          <div className="text-xs opacity-70 truncate w-full" title={row.original.detail || undefined}>
            {row.original.detail}
          </div>
        ),
      },
      {
        id: 'latency',
        header: t('dns.colLatency'),
        size: 80,
        minSize: 64,
        enableSorting: true,
        meta: { align: 'right' },
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums opacity-75 whitespace-nowrap">{row.original.latencyMs} ms</span>
        ),
      },
    ],
    [modeBadge, t, token.colorPrimary]
  );

  const cacheColumns = useMemo<ColumnDef<DNSCacheEntry, unknown>[]>(
    () => [
      {
        id: 'domain',
        header: t('dns.colDomain'),
        size: 240,
        minSize: 140,
        enableSorting: true,
        cell: ({ row }) => (
          <span className="font-mono text-xs truncate w-full" title={row.original.domain}>
            {row.original.domain}
          </span>
        ),
      },
      {
        id: 'recordType',
        header: t('dns.colType'),
        size: 90,
        minSize: 64,
        enableSorting: true,
        cell: ({ row }) => <Tag color="blue" style={{ margin: 0 }}>{row.original.recordType}</Tag>,
      },
      {
        id: 'ip',
        header: t('dns.colCachedIp'),
        size: 190,
        minSize: 110,
        enableSorting: true,
        cell: ({ row }) => (
          <span
            className="font-mono text-xs truncate w-full"
            style={{ color: token.colorPrimary }}
            title={row.original.ip}
          >
            {row.original.ip}
          </span>
        ),
      },
      {
        id: 'ttl',
        header: t('dns.colTtl'),
        size: 100,
        minSize: 72,
        enableSorting: true,
        cell: ({ row }) => (
          <span className="font-mono text-xs tabular-nums opacity-75 whitespace-nowrap">{row.original.ttl}s</span>
        ),
      },
      {
        id: 'source',
        header: t('dns.colSource'),
        size: 140,
        minSize: 80,
        enableSorting: true,
        cell: ({ row }) => (
          <span className="text-xs opacity-65 truncate w-full" title={row.original.source}>
            {row.original.source}
          </span>
        ),
      },
      {
        id: 'actions',
        header: t('dns.colActions'),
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
                {t('common.edit')}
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
    [onDeleteCache, t, token.colorPrimary]
  );

  const staticColumns = useMemo<ColumnDef<StaticDNSRule, unknown>[]>(
    () => [
      {
        id: 'domain',
        header: t('dns.colStaticDomain'),
        size: 220,
        minSize: 120,
        enableSorting: true,
        cell: ({ row }) => (
          <span className="font-mono text-xs font-medium truncate w-full" title={row.original.domain}>
            {row.original.domain}
          </span>
        ),
      },
      {
        id: 'ip',
        header: t('dns.colStaticIp'),
        size: 180,
        minSize: 110,
        enableSorting: true,
        cell: ({ row }) => (
          <span className="font-mono text-xs text-emerald-600 dark:text-emerald-400 truncate w-full" title={row.original.ip}>
            {row.original.ip}
          </span>
        ),
      },
      {
        id: 'remark',
        header: t('dns.colRemark'),
        size: 200,
        minSize: 100,
        enableSorting: true,
        cell: ({ row }) => (
          <span className="text-xs opacity-65 truncate w-full" title={row.original.remark || undefined}>
            {row.original.remark || '—'}
          </span>
        ),
      },
      {
        id: 'enabled',
        header: t('dns.colEnableActions'),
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
                <Tooltip title={t('common.edit')}>
                  <Button
                    type="text"
                    size="small"
                    icon={<Edit3 className="w-3.5 h-3.5" />}
                    onClick={() => openEditStatic(item)}
                  />
                </Tooltip>
                <Tooltip title={t('common.delete')}>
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
    [onDeleteStatic, onToggleStatic, openEditStatic, t]
  );

  const pageHeader =
    activeTab === 'logs'
      ? {
          title: t('dns.logsTitle'),
          subtitle: t('dns.logsSubtitle'),
        }
      : activeTab === 'cache'
        ? {
            title: t('dns.cacheTitle'),
            subtitle: t('dns.cacheSubtitle'),
          }
        : activeTab === 'static'
          ? {
              title: t('dns.staticTitle'),
              subtitle: t('dns.staticSubtitle'),
            }
          : {
              title: t('dns.excludeTitle'),
              subtitle: t('dns.excludeSubtitle'),
            };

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
              {t('dns.clearLogs')}
            </Button>
          )}
          {activeTab === 'cache' && (
            <Button danger icon={<Trash2 className="w-3.5 h-3.5" />} disabled={dnsCache.length === 0} onClick={onClearCache}>
              {t('dns.clearCache')}
            </Button>
          )}
          {activeTab === 'static' && (
            <Button type="primary" icon={<Plus className="w-3.5 h-3.5" />} onClick={openAddStatic}>
              {t('dns.addStatic')}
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
              <span>{t('dns.cardFakeIpTitle')}</span>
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
              {dnsConfig.mode === 'fake-ip' ? t('common.inEffect') : t('common.clickToEnable')}
            </span>
          </div>
          <p className="text-xs mt-1.5 leading-relaxed mb-0" style={{ color: token.colorTextSecondary }}>
            {t('dns.cardFakeIpDesc')}
          </p>
          <div className="mt-2.5 text-[11px] font-mono flex flex-wrap items-center gap-1.5 text-[var(--muted-foreground)]">
            <span>{t('dns.flowQuery')}</span>
            <span className="opacity-40">→</span>
            <span>{t('dns.flowReturnFakeIp')}</span>
            <span className="opacity-40">→</span>
            <span>{t('dns.flowLookup')}</span>
            <span className="opacity-40">→</span>
            <span>{t('dns.flowRemote')}</span>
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
              <span>{t('dns.cardDohTitle')}</span>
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
              {dnsConfig.mode === 'local-doh' ? t('common.inEffect') : t('common.clickToEnable')}
            </span>
          </div>
          <p className="text-xs mt-1.5 leading-relaxed mb-0" style={{ color: token.colorTextSecondary }}>
            {t('dns.cardDohDesc')}
          </p>
          <div className="mt-2.5 text-[11px] font-mono flex flex-wrap items-center gap-1.5 text-[var(--muted-foreground)]">
            <span>{t('dns.flowQuery')}</span>
            <span className="opacity-40">→</span>
            <span>{t('dns.flowCheckCache')}</span>
            <span className="opacity-40">→</span>
            <span>{t('dns.flowViaDoh')}</span>
            <span className="opacity-40">→</span>
            <span>{t('dns.flowWriteCache')}</span>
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
                  placeholder={t('dns.searchPlaceholder')}
                  allowClear
                  className="w-52"
                />
                <Select
                  value={logModeFilter}
                  onChange={setLogModeFilter}
                  className="w-32"
                  options={[
                    { value: 'ALL', label: t('dns.filterAllModes') },
                    { value: 'FAKE-IP', label: 'Fake-IP' },
                    { value: 'DOH', label: t('dns.filterDoh') },
                    { value: 'STATIC', label: t('dns.modeStatic') },
                    { value: 'EXCLUDED', label: t('dns.modeExcluded') },
                  ]}
                />
              </div>
              <span className="text-xs text-[var(--text-tertiary)] tabular-nums shrink-0">
                {dnsLogTotal > MAX_VISIBLE_DNS_LOGS
                  ? t('dns.logsShowing', { shown: sortedLogs.length, total: dnsLogTotal })
                  : t('dns.logsTotal', { total: dnsLogAllTotal })}
              </span>
            </>
          ) : (
            <>
              <Input
                prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                value={cacheSearch}
                onChange={(e) => setCacheSearch(e.target.value)}
                placeholder={t('dns.searchPlaceholder')}
                allowClear
                className="w-52"
              />
              <span className="text-xs text-[var(--text-tertiary)] tabular-nums shrink-0">
                {t('dns.cacheCount', { n: filteredCache.length })}
              </span>
            </>
          )}
        </div>
      )}

      {/* Sub-Tab Content */}
      {activeTab === 'exclude' ? (
        <div className="flex-1 min-h-0 overflow-y-auto rounded-[10px] border border-zinc-200/80 dark:border-white/[0.07] bg-[var(--card)] dark:bg-zinc-900/60 p-4 space-y-4">
          <p className="text-xs mb-0" style={{ color: token.colorTextSecondary }}>
            {t('dns.excludeBannerPrefix')}
            <code className="font-mono">*.lan</code>, <code className="font-mono">*.local</code>).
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
              placeholder={t('dns.excludePlaceholder')}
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
              {t('dns.addExclude')}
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
                emptyContent={<Empty description={t('dns.emptyLogs')} />}
                footer={
                  dnsLogTotal > MAX_VISIBLE_DNS_LOGS
                    ? t('dns.logsLimitNote', { max: MAX_VISIBLE_DNS_LOGS, total: dnsLogTotal })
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
                emptyContent={<Empty description={t('dns.emptyCache')} />}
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
                emptyContent={<Empty description={t('dns.emptyStatic')} />}
              />
            </div>
          )}
        </div>
      )}

      {/* Edit DNS Cache Modal */}
      <Modal
        open={Boolean(cacheEdit)}
        title={t('dns.editCacheTitle')}
        okText={t('dns.editCacheOk')}
        cancelText={t('common.cancel')}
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
              <div className="mb-1 opacity-75">{t('dns.colDomain')}</div>
              <Input disabled value={cacheEdit.domain} className="font-mono" />
            </div>
            <div>
              <div className="mb-1 opacity-75">{t('dns.fieldIp')}</div>
              <Input
                value={cacheEdit.ip}
                onChange={(e) => setCacheEdit({ ...cacheEdit, ip: e.target.value })}
                className="font-mono"
              />
            </div>
            <div>
              <div className="mb-1 opacity-75">{t('dns.fieldTtlSec')}</div>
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
        title={editingStatic ? t('dns.editStaticTitle') : t('dns.addStaticTitle')}
        okText={editingStatic ? t('dns.saveStaticOk') : t('dns.addStaticOk')}
        cancelText={t('common.cancel')}
        width={400}
        okButtonProps={{ disabled: staticSaving || !staticDomain.trim() || !staticIp.trim() }}
        onCancel={closeStaticModal}
        onOk={handleSubmitStatic}
      >
        <div className="space-y-3 mt-3 text-xs">
          <div>
            <div className="mb-1 opacity-75">{t('dns.colStaticDomain')} *</div>
            <Input
              value={staticDomain}
              onChange={(e) => setStaticDomain(e.target.value)}
              placeholder={t('dns.staticDomainPlaceholder')}
              className="font-mono"
            />
          </div>
          <div>
            <div className="mb-1 opacity-75">{t('dns.colStaticIp')} *</div>
            <Input
              value={staticIp}
              onChange={(e) => setStaticIp(e.target.value)}
              placeholder={t('dns.staticIpPlaceholder')}
              className="font-mono"
            />
          </div>
          <div>
            <div className="mb-1 opacity-75">{t('dns.colRemark')}</div>
            <Input
              value={staticRemark}
              onChange={(e) => setStaticRemark(e.target.value)}
              placeholder={t('dns.remarkPlaceholder')}
            />
          </div>
        </div>
      </Modal>
    </div>
  );
};
