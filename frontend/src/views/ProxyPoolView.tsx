import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Button, Empty, Input, Popconfirm, Progress, Select, Switch, Tag, useApp, useThemeToken } from '../components/ui';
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
  Globe,
  Layers,
  Link2,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Scale,
  Search,
  Server,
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
  formatRelativeAgo,
  getLbStrategyLabel,
  isSupportedProtocol,
  latencyColorClass,
  latencyDotClass,
  latencyErrorLabel,
  parseLocalDateTimeSec,
  protocolColor,
} from '../utils/format';
import {
  countIncomingGraphRefs,
  describeGraphPreview,
  inspectGraphWiring,
  mapIncomingGraphReferrers,
} from '../utils/graph';
import { Modal } from '../components/ui';
const ProxyGraphWorkspace = lazy(() =>
  import('../components/ProxyGraphWorkspace').then((m) => ({
    default: m.ProxyGraphWorkspace,
  }))
);
import { ProxyModal } from './ProxyModal';
import { SubscriptionModal } from './SubscriptionModal';
import { SubscriptionPolicyDrawer } from './SubscriptionPolicyDrawer';
import { enNumericCollator, sortRows, useTableSort, zhCollator } from '../utils/sort';
import { useTelemetryStore } from '../stores';
import { useI18n } from '../i18n';

type NodeSortKey = 'name' | 'protocol' | 'server' | 'features' | 'latency';

type TestJob = { kind: 'all' } | { kind: 'group'; source: string } | { kind: 'node'; id: string };

interface ProxyNodeCardProps {
  node: ProxyNode;
  inJobScope: boolean;
  isTesting: boolean;
  onTestOne: (id: string) => void;
  onEdit: (node: ProxyNode) => void;
  onDelete: (node: ProxyNode) => void;
}

const ProxyNodeCard: React.FC<ProxyNodeCardProps> = React.memo(
  ({ node: p, inJobScope, isTesting, onTestOne, onEdit, onDelete }) => {
    const isNodePending = useTelemetryStore((s) =>
      inJobScope ? !s.completedTestIds[p.id] : false
    );
    const liveLatency = useTelemetryStore((s) => s.proxyLatencies[p.id]);
    const latency = liveLatency ? liveLatency.latency : p.latency;
    const lastError = liveLatency ? liveLatency.lastError : p.lastError;
    const { t } = useI18n();
    const supported = isSupportedProtocol(p.protocol);
    const errorText = latency < 0 ? (lastError || '').trim() : '';
    const hasCustomRemark = Boolean(p.remark && p.remark.trim() && p.remark.trim() !== 'Clash 订阅自动同步');

    const latencyEl = !supported ? (
      <span
        className="text-[12px] text-[var(--text-tertiary)] cursor-not-allowed whitespace-nowrap shrink-0"
        title={t('proxies.unsupportedTitle', { protocol: p.protocol })}
      >
        {t('proxies.unsupported')}
      </span>
    ) : (
      <button
        type="button"
        disabled={isTesting}
        onClick={() => onTestOne(p.id)}
        title={
          isNodePending
            ? t('proxies.testingHint')
            : isTesting
            ? t('proxies.testingLiveHint')
            : errorText
            ? undefined
            : t('proxies.clickRetest')
        }
        className={`inline-flex items-center gap-1.5 tabular-nums whitespace-nowrap shrink-0 bg-transparent border-0 p-0 leading-none ${
          isNodePending
            ? 'cursor-wait'
            : inJobScope
            ? 'opacity-80 cursor-wait'
            : isTesting
            ? 'opacity-60 cursor-wait'
            : 'cursor-pointer hover:opacity-80 transition-opacity'
        }`}
      >
        {isNodePending ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--muted-foreground)]" />
            <span className="text-[12px] font-medium text-[var(--muted-foreground)]">{t('common.testing')}</span>
          </>
        ) : latency > 0 ? (
          <>
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${latencyDotClass(latency)}`} />
            <span className={`text-[13px] font-mono font-semibold ${latencyColorClass(latency)}`}>
              {latency} ms
            </span>
          </>
        ) : latency < 0 ? (
          <>
            <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" />
            <span
              className={`text-[12px] font-medium text-rose-600 dark:text-rose-400 ${
                errorText ? 'underline decoration-dotted underline-offset-2' : ''
              }`}
            >
              {errorText ? latencyErrorLabel(errorText, t) : t('common.failed')}
            </span>
          </>
        ) : (
          <span className="text-[12px] font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
            {t('proxies.testLatency')}
          </span>
        )}
      </button>
    );

    return (
      <div
        className="proxy-node-card group rounded-[10px] border px-3.5 py-3 flex flex-col gap-2 min-w-0 transition-[border-color,background-color,box-shadow] bg-[var(--card)] border-zinc-200/90 shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:border-zinc-300 hover:shadow-sm dark:bg-zinc-900/85 dark:border-zinc-800/90 dark:shadow-none dark:hover:border-zinc-700 dark:hover:bg-zinc-800/75"
        title={p.remark ? `${p.name}\n${p.remark}` : p.name}
      >
        {/* Row 1: Name + Latency */}
        <div className="flex items-center justify-between gap-2.5 min-w-0">
          <span
            className="font-semibold text-[14px] truncate min-w-0 leading-snug text-[var(--foreground)]"
          >
            {p.name}
          </span>
          {!isNodePending && errorText ? (
            <span
              className="inline-flex shrink-0"
              title={`${errorText}\n${t('proxies.clickRetest')}`}
            >
              {latencyEl}
            </span>
          ) : (
            latencyEl
          )}
        </div>

        {/* Row 2: Host:Port (+ optional custom remark) */}
        <div
          className="font-mono text-[12px] truncate leading-snug text-[var(--muted-foreground)]"
          title={`${p.host}:${p.port}`}
        >
          {p.host}:{p.port}
        </div>
        {hasCustomRemark && (
          <div
            className="text-[12px] truncate leading-snug text-[var(--text-tertiary)]"
            title={p.remark}
          >
            {p.remark}
          </div>
        )}

        {/* Row 3: Protocol + Inline Features + Actions */}
        <div className="flex items-center justify-between gap-2 mt-auto pt-1 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0 text-[12px] text-[var(--muted-foreground)] overflow-hidden">
            <Tag color={protocolColor(p.protocol)} style={{ margin: 0 }}>
              {p.protocol}
            </Tag>
            {!supported && (
              <>
                <span className="opacity-35 select-none">·</span>
                <span className="text-amber-600 dark:text-amber-400 shrink-0">{t('proxies.unsupported')}</span>
              </>
            )}
            {p.udp && (
              <>
                <span className="opacity-35 select-none">·</span>
                <span className="shrink-0">UDP</span>
              </>
            )}
            {p.protocol === 'SSH' && (
              <>
                <span className="opacity-35 select-none">·</span>
                <span className="truncate">{p.authType || 'Key'}</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-0.5 shrink-0 opacity-55 group-hover:opacity-100 transition-opacity -mr-1">
            <button
              type="button"
              aria-label={t('common.edit')}
              title={t('common.edit')}
              onClick={() => onEdit(p)}
              className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--fill-secondary)] transition-colors"
            >
              <Edit3 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              aria-label={t('common.delete')}
              title={t('common.delete')}
              onClick={() => onDelete(p)}
              className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--muted-foreground)] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    );
  }
);

const VIRTUALIZE_NODE_THRESHOLD = 60;
const NODE_CARD_MIN_WIDTH = 264;
const NODE_CARD_GAP = 12;
const NODE_CARD_ESTIMATE_HEIGHT = 114;

interface VirtualizedNodeGridProps {
  items: ProxyNode[];
  scrollParentRef: React.RefObject<HTMLDivElement | null>;
  testJob: TestJob | null;
  isTesting: boolean;
  onTestOne: (id: string) => void;
  onEdit: (node: ProxyNode) => void;
  onDelete: (node: ProxyNode) => void;
}

const VirtualizedNodeGrid: React.FC<VirtualizedNodeGridProps> = React.memo(
  ({ items, scrollParentRef, testJob, isTesting, onTestOne, onEdit, onDelete }) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [colCount, setColCount] = useState(3);
    const [scrollMargin, setScrollMargin] = useState(0);

    useEffect(() => {
      const el = containerRef.current;
      const scrollEl = scrollParentRef.current;
      if (!el || items.length <= VIRTUALIZE_NODE_THRESHOLD) return;
      const updateMetrics = () => {
        const w = el.clientWidth;
        if (w > 0) {
          const next = Math.max(1, Math.floor((w + NODE_CARD_GAP) / (NODE_CARD_MIN_WIDTH + NODE_CARD_GAP)));
          setColCount((prev) => (prev === next ? prev : next));
        }
        if (scrollEl) {
          const top = el.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop;
          setScrollMargin((prev) => (Math.abs(prev - top) < 2 ? prev : Math.max(0, Math.round(top))));
        }
      };
      updateMetrics();
      if (typeof ResizeObserver === 'undefined') return;
      const ro = new ResizeObserver(updateMetrics);
      ro.observe(el);
      if (scrollEl) ro.observe(scrollEl);
      return () => ro.disconnect();
    }, [items.length, scrollParentRef]);

    const rowCount = Math.ceil(items.length / colCount);
    const rowVirtualizer = useVirtualizer({
      count: items.length > VIRTUALIZE_NODE_THRESHOLD ? rowCount : 0,
      getScrollElement: () => scrollParentRef.current,
      estimateSize: () => NODE_CARD_ESTIMATE_HEIGHT + NODE_CARD_GAP,
      overscan: 3,
      scrollMargin,
    });

    if (items.length <= VIRTUALIZE_NODE_THRESHOLD) {
      return (
        <div
          ref={containerRef}
          className="grid gap-3"
          style={{
            gridTemplateColumns: 'repeat(auto-fill, minmax(264px, 1fr))',
          }}
        >
          {items.map((p) => {
            const inJobScope =
              testJob?.kind === 'all' ||
              (testJob?.kind === 'group' && p.source === testJob.source) ||
              (testJob?.kind === 'node' && testJob.id === p.id);
            return (
              <ProxyNodeCard
                key={p.id}
                node={p}
                inJobScope={inJobScope}
                isTesting={isTesting}
                onTestOne={onTestOne}
                onEdit={onEdit}
                onDelete={onDelete}
              />
            );
          })}
        </div>
      );
    }

    const virtualRows = rowVirtualizer.getVirtualItems();
    return (
      <div
        ref={containerRef}
        style={{
          height: rowVirtualizer.getTotalSize(),
          position: 'relative',
          width: '100%',
        }}
      >
        {virtualRows.map((vRow) => {
          const start = vRow.index * colCount;
          const slice = items.slice(start, start + colCount);
          return (
            <div
              key={vRow.key}
              data-index={vRow.index}
              ref={rowVirtualizer.measureElement}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                transform: `translateY(${vRow.start - scrollMargin}px)`,
                paddingBottom: NODE_CARD_GAP,
                display: 'grid',
                gap: NODE_CARD_GAP,
                gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))`,
              }}
            >
              {slice.map((p) => {
                const inJobScope =
                  testJob?.kind === 'all' ||
                  (testJob?.kind === 'group' && p.source === testJob.source) ||
                  (testJob?.kind === 'node' && testJob.id === p.id);
                return (
                  <ProxyNodeCard
                    key={p.id}
                    node={p}
                    inJobScope={inJobScope}
                    isTesting={isTesting}
                    onTestOne={onTestOne}
                    onEdit={onEdit}
                    onDelete={onDelete}
                  />
                );
              })}
            </div>
          );
        })}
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
  probingGraphIds?: Record<string, boolean>;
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

