import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import type { LatencyResultItem } from '../api/client';
import type {
  ActiveConnection,
  ConnectionLog,
  ConnectionLogQuery,
  DNSCacheEntry,
  DNSLogEntry,
  DNSLogQuery,
  GraphRuntimeState,
  GraphTestResult,
  ProxyNode,
  RoutingRule,
  TelemetrySnapshot,
  TrafficPoint,
} from '../types';

export interface ProxyLatencyEntry {
  latency: number;
  status: ProxyNode['status'];
  lastTestedAt: number;
  lastError: string;
}

export interface ConnLogMeta {
  total: number;
  groupTotal: number;
  allTotal: number;
  blockedCount: number;
  proxyCount: number;
  directCount: number;
}

export interface DnsLogMeta {
  total: number;
  allTotal: number;
}

const EMPTY_CONN_LOG_META: ConnLogMeta = {
  total: 0,
  groupTotal: 0,
  allTotal: 0,
  blockedCount: 0,
  proxyCount: 0,
  directCount: 0,
};

const EMPTY_DNS_LOG_META: DnsLogMeta = {
  total: 0,
  allTotal: 0,
};

const countConnsByRule = (conns: ActiveConnection[]): Record<string, number> => {
  const map: Record<string, number> = {};
  for (const c of conns) {
    if (c.ruleId) map[c.ruleId] = (map[c.ruleId] || 0) + 1;
  }
  return map;
};

const shallowEqualStringArray = (a?: string[], b?: string[]): boolean => {
  if (a === b) return true;
  const arrA = a || [];
  const arrB = b || [];
  if (arrA.length !== arrB.length) return false;
  for (let i = 0; i < arrA.length; i += 1) {
    if (arrA[i] !== arrB[i]) return false;
  }
  return true;
};

const equalConnLogQuery = (a: ConnectionLogQuery, b: ConnectionLogQuery): boolean =>
  (a.search || '') === (b.search || '') &&
  (a.action || 'ALL') === (b.action || 'ALL') &&
  (a.limit ?? 100) === (b.limit ?? 100) &&
  shallowEqualStringArray(a.hiddenProcesses, b.hiddenProcesses);

const equalDnsLogQuery = (a: DNSLogQuery, b: DNSLogQuery): boolean =>
  (a.search || '') === (b.search || '') &&
  (a.mode || 'ALL') === (b.mode || 'ALL') &&
  (a.limit ?? 100) === (b.limit ?? 100);

const shallowEqualNumberMap = (
  a: Record<string, number>,
  b: Record<string, number>
): boolean => {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (a[k] !== b[k]) return false;
  }
  return true;
};

export interface TelemetryState {
  upRate: number;
  downRate: number;
  totalUpBytes: number;
  totalDownBytes: number;
  trafficRange: string;
  trafficHistory: TrafficPoint[];
  livePaused: boolean;
  connections: ActiveConnection[];
  activeConnCountByRule: Record<string, number>;
  ruleHits: Record<string, number>;
  proxyLatencies: Record<string, ProxyLatencyEntry>;
  completedTestIds: Record<string, boolean>;
  trackingTestJob: boolean;
  graphRuntimeStates: Record<string, GraphRuntimeState>;
  probingGraphIds: Record<string, boolean>;
  connLogs: ConnectionLog[];
  connLogMeta: ConnLogMeta;
  connLogQuery: ConnectionLogQuery;
  dnsLogs: DNSLogEntry[];
  dnsLogMeta: DnsLogMeta;
  dnsLogQuery: DNSLogQuery;
  dnsCache: DNSCacheEntry[];

