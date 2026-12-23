import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Empty, Input, Popconfirm, Progress, Select, Switch, Tag, theme } from 'antd';
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Edit3,
  Layers,
  Link2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Zap,
} from 'lucide-react';
import type { AddSubscriptionRequest, ProxyGroup, ProxyNode, Subscription } from '../types';
import { LB_STRATEGY_LABELS, latencyColorClass, protocolColor } from '../utils/format';
import { ProxyModal } from './ProxyModal';
import { ProxyGroupModal } from './ProxyGroupModal';
import { SubscriptionModal } from './SubscriptionModal';
import { sortRows, useTableSort } from '../utils/sort';
import { SortHeader } from '../components/SortHeader';
import { api, isWailsRuntime } from '../api/client';

type NodeSortKey = 'name' | 'protocol' | 'server' | 'features' | 'latency';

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
  onSyncSub: (sub: Subscription) => Promise<void>;
  onSyncSubs: (subs: Subscription[]) => Promise<void>;
  onToggleSubAuto: (sub: Subscription, autoUpdate: boolean) => Promise<void>;
  onDeleteSub: (sub: Subscription) => Promise<void>;
  onSaveGroup: (grp: ProxyGroup) => Promise<void>;
  onDeleteGroup: (grp: ProxyGroup) => Promise<void>;
}