const secondTickListeners = new Set<() => void>();
let sharedSecondTimer: number | null = null;
let sharedNowSec = Math.floor(Date.now() / 1000);

function subscribeSharedSecondTick(listener: () => void): () => void {
  secondTickListeners.add(listener);
  if (sharedSecondTimer === null) {
    sharedNowSec = Math.floor(Date.now() / 1000);
    sharedSecondTimer = window.setInterval(() => {
      sharedNowSec = Math.floor(Date.now() / 1000);
      secondTickListeners.forEach((cb) => cb());
    }, 1000);
  }
  return () => {
    secondTickListeners.delete(listener);
    if (secondTickListeners.size === 0 && sharedSecondTimer !== null) {
      window.clearInterval(sharedSecondTimer);
      sharedSecondTimer = null;
    }
  };
}

interface GroupElapsedLabelProps {
  lastTestedAt: number;
}

const GroupElapsedLabel: React.FC<GroupElapsedLabelProps> = React.memo(({ lastTestedAt }) => {
  const { t } = useI18n();
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    if (lastTestedAt <= 0) return;
    const current = Math.floor(Date.now() / 1000);
    setNowSec(current);
    // Tick every second only during the first minute; older timestamps refresh every 30s.
    if (current - lastTestedAt < 60) {
      return subscribeSharedSecondTick(() => {
        setNowSec(sharedNowSec);
      });
    }
    const timer = window.setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 30000);
    return () => window.clearInterval(timer);
  }, [lastTestedAt, nowSec - lastTestedAt >= 60]);

  if (lastTestedAt <= 0) return <>{t('common.notTested')}</>;
  const diff = Math.max(0, nowSec - lastTestedAt);
  if (diff < 3600) return <>{t('proxies.lastTestedSeconds', { n: diff })}</>;
  if (diff < 86400) return <>{t('proxies.lastTestedMinutes', { n: Math.floor(diff / 60) })}</>;
  return <>{t('proxies.lastTestedHours', { n: Math.floor(diff / 3600) })}</>;
});

