import React, { useEffect, useMemo, useState } from 'react';
import { Button, Empty, Input, Modal, Select, Tag, Tooltip, useThemeToken } from './ui';
import { ArrowDown, ArrowUp, Ban, Check, ChevronsUpDown, Cloud, Globe, Layers, Search, Zap } from 'lucide-react';
import type { ProxyGraph, ProxyNode, Subscription } from '../types';
import { latencyColorClass, protocolColor } from '../utils/format';
import { zhCollator } from '../utils/sort';
import { useTelemetryStore, type ProxyLatencyEntry } from '../stores';
import { useI18n, type TFunction } from '../i18n';

const EMPTY_LATENCIES: Record<string, ProxyLatencyEntry> = {};

const TARGET_TRIGGER_TONES: Record<string, { dot: string; text: string }> = {
  green: { dot: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-400' },
  red: { dot: 'bg-rose-500', text: 'text-rose-700 dark:text-rose-400' },
  purple: { dot: 'bg-purple-500', text: 'text-purple-700 dark:text-purple-300' },
  cyan: { dot: 'bg-cyan-500', text: 'text-cyan-700 dark:text-cyan-300' },
  geekblue: { dot: 'bg-indigo-500', text: 'text-indigo-700 dark:text-indigo-300' },
  blue: { dot: 'bg-blue-500', text: 'text-blue-700 dark:text-blue-300' },
};

export interface TargetPickerTriggerProps {
  label: string;
  color?: string;
  size?: 'small' | 'middle';
  tooltip?: string;
  className?: string;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
}

export const TargetPickerTrigger: React.FC<TargetPickerTriggerProps> = ({
  label,
  color = 'blue',
  size = 'middle',
  tooltip,
  className = '',
  onClick,
}) => {
  const tone = TARGET_TRIGGER_TONES[color] || TARGET_TRIGGER_TONES.blue;
  const sizeCls = size === 'small' ? 'h-7 px-2.5 text-xs' : 'h-8 px-2.5 text-[13px]';
  const btn = (
    <button
      type="button"
      onClick={onClick}
      className={`group/picker w-full ${sizeCls} inline-flex items-center justify-between gap-2 rounded-md border border-zinc-200/90 dark:border-white/[0.12] bg-white/80 dark:bg-white/[0.04] hover:border-[var(--primary)]/60 hover:bg-zinc-50 dark:hover:bg-white/[0.08] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--ring)] transition-all cursor-pointer text-left min-w-0 ${className}`}
    >
      <span className="inline-flex items-center gap-1.5 min-w-0 flex-1">
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tone.dot}`} />
        <span className={`font-medium truncate ${tone.text}`}>{label}</span>
      </span>
      <ChevronsUpDown className="w-3.5 h-3.5 shrink-0 opacity-45 group-hover/picker:opacity-90 transition-opacity" />
    </button>
  );
  return tooltip ? <Tooltip title={tooltip}>{btn}</Tooltip> : btn;
};

interface TargetPickerModalProps {
  open: boolean;
  value: string;
  proxies: ProxyNode[];
  proxyGraphs: ProxyGraph[];
  subscriptions: Subscription[];
  allowReject?: boolean;
  title?: string;
  onSelect: (value: string) => void;
  onCancel: () => void;
}

type EntryKind = 'strategy' | 'group' | 'sub' | 'node';
type SortKey = 'default' | 'name' | 'latency' | 'protocol';
type SortDir = 'asc' | 'desc';

interface PickerEntry {
  value: string;
  label: string;
  kind: EntryKind;
  subtitle: string;
  group?: string;
  protocol?: string;
  latency?: number;
  searchText: string;
  sectionKey: string;
  sectionLabel: string;
}

const KIND_LABEL_KEYS: Record<EntryKind, 'target.typeStrategy' | 'target.typeGroup' | 'target.typeSub' | 'target.typeNodeShort'> = {
  strategy: 'target.typeStrategy',
  group: 'target.typeGroup',
  sub: 'target.typeSub',
  node: 'target.typeNodeShort',
};

const KIND_COLORS: Record<EntryKind, string> = {
  strategy: 'default',
  group: 'purple',
  sub: 'geekblue',
  node: 'blue',
};

const latencyText = (latency: number | undefined, t: TFunction) => {
  if (latency === undefined) return '';
  if (latency > 0) return `${latency} ms`;
  if (latency < 0) return t('common.timeout');
  return t('common.untested');
};

const latencySortValue = (latency?: number) => {
  if (latency === undefined) return Number.MAX_SAFE_INTEGER;
  if (latency > 0) return latency;
  if (latency === 0) return 1_000_000_000;
  return 1_100_000_000;
};

export const TargetPickerModal: React.FC<TargetPickerModalProps> = ({
  open,
  value,
  proxies: rawProxies,
  proxyGraphs,
  subscriptions,
  allowReject = true,
  title,
  onSelect,
  onCancel,
}) => {
  const { token } = useThemeToken();
  const { t } = useI18n();
  const resolvedTitle = title ?? t('target.pickerTitle');
  const proxyLatencies = useTelemetryStore((s) => (open ? s.proxyLatencies : EMPTY_LATENCIES));
  const proxies = useMemo(() => {
    if (!open || proxyLatencies === EMPTY_LATENCIES) return rawProxies;
    let changed = false;
    const merged = rawProxies.map((p) => {
      const live = proxyLatencies[p.id];
      if (!live || p.latency === live.latency) return p;
      changed = true;
      return { ...p, latency: live.latency, status: live.status, lastError: live.lastError };
    });
    return changed ? merged : rawProxies;
  }, [open, rawProxies, proxyLatencies]);
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | EntryKind>('all');
  const [sectionFilter, setSectionFilter] = useState('all');
  const [sortKey, setSortKey] = useState<SortKey>('default');
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  useEffect(() => {
    if (open) {
      setQuery('');
      setKindFilter('all');
      setSectionFilter('all');
      setSortKey('default');
      setSortDir('asc');
    }
  }, [open]);

  const entries = useMemo<PickerEntry[]>(() => {
    const list: PickerEntry[] = [
      {
        value: 'DIRECT',
        label: t('common.direct'),
        kind: 'strategy',
        subtitle: t('target.directSubtitle'),
        searchText: 'DIRECT 直连 direct',
        sectionKey: 'strategy',
        sectionLabel: t('target.typeStrategy'),
      },
      ...(allowReject
        ? [
            {
              value: 'REJECT',
              label: t('common.reject'),
              kind: 'strategy' as EntryKind,
              subtitle: t('target.rejectSubtitle'),
              searchText: 'REJECT 阻断 reject',
              sectionKey: 'strategy',
              sectionLabel: t('target.typeStrategy'),
            },
          ]
        : []),
    ];

    const customGraphs = proxyGraphs.filter((g) => !g.subscriptionId);
    const subGraphs = proxyGraphs.filter((g) => Boolean(g.subscriptionId));

    customGraphs.forEach((g) => {
      const modeLabel = g.kind === 'chain' ? t('target.chainMode') : t('target.lbMode');
      list.push({
        value: g.id,
        label: g.name,
        kind: 'group',
        subtitle: t('target.groupSubtitle', { mode: modeLabel, count: g.nodes.length }),
        searchText: `${g.name} ${modeLabel} 代理编排 代理组 graph group ${g.remark || ''}`.toLowerCase(),
        sectionKey: 'proxy-graph',
        sectionLabel: t('target.customGraphsSection'),
      });
    });

    subGraphs.forEach((g) => {
      const modeLabel = g.kind === 'chain' ? t('target.chainMode') : t('target.lbMode');
      list.push({
        value: g.id,
        label: g.name,
        kind: 'group',
        subtitle: t('target.subGroupSubtitle', {
          mode: modeLabel,
          count: g.nodes.length,
          source: g.source || t('target.subSourceFallback'),
        }),
        searchText: `${g.name} ${modeLabel} ${g.source || ''} 订阅代理编排 代理编排 graph ${g.remark || ''}`.toLowerCase(),
        sectionKey: 'sub-proxy-graph',
        sectionLabel: t('target.subGraphsSection'),
      });
    });

    subscriptions.forEach((sub) => {
      list.push({
        value: `sub-group:${sub.id}`,
        label: t('target.subPoolNamed', { name: sub.name }),
        kind: 'sub',
        subtitle: t('target.subPoolSubtitle', { count: sub.nodeCount }),
        searchText: `订阅 ${sub.name} sub-group ${sub.id}`.toLowerCase(),
        sectionKey: 'sub-group',
        sectionLabel: t('target.subPool'),
      });
    });

    const manual: ProxyNode[] = [];
    const bySubId = new Map<string, ProxyNode[]>();
    const bySource = new Map<string, ProxyNode[]>();
    subscriptions.forEach((sub) => bySubId.set(sub.id, []));
    const subByName = new Map(subscriptions.map((sub) => [sub.name, sub]));

    proxies.forEach((p) => {
      if (p.subscriptionId && bySubId.has(p.subscriptionId)) {
        bySubId.get(p.subscriptionId)!.push(p);
        return;
      }
      const matchedSub = p.source ? subByName.get(p.source) : undefined;
      if (matchedSub) {
        bySubId.get(matchedSub.id)!.push(p);
        return;
      }
      if (p.source && p.source !== '手动添加') {
        let arr = bySource.get(p.source);
        if (!arr) {
          arr = [];
          bySource.set(p.source, arr);
        }
        arr.push(p);
        return;
      }
      manual.push(p);
    });

    const nodeEntry = (
      p: ProxyNode,
      sectionKey: string,
      sectionLabel: string
    ): PickerEntry => {
      const protocol = p.protocol || '';
      const source = p.source || '';
      return {
        value: p.id,
        label: p.name,
        kind: 'node',
        subtitle: `${p.host}:${p.port}`,
        group: source === '手动添加' ? t('proxies.sourceManual') : source,
        protocol,
        latency: p.latency,
        searchText: `${p.name} ${protocol} ${p.host} ${p.port} ${source} ${p.remark || ''}`.toLowerCase(),
        sectionKey,
        sectionLabel,
      };
    };

    subscriptions.forEach((sub) => {
      const subNodes = bySubId.get(sub.id) || [];
      if (subNodes.length === 0) return;
      const sectionKey = `sub-nodes:${sub.id}`;
      const sectionLabel = t('target.subSection', { name: sub.name, count: subNodes.length });
      subNodes.forEach((node) => list.push(nodeEntry(node, sectionKey, sectionLabel)));
    });

    bySource.forEach((srcNodes, source) => {
      const sectionKey = `source-nodes:${source}`;
      const sectionLabel = t('target.sourceSection', { source, count: srcNodes.length });
      srcNodes.forEach((node) => list.push(nodeEntry(node, sectionKey, sectionLabel)));
    });

    if (manual.length > 0) {
      const sectionLabel = t('target.manualSection', { count: manual.length });
      manual.forEach((node) => list.push(nodeEntry(node, 'manual-nodes', sectionLabel)));
    }

    return list;
  }, [proxies, proxyGraphs, subscriptions, allowReject, t]);

  const sectionOptions = useMemo(() => {
    const sections: { value: string; label: string; count: number }[] = [];
    const byKey = new Map<string, { value: string; label: string; count: number }>();
    entries.forEach((entry) => {
      let section = byKey.get(entry.sectionKey);
      if (!section) {
        section = { value: entry.sectionKey, label: entry.sectionLabel, count: 0 };
        byKey.set(entry.sectionKey, section);
        sections.push(section);
      }
      section.count++;
    });
    return [
      { value: 'all', label: t('target.allGroups') },
      ...sections.map((section) => ({
        value: section.value,
        label: `${section.label} (${section.count})`,
      })),
    ];
  }, [entries, t]);

  const visibleEntries = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = entries.filter((entry) => {
      if (kindFilter !== 'all' && entry.kind !== kindFilter) return false;
      if (sectionFilter !== 'all' && entry.sectionKey !== sectionFilter) return false;
      if (!q) return true;
      return entry.searchText.includes(q);
    });
    if (sortKey === 'default') return filtered;
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case 'name':
          cmp = zhCollator.compare(a.label, b.label);
          break;
        case 'protocol':
          cmp = zhCollator.compare(a.protocol || '', b.protocol || '');
          break;
        case 'latency': {
          const av = latencySortValue(a.latency);
          const bv = latencySortValue(b.latency);
          // Keep items without latency / timed-out items after online nodes regardless of direction.
          const aOnline = a.latency !== undefined && a.latency > 0;
          const bOnline = b.latency !== undefined && b.latency > 0;
          if (aOnline !== bOnline) return aOnline ? -1 : 1;
          if (aOnline && bOnline) {
            cmp = (a.latency! - b.latency!) * dir;
            return cmp !== 0 ? cmp : zhCollator.compare(a.label, b.label);
          }
          if (av !== bv) return av - bv;
          cmp = zhCollator.compare(a.label, b.label);
          break;
        }
      }
      if (cmp === 0) cmp = zhCollator.compare(a.label, b.label);
      return cmp * (sortKey === 'latency' ? 1 : dir);
    });
  }, [entries, query, kindFilter, sectionFilter, sortKey, sortDir]);

  const groupedSections = useMemo(() => {
    const sections: { key: string; label: string; items: PickerEntry[] }[] = [];
    const byKey = new Map<string, { key: string; label: string; items: PickerEntry[] }>();
    visibleEntries.forEach((entry) => {
      let section = byKey.get(entry.sectionKey);
      if (!section) {
        section = { key: entry.sectionKey, label: entry.sectionLabel, items: [] };
        byKey.set(entry.sectionKey, section);
        sections.push(section);
      }
      section.items.push(entry);
    });
    return sections;
  }, [visibleEntries]);

  const renderEntryIcon = (entry: PickerEntry) => {
    let icon: React.ReactNode;
    let color: string;
    let bg: string;
    if (entry.value === 'DIRECT') {
      icon = <Zap className="w-4 h-4" />;
      color = '#389e0d';
      bg = 'rgba(82, 196, 26, 0.12)';
    } else if (entry.value === 'REJECT') {
      icon = <Ban className="w-4 h-4" />;
      color = '#cf1322';
      bg = 'rgba(255, 77, 79, 0.12)';
    } else if (entry.kind === 'group') {
      icon = <Layers className="w-4 h-4" />;
      color = '#722ed1';
      bg = 'rgba(114, 46, 209, 0.12)';
    } else if (entry.kind === 'sub') {
      icon = <Cloud className="w-4 h-4" />;
      color = '#2f54eb';
      bg = 'rgba(47, 84, 235, 0.12)';
    } else {
      icon = <Globe className="w-4 h-4" />;
      color = '#1677ff';
      bg = 'rgba(22, 119, 255, 0.1)';
    }
    return (
      <span
        className="w-8 h-8 rounded-[8px] shrink-0 inline-flex items-center justify-center"
        style={{ color, backgroundColor: bg }}
      >
        {icon}
      </span>
    );
  };

  const renderEntry = (entry: PickerEntry) => {
    const selected = entry.value === value;
    return (
      <button
        key={entry.value}
        type="button"
        onClick={() => onSelect(entry.value)}
        className="w-full text-left px-3 py-2.5 flex items-center gap-3 border-b last:border-b-0 cursor-pointer transition-colors hover:opacity-95"
        style={{
          borderColor: token.colorBorderSecondary,
          backgroundColor: selected ? `${token.colorPrimary}12` : 'transparent',
        }}
      >
        {renderEntryIcon(entry)}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-[13px] font-medium truncate">{entry.label}</span>
            {selected && <Check className="w-3.5 h-3.5 shrink-0" style={{ color: token.colorPrimary }} />}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] mt-1 min-w-0" style={{ color: token.colorTextSecondary }}>
            <Tag color={KIND_COLORS[entry.kind]} style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
              {t(KIND_LABEL_KEYS[entry.kind])}
            </Tag>
            {entry.protocol && (
              <Tag color={protocolColor(entry.protocol)} style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
                {entry.protocol}
              </Tag>
            )}
            <span className="truncate font-mono">{entry.subtitle}</span>
            {entry.group && entry.kind === 'node' && (
              <span className="truncate opacity-75">· {entry.group}</span>
            )}
          </div>
        </div>
        {entry.kind === 'node' && (
          <span className={`text-xs font-mono tabular-nums shrink-0 ${latencyColorClass(entry.latency || 0)}`}>
            {latencyText(entry.latency, t)}
          </span>
        )}
      </button>
    );
  };

  return (
    <Modal
      open={open}
      title={resolvedTitle}
      width={840}
      footer={
        <Button onClick={onCancel}>{t('common.cancel')}</Button>
      }
      onCancel={onCancel}
      destroyOnHidden
    >
      <div className="space-y-3 mt-2">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            autoFocus
            allowClear
            prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('target.searchPlaceholder')}
            className="flex-1 min-w-[220px]"
          />
          <Select
            value={kindFilter}
            onChange={setKindFilter}
            style={{ width: 112 }}
            options={[
              { value: 'all', label: t('target.allTypes') },
              { value: 'strategy', label: t('target.typeStrategy') },
              { value: 'group', label: t('target.typeGroup') },
              { value: 'sub', label: t('target.typeSub') },
              { value: 'node', label: t('target.typeNode') },
            ]}
          />
          <Select
            value={sectionFilter}
            onChange={setSectionFilter}
            style={{ width: 200 }}
            options={sectionOptions}
          />
          <Select
            value={sortKey}
            onChange={setSortKey}
            style={{ width: 124 }}
            options={[
              { value: 'default', label: t('common.sortDefault') },
              { value: 'name', label: t('common.sortByName') },
              { value: 'latency', label: t('common.sortByLatency') },
              { value: 'protocol', label: t('common.sortByProtocol') },
            ]}
          />
          <Button
            disabled={sortKey === 'default'}
            icon={sortDir === 'asc' ? <ArrowUp className="w-3.5 h-3.5" /> : <ArrowDown className="w-3.5 h-3.5" />}
            onClick={() => setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
          >
            {sortDir === 'asc' ? t('common.ascending') : t('common.descending')}
          </Button>
        </div>

        <div
          className="max-h-[440px] overflow-y-auto rounded-[8px] border"
          style={{ borderColor: token.colorBorderSecondary }}
        >
          {visibleEntries.length === 0 ? (
            <div className="py-10">
              <Empty description={t('target.empty')} />
            </div>
          ) : sortKey === 'default' ? (
            groupedSections.map((section) => (
              <div key={section.key}>
                <div
                  className="px-3 py-1.5 text-[11px] font-medium flex items-center justify-between"
                  style={{ backgroundColor: token.colorFillAlter, color: token.colorTextSecondary }}
                >
                  <span>{section.label}</span>
                  <span className="tabular-nums opacity-60">{section.items.length}</span>
                </div>
                {section.items.map(renderEntry)}
              </div>
            ))
          ) : (
            visibleEntries.map(renderEntry)
          )}
        </div>
      </div>
    </Modal>
  );
};
