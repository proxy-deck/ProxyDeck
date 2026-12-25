import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Empty, Input, Popconfirm, Progress, Select, Switch, Tag, Tooltip, useApp, useThemeToken } from '../components/ui';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Edit3,
  Eye,
  GitBranch,
  Layers,
  Link2,
  Play,
  Plus,
  RefreshCw,
  Scale,
  Search,
  SlidersHorizontal,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AddSubscriptionRequest,
  GraphReferences,
  GraphRuntimeState,
  GraphTestOptions,
  GraphTestResult,
  ProxyGraph,
  ProxyGraphKind,
  ProxyNode,
  ProxyPoolSubTab,
  Subscription,
} from '../types';
import {
  LB_STRATEGY_LABELS,
  formatRelativeAgo,
  isSupportedProtocol,
  latencyColorClass,
  latencyErrorLabel,
  parseLocalDateTimeSec,
  protocolColor,
} from '../utils/format';
import { countIncomingGraphRefs, inspectGraphWiring, summarizeGraphTopology } from '../utils/graph';
import { Modal } from '../components/ui';
import { ProxyGraphWorkspace } from '../components/ProxyGraphWorkspace';
import { ProxyModal } from './ProxyModal';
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
  activeTab: ProxyPoolSubTab;
  onTabChange: (tab: ProxyPoolSubTab) => void;
  graphResetSeq?: number;
  proxies: ProxyNode[];
  subscriptions: Subscription[];
  proxyGraphs: ProxyGraph[];
  graphRuntimeStates: Record<string, GraphRuntimeState>;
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
  onSaveGraph: (graph: ProxyGraph) => Promise<ProxyGraph>;
  onDeleteGraph: (graph: ProxyGraph) => Promise<void>;
  onGetGraphReferences: (id: string) => Promise<GraphReferences>;
  onTestGraph: (id: string) => Promise<GraphTestResult>;
  onTestGraphWithOptions?: (id: string, opts: GraphTestOptions) => Promise<GraphTestResult>;
  onCancelGraphTest?: (runId: string) => Promise<void>;
  onSelectSubGroupMember?: (subId: string, groupName: string, member: string) => Promise<void>;
  resolveTargetLabel: (id: string) => string;
  resolveTargetColor: (id: string) => string;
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