  applyTelemetry: (snap: TelemetrySnapshot) => void;
  setProxyLatency: (res: LatencyResultItem) => void;
  batchSetProxyLatencies: (items: LatencyResultItem[]) => void;
  beginTestJobTracking: () => void;
  endTestJobTracking: () => void;
  seedProxyLatencies: (proxies: ProxyNode[]) => void;
  setGraphLatency: (res: GraphTestResult) => void;
  setGraphProbing: (graphId: string, probing: boolean) => void;
  setGraphRuntimeStates: (
    next:
      | Record<string, GraphRuntimeState>
      | ((prev: Record<string, GraphRuntimeState>) => Record<string, GraphRuntimeState>)
  ) => void;
  seedRuleHits: (rules: RoutingRule[]) => void;
  setConnections: (conns: ActiveConnection[]) => void;
  setTrafficStats: (stats: {
    upRate: number;
    downRate: number;
    totalUpBytes: number;
    totalDownBytes: number;
  }) => void;
  resetTrafficTotals: () => void;
  setTrafficRange: (range: string) => void;
  setTrafficHistory: (history: TrafficPoint[]) => void;
  toggleLivePaused: () => void;
  setConnLogs: (items: ConnectionLog[], meta: ConnLogMeta) => void;
  clearConnLogs: () => void;
  setConnLogQuery: (
    next: ConnectionLogQuery | ((prev: ConnectionLogQuery) => ConnectionLogQuery)
  ) => void;
  setDnsLogs: (items: DNSLogEntry[], meta: DnsLogMeta) => void;
  clearDnsLogs: () => void;
  setDnsLogQuery: (
    next: DNSLogQuery | ((prev: DNSLogQuery) => DNSLogQuery)
  ) => void;
  setDnsCache: (items: DNSCacheEntry[]) => void;
}