export const ProxyPoolView: React.FC<ProxyPoolViewProps> = ({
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
  onSyncSub,
  onSyncSubs,
  onToggleSubAuto,
  onDeleteSub,
  onSaveGroup,
  onDeleteGroup,
}) => {
  const { token } = theme.useToken();
  const [subTab, setSubTab] = useState<'nodes' | 'subs' | 'groups'>('nodes');
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    if (subTab !== 'groups') return;
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [subTab]);
  type TestJob = { kind: 'all' } | { kind: 'group'; source: string } | { kind: 'node'; id: string };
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

  const [proxyModalOpen, setProxyModalOpen] = useState(false);
  const [editingProxy, setEditingProxy] = useState<ProxyNode | null>(null);
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<ProxyGroup | null>(null);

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
        items: sortRows<ProxyNode, NodeSortKey>(group.items, nodeSort, (p, key) => {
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
        }),
      })),
    [groupedProxies, nodeSort]
  );

  const runTestJob = async (job: TestJob, action: () => Promise<void>) => {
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
  };

  const handleTestAll = () => runTestJob({ kind: 'all' }, onTestAll);
  const handleTestGroup = (source: string) => runTestJob({ kind: 'group', source }, () => onTestGroup(source));
  const handleTestOne = (id: string) => runTestJob({ kind: 'node', id }, () => onTestOne(id));

  const handleSync = async (sub: Subscription) => {
    if (syncingAllSubs || syncingSubIds[sub.id]) return;
    setSyncingSubIds((prev) => ({ ...prev, [sub.id]: true }));
    try {
      await onSyncSub(sub);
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
      await onSyncSubs(subscriptions);
    } finally {
      setSyncingAllSubs(false);
      setSyncingSubIds({});
    }
  };

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div>
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            代理池与订阅管理
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            支持手动录入 SOCKS5 / HTTP / HTTPS / SSH / Trojan / VMess / SS 节点，或通过 Clash 订阅链接自动拉取并更新
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            icon={<Zap className="w-3.5 h-3.5" />}
            loading={testingAll}
            disabled={isTesting}
            onClick={handleTestAll}
          >
            {testingAll ? '测速中...' : '一键测速'}
          </Button>
          <Button
            icon={<Layers className="w-3.5 h-3.5" />}
            onClick={() => {
              setEditingGroup(null);
              setGroupModalOpen(true);
            }}
          >
            新建代理组
          </Button>
          <Button icon={<Link2 className="w-3.5 h-3.5" />} onClick={() => setSubModalOpen(true)}>
            导入 Clash 订阅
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
                { key: 'nodes', label: `代理节点 (${proxies.length})` },
                { key: 'subs', label: `Clash 订阅源 (${subscriptions.length})` },
                { key: 'groups', label: `代理组 (${proxyGroups.length})` },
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
                style={{ width: 224 }}
              />
              <Select
                value={sourceFilter}
                onChange={setSourceFilter}
                className="min-w-[140px] max-w-[220px]"
                options={[
                  { value: 'ALL', label: `全部来源 (${proxies.length})` },
                  ...sourceOptions.map((o) => ({ value: o.name, label: `${o.name} (${o.count})` })),
                ]}
              />
            </div>
          )}
        </div>

        {/* Tab 1: Proxy Nodes Table */}
        {subTab === 'nodes' && (
          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
            <table className="w-full table-fixed text-left border-collapse text-[13px]">
              <colgroup>
                <col style={{ width: '32%' }} />
                <col style={{ width: '11%' }} />
                <col style={{ width: '25%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '10%' }} />
                <col style={{ width: '12%' }} />
              </colgroup>
              <thead className="sticky top-0 z-10" style={{ backgroundColor: token.colorBgContainer }}>
                <tr
                  className="border-b text-xs font-medium"
                  style={{
                    backgroundColor: token.colorFillAlter,
                    borderColor: token.colorBorderSecondary,
                    color: token.colorText,
                  }}
                >
                  <SortHeader column="name" sort={nodeSort} onSort={onNodeSort} className="py-3 px-4">节点名称</SortHeader>
                  <SortHeader column="protocol" sort={nodeSort} onSort={onNodeSort} className="py-3 px-3">协议</SortHeader>
                  <SortHeader column="server" sort={nodeSort} onSort={onNodeSort} className="py-3 px-3">服务器地址</SortHeader>
                  <SortHeader column="features" sort={nodeSort} onSort={onNodeSort} className="py-3 px-3">特性</SortHeader>
                  <SortHeader column="latency" sort={nodeSort} onSort={onNodeSort} className="py-3 px-3">延迟</SortHeader>
                  <th className="py-3 px-4 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {sortedGroupedProxies.map((group) => {
                  const isCollapsed = Boolean(collapsed[group.source]);
                  const isManual = group.source === '手动添加';
                  const groupTesting =
                    testingAll || (testJob?.kind === 'group' && testJob.source === group.source);
                  return (
                    <React.Fragment key={group.source}>
                      <tr
                        onClick={() => setCollapsed((prev) => ({ ...prev, [group.source]: !prev[group.source] }))}
                        className="cursor-pointer select-none border-b"
                        style={{
                          backgroundColor: token.colorFillQuaternary,
                          borderColor: token.colorBorderSecondary,
                        }}
                      >
                        <td colSpan={6} className="py-2 px-4">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              {isCollapsed ? (
                                <ChevronRight className="w-4 h-4 opacity-50" />
                              ) : (
                                <ChevronDown className="w-4 h-4 opacity-50" />
                              )}
                              <span className="font-medium text-xs truncate" style={{ color: token.colorText }} title={group.source}>
                                {group.source}
                              </span>
                              <Tag color={isManual ? 'default' : 'geekblue'} style={{ margin: 0 }}>
                                {group.items.length} 个节点
                              </Tag>
                            </div>
                            <div onClick={(e) => e.stopPropagation()}>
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
                        </td>
                      </tr>
                      {!isCollapsed &&
                        group.items.map((p) => (
                          <tr
                            key={p.id}
                            className="border-b transition-colors"
                            style={{ borderColor: token.colorBorderSecondary }}
                          >
                            <td className="py-3 pl-9 pr-4">
                              <div className="font-medium truncate" style={{ color: token.colorText }} title={p.name}>
                                {p.name}
                              </div>
                              {p.remark && (
                                <div className="text-[11px] truncate" style={{ color: token.colorTextSecondary }} title={p.remark}>
                                  {p.remark}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-3">
                              <Tag color={protocolColor(p.protocol)} style={{ margin: 0 }}>
                                {p.protocol}
                              </Tag>
                            </td>
                            <td className="py-3 px-3 font-mono text-xs truncate" style={{ color: token.colorTextSecondary }} title={`${p.host}:${p.port}`}>
                              {p.host}:{p.port}
                            </td>
                            <td className="py-3 px-3">
                              <div className="flex items-center gap-1">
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
                            </td>
                            <td className="py-3 px-3 tabular-nums font-medium text-xs whitespace-nowrap">
                              {(() => {
                                const inJobScope =
                                  testJob?.kind === 'all' ||
                                  (testJob?.kind === 'group' && p.source === testJob.source) ||
                                  (testJob?.kind === 'node' && testJob.id === p.id);
                                const isNodePending = Boolean(inJobScope) && !completedTestIds[p.id];
                                return (
                                  <button
                                    type="button"
                                    disabled={isTesting}
                                    onClick={() => handleTestOne(p.id)}
                                    title={
                                      isNodePending
                                        ? '正在测速...'
                                        : isTesting
                                        ? '测速任务进行中，结果会实时更新'
                                        : '点击重新测速'
                                    }
                                    className={
                                      isNodePending
                                        ? 'inline-flex items-center gap-1 opacity-70 cursor-wait'
                                        : inJobScope
                                        ? `opacity-80 cursor-wait ${latencyColorClass(p.latency)}`
                                        : isTesting
                                        ? 'opacity-60 cursor-wait'
                                        : `hover:underline cursor-pointer ${latencyColorClass(p.latency)}`
                                    }
                                  >
                                    {isNodePending ? (
                                      <>
                                        <RefreshCw className="w-3 h-3 animate-spin" />
                                        测速中...
                                      </>
                                    ) : p.latency > 0 ? (
                                      `${p.latency} ms`
                                    ) : p.latency < 0 ? (
                                      '超时'
                                    ) : (
                                      '测速'
                                    )}
                                  </button>
                                );
                              })()}
                            </td>
                            <td className="py-3 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <Button
                                  type="text"
                                  size="small"
                                  icon={<Edit3 className="w-3.5 h-3.5" />}
                                  onClick={() => {
                                    setEditingProxy(p);
                                    setProxyModalOpen(true);
                                  }}
                                >
                                  编辑
                                </Button>
                                <Popconfirm
                                  title={`确认删除节点「${p.name}」？`}
                                  onConfirm={() => onDeleteProxy(p.id, p.name)}
                                >
                                  <Button type="text" danger size="small" icon={<Trash2 className="w-3.5 h-3.5" />} />
                                </Popconfirm>
                              </div>
                            </td>
                          </tr>
                        ))}
                    </React.Fragment>
                  );
                })}
                {sortedGroupedProxies.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-12">
                      <Empty description="暂无代理节点，请点击右上角「手动添加代理」或「导入 Clash 订阅」" />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Tab 2: Clash Subscriptions */}
        {subTab === 'subs' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-4">
            {subscriptions.length === 0 ? (
              <Empty description="暂无订阅源，点击右上角「导入 Clash 订阅」" className="py-8" />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {subscriptions.map((sub) => {
                  const pct = sub.totalGb > 0 ? Math.min(100, Math.round((sub.usedGb / sub.totalGb) * 100)) : 0;
                  return (
                    <div
                      key={sub.id}
                      className="rounded-[8px] border p-4 space-y-3"
                      style={{
                        backgroundColor: token.colorFillAlter,
                        borderColor: token.colorBorderSecondary,
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium text-[14px] flex items-center gap-2">
                            <span className="truncate">{sub.name}</span>
                            <Tag color="blue" style={{ margin: 0 }}>
                              {sub.nodeCount} 节点
                            </Tag>
                          </div>
                          <div className="text-[11px] font-mono truncate mt-1 opacity-60">{sub.url}</div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <Button
                            size="small"
                            onClick={() => {
                              setSourceFilter(sub.name);
                              setSubTab('nodes');
                            }}
                          >
                            查看
                          </Button>
                          <Button
                            size="small"
                            icon={<RefreshCw className="w-3 h-3" />}
                            loading={Boolean(syncingSubIds[sub.id])}
                            disabled={syncingAllSubs || Boolean(syncingSubIds[sub.id])}
                            onClick={() => handleSync(sub)}
                          >
                            更新
                          </Button>
                          <Popconfirm
                            title={`删除订阅「${sub.name}」及其节点？`}
                            onConfirm={() => onDeleteSub(sub)}
                          >
                            <Button type="text" danger size="small" icon={<Trash2 className="w-3.5 h-3.5" />} />
                          </Popconfirm>
                        </div>
                      </div>

                      {sub.totalGb > 0 && (
                        <div>
                          <div className="flex justify-between text-xs opacity-75 tabular-nums mb-1">
                            <span>
                              已用流量：{sub.usedGb} GB / {sub.totalGb} GB
                            </span>
                            <span>到期：{sub.expireDate || '—'}</span>
                          </div>
                          <Progress percent={pct} showInfo={false} size="small" />
                        </div>
                      )}

                      <div
                        className="flex items-center justify-between pt-2 border-t text-xs opacity-70"
                        style={{ borderColor: token.colorBorderSecondary }}
                      >
                        <span>上次更新：{sub.lastUpdated || '—'}</span>
                        <div className="flex items-center gap-2">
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
          <div className="flex-1 min-h-0 overflow-y-auto p-4">
            {proxyGroups.length === 0 ? (
              <Empty description="暂无代理组，点击右上角「新建代理组」创建负载均衡或链式代理组" className="py-8" />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4 items-start">
                {proxyGroups.map((grp) => {
                  const isChain = grp.mode === 'chain';
                  const isExpanded = Boolean(expandedGroups[grp.id]);
                  const toggleExpanded = () =>
                    setExpandedGroups((prev) => ({ ...prev, [grp.id]: !prev[grp.id] }));
                  const members = grp.members
                    .map((id) => proxies.find((p) => p.id === id))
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
                  const elapsedLabel = (() => {
                    if (lastTestedAt <= 0) return '尚未测试';
                    const diff = Math.max(0, nowSec - lastTestedAt);
                    if (diff < 3600) return `${diff}s 前`;
                    if (diff < 86400) return `${Math.floor(diff / 60)}m 前`;
                    return `${Math.floor(diff / 3600)}h 前`;
                  })();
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
                          <div
                            className="font-semibold text-[15px] leading-snug truncate"
                            style={{ color: token.colorText }}
                            title={grp.name}
                          >
                            {grp.name}
                          </div>
                          {grp.remark ? (
                            <div
                              className="text-[11px] truncate mt-0.5"
                              style={{ color: token.colorTextSecondary }}
                              title={grp.remark}
                            >
                              {grp.remark}
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                              <Tag color={isChain ? 'purple' : 'cyan'} style={{ margin: 0 }}>
                                {isChain ? 'Chain 链式' : '负载均衡'}
                              </Tag>
                              {!isChain && (
                                <Tag
                                  title={LB_STRATEGY_LABELS[grp.strategy] || grp.strategy}
                                  style={{ margin: 0 }}
                                >
                                  {shortStrategy}
                                </Tag>
                              )}
                              {!isChain && grp.strategy === 'lowest-latency' && (
                                <Tag
                                  color="blue"
                                  title={
                                    grp.probeIntervalSec && grp.probeIntervalSec > 0
                                      ? `每 ${grp.probeIntervalSec}s 自动检测`
                                      : '仅手动检测'
                                  }
                                  style={{ margin: 0 }}
                                >
                                  {grp.probeIntervalSec && grp.probeIntervalSec > 0
                                    ? `每 ${grp.probeIntervalSec}s`
                                    : '手动检测'}
                                </Tag>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-0.5 shrink-0 -mr-1 -mt-0.5" onClick={(e) => e.stopPropagation()}>
                          <Button
                            type="text"
                            size="small"
                            title="编辑"
                            icon={<Edit3 className="w-3.5 h-3.5" />}
                            onClick={() => {
                              setEditingGroup(grp);
                              setGroupModalOpen(true);
                            }}
                          />
                          <Popconfirm
                            title={`确认删除代理组「${grp.name}」？`}
                            onConfirm={() => onDeleteGroup(grp)}
                          >
                            <Button
                              type="text"
                              danger
                              size="small"
                              title="删除"
                              icon={<Trash2 className="w-3.5 h-3.5" />}
                            />
                          </Popconfirm>
                        </div>
                      </div>

                      {grp.remark && (
                        <div className="flex items-center gap-1.5 flex-wrap -mt-1">
                          <Tag color={isChain ? 'purple' : 'cyan'} style={{ margin: 0 }}>
                            {isChain ? 'Chain 链式' : '负载均衡'}
                          </Tag>
                          {!isChain && (
                            <Tag
                              title={LB_STRATEGY_LABELS[grp.strategy] || grp.strategy}
                              style={{ margin: 0 }}
                            >
                              {shortStrategy}
                            </Tag>
                          )}
                          {!isChain && grp.strategy === 'lowest-latency' && (
                            <Tag
                              color="blue"
                              title={
                                grp.probeIntervalSec && grp.probeIntervalSec > 0
                                  ? `每 ${grp.probeIntervalSec}s 自动检测`
                                  : '仅手动检测'
                              }
                              style={{ margin: 0 }}
                            >
                              {grp.probeIntervalSec && grp.probeIntervalSec > 0
                                ? `每 ${grp.probeIntervalSec}s`
                                : '手动检测'}
                            </Tag>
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
                              <span
                                className="text-[13px] font-medium truncate"
                                style={{ color: token.colorText }}
                                title={activeMember.name}
                              >
                                {activeMember.name}
                              </span>
                              {activeMember.source && (
                                <span
                                  className="text-[10px] px-1.5 py-0.5 rounded shrink-0 max-w-[96px] truncate leading-tight"
                                  title={`所属订阅：${activeMember.source}`}
                                  style={{
                                    backgroundColor: token.colorBgContainer,
                                    color: token.colorTextSecondary,
                                    border: `1px solid ${token.colorSuccessBorder}`,
                                  }}
                                >
                                  {activeMember.source}
                                </span>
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
                                    <span
                                      className="text-[10px] font-sans px-1.5 py-0.5 rounded shrink-0 max-w-[84px] truncate leading-tight"
                                      title={`所属订阅：${m.source}`}
                                      style={{
                                        backgroundColor: token.colorFillSecondary,
                                        color: token.colorTextSecondary,
                                      }}
                                    >
                                      {m.source}
                                    </span>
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
                                  title={isActive ? '当前生效节点（最低延迟）' : undefined}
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
                                    <span
                                      className="w-1.5 h-1.5 rounded-full shrink-0"
                                      style={{
                                        backgroundColor: isActive ? token.colorSuccess : 'transparent',
                                      }}
                                    />
                                    <span className="truncate" title={m.name}>{m.name}</span>
                                    {m.source && (
                                      <span
                                        className="text-[10px] px-1.5 py-0.5 rounded shrink-0 max-w-[88px] truncate leading-tight font-normal"
                                        title={`所属订阅：${m.source}`}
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
                            <span
                              className="inline-flex items-center gap-1 shrink-0 opacity-80"
                              title={
                                lastTestedAt > 0
                                  ? `最后测速时间：${new Date(lastTestedAt * 1000).toLocaleString()}`
                                  : undefined
                              }
                            >
                              <Clock className="w-3 h-3" />
                              {elapsedLabel}
                            </span>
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
        onCancel={() => setSubModalOpen(false)}
        onAdd={async (req) => {
          await onAddSub(req);
          setSubModalOpen(false);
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
    </div>
  );
};
