import React, { useMemo, useState } from 'react';
import { Button, Empty, Input, Popconfirm, Progress, Select, Switch, Tag, theme } from 'antd';
import {
  ChevronDown,
  ChevronRight,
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

interface ProxyPoolViewProps {
  proxies: ProxyNode[];
  subscriptions: Subscription[];
  proxyGroups: ProxyGroup[];
  onSaveProxy: (node: ProxyNode) => Promise<void>;
  onDeleteProxy: (id: string, name: string) => Promise<void>;
  onTestOne: (id: string) => Promise<void>;
  onTestGroup: (source: string) => Promise<void>;
  onTestAll: () => Promise<void>;
  onAddSub: (req: AddSubscriptionRequest) => Promise<void>;
  onSyncSub: (sub: Subscription) => Promise<void>;
  onToggleSubAuto: (sub: Subscription, autoUpdate: boolean) => Promise<void>;
  onDeleteSub: (sub: Subscription) => Promise<void>;
  onSaveGroup: (grp: ProxyGroup) => Promise<void>;
  onDeleteGroup: (grp: ProxyGroup) => Promise<void>;
}

export const ProxyPoolView: React.FC<ProxyPoolViewProps> = ({
  proxies,
  subscriptions,
  proxyGroups,
  onSaveProxy,
  onDeleteProxy,
  onTestOne,
  onTestGroup,
  onTestAll,
  onAddSub,
  onSyncSub,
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
  const [testingAll, setTestingAll] = useState(false);
  const [syncingSubId, setSyncingSubId] = useState<string | null>(null);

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

  const handleTestAll = async () => {
    setTestingAll(true);
    try {
      await onTestAll();
    } finally {
      setTestingAll(false);
    }
  };

  const handleSync = async (sub: Subscription) => {
    setSyncingSubId(sub.id);
    try {
      await onSyncSub(sub);
    } finally {
      setSyncingSubId(null);
    }
  };

  return (
    <div className="space-y-4 w-full">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            代理池与订阅管理
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            支持手动录入 SOCKS5 / HTTP / HTTPS / SSH / Trojan / VMess / SS 节点，或通过 Clash 订阅链接自动拉取并更新
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button icon={<Zap className="w-3.5 h-3.5" />} loading={testingAll} onClick={handleTestAll}>
            一键测速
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
        className="rounded-[8px] border overflow-hidden"
        style={{ backgroundColor: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
      >
        {/* Single-row tab header matching prototype */}
        <div
          className="flex items-center justify-between gap-3 px-4 border-b min-h-[46px]"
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
                  <th className="py-3 px-4">节点名称</th>
                  <th className="py-3 px-3 w-28">协议</th>
                  <th className="py-3 px-3">服务器地址</th>
                  <th className="py-3 px-3 w-28">特性</th>
                  <th className="py-3 px-3 w-24">延迟</th>
                  <th className="py-3 px-4 w-32 text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {groupedProxies.map((group) => {
                  const isCollapsed = Boolean(collapsed[group.source]);
                  const isManual = group.source === '手动添加';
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
                              <span className="font-medium text-xs" style={{ color: token.colorText }}>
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
                                onClick={() => onTestGroup(group.source)}
                              >
                                测速本组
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
                              <div className="font-medium" style={{ color: token.colorText }}>
                                {p.name}
                              </div>
                              {p.remark && (
                                <div className="text-[11px]" style={{ color: token.colorTextSecondary }}>
                                  {p.remark}
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-3">
                              <Tag color={protocolColor(p.protocol)} style={{ margin: 0 }}>
                                {p.protocol}
                              </Tag>
                            </td>
                            <td className="py-3 px-3 font-mono text-xs" style={{ color: token.colorTextSecondary }}>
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
                            <td className="py-3 px-3 tabular-nums font-medium text-xs">
                              <button
                                type="button"
                                onClick={() => onTestOne(p.id)}
                                title="点击重新测速"
                                className={`hover:underline cursor-pointer ${latencyColorClass(p.latency)}`}
                              >
                                {p.latency > 0 ? `${p.latency} ms` : p.latency < 0 ? '超时' : '测速'}
                              </button>
                            </td>
                            <td className="py-3 px-4 text-right">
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
                {groupedProxies.length === 0 && (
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
          <div className="p-4">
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
                            loading={syncingSubId === sub.id}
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
          <div className="p-4">
            {proxyGroups.length === 0 ? (
              <Empty description="暂无代理组，点击右上角「新建代理组」创建负载均衡或链式代理组" className="py-8" />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {proxyGroups.map((grp) => {
                  const isChain = grp.mode === 'chain';
                  const members = grp.members
                    .map((id) => proxies.find((p) => p.id === id))
                    .filter((x): x is ProxyNode => Boolean(x));
                  return (
                    <div
                      key={grp.id}
                      className="rounded-[8px] border p-4 space-y-3"
                      style={{
                        backgroundColor: token.colorFillAlter,
                        borderColor: token.colorBorderSecondary,
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-medium text-[14px] flex items-center gap-2 flex-wrap">
                            <span>{grp.name}</span>
                            <Tag color={isChain ? 'purple' : 'cyan'} style={{ margin: 0 }}>
                              {isChain ? 'Chain 链式' : '负载均衡'}
                            </Tag>
                            {!isChain && (
                              <Tag style={{ margin: 0 }}>
                                {LB_STRATEGY_LABELS[grp.strategy] || grp.strategy}
                              </Tag>
                            )}
                          </div>
                          {grp.remark && <div className="text-[11px] opacity-65 mt-1">{grp.remark}</div>}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <Button
                            type="text"
                            size="small"
                            icon={<Edit3 className="w-3.5 h-3.5" />}
                            onClick={() => {
                              setEditingGroup(grp);
                              setGroupModalOpen(true);
                            }}
                          >
                            编辑
                          </Button>
                          <Popconfirm
                            title={`确认删除代理组「${grp.name}」？`}
                            onConfirm={() => onDeleteGroup(grp)}
                          >
                            <Button type="text" danger size="small" icon={<Trash2 className="w-3.5 h-3.5" />} />
                          </Popconfirm>
                        </div>
                      </div>

                      {isChain ? (
                        <div
                          className="flex items-center flex-wrap gap-1.5 p-2.5 rounded-[6px] border text-xs font-mono"
                          style={{
                            backgroundColor: token.colorBgContainer,
                            borderColor: token.colorBorderSecondary,
                          }}
                        >
                          <Tag style={{ margin: 0 }}>本机</Tag>
                          {members.map((m, i) => (
                            <React.Fragment key={`${grp.id}-${m.id}-${i}`}>
                              <ChevronRight className="w-3.5 h-3.5 text-[#722ed1]" />
                              <Tag color="purple" style={{ margin: 0 }}>
                                {m.name} ({m.protocol})
                              </Tag>
                            </React.Fragment>
                          ))}
                          <ChevronRight className="w-3.5 h-3.5 text-[#722ed1]" />
                          <Tag color="green" style={{ margin: 0 }}>
                            目标
                          </Tag>
                        </div>
                      ) : (
                        <div
                          className="flex flex-wrap gap-1.5 p-2.5 rounded-[6px] border"
                          style={{
                            backgroundColor: token.colorBgContainer,
                            borderColor: token.colorBorderSecondary,
                          }}
                        >
                          {members.map((m) => (
                            <Tag key={m.id} color="cyan" style={{ margin: 0 }}>
                              {m.name}{' '}
                              <span className={`font-mono text-[10px] ml-1 ${latencyColorClass(m.latency)}`}>
                                {m.latency > 0 ? `${m.latency}ms` : '—'}
                              </span>
                            </Tag>
                          ))}
                        </div>
                      )}

                      <div
                        className="text-[11px] opacity-65 flex items-center justify-between pt-2 border-t"
                        style={{ borderColor: token.colorBorderSecondary }}
                      >
                        <span>共 {members.length} 个成员节点</span>
                        <span>可在「分流规则」和「DoH 出口」中直接选用</span>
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