export const useTelemetryStore = create<TelemetryState>((set) => ({
  upRate: 0,
  downRate: 0,
  totalUpBytes: 0,
  totalDownBytes: 0,
  trafficRange: '1m',
  trafficHistory: [],
  livePaused: false,
  connections: [],
  activeConnCountByRule: {},
  ruleHits: {},
  proxyLatencies: {},
  completedTestIds: {},
  trackingTestJob: false,
  graphRuntimeStates: {},
  probingGraphIds: {},
  connLogs: [],
  connLogMeta: EMPTY_CONN_LOG_META,
  connLogQuery: { limit: 100 },
  dnsLogs: [],
  dnsLogMeta: EMPTY_DNS_LOG_META,
  dnsLogQuery: { limit: 100 },
  dnsCache: [],

  applyTelemetry: (snap) =>
    set((s) => {
      if (s.livePaused) return s;
      const rawConns = snap.connections || [];
      const conns =
        rawConns.length === 0 && s.connections.length === 0 ? s.connections : rawConns;
      const nextActiveByRule = countConnsByRule(conns);
      const activeConnCountByRule = shallowEqualNumberMap(
        s.activeConnCountByRule,
        nextActiveByRule
      )
        ? s.activeConnCountByRule
        : nextActiveByRule;

      let ruleHits = s.ruleHits;
      if (snap.ruleHits) {
        let hitsChanged = false;
        for (const [id, hit] of Object.entries(snap.ruleHits)) {
          if (s.ruleHits[id] !== hit) {
            hitsChanged = true;
            break;
          }
        }
        if (hitsChanged) {
          ruleHits = { ...s.ruleHits, ...snap.ruleHits };
        }
      }

      const nextUpRate = snap.upRate || 0;
      const nextDownRate = snap.downRate || 0;
      const nextTotalUp = snap.totalUpBytes || 0;
      const nextTotalDown = snap.totalDownBytes || 0;

      let trafficHistory = s.trafficHistory;
      if (s.trafficRange === '1m' && snap.latestPoint) {
        const last = s.trafficHistory[s.trafficHistory.length - 1];
        const pt = snap.latestPoint;
        if (!last || last.time !== pt.time || last.up !== pt.up || last.down !== pt.down) {
          trafficHistory = [...s.trafficHistory.slice(-19), pt];
        }
      }

      if (
        s.upRate === nextUpRate &&
        s.downRate === nextDownRate &&
        s.totalUpBytes === nextTotalUp &&
        s.totalDownBytes === nextTotalDown &&
        s.connections === conns &&
        s.activeConnCountByRule === activeConnCountByRule &&
        s.ruleHits === ruleHits &&
        s.trafficHistory === trafficHistory
      ) {
        return s;
      }

      return {
        upRate: nextUpRate,
        downRate: nextDownRate,
        totalUpBytes: nextTotalUp,
        totalDownBytes: nextTotalDown,
        connections: conns,
        activeConnCountByRule,
        ruleHits,
        trafficHistory,
      };
    }),

  setProxyLatency: (res) =>
    set((s) => {
      const testedAt =
        res.lastTestedAt && res.lastTestedAt > 0
          ? res.lastTestedAt
          : Math.floor(Date.now() / 1000);
      const entry: ProxyLatencyEntry = {
        latency: res.latency,
        status: res.status,
        lastTestedAt: testedAt,
        lastError: res.latency > 0 ? '' : res.error || '',
      };
      const prev = s.proxyLatencies[res.id];
      const latencyUnchanged =
        prev &&
        prev.latency === entry.latency &&
        prev.status === entry.status &&
        prev.lastTestedAt === entry.lastTestedAt &&
        prev.lastError === entry.lastError;
      const shouldMarkCompleted = s.trackingTestJob && !s.completedTestIds[res.id];
      if (latencyUnchanged && !shouldMarkCompleted) {
        return s;
      }
      return {
        proxyLatencies: latencyUnchanged
          ? s.proxyLatencies
          : {
              ...s.proxyLatencies,
              [res.id]: entry,
            },
        completedTestIds: shouldMarkCompleted
          ? {
              ...s.completedTestIds,
              [res.id]: true,
            }
          : s.completedTestIds,
      };
    }),

  batchSetProxyLatencies: (items) =>
    set((s) => {
      if (items.length === 0) return s;
      const nowSec = Math.floor(Date.now() / 1000);
      let nextLatencies = s.proxyLatencies;
      let nextCompleted = s.completedTestIds;
      for (const res of items) {
        const testedAt =
          res.lastTestedAt && res.lastTestedAt > 0 ? res.lastTestedAt : nowSec;
        const entry: ProxyLatencyEntry = {
          latency: res.latency,
          status: res.status,
          lastTestedAt: testedAt,
          lastError: res.latency > 0 ? '' : res.error || '',
        };
        const prev = nextLatencies[res.id];
        const latencyUnchanged =
          prev &&
          prev.latency === entry.latency &&
          prev.status === entry.status &&
          prev.lastTestedAt === entry.lastTestedAt &&
          prev.lastError === entry.lastError;
        if (!latencyUnchanged) {
          if (nextLatencies === s.proxyLatencies) {
            nextLatencies = { ...s.proxyLatencies };
          }
          nextLatencies[res.id] = entry;
        }
        if (s.trackingTestJob && !nextCompleted[res.id]) {
          if (nextCompleted === s.completedTestIds) {
            nextCompleted = { ...s.completedTestIds };
          }
          nextCompleted[res.id] = true;
        }
      }
      if (nextLatencies === s.proxyLatencies && nextCompleted === s.completedTestIds) {
        return s;
      }
      return {
        proxyLatencies: nextLatencies,
        completedTestIds: nextCompleted,
      };
    }),

  beginTestJobTracking: () =>
    set({ trackingTestJob: true, completedTestIds: {} }),

  endTestJobTracking: () =>
    set({ trackingTestJob: false, completedTestIds: {} }),

  seedProxyLatencies: (proxies) =>
    set(() => {
      const next: Record<string, ProxyLatencyEntry> = {};
      for (const p of proxies) {
        next[p.id] = {
          latency: p.latency,
          status: p.status,
          lastTestedAt: p.lastTestedAt || 0,
          lastError: p.lastError || '',
        };
      }
      return { proxyLatencies: next };
    }),

  setGraphLatency: (res) =>
    set((s) => {
      const nextProbing = s.probingGraphIds[res.id]
        ? (() => {
            const copy = { ...s.probingGraphIds };
            delete copy[res.id];
            return copy;
          })()
        : s.probingGraphIds;
      return {
        probingGraphIds: nextProbing,
        graphRuntimeStates: {
          ...s.graphRuntimeStates,
          [res.id]: {
            ...(s.graphRuntimeStates[res.id] || { id: res.id, ready: true, latency: 0 }),
            latency: res.latency,
            ...(res.activeNodeId ? { activeNodeId: res.activeNodeId } : {}),
            ...(res.activeTargetId ? { activeTargetId: res.activeTargetId } : {}),
            lastTestedAt: res.lastTestedAt || Math.floor(Date.now() / 1000),
            error: res.latency > 0 ? '' : res.error || '',
          },
        },
      };
    }),

  setGraphProbing: (graphId, probing) =>
    set((s) => {
      if (Boolean(s.probingGraphIds[graphId]) === probing) return s;
      const next = { ...s.probingGraphIds };
      if (probing) {
        next[graphId] = true;
      } else {
        delete next[graphId];
      }
      return { probingGraphIds: next };
    }),

  setGraphRuntimeStates: (next) =>
    set((s) => ({
      graphRuntimeStates:
        typeof next === 'function' ? next(s.graphRuntimeStates) : next,
    })),

  seedRuleHits: (rules) =>
    set((s) => {
      const next: Record<string, number> = { ...s.ruleHits };
      for (const r of rules) {
        next[r.id] = r.hits || 0;
      }
      return { ruleHits: next };
    }),

  setConnections: (conns) =>
    set((s) => {
      const nextActiveByRule = countConnsByRule(conns);
      return {
        connections: conns,
        activeConnCountByRule: shallowEqualNumberMap(
          s.activeConnCountByRule,
          nextActiveByRule
        )
          ? s.activeConnCountByRule
          : nextActiveByRule,
      };
    }),

  setTrafficStats: (stats) => set(stats),
  resetTrafficTotals: () => set({ totalUpBytes: 0, totalDownBytes: 0 }),
  setTrafficRange: (range) => set({ trafficRange: range }),
  setTrafficHistory: (history) => set({ trafficHistory: history }),
  toggleLivePaused: () => set((s) => ({ livePaused: !s.livePaused })),
  setConnLogs: (items, meta) => set({ connLogs: items, connLogMeta: meta }),
  clearConnLogs: () => set({ connLogs: [], connLogMeta: EMPTY_CONN_LOG_META }),
  setConnLogQuery: (next) =>
    set((s) => {
      const resolved = typeof next === 'function' ? next(s.connLogQuery) : next;
      return equalConnLogQuery(s.connLogQuery, resolved) ? s : { connLogQuery: resolved };
    }),
  setDnsLogs: (items, meta) => set({ dnsLogs: items, dnsLogMeta: meta }),
  clearDnsLogs: () => set({ dnsLogs: [], dnsLogMeta: EMPTY_DNS_LOG_META }),
  setDnsLogQuery: (next) =>
    set((s) => {
      const resolved = typeof next === 'function' ? next(s.dnsLogQuery) : next;
      return equalDnsLogQuery(s.dnsLogQuery, resolved) ? s : { dnsLogQuery: resolved };
    }),
  setDnsCache: (items) => set({ dnsCache: items }),
}));

