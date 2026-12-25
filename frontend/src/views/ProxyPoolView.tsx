import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Empty, Input, Popconfirm, Progress, Select, Switch, Tag, Tooltip, useApp, useThemeToken } from '../components/ui';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Clock,
  Edit3,
  Eye,
  Layers,
  Link2,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Zap,
} from 'lucide-react';
import type { AddSubscriptionRequest, ProxyGroup, ProxyNode, Subscription } from '../types';
import {
  LB_STRATEGY_LABELS,
  formatRelativeAgo,
  isSupportedProtocol,
  latencyColorClass,
  latencyErrorLabel,
  parseLocalDateTimeSec,
  protocolColor,
} from '../utils/format';
import { ProxyModal } from './ProxyModal';
import { ProxyGroupModal } from './ProxyGroupModal';
import { SubscriptionModal } from './SubscriptionModal';
import { SubscriptionPolicyDrawer } from './SubscriptionPolicyDrawer';
import { enNumericCollator, sortRows, useTableSort, zhCollator } from '../utils/sort';
import { api, isWailsRuntime } from '../api/client';

type NodeSortKey = 'name' | 'protocol' | 'server' | 'features' | 'latency';

type TestJob = { kind: 'all' } | { kind: 'group'; source: string } | { kind: 'node'; id: string };

interface ProxyNodeCardProps {
  node: ProxyNode;
  inJobScope: boolean;
  isNodePending: boolean;
  isTesting: boolean;
  onTestOne: (id: string) => void;
  onEdit: (node: ProxyNode) => void;
  onDelete: (node: ProxyNode) => void;
}

const ProxyNodeCard: React.FC<ProxyNodeCardProps> = React.memo(
  ({ node: p, inJobScope, isNodePending, isTesting, onTestOne, onEdit, onDelete }) => {
    const { token } = useThemeToken();
    const supported = isSupportedProtocol(p.protocol);
    const errorText = p.latency < 0 ? (p.lastError || '').trim() : '';
    const hasCustomRemark = Boolean(p.remark && p.remark.trim() && p.remark.trim() !== 'Clash 订阅自动同步');

    const latencyEl = !supported ? (
      <span
        className="opacity-45 cursor-not-allowed text-[11px] whitespace-nowrap shrink-0"
        title={`当前暂不支持 ${p.protocol} 协议`}
      >
        不支持
      </span>
    ) : (
      <button
        type="button"
        disabled={isTesting}
        onClick={() => onTestOne(p.id)}
        title={
          isNodePending
            ? '正在测速...'
            : isTesting
            ? '测速任务进行中，结果会实时更新'
            : errorText
            ? undefined
            : '点击重新测速'
        }
        className={`tabular-nums font-medium text-[12px] whitespace-nowrap shrink-0 bg-transparent border-0 p-0 leading-none ${
          isNodePending
            ? 'inline-flex items-center gap-1 opacity-70 cursor-wait'
            : inJobScope
            ? `opacity-80 cursor-wait ${latencyColorClass(p.latency)}`
            : isTesting
            ? 'opacity-60 cursor-wait'
            : `hover:underline cursor-pointer ${latencyColorClass(p.latency)}`
        }`}
      >
        {isNodePending ? (
          <>
            <RefreshCw className="w-3 h-3 animate-spin" />
            测速中
          </>
        ) : p.latency > 0 ? (
          `${p.latency} ms`
        ) : p.latency < 0 ? (
          errorText ? (
            <span className="underline decoration-dotted underline-offset-2">
              {latencyErrorLabel(errorText)}
            </span>
          ) : (
            '失败'
          )
        ) : (
          '测速'
        )}
      </button>
    );

    return (
      <div
        className="group rounded-[8px] border px-3 py-2.5 flex flex-col gap-1.5 min-w-0 transition-[box-shadow,border-color] hover:shadow-sm"
        style={{
          backgroundColor: token.colorBgContainer,
          borderColor: token.colorBorderSecondary,
        }}
        title={p.remark ? `${p.name}\n${p.remark}` : p.name}
      >
        {/* Row 1: Name + Latency */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          <span
            className="font-medium text-[13px] truncate min-w-0 leading-snug"
            style={{ color: token.colorText }}
          >
            {p.name}
          </span>
          {!isNodePending && errorText ? (
            <Tooltip
              title={
                <div className="max-w-[360px] break-all font-mono text-[11px]">
                  <div>{errorText}</div>
                  <div className="mt-1 opacity-70 font-sans">点击重新测速</div>
                </div>
              }
            >
              {latencyEl}
            </Tooltip>
          ) : (
            latencyEl
          )}
        </div>

        {/* Row 2: Host:Port (+ optional custom remark) */}
        <div
          className="font-mono text-[11px] truncate leading-tight"
          style={{ color: token.colorTextSecondary }}
          title={`${p.host}:${p.port}`}
        >
          {p.host}:{p.port}
        </div>
        {hasCustomRemark && (
          <div
            className="text-[11px] truncate leading-tight opacity-75"
            style={{ color: token.colorTextSecondary }}
            title={p.remark}
          >
            {p.remark}
          </div>
        )}

        {/* Row 3: Tags + Actions */}
        <div className="flex items-center justify-between gap-1.5 mt-auto pt-1 min-w-0">
          <div className="flex items-center gap-1 min-w-0 flex-wrap">
            <Tag color={protocolColor(p.protocol)} style={{ margin: 0 }}>
              {p.protocol}
            </Tag>
            {!supported && (
              <Tag color="warning" style={{ margin: 0 }}>
                不支持
              </Tag>
            )}
            {p.udp && (
              <Tag color="cyan" style={{ margin: 0 }}>
                UDP
              </Tag>
            )}
            {p.protocol === 'SSH' && (
              <Tag color="purple" style={{ margin: 0 }}>
                {p.authType || 'Key'}
              </Tag>
            )}
          </div>
          <div className="flex items-center gap-0.5 shrink-0 opacity-60 group-hover:opacity-100 transition-opacity -mr-1">
            <button
              type="button"
              aria-label="编辑"
              title="编辑"
              onClick={() => onEdit(p)}
              className="w-6 h-6 rounded-[4px] inline-flex items-center justify-center bg-transparent border-0 cursor-pointer hover:bg-[var(--fill-secondary)]"
              style={{ color: token.colorTextSecondary }}
            >
              <Edit3 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label="删除"
              title="删除"
              onClick={() => onDelete(p)}
              className="w-6 h-6 rounded-[4px] inline-flex items-center justify-center bg-transparent border-0 cursor-pointer hover:bg-[var(--error-bg)]"
              style={{ color: token.colorError }}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    );
  }
);

interface ProxyPoolViewProps {
  proxies: ProxyNode[];
  subscriptions: Subscription[];
  proxyGroups: ProxyGroup[];
  defaultTestUrl: string;
  testUrls: string[];
  onSaveProxy: (node: ProxyNode) => Promise<void>;
  onDeleteProxy: (id: string, name: string) => Promise<void>;
  onTestOne: (id: string) => Promise<void>;
  onTestGroup: (source: string) => Promise<void>;
  onTestAll: () => Promise<void>;
  onAddSub: (req: AddSubscriptionRequest) => Promise<void>;
  onUpdateSub: (sub: Subscription) => Promise<void>;
  onSyncSub: (sub: Subscription) => Promise<void>;
  onSyncSubs: (subs: Subscription[]) => Promise<Record<string, string>>;
  onToggleSubAuto: (sub: Subscription, autoUpdate: boolean) => Promise<void>;
  onDeleteSub: (sub: Subscription) => Promise<void>;
  onSaveGroup: (grp: ProxyGroup) => Promise<void>;
  onDeleteGroup: (grp: ProxyGroup) => Promise<void>;
  onSelectSubGroupMember?: (subId: string, groupName: string, member: string) => Promise<void>;
}

interface GroupElapsedLabelProps {
  lastTestedAt: number;
}

const GroupElapsedLabel: React.FC<GroupElapsedLabelProps> = React.memo(({ lastTestedAt }) => {
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    if (lastTestedAt <= 0) return;
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lastTestedAt]);

  if (lastTestedAt <= 0) return <>尚未测试</>;
  const diff = Math.max(0, nowSec - lastTestedAt);
  if (diff < 3600) return <>{diff}s 前</>;
  if (diff < 86400) return <>{Math.floor(diff / 60)}m 前</>;
  return <>{Math.floor(diff / 3600)}h 前</>;
});