export const ProxyPoolView: React.FC<ProxyPoolViewProps> = React.memo(({
  activeTab,
  onTabChange,
  graphResetSeq = 0,
  proxies,
  subscriptions,
  proxyGraphs,
  graphRuntimeStates,
  probingGraphIds,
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
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState('ALL');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [subSearch, setSubSearch] = useState('');
  const [subFilter, setSubFilter] = useState<'all' | 'auto' | 'manual' | 'policy' | 'error'>('all');
  const [subSort, setSubSort] = useState<'name' | 'nodes' | 'traffic' | 'updated'>('name');
  const [graphFilter, setGraphFilter] = useState<'all' | 'custom' | 'sub-source' | 'root' | 'sub' | 'lb' | 'chain'>('all');
  const [graphSearch, setGraphSearch] = useState('');
  const [onlyReadyGraphs, setOnlyReadyGraphs] = useState(false);
  const [subGraphsCollapsed, setSubGraphsCollapsed] = useState(false);
  const [graphStack, setGraphStack] = useState<string[]>([]);
  const [newGraphOpen, setNewGraphOpen] = useState(false);
  const nodeScrollRef = useRef<HTMLDivElement | null>(null);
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
      // Default groups expanded so the node grid stays populated and scannable.
      return false;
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
  const testingAll = testJob?.kind === 'all';
  const isTesting = testJob !== null;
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
  const incomingGraphReferrers = useMemo(() => mapIncomingGraphReferrers(proxyGraphs), [proxyGraphs]);
  const graphNameMap = useMemo(
    () => new Map(proxyGraphs.map((g) => [g.id, g.name])),
    [proxyGraphs]
  );
  const [highlightedGraphIds, setHighlightedGraphIds] = useState<Record<string, boolean>>({});
  const highlightTimerRef = useRef<number | null>(null);
  const graphCardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const handleHighlightReferrers = useCallback(
    (targetGraphId: string) => {
      const refIds = incomingGraphReferrers[targetGraphId];
      if (!refIds || refIds.length === 0) return;
      const next: Record<string, boolean> = {};
      for (const id of refIds) {
        next[id] = true;
      }
      setHighlightedGraphIds(next);
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      highlightTimerRef.current = window.setTimeout(() => {
        highlightTimerRef.current = null;
        setHighlightedGraphIds({});
      }, 2500);
      const firstEl = graphCardRefs.current[refIds[0]];
      if (firstEl) {
        firstEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    },
    [incomingGraphReferrers]
  );

  const subStats = useMemo(() => {
    let autoCount = 0;
    let manualCount = 0;
    let policyCount = 0;
    let errorCount = 0;
    let totalNodes = 0;
    let totalGroups = 0;
    let totalRules = 0;
    let usedGb = 0;
    let totalGb = 0;

    subscriptions.forEach((s) => {
      if (s.autoUpdate) autoCount += 1;
      else manualCount += 1;
      if ((s.proxyGroups?.length || 0) > 0 || (s.rules?.length || 0) > 0) policyCount += 1;
      if (syncErrors[s.id]) errorCount += 1;
      totalNodes += s.nodeCount || 0;
      totalGroups += s.proxyGroups?.length || 0;
      totalRules += s.rules?.length || 0;
      if (s.totalGb > 0) {
        usedGb += s.usedGb || 0;
        totalGb += s.totalGb;
      }
    });

    return {
      total: subscriptions.length,
      autoCount,
      manualCount,
      policyCount,
      errorCount,
      totalNodes,
      totalGroups,
      totalRules,
      usedGb,
      totalGb,
    };
  }, [subscriptions, syncErrors]);

  useEffect(() => {
    if (subFilter === 'error' && subStats.errorCount === 0) {
      setSubFilter('all');
    }
  }, [subFilter, subStats.errorCount]);

  const filteredSubscriptions = useMemo(() => {
    const q = subSearch.trim().toLowerCase();
    const list = subscriptions.filter((s) => {
      if (subFilter === 'auto' && !s.autoUpdate) return false;
      if (subFilter === 'manual' && s.autoUpdate) return false;
      if (subFilter === 'policy' && !((s.proxyGroups?.length || 0) > 0 || (s.rules?.length || 0) > 0)) {
        return false;
      }
      if (subFilter === 'error' && !syncErrors[s.id]) return false;
      if (!q) return true;
      return s.name.toLowerCase().includes(q) || s.url.toLowerCase().includes(q);
    });

    return [...list].sort((a, b) => {
      if (subSort === 'nodes') {
        return (b.nodeCount || 0) - (a.nodeCount || 0) || zhCollator.compare(a.name, b.name);
      }
      if (subSort === 'traffic') {
        const ratioA = a.totalGb > 0 ? a.usedGb / a.totalGb : -1;
        const ratioB = b.totalGb > 0 ? b.usedGb / b.totalGb : -1;
        return ratioB - ratioA || zhCollator.compare(a.name, b.name);
      }
      if (subSort === 'updated') {
        return (
          parseLocalDateTimeSec(b.lastUpdated) - parseLocalDateTimeSec(a.lastUpdated) ||
          zhCollator.compare(a.name, b.name)
        );
      }
      return zhCollator.compare(a.name, b.name);
    });
  }, [subscriptions, subFilter, subSearch, subSort, syncErrors]);

  const graphStats = useMemo(() => {
    let customCount = 0;
    let subCount = 0;
    let rootCount = 0;
    let referencedCount = 0;
    let lbCount = 0;
    let chainCount = 0;
    let readyCount = 0;

    proxyGraphs.forEach((g) => {
      if (g.subscriptionId) subCount += 1;
      else customCount += 1;
      if ((incomingGraphRefCounts[g.id] || 0) > 0) referencedCount += 1;
      else rootCount += 1;
      if (g.kind === 'chain') chainCount += 1;
      else lbCount += 1;
      const st = graphRuntimeStates[g.id];
      const ready = st ? st.ready : inspectGraphWiring(g).ready;
      if (ready) readyCount += 1;
    });

    return {
      total: proxyGraphs.length,
      customCount,
      subCount,
      rootCount,
      referencedCount,
      lbCount,
      chainCount,
      readyCount,
      draftCount: proxyGraphs.length - readyCount,
    };
  }, [proxyGraphs, incomingGraphRefCounts, graphRuntimeStates]);

  const filteredProxyGraphs = useMemo(() => {
    const q = graphSearch.trim().toLowerCase();
    return proxyGraphs.filter((g) => {
      if (graphFilter === 'custom' && g.subscriptionId) return false;
      if (graphFilter === 'sub-source' && !g.subscriptionId) return false;
      if (graphFilter === 'root' && (incomingGraphRefCounts[g.id] || 0) > 0) return false;
      if (graphFilter === 'sub' && !(incomingGraphRefCounts[g.id] > 0)) return false;
      if (graphFilter === 'lb' && g.kind === 'chain') return false;
      if (graphFilter === 'chain' && g.kind !== 'chain') return false;
      if (onlyReadyGraphs) {
        const st = graphRuntimeStates[g.id];
        const ready = st ? st.ready : inspectGraphWiring(g).ready;
        if (!ready) return false;
      }
      if (!q) return true;
      return (
        g.name.toLowerCase().includes(q) ||
        (g.remark || '').toLowerCase().includes(q) ||
        (g.source || '').toLowerCase().includes(q)
      );
    });
  }, [proxyGraphs, graphFilter, graphSearch, onlyReadyGraphs, incomingGraphRefCounts, graphRuntimeStates]);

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
        name: g.subscriptionId ? `${g.name} ${t('proxies.customCopySuffix')}` : `${g.name} ${t('proxies.copySuffix')}`,
        source: '',
        subscriptionId: '',
        remark: g.subscriptionId ? '' : g.remark,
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
        message.success(t('proxies.graphTestOk', { name: g.name, latency: res.latency }));
      } else {
        message.warning(res.error ? t('proxies.graphTestFail', { name: g.name, error: res.error }) : t('proxies.graphTestTimeout', { name: g.name }));
      }
    } catch (err) {
      message.error(t('app.latencyFailedDetail', { error: String(err) }));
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
          title: t('proxies.graphDeleteBlockedTitle', { name: g.name }),
          content: (
            <div className="space-y-2 text-xs mt-1">
              <div>{t('proxies.graphDeleteBlockedDesc')}</div>
              {refs.graphNames.length > 0 && (
                <div>
                  <span className="font-medium">{t('proxies.graphDeleteRefGraphs')}</span>
                  {refs.graphNames.join(', ')}
                </div>
              )}
              {refs.ruleNames.length > 0 && (
                <div>
                  <span className="font-medium">{t('proxies.graphDeleteRefRules')}</span>
                  {refs.ruleNames.join(', ')}
                </div>
              )}
              {refs.subscriptionNames.length > 0 && (
                <div>
                  <span className="font-medium">{t('proxies.graphDeleteRefSubs')}</span>
                  {refs.subscriptionNames.join(', ')}
                </div>
              )}
              {refs.usedByDns && <div className="font-medium">{t('proxies.graphDeleteRefDns')}</div>}
            </div>
          ),
          okText: t('common.gotIt'),
          cancelText: t('common.close'),
        });
        return;
      }
      modal.confirm({
        title: t('proxies.graphDeleteConfirmTitle', { name: g.name }),
        content: t('proxies.graphDeleteConfirmDesc'),
        okText: t('common.delete'),
        okButtonProps: { danger: true },
        cancelText: t('common.cancel'),
        onOk: () => onDeleteGraph(g),
      });
    } catch (err) {
      message.error(t('proxies.checkRefsFailed', { error: String(err) }));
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

  useEffect(() => {
    if (sourceFilter !== 'ALL' && !sourceOptions.some((o) => o.name === sourceFilter)) {
      setSourceFilter('ALL');
    }
  }, [sourceFilter, sourceOptions]);

  const { sourceStats, allNodeStats } = useMemo(() => {
    const bySource = new Map<
      string,
      { total: number; available: number; tested: number; bestLatency: number | null }
    >();
    let allAvailable = 0;
    let allTested = 0;
    let allBest: number | null = null;

    proxies.forEach((p) => {
      let bucket = bySource.get(p.source);
      if (!bucket) {
        bucket = { total: 0, available: 0, tested: 0, bestLatency: null };
        bySource.set(p.source, bucket);
      }
      bucket.total += 1;
      if (isSupportedProtocol(p.protocol)) {
        if (p.latency !== 0) {
          bucket.tested += 1;
          allTested += 1;
        }
        if (p.latency > 0) {
          bucket.available += 1;
          allAvailable += 1;
          if (bucket.bestLatency === null || p.latency < bucket.bestLatency) {
            bucket.bestLatency = p.latency;
          }
          if (allBest === null || p.latency < allBest) {
            allBest = p.latency;
          }
        }
      }
    });

    const stats = sourceOptions.map((o) => {
      const bucket = bySource.get(o.name) || {
        total: 0,
        available: 0,
        tested: 0,
        bestLatency: null,
      };
      const lastUpdated = subscriptionByName.get(o.name)?.lastUpdated;
      return {
        name: o.name,
        total: bucket.total,
        available: bucket.available,
        tested: bucket.tested,
        bestLatency: bucket.bestLatency,
        lastUpdated,
        lastUpdatedSec: parseLocalDateTimeSec(lastUpdated),
        isManual: o.name === '手动添加',
      };
    });

    return {
      sourceStats: stats,
      allNodeStats: {
        total: proxies.length,
        available: allAvailable,
        tested: allTested,
        bestLatency: allBest,
      },
    };
  }, [proxies, sourceOptions, subscriptionByName]);

  const sourceStatByName = useMemo(() => {
    const map = new Map<string, (typeof sourceStats)[number]>();
    sourceStats.forEach((s) => map.set(s.name, s));
    return map;
  }, [sourceStats]);

  const activeSourceStat = sourceFilter !== 'ALL' ? sourceStatByName.get(sourceFilter) || null : null;

  const groupedProxies = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = proxies.filter((p) => {
      const okSrc = sourceFilter === 'ALL' || p.source === sourceFilter;
      const okAvail = !onlyAvailable || (isSupportedProtocol(p.protocol) && p.latency > 0);
      const okQ =
        !q ||
        p.name.toLowerCase().includes(q) ||
        p.host.toLowerCase().includes(q) ||
        p.protocol.toLowerCase().includes(q) ||
        p.source.toLowerCase().includes(q);
      return okSrc && okAvail && okQ;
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
  }, [proxies, subscriptions, search, sourceFilter, onlyAvailable]);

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

  const visibleNodeCount = useMemo(
    () => sortedGroupedProxies.reduce((acc, g) => acc + g.items.length, 0),
    [sortedGroupedProxies]
  );

  const runTestJob = useCallback(async (job: TestJob, action: () => Promise<void>) => {
    if (testJobRef.current) return;
    testJobRef.current = job;
    useTelemetryStore.getState().beginTestJobTracking();
    setTestJob(job);
    try {
      await action();
    } finally {
      testJobRef.current = null;
      setTestJob(null);
      useTelemetryStore.getState().endTestJobTracking();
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
        title: t('proxies.deleteNodeTitle', { name: p.name }),
        okText: t('common.delete'),
        okButtonProps: { danger: true },
        cancelText: t('common.cancel'),
        onOk: () => onDeleteProxy(p.id, p.name),
      });
    },
    [modal, onDeleteProxy, t]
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
          title: t('proxies.subsTitle'),
          subtitle: t('proxies.subsSubtitle'),
        }
      : activeTab === 'nodes'
        ? {
            title: t('proxies.nodesTitle'),
            subtitle: t('proxies.nodesSubtitle'),
          }
        : {
            title: t('proxies.groupsTitle'),
            subtitle: t('proxies.groupsSubtitle'),
          };

  const isCanvasOpen = Boolean(activeTab === 'groups' && activeWorkspaceGraph);

  return (
    <div className="flex flex-col gap-4 h-full min-h-0 w-full">
      {!isWorkspaceOpen && (
        <div className="shrink-0 flex items-center justify-between gap-4 flex-wrap">
          <div className="min-w-0">
            <h1 className="text-[20px] font-semibold tracking-[-0.015em] m-0" style={{ color: token.colorText }}>
              {pageHeader.title}
            </h1>
            <p className="text-[13px] mt-0.5 mb-0" style={{ color: token.colorTextSecondary }}>
              {pageHeader.subtitle}
            </p>
          </div>
          {activeTab === 'subs' && (
            <div className="flex items-center gap-2 shrink-0">
              <Button
                icon={<RefreshCw className="w-3.5 h-3.5" />}
                loading={syncingAllSubs}
                disabled={subscriptions.length === 0 || syncingAllSubs}
                onClick={handleSyncAll}
              >
                {t('proxies.updateAll')}
              </Button>
              <Button
                type="primary"
                icon={<Link2 className="w-3.5 h-3.5" />}
                onClick={() => {
                  setEditingSub(null);
                  setSubModalOpen(true);
                }}
              >
                {t('proxies.importSub')}
              </Button>
            </div>
          )}
          {activeTab === 'nodes' && (
            <div className="flex items-center gap-2 shrink-0">
              <Button
                icon={<Zap className="w-3.5 h-3.5" />}
                loading={testingAll}
                disabled={isTesting || proxies.length === 0}
                onClick={handleTestAll}
              >
                {testingAll ? t('common.testingDots') : t('proxies.testAll')}
              </Button>
              <Button
                type="primary"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => {
                  setEditingProxy(null);
                  setProxyModalOpen(true);
                }}
              >
                {t('proxies.addManual')}
              </Button>
            </div>
          )}
          {activeTab === 'groups' && (
            <div className="flex items-center gap-2 shrink-0">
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
                {t('proxies.newGraph')}
              </Button>
            </div>
          )}
        </div>
      )}

      <div
        className={
          isCanvasOpen
            ? 'flex-1 min-h-0 flex flex-col rounded-[8px] border overflow-hidden'
            : 'flex-1 min-h-0 flex flex-col overflow-hidden'
        }
        style={
          isCanvasOpen
            ? { backgroundColor: token.colorBgContainer, borderColor: token.colorBorderSecondary }
            : undefined
        }
      >
        {/* Tab 1: Proxy Nodes (Master-Detail Split View) */}
        {activeTab === 'nodes' && (
          <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-4 overflow-hidden">
            {/* Left Source Sidebar */}
            <aside className="w-full md:w-[252px] xl:w-[276px] shrink-0 flex flex-col rounded-[12px] border border-zinc-200/90 dark:border-zinc-800 bg-[var(--card)] dark:bg-zinc-900/80 overflow-hidden max-h-[240px] md:self-start md:max-h-full">
              <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
                {/* All Nodes Item */}
                {(() => {
                  const isActive = sourceFilter === 'ALL';
                  const pct =
                    allNodeStats.total > 0
                      ? Math.round((allNodeStats.available / allNodeStats.total) * 100)
                      : 0;
                  return (
                    <button
                      type="button"
                      onClick={() => setSourceFilter('ALL')}
                      className={`relative w-full text-left rounded-[8px] px-3 py-2.5 flex flex-col gap-1.5 border-0 cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-zinc-100 dark:bg-zinc-800/90'
                          : 'bg-transparent hover:bg-zinc-100/60 dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      {isActive && (
                        <span className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-[var(--primary)]" />
                      )}
                      <div className="flex items-center gap-2 min-w-0">
                        <Layers
                          className={`w-4 h-4 shrink-0 ${
                            isActive ? 'text-[var(--primary)]' : 'text-[var(--muted-foreground)]'
                          }`}
                        />
                        <span className="text-[13.5px] font-semibold truncate flex-1 text-[var(--foreground)]">
                          {t('proxies.allNodes')}
                        </span>
                        <span className="text-[12px] font-mono tabular-nums text-[var(--muted-foreground)] shrink-0">
                          {allNodeStats.total}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[12px] tabular-nums pl-6 text-[var(--muted-foreground)] truncate">
                        {allNodeStats.tested > 0 ? (
                          <span
                            className={
                              allNodeStats.available > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }
                          >
                            {t('proxies.availableCount', { n: allNodeStats.available })}
                          </span>
                        ) : (
                          <span>{t('common.untested')}</span>
                        )}
                        {allNodeStats.bestLatency !== null && (
                          <>
                            <span className="opacity-35 select-none">·</span>
                            <span className="font-mono">{t('proxies.fastest', { ms: allNodeStats.bestLatency })}</span>
                          </>
                        )}
                      </div>
                      <div className="pl-6">
                        <div className="h-[3px] w-full rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden">
                          {allNodeStats.tested > 0 && (
                            <div
                              className={`h-full rounded-full transition-all ${
                                allNodeStats.available > 0 ? 'bg-emerald-500' : 'bg-rose-500/70'
                              }`}
                              style={{ width: `${Math.min(100, pct)}%` }}
                            />
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })()}

                <div className="flex items-center justify-between px-2.5 pt-2.5 pb-1 text-[11px] font-medium text-[var(--text-tertiary)]">
                  <span>{t('proxies.sourceGroups')}</span>
                  <span className="tabular-nums">{sourceStats.length}</span>
                </div>

                {sourceStats.map((item) => {
                  const isActive = sourceFilter === item.name;
                  const groupTesting =
                    testingAll || (testJob?.kind === 'group' && testJob.source === item.name);
                  const pct =
                    item.total > 0 ? Math.round((item.available / item.total) * 100) : 0;
                  return (
                    <div
                      key={item.name}
                      role="button"
                      tabIndex={0}
                      onClick={() => setSourceFilter(item.name)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSourceFilter(item.name);
                        }
                      }}
                      className={`group/src relative w-full text-left rounded-[8px] px-3 py-2.5 flex flex-col gap-1.5 cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-zinc-100 dark:bg-zinc-800/90'
                          : 'hover:bg-zinc-100/60 dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      {isActive && (
                        <span className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-[var(--primary)]" />
                      )}
                      <div className="flex items-center gap-2 min-w-0">
                        {item.isManual ? (
                          <Server
                            className={`w-4 h-4 shrink-0 ${
                              isActive ? 'text-[var(--primary)]' : 'text-[var(--muted-foreground)]'
                            }`}
                          />
                        ) : (
                          <Globe
                            className={`w-4 h-4 shrink-0 ${
                              isActive ? 'text-[var(--primary)]' : 'text-[var(--muted-foreground)]'
                            }`}
                          />
                        )}
                        <span
                          className={`text-[13.5px] truncate flex-1 ${
                            isActive
                              ? 'font-semibold text-[var(--foreground)]'
                              : 'font-medium text-[var(--foreground)]/90'
                          }`}
                          title={item.isManual ? t('proxies.sourceManual') : item.name}
                        >
                          {item.isManual ? t('proxies.sourceManual') : item.name}
                        </span>
                        <span className="text-[12px] font-mono tabular-nums text-[var(--muted-foreground)] shrink-0 group-hover/src:hidden">
                          {item.total}
                        </span>
                        <button
                          type="button"
                          title={t('proxies.testGroup')}
                          aria-label={t('proxies.testGroupAria', { name: item.isManual ? t('proxies.sourceManual') : item.name })}
                          disabled={isTesting}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleTestGroup(item.name);
                          }}
                          className="hidden group-hover/src:inline-flex items-center justify-center w-5 h-5 rounded-[4px] bg-transparent border-0 cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--primary)] hover:bg-[var(--info-bg)] disabled:opacity-40 disabled:pointer-events-none shrink-0"
                        >
                          {groupTesting ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Zap className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      <div className="flex items-center gap-1.5 text-[12px] tabular-nums pl-6 text-[var(--muted-foreground)] truncate">
                        {item.tested > 0 ? (
                          <span
                            className={
                              item.available > 0
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }
                          >
                            {t('proxies.availableCount', { n: item.available })}
                          </span>
                        ) : (
                          <span>{t('common.untested')}</span>
                        )}
                        {item.lastUpdatedSec > 0 && (
                          <>
                            <span className="opacity-35 select-none">·</span>
                            <span className="truncate" title={t('proxies.lastUpdated', { time: item.lastUpdated || '' })}>
                              {formatRelativeAgo(item.lastUpdatedSec, nowSec, t)}
                            </span>
                          </>
                        )}
                      </div>
                      <div className="pl-6">
                        <div className="h-[3px] w-full rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden">
                          {item.tested > 0 && (
                            <div
                              className={`h-full rounded-full transition-all ${
                                item.available > 0 ? 'bg-emerald-500' : 'bg-rose-500/70'
                              }`}
                              style={{ width: `${Math.min(100, pct)}%` }}
                            />
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </aside>

            {/* Right Node Content Pane */}
            <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3 overflow-hidden">
              {/* Toolbar Row */}
              <div className="shrink-0 flex items-center justify-between gap-2.5 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap flex-1 min-w-0">
                  <Input
                    prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t('proxies.searchNodes')}
                    allowClear
                    style={{ width: 240 }}
                  />
                  <button
                    type="button"
                    aria-pressed={onlyAvailable}
                    onClick={() => setOnlyAvailable((v) => !v)}
                    className={`h-[32px] px-2.5 rounded-md border text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0 ${
                      onlyAvailable
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                        : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--fill-secondary)]'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        onlyAvailable ? 'bg-emerald-500' : 'bg-zinc-400 dark:bg-zinc-500'
                      }`}
                    />
                    {t('proxies.onlyAvailable')}
                  </button>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="inline-flex items-center gap-1 shrink-0">
                    <Select
                      value={nodeSort.key}
                      onChange={(val) => onNodeSort(val as NodeSortKey)}
                      className="w-[104px]"
                      options={[
                        { value: 'name', label: t('common.sortByName') },
                        { value: 'latency', label: t('common.sortByLatency') },
                        { value: 'protocol', label: t('common.sortByProtocol') },
                        { value: 'server', label: t('common.sortByServer') },
                      ]}
                    />
                    <Button
                      title={
                        nodeSort.dir === 'asc'
                          ? t('common.sortAscHint')
                          : t('common.sortDescHint')
                      }
                      icon={
                        nodeSort.dir === 'asc' ? (
                          <ArrowUp className="w-3.5 h-3.5" />
                        ) : (
                          <ArrowDown className="w-3.5 h-3.5" />
                        )
                      }
                      aria-label={t('common.toggleSortDir')}
                      onClick={() => onNodeSort(nodeSort.key)}
                    />
                  </div>
                  <span className="text-[12.5px] text-[var(--muted-foreground)] tabular-nums whitespace-nowrap pl-1">
                    {activeSourceStat
                      ? `${visibleNodeCount} / ${activeSourceStat.total}`
                      : t('common.showCount', { n: visibleNodeCount })}
                  </span>
                </div>
              </div>

              {/* Active Single-Source Header Bar */}
              {activeSourceStat && (
                <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 rounded-[10px] border border-zinc-200/90 dark:border-zinc-800 bg-[var(--card)] dark:bg-zinc-900/75">
                  <div className="min-w-0">
                    <div className="text-[15px] font-semibold text-[var(--foreground)] truncate">
                      {activeSourceStat.isManual ? t('proxies.sourceManual') : activeSourceStat.name}
                    </div>
                    <div className="text-[12.5px] text-[var(--muted-foreground)] tabular-nums flex items-center gap-2 flex-wrap mt-0.5">
                      <span
                        className={
                          activeSourceStat.tested > 0
                            ? activeSourceStat.available > 0
                              ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                              : 'text-rose-600 dark:text-rose-400 font-medium'
                            : undefined
                        }
                      >
                        {t('proxies.availableOf', { available: activeSourceStat.available, total: activeSourceStat.total })}
                      </span>
                      {activeSourceStat.bestLatency !== null && (
                        <>
                          <span className="opacity-35 select-none">·</span>
                          <span className="font-mono">{t('proxies.fastest', { ms: activeSourceStat.bestLatency })}</span>
                        </>
                      )}
                      {activeSourceStat.lastUpdatedSec > 0 && (
                        <>
                          <span className="opacity-35 select-none">·</span>
                          <span
                            className="inline-flex items-center gap-1"
                            title={t('proxies.lastUpdated', { time: activeSourceStat.lastUpdated || '' })}
                          >
                            <Clock className="w-3.5 h-3.5 opacity-70" />
                            {t('proxies.updatedAgo', { time: formatRelativeAgo(activeSourceStat.lastUpdatedSec, nowSec, t) })}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <Button
                    size="small"
                    icon={<Zap className="w-3.5 h-3.5" />}
                    loading={
                      testingAll ||
                      (testJob?.kind === 'group' && testJob.source === activeSourceStat.name)
                    }
                    disabled={isTesting}
                    onClick={() => handleTestGroup(activeSourceStat.name)}
                    className="shrink-0"
                  >
                    {t('proxies.testGroup')}
                  </Button>
                </div>
              )}

              {/* Scrollable Node Grid Area */}
              <div ref={nodeScrollRef} className="flex-1 min-h-0 overflow-y-auto pr-1 pb-2">
                {sortedGroupedProxies.length === 0 ? (
                  <Empty
                    description={
                      onlyAvailable && !search.trim()
                        ? t('proxies.emptyOnlyAvailable')
                        : search.trim() || onlyAvailable || sourceFilter !== 'ALL'
                        ? t('proxies.emptyFilteredNodes')
                        : t('proxies.emptyNoNodes')
                    }
                    className="py-16"
                  />
                ) : sourceFilter !== 'ALL' ? (
                  <VirtualizedNodeGrid
                    items={sortedGroupedProxies.flatMap((group) => group.items)}
                    scrollParentRef={nodeScrollRef}
                    testJob={testJob}
                    isTesting={isTesting}
                    onTestOne={handleTestOne}
                    onEdit={handleEditProxyCard}
                    onDelete={handleDeleteProxyCard}
                  />
                ) : (
                  <div className="space-y-5">
                    {sortedGroupedProxies.map((group) => {
                      const stat = sourceStatByName.get(group.source);
                      const availableCount = stat?.available ?? 0;
                      const testedCount = stat?.tested ?? 0;
                      const bestLatency = stat?.bestLatency ?? null;
                      const lastUpdated = stat?.lastUpdated;
                      const lastUpdatedSec = stat?.lastUpdatedSec ?? 0;
                      const isCollapsed = isGroupCollapsed(group.source);
                      const groupTesting =
                        testingAll ||
                        (testJob?.kind === 'group' && testJob.source === group.source);

                      return (
                        <section key={group.source} className="space-y-2.5">
                          <div
                            className="flex items-center justify-between gap-3 py-1 cursor-pointer select-none"
                            onClick={() =>
                              setCollapsed((prev) => ({
                                ...prev,
                                [group.source]: !isCollapsed,
                              }))
                            }
                            role="button"
                            tabIndex={0}
                            aria-expanded={!isCollapsed}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setCollapsed((prev) => ({
                                  ...prev,
                                  [group.source]: !isCollapsed,
                                }));
                              }
                            }}
                          >
                            <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
                              {isCollapsed ? (
                                <ChevronRight className="w-4 h-4 text-[var(--muted-foreground)] shrink-0" />
                              ) : (
                                <ChevronDown className="w-4 h-4 text-[var(--muted-foreground)] shrink-0" />
                              )}
                              <span
                                className="font-semibold text-[15px] text-[var(--foreground)] truncate"
                                title={group.source === '手动添加' ? t('proxies.sourceManual') : group.source}
                              >
                                {group.source === '手动添加' ? t('proxies.sourceManual') : group.source}
                              </span>
                              <div className="inline-flex items-center gap-1.5 text-[12.5px] text-[var(--muted-foreground)] tabular-nums">
                                <span>{t('proxies.nodeCount', { n: group.items.length })}</span>
                                <span className="opacity-35 select-none">·</span>
                                {testedCount > 0 ? (
                                  <span
                                    className={
                                      availableCount > 0
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-rose-600 dark:text-rose-400'
                                    }
                                  >
                                    {t('proxies.availableCount', { n: availableCount })}
                                  </span>
                                ) : (
                                  <span>{t('common.untested')}</span>
                                )}
                                {bestLatency !== null && (
                                  <>
                                    <span className="opacity-35 select-none">·</span>
                                    <span className="font-mono">{t('proxies.fastest', { ms: bestLatency })}</span>
                                  </>
                                )}
                                {lastUpdatedSec > 0 && (
                                  <>
                                    <span className="opacity-35 select-none">·</span>
                                    <span
                                      className="inline-flex items-center gap-1 whitespace-nowrap"
                                      title={t('proxies.lastUpdated', { time: lastUpdated || '' })}
                                    >
                                      <Clock className="w-3.5 h-3.5 opacity-70" />
                                      {formatRelativeAgo(lastUpdatedSec, nowSec, t)}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                            <div className="shrink-0" onClick={(e) => e.stopPropagation()}>
                              <Button
                                type="text"
                                size="small"
                                icon={<Zap className="w-3.5 h-3.5" />}
                                loading={groupTesting}
                                disabled={isTesting}
                                onClick={() => handleTestGroup(group.source)}
                              >
                                {groupTesting ? t('common.testingDots') : t('proxies.testGroup')}
                              </Button>
                            </div>
                          </div>

                          {!isCollapsed && (
                            <VirtualizedNodeGrid
                              items={group.items}
                              scrollParentRef={nodeScrollRef}
                              testJob={testJob}
                              isTesting={isTesting}
                              onTestOne={handleTestOne}
                              onEdit={handleEditProxyCard}
                              onDelete={handleDeleteProxyCard}
                            />
                          )}
                        </section>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: Clash Subscriptions (Master-Detail Split View) */}
        {activeTab === 'subs' && (
          <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-4 overflow-hidden">
            {/* Left Filter & Summary Sidebar */}
            <aside className="w-full md:w-[252px] xl:w-[276px] shrink-0 flex flex-col rounded-[12px] border border-zinc-200/90 dark:border-zinc-800 bg-[var(--card)] dark:bg-zinc-900/80 overflow-hidden max-h-[240px] md:self-start md:max-h-full">
              <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
                {(() => {
                  const isActive = subFilter === 'all';
                  const hasTraffic = subStats.totalGb > 0;
                  const pct = hasTraffic
                    ? Math.min(100, Math.round((subStats.usedGb / subStats.totalGb) * 100))
                    : subStats.total > 0
                    ? Math.round((subStats.autoCount / subStats.total) * 100)
                    : 0;
                  return (
                    <button
                      type="button"
                      onClick={() => setSubFilter('all')}
                      className={`relative w-full text-left rounded-[8px] px-3 py-2.5 flex flex-col gap-1.5 border-0 cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-zinc-100 dark:bg-zinc-800/90'
                          : 'bg-transparent hover:bg-zinc-100/60 dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      {isActive && (
                        <span className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-[var(--primary)]" />
                      )}
                      <div className="flex items-center gap-2 min-w-0">
                        <Link2
                          className={`w-4 h-4 shrink-0 ${
                            isActive ? 'text-[var(--primary)]' : 'text-[var(--muted-foreground)]'
                          }`}
                        />
                        <span className="text-[13.5px] font-semibold truncate flex-1 text-[var(--foreground)]">
                          {t('proxies.allSubs')}
                        </span>
                        <span className="text-[12px] font-mono tabular-nums text-[var(--muted-foreground)] shrink-0">
                          {subStats.total}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[12px] tabular-nums pl-6 text-[var(--muted-foreground)] truncate">
                        <span>{t('proxies.nodeCount', { n: subStats.totalNodes })}</span>
                        <span className="opacity-35 select-none">·</span>
                        {subStats.errorCount > 0 ? (
                          <span className="text-rose-600 dark:text-rose-400">
                            {t('proxies.failCount', { n: subStats.errorCount })}
                          </span>
                        ) : (
                          <span>
                            {t('proxies.autoCount', { auto: subStats.autoCount, total: subStats.total })}
                          </span>
                        )}
                      </div>
                      <div className="pl-6">
                        <div className="h-[3px] w-full rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden">
                          {subStats.total > 0 && (
                            <div
                              className={`h-full rounded-full transition-all ${
                                hasTraffic && pct >= 90 ? 'bg-amber-500' : 'bg-[var(--primary)]'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })()}

                <div className="flex items-center justify-between px-2.5 pt-2.5 pb-1 text-[11px] font-medium text-[var(--text-tertiary)]">
                  <span>{t('proxies.statusFilter')}</span>
                </div>

                {(
                  [
                    {
                      key: 'auto' as const,
                      label: t('proxies.filterAutoUpdate'),
                      count: subStats.autoCount,
                      icon: <RefreshCw className="w-4 h-4 shrink-0" />,
                      danger: false,
                    },
                    {
                      key: 'manual' as const,
                      label: t('proxies.filterManualUpdate'),
                      count: subStats.manualCount,
                      icon: <Clock className="w-4 h-4 shrink-0" />,
                      danger: false,
                    },
                    {
                      key: 'policy' as const,
                      label: t('proxies.filterWithPolicy'),
                      count: subStats.policyCount,
                      icon: <SlidersHorizontal className="w-4 h-4 shrink-0" />,
                      danger: false,
                    },
                    ...(subStats.errorCount > 0
                      ? [
                          {
                            key: 'error' as const,
                            label: t('proxies.filterError'),
                            count: subStats.errorCount,
                            icon: <AlertCircle className="w-4 h-4 shrink-0" />,
                            danger: true,
                          },
                        ]
                      : []),
                  ] as const
                ).map((item) => {
                  const isActive = subFilter === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setSubFilter(item.key)}
                      className={`relative w-full text-left rounded-[8px] px-3 py-2 flex items-center gap-2 border-0 cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-zinc-100 dark:bg-zinc-800/90'
                          : 'bg-transparent hover:bg-zinc-100/60 dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      {isActive && (
                        <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-[var(--primary)]" />
                      )}
                      <span
                        className={
                          item.danger
                            ? 'text-rose-600 dark:text-rose-400'
                            : isActive
                            ? 'text-[var(--primary)]'
                            : 'text-[var(--muted-foreground)]'
                        }
                      >
                        {item.icon}
                      </span>
                      <span
                        className={`text-[13.5px] truncate flex-1 ${
                          item.danger
                            ? 'text-rose-600 dark:text-rose-400 font-medium'
                            : isActive
                            ? 'font-semibold text-[var(--foreground)]'
                            : 'font-medium text-[var(--foreground)]/90'
                        }`}
                      >
                        {item.label}
                      </span>
                      <span className="text-[12px] font-mono tabular-nums text-[var(--muted-foreground)] shrink-0">
                        {item.count}
                      </span>
                    </button>
                  );
                })}

                <div className="border-t border-black/[0.05] dark:border-white/[0.06] mt-2 pt-2.5 px-2.5 pb-1 space-y-1.5 text-[12px]">
                  <div className="flex items-center justify-between gap-2 text-[var(--muted-foreground)]">
                    <span>{t('proxies.totalNodes')}</span>
                    <span className="font-mono tabular-nums text-[var(--foreground)]">
                      {subStats.totalNodes}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[var(--muted-foreground)]">
                    <span>{t('proxies.groupsAndRules')}</span>
                    <span className="font-mono tabular-nums text-[var(--foreground)]">
                      {subStats.totalGroups} / {subStats.totalRules}
                    </span>
                  </div>
                  {subStats.totalGb > 0 && (
                    <div className="flex items-center justify-between gap-2 text-[var(--muted-foreground)]">
                      <span>{t('proxies.totalUsedTraffic')}</span>
                      <span className="font-mono tabular-nums text-[var(--foreground)]">
                        {subStats.usedGb.toFixed(1)} / {subStats.totalGb.toFixed(0)} GB
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </aside>

            {/* Right Subscription Content Pane */}
            <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3 overflow-hidden">
              <div className="shrink-0 flex items-center justify-between gap-2.5 flex-wrap">
                <Input
                  prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                  value={subSearch}
                  onChange={(e) => setSubSearch(e.target.value)}
                  placeholder={t('proxies.searchSubs')}
                  allowClear
                  style={{ width: 240 }}
                />
                <div className="flex items-center gap-2 shrink-0">
                  <Select
                    value={subSort}
                    onChange={(v) =>
                      setSubSort(v as 'name' | 'nodes' | 'traffic' | 'updated')
                    }
                    className="w-[116px]"
                    options={[
                      { value: 'name', label: t('common.sortByName') },
                      { value: 'nodes', label: t('common.sortByNodes') },
                      { value: 'traffic', label: t('common.sortByTraffic') },
                      { value: 'updated', label: t('common.sortByUpdated') },
                    ]}
                  />
                  <span className="text-[12.5px] text-[var(--muted-foreground)] tabular-nums whitespace-nowrap pl-1">
                    {subFilter !== 'all' || subSearch.trim()
                      ? `${filteredSubscriptions.length} / ${subscriptions.length}`
                      : t('common.showCount', { n: filteredSubscriptions.length })}
                  </span>
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto pr-1 pb-2">
                {subscriptions.length === 0 ? (
                  <Empty description={t('proxies.emptySubs')} className="py-16" />
                ) : filteredSubscriptions.length === 0 ? (
                  <Empty description={t('proxies.emptyFilteredSubs')} className="py-16" />
                ) : (
                  <div
                    className="grid gap-3 items-stretch"
                    style={{
                      gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
                    }}
                  >
                    {filteredSubscriptions.map((sub) => {
                      const pct =
                        sub.totalGb > 0
                          ? Math.min(100, Math.round((sub.usedGb / sub.totalGb) * 100))
                          : 0;
                      const syncError = syncErrors[sub.id];
                      const lastUpdatedSec = parseLocalDateTimeSec(sub.lastUpdated);
                      const lastUpdatedText =
                        lastUpdatedSec > 0
                          ? formatRelativeAgo(lastUpdatedSec, nowSec, t)
                          : sub.lastUpdated || '—';
                      const sepEl = <span className="opacity-35 select-none">·</span>;
                      const actionBtnCls =
                        'w-6 h-6 rounded-[5px] inline-flex items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--fill-secondary)] disabled:opacity-35 disabled:pointer-events-none transition-colors';
                      return (
                        <div
                          key={sub.id}
                          className={`group min-w-0 rounded-[10px] border p-4 flex flex-col gap-3 transition-[border-color,background-color,box-shadow] bg-[var(--card)] shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:shadow-sm dark:bg-zinc-900/85 dark:shadow-none dark:hover:bg-zinc-800/75 ${
                            syncError
                              ? 'border-rose-500/40 hover:border-rose-500/55 dark:border-rose-400/35 dark:hover:border-rose-400/50'
                              : 'border-zinc-200/90 hover:border-zinc-300 dark:border-zinc-800/90 dark:hover:border-zinc-700'
                          }`}
                          title={t('proxies.doubleClickEditSub')}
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
                              className="flex items-center gap-0.5 shrink-0 -mr-1 -mt-0.5 opacity-60 group-hover:opacity-100 transition-opacity"
                              onDoubleClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                title={t('proxies.viewSubPolicy')}
                                aria-label={t('proxies.viewSubPolicy')}
                                className={actionBtnCls}
                                onClick={() => setPolicyDrawerSubId(sub.id)}
                              >
                                <SlidersHorizontal className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                title={t('proxies.editSub')}
                                aria-label={t('proxies.editSub')}
                                className={actionBtnCls}
                                onClick={() => {
                                  setEditingSub(sub);
                                  setSubModalOpen(true);
                                }}
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                title={t('proxies.viewNodes')}
                                aria-label={t('proxies.viewNodes')}
                                className={actionBtnCls}
                                onClick={() => {
                                  setSourceFilter(sub.name);
                                  onTabChange('nodes');
                                }}
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <Popconfirm
                                title={t('proxies.deleteSubConfirm', { name: sub.name })}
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
                                <button
                                  type="button"
                                  title={t('proxies.deleteSub')}
                                  aria-label={t('proxies.deleteSub')}
                                  className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--muted-foreground)] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </Popconfirm>
                            </div>
                          </div>

                          <div className="flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-[12px] text-[var(--muted-foreground)] -mt-1.5">
                            <span className="tabular-nums">{t('proxies.nodeCount', { n: sub.nodeCount })}</span>
                            {(sub.proxyGroups?.length || 0) > 0 && (
                              <>
                                {sepEl}
                                <span className="tabular-nums">
                                  {t('proxies.groupCount', { n: sub.proxyGroups?.length || 0 })}
                                </span>
                              </>
                            )}
                            {(sub.rules?.length || 0) > 0 && (
                              <>
                                {sepEl}
                                <span className="tabular-nums">{t('proxies.ruleCount', { n: sub.rules?.length || 0 })}</span>
                              </>
                            )}
                            {sub.proxyId && sub.proxyId !== 'DIRECT' && (
                              <>
                                {sepEl}
                                <span
                                  className="truncate max-w-[180px]"
                                  title={t('proxies.updateViaProxyTitle', { proxy: resolveTargetLabel(sub.proxyId) })}
                                >
                                  {t('proxies.updateViaProxy', { proxy: resolveTargetLabel(sub.proxyId) })}
                                </span>
                              </>
                            )}
                            {syncError && (
                              <>
                                {sepEl}
                                <span className="text-rose-600 dark:text-rose-400 font-medium">
                                  {t('proxies.syncFailed')}
                                </span>
                              </>
                            )}
                          </div>

                          {syncError && (
                            <div className="rounded-[6px] px-2.5 py-2 text-xs flex items-start gap-2 select-text bg-rose-500/10 text-rose-600 dark:text-rose-400">
                              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                              <span className="break-words min-w-0">{t('proxies.syncFailedDetail', { error: syncError })}</span>
                            </div>
                          )}

                          {sub.totalGb > 0 && (
                            <div>
                              <div className="flex justify-between gap-2 text-[12px] opacity-80 tabular-nums mb-1.5">
                                <span className="truncate">
                                  {t('proxies.trafficLabel', { used: sub.usedGb, total: sub.totalGb })}
                                </span>
                                <span className="shrink-0">{t('proxies.expireLabel', { date: sub.expireDate || '—' })}</span>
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

                          <div className="mt-auto pt-1 text-[12px] flex items-center justify-between gap-2 text-[var(--text-tertiary)]">
                              <button
                                type="button"
                                title={`${t('proxies.lastUpdated', { time: sub.lastUpdated || '—' })} · ${t('proxies.updateSub')}`}
                                aria-label={t('proxies.updateSub')}
                                disabled={syncingAllSubs || Boolean(syncingSubIds[sub.id])}
                                onClick={() => handleSync(sub)}
                                onDoubleClick={(e) => e.stopPropagation()}
                                className="inline-flex items-center gap-1.5 min-w-0 px-1.5 py-0.5 -ml-1.5 rounded-[5px] bg-transparent border-0 cursor-pointer text-[12px] text-[var(--text-tertiary)] hover:text-[var(--foreground)] hover:bg-[var(--fill-secondary)] disabled:opacity-50 disabled:pointer-events-none transition-colors"
                              >
                                {syncingSubIds[sub.id] ? (
                                  <Loader2 className="w-3 h-3 shrink-0 animate-spin" />
                                ) : (
                                  <RefreshCw className="w-3 h-3 shrink-0 opacity-75" />
                                )}
                                <span className="truncate tabular-nums">{lastUpdatedText}</span>
                              </button>
                            <div
                              className="flex items-center gap-1.5 shrink-0 whitespace-nowrap"
                              onDoubleClick={(e) => e.stopPropagation()}
                            >
                              <span>{t('proxies.autoInterval', { hours: sub.intervalHours })}</span>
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
            </div>
          </div>
        )}

        {/* Tab 3: Proxy Graphs (List View <-> React Flow Drill-Down Workspace) */}
        {activeTab === 'groups' && activeWorkspaceGraph && (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <Suspense
              fallback={
                <div className="flex-1 min-h-0 flex items-center justify-center text-xs text-[var(--muted-foreground)]">
                  {t('proxies.loadingCanvas')}
                </div>
              }
            >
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
            </Suspense>
          </div>
        )}

        {activeTab === 'groups' && !activeWorkspaceGraph && (
          <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-4 overflow-hidden">
            {/* Left Filter Sidebar */}
            <aside className="w-full md:w-[252px] xl:w-[276px] shrink-0 flex flex-col rounded-[12px] border border-zinc-200/90 dark:border-zinc-800 bg-[var(--card)] dark:bg-zinc-900/80 overflow-hidden max-h-[240px] md:self-start md:max-h-full">
              <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1">
                {(() => {
                  const isActive = graphFilter === 'all';
                  const pct =
                    graphStats.total > 0
                      ? Math.round((graphStats.readyCount / graphStats.total) * 100)
                      : 0;
                  return (
                    <button
                      type="button"
                      onClick={() => setGraphFilter('all')}
                      className={`relative w-full text-left rounded-[8px] px-3 py-2.5 flex flex-col gap-1.5 border-0 cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-zinc-100 dark:bg-zinc-800/90'
                          : 'bg-transparent hover:bg-zinc-100/60 dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      {isActive && (
                        <span className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-[var(--primary)]" />
                      )}
                      <div className="flex items-center gap-2 min-w-0">
                        <GitBranch
                          className={`w-4 h-4 shrink-0 ${
                            isActive ? 'text-[var(--primary)]' : 'text-[var(--muted-foreground)]'
                          }`}
                        />
                        <span className="text-[13.5px] font-semibold truncate flex-1 text-[var(--foreground)]">
                          {t('proxies.allGraphs')}
                        </span>
                        <span className="text-[12px] font-mono tabular-nums text-[var(--muted-foreground)] shrink-0">
                          {graphStats.total}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 text-[12px] tabular-nums pl-6 text-[var(--muted-foreground)] truncate">
                        <span
                          className={
                            graphStats.readyCount > 0
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : undefined
                          }
                        >
                          {t('proxies.readyCount', { n: graphStats.readyCount })}
                        </span>
                        {graphStats.draftCount > 0 && (
                          <>
                            <span className="opacity-35 select-none">·</span>
                            <span className="text-amber-600 dark:text-amber-400">
                              {t('proxies.draftCount', { n: graphStats.draftCount })}
                            </span>
                          </>
                        )}
                      </div>
                      <div className="pl-6">
                        <div className="h-[3px] w-full rounded-full bg-zinc-200/80 dark:bg-zinc-800 overflow-hidden">
                          {graphStats.total > 0 && (
                            <div
                              className="h-full rounded-full bg-emerald-500 transition-all"
                              style={{ width: `${pct}%` }}
                            />
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })()}

                <div className="flex items-center justify-between px-2.5 pt-2.5 pb-1 text-[11px] font-medium text-[var(--text-tertiary)]">
                  <span>{t('proxies.sourceAndLevel')}</span>
                </div>

                {(
                  [
                    {
                      key: 'custom' as const,
                      label: t('proxies.filterCustomGraph'),
                      count: graphStats.customCount,
                      icon: <Layers className="w-4 h-4 shrink-0" />,
                    },
                    {
                      key: 'sub-source' as const,
                      label: t('proxies.filterSubGraph'),
                      count: graphStats.subCount,
                      icon: <Globe className="w-4 h-4 shrink-0" />,
                    },
                    {
                      key: 'root' as const,
                      label: t('proxies.filterTopGraph'),
                      count: graphStats.rootCount,
                      icon: <Play className="w-4 h-4 shrink-0" />,
                    },
                    {
                      key: 'sub' as const,
                      label: t('proxies.filterReferencedGraph'),
                      count: graphStats.referencedCount,
                      icon: <Link2 className="w-4 h-4 shrink-0" />,
                    },
                  ] as const
                ).map((item) => {
                  const isActive = graphFilter === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setGraphFilter(item.key)}
                      className={`relative w-full text-left rounded-[8px] px-3 py-2 flex items-center gap-2 border-0 cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-zinc-100 dark:bg-zinc-800/90'
                          : 'bg-transparent hover:bg-zinc-100/60 dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      {isActive && (
                        <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-[var(--primary)]" />
                      )}
                      <span
                        className={
                          isActive ? 'text-[var(--primary)]' : 'text-[var(--muted-foreground)]'
                        }
                      >
                        {item.icon}
                      </span>
                      <span
                        className={`text-[13.5px] truncate flex-1 ${
                          isActive
                            ? 'font-semibold text-[var(--foreground)]'
                            : 'font-medium text-[var(--foreground)]/90'
                        }`}
                      >
                        {item.label}
                      </span>
                      <span className="text-[12px] font-mono tabular-nums text-[var(--muted-foreground)] shrink-0">
                        {item.count}
                      </span>
                    </button>
                  );
                })}

                <div className="flex items-center justify-between px-2.5 pt-2.5 pb-1 text-[11px] font-medium text-[var(--text-tertiary)]">
                  <span>{t('proxies.canvasType')}</span>
                </div>

                {(
                  [
                    {
                      key: 'lb' as const,
                      label: t('proxies.lbFull'),
                      count: graphStats.lbCount,
                      icon: <Scale className="w-4 h-4 shrink-0" />,
                      accent: 'text-sky-600 dark:text-sky-400',
                    },
                    {
                      key: 'chain' as const,
                      label: t('proxies.chainFull'),
                      count: graphStats.chainCount,
                      icon: <GitBranch className="w-4 h-4 shrink-0" />,
                      accent: 'text-violet-600 dark:text-violet-400',
                    },
                  ] as const
                ).map((item) => {
                  const isActive = graphFilter === item.key;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => setGraphFilter(item.key)}
                      className={`relative w-full text-left rounded-[8px] px-3 py-2 flex items-center gap-2 border-0 cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-zinc-100 dark:bg-zinc-800/90'
                          : 'bg-transparent hover:bg-zinc-100/60 dark:hover:bg-white/[0.04]'
                      }`}
                    >
                      {isActive && (
                        <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-[var(--primary)]" />
                      )}
                      <span className={item.accent}>{item.icon}</span>
                      <span
                        className={`text-[13.5px] truncate flex-1 ${
                          isActive
                            ? 'font-semibold text-[var(--foreground)]'
                            : 'font-medium text-[var(--foreground)]/90'
                        }`}
                      >
                        {item.label}
                      </span>
                      <span className="text-[12px] font-mono tabular-nums text-[var(--muted-foreground)] shrink-0">
                        {item.count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right Graph Content Pane */}
            <div className="flex-1 min-w-0 min-h-0 flex flex-col gap-3 overflow-hidden">
              <div className="shrink-0 flex items-center justify-between gap-2.5 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap flex-1 min-w-0">
                  <Input
                    prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                    value={graphSearch}
                    onChange={(e) => setGraphSearch(e.target.value)}
                    placeholder={t('proxies.searchGraphs')}
                    allowClear
                    style={{ width: 240 }}
                  />
                  <button
                    type="button"
                    aria-pressed={onlyReadyGraphs}
                    onClick={() => setOnlyReadyGraphs((v) => !v)}
                    className={`h-[32px] px-2.5 rounded-md border text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors shrink-0 ${
                      onlyReadyGraphs
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                        : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--fill-secondary)]'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        onlyReadyGraphs ? 'bg-emerald-500' : 'bg-zinc-400 dark:bg-zinc-500'
                      }`}
                    />
                    {t('proxies.onlyReady')}
                  </button>
                </div>
                <span className="text-[12.5px] text-[var(--muted-foreground)] tabular-nums whitespace-nowrap pl-1 shrink-0">
                  {graphFilter !== 'all' || onlyReadyGraphs || graphSearch.trim()
                    ? `${filteredProxyGraphs.length} / ${proxyGraphs.length}`
                    : t('common.showCount', { n: filteredProxyGraphs.length })}
                </span>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto pr-1 pb-2 space-y-5">
                {proxyGraphs.length === 0 ? (
                  <Empty
                    description={t('proxies.emptyGraphs')}
                    className="py-16"
                  />
                ) : filteredProxyGraphs.length === 0 ? (
                  <Empty
                    description={t('proxies.emptyFilteredGraphs')}
                    className="py-16"
                  />
                ) : (
                  (() => {
                    const renderGraphCard = (g: ProxyGraph) => {
                      const isChain = g.kind === 'chain';
                      const isSub = Boolean(g.subscriptionId);
                      const st = graphRuntimeStates[g.id];
                      const wiring = inspectGraphWiring(g);
                      const ready = st ? st.ready : wiring.ready;
                      const refCount = incomingGraphRefCounts[g.id] || 0;
                      const isTestingGraph = Boolean(testingGraphIds[g.id]);
                      const isProbingGraph = Boolean(probingGraphIds?.[g.id]);
                      const preview = describeGraphPreview(g, proxyById, graphById);
                      const activeNode =
                        !isChain && st?.activeTargetId
                          ? proxyById.get(st.activeTargetId)?.name ||
                            graphById.get(st.activeTargetId)?.name ||
                            st.activeTargetId
                          : '';
                      const strategy = g.loadBalance?.strategy || 'lowest-latency';
                      const shortStrategy =
                        strategy === 'lowest-latency'
                          ? t('lb.lowestLatencyShort')
                          : strategy === 'least-conn'
                          ? t('lb.leastConnShort')
                          : strategy === 'random'
                          ? t('lb.randomShort')
                          : t('lb.roundRobinShort');
                      const intervalSec =
                        g.probe?.intervalSec ?? g.loadBalance?.probeIntervalSec ?? 0;
                      const customUrl = g.probe?.url || g.loadBalance?.probeUrl || '';

                      const statusReadoutCls =
                        'inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 -mr-1.5 text-[13px] font-mono font-semibold tabular-nums whitespace-nowrap';
                      const sepEl = <span className="opacity-35 select-none">·</span>;

                      const isHighlighted = Boolean(highlightedGraphIds[g.id]);
                      const referrerNames = (incomingGraphReferrers[g.id] || [])
                        .map((id) => graphNameMap.get(id) || id)
                        .join('、');

                      return (
                        <div
                          key={g.id}
                          ref={(el) => {
                            if (el) {
                              graphCardRefs.current[g.id] = el;
                            } else {
                              delete graphCardRefs.current[g.id];
                            }
                          }}
                          onDoubleClick={() => setGraphStack([g.id])}
                          className={`group rounded-[10px] border p-4 flex flex-col gap-3 transition-[border-color,background-color,box-shadow] duration-300 cursor-pointer ${
                            isHighlighted
                              ? 'border-[var(--primary)] ring-2 ring-[var(--primary)]/35 bg-[var(--info-bg)]/45 shadow-md dark:bg-[var(--info-bg)]/35'
                              : ready
                              ? 'bg-[var(--card)] shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:shadow-sm dark:bg-zinc-900/85 dark:shadow-none dark:hover:bg-zinc-800/75 border-zinc-200/90 hover:border-zinc-300 dark:border-zinc-800/90 dark:hover:border-zinc-700'
                              : 'bg-[var(--card)] shadow-[0_1px_2px_rgba(0,0,0,0.03)] hover:shadow-sm dark:bg-zinc-900/85 dark:shadow-none dark:hover:bg-zinc-800/75 border-amber-500/35 hover:border-amber-500/50 dark:border-amber-400/30 dark:hover:border-amber-400/45'
                          }`}
                        >
                          {/* Row 1: Header (Icon + Title + Borderless Latency Readout) */}
                          <div className="flex items-center justify-between gap-2.5 min-w-0">
                            <div className="flex items-center gap-2 min-w-0 flex-1">
                              {isChain ? (
                                <GitBranch className="w-4 h-4 shrink-0 text-violet-600 dark:text-violet-400" />
                              ) : (
                                <Scale className="w-4 h-4 shrink-0 text-sky-600 dark:text-sky-400" />
                              )}
                              <div
                                title={g.name}
                                className="font-semibold text-[14.5px] leading-snug tracking-[-0.01em] truncate text-[var(--foreground)]"
                              >
                                {g.name}
                              </div>
                              {refCount > 0 && (
                                <button
                                  type="button"
                                  title={referrerNames || undefined}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleHighlightReferrers(g.id);
                                  }}
                                  onDoubleClick={(e) => e.stopPropagation()}
                                  className="shrink-0 whitespace-nowrap text-[11.5px] leading-none text-[var(--info-text)] font-medium tabular-nums bg-transparent border-0 p-0 cursor-pointer hover:underline"
                                >
                                  {t('proxies.referencedCount', { n: refCount })}
                                </button>
                              )}
                            </div>
                            <div
                              className="shrink-0"
                              onClick={(e) => e.stopPropagation()}
                              onDoubleClick={(e) => e.stopPropagation()}
                            >
                              {isTestingGraph ? (
                                <span className={statusReadoutCls}>
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--muted-foreground)]" />
                                  <span className="font-sans text-[12px] font-medium text-[var(--muted-foreground)]">
                                    {isChain
                                      ? t('proxies.testingChain')
                                      : strategy === 'lowest-latency'
                                      ? t('proxies.selectingLowestLatency')
                                      : t('proxies.retestingBranches')}
                                  </span>
                                </span>
                              ) : !ready ? (
                                <span className={statusReadoutCls} title={st?.error || wiring.reason}>
                                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                                  <span className="font-sans text-[12px] font-medium text-amber-600 dark:text-amber-400">
                                    {t('common.draft')}
                                  </span>
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  title={
                                    st?.latency && st.latency > 0
                                      ? t('proxies.clickRetest')
                                      : st?.latency === -1
                                      ? t('proxies.lastTimeoutRetest')
                                      : t('proxies.clickTest')
                                  }
                                  onClick={() => handleTestGraphCard(g)}
                                  className={`${statusReadoutCls} bg-transparent border-0 cursor-pointer hover:bg-zinc-100 dark:hover:bg-white/[0.06] transition-colors`}
                                >
                                  {st?.latency && st.latency > 0 ? (
                                    <>
                                      <span
                                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${latencyDotClass(st.latency)}`}
                                      />
                                      <span className={latencyColorClass(st.latency)}>
                                        {st.latency} ms
                                      </span>
                                    </>
                                  ) : st?.latency === -1 ? (
                                    <>
                                      <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" />
                                      <span className="font-sans text-[12px] font-medium text-rose-600 dark:text-rose-400">
                                        {t('common.timeout')}
                                      </span>
                                    </>
                                  ) : (
                                    <>
                                      <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 dark:bg-zinc-500 shrink-0" />
                                      <span className="font-sans text-[12px] font-medium text-[var(--muted-foreground)]">
                                        {t('common.untested')}
                                      </span>
                                    </>
                                  )}
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Row 2: Inline Metadata Line */}
                          <div className="flex items-center flex-wrap gap-x-1.5 gap-y-0.5 text-[12px] leading-relaxed text-[var(--muted-foreground)] -mt-1.5">
                            {isChain ? (
                              <span>{t('proxies.chainProxy')}</span>
                            ) : (
                              <>
                                <span>{t('proxies.loadBalance')}</span>
                                {sepEl}
                                <span title={getLbStrategyLabel(strategy, t)}>{shortStrategy}</span>
                              </>
                            )}
                            {sepEl}
                            <span className="tabular-nums">{t('proxies.nodeCount', { n: g.nodes.length })}</span>
                            {(intervalSec > 0 || customUrl) && (
                              <>
                                {sepEl}
                                <span
                                  title={[
                                    `${t('proxies.probeMethodLabel')}${(g.probe?.method || g.loadBalance?.probeMethod || 'http').toUpperCase()}`,
                                    t('proxies.probeUrlLabel', { url: customUrl || t('proxies.followGlobalUrl', { url: defaultTestUrl }) }),
                                    `${t('proxies.autoProbeLabel')}${intervalSec > 0 ? t('proxies.everySeconds', { sec: intervalSec }) : t('proxies.manualOnly')}`,
                                  ].join('\n')}
                                >
                                  {intervalSec > 0 ? t('proxies.autoSecondsBadge', { sec: intervalSec }) : t('proxies.customUrlBadge')}
                                </span>
                              </>
                            )}
                            {isSub && (
                              <>
                                {sepEl}
                                <span>{t('common.readOnly')}</span>
                              </>
                            )}
                          </div>

                          {g.remark && (
                            <div
                              title={g.remark}
                              className="text-[12px] leading-snug truncate text-[var(--text-tertiary)] -mt-1.5"
                            >
                              {g.remark}
                            </div>
                          )}

                          {/* Row 3: Flat Typographic Topology / Active Block */}
                          <div
                            className="flex flex-col justify-center gap-1 py-0.5"
                            title={!ready ? st?.error || wiring.reason : activeNode || preview.fullText}
                          >
                            {!ready ? (
                              <>
                                <span className="text-[12.5px] font-medium text-amber-600 dark:text-amber-400">
                                  {t('proxies.incompleteWiring')}
                                </span>
                                <div className="text-[12px] truncate text-[var(--muted-foreground)]">
                                  {st?.error || wiring.reason}
                                </div>
                              </>
                            ) : !isChain ? (
                              <div className="flex items-center gap-1.5 min-w-0">
                                {activeNode ? (
                                  <>
                                    <span className="text-[11.5px] text-[var(--text-tertiary)] shrink-0">
                                      {t('proxies.currentNode')}
                                    </span>
                                    <span
                                      className="text-[12.5px] font-medium truncate text-[var(--foreground)]"
                                      title={activeNode}
                                    >
                                      {activeNode}
                                    </span>
                                  </>
                                ) : (
                                  <span className="text-[12.5px] text-[var(--muted-foreground)] truncate">
                                    {t('proxies.wiredBranches', { n: preview.wiredCount })}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <>
                                <div className="flex items-center gap-1.5 min-w-0 text-[12.5px] font-medium text-[var(--foreground)]">
                                  <span className="truncate min-w-0 flex-1">
                                    {preview.items.slice(0, 4).map((item, idx) => (
                                      <React.Fragment key={`${idx}-${item.name}`}>
                                        {idx > 0 && (
                                          <span className="text-[var(--text-tertiary)] font-normal mx-1">
                                            →
                                          </span>
                                        )}
                                        <span
                                          className={
                                            item.disabled ? 'line-through opacity-50' : undefined
                                          }
                                        >
                                          {item.name}
                                        </span>
                                      </React.Fragment>
                                    ))}
                                  </span>
                                  {preview.items.length > 4 && (
                                    <span className="shrink-0 text-[12px] font-normal tabular-nums text-[var(--text-tertiary)]">
                                      +{preview.items.length - 4}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[12px] text-[var(--muted-foreground)] tabular-nums truncate">
                                  {preview.subGraphCount > 0
                                    ? t('proxies.hopsWithSub', { hops: preview.wiredCount, subs: preview.subGraphCount })
                                    : t('proxies.hopsOnly', { hops: preview.wiredCount })}
                                </div>
                              </>
                            )}
                          </div>

                          {/* Row 4: Borderless Quiet Footer */}
                          <div className="mt-auto pt-1 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1 text-[12px] text-[var(--text-tertiary)] tabular-nums min-w-0 truncate">
                              {isTestingGraph || isProbingGraph ? (
                                <>
                                  <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin opacity-75" />
                                  <span>
                                    {isChain
                                      ? t('proxies.testingChain')
                                      : strategy === 'lowest-latency'
                                      ? t('proxies.selectingLowestLatency')
                                      : t('proxies.retestingBranches')}
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Clock className="w-3.5 h-3.5 shrink-0 opacity-75" />
                                  {st?.lastTestedAt ? (
                                    <GroupElapsedLabel lastTestedAt={st.lastTestedAt} />
                                  ) : (
                                    <span>{t('common.notTested')}</span>
                                  )}
                                </>
                              )}
                            </div>
                            <div
                              className="flex items-center shrink-0"
                              onClick={(e) => e.stopPropagation()}
                              onDoubleClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex items-center gap-0.5 opacity-60 group-hover:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  title={
                                    isChain
                                      ? t('proxies.testGraphChain')
                                      : strategy === 'lowest-latency'
                                      ? t('proxies.testGraphLowestLatency')
                                      : t('proxies.testGraphBranches')
                                  }
                                  aria-label={
                                    isChain
                                      ? t('proxies.testGraphChain')
                                      : strategy === 'lowest-latency'
                                      ? t('proxies.testGraphLowestLatency')
                                      : t('proxies.testGraphBranches')
                                  }
                                  disabled={!ready || isTestingGraph}
                                  onClick={() => handleTestGraphCard(g)}
                                  className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--fill-secondary)] disabled:opacity-35 disabled:pointer-events-none transition-colors"
                                >
                                  {isTestingGraph ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : isChain ? (
                                    <Play className="w-3.5 h-3.5" />
                                  ) : (
                                    <RefreshCw className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  title={isSub ? t('proxies.duplicateAsCustom') : t('proxies.duplicateCanvas')}
                                  aria-label={isSub ? t('proxies.duplicateAsCustom') : t('proxies.duplicateCanvas')}
                                  onClick={() => handleDuplicateGraph(g)}
                                  className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:bg-[var(--fill-secondary)] disabled:opacity-35 disabled:pointer-events-none transition-colors"
                                >
                                  <Copy className="w-3.5 h-3.5" />
                                </button>
                                {!isSub && (
                                  <button
                                    type="button"
                                    title={t('common.delete')}
                                    aria-label={t('common.delete')}
                                    onClick={() => handleRequestDeleteGraph(g)}
                                    className="w-6 h-6 rounded-[5px] inline-flex items-center justify-center bg-transparent border-0 cursor-pointer text-[var(--muted-foreground)] hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                              <button
                                type="button"
                                className="ml-1.5 inline-flex items-center gap-0.5 text-[12px] font-medium cursor-pointer bg-transparent border-0 px-1.5 py-0.5 -mr-1.5 rounded-[5px] text-[var(--muted-foreground)] group-hover:text-[var(--primary)] hover:bg-[var(--info-bg)] transition-colors"
                                onClick={() => setGraphStack([g.id])}
                              >
                                {isSub ? t('proxies.viewCanvas') : t('proxies.enterCanvas')}
                                <ChevronRight className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    };

                    return (
                      <>
                        {filteredCustomGraphs.length > 0 && (
                          <div className="space-y-2.5">
                            <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--foreground)]">
                              <span>{t('proxies.customGraphsSection')}</span>
                              <span className="text-[12.5px] font-normal text-[var(--muted-foreground)] tabular-nums">
                                {filteredCustomGraphs.length}
                              </span>
                            </div>
                            <div
                              className="grid gap-3 items-stretch"
                              style={{
                                gridTemplateColumns: 'repeat(auto-fill, minmax(296px, 1fr))',
                              }}
                            >
                              {filteredCustomGraphs.map(renderGraphCard)}
                            </div>
                          </div>
                        )}

                        {filteredSubGraphs.length > 0 && (
                          <div className="space-y-2.5">
                            <button
                              type="button"
                              onClick={() => setSubGraphsCollapsed((v) => !v)}
                              className="flex items-center gap-2 text-[14px] font-semibold text-[var(--foreground)] hover:opacity-85 cursor-pointer bg-transparent border-0 p-0 transition-opacity"
                            >
                              {subGraphsCollapsed ? (
                                <ChevronRight className="w-4 h-4 text-[var(--muted-foreground)]" />
                              ) : (
                                <ChevronDown className="w-4 h-4 text-[var(--muted-foreground)]" />
                              )}
                              <span>{t('proxies.subGraphsSection')}</span>
                              <span className="text-[12.5px] font-normal text-[var(--muted-foreground)] tabular-nums">
                                {filteredSubGraphs.length}
                              </span>
                              <span className="text-[12px] text-[var(--text-tertiary)] font-normal ml-0.5">
                                {t('proxies.subGraphsHint')}
                              </span>
                            </button>
                            {!subGraphsCollapsed && (
                              <div
                                className="grid gap-3 items-stretch"
                                style={{
                                  gridTemplateColumns: 'repeat(auto-fill, minmax(296px, 1fr))',
                                }}
                              >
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
            </div>
          </div>
        )}
      </div>

      <ProxyModal
        open={proxyModalOpen}
        editing={editingProxy}
        onCancel={() => setProxyModalOpen(false)}
        onSave={async (node) => {
          try {
            await onSaveProxy(node);
            setProxyModalOpen(false);
          } catch {
            // Keep modal open so the user can fix validation/save errors.
          }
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
        title={t('proxies.newGraph')}
        okText={t('proxies.createGraphOk')}
        cancelText={t('common.cancel')}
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
              <div className="mb-1 opacity-75">{t('proxies.graphNameLabel')}</div>
              <Input
                autoFocus
                value={newGraphName}
                onChange={(e) => setNewGraphName(e.target.value)}
                placeholder={t('proxies.graphNamePlaceholder')}
              />
            </div>
            <div>
              <div className="mb-1 opacity-75">{t('proxies.graphRemarkLabel')}</div>
              <Input
                value={newGraphRemark}
                onChange={(e) => setNewGraphRemark(e.target.value)}
                placeholder={t('common.optional')}
              />
            </div>
          </div>
          <div>
            <div className="mb-1.5 opacity-75">{t('proxies.graphTypeLabel')}</div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setNewGraphKind('load-balance')}
                className={`p-3 rounded-[8px] border text-left transition-all cursor-pointer ${
                  newGraphKind === 'load-balance'
                    ? 'border-sky-500/60 bg-sky-500/10 dark:border-sky-400/50 dark:bg-sky-400/10'
                    : 'border-[var(--border)] bg-[var(--card)] hover:border-zinc-300 dark:hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium text-[var(--foreground)]">
                  <Scale className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                  {t('proxies.lbFull')}
                </div>
                <div className="text-[11px] opacity-65 mt-1">
                  {t('proxies.lbDesc')}
                </div>
              </button>
              <button
                type="button"
                onClick={() => setNewGraphKind('chain')}
                className={`p-3 rounded-[8px] border text-left transition-all cursor-pointer ${
                  newGraphKind === 'chain'
                    ? 'border-violet-500/60 bg-violet-500/10 dark:border-violet-400/50 dark:bg-violet-400/10'
                    : 'border-[var(--border)] bg-[var(--card)] hover:border-zinc-300 dark:hover:border-zinc-700'
                }`}
              >
                <div className="flex items-center gap-1.5 font-medium text-[var(--foreground)]">
                  <GitBranch className="w-4 h-4 text-violet-600 dark:text-violet-400" />
                  {t('proxies.chainFull')}
                </div>
                <div className="text-[11px] opacity-65 mt-1">
                  {t('proxies.chainDesc')}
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