/**
 * Merges live latency results from useTelemetryStore onto the structural proxies list.
 * Only components that actually display or sort by node latency should call this hook,
 * so background latency tests never re-render unrelated pages or open modals.
 */
export function useProxiesWithLatency(
  proxies: ProxyNode[],
  enabled = true,
  throttleMs = 0
): ProxyNode[] {
  const rawLatencies = useTelemetryStore((s) => (enabled ? s.proxyLatencies : null));
  const [throttledLatencies, setThrottledLatencies] = useState(rawLatencies);
  const lastUpdateRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!enabled || !rawLatencies || throttleMs <= 0) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setThrottledLatencies(rawLatencies);
      return;
    }
    const now = Date.now();
    const elapsed = now - lastUpdateRef.current;
    if (elapsed >= throttleMs) {
      lastUpdateRef.current = now;
      setThrottledLatencies(rawLatencies);
      return;
    }
    if (timerRef.current === null) {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        lastUpdateRef.current = Date.now();
        setThrottledLatencies(useTelemetryStore.getState().proxyLatencies);
      }, throttleMs - elapsed);
    }
  }, [enabled, rawLatencies, throttleMs]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const proxyLatencies = throttleMs > 0 ? throttledLatencies : rawLatencies;
  return useMemo(() => {
    if (!enabled || !proxyLatencies) return proxies;
    let changed = false;
    const merged = proxies.map((p) => {
      const live = proxyLatencies[p.id];
      if (!live) return p;
      if (
        p.latency === live.latency &&
        p.status === live.status &&
        (p.lastTestedAt || 0) === live.lastTestedAt &&
        (p.lastError || '') === live.lastError
      ) {
        return p;
      }
      changed = true;
      return {
        ...p,
        latency: live.latency,
        status: live.status,
        lastTestedAt: live.lastTestedAt,
        lastError: live.lastError,
      };
    });
    return changed ? merged : proxies;
  }, [enabled, proxies, proxyLatencies]);
}