interface SubProxyGroupCardProps {
  subId: string;
  subName: string;
  group: NonNullable<Subscription['proxyGroups']>[number];
  onSelectMember?: (subId: string, groupName: string, member: string) => Promise<void>;
}

const SUB_GROUP_TAG_COLORS: Record<string, string> = {
  select: 'blue',
  'url-test': 'green',
  fallback: 'orange',
  relay: 'purple',
};

const SubProxyGroupCard: React.FC<SubProxyGroupCardProps> = React.memo(
  ({ subId, subName, group, onSelectMember }) => {
    const { token } = useThemeToken();
    const [editing, setEditing] = useState(false);
    const isSelect = group.type.toLowerCase() === 'select';
    const currentVal = group.selected || group.proxies[0] || '';

    const options = useMemo(
      () => (editing ? group.proxies.map((m) => ({ value: m, label: m })) : []),
      [editing, group.proxies]
    );

    const previewText = useMemo(() => {
      if (isSelect) return '';
      return `${group.proxies.slice(0, 6).join(' · ')}${group.proxies.length > 6 ? ` … (${group.proxies.length})` : ''}`;
    }, [isSelect, group.proxies]);

    const fullTooltip = useMemo(
      () => (isSelect ? '' : group.proxies.join(' · ')),
      [isSelect, group.proxies]
    );

    const handleChange = useCallback(
      (val: string) => {
        setEditing(false);
        onSelectMember?.(subId, group.name, val);
      },
      [onSelectMember, subId, group.name]
    );

    return (
      <div
        className="rounded-[8px] border p-3.5 flex flex-col gap-2.5"
        style={{
          backgroundColor: token.colorFillAlter,
          borderColor: token.colorBorderSecondary,
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="font-medium text-[13px] truncate" title={group.name}>
            {group.name}
          </div>
          <Tag
            color={SUB_GROUP_TAG_COLORS[group.type] || 'cyan'}
            style={{ margin: 0, flexShrink: 0 }}
          >
            {group.type}
          </Tag>
        </div>
        {isSelect ? (
          editing ? (
            <Select
              size="small"
              className="w-full"
              showSearch
              autoFocus
              defaultOpen
              value={currentVal}
              onChange={handleChange}
              onOpenChange={(open) => {
                if (!open) setEditing(false);
              }}
              options={options}
            />
          ) : (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="w-full h-[24px] px-[7px] rounded-[4px] border flex items-center justify-between gap-1.5 text-left text-[12px] leading-[22px] cursor-pointer transition-colors"
              style={{
                backgroundColor: token.colorBgContainer,
                borderColor: token.colorBorder,
                color: token.colorText,
              }}
              title={currentVal}
            >
              <span className="truncate min-w-0">{currentVal || '—'}</span>
              <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-45" />
            </button>
          )
        ) : (
          <div className="text-[11px] opacity-65 font-mono truncate" title={fullTooltip}>
            {previewText}
          </div>
        )}
        <div className="text-[11px] opacity-55 tabular-nums">
          共 {group.proxies.length} 个成员 · 来自 {subName}
        </div>
      </div>
    );
  }
);

export const ProxyPoolView: React.FC<ProxyPoolViewProps> = React.memo(({
  proxies,
  subscriptions,
  proxyGroups,
  defaultTestUrl,
  testUrls,
  onSaveProxy,
  onDeleteProxy,
  onTestOne,
  onTestGroup,
  onTestAll,
  onAddSub,
  onUpdateSub,
  onSyncSub,
  onSyncSubs,
  onToggleSubAuto,
  onDeleteSub,
  onSaveGroup,
  onDeleteGroup,
  onSelectSubGroupMember,
}) => {
  const { token } = useThemeToken();
  const { modal } = useApp();
  const [subTab, setSubTab] = useState<'subs' | 'nodes' | 'groups'>('subs');
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  const isGroupCollapsed = useCallback(
    (source: string) => {
      const override = collapsed[source];
      if (override !== undefined) return override;
      // Search / source filtering should reveal matching nodes immediately.
      if (search.trim() || sourceFilter !== 'ALL') return false;
      // Subscriptions are collapsed by default; manually added nodes stay expanded.
      return source !== '手动添加';
    },
    [collapsed, search, sourceFilter]
  );

  useEffect(() => {
    if (subTab !== 'nodes') return;
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 30000);
    return () => window.clearInterval(timer);
  }, [subTab]);
  const [testJob, setTestJob] = useState<TestJob | null>(null);
  const testJobRef = useRef<TestJob | null>(null);
  const [completedTestIds, setCompletedTestIds] = useState<Record<string, boolean>>({});
  const testingAll = testJob?.kind === 'all';
  const isTesting = testJob !== null;

  useEffect(() => {
    if (!isWailsRuntime()) return;
    return api.subscribeProxyLatency((res) => {
      setCompletedTestIds((prev) => (prev[res.id] ? prev : { ...prev, [res.id]: true }));
    });
  }, []);
  const { sort: nodeSort, onSort: onNodeSort } = useTableSort<NodeSortKey>('name', 'asc');
  const [syncingSubIds, setSyncingSubIds] = useState<Record<string, boolean>>({});
  const [syncingAllSubs, setSyncingAllSubs] = useState(false);
  const [syncErrors, setSyncErrors] = useState<Record<string, string>>({});

  const [proxyModalOpen, setProxyModalOpen] = useState(false);
  const [editingProxy, setEditingProxy] = useState<ProxyNode | null>(null);
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<Subscription | null>(null);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<ProxyGroup | null>(null);
  const [policyDrawerSubId, setPolicyDrawerSubId] = useState<string | null>(null);
  const policyDrawerSub = useMemo(
    () => (policyDrawerSubId ? subscriptions.find((s) => s.id === policyDrawerSubId) || null : null),
    [policyDrawerSubId, subscriptions]
  );

  const subscriptionByName = useMemo(() => {
    const map = new Map<string, Subscription>();
    subscriptions.forEach((s) => {
      map.set(s.name, s);
    });
    return map;
  }, [subscriptions]);

  const proxyById = useMemo(() => {
    const map = new Map<string, ProxyNode>();
    proxies.forEach((p) => {
      map.set(p.id, p);
    });
    return map;
  }, [proxies]);

  const sourceOptions = useMemo(() => {
    const counts = new Map<string, number>();
    proxies.forEach((p) => counts.set(p.source, (counts.get(p.source) || 0) + 1));
    const list = ['手动添加'];
    subscriptions.forEach((s) => {
      if (!list.includes(s.name)) list.push(s.name);
    });
    counts.forEach((_, k) => {
      if (!list.includes(k)) list.push(k);
    });
    return list.map((name) => ({ name, count: counts.get(name) || 0 }));
  }, [proxies, subscriptions]);

  const groupedProxies = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = proxies.filter((p) => {
      const okSrc = sourceFilter === 'ALL' || p.source === sourceFilter;
      const okQ =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.host.toLowerCase().includes(q) ||
        p.protocol.toLowerCase().includes(q) ||
        p.source.toLowerCase().includes(q);
      return okSrc && okQ;
    });
    const map = new Map<string, ProxyNode[]>();
    filtered.forEach((p) => {
      if (!map.has(p.source)) map.set(p.source, []);
      map.get(p.source)!.push(p);
    });
    const order: string[] = [];
    if (map.has('手动添加')) order.push('手动添加');
    subscriptions.forEach((s) => {
      if (map.has(s.name) && !order.includes(s.name)) order.push(s.name);
    });
    map.forEach((_, k) => {
      if (!order.includes(k)) order.push(k);
    });
    return order.map((source) => ({ source, items: map.get(source)! }));
  }, [proxies, subscriptions, search, sourceFilter]);

  const sortedGroupedProxies = useMemo(
    () =>
      groupedProxies.map((group) => ({
        ...group,
        items: sortRows<ProxyNode, NodeSortKey>(
          group.items,
          nodeSort,
          (p, key) => {
            switch (key) {
              case 'name':
                return p.name;
              case 'protocol':
                return p.protocol;
              case 'server':
                return `${p.host}:${String(p.port).padStart(5, '0')}`;
              case 'features':
                return `${p.udp ? '1' : '0'}:${p.protocol === 'SSH' ? p.authType || 'Key' : ''}`;
              case 'latency':
                return p.latency > 0 ? p.latency : p.latency < 0 ? 1_000_000_000 : 999_999_999;
            }
          },
          (a, b) =>
            zhCollator.compare(a.name, b.name) ||
            enNumericCollator.compare(a.id, b.id)
        ),
      })),
    [groupedProxies, nodeSort]
  );

  const runTestJob = useCallback(async (job: TestJob, action: () => Promise<void>) => {
    if (testJobRef.current) return;
    testJobRef.current = job;
    setCompletedTestIds({});
    setTestJob(job);
    try {
      await action();
    } finally {
      testJobRef.current = null;
      setTestJob(null);
      setCompletedTestIds({});
    }
  }, []);

  const handleTestAll = useCallback(() => runTestJob({ kind: 'all' }, onTestAll), [runTestJob, onTestAll]);
  const handleTestGroup = useCallback(
    (source: string) => runTestJob({ kind: 'group', source }, () => onTestGroup(source)),
    [runTestJob, onTestGroup]
  );
  const handleTestOne = useCallback(
    (id: string) => runTestJob({ kind: 'node', id }, () => onTestOne(id)),
    [runTestJob, onTestOne]
  );

  const handleEditProxyCard = useCallback((p: ProxyNode) => {
    setEditingProxy(p);
    setProxyModalOpen(true);
  }, []);

  const handleDeleteProxyCard = useCallback(
    (p: ProxyNode) => {
      modal.confirm({
        title: `确认删除节点「${p.name}」？`,
        okText: '删除',
        okButtonProps: { danger: true },
        cancelText: '取消',
        onOk: () => onDeleteProxy(p.id, p.name),
      });
    },
    [modal, onDeleteProxy]
  );

  const handleSync = async (sub: Subscription) => {
    if (syncingAllSubs || syncingSubIds[sub.id]) return;
    setSyncingSubIds((prev) => ({ ...prev, [sub.id]: true }));
    try {
      await onSyncSub(sub);
      setSyncErrors((prev) => {
        if (!prev[sub.id]) return prev;
        const next = { ...prev };
        delete next[sub.id];
        return next;
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSyncErrors((prev) => ({ ...prev, [sub.id]: msg }));
    } finally {
      setSyncingSubIds((prev) => {
        const next = { ...prev };
        delete next[sub.id];
        return next;
      });
    }
  };

  const handleSyncAll = async () => {
    if (syncingAllSubs || subscriptions.length === 0) return;
    const next: Record<string, boolean> = {};
    subscriptions.forEach((sub) => {
      next[sub.id] = true;
    });
    setSyncingAllSubs(true);
    setSyncingSubIds(next);
    try {
      const failedMap = await onSyncSubs(subscriptions);
      setSyncErrors(failedMap);
    } finally {
      setSyncingAllSubs(false);
      setSyncingSubIds({});
    }
  };

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="shrink-0">
        <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
          代理池与订阅管理
        </h1>
        <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
          支持手动录入 SOCKS5 / HTTP / HTTPS / SSH / Trojan / VMess / SS 节点，或通过 Clash 订阅链接自动拉取并更新
        </p>
      </div>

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
                { key: 'subs', label: `Clash 订阅源 (${subscriptions.length})` },
                { key: 'nodes', label: `代理节点 (${proxies.length})` },
                { key: 'groups', label: `代理组 (${proxyGroups.length + subscriptions.reduce((acc, s) => acc + (s.proxyGroups?.length || 0), 0)})` },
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

          {subTab === 'subs' && (
            <div className="flex items-center gap-2 py-2 shrink-0">
              <Button
                icon={<RefreshCw className="w-3.5 h-3.5" />}
                loading={syncingAllSubs}
                disabled={subscriptions.length === 0 || syncingAllSubs}
                onClick={handleSyncAll}
              >
                全部更新
              </Button>
              <Button
                type="primary"
                icon={<Link2 className="w-3.5 h-3.5" />}
                onClick={() => {
                  setEditingSub(null);
                  setSubModalOpen(true);
                }}
              >
                导入 Clash 订阅
              </Button>
            </div>
          )}

          {subTab === 'groups' && (
            <div className="flex items-center gap-2 py-2 shrink-0">
              <Button
                type="primary"
                icon={<Layers className="w-3.5 h-3.5" />}
                onClick={() => {
                  setEditingGroup(null);
                  setGroupModalOpen(true);
                }}
              >
                新建代理组
              </Button>
            </div>
          )}

          {subTab === 'nodes' && (
            <div className="flex items-center gap-2 py-2 shrink-0 flex-nowrap">
              <Input
                prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索节点名、主机或协议..."
                allowClear
                style={{ width: 204 }}
              />
              <Select
                value={sourceFilter}
                onChange={setSourceFilter}
                className="min-w-[132px] max-w-[200px]"
                options={[
                  { value: 'ALL', label: `全部来源 (${proxies.length})` },
                  ...sourceOptions.map((o) => ({ value: o.name, label: `${o.name} (${o.count})` })),
                ]}
              />
              <div className="inline-flex items-center gap-1 shrink-0">
                <Select
                  value={nodeSort.key}
                  onChange={(val) => onNodeSort(val as NodeSortKey)}
                  className="w-[100px]"
                  options={[
                    { value: 'name', label: '按名称' },
                    { value: 'latency', label: '按延迟' },
                    { value: 'protocol', label: '按协议' },
                    { value: 'server', label: '按地址' },
                  ]}
                />
                <Tooltip title={nodeSort.dir === 'asc' ? '当前升序，点击切换为降序' : '当前降序，点击切换为升序'}>
                  <Button
                    icon={
                      nodeSort.dir === 'asc' ? (
                        <ArrowUp className="w-3.5 h-3.5" />
                      ) : (
                        <ArrowDown className="w-3.5 h-3.5" />
                      )
                    }
                    aria-label="切换排序方向"
                    onClick={() => onNodeSort(nodeSort.key)}
                  />
                </Tooltip>
              </div>
              <Button
                icon={<Zap className="w-3.5 h-3.5" />}
                loading={testingAll}
                disabled={isTesting}
                onClick={handleTestAll}
              >
                {testingAll ? '测速中...' : '一键测速'}
              </Button>
              <Button
                type="primary"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => {
                  setEditingProxy(null);
                  setProxyModalOpen(true);
                }}
              >
                手动添加代理
              </Button>
            </div>
          )}
        </div>

        {/* Tab 1: Proxy Nodes (Grouped Card View) */}
        {subTab === 'nodes' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
            {sortedGroupedProxies.length === 0 ? (
              <Empty
                description={
                  search.trim() || sourceFilter !== 'ALL'
                    ? '未找到匹配的代理节点'
                    : '暂无代理节点，请点击「手动添加代理」，或在「Clash 订阅源」中导入订阅'
                }
                className="py-10"
              />
            ) : (
              sortedGroupedProxies.map((group) => {
                let availableCount = 0;
                let testedCount = 0;
                group.items.forEach((p) => {
                  if (!isSupportedProtocol(p.protocol)) return;
                  if (p.latency !== 0) testedCount += 1;
                  if (p.latency > 0) availableCount += 1;
                });
                const isManual = group.source === '手动添加';
                const lastUpdated = subscriptionByName.get(group.source)?.lastUpdated;
                const lastUpdatedSec = parseLocalDateTimeSec(lastUpdated);
                const isCollapsed = isGroupCollapsed(group.source);
                const groupTesting =
                  testingAll || (testJob?.kind === 'group' && testJob.source === group.source);

                return (
                  <section
                    key={group.source}
                    className="rounded-[10px] border overflow-hidden"
                    style={{
                      backgroundColor: token.colorFillAlter,
                      borderColor: token.colorBorderSecondary,
                    }}
                  >
                    {/* Group Header */}
                    <div
                      className="flex items-center justify-between gap-2 px-3.5 py-2.5 cursor-pointer select-none transition-colors"
                      style={
                        !isCollapsed
                          ? { borderBottom: `1px solid ${token.colorBorderSecondary}` }
                          : undefined
                      }
                      onClick={() =>
                        setCollapsed((prev) => ({ ...prev, [group.source]: !isCollapsed }))
                      }
                      role="button"
                      tabIndex={0}
                      aria-expanded={!isCollapsed}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setCollapsed((prev) => ({ ...prev, [group.source]: !isCollapsed }));
                        }
                      }}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-wrap">
                        {isCollapsed ? (
                          <ChevronRight className="w-4 h-4 opacity-50 shrink-0" />
                        ) : (
                          <ChevronDown className="w-4 h-4 opacity-50 shrink-0" />
                        )}
                        <span
                          className="font-semibold text-[13px] truncate"
                          style={{ color: token.colorText }}
                          title={group.source}
                        >
                          {group.source}
                        </span>
                        <Tag color={isManual ? 'default' : 'geekblue'} style={{ margin: 0 }}>
                          {group.items.length} 个节点
                        </Tag>
                        {testedCount > 0 ? (
                          <Tag
                            color={availableCount > 0 ? 'success' : 'error'}
                            style={{ margin: 0 }}
                          >
                            {availableCount} 个可用
                          </Tag>
                        ) : (
                          <Tag color="default" style={{ margin: 0 }}>
                            未测速
                          </Tag>
                        )}
                        {lastUpdatedSec > 0 && (
                          <span
                            className="inline-flex items-center gap-1 text-[11px] font-normal whitespace-nowrap tabular-nums"
                            style={{ color: token.colorTextSecondary }}
                            title={`上次更新：${lastUpdated}`}
                          >
                            <Clock className="w-3 h-3 opacity-70" />
                            {formatRelativeAgo(lastUpdatedSec, nowSec)}
                          </span>
                        )}
                      </div>
                      <div className="shrink-0" onClick={(e) => e.stopPropagation()}>
                        <Button
                          type="text"
                          size="small"
                          icon={<Zap className="w-3 h-3" />}
                          loading={groupTesting}
                          disabled={isTesting}
                          onClick={() => handleTestGroup(group.source)}
                        >
                          {groupTesting ? '测速中...' : '测速本组'}
                        </Button>
                      </div>
                    </div>

                    {/* Group Card Grid */}
                    {!isCollapsed && (
                      <div
                        className="grid gap-2.5 p-3"
                        style={{
                          gridTemplateColumns: 'repeat(auto-fill, minmax(236px, 1fr))',
                        }}
                      >
                        {group.items.map((p) => {
                          const inJobScope =
                            testJob?.kind === 'all' ||
                            (testJob?.kind === 'group' && p.source === testJob.source) ||
                            (testJob?.kind === 'node' && testJob.id === p.id);
                          const isNodePending = Boolean(inJobScope) && !completedTestIds[p.id];
                          return (
                            <ProxyNodeCard
                              key={p.id}
                              node={p}
                              inJobScope={inJobScope}
                              isNodePending={isNodePending}
                              isTesting={isTesting}
                              onTestOne={handleTestOne}
                              onEdit={handleEditProxyCard}
                              onDelete={handleDeleteProxyCard}
                            />
                          );
                        })}
                      </div>
                    )}
                  </section>
                );
              })
            )}
          </div>
        )}

        {/* Tab 2: Clash Subscriptions */}
        {subTab === 'subs' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-4">
            {subscriptions.length === 0 ? (
              <Empty description="暂无订阅源，点击右上角「导入 Clash 订阅」" className="py-8" />
            ) : (
              <div
                className="grid gap-4"
                style={{
                  gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 420px), 1fr))',
                  gridAutoRows: '1fr',
                }}
              >
                {subscriptions.map((sub) => {
                  const pct = sub.totalGb > 0 ? Math.min(100, Math.round((sub.usedGb / sub.totalGb) * 100)) : 0;
                  const syncError = syncErrors[sub.id];
                  return (
                    <div
                      key={sub.id}
                      className="min-w-0 min-h-[164px] flex flex-col gap-3 rounded-[8px] border p-4"
                      style={{
                        backgroundColor: token.colorFillAlter,
                        borderColor: syncError ? token.colorErrorBorder : token.colorBorderSecondary,
                      }}
                      title="双击编辑订阅"
                      onDoubleClick={() => {
                        setEditingSub(sub);
                        setSubModalOpen(true);
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div
                          className="min-w-0 font-semibold text-[16px] truncate"
                          title={sub.name}
                        >
                          {sub.name}
                        </div>
                        <div
                          className="flex items-center gap-0.5 shrink-0"
                          onDoubleClick={(e) => e.stopPropagation()}
                        >
                          <Tooltip title="策略">
                            <Button
                              type="text"
                              size="small"
                              aria-label="策略"
                              icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
                              onClick={() => setPolicyDrawerSubId(sub.id)}
                            />
                          </Tooltip>
                          <Tooltip title="编辑订阅">
                            <Button
                              type="text"
                              size="small"
                              aria-label="编辑订阅"
                              icon={<Edit3 className="w-3.5 h-3.5" />}
                              onClick={() => {
                                setEditingSub(sub);
                                setSubModalOpen(true);
                              }}
                            />
                          </Tooltip>
                          <Tooltip title="查看节点">
                            <Button
                              type="text"
                              size="small"
                              aria-label="查看节点"
                              icon={<Eye className="w-3.5 h-3.5" />}
                              onClick={() => {
                                setSourceFilter(sub.name);
                                setSubTab('nodes');
                              }}
                            />
                          </Tooltip>
                          <Tooltip title="更新订阅">
                            <Button
                              type="text"
                              size="small"
                              aria-label="更新订阅"
                              icon={<RefreshCw className="w-3.5 h-3.5" />}
                              loading={Boolean(syncingSubIds[sub.id])}
                              disabled={syncingAllSubs || Boolean(syncingSubIds[sub.id])}
                              onClick={() => handleSync(sub)}
                            />
                          </Tooltip>
                          <Popconfirm
                            title={`删除订阅「${sub.name}」及其节点？`}
                            onConfirm={() => {
                              setSyncErrors((prev) => {
                                if (!prev[sub.id]) return prev;
                                const next = { ...prev };
                                delete next[sub.id];
                                return next;
                              });
                              return onDeleteSub(sub);
                            }}
                          >
                            <Tooltip title="删除订阅">
                              <Button
                                type="text"
                                danger
                                size="small"
                                aria-label="删除订阅"
                                icon={<Trash2 className="w-3.5 h-3.5" />}
                              />
                            </Tooltip>
                          </Popconfirm>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Tag color="blue" style={{ margin: 0 }}>
                          {sub.nodeCount} 节点
                        </Tag>
                        {(sub.proxyGroups?.length || 0) > 0 && (
                          <Tag color="geekblue" style={{ margin: 0 }}>
                            {sub.proxyGroups?.length} 策略组
                          </Tag>
                        )}
                        {(sub.rules?.length || 0) > 0 && (
                          <Tag color="purple" style={{ margin: 0 }}>
                            {sub.rules?.length} 规则
                          </Tag>
                        )}
                        {syncError && (
                          <Tag color="error" style={{ margin: 0 }}>
                            更新失败
                          </Tag>
                        )}
                      </div>

                      <div
                        className="text-[11px] font-mono truncate opacity-60"
                        title={sub.url}
                      >
                        {sub.url}
                      </div>

                      {syncError && (
                        <div
                          className="rounded-[6px] border px-2.5 py-2 text-xs flex items-start gap-2 select-text"
                          style={{
                            backgroundColor: token.colorErrorBg,
                            borderColor: token.colorErrorBorder,
                            color: token.colorErrorText,
                          }}
                        >
                          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span className="break-words min-w-0">更新失败：{syncError}</span>
                        </div>
                      )}

                      {sub.totalGb > 0 && (
                        <div>
                          <div className="flex justify-between text-xs opacity-75 tabular-nums mb-1">
                            <span>
                              已用流量：{sub.usedGb} GB / {sub.totalGb} GB
                            </span>
                            <span>到期：{sub.expireDate || '—'}</span>
                          </div>
                          <Progress
                            percent={pct}
                            showInfo={false}
                            size="small"
                            strokeColor={pct >= 100 ? token.colorError : undefined}
                          />
                        </div>
                      )}

                      <div
                        className="mt-auto flex items-center justify-between pt-2 border-t text-xs opacity-70"
                        style={{ borderColor: token.colorBorderSecondary }}
                      >
                        <span>上次更新：{sub.lastUpdated || '—'}</span>
                        <div
                          className="flex items-center gap-2"
                          onDoubleClick={(e) => e.stopPropagation()}
                        >
                          <span>自动更新 ({sub.intervalHours}h)</span>
                          <Switch
                            size="small"
                            checked={sub.autoUpdate}
                            onChange={(checked) => onToggleSubAuto(sub, checked)}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Tab 3: Proxy Groups */}
        {subTab === 'groups' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-6">
            {proxyGroups.length === 0 && subscriptions.every((s) => (s.proxyGroups?.length || 0) === 0) ? (
              <Empty description="暂无代理组，点击右上角「新建代理组」，或更新 Clash 订阅自动同步代理组" className="py-8" />
            ) : (
              <>
                {proxyGroups.length > 0 && (
                  <div className="space-y-3">
                    <div className="text-xs font-medium opacity-70">自定义代理组 ({proxyGroups.length})</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4 items-start">
                {proxyGroups.map((grp) => {
                  const isChain = grp.mode === 'chain';
                  const isExpanded = Boolean(expandedGroups[grp.id]);
                  const toggleExpanded = () =>
                    setExpandedGroups((prev) => ({ ...prev, [grp.id]: !prev[grp.id] }));
                  const members = grp.members
                    .map((id) => proxyById.get(id))
                    .filter((x): x is ProxyNode => Boolean(x));
                  const activeMember =
                    !isChain && grp.strategy === 'lowest-latency'
                      ? members.reduce<ProxyNode | null>((best, cur) => {
                          if (!cur.latency || cur.latency <= 0) return best;
                          if (!best || cur.latency < best.latency) return cur;
                          return best;
                        }, null)
                      : null;
                  const lastTestedAt = members.reduce<number>(
                    (latest, cur) => (cur.lastTestedAt && cur.lastTestedAt > latest ? cur.lastTestedAt : latest),
                    0
                  );
                  const shortStrategy =
                    grp.strategy === 'lowest-latency'
                      ? '最低延迟'
                      : grp.strategy === 'least-conn'
                      ? '最少连接'
                      : grp.strategy === 'random'
                      ? '随机'
                      : '轮询';

                  return (
                    <div
                      key={grp.id}
                      className="rounded-[10px] border p-4 flex flex-col gap-3 transition-shadow hover:shadow-sm"
                      style={{
                        backgroundColor: token.colorBgContainer,
                        borderColor: token.colorBorderSecondary,
                      }}
                    >
                      {/* Header */}
                      <div
                        className="flex items-start justify-between gap-2 cursor-pointer select-none"
                        onClick={toggleExpanded}
                        role="button"
                        tabIndex={0}
                        aria-expanded={isExpanded}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            toggleExpanded();
                          }
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <Tooltip title={grp.name}>
                            <div
                              className="font-semibold text-[15px] leading-snug truncate"
                              style={{ color: token.colorText }}
                            >
                              {grp.name}
                            </div>
                          </Tooltip>
                          {grp.remark ? (
                            <Tooltip title={grp.remark}>
                              <div
                                className="text-[11px] truncate mt-0.5"
                                style={{ color: token.colorTextSecondary }}
                              >
                                {grp.remark}
                              </div>
                            </Tooltip>
                          ) : (
                            <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                              <Tag color={isChain ? 'purple' : 'cyan'} style={{ margin: 0 }}>
                                {isChain ? 'Chain 链式' : '负载均衡'}
                              </Tag>
                              {!isChain && (
                                <Tooltip title={LB_STRATEGY_LABELS[grp.strategy] || grp.strategy}>
                                  <Tag style={{ margin: 0 }}>
                                    {shortStrategy}
                                  </Tag>
                                </Tooltip>
                              )}
                              {!isChain && grp.strategy === 'lowest-latency' && (
                                <Tooltip
                                  title={
                                    grp.probeIntervalSec && grp.probeIntervalSec > 0
                                      ? `每 ${grp.probeIntervalSec}s 自动检测`
                                      : '仅手动检测'
                                  }
                                >
                                  <Tag color="blue" style={{ margin: 0 }}>
                                    {grp.probeIntervalSec && grp.probeIntervalSec > 0
                                      ? `每 ${grp.probeIntervalSec}s`
                                      : '手动检测'}
                                  </Tag>
                                </Tooltip>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0 -mr-1 -mt-0.5" onClick={(e) => e.stopPropagation()}>
                          <Tooltip title="编辑">
                            <Button
                              type="text"
                              size="small"
                              icon={<Edit3 className="w-3.5 h-3.5" />}
                              onClick={() => {
                                setEditingGroup(grp);
                                setGroupModalOpen(true);
                              }}
                            />
                          </Tooltip>
                          <Popconfirm
                            title={`确认删除代理组「${grp.name}」？`}
                            onConfirm={() => onDeleteGroup(grp)}
                          >
                            <Tooltip title="删除">
                              <Button
                                type="text"
                                danger
                                size="small"
                                icon={<Trash2 className="w-3.5 h-3.5" />}
                              />
                            </Tooltip>
                          </Popconfirm>
                        </div>
                      </div>

                      {grp.remark && (
                        <div className="flex items-center gap-1.5 flex-wrap -mt-1">
                          <Tag color={isChain ? 'purple' : 'cyan'} style={{ margin: 0 }}>
                            {isChain ? 'Chain 链式' : '负载均衡'}
                          </Tag>
                          {!isChain && (
                            <Tooltip title={LB_STRATEGY_LABELS[grp.strategy] || grp.strategy}>
                              <Tag style={{ margin: 0 }}>
                                {shortStrategy}
                              </Tag>
                            </Tooltip>
                          )}
                          {!isChain && grp.strategy === 'lowest-latency' && (
                            <Tooltip
                              title={
                                grp.probeIntervalSec && grp.probeIntervalSec > 0
                                  ? `每 ${grp.probeIntervalSec}s 自动检测`
                                  : '仅手动检测'
                              }
                            >
                              <Tag color="blue" style={{ margin: 0 }}>
                                {grp.probeIntervalSec && grp.probeIntervalSec > 0
                                  ? `每 ${grp.probeIntervalSec}s`
                                  : '手动检测'}
                              </Tag>
                            </Tooltip>
                          )}
                        </div>
                      )}

                      {/* Active node / summary box (keeps all collapsed cards uniform & well-proportioned) */}
                      <div
                        className="rounded-[8px] border px-3 py-2.5 cursor-pointer select-none min-h-[58px] flex flex-col justify-center gap-1"
                        onClick={toggleExpanded}
                        style={
                          activeMember
                            ? {
                                backgroundColor: token.colorSuccessBg,
                                borderColor: token.colorSuccessBorder,
                              }
                            : {
                                backgroundColor: token.colorFillAlter,
                                borderColor: token.colorBorderSecondary,
                              }
                        }
                      >
                        {isChain ? (
                          <>
                            <div className="text-[11px] flex items-center justify-between" style={{ color: token.colorTextSecondary }}>
                              <span>多跳链路</span>
                              <span className="font-mono tabular-nums">{members.length} 跳</span>
                            </div>
                            <div className="text-[13px] font-medium truncate" style={{ color: token.colorText }}>
                              本机 → {members.map((m) => m.name).join(' → ') || '无节点'} → 目标
                            </div>
                          </>
                        ) : activeMember ? (
                          <>
                            <div className="text-[11px] flex items-center justify-between gap-2">
                              <span
                                className="inline-flex items-center gap-1.5 font-medium"
                                style={{ color: token.colorSuccessText }}
                              >
                                <span
                                  className="w-1.5 h-1.5 rounded-full shrink-0"
                                  style={{ backgroundColor: token.colorSuccess }}
                                />
                                当前生效
                              </span>
                              <span
                                className={`font-mono text-[12px] font-semibold tabular-nums ${latencyColorClass(activeMember.latency)}`}
                              >
                                {activeMember.latency} ms
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 min-w-0">
                              <Tooltip title={activeMember.name}>
                                <span
                                  className="text-[13px] font-medium truncate"
                                  style={{ color: token.colorText }}
                                >
                                  {activeMember.name}
                                </span>
                              </Tooltip>
                              {activeMember.source && (
                                <Tooltip title={`所属订阅：${activeMember.source}`}>
                                  <span
                                    className="text-[10px] px-1.5 py-0.5 rounded shrink-0 max-w-[96px] truncate leading-tight"
                                    style={{
                                      backgroundColor: token.colorBgContainer,
                                      color: token.colorTextSecondary,
                                      border: `1px solid ${token.colorSuccessBorder}`,
                                    }}
                                  >
                                    {activeMember.source}
                                  </span>
                                </Tooltip>
                              )}
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="text-[11px]" style={{ color: token.colorTextSecondary }}>
                              {grp.strategy === 'lowest-latency' ? '当前生效' : '分发模式'}
                            </div>
                            <div className="text-[13px] truncate" style={{ color: token.colorTextSecondary }}>
                              {grp.strategy === 'lowest-latency'
                                ? '暂无有效测速结果'
                                : `按「${shortStrategy}」动态分发`}
                            </div>
                          </>
                        )}
                      </div>

                      {/* Expandable member list */}
                      {isExpanded && (
                        isChain ? (
                          <div
                            className="flex flex-col gap-1.5 p-2.5 rounded-[8px] border text-xs font-mono max-h-[240px] overflow-y-auto"
                            style={{
                              backgroundColor: token.colorFillAlter,
                              borderColor: token.colorBorderSecondary,
                            }}
                          >
                            <div className="flex items-center gap-1.5 opacity-70">
                              <Tag style={{ margin: 0 }}>本机</Tag>
                              <span>→ 起点</span>
                            </div>
                            {members.map((m, i) => (
                              <div key={`${grp.id}-${m.id}-${i}`} className="flex items-center justify-between gap-2 pl-2">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="truncate" style={{ color: token.colorText }}>
                                    {i + 1}. {m.name}
                                  </span>
                                  {m.source && (
                                    <Tooltip title={`所属订阅：${m.source}`}>
                                      <span
                                        className="text-[10px] font-sans px-1.5 py-0.5 rounded shrink-0 max-w-[84px] truncate leading-tight"
                                        style={{
                                          backgroundColor: token.colorFillSecondary,
                                          color: token.colorTextSecondary,
                                        }}
                                      >
                                        {m.source}
                                      </span>
                                    </Tooltip>
                                  )}
                                </div>
                                <Tag color="purple" style={{ margin: 0 }}>
                                  {m.protocol}
                                </Tag>
                              </div>
                            ))}
                            <div className="flex items-center gap-1.5 opacity-70">
                              <Tag color="green" style={{ margin: 0 }}>目标</Tag>
                              <span>→ 出口</span>
                            </div>
                          </div>
                        ) : (
                          <div
                            className="flex flex-col gap-1 p-1.5 rounded-[8px] border max-h-[240px] overflow-y-auto"
                            style={{
                              backgroundColor: token.colorFillAlter,
                              borderColor: token.colorBorderSecondary,
                            }}
                          >
                            {members.map((m) => {
                              const isActive = activeMember?.id === m.id;
                              return (
                                <div
                                  key={m.id}
                                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[6px] text-[12px]"
                                  style={
                                    isActive
                                      ? {
                                          backgroundColor: token.colorSuccessBg,
                                          color: token.colorSuccessText,
                                          fontWeight: 500,
                                        }
                                      : {
                                          color: token.colorText,
                                        }
                                  }
                                >
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <Tooltip title={isActive ? '当前生效节点（最低延迟）' : undefined}>
                                      <span
                                        className="w-1.5 h-1.5 rounded-full shrink-0"
                                        style={{
                                          backgroundColor: isActive ? token.colorSuccess : 'transparent',
                                        }}
                                      />
                                    </Tooltip>
                                    <Tooltip title={m.name}>
                                      <span className="truncate">{m.name}</span>
                                    </Tooltip>
                                    {m.source && (
                                      <Tooltip title={`所属订阅：${m.source}`}>
                                        <span
                                          className="text-[10px] px-1.5 py-0.5 rounded shrink-0 max-w-[88px] truncate leading-tight font-normal"
                                          style={
                                            isActive
                                              ? {
                                                  backgroundColor: token.colorBgContainer,
                                                  color: token.colorTextSecondary,
                                                  border: `1px solid ${token.colorSuccessBorder}`,
                                                }
                                              : {
                                                  backgroundColor: token.colorFillSecondary,
                                                  color: token.colorTextSecondary,
                                                }
                                          }
                                        >
                                          {m.source}
                                        </span>
                                      </Tooltip>
                                    )}
                                  </div>
                                  <span
                                    className={`font-mono text-[11px] shrink-0 tabular-nums ${latencyColorClass(m.latency)}`}
                                  >
                                    {m.latency > 0 ? `${m.latency} ms` : '—'}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )
                      )}

                      {/* Footer */}
                      <div
                        className="text-[11px] flex items-center justify-between gap-2 pt-2.5 border-t cursor-pointer select-none"
                        style={{ borderColor: token.colorBorderSecondary, color: token.colorTextSecondary }}
                        onClick={toggleExpanded}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 tabular-nums">
                          <span className="shrink-0">共 {members.length} 个节点</span>
                          {!isChain && (
                            <Tooltip
                              title={
                                lastTestedAt > 0
                                  ? `最后测速时间：${new Date(lastTestedAt * 1000).toLocaleString()}`
                                  : undefined
                              }
                            >
                              <span className="inline-flex items-center gap-1 shrink-0 opacity-80">
                                <Clock className="w-3 h-3" />
                                <GroupElapsedLabel lastTestedAt={lastTestedAt} />
                              </span>
                            </Tooltip>
                          )}
                        </div>
                        <span className="inline-flex items-center gap-0.5 shrink-0 font-medium hover:opacity-80">
                          {isExpanded ? '收起' : '展开'}
                          {isExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                        </span>
                      </div>
                    </div>
                  );
                })}
                    </div>
                  </div>
                )}

                {subscriptions
                  .filter((sub) => (sub.proxyGroups?.length || 0) > 0)
                  .map((sub) => (
                    <div key={sub.id} className="space-y-3">
                      <div className="flex items-center gap-2 text-xs font-medium opacity-70">
                        <span>订阅代理组 · {sub.name}</span>
                        <Tag color="geekblue" style={{ margin: 0 }}>
                          {sub.proxyGroups!.length} 组
                        </Tag>
                        {(sub.rules?.length || 0) > 0 && (
                          <Tag color="purple" style={{ margin: 0 }}>
                            {sub.rules!.length} 条规则
                          </Tag>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4 items-start">
                        {sub.proxyGroups!.map((g) => (
                          <SubProxyGroupCard
                            key={`${sub.id}:${g.name}`}
                            subId={sub.id}
                            subName={sub.name}
                            group={g}
                            onSelectMember={onSelectSubGroupMember}
                          />
                        ))}
                      </div>
                    </div>
                  ))}
              </>
            )}
          </div>
        )}
      </div>

      <ProxyModal
        open={proxyModalOpen}
        editing={editingProxy}
        onCancel={() => setProxyModalOpen(false)}
        onSave={async (node) => {
          await onSaveProxy(node);
          setProxyModalOpen(false);
        }}
      />

      <SubscriptionModal
        open={subModalOpen}
        editing={editingSub}
        onCancel={() => {
          setSubModalOpen(false);
          setEditingSub(null);
        }}
        onSave={async (req) => {
          if (editingSub) {
            await onUpdateSub({
              ...editingSub,
              name: req.name || editingSub.name,
              url: req.url,
              autoUpdate: req.autoUpdate,
              intervalHours: req.intervalHours,
            });
          } else {
            await onAddSub(req);
          }
          setSubModalOpen(false);
          setEditingSub(null);
        }}
      />

      <ProxyGroupModal
        open={groupModalOpen}
        editing={editingGroup}
        proxies={proxies}
        sourceOptions={sourceOptions}
        defaultTestUrl={defaultTestUrl}
        testUrls={testUrls}
        onCancel={() => setGroupModalOpen(false)}
        onSave={async (grp) => {
          await onSaveGroup(grp);
          setGroupModalOpen(false);
          setSubTab('groups');
        }}
      />

      <SubscriptionPolicyDrawer
        subscription={policyDrawerSub}
        onClose={() => setPolicyDrawerSubId(null)}
        onSelectGroupMember={async (subId, groupName, member) => {
          if (onSelectSubGroupMember) {
            await onSelectSubGroupMember(subId, groupName, member);
          }
        }}
      />
    </div>
  );
});
