import { Browser, Events } from '@wailsio/runtime';
import * as AppSvc from '../bindings/proxydeck/internal/service/appservice.js';
import * as ProxySvc from '../bindings/proxydeck/internal/service/proxyservice.js';
import * as RuleSvc from '../bindings/proxydeck/internal/service/ruleservice.js';
import * as ConnSvc from '../bindings/proxydeck/internal/service/connectionservice.js';
import * as DNSSvc from '../bindings/proxydeck/internal/service/dnsservice.js';
import * as BackupSvc from '../bindings/proxydeck/internal/service/backupservice.js';
import type {
  ActiveConnection,
  AddSubscriptionRequest,
  AppSettings,
  BackupEnvironmentInfo,
  BackupSnapshotInfo,
  BackupTarget,
  ConnectionLog,
  ConnectionLogPage,
  ConnectionLogQuery,
  DNSCacheEntry,
  DNSConfig,
  DNSLogEntry,
  DNSLogPage,
  DNSLogQuery,
  DNSTestResult,
  GeoDBProgress,
  GeoDBStatus,
  GraphReferences,
  GraphRuntimeState,
  GraphTestOptions,
  GraphTestProgress,
  GraphTestResult,
  ProxyGraph,
  ProxyNode,
  RelatedProcessesResult,
  RoutingRule,
  RuleMatchResult,
  RuntimeInfo,
  StaticDNSRule,
  Subscription,
  SubscriptionRulePatch,
  SubscriptionRulePatchInfo,
  SystemProcess,
  TelemetrySnapshot,
  TrafficPoint,
  UpdateCheckResult,
} from '../types';

export interface LatencyResultItem {
  id: string;
  latency: number;
  status: string;
  error?: string;
  lastTestedAt?: number;
}

export const isWailsRuntime = (): boolean => {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    _wails?: { flags?: unknown; environment?: unknown };
    webkit?: { messageHandlers?: { wails?: unknown } };
  };
  return Boolean(
    w._wails?.flags !== undefined ||
    w._wails?.environment !== undefined ||
    w.webkit?.messageHandlers?.wails ||
    window.location.protocol === 'wails:' ||
    window.location.hostname === 'wails.localhost' ||
    window.location.hostname.endsWith('.wails.localhost')
  );
};

const normRule = (r: RoutingRule): RoutingRule => ({
  ...r,
  processes: Array.isArray(r.processes) ? r.processes : [],
  dests: Array.isArray(r.dests) && r.dests.length > 0 ? r.dests : ['*'],
});

const normGraph = (g: ProxyGraph): ProxyGraph => ({
  ...g,
  nodes: Array.isArray(g.nodes) ? g.nodes : [],
  edges: Array.isArray(g.edges) ? g.edges : [],
});

const normDnsCfg = (c: DNSConfig): DNSConfig => ({
  ...c,
  dohServers: Array.isArray(c.dohServers) ? c.dohServers : [],
});