export const ProxyPoolView: React.FC<ProxyPoolViewProps> = React.memo(({
  activeTab,
  onTabChange,
  graphResetSeq = 0,
  proxies,
  subscriptions,
  proxyGraphs,
  graphRuntimeStates,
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
  onSaveGraph,
  onDeleteGraph,
  onGetGraphReferences,
  onTestGraph,
  onTestGraphWithOptions,
  onCancelGraphTest,
  onSelectSubGroupMember,
  resolveTargetLabel,
  resolveTargetColor,
}) => {
  const { token } = useThemeToken();
  const { modal, message } = useApp();
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [graphFilter, setGraphFilter] = useState<'all' | 'custom' | 'sub-source' | 'root' | 'sub'>('all');
  const [subGraphsCollapsed, setSubGraphsCollapsed] = useState(false);
  const [graphStack, setGraphStack] = useState<string[]>([]);
  const [newGraphOpen, setNewGraphOpen] = useState(false);
  const [newGraphName, setNewGraphName] = useState('');
  const [newGraphKind, setNewGraphKind] = useState<ProxyGraphKind>('load-balance');
  const [newGraphRemark, setNewGraphRemark] = useState('');
  const [creatingGraph, setCreatingGraph] = useState(false);
  const [testingGraphIds, setTestingGraphIds] = useState<Record<string, boolean>>({});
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
    if (graphResetSeq > 0) {
      setGraphStack([]);
    }
  }, [graphResetSeq]);

  useEffect(() => {
    if (activeTab !== 'nodes') return;
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 30000);
    return () => window.clearInterval(timer);
  }, [activeTab]);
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

  const graphById = useMemo(() => {
    const map = new Map<string, ProxyGraph>();
    proxyGraphs.forEach((g) => map.set(g.id, g));
    return map;
  }, [proxyGraphs]);

  const incomingGraphRefCounts = useMemo(() => countIncomingGraphRefs(proxyGraphs), [proxyGraphs]);

  const customGraphsCount = useMemo(
    () => proxyGraphs.filter((g) => !g.subscriptionId).length,
    [proxyGraphs]
  );
  const subGraphsCount = proxyGraphs.length - customGraphsCount;

  const filteredProxyGraphs = useMemo(() => {
    if (graphFilter === 'custom') return proxyGraphs.filter((g) => !g.subscriptionId);
    if (graphFilter === 'sub-source') return proxyGraphs.filter((g) => Boolean(g.subscriptionId));
    if (graphFilter === 'root') return proxyGraphs.filter((g) => !(incomingGraphRefCounts[g.id] > 0));
    if (graphFilter === 'sub') return proxyGraphs.filter((g) => (incomingGraphRefCounts[g.id] || 0) > 0);
    return proxyGraphs;
  }, [proxyGraphs, graphFilter, incomingGraphRefCounts]);

  const filteredCustomGraphs = useMemo(
    () => filteredProxyGraphs.filter((g) => !g.subscriptionId),
    [filteredProxyGraphs]
  );
  const filteredSubGraphs = useMemo(
    () => filteredProxyGraphs.filter((g) => Boolean(g.subscriptionId)),
    [filteredProxyGraphs]
  );

  const activeWorkspaceGraph = useMemo(() => {
    const topId = graphStack[graphStack.length - 1];
    return topId ? graphById.get(topId) || null : null;
  }, [graphStack, graphById]);

  const workspaceBreadcrumbs = useMemo(
    () =>
      graphStack
        .map((id) => graphById.get(id))
        .filter((g): g is ProxyGraph => Boolean(g))
        .map((g) => ({ id: g.id, name: g.name, kind: g.kind })),
    [graphStack, graphById]
  );

  const handleCreateNewGraph = async () => {
    const name = newGraphName.trim();
    if (!name) return;
    setCreatingGraph(true);
    try {
      const created = await onSaveGraph({
        id: '',
        name,
        kind: newGraphKind,
        remark: newGraphRemark.trim(),
        probe: {
          method: 'http',
          url: '',
          intervalSec: newGraphKind === 'load-balance' ? 300 : 0,
          timeoutSec: 0,
        },
        loadBalance:
          newGraphKind === 'load-balance'
            ? {
                strategy: 'lowest-latency',
                probeIntervalSec: 300,
                probeMethod: 'http',
                probeUrl: '',
                toleranceMs: 0,
              }
            : undefined,
        nodes: [],
        edges: [],
      });
      setNewGraphOpen(false);
      setNewGraphName('');
      setNewGraphRemark('');
      onTabChange('groups');
      setGraphStack([created.id]);
    } catch {
      // toast shown by parent
    } finally {
      setCreatingGraph(false);
    }
  };

  const handleDuplicateGraph = async (g: ProxyGraph) => {
    try {
      const copy = await onSaveGraph({
        ...g,
        id: '',
        name: g.subscriptionId ? `${g.name} (自定义)` : `${g.name} 副本`,
        source: '',
        subscriptionId: '',
        remark: g.subscriptionId ? `从订阅 ${g.source || ''} 复制` : g.remark,
        nodes: g.nodes.map((n) => ({ ...n })),
        edges: g.edges.map((e) => ({ ...e })),
      });
      setGraphStack([copy.id]);
    } catch {
      // toast shown by parent
    }
  };

  const handleTestGraphCard = async (g: ProxyGraph) => {
    if (testingGraphIds[g.id]) return;
    setTestingGraphIds((prev) => ({ ...prev, [g.id]: true }));
    try {
      const res = await onTestGraph(g.id);
      if (res.latency > 0) {
        message.success(`「${g.name}」测速成功：${res.latency} ms`);
      } else {
        message.warning(res.error ? `「${g.name}」测速失败：${res.error}` : `「${g.name}」测速超时`);
      }
    } catch (err) {
      message.error(`测速失败：${String(err)}`);
    } finally {
      setTestingGraphIds((prev) => {
        const next = { ...prev };
        delete next[g.id];
        return next;
      });
    }
  };

  const handleRequestDeleteGraph = async (g: ProxyGraph) => {
    try {
      const refs = await onGetGraphReferences(g.id);
      const hasRefs =
        refs.graphIds.length > 0 ||
        refs.ruleIds.length > 0 ||
        refs.subscriptionIds.length > 0 ||
        refs.usedByDns;
      if (hasRefs) {
        modal.confirm({
          title: `无法删除代理图「${g.name}」`,
          content: (
            <div className="space-y-2 text-xs mt-1">
              <div>该代理图当前正被以下项目引用，请先解除引用后再删除：</div>
              {refs.graphNames.length > 0 && (
                <div>
                  <span className="font-medium">代理图：</span>
                  {refs.graphNames.join('、')}
                </div>
              )}
              {refs.ruleNames.length > 0 && (
                <div>
                  <span className="font-medium">分流规则：</span>
                  {refs.ruleNames.join('、')}
                </div>
              )}
              {refs.subscriptionNames.length > 0 && (
                <div>
                  <span className="font-medium">订阅更新代理：</span>
                  {refs.subscriptionNames.join('、')}
                </div>
              )}
              {refs.usedByDns && <div className="font-medium">DNS DoH 代理设置</div>}
            </div>
          ),
          okText: '知道了',
          cancelText: '关闭',
        });
        return;
      }
      modal.confirm({
        title: `确认删除代理图「${g.name}」？`,
        content: '该代理图未被其他代理图、分流规则或 DNS 设置引用，删除后无法恢复。',
        okText: '删除',
        okButtonProps: { danger: true },
        cancelText: '取消',
        onOk: () => onDeleteGraph(g),
      });
    } catch (err) {
      message.error(`检查引用失败：${String(err)}`);
    }
  };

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

  const isWorkspaceOpen = activeTab === 'groups' && Boolean(activeWorkspaceGraph);
  const pageHeader =
    activeTab === 'subs'
      ? {
          title: 'Clash 订阅源',
          subtitle: '通过 Clash 订阅链接自动拉取并定时更新代理节点、策略组与分流规则',
        }
      : activeTab === 'nodes'
        ? {
            title: '代理节点',
            subtitle: '支持手动录入 SOCKS5 / HTTP / HTTPS / SSH / Trojan / VMess / SS 节点，按来源分组展示并测速',
          }
        : {
            title: '代理图',
            subtitle: '可视化编排负载均衡（LB）与多跳链式代理（Chain）拓扑，支持嵌套引用与逐跳检测',
          };

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      {!isWorkspaceOpen && (
        <div className="shrink-0">
          <h1 className="text-[18px] font-semibold m-0" style={{ color: token.colorText }}>
            {pageHeader.title}
          </h1>
          <p className="text-xs mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
            {pageHeader.subtitle}
          </p>
        </div>
      )}

      <div
        className="flex-1 min-h-0 flex flex-col rounded-[8px] border overflow-hidden"
        style={{ backgroundColor: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
      >
        {activeTab === 'subs' && (
          <div
            className="flex items-center justify-between gap-3 px-4 border-b min-h-[46px] shrink-0"
            style={{ borderColor: token.colorBorderSecondary }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Link2 className="w-4 h-4 shrink-0" style={{ color: token.colorPrimary }} />
              <span className="font-medium text-[14px] truncate" style={{ color: token.colorText }}>
                订阅源列表 ({subscriptions.length})
              </span>
            </div>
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
          </div>
        )}

        {activeTab === 'groups' && !activeWorkspaceGraph && (
          <div
            className="flex items-center justify-between gap-3 px-4 border-b min-h-[46px] shrink-0"
            style={{ borderColor: token.colorBorderSecondary }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <GitBranch className="w-4 h-4 shrink-0" style={{ color: token.colorPrimary }} />
              <span className="font-medium text-[14px] truncate" style={{ color: token.colorText }}>
                代理图列表 ({filteredProxyGraphs.length})
              </span>
            </div>
            <div className="flex items-center gap-2 py-2 shrink-0">
              <Select
                size="small"
                value={graphFilter}
                onChange={(v) =>
                  setGraphFilter(v as 'all' | 'custom' | 'sub-source' | 'root' | 'sub')
                }
                style={{ width: 132 }}
                options={[
                  { value: 'all', label: `全部 (${proxyGraphs.length})` },
                  { value: 'custom', label: `自定义 (${customGraphsCount})` },
                  { value: 'sub-source', label: `订阅同步 (${subGraphsCount})` },
                  { value: 'root', label: '顶层入口图' },
                  { value: 'sub', label: '被引用子图' },
                ]}
              />
              <Button
                type="primary"
                icon={<Layers className="w-3.5 h-3.5" />}
                onClick={() => {
                  setNewGraphName('');
                  setNewGraphKind('load-balance');
                  setNewGraphRemark('');
                  setNewGraphOpen(true);
                }}
              >
                新建代理图
              </Button>
            </div>
          </div>
        )}

        {activeTab === 'nodes' && (
          <div
            className="flex items-center justify-between gap-2 px-4 py-2 border-b min-h-[46px] shrink-0 flex-wrap"
            style={{ borderColor: token.colorBorderSecondary }}
          >
            <div className="flex items-center gap-2 flex-wrap">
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
            </div>
            <div className="flex items-center gap-2 shrink-0">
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
          </div>
        )}

        {/* Tab 1: Proxy Nodes (Grouped Card View) */}
        {activeTab === 'nodes' && (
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
        {activeTab === 'subs' && (
          <div className="flex-1 min-h-0 overflow-y-auto p-4">
            {subscriptions.length === 0 ? (
              <Empty description="暂无订阅源，点击右上角「导入 Clash 订阅」" className="py-8" />
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4">
                {subscriptions.map((sub) => {
                  const pct = sub.totalGb > 0 ? Math.min(100, Math.round((sub.usedGb / sub.totalGb) * 100)) : 0;
                  const syncError = syncErrors[sub.id];
                  return (
                    <div
                      key={sub.id}
                      className="min-w-0 rounded-[10px] border p-4 flex flex-col gap-3 transition-shadow hover:shadow-sm"
                      style={{
                        backgroundColor: token.colorBgContainer,
                        borderColor: syncError ? token.colorErrorBorder : token.colorBorderSecondary,
                      }}
                      title="双击编辑订阅"
                      onDoubleClick={() => {
                        setEditingSub(sub);
                        setSubModalOpen(true);
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div
                          className="min-w-0 flex-1 font-semibold text-[15px] leading-snug truncate"
                          title={sub.name}
                          style={{ color: token.colorText }}
                        >
                          {sub.name}
                        </div>
                        <div
                          className="flex items-center gap-0.5 shrink-0 -mr-1 -mt-0.5"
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
                                onTabChange('nodes');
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
                        {sub.proxyId && sub.proxyId !== 'DIRECT' && (
                          <Tooltip title={`通过代理更新：${resolveTargetLabel(sub.proxyId)}`}>
                            <Tag
                              color={resolveTargetColor(sub.proxyId)}
                              style={{
                                margin: 0,
                                maxWidth: 220,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              代理：{resolveTargetLabel(sub.proxyId)}
                            </Tag>
                          </Tooltip>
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
                          <div className="flex justify-between gap-2 text-[11px] opacity-75 tabular-nums mb-1">
                            <span className="truncate">
                              流量：{sub.usedGb} / {sub.totalGb} GB
                            </span>
                            <span className="shrink-0">到期：{sub.expireDate || '—'}</span>
                          </div>
                          <Progress
                            percent={pct}
                            showInfo={false}
                            size="small"
                            className="!mb-0"
                            strokeColor={pct >= 100 ? token.colorError : undefined}
                          />
                        </div>
                      )}

                      <div
                        className="mt-auto text-[11px] flex items-center justify-between gap-2 pt-2.5 border-t"
                        style={{
                          borderColor: token.colorBorderSecondary,
                          color: token.colorTextSecondary,
                        }}
                      >
                        <span className="truncate tabular-nums" title={`上次更新：${sub.lastUpdated || '—'}`}>
                          {sub.lastUpdated || '—'}
                        </span>
                        <div
                          className="flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                          onDoubleClick={(e) => e.stopPropagation()}
                        >
                          <span>自动 ({sub.intervalHours}h)</span>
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

        {/* Tab 3: Proxy Graphs (List View <-> React Flow Drill-Down Workspace) */}
        {activeTab === 'groups' && activeWorkspaceGraph && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <ProxyGraphWorkspace
              graph={activeWorkspaceGraph}
              breadcrumbs={workspaceBreadcrumbs}
              allGraphs={proxyGraphs}
              proxies={proxies}
              subscriptions={subscriptions}
              runtimeStates={graphRuntimeStates}
              defaultTestUrl={defaultTestUrl}
              testUrls={testUrls}
              onSaveGraph={onSaveGraph}
              onForkGraph={handleDuplicateGraph}
              onTestGraph={onTestGraph}
              onTestGraphWithOptions={onTestGraphWithOptions}
              onCancelGraphTest={onCancelGraphTest}
              onNavigateBack={() => setGraphStack((prev) => prev.slice(0, -1))}
              onNavigateToBreadcrumb={(idx) => setGraphStack((prev) => prev.slice(0, idx + 1))}
              onDrillIntoGraph={(id) =>
                setGraphStack((prev) => (prev[prev.length - 1] === id ? prev : [...prev, id]))
              }
              onExitWorkspace={() => setGraphStack([])}
            />
          </div>
        )}

        {activeTab === 'groups' && !activeWorkspaceGraph && (
          <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-6">
            {proxyGraphs.length === 0 ? (
              <Empty description="暂无代理图，点击右上角「新建代理图」创建负载均衡或链式画布，或导入含自动优选/均衡/链式组的 Clash 订阅" className="py-8" />
            ) : filteredProxyGraphs.length === 0 ? (
              <Empty description="当前筛选条件下没有代理图" className="py-8" />
            ) : (
              (() => {
                const renderGraphCard = (g: ProxyGraph) => {
                  const isChain = g.kind === 'chain';
                  const isSub = Boolean(g.subscriptionId);
                  const st = graphRuntimeStates[g.id];
                  const wiring = inspectGraphWiring(g);
                  const ready = st ? st.ready : wiring.ready;
                  const refCount = incomingGraphRefCounts[g.id] || 0;
                  const topology = summarizeGraphTopology(g, proxyById, graphById);
                  const activeNode =
                    !isChain && st?.activeTargetId
                      ? proxyById.get(st.activeTargetId)?.name ||
                        graphById.get(st.activeTargetId)?.name ||
                        st.activeTargetId
                      : '';
                  const strategy = g.loadBalance?.strategy || 'lowest-latency';
                  const shortStrategy =
                    strategy === 'lowest-latency'
                      ? '最低延迟'
                      : strategy === 'least-conn'
                      ? '最少连接'
                      : strategy === 'random'
                      ? '随机'
                      : '轮询';

                  return (
                    <div
                      key={g.id}
                      onDoubleClick={() => setGraphStack([g.id])}
                      className="rounded-[10px] border p-4 flex flex-col gap-3 transition-shadow hover:shadow-sm cursor-pointer"
                      style={{
                        backgroundColor: token.colorBgContainer,
                        borderColor: ready ? token.colorBorderSecondary : token.colorWarningBorder,
                      }}
                    >
                      {/* Header */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            {isChain ? (
                              <GitBranch className="w-4 h-4 text-[#722ed1] shrink-0" />
                            ) : (
                              <Scale className="w-4 h-4 text-[#0891b2] shrink-0" />
                            )}
                            <Tooltip title={g.name}>
                              <div
                                className="font-semibold text-[15px] leading-snug truncate"
                                style={{ color: token.colorText }}
                              >
                                {g.name}
                              </div>
                            </Tooltip>
                          </div>
                          {g.remark && (
                            <Tooltip title={g.remark}>
                              <div
                                className="text-[11px] truncate mt-0.5"
                                style={{ color: token.colorTextSecondary }}
                              >
                                {g.remark}
                              </div>
                            </Tooltip>
                          )}
                        </div>
                        <div
                          className="flex items-center gap-0.5 shrink-0 -mr-1 -mt-0.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Tooltip title="测速">
                            <Button
                              type="text"
                              size="small"
                              loading={Boolean(testingGraphIds[g.id])}
                              disabled={!ready}
                              icon={<Play className="w-3.5 h-3.5" />}
                              onClick={() => handleTestGraphCard(g)}
                            />
                          </Tooltip>
                          <Tooltip title={isSub ? '复制为自定义画布' : '复制画布'}>
                            <Button
                              type="text"
                              size="small"
                              icon={<Copy className="w-3.5 h-3.5" />}
                              onClick={() => handleDuplicateGraph(g)}
                            />
                          </Tooltip>
                          <Tooltip title={isSub ? '查看只读画布' : '进入画布编辑'}>
                            <Button
                              type="text"
                              size="small"
                              icon={isSub ? <Eye className="w-3.5 h-3.5" /> : <Edit3 className="w-3.5 h-3.5" />}
                              onClick={() => setGraphStack([g.id])}
                            />
                          </Tooltip>
                          {!isSub && (
                            <Tooltip title="删除">
                              <Button
                                type="text"
                                danger
                                size="small"
                                icon={<Trash2 className="w-3.5 h-3.5" />}
                                onClick={() => handleRequestDeleteGraph(g)}
                              />
                            </Tooltip>
                          )}
                        </div>
                      </div>

                      {/* Badges */}
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Tag color={isChain ? 'purple' : 'cyan'} style={{ margin: 0 }}>
                          {isChain ? '链式代理' : '负载均衡'}
                        </Tag>
                        {!isChain && (
                          <Tooltip title={LB_STRATEGY_LABELS[strategy] || strategy}>
                            <Tag style={{ margin: 0 }}>{shortStrategy}</Tag>
                          </Tooltip>
                        )}
                        <Tooltip title={ready ? '链路完整可用' : st?.error || wiring.reason}>
                          <Tag color={ready ? 'success' : 'warning'} style={{ margin: 0 }}>
                            {ready ? '已就绪' : '草稿'}
                          </Tag>
                        </Tooltip>
                        {isSub && (
                          <Tag color="geekblue" style={{ margin: 0 }}>
                            订阅 · 只读
                          </Tag>
                        )}
                        {refCount > 0 && (
                          <Tag color="blue" style={{ margin: 0 }}>
                            被引用 {refCount}
                          </Tag>
                        )}
                        {(() => {
                          const intervalSec = g.probe?.intervalSec ?? g.loadBalance?.probeIntervalSec ?? 0;
                          const customUrl = g.probe?.url || g.loadBalance?.probeUrl || '';
                          if (!intervalSec && !customUrl) return null;
                          return (
                            <Tooltip
                              title={
                                <div className="text-[11px] space-y-0.5">
                                  <div>检测方式：{(g.probe?.method || g.loadBalance?.probeMethod || 'http').toUpperCase()}</div>
                                  <div>检测地址：{customUrl || `跟随全局 (${defaultTestUrl})`}</div>
                                  <div>自动检测：{intervalSec > 0 ? `每 ${intervalSec}s` : '仅手动'}</div>
                                </div>
                              }
                            >
                              <Tag style={{ margin: 0 }}>
                                {intervalSec > 0 ? `${intervalSec}s 自动` : '自定义 URL'}
                              </Tag>
                            </Tooltip>
                          );
                        })()}
                      </div>

                      {/* Topology Summary / Latency Box */}
                      <div
                        className="rounded-[8px] border px-3 py-2.5 min-h-[58px] flex flex-col justify-center gap-1"
                        style={{
                          backgroundColor: ready && st?.latency && st.latency > 0 ? token.colorSuccessBg : token.colorFillAlter,
                          borderColor: ready && st?.latency && st.latency > 0 ? token.colorSuccessBorder : token.colorBorderSecondary,
                        }}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span style={{ color: token.colorTextSecondary }}>
                            {activeNode ? `生效：${activeNode}` : isChain ? '链路拓扑' : '节点分支'}
                          </span>
                          {st?.latency && st.latency > 0 ? (
                            <span
                              className={`font-mono font-semibold tabular-nums ${latencyColorClass(st.latency)}`}
                            >
                              {st.latency} ms
                            </span>
                          ) : st?.latency === -1 ? (
                            <span className="font-mono text-[#cf1322]">超时</span>
                          ) : (
                            <span className="opacity-50 font-mono">—</span>
                          )}
                        </div>
                        <div
                          className="text-[11px] font-mono truncate"
                          style={{ color: token.colorText }}
                          title={topology}
                        >
                          {topology}
                        </div>
                      </div>

                      {/* Footer */}
                      <div
                        className="text-[11px] flex items-center justify-between gap-2 pt-2.5 border-t"
                        style={{
                          borderColor: token.colorBorderSecondary,
                          color: token.colorTextSecondary,
                        }}
                      >
                        <div className="flex items-center gap-2 min-w-0 tabular-nums">
                          <span>{g.nodes.length} 个节点</span>
                          {st?.lastTestedAt ? (
                            <span className="inline-flex items-center gap-1 opacity-80">
                              <Clock className="w-3 h-3" />
                              <GroupElapsedLabel lastTestedAt={st.lastTestedAt} />
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="inline-flex items-center gap-0.5 text-[11px] font-medium cursor-pointer hover:underline bg-transparent border-0 p-0"
                          style={{ color: token.colorPrimary }}
                          onClick={() => setGraphStack([g.id])}
                        >
                          {isSub ? '查看画布' : '进入画布'}
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                };

                return (
                  <>
                    {filteredCustomGraphs.length > 0 && (
                      <div className="space-y-3">
                        <div className="text-xs font-medium opacity-70">
                          自定义代理图 ({filteredCustomGraphs.length})
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4 items-start">
                          {filteredCustomGraphs.map(renderGraphCard)}
                        </div>
                      </div>
                    )}

                    {filteredSubGraphs.length > 0 && (
                      <div className="space-y-3">
                        <button
                          type="button"
                          onClick={() => setSubGraphsCollapsed((v) => !v)}
                          className="flex items-center gap-1.5 text-xs font-medium opacity-75 hover:opacity-100 cursor-pointer bg-transparent border-0 p-0"
                          style={{ color: token.colorText }}
                        >
                          {subGraphsCollapsed ? (
                            <ChevronRight className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronDown className="w-3.5 h-3.5" />
                          )}
                          <span>订阅同步代理图 ({filteredSubGraphs.length})</span>
                          <span className="text-[11px] opacity-60 font-normal">
                            （自动同步 url-test / load-balance / relay，已过滤 select 与 fallback）
                          </span>
                        </button>
                        {!subGraphsCollapsed && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-4 items-start">
                            {filteredSubGraphs.map(renderGraphCard)}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                );
              })()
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
        proxies={proxies}
        proxyGraphs={proxyGraphs}
        subscriptions={subscriptions}
        resolveTargetLabel={resolveTargetLabel}
        resolveTargetColor={resolveTargetColor}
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
              proxyId: req.proxyId || '',
            });
          } else {
            await onAddSub(req);
          }
          setSubModalOpen(false);
          setEditingSub(null);
        }}
      />

      <Modal
        open={newGraphOpen}
        title="新建代理图"
        okText="创建并进入画布"
        cancelText="取消"
        confirmLoading={creatingGraph}
        okButtonProps={{ disabled: !newGraphName.trim() }}
        onCancel={() => setNewGraphOpen(false)}
        onOk={handleCreateNewGraph}
        width={520}
        destroyOnHidden
      >
        <div className="space-y-4 mt-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="mb-1 opacity-75">代理图名称 *</div>
              <Input
                autoFocus
                value={newGraphName}
                onChange={(e) => setNewGraphName(e.target.value)}
                onPressEnter={handleCreateNewGraph}
                placeholder="例如：全球出口链 / 香港集群"
              />
            </div>
            <div>
              <div className="mb-1 opacity-75">备注说明</div>
              <Input
                value={newGraphRemark}
                onChange={(e) => setNewGraphRemark(e.target.value)}
                placeholder="可选"
              />
            </div>
          </div>
          <div>
            <div className="mb-1.5 opacity-75">画布类型 *</div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setNewGraphKind('load-balance')}
                style={{
                  borderColor: newGraphKind === 'load-balance' ? '#0891b2' : token.colorBorder,
                  backgroundColor: newGraphKind === 'load-balance' ? 'rgba(8,145,178,0.08)' : token.colorBgContainer,
                }}
                className="p-3 rounded-[8px] border text-left transition-all cursor-pointer"
              >
                <div className="flex items-center gap-1.5 font-medium" style={{ color: token.colorText }}>
                  <Scale className="w-4 h-4 text-[#0891b2]" />
                  负载均衡 (LB)
                </div>
                <div className="text-[11px] opacity-65 mt-1">
                  并联分支容灾与加权分发，自动接入本机与检测节点
                </div>
              </button>
              <button
                type="button"
                onClick={() => setNewGraphKind('chain')}
                style={{
                  borderColor: newGraphKind === 'chain' ? '#722ed1' : token.colorBorder,
                  backgroundColor: newGraphKind === 'chain' ? 'rgba(114,46,209,0.08)' : token.colorBgContainer,
                }}
                className="p-3 rounded-[8px] border text-left transition-all cursor-pointer"
              >
                <div className="flex items-center gap-1.5 font-medium" style={{ color: token.colorText }}>
                  <GitBranch className="w-4 h-4 text-[#722ed1]" />
                  链式代理 (Chain)
                </div>
                <div className="text-[11px] opacity-65 mt-1">
                  串联多跳中转，每跳可放单节点或引用其他代理图
                </div>
              </button>
            </div>
          </div>
        </div>
      </Modal>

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