export const openExternalUrl = async (url: string): Promise<void> => {
  if (!url) return;
  if (isWailsRuntime()) {
    await Browser.OpenURL(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
};

// Re-export typed service wrappers so null Go slices always normalize to [].
export const api = {
  app: {
    getRuntimeInfo: (): Promise<RuntimeInfo> => AppSvc.GetRuntimeInfo() as unknown as Promise<RuntimeInfo>,
    checkForUpdates: (): Promise<UpdateCheckResult> => AppSvc.CheckForUpdates() as unknown as Promise<UpdateCheckResult>,
    getSettings: (): Promise<AppSettings> => AppSvc.GetSettings() as unknown as Promise<AppSettings>,
    saveSettings: (s: AppSettings): Promise<AppSettings> => AppSvc.SaveSettings(s as never) as unknown as Promise<AppSettings>,
    toggleTUN: (enable: boolean): Promise<RuntimeInfo> => AppSvc.ToggleTUN(enable) as unknown as Promise<RuntimeInfo>,
    installHelper: (): Promise<RuntimeInfo> => AppSvc.InstallHelper() as unknown as Promise<RuntimeInfo>,
    uninstallHelper: (): Promise<RuntimeInfo> => AppSvc.UninstallHelper() as unknown as Promise<RuntimeInfo>,
    minimize: () => AppSvc.WindowMinimize(),
    toggleMaximize: () => AppSvc.WindowToggleMaximize(),
    close: () => AppSvc.WindowClose(),
    quit: () => AppSvc.Quit(),
  },
  proxy: {
    list: async (): Promise<ProxyNode[]> => ((await ProxySvc.ListProxies()) || []) as unknown as ProxyNode[],
    listSSHKeys: async (): Promise<string[]> => ((await ProxySvc.ListSSHKeys()) || []) as unknown as string[],
    save: (node: ProxyNode): Promise<ProxyNode> => ProxySvc.SaveProxy(node as never) as unknown as Promise<ProxyNode>,
    remove: (id: string) => ProxySvc.DeleteProxy(id),
    testOne: (id: string): Promise<LatencyResultItem> => ProxySvc.TestLatency(id) as unknown as Promise<LatencyResultItem>,
    testUrl: (proxyId: string, testUrl: string, timeoutSec: number): Promise<LatencyResultItem> =>
      ProxySvc.TestURL(proxyId, testUrl, timeoutSec) as unknown as Promise<LatencyResultItem>,
    testGroup: async (source: string): Promise<LatencyResultItem[]> => ((await ProxySvc.TestGroupLatency(source)) || []) as unknown as LatencyResultItem[],
    testAll: async (): Promise<LatencyResultItem[]> => ((await ProxySvc.TestAllLatency()) || []) as unknown as LatencyResultItem[],
    listSubs: async (): Promise<Subscription[]> => ((await ProxySvc.ListSubscriptions()) || []) as unknown as Subscription[],
    addSub: (req: AddSubscriptionRequest): Promise<Subscription> => ProxySvc.AddSubscription(req as never) as unknown as Promise<Subscription>,
    syncSub: (id: string): Promise<Subscription> => ProxySvc.SyncSubscription(id) as unknown as Promise<Subscription>,
    updateSub: (sub: Subscription): Promise<Subscription> => ProxySvc.UpdateSubscription(sub as never) as unknown as Promise<Subscription>,
    removeSub: (id: string) => ProxySvc.DeleteSubscription(id),
    listGraphs: async (): Promise<ProxyGraph[]> => (((await ProxySvc.ListGraphs()) || []) as unknown as ProxyGraph[]).map(normGraph),
    saveGraph: async (graph: ProxyGraph): Promise<ProxyGraph> => normGraph((await ProxySvc.SaveGraph(graph as never)) as unknown as ProxyGraph),
    removeGraph: (id: string) => ProxySvc.DeleteGraph(id),
    getGraphReferences: async (id: string): Promise<GraphReferences> => {
      const refs = (await ProxySvc.GetGraphReferences(id)) as unknown as GraphReferences;
      return {
        graphIds: Array.isArray(refs?.graphIds) ? refs.graphIds : [],
        graphNames: Array.isArray(refs?.graphNames) ? refs.graphNames : [],
        ruleIds: Array.isArray(refs?.ruleIds) ? refs.ruleIds : [],
        ruleNames: Array.isArray(refs?.ruleNames) ? refs.ruleNames : [],
        subscriptionIds: Array.isArray(refs?.subscriptionIds) ? refs.subscriptionIds : [],
        subscriptionNames: Array.isArray(refs?.subscriptionNames) ? refs.subscriptionNames : [],
        usedByDns: Boolean(refs?.usedByDns),
      };
    },
    getGraphRuntimeStates: async (): Promise<Record<string, GraphRuntimeState>> =>
      ((await ProxySvc.GetGraphRuntimeStates()) || {}) as unknown as Record<string, GraphRuntimeState>,
    testGraph: async (id: string): Promise<GraphTestResult> =>
      (await ProxySvc.TestGraph(id)) as unknown as GraphTestResult,
    testGraphWithOptions: async (id: string, opts: GraphTestOptions): Promise<GraphTestResult> =>
      (await ProxySvc.TestGraphWithOptions(id, opts as never)) as unknown as GraphTestResult,
    cancelGraphTest: (runId: string): Promise<void> => ProxySvc.CancelGraphTest(runId),
    selectSubGroupMember: (subId: string, groupName: string, member: string) =>
      ProxySvc.SelectSubscriptionGroupMember(subId, groupName, member),
  },
  rule: {
    list: async (): Promise<RoutingRule[]> => (((await RuleSvc.ListRules()) || []) as unknown as RoutingRule[]).map(normRule),
    listProcesses: async (): Promise<SystemProcess[]> =>
      ((await RuleSvc.ListRunningProcesses()) || []) as unknown as SystemProcess[],
    expandRelatedProcesses: async (processes: string[]): Promise<RelatedProcessesResult> => {
      const res = (await RuleSvc.ExpandRelatedProcesses(processes)) as unknown as RelatedProcessesResult;
      return {
        processes: Array.isArray(res?.processes) ? res.processes : [],
        added: Array.isArray(res?.added) ? res.added : [],
        matchedPids: res?.matchedPids ?? 0,
      };
    },
    save: async (rule: RoutingRule): Promise<RoutingRule[]> => (((await RuleSvc.SaveRule(rule as never)) || []) as unknown as RoutingRule[]).map(normRule),
    remove: async (id: string): Promise<RoutingRule[]> => (((await RuleSvc.DeleteRule(id)) || []) as unknown as RoutingRule[]).map(normRule),
    reorder: async (ids: string[]): Promise<RoutingRule[]> => (((await RuleSvc.ReorderRules(ids)) || []) as unknown as RoutingRule[]).map(normRule),
    toggle: async (id: string, enabled: boolean): Promise<RoutingRule[]> => (((await RuleSvc.ToggleRule(id, enabled)) || []) as unknown as RoutingRule[]).map(normRule),
    updateTarget: async (id: string, target: string): Promise<RoutingRule[]> => (((await RuleSvc.UpdateRuleTarget(id, target)) || []) as unknown as RoutingRule[]).map(normRule),
    testMatch: async (process: string, domain: string): Promise<RuleMatchResult> => {
      const res = (await RuleSvc.TestMatch(process, domain)) as unknown as RuleMatchResult;
      return res?.rule ? { ...res, rule: normRule(res.rule) } : res;
    },
    getGeoDBStatus: async (): Promise<GeoDBStatus> => (await RuleSvc.GetGeoDBStatus()) as unknown as GeoDBStatus,
    updateGeoDB: async (): Promise<GeoDBStatus> => (await RuleSvc.UpdateGeoDB()) as unknown as GeoDBStatus,
    getSubRulePatch: async (subId: string): Promise<SubscriptionRulePatchInfo> => {
      const info = (await RuleSvc.GetSubscriptionRulePatch(subId)) as unknown as SubscriptionRulePatchInfo;
      return {
        ...info,
        patch: {
          version: info?.patch?.version ?? 1,
          subscriptionId: info?.patch?.subscriptionId || subId,
          updatedAt: info?.patch?.updatedAt,
          overrides: Array.isArray(info?.patch?.overrides) ? info.patch.overrides : [],
          additions: Array.isArray(info?.patch?.additions) ? info.patch.additions : [],
        },
      };
    },
    saveSubRulePatch: async (subId: string, patch: SubscriptionRulePatch): Promise<SubscriptionRulePatchInfo> => {
      const info = (await RuleSvc.SaveSubscriptionRulePatch(subId, patch as never)) as unknown as SubscriptionRulePatchInfo;
      return {
        ...info,
        patch: {
          version: info?.patch?.version ?? 1,
          subscriptionId: info?.patch?.subscriptionId || subId,
          updatedAt: info?.patch?.updatedAt,
          overrides: Array.isArray(info?.patch?.overrides) ? info.patch.overrides : [],
          additions: Array.isArray(info?.patch?.additions) ? info.patch.additions : [],
        },
      };
    },
    resetSubRulePatch: async (subId: string): Promise<SubscriptionRulePatchInfo> => {
      const info = (await RuleSvc.ResetSubscriptionRulePatch(subId)) as unknown as SubscriptionRulePatchInfo;
      return {
        ...info,
        patch: {
          version: info?.patch?.version ?? 1,
          subscriptionId: info?.patch?.subscriptionId || subId,
          updatedAt: info?.patch?.updatedAt,
          overrides: Array.isArray(info?.patch?.overrides) ? info.patch.overrides : [],
          additions: Array.isArray(info?.patch?.additions) ? info.patch.additions : [],
        },
      };
    },
  },
  conn: {
    listActive: async (): Promise<ActiveConnection[]> => ((await ConnSvc.ListActive()) || []) as unknown as ActiveConnection[],
    close: (id: string) => ConnSvc.CloseConnection(id),
    closeAll: () => ConnSvc.CloseAll(),
    killProcess: (pid: number) => ConnSvc.KillProcess(pid),
    listLogs: async (): Promise<ConnectionLog[]> => ((await ConnSvc.ListLogs()) || []) as unknown as ConnectionLog[],
    queryLogs: async (q: ConnectionLogQuery): Promise<ConnectionLogPage> => {
      const res = (await ConnSvc.QueryLogs(q as never)) as unknown as ConnectionLogPage;
      return {
        items: res?.items || [],
        total: res?.total ?? 0,
        groupTotal: res?.groupTotal ?? 0,
        allTotal: res?.allTotal ?? 0,
        blockedCount: res?.blockedCount ?? 0,
        proxyCount: res?.proxyCount ?? 0,
        directCount: res?.directCount ?? 0,
      };
    },
    clearLogs: () => ConnSvc.ClearLogs(),
    getHistory: async (rangeKey: string): Promise<TrafficPoint[]> => ((await ConnSvc.GetTrafficHistory(rangeKey)) || []) as unknown as TrafficPoint[],
    resetTrafficStats: () => ConnSvc.ResetTrafficStats(),
  },
  dns: {
    getConfig: async (): Promise<DNSConfig> => normDnsCfg((await DNSSvc.GetConfig()) as unknown as DNSConfig),
    saveConfig: async (cfg: DNSConfig): Promise<DNSConfig> => normDnsCfg((await DNSSvc.SaveConfig(cfg as never)) as unknown as DNSConfig),
    setMode: async (mode: string): Promise<DNSConfig> => normDnsCfg((await DNSSvc.SetMode(mode)) as unknown as DNSConfig),
    addDoh: async (name: string, url: string): Promise<DNSConfig> => normDnsCfg((await DNSSvc.AddDohServer(name, url)) as unknown as DNSConfig),
    deleteDoh: async (id: string): Promise<DNSConfig> => normDnsCfg((await DNSSvc.DeleteDohServer(id)) as unknown as DNSConfig),
    testResolve: async (domain: string, qtype: string, cfg: DNSConfig): Promise<DNSTestResult> => {
      const res = (await DNSSvc.TestResolve(domain, qtype, cfg as never)) as unknown as DNSTestResult;
      return {
        ...res,
        answers: Array.isArray(res?.answers) ? res.answers : [],
      };
    },
    listLogs: async (): Promise<DNSLogEntry[]> => ((await DNSSvc.ListLogs()) || []) as unknown as DNSLogEntry[],
    queryLogs: async (q: DNSLogQuery): Promise<DNSLogPage> => {
      const res = (await DNSSvc.QueryLogs(q as never)) as unknown as DNSLogPage;
      return {
        items: res?.items || [],
        total: res?.total ?? 0,
        allTotal: res?.allTotal ?? 0,
      };
    },
    clearLogs: () => DNSSvc.ClearLogs(),
    listCache: async (): Promise<DNSCacheEntry[]> => ((await DNSSvc.ListCache()) || []) as unknown as DNSCacheEntry[],
    editCache: (domain: string, ip: string, ttl: number) => DNSSvc.EditCacheEntry(domain, ip, ttl),
    deleteCache: (domain: string) => DNSSvc.DeleteCacheEntry(domain),
    clearCache: () => DNSSvc.ClearCache(),
    listStatic: async (): Promise<StaticDNSRule[]> => ((await DNSSvc.ListStatic()) || []) as unknown as StaticDNSRule[],
    addStatic: async (rule: StaticDNSRule): Promise<StaticDNSRule[]> => ((await DNSSvc.AddStatic(rule as never)) || []) as unknown as StaticDNSRule[],
    updateStatic: async (rule: StaticDNSRule): Promise<StaticDNSRule[]> => ((await DNSSvc.UpdateStatic(rule as never)) || []) as unknown as StaticDNSRule[],
    toggleStatic: async (id: string, enabled: boolean): Promise<StaticDNSRule[]> => ((await DNSSvc.ToggleStatic(id, enabled)) || []) as unknown as StaticDNSRule[],
    deleteStatic: async (id: string): Promise<StaticDNSRule[]> => ((await DNSSvc.DeleteStatic(id)) || []) as unknown as StaticDNSRule[],
    listExcluded: async (): Promise<string[]> => ((await DNSSvc.ListExcluded()) || []) as string[],
    addExcluded: async (pattern: string): Promise<string[]> => ((await DNSSvc.AddExcluded(pattern)) || []) as string[],
    removeExcluded: async (pattern: string): Promise<string[]> => ((await DNSSvc.RemoveExcluded(pattern)) || []) as string[],
  },
  backup: {
    getEnvironmentInfo: async (): Promise<BackupEnvironmentInfo> =>
      (await BackupSvc.GetEnvironmentInfo()) as unknown as BackupEnvironmentInfo,
    listTargets: async (): Promise<BackupTarget[]> =>
      ((await BackupSvc.ListTargets()) || []) as unknown as BackupTarget[],
    saveTarget: async (target: BackupTarget): Promise<BackupTarget[]> =>
      ((await BackupSvc.SaveTarget(target as never)) || []) as unknown as BackupTarget[],
    toggleTarget: async (id: string, enabled: boolean): Promise<BackupTarget[]> =>
      ((await BackupSvc.ToggleTarget(id, enabled)) || []) as unknown as BackupTarget[],
    deleteTarget: async (id: string): Promise<BackupTarget[]> =>
      ((await BackupSvc.DeleteTarget(id)) || []) as unknown as BackupTarget[],
    testTarget: (target: BackupTarget): Promise<void> =>
      BackupSvc.TestTarget(target as never),
    upload: async (targetId: string): Promise<BackupSnapshotInfo> =>
      (await BackupSvc.UploadBackup(targetId)) as unknown as BackupSnapshotInfo,
    listSnapshots: async (targetId: string): Promise<BackupSnapshotInfo[]> =>
      ((await BackupSvc.ListSnapshots(targetId)) || []) as unknown as BackupSnapshotInfo[],
    restore: async (targetId: string, key: string): Promise<void> => {
      await BackupSvc.RestoreBackup(targetId, key);
    },
    deleteSnapshot: (targetId: string, key: string): Promise<void> =>
      BackupSvc.DeleteSnapshot(targetId, key),
  },
  subscribeBackupUpdated: (cb: (targets: BackupTarget[]) => void): (() => void) => {
    try {
      return Events.On('backup:updated', (evt: { data: BackupTarget[] }) => {
        if (Array.isArray(evt?.data)) cb(evt.data);
      });
    } catch {
      return () => {};
    }
  },
  subscribeTelemetry: (cb: (snap: TelemetrySnapshot) => void): (() => void) => {
    try {
      return Events.On('telemetry:snapshot', (evt: { data: TelemetrySnapshot }) => {
        if (evt?.data) cb(evt.data);
      });
    } catch {
      return () => {};
    }
  },
  subscribeProxyLatency: (cb: (res: LatencyResultItem) => void): (() => void) => {
    try {
      return Events.On('proxy:latency', (evt: { data: LatencyResultItem }) => {
        if (evt?.data) cb(evt.data);
      });
    } catch {
      return () => {};
    }
  },
  subscribeGraphLatency: (cb: (res: GraphTestResult) => void): (() => void) => {
    try {
      return Events.On('graph:latency', (evt: { data: GraphTestResult }) => {
        if (evt?.data) cb(evt.data);
      });
    } catch {
      return () => {};
    }
  },
  subscribeGraphTestProgress: (cb: (ev: GraphTestProgress) => void): (() => void) => {
    try {
      return Events.On('graph:test-progress', (evt: { data: GraphTestProgress }) => {
        if (evt?.data) cb(evt.data);
      });
    } catch {
      return () => {};
    }
  },
  subscribeGeoDBProgress: (cb: (progress: GeoDBProgress) => void): (() => void) => {
    try {
      return Events.On('geodb:progress', (evt: { data: GeoDBProgress }) => {
        if (evt?.data) cb(evt.data);
      });
    } catch {
      return () => {};
    }
  },
  subscribeWindowFullscreen: (cb: (fullscreen: boolean) => void): (() => void) => {
    try {
      return Events.On('window:fullscreen', (evt: { data: boolean }) => {
        if (typeof evt?.data === 'boolean') cb(evt.data);
      });
    } catch {
      return () => {};
    }
  },
};
