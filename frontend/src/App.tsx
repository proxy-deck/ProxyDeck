import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { System, Window } from '@wailsio/runtime';
import { AppProvider, useApp, useThemeToken } from './components/ui';
import { api, isWailsRuntime } from './api/client';
import { TitleBar } from './components/TitleBar';
import { SubNavBar, type SubNavItem } from './components/SubNavBar';
import { TunStoppedBanner } from './components/TunStoppedBanner';
import { ProxyPoolView } from './views/ProxyPoolView';
import { RuleModal } from './views/RuleModal';
import { flagFontFamily, flagFontStack } from './constants/flagFonts';
import { useConfigStore, useProxiesWithLatency, useTelemetryStore, useUIStore } from './stores';
import { useI18n } from './i18n';

const RulesView = lazy(() =>
  import('./views/RulesView').then((m) => ({ default: m.RulesView }))
);
const ConnectionsView = lazy(() =>
  import('./views/ConnectionsView').then((m) => ({ default: m.ConnectionsView }))
);
const DnsView = lazy(() =>
  import('./views/DnsView').then((m) => ({ default: m.DnsView }))
);
const SettingsView = lazy(() =>
  import('./views/SettingsView').then((m) => ({ default: m.SettingsView }))
);

const ViewLoadingFallback: React.FC = () => {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  return (
    <div className="flex-1 min-h-0 flex items-center justify-center text-xs text-[var(--muted-foreground)]">
      {t('common.loadView')}
    </div>
  );
};
import type {
  ConnectionsSubTab,
  DnsSubTab,
  GraphTestOptions,
  ProxyGraph,
  ProxyNode,
  ProxyPoolSubTab,
  RoutingRule,
  Subscription,
} from './types';

const formatErr = (err: unknown) => (err instanceof Error ? err.message : String(err));

const isHelperReinstallError = (msg?: string) =>
  Boolean(
    msg &&
      (msg.includes('HELPER_REINSTALL_REQUIRED') ||
        msg.includes('客户端签名校验失败') ||
        msg.includes('客户端路径校验失败') ||
        msg.includes('未授权访问后台守护服务'))
  );

/** Polls SQLite connection/DNS logs only while the relevant sub-tab is active, isolated from ProxyDeckShell. */
const TelemetryLogPoller: React.FC = () => {
  const activeNav = useUIStore((s) => s.activeNav);
  const connSubTab = useUIStore((s) => s.connSubTab);
  const dnsSubTab = useUIStore((s) => s.dnsSubTab);
  const connLogQuery = useTelemetryStore((s) => s.connLogQuery);
  const dnsLogQuery = useTelemetryStore((s) => s.dnsLogQuery);

  const shouldPollConnLogs = activeNav === 'connections' && connSubTab === 'logs';
  const shouldPollDnsLogs = activeNav === 'dns' && dnsSubTab === 'logs';
  const shouldPollDnsCache = activeNav === 'dns' && dnsSubTab === 'cache';

  useEffect(() => {
    if (!isWailsRuntime()) return;
    if (!shouldPollConnLogs && !shouldPollDnsLogs && !shouldPollDnsCache) return;
    let cancelled = false;
    let connInFlight = false;
    let dnsLogInFlight = false;
    let dnsCacheInFlight = false;
    const refresh = () => {
      const tel = useTelemetryStore.getState();
      if (shouldPollConnLogs && !connInFlight) {
        connInFlight = true;
        api.conn
          .queryLogs(connLogQuery)
          .then((page) => {
            if (!cancelled) {
              tel.setConnLogs(page.items, {
                total: page.total,
                groupTotal: page.groupTotal ?? 0,
                allTotal: page.allTotal,
                blockedCount: page.blockedCount,
                proxyCount: page.proxyCount,
                directCount: page.directCount,
              });
            }
          })
          .catch(() => {})
          .finally(() => {
            connInFlight = false;
          });
      }
      if (shouldPollDnsLogs && !dnsLogInFlight) {
        dnsLogInFlight = true;
        api.dns
          .queryLogs(dnsLogQuery)
          .then((page) => {
            if (!cancelled) {
              tel.setDnsLogs(page.items, { total: page.total, allTotal: page.allTotal });
            }
          })
          .catch(() => {})
          .finally(() => {
            dnsLogInFlight = false;
          });
      }
      if (shouldPollDnsCache && !dnsCacheInFlight) {
        dnsCacheInFlight = true;
        api.dns
          .listCache()
          .then((items) => {
            if (!cancelled) tel.setDnsCache(items);
          })
          .catch(() => {})
          .finally(() => {
            dnsCacheInFlight = false;
          });
      }
    };
    refresh();
    const timer = window.setInterval(refresh, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [shouldPollConnLogs, shouldPollDnsLogs, shouldPollDnsCache, connLogQuery, dnsLogQuery]);

  return null;
};

/** Sub-nav bar isolated from ProxyDeckShell so telemetry count ticks never re-render the shell. */
const AppSubNavBar: React.FC = () => {
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const activeNav = useUIStore((s) => s.activeNav);
  const proxySubTab = useUIStore((s) => s.proxySubTab);
  const connSubTab = useUIStore((s) => s.connSubTab);
  const dnsSubTab = useUIStore((s) => s.dnsSubTab);
  const setProxySubTab = useUIStore((s) => s.setProxySubTab);
  const setConnSubTab = useUIStore((s) => s.setConnSubTab);
  const setDnsSubTab = useUIStore((s) => s.setDnsSubTab);
  const bumpProxyGraphResetSeq = useUIStore((s) => s.bumpProxyGraphResetSeq);

  const primaryColor = useConfigStore((s) => s.settings.primaryColor);
  const subscriptions = useConfigStore((s) => s.subscriptions);
  const proxiesCount = useConfigStore((s) => s.proxies.length);
  const proxyGraphsCount = useConfigStore((s) => s.proxyGraphs.length);
  const rulesCount = useConfigStore((s) => s.rules.length);
  const staticDnsCount = useConfigStore((s) => s.staticDns.length);
  const excludedDomainsCount = useConfigStore((s) => s.excludedDomains.length);

  // Only subscribe to high-frequency counts when on their respective tabs.
  const activeConnCount = useTelemetryStore((s) =>
    activeNav === 'connections' ? s.connections.length : 0
  );
  const connLogAllTotal = useTelemetryStore((s) =>
    activeNav === 'connections' ? s.connLogMeta.allTotal : 0
  );
  const dnsLogAllTotal = useTelemetryStore((s) =>
    activeNav === 'dns' ? s.dnsLogMeta.allTotal : 0
  );
  const dnsCacheCount = useTelemetryStore((s) =>
    activeNav === 'dns' ? s.dnsCache.length : 0
  );

  const subNav = useMemo<{
    items: SubNavItem[];
    activeKey: string;
    onSelect: (key: string) => void;
  } | null>(() => {
    if (activeNav === 'proxies') {
      return {
        items: [
          { key: 'subs', label: t('subnav.subs'), count: subscriptions.length },
          { key: 'nodes', label: t('subnav.nodes'), count: proxiesCount },
          { key: 'groups', label: t('subnav.groups'), count: proxyGraphsCount },
        ],
        activeKey: proxySubTab,
        onSelect: (key) => {
          if (key === 'groups' && proxySubTab === 'groups') {
            bumpProxyGraphResetSeq();
            return;
          }
          setProxySubTab(key as ProxyPoolSubTab);
        },
      };
    }
    if (activeNav === 'rules') {
      return {
        items: [{ key: 'rules', label: t('subnav.rules'), count: rulesCount }],
        activeKey: 'rules',
        onSelect: () => {},
      };
    }
    if (activeNav === 'connections') {
      return {
        items: [
          { key: 'active', label: t('subnav.connActive'), count: activeConnCount },
          { key: 'logs', label: t('subnav.connLogs'), count: connLogAllTotal },
        ],
        activeKey: connSubTab,
        onSelect: (key) => setConnSubTab(key as ConnectionsSubTab),
      };
    }
    if (activeNav === 'dns') {
      return {
        items: [
          { key: 'logs', label: t('subnav.dnsLogs'), count: dnsLogAllTotal },
          { key: 'cache', label: t('subnav.dnsCache'), count: dnsCacheCount },
          { key: 'static', label: t('subnav.dnsStatic'), count: staticDnsCount },
          { key: 'exclude', label: t('subnav.dnsExclude'), count: excludedDomainsCount },
        ],
        activeKey: dnsSubTab,
        onSelect: (key) => setDnsSubTab(key as DnsSubTab),
      };
    }
    return null;
  }, [
    activeNav,
    proxySubTab,
    connSubTab,
    dnsSubTab,
    subscriptions.length,
    proxiesCount,
    proxyGraphsCount,
    rulesCount,
    activeConnCount,
    connLogAllTotal,
    dnsLogAllTotal,
    dnsCacheCount,
    staticDnsCount,
    excludedDomainsCount,
    bumpProxyGraphResetSeq,
    setProxySubTab,
    setConnSubTab,
    setDnsSubTab,
    t,
  ]);

  if (!subNav) return null;
  return (
    <SubNavBar
      key={activeNav}
      items={subNav.items}
      activeKey={subNav.activeKey}
      primaryColor={primaryColor}
      onSelect={subNav.onSelect}
    />
  );
};

/** Connects ProxyPoolView to live proxyLatencies & graphRuntimeStates without re-rendering ProxyDeckShell. */
const ConnectedProxyPoolView: React.FC<
  Omit<React.ComponentProps<typeof ProxyPoolView>, 'proxies' | 'graphRuntimeStates' | 'probingGraphIds'> & {
    isActive: boolean;
  }
> = ({ isActive, ...props }) => {
  const baseProxies = useConfigStore((s) => s.proxies);
  const needsLiveLatency = isActive && props.activeTab === 'nodes';
  const proxies = useProxiesWithLatency(baseProxies, needsLiveLatency, 400);
  const graphRuntimeStates = useTelemetryStore((s) =>
    isActive && props.activeTab === 'groups' ? s.graphRuntimeStates : EMPTY_GRAPH_RUNTIME_STATES
  );
  const probingGraphIds = useTelemetryStore((s) =>
    isActive && props.activeTab === 'groups' ? s.probingGraphIds : EMPTY_PROBING_GRAPH_IDS
  );
  return (
    <ProxyPoolView
      {...props}
      proxies={proxies}
      graphRuntimeStates={graphRuntimeStates}
      probingGraphIds={probingGraphIds}
    />
  );
};

const EMPTY_GRAPH_RUNTIME_STATES: Record<string, import('./types').GraphRuntimeState> = {};
const EMPTY_PROBING_GRAPH_IDS: Record<string, boolean> = {};
const EMPTY_CONNECTIONS: import('./types').ActiveConnection[] = [];
const EMPTY_TRAFFIC_HISTORY: import('./types').TrafficPoint[] = [];
const EMPTY_CONN_LOGS: import('./types').ConnectionLog[] = [];
const EMPTY_DNS_LOGS: import('./types').DNSLogEntry[] = [];
const EMPTY_DNS_CACHE: import('./types').DNSCacheEntry[] = [];
const EMPTY_DNS_LOG_META = { total: 0, allTotal: 0 };
const EMPTY_CONN_LOG_META = {
  total: 0,
  groupTotal: 0,
  allTotal: 0,
  blockedCount: 0,
  proxyCount: 0,
  directCount: 0,
};

/** Connects ConnectionsView to high-frequency telemetry without re-rendering ProxyDeckShell. */
const ConnectedConnectionsView: React.FC<{
  isActive: boolean;
  resolveTargetLabel: (id: string) => string;
  resolveTargetColor: (id: string) => string;
}> = ({ isActive, resolveTargetLabel, resolveTargetColor }) => {
  const { message } = useApp();
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const activeTab = useUIStore((s) => s.connSubTab);
  const setPresetRuleDraft = useUIStore((s) => s.setPresetRuleDraft);
  const dnsMode = useConfigStore((s) => s.dnsConfig.mode);
  const primaryColor = useConfigStore((s) => s.settings.primaryColor);

  const connections = useTelemetryStore((s) => (isActive ? s.connections : EMPTY_CONNECTIONS));
  const upRate = useTelemetryStore((s) => (isActive ? s.upRate : 0));
  const downRate = useTelemetryStore((s) => (isActive ? s.downRate : 0));
  const totalUpBytes = useTelemetryStore((s) => (isActive ? s.totalUpBytes : 0));
  const totalDownBytes = useTelemetryStore((s) => (isActive ? s.totalDownBytes : 0));
  const trafficRange = useTelemetryStore((s) => s.trafficRange);
  const trafficHistory = useTelemetryStore((s) => (isActive ? s.trafficHistory : EMPTY_TRAFFIC_HISTORY));
  const livePaused = useTelemetryStore((s) => s.livePaused);
  const connLogs = useTelemetryStore((s) => (isActive ? s.connLogs : EMPTY_CONN_LOGS));
  const connLogMeta = useTelemetryStore((s) => (isActive ? s.connLogMeta : EMPTY_CONN_LOG_META));
  const toggleLivePaused = useTelemetryStore((s) => s.toggleLivePaused);
  const setTrafficRange = useTelemetryStore((s) => s.setTrafficRange);
  const setTrafficHistory = useTelemetryStore((s) => s.setTrafficHistory);
  const setConnections = useTelemetryStore((s) => s.setConnections);
  const setConnLogs = useTelemetryStore((s) => s.setConnLogs);
  const setConnLogQuery = useTelemetryStore((s) => s.setConnLogQuery);
  const clearConnLogs = useTelemetryStore((s) => s.clearConnLogs);
  const resetTrafficTotals = useTelemetryStore((s) => s.resetTrafficTotals);
  const rangeReqIdRef = useRef(0);
  const hasFetchedRef = useRef(false);

  // Lazy-load traffic history & active connections once on first visit to Connections view.
  useEffect(() => {
    if (!isActive || hasFetchedRef.current || !isWailsRuntime()) return;
    hasFetchedRef.current = true;
    let cancelled = false;
    api.conn
      .getHistory(trafficRange)
      .then((hist) => {
        if (!cancelled) setTrafficHistory(hist);
      })
      .catch(() => {});
    api.conn
      .listActive()
      .then((conns) => {
        if (!cancelled) setConnections(conns);
      })
      .catch(() => {});
    api.conn
      .queryLogs(useTelemetryStore.getState().connLogQuery)
      .then((page) => {
        if (!cancelled) {
          setConnLogs(page.items, {
            total: page.total,
            groupTotal: page.groupTotal ?? 0,
            allTotal: page.allTotal,
            blockedCount: page.blockedCount,
            proxyCount: page.proxyCount,
            directCount: page.directCount,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // Only fetch once when first entering the Connections tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isActive]);

  const handleChangeRange = useCallback(
    async (range: string) => {
      const reqId = ++rangeReqIdRef.current;
      setTrafficRange(range);
      if (isWailsRuntime()) {
        try {
          const hist = await api.conn.getHistory(range);
          if (rangeReqIdRef.current === reqId) {
            setTrafficHistory(hist);
          }
        } catch (err) {
          if (rangeReqIdRef.current === reqId) {
            message.error(formatErr(err));
          }
        }
      }
    },
    [message, setTrafficHistory, setTrafficRange]
  );

  return (
    <ConnectionsView
      activeTab={activeTab}
      connections={connections}
      dnsMode={dnsMode}
      upRate={upRate}
      downRate={downRate}
      totalUpBytes={totalUpBytes}
      totalDownBytes={totalDownBytes}
      trafficRange={trafficRange}
      trafficHistory={trafficHistory}
      livePaused={livePaused}
      primaryColor={primaryColor}
      onTogglePause={toggleLivePaused}
      onChangeRange={handleChangeRange}
      onResetTrafficStats={async () => {
        try {
          if (isWailsRuntime()) await api.conn.resetTrafficStats();
          resetTrafficTotals();
          message.info(t('conn.resetStatsDone'));
        } catch (err) {
          message.error(t('conn.resetStatsFailed', { error: formatErr(err) }));
        }
      }}
      onCloseConn={async (id) => {
        try {
          if (isWailsRuntime()) {
            await api.conn.close(id);
            setConnections(await api.conn.listActive());
          }
          message.info(t('app.connClosed'));
        } catch (err) {
          message.error(t('app.connCloseFailed', { error: formatErr(err) }));
        }
      }}
      onCloseAll={async () => {
        try {
          if (isWailsRuntime()) {
            await api.conn.closeAll();
            setConnections([]);
          }
          message.info(t('app.connClosedAll'));
        } catch (err) {
          message.error(t('app.connCloseAllFailed', { error: formatErr(err) }));
        }
      }}
      onKillProcess={async (conn) => {
        if (isWailsRuntime()) {
          try {
            const closed = await api.conn.killProcess(conn.pid);
            setConnections(await api.conn.listActive());
            message.info(t('app.procKilled', { process: conn.process, pid: conn.pid, closed }));
          } catch (err) {
            message.error(t('app.procKillFailed', { error: String(err) }));
          }
        }
      }}
      onQuickAddRule={(conn) => {
        setPresetRuleDraft({
          name: `${conn.process || conn.domain} → ${conn.domain}`,
          processes: conn.process ? [conn.process] : [],
          dests: [conn.domain],
          target: conn.target,
          note: '',
        });
      }}
      resolveTargetLabel={resolveTargetLabel}
      resolveTargetColor={resolveTargetColor}
      logs={connLogs}
      totalLogCount={connLogMeta.total}
      groupTotal={connLogMeta.groupTotal}
      allTotalLogCount={connLogMeta.allTotal}
      blockedCount={connLogMeta.blockedCount}
      proxyCount={connLogMeta.proxyCount}
      directCount={connLogMeta.directCount}
      onLogQueryChange={setConnLogQuery}
      onClearLogs={async () => {
        try {
          if (isWailsRuntime()) await api.conn.clearLogs();
          clearConnLogs();
          message.info(t('app.connLogsCleared'));
        } catch (err) {
          message.error(t('app.connLogsClearFailed', { error: formatErr(err) }));
        }
      }}
      onQuickAddLogRule={(log, mode) => {
        setPresetRuleDraft({
          name: mode === 'DOMAIN' ? `${log.process} → ${log.domain}` : t('app.allowProcessRule', { process: log.process }),
          processes: [log.process],
          dests: mode === 'DOMAIN' ? [log.domain] : [],
          note: '',
        });
      }}
    />
  );
};

/** Connects DnsView to high-frequency DNS logs/cache without re-rendering ProxyDeckShell. */
const ConnectedDnsView: React.FC<{ isActive: boolean }> = ({ isActive }) => {
  const { message } = useApp();
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const activeTab = useUIStore((s) => s.dnsSubTab);
  const dnsConfig = useConfigStore((s) => s.dnsConfig);
  const staticDns = useConfigStore((s) => s.staticDns);
  const excludedDomains = useConfigStore((s) => s.excludedDomains);
  const setDnsConfig = useConfigStore((s) => s.setDnsConfig);
  const setStaticDns = useConfigStore((s) => s.setStaticDns);
  const setExcludedDomains = useConfigStore((s) => s.setExcludedDomains);

  const dnsLogs = useTelemetryStore((s) => (isActive ? s.dnsLogs : EMPTY_DNS_LOGS));
  const dnsLogMeta = useTelemetryStore((s) => (isActive ? s.dnsLogMeta : EMPTY_DNS_LOG_META));
  const dnsCache = useTelemetryStore((s) => (isActive ? s.dnsCache : EMPTY_DNS_CACHE));
  const setDnsLogQuery = useTelemetryStore((s) => s.setDnsLogQuery);
  const clearDnsLogs = useTelemetryStore((s) => s.clearDnsLogs);
  const setDnsCache = useTelemetryStore((s) => s.setDnsCache);

  return (
    <DnsView
      activeTab={activeTab}
      dnsConfig={dnsConfig}
      dnsLogs={dnsLogs}
      dnsLogTotal={dnsLogMeta.total}
      dnsLogAllTotal={dnsLogMeta.allTotal}
      onLogQueryChange={setDnsLogQuery}
      dnsCache={dnsCache}
      staticDns={staticDns}
      excludedDomains={excludedDomains}
      onSetMode={async (mode) => {
        try {
          if (isWailsRuntime()) {
            setDnsConfig(await api.dns.setMode(mode));
            setDnsCache(await api.dns.listCache());
          } else {
            setDnsConfig((prev) => ({ ...prev, mode }));
          }
          message.success(mode === 'fake-ip' ? t('app.dnsModeFakeIp') : t('app.dnsModeLocalDoh'));
        } catch (err) {
          message.error(t('app.dnsModeSwitchFailed', { error: formatErr(err) }));
        }
      }}
      onClearLogs={async () => {
        try {
          if (isWailsRuntime()) await api.dns.clearLogs();
          clearDnsLogs();
          message.info(t('app.dnsLogsCleared'));
        } catch (err) {
          message.error(t('app.dnsLogsClearFailed', { error: formatErr(err) }));
        }
      }}
      onEditCache={async (domain, ip, ttl) => {
        try {
          if (isWailsRuntime()) {
            await api.dns.editCache(domain, ip, ttl);
            setDnsCache(await api.dns.listCache());
          }
          message.success(t('app.dnsCacheUpdated'));
        } catch (err) {
          message.error(t('app.dnsCacheUpdateFailed', { error: formatErr(err) }));
          throw err;
        }
      }}
      onDeleteCache={async (domain) => {
        try {
          if (isWailsRuntime()) {
            await api.dns.deleteCache(domain);
            setDnsCache(await api.dns.listCache());
          }
          message.info(
            dnsConfig.mode === 'fake-ip'
              ? t('app.dnsCacheRemovedFakeIp', { domain })
              : t('app.dnsCacheRemoved', { domain })
          );
        } catch (err) {
          message.error(t('app.dnsCacheRemoveFailed', { error: formatErr(err) }));
        }
      }}
      onClearCache={async () => {
        try {
          if (isWailsRuntime()) await api.dns.clearCache();
          setDnsCache([]);
          message.info(
            dnsConfig.mode === 'fake-ip'
              ? t('app.dnsCacheClearedFakeIp')
              : t('app.dnsCacheCleared')
          );
        } catch (err) {
          message.error(t('app.dnsCacheClearFailed', { error: formatErr(err) }));
        }
      }}
      onAddStatic={async (rule) => {
        try {
          if (isWailsRuntime()) {
            setStaticDns(await api.dns.addStatic(rule));
          }
          message.success(t('app.staticDnsAdded'));
        } catch (err) {
          message.error(t('app.staticDnsAddFailed', { error: formatErr(err) }));
          throw err;
        }
      }}
      onUpdateStatic={async (rule) => {
        try {
          if (isWailsRuntime()) {
            setStaticDns(await api.dns.updateStatic(rule));
          } else {
            setStaticDns((prev) =>
              prev.map((item) =>
                item.id === rule.id
                  ? { ...item, domain: rule.domain, ip: rule.ip, remark: rule.remark }
                  : item
              )
            );
          }
          message.success(t('app.staticDnsUpdated'));
        } catch (err) {
          message.error(t('app.staticDnsUpdateFailed', { error: formatErr(err) }));
          throw err;
        }
      }}
      onToggleStatic={async (id, enabled) => {
        try {
          if (isWailsRuntime()) {
            setStaticDns(await api.dns.toggleStatic(id, enabled));
          }
        } catch (err) {
          message.error(t('app.staticDnsToggleFailed', { error: formatErr(err) }));
        }
      }}
      onDeleteStatic={async (id) => {
        try {
          if (isWailsRuntime()) {
            setStaticDns(await api.dns.deleteStatic(id));
          }
          message.info(t('app.staticDnsDeleted'));
        } catch (err) {
          message.error(t('app.staticDnsDeleteFailed', { error: formatErr(err) }));
        }
      }}
      onAddExcluded={async (pat) => {
        try {
          if (isWailsRuntime()) {
            setExcludedDomains(await api.dns.addExcluded(pat));
          }
          message.success(t('app.excludedAdded', { pattern: pat }));
        } catch (err) {
          message.error(t('app.excludedAddFailed', { error: formatErr(err) }));
          throw err;
        }
      }}
      onRemoveExcluded={async (pat) => {
        try {
          if (isWailsRuntime()) {
            setExcludedDomains(await api.dns.removeExcluded(pat));
          }
          message.info(t('app.excludedRemoved', { pattern: pat }));
        } catch (err) {
          message.error(t('app.excludedRemoveFailed', { error: formatErr(err) }));
        }
      }}
    />
  );
};

const ProxyDeckShell: React.FC = () => {
  const { message, modal } = useApp();
  const { token } = useThemeToken();
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;

  const activeNav = useUIStore((s) => s.activeNav);
  const proxySubTab = useUIStore((s) => s.proxySubTab);
  const proxyGraphResetSeq = useUIStore((s) => s.proxyGraphResetSeq);
  const tunLoading = useUIStore((s) => s.tunLoading);
  const helperAction = useUIStore((s) => s.helperAction);
  const presetRuleDraft = useUIStore((s) => s.presetRuleDraft);
  const highlightedRuleId = useUIStore((s) => s.highlightedRuleId);
  const isFullscreen = useUIStore((s) => s.isFullscreen);

  const setActiveNav = useUIStore((s) => s.setActiveNav);
  const setProxySubTab = useUIStore((s) => s.setProxySubTab);
  const setConnSubTab = useUIStore((s) => s.setConnSubTab);
  const setTunLoading = useUIStore((s) => s.setTunLoading);
  const setHelperAction = useUIStore((s) => s.setHelperAction);
  const setPresetRuleDraft = useUIStore((s) => s.setPresetRuleDraft);
  const setHighlightedRuleId = useUIStore((s) => s.setHighlightedRuleId);
  const setIsFullscreen = useUIStore((s) => s.setIsFullscreen);

  const runtimeInfo = useConfigStore((s) => s.runtimeInfo);
  const runtimeLoaded = useConfigStore((s) => s.runtimeLoaded);
  const settings = useConfigStore((s) => s.settings);
  const proxies = useConfigStore((s) => s.proxies);
  const subscriptions = useConfigStore((s) => s.subscriptions);
  const proxyGraphs = useConfigStore((s) => s.proxyGraphs);
  const rules = useConfigStore((s) => s.rules);
  const dnsConfig = useConfigStore((s) => s.dnsConfig);

  const setRuntimeInfo = useConfigStore((s) => s.setRuntimeInfo);
  const setRuntimeLoaded = useConfigStore((s) => s.setRuntimeLoaded);
  const setSettings = useConfigStore((s) => s.setSettings);
  const setProxies = useConfigStore((s) => s.setProxies);
  const setSubscriptions = useConfigStore((s) => s.setSubscriptions);
  const setProxyGraphs = useConfigStore((s) => s.setProxyGraphs);
  const setRules = useConfigStore((s) => s.setRules);
  const setDnsConfig = useConfigStore((s) => s.setDnsConfig);
  const setStaticDns = useConfigStore((s) => s.setStaticDns);
  const setExcludedDomains = useConfigStore((s) => s.setExcludedDomains);

  const clearHighlightedRule = useCallback(() => setHighlightedRuleId(null), [setHighlightedRuleId]);

  const loadAll = useCallback(async () => {
    const tel = useTelemetryStore.getState();
    if (!isWailsRuntime()) {
      if ((import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) {
        const { buildDevMockData } = await import('./constants/devMockData');
        const mock = buildDevMockData();
        setRuntimeInfo(mock.runtimeInfo);
        setSettings(mock.settings);
        setProxies(mock.proxies);
        tel.seedProxyLatencies(mock.proxies);
        setSubscriptions(mock.subscriptions);
        setProxyGraphs(mock.proxyGraphs);
        tel.setGraphRuntimeStates(mock.graphRuntimeStates);
        setRules(mock.rules);
        tel.seedRuleHits(mock.rules);
        tel.setConnections(mock.connections);
        tel.setConnLogs(mock.connLogs, mock.connLogMeta);
        tel.setDnsLogs(mock.dnsLogs, mock.dnsLogMeta);
        tel.setDnsCache(mock.dnsCache);
        setStaticDns(mock.staticDns);
        tel.setTrafficHistory(mock.trafficHistory);
        tel.setTrafficStats({
          upRate: mock.upRate,
          downRate: mock.downRate,
          totalUpBytes: mock.totalUpBytes,
          totalDownBytes: mock.totalDownBytes,
        });
      }
      setRuntimeLoaded(true);
      return;
    }
    try {
      // Apply persisted settings (especially themeMode) as soon as they arrive instead of
      // waiting for the slowest query in the initial batch.
      const settingsPromise = api.app.getSettings().then((st) => {
        setSettings(st);
        return st;
      });
      const [rt, , prx, subs, grps, gStates, rls, dnsCfg, stDns, excl] =
        await Promise.all([
          api.app.getRuntimeInfo(),
          settingsPromise,
          api.proxy.list(),
          api.proxy.listSubs(),
          api.proxy.listGraphs(),
          api.proxy.getGraphRuntimeStates(),
          api.rule.list(),
          api.dns.getConfig(),
          api.dns.listStatic(),
          api.dns.listExcluded(),
        ]);
      setRuntimeInfo(rt);
      setProxies(prx);
      tel.seedProxyLatencies(prx);
      setSubscriptions(subs);
      setProxyGraphs(grps);
      tel.setGraphRuntimeStates(gStates);
      setRules(rls);
      tel.seedRuleHits(rls);
      setDnsConfig(dnsCfg);
      setStaticDns(stDns);
      setExcludedDomains(excl);
    } catch (err) {
      message.error(tRef.current('app.initFailed', { error: String(err) }));
    } finally {
      setRuntimeLoaded(true);
    }
  }, [
    message,
    setDnsConfig,
    setExcludedDomains,
    setProxies,
    setProxyGraphs,
    setRules,
    setRuntimeInfo,
    setRuntimeLoaded,
    setSettings,
    setStaticDns,
    setSubscriptions,
  ]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Background check for GitHub release updates once on startup.
  useEffect(() => {
    if (!isWailsRuntime()) return;
    let cancelled = false;
    api.app
      .checkForUpdates()
      .then((res) => {
        if (cancelled) return;
        const ui = useUIStore.getState();
        ui.setUpdateInfo(res);
        ui.setUpdateError(null);
        ui.setUpdateCheckedAt(Date.now());
      })
      .catch(() => {
        // Silent failure for background startup check.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Subscribe to Wails 1s telemetry snapshot (writes directly to Zustand without re-rendering ProxyDeckShell).
  useEffect(() => {
    if (!isWailsRuntime()) return;
    return api.subscribeTelemetry((snap) => {
      const cfg = useConfigStore.getState();
      cfg.setRuntimeLoaded(true);
      cfg.setTunRunning(snap.tunRunning);
      useTelemetryStore.getState().applyTelemetry(snap);
    });
  }, []);

  // The helper may still be starting after installation or at app launch. Poll until it is
  // ready (or give up after ~60s) so the reinstall banner clears without another user action.
  const helperStatusPending =
    runtimeLoaded &&
    Boolean(runtimeInfo.helperInstalled) &&
    (!(
      runtimeInfo.helperRunning &&
      !runtimeInfo.helperOutdated &&
      !runtimeInfo.helperAuthError
    ) ||
      isHelperReinstallError(runtimeInfo.tunError));
  useEffect(() => {
    if (!isWailsRuntime() || !helperStatusPending) return;
    let cancelled = false;
    let inFlight = false;
    let attempts = 0;
    let timer: number | null = null;
    const maxAttempts = 30;
    const poll = () => {
      if (cancelled || inFlight) return;
      if (attempts >= maxAttempts) {
        if (timer !== null) window.clearInterval(timer);
        return;
      }
      attempts += 1;
      inFlight = true;
      api.app
        .getRuntimeInfo()
        .then((rt) => {
          if (!cancelled) setRuntimeInfo(rt);
        })
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    };
    poll();
    timer = window.setInterval(poll, 2000);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
    };
  }, [helperStatusPending, setRuntimeInfo]);

  // Batch live latency results (~100ms window) so 16 concurrent workers don't trigger 16 store updates/renders.
  useEffect(() => {
    if (!isWailsRuntime()) return;
    let pending: Parameters<typeof api.subscribeProxyLatency>[0] extends (res: infer T) => void
      ? T[]
      : never = [];
    let flushTimer: number | null = null;
    const flush = () => {
      flushTimer = null;
      if (pending.length === 0) return;
      const batch = pending;
      pending = [];
      useTelemetryStore.getState().batchSetProxyLatencies(batch);
    };
    const unsub = api.subscribeProxyLatency((res) => {
      pending.push(res);
      if (flushTimer === null) {
        flushTimer = window.setTimeout(flush, 100);
      }
    });
    const unsubGraph = api.subscribeGraphLatency((res) => {
      useTelemetryStore.getState().setGraphLatency(res);
    });
    const unsubGraphProgress = api.subscribeGraphTestProgress((ev) => {
      if (!ev.graphId) return;
      if (ev.phase === 'start' || ev.phase === 'step') {
        useTelemetryStore.getState().setGraphProbing(ev.graphId, true);
      } else if (ev.phase === 'done') {
        useTelemetryStore.getState().setGraphProbing(ev.graphId, false);
      }
    });
    return () => {
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      pending = [];
      unsub();
      unsubGraph();
      unsubGraphProgress();
    };
  }, []);

  const effectivePlatform: 'mac' | 'win' = useMemo(() => {
    if (settings.windowPlatform === 'mac') return 'mac';
    if (settings.windowPlatform === 'win') return 'win';
    return runtimeInfo.os === 'windows' ? 'win' : 'mac';
  }, [settings.windowPlatform, runtimeInfo.os]);

  const isNativeMac = useMemo(
    () => isWailsRuntime() && (System.IsMac() || (runtimeLoaded && runtimeInfo.os === 'darwin')),
    [runtimeLoaded, runtimeInfo.os]
  );

  // Keep tabs mounted after first visit so switching between any top-level views is instant.
  const [visitedTabs, setVisitedTabs] = useState<Record<string, boolean>>(() => ({
    proxies: true,
    [activeNav]: true,
  }));
  useEffect(() => {
    setVisitedTabs((prev) => (prev[activeNav] ? prev : { ...prev, [activeNav]: true }));
  }, [activeNav]);

  useEffect(() => {
    if (!isNativeMac) {
      setIsFullscreen(false);
      return;
    }
    Window.IsFullscreen()
      .then((v) => setIsFullscreen(Boolean(v)))
      .catch(() => {});
    const unsub = api.subscribeWindowFullscreen(setIsFullscreen);
    return unsub;
  }, [isNativeMac, setIsFullscreen]);

  const resolveTargetLabel = useCallback(
    (targetId: string): string => {
      if (targetId === 'DIRECT') return t('common.direct');
      if (targetId === 'REJECT') return t('common.reject');
      if (targetId.startsWith('sub-group:')) {
        const subId = targetId.slice('sub-group:'.length);
        const sub = subscriptions.find((s) => s.id === subId);
        return sub ? t('target.subPoolNamed', { name: sub.name }) : t('target.subPool');
      }
      if (targetId.startsWith('sub-policy:')) {
        const subId = targetId.slice('sub-policy:'.length);
        const sub = subscriptions.find((s) => s.id === subId);
        return sub ? t('target.subPolicyNamed', { name: sub.name }) : t('target.subPolicy');
      }
      if (targetId.startsWith('sub-pg:')) {
        const rest = targetId.slice('sub-pg:'.length);
        const idx = rest.indexOf(':');
        if (idx > 0) {
          const subId = rest.slice(0, idx);
          const groupName = rest.slice(idx + 1);
          const sub = subscriptions.find((s) => s.id === subId);
          return sub ? `${sub.name} · ${groupName}` : groupName;
        }
        return rest;
      }
      const grp = proxyGraphs.find((g) => g.id === targetId);
      if (grp) return `${grp.name} (${grp.kind === 'chain' ? 'Chain' : 'LB'})`;
      const found = proxies.find((p) => p.id === targetId);
      return found ? found.name : targetId;
    },
    [proxies, proxyGraphs, subscriptions, t]
  );

  const resolveTargetColor = useCallback(
    (targetId: string): string => {
      if (targetId === 'DIRECT') return 'green';
      if (targetId === 'REJECT') return 'red';
      if (targetId.startsWith('sub-group:') || targetId.startsWith('sub-policy:') || targetId.startsWith('sub-pg:')) {
        return 'geekblue';
      }
      const grp = proxyGraphs.find((g) => g.id === targetId);
      if (grp) return grp.kind === 'chain' ? 'purple' : 'cyan';
      return 'blue';
    },
    [proxyGraphs]
  );

  const handleInstallHelper = async () => {
    if (helperAction) return;
    if (!isWailsRuntime()) {
      message.info(t('app.installHelperDesktopOnly'));
      return;
    }
    setHelperAction('install');
    const hide = message.loading(t('app.installingHelper'), 0);
    try {
      const info = await api.app.installHelper();
      setRuntimeInfo(info);
      hide();
      if (info.helperRunning && !info.helperOutdated && !info.helperAuthError) {
        message.success(t('app.installHelperSuccess'));
      } else if (info.helperAuthError) {
        message.error(t('app.installHelperFailed', { error: info.helperAuthError }));
      } else {
        message.warning(t('app.installHelperWaiting'));
      }
    } catch (err) {
      hide();
      message.error(t('app.installHelperFailed', { error: String(err) }));
    } finally {
      setHelperAction(null);
    }
  };

  const handleUninstallHelper = async () => {
    if (helperAction) return;
    if (!isWailsRuntime()) return;
    setHelperAction('uninstall');
    const hide = message.loading(t('app.uninstallingHelper'), 0);
    try {
      const info = await api.app.uninstallHelper();
      setRuntimeInfo(info);
      hide();
      if (!info.helperInstalled && !info.helperRunning) {
        message.info(t('app.uninstallHelperSuccess'));
      } else {
        message.warning(t('app.uninstallHelperStillRunning'));
      }
    } catch (err) {
      hide();
      message.error(t('app.uninstallHelperFailed', { error: String(err) }));
    } finally {
      setHelperAction(null);
    }
  };

  const handleToggleTun = async (enable: boolean) => {
    if (!isWailsRuntime()) {
      message.info(t('app.tunDesktopOnly'));
      return;
    }
    setTunLoading(true);
    try {
      const info = await api.app.toggleTUN(enable);
      setRuntimeInfo(info);
      message.success(enable ? t('app.tunStarted') : t('app.tunStopped'));
    } catch (err) {
      const msg = String(err);
      if (isHelperReinstallError(msg)) {
        try {
          setRuntimeInfo(await api.app.getRuntimeInfo());
        } catch {
          // ignore refresh error
        }
        modal.confirm({
          title: t('app.helperReinstallTitle'),
          content: t('app.helperReinstallContent'),
          okText: t('app.helperReinstallNow'),
          cancelText: t('app.helperLater'),
          onOk: handleInstallHelper,
        });
      } else if (msg.includes('HELPER_REQUIRED') || msg.includes('PRIVILEGE_REQUIRED')) {
        modal.confirm({
          title: t('app.helperRequiredTitle'),
          content: t('app.helperRequiredContent'),
          okText: t('app.helperInstallNow'),
          cancelText: t('app.helperLater'),
          onOk: handleInstallHelper,
        });
      } else {
        message.error(t('app.tunOpFailed', { error: msg }));
      }
    } finally {
      setTunLoading(false);
    }
  };

  const handleSaveProxy = useCallback(async (node: ProxyNode) => {
    try {
      if (isWailsRuntime()) {
        await api.proxy.save(node);
        const list = await api.proxy.list();
        setProxies(list);
        useTelemetryStore.getState().seedProxyLatencies(list);
      } else {
        setProxies((prev) =>
          node.id ? prev.map((p) => (p.id === node.id ? node : p)) : [{ ...node, id: `p-${Date.now()}` }, ...prev]
        );
      }
      message.success(node.id ? t('app.nodeUpdated', { name: node.name }) : t('app.nodeAdded', { name: node.name }));
    } catch (err) {
      message.error(t('app.nodeSaveFailed', { error: String(err) }));
      throw err;
    }
  }, [message, setProxies, t]);

  const defaultTestUrl = settings.latencyTestUrl || 'http://cp.cloudflare.com/generate_204';
  const testUrls = useMemo(
    () =>
      settings.latencyTestUrls && settings.latencyTestUrls.length > 0
        ? settings.latencyTestUrls
        : [defaultTestUrl],
    [settings.latencyTestUrls, defaultTestUrl]
  );

  const handleDeleteProxy = useCallback(async (id: string, name: string) => {
    try {
      if (isWailsRuntime()) {
        await api.proxy.remove(id);
        const [list, states] = await Promise.all([
          api.proxy.list(),
          api.proxy.getGraphRuntimeStates(),
        ]);
        setProxies(list);
        useTelemetryStore.getState().seedProxyLatencies(list);
        useTelemetryStore.getState().setGraphRuntimeStates(states);
      } else {
        setProxies((prev) => prev.filter((p) => p.id !== id));
      }
      message.info(t('app.nodeDeleted', { name }));
    } catch (err) {
      message.error(t('app.nodeDeleteFailed', { error: formatErr(err) }));
    }
  }, [message, setProxies, t]);

  const handleTestOne = useCallback(async (id: string) => {
    if (!isWailsRuntime()) {
      message.info(t('app.latencyDesktopOnly'));
      return;
    }
    try {
      const res = await api.proxy.testOne(id);
      useTelemetryStore.getState().seedProxyLatencies(await api.proxy.list());
      if (res && res.latency < 0) {
        message.warning(res.error ? t('app.latencyFailedDetail', { error: res.error }) : t('app.latencyTimeout'));
      } else {
        message.success(t('app.latencyDone'));
      }
    } catch (err) {
      message.error(t('app.latencyFailedDetail', { error: formatErr(err) }));
    }
  }, [message, t]);

  const handleTestGroup = useCallback(async (source: string) => {
    if (!isWailsRuntime()) return;
    try {
      await api.proxy.testGroup(source);
      useTelemetryStore.getState().seedProxyLatencies(await api.proxy.list());
      message.success(t('app.groupLatencyDone', { source }));
    } catch (err) {
      message.error(t('app.groupLatencyFailed', { error: formatErr(err) }));
    }
  }, [message, t]);

  const handleTestAll = useCallback(async () => {
    if (!isWailsRuntime()) return;
    try {
      await api.proxy.testAll();
      useTelemetryStore.getState().seedProxyLatencies(await api.proxy.list());
      message.success(t('app.allLatencyDone'));
    } catch (err) {
      message.error(t('app.allLatencyFailed', { error: formatErr(err) }));
    }
  }, [message, t]);

  const handleAddSub = useCallback(async (req: Parameters<typeof api.proxy.addSub>[0]) => {
    try {
      if (isWailsRuntime()) {
        const sub = await api.proxy.addSub(req);
        const [subs, prx, graphs, gStates] = await Promise.all([
          api.proxy.listSubs(),
          api.proxy.list(),
          api.proxy.listGraphs(),
          api.proxy.getGraphRuntimeStates(),
        ]);
        setSubscriptions(subs);
        setProxies(prx);
        useTelemetryStore.getState().seedProxyLatencies(prx);
        setProxyGraphs(graphs);
        useTelemetryStore.getState().setGraphRuntimeStates(gStates);
        message.success(t('app.subFetched', { name: sub.name, count: sub.nodeCount }));
      }
    } catch (err) {
      message.error(t('app.subFetchFailed', { error: String(err) }));
      throw err;
    }
  }, [message, setProxies, setProxyGraphs, setSubscriptions, t]);

  const handleUpdateSub = useCallback(async (sub: Subscription) => {
    try {
      if (isWailsRuntime()) {
        const updated = await api.proxy.updateSub(sub);
        const [subs, prx, graphs, gStates] = await Promise.all([
          api.proxy.listSubs(),
          api.proxy.list(),
          api.proxy.listGraphs(),
          api.proxy.getGraphRuntimeStates(),
        ]);
        setSubscriptions(subs);
        setProxies(prx);
        useTelemetryStore.getState().seedProxyLatencies(prx);
        setProxyGraphs(graphs);
        useTelemetryStore.getState().setGraphRuntimeStates(gStates);
        message.success(t('app.subSaved', { name: updated.name || sub.name }));
      } else {
        setSubscriptions((prev) =>
          prev.map((s) => (s.id === sub.id ? { ...s, ...sub } : s))
        );
        message.success(t('app.subSaved', { name: sub.name }));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      message.error(t('app.subSaveFailed', { error: msg }));
      throw err;
    }
  }, [message, setProxies, setProxyGraphs, setSubscriptions, t]);

  const handleSyncSub = useCallback(async (sub: Subscription) => {
    try {
      if (isWailsRuntime()) {
        const updated = await api.proxy.syncSub(sub.id);
        const [subs, prx, graphs, gStates] = await Promise.all([
          api.proxy.listSubs(),
          api.proxy.list(),
          api.proxy.listGraphs(),
          api.proxy.getGraphRuntimeStates(),
        ]);
        setSubscriptions(subs);
        setProxies(prx);
        useTelemetryStore.getState().seedProxyLatencies(prx);
        setProxyGraphs(graphs);
        useTelemetryStore.getState().setGraphRuntimeStates(gStates);
        message.success(t('app.subSynced', { name: updated.name, count: updated.nodeCount }));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      message.error(t('app.subSyncFailed', { name: sub.name, error: msg }));
      throw err;
    }
  }, [message, setProxies, setProxyGraphs, setSubscriptions, t]);

  const handleSyncSubs = useCallback(async (subs: Subscription[]) => {
    const failedMap: Record<string, string> = {};
    if (!isWailsRuntime() || subs.length === 0) return failedMap;
    const results = await Promise.allSettled(subs.map((sub) => api.proxy.syncSub(sub.id)));
    const [nextSubs, prx, graphs, gStates] = await Promise.all([
      api.proxy.listSubs(),
      api.proxy.list(),
      api.proxy.listGraphs(),
      api.proxy.getGraphRuntimeStates(),
    ]);
    setSubscriptions(nextSubs);
    setProxies(prx);
    useTelemetryStore.getState().seedProxyLatencies(prx);
    setProxyGraphs(graphs);
    useTelemetryStore.getState().setGraphRuntimeStates(gStates);
    const failedNames: string[] = [];
    results.forEach((r, idx) => {
      if (r.status === 'rejected') {
        const sub = subs[idx];
        const msg = r.reason instanceof Error ? r.reason.message : String(r.reason);
        failedMap[sub.id] = msg;
        failedNames.push(sub.name);
      }
    });
    const failed = failedNames.length;
    const ok = results.length - failed;
    if (failed > 0) {
      message.warning(t('app.subSyncAllPartial', { ok, failed, names: failedNames.join(', ') }));
    } else {
      message.success(t('app.subSyncAllDone', { ok }));
    }
    return failedMap;
  }, [message, t]);

  const handleToggleSubAuto = useCallback(async (sub: Subscription, autoUpdate: boolean) => {
    const next = { ...sub, autoUpdate };
    try {
      if (isWailsRuntime()) {
        await api.proxy.updateSub(next);
        setSubscriptions(await api.proxy.listSubs());
      } else {
        setSubscriptions((prev) => prev.map((s) => (s.id === sub.id ? next : s)));
      }
    } catch (err) {
      message.error(t('app.subAutoToggleFailed', { error: formatErr(err) }));
    }
  }, [message, t]);

  const handleDeleteSub = useCallback(async (sub: Subscription) => {
    try {
      if (isWailsRuntime()) {
        await api.proxy.removeSub(sub.id);
        const [subs, prx, graphs, gStates] = await Promise.all([
          api.proxy.listSubs(),
          api.proxy.list(),
          api.proxy.listGraphs(),
          api.proxy.getGraphRuntimeStates(),
        ]);
        setSubscriptions(subs);
        setProxies(prx);
        useTelemetryStore.getState().seedProxyLatencies(prx);
        setProxyGraphs(graphs);
        useTelemetryStore.getState().setGraphRuntimeStates(gStates);
      } else {
        setSubscriptions((prev) => prev.filter((s) => s.id !== sub.id));
        setProxies((prev) =>
          prev.filter((p) => p.subscriptionId !== sub.id && p.source !== sub.name)
        );
      }
      message.info(t('app.subDeleted', { name: sub.name }));
    } catch (err) {
      message.error(t('app.subDeleteFailed', { error: formatErr(err) }));
    }
  }, [message, t]);

  const handleSaveGraph = useCallback(async (graph: ProxyGraph): Promise<ProxyGraph> => {
    try {
      if (isWailsRuntime()) {
        const saved = await api.proxy.saveGraph(graph);
        const [list, states] = await Promise.all([
          api.proxy.listGraphs(),
          api.proxy.getGraphRuntimeStates(),
        ]);
        setProxyGraphs(list);
        useTelemetryStore.getState().setGraphRuntimeStates(states);
        message.success(t('app.graphSaved', { name: saved.name }));
        return saved;
      }
      const saved = graph.id ? graph : { ...graph, id: `graph-${Date.now()}` };
      setProxyGraphs((prev) =>
        graph.id ? prev.map((g) => (g.id === graph.id ? saved : g)) : [saved, ...prev]
      );
      message.success(t('app.graphSaved', { name: saved.name }));
      return saved;
    } catch (err) {
      message.error(t('app.graphSaveFailed', { error: String(err) }));
      throw err;
    }
  }, [message, t]);

  const handleDeleteGraph = useCallback(async (graph: ProxyGraph) => {
    try {
      if (isWailsRuntime()) {
        await api.proxy.removeGraph(graph.id);
        const [list, states] = await Promise.all([
          api.proxy.listGraphs(),
          api.proxy.getGraphRuntimeStates(),
        ]);
        setProxyGraphs(list);
        useTelemetryStore.getState().setGraphRuntimeStates(states);
      } else {
        setProxyGraphs((prev) => prev.filter((g) => g.id !== graph.id));
      }
      message.info(t('app.graphDeleted', { name: graph.name }));
    } catch (err) {
      message.error(t('app.graphDeleteFailed', { error: String(err) }));
    }
  }, [message, t]);

  const handleGetGraphReferences = useCallback(async (id: string) => {
    if (isWailsRuntime()) {
      return api.proxy.getGraphReferences(id);
    }
    return { graphIds: [], graphNames: [], ruleIds: [], ruleNames: [], subscriptionIds: [], subscriptionNames: [], usedByDns: false };
  }, []);

  const handleTestGraph = useCallback(async (id: string) => {
    if (!isWailsRuntime()) {
      throw new Error(t('app.graphTestDesktopOnly'));
    }
    const res = await api.proxy.testGraph(id);
    useTelemetryStore.getState().setGraphRuntimeStates(await api.proxy.getGraphRuntimeStates());
    return res;
  }, [t]);

  const handleTestGraphWithOptions = useCallback(async (id: string, opts: GraphTestOptions) => {
    if (!isWailsRuntime()) {
      throw new Error(t('app.graphTestDesktopOnly'));
    }
    const res = await api.proxy.testGraphWithOptions(id, opts);
    useTelemetryStore.getState().setGraphRuntimeStates(await api.proxy.getGraphRuntimeStates());
    return res;
  }, [t]);

  const handleCancelGraphTest = useCallback(async (runId: string) => {
    if (!isWailsRuntime()) return;
    try {
      await api.proxy.cancelGraphTest(runId);
    } catch {
      // ignore cancel errors
    }
  }, []);

  const handleSelectSubGroupMember = useCallback(async (subId: string, groupName: string, member: string) => {
    try {
      if (isWailsRuntime()) {
        await api.proxy.selectSubGroupMember(subId, groupName, member);
        setSubscriptions(await api.proxy.listSubs());
      } else {
        setSubscriptions((prev) =>
          prev.map((s) =>
            s.id === subId
              ? {
                  ...s,
                  proxyGroups: (s.proxyGroups || []).map((g) =>
                    g.name === groupName ? { ...g, selected: member } : g
                  ),
                }
              : s
          )
        );
      }
      message.success(t('app.subGroupSwitched', { group: groupName, member }));
    } catch (err) {
      message.error(t('app.subGroupSwitchFailed', { error: formatErr(err) }));
    }
  }, [message, t]);

  return (
    <div
      className="h-screen w-screen overflow-hidden flex flex-col"
      style={{ backgroundColor: token.colorBgLayout, color: token.colorText }}
    >
      <TelemetryLogPoller />

      <TitleBar
        activeNav={activeNav}
        onSelectNav={setActiveNav}
        platform={effectivePlatform}
        nativeMacTitleBar={isNativeMac}
        isFullscreen={isFullscreen}
        primaryColor={settings.primaryColor}
        tunRunning={runtimeInfo.tunRunning}
        tunLoading={tunLoading}
        onToggleTun={handleToggleTun}
        onMinimize={() => (isWailsRuntime() ? api.app.minimize() : message.info(t('common.desktopOnlyMinimize')))}
        onToggleMaximize={() => (isWailsRuntime() ? api.app.toggleMaximize() : message.info(t('common.desktopOnlyMaximize')))}
        onClose={() => (isWailsRuntime() ? api.app.close() : message.info(t('common.desktopOnlyClose')))}
      />

      <AppSubNavBar />

      <TunStoppedBanner
        tunStopped={runtimeLoaded && !runtimeInfo.tunRunning}
        helperNeedsReinstall={
          runtimeLoaded &&
          Boolean(
            (!runtimeInfo.isElevated && (!runtimeInfo.helperInstalled || !runtimeInfo.helperRunning)) ||
              (runtimeInfo.helperRunning && (runtimeInfo.helperOutdated || runtimeInfo.helperAuthError)) ||
              isHelperReinstallError(runtimeInfo.tunError)
          )
        }
        tunLoading={tunLoading}
        helperUpdating={helperAction === 'install'}
        helperBusy={Boolean(helperAction)}
        tunError={runtimeInfo.tunError}
        onEnableTun={() => handleToggleTun(true)}
        onUpdateHelper={handleInstallHelper}
      />

      <main
        className={`flex-1 min-w-0 min-h-0 p-4 lg:p-5 ${
          activeNav === 'settings' ? 'overflow-y-auto' : 'overflow-hidden flex flex-col'
        }`}
      >
        <div
          className={`min-w-0 ${
            activeNav === 'proxies' ? 'page-transition flex-1 min-h-0 flex flex-col' : 'hidden'
          }`}
          aria-hidden={activeNav !== 'proxies'}
        >
          <ConnectedProxyPoolView
            isActive={activeNav === 'proxies'}
            activeTab={proxySubTab}
            onTabChange={setProxySubTab}
            graphResetSeq={proxyGraphResetSeq}
            subscriptions={subscriptions}
            proxyGraphs={proxyGraphs}
            defaultTestUrl={defaultTestUrl}
            testUrls={testUrls}
            onSaveProxy={handleSaveProxy}
            onDeleteProxy={handleDeleteProxy}
            onTestOne={handleTestOne}
            onTestGroup={handleTestGroup}
            onTestAll={handleTestAll}
            onAddSub={handleAddSub}
            onUpdateSub={handleUpdateSub}
            onSyncSub={handleSyncSub}
            onSyncSubs={handleSyncSubs}
            onToggleSubAuto={handleToggleSubAuto}
            onDeleteSub={handleDeleteSub}
            onSaveGraph={handleSaveGraph}
            onDeleteGraph={handleDeleteGraph}
            onGetGraphReferences={handleGetGraphReferences}
            onTestGraph={handleTestGraph}
            onTestGraphWithOptions={handleTestGraphWithOptions}
            onCancelGraphTest={handleCancelGraphTest}
            onSelectSubGroupMember={handleSelectSubGroupMember}
            resolveTargetLabel={resolveTargetLabel}
            resolveTargetColor={resolveTargetColor}
          />
        </div>

        {visitedTabs.connections && (
          <div
            className={`min-w-0 ${
              activeNav === 'connections' ? 'page-transition flex-1 min-h-0 flex flex-col' : 'hidden'
            }`}
            aria-hidden={activeNav !== 'connections'}
          >
            <Suspense fallback={<ViewLoadingFallback />}>
              <ConnectedConnectionsView
                isActive={activeNav === 'connections'}
                resolveTargetLabel={resolveTargetLabel}
                resolveTargetColor={resolveTargetColor}
              />
            </Suspense>
          </div>
        )}

        {visitedTabs.rules && (
        <div
          className={`min-w-0 ${
            activeNav === 'rules' ? 'page-transition flex-1 min-h-0 flex flex-col' : 'hidden'
          }`}
          aria-hidden={activeNav !== 'rules'}
        >
          <Suspense fallback={<ViewLoadingFallback />}>
            <RulesView
            rules={rules}
            proxies={proxies}
            proxyGraphs={proxyGraphs}
            subscriptions={subscriptions}
            resolveTargetLabel={resolveTargetLabel}
            resolveTargetColor={resolveTargetColor}
            highlightedRuleId={highlightedRuleId}
            onClearHighlightedRule={clearHighlightedRule}
            onSaveRule={async (rule) => {
              try {
                if (isWailsRuntime()) {
                  const next = await api.rule.save(rule);
                  setRules(next);
                  useTelemetryStore.getState().seedRuleHits(next);
                }
                message.success(t('app.ruleSaved'));
              } catch (err) {
                message.error(t('app.ruleSaveFailed', { error: formatErr(err) }));
                throw err;
              }
            }}
            onDeleteRule={async (id) => {
              try {
                if (isWailsRuntime()) {
                  const next = await api.rule.remove(id);
                  setRules(next);
                  useTelemetryStore.getState().seedRuleHits(next);
                }
                message.info(t('app.ruleDeleted'));
              } catch (err) {
                message.error(String(err));
              }
            }}
            onReorderRules={async (ids) => {
              try {
                if (isWailsRuntime()) {
                  const next = await api.rule.reorder(ids);
                  setRules(next);
                  useTelemetryStore.getState().seedRuleHits(next);
                } else {
                  setRules((prev) => {
                    const byId = new Map(prev.map((r) => [r.id, r]));
                    const seen = new Set<string>();
                    const next: RoutingRule[] = [];
                    for (const id of ids) {
                      const item = byId.get(id);
                      if (!item || seen.has(id)) continue;
                      seen.add(id);
                      next.push(item);
                    }
                    for (const item of prev) {
                      if (!seen.has(item.id)) next.push(item);
                    }
                    return next;
                  });
                }
                message.success(t('app.ruleOrderUpdated'));
              } catch (err) {
                message.error(t('app.ruleOrderFailed', { error: formatErr(err) }));
              }
            }}
            onToggleRule={async (id, enabled) => {
              try {
                if (isWailsRuntime()) {
                  const next = await api.rule.toggle(id, enabled);
                  setRules(next);
                  useTelemetryStore.getState().seedRuleHits(next);
                }
              } catch (err) {
                message.error(t('app.ruleToggleFailed', { error: formatErr(err) }));
              }
            }}
            onUpdateTarget={async (id, target) => {
              try {
                if (isWailsRuntime()) {
                  const next = await api.rule.updateTarget(id, target);
                  setRules(next);
                  useTelemetryStore.getState().seedRuleHits(next);
                }
                message.success(t('app.ruleTargetSwitched', { target: resolveTargetLabel(target) }));
              } catch (err) {
                message.error(t('app.ruleTargetFailed', { error: formatErr(err) }));
              }
            }}
            onTestMatch={(proc, dom) => api.rule.testMatch(proc, dom)}
            onJumpConnections={() => {
              setConnSubTab('active');
              setActiveNav('connections');
            }}
          />
          </Suspense>
        </div>
        )}

        {visitedTabs.dns && (
          <div
            className={`min-w-0 ${
              activeNav === 'dns' ? 'page-transition flex-1 min-h-0 flex flex-col' : 'hidden'
            }`}
            aria-hidden={activeNav !== 'dns'}
          >
            <Suspense fallback={<ViewLoadingFallback />}>
              <ConnectedDnsView isActive={activeNav === 'dns'} />
            </Suspense>
          </div>
        )}

        {visitedTabs.settings && (
          <div
            className={`min-w-0 ${
              activeNav === 'settings' ? 'page-transition w-full' : 'hidden'
            }`}
            aria-hidden={activeNav !== 'settings'}
          >
          <Suspense fallback={<ViewLoadingFallback />}>
            <SettingsView
            settings={settings}
            dnsConfig={dnsConfig}
            runtimeInfo={runtimeInfo}
            proxies={proxies}
            proxyGraphs={proxyGraphs}
            resolveTargetLabel={resolveTargetLabel}
            onSaveSettings={async (next) => {
              try {
                if (isWailsRuntime()) {
                  const saved = await api.app.saveSettings(next);
                  setSettings(saved);
                } else {
                  setSettings(next);
                }
                message.success(t('app.settingsSaved'));
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                message.error(t('app.settingsSaveFailed', { error: msg }));
                throw err;
              }
            }}
            helperAction={helperAction}
            onInstallHelper={handleInstallHelper}
            onUninstallHelper={handleUninstallHelper}
            onSaveDns={async (next) => {
              try {
                if (isWailsRuntime()) {
                  setDnsConfig(await api.dns.saveConfig(next));
                } else {
                  setDnsConfig(next);
                }
                message.success(t('app.dnsConfigSaved'));
              } catch (err) {
                message.error(t('app.dnsConfigFailed', { error: formatErr(err) }));
              }
            }}
            onAddDoh={async (name, url) => {
              try {
                if (isWailsRuntime()) {
                  setDnsConfig(await api.dns.addDoh(name, url));
                }
                message.success(t('app.dohAdded'));
              } catch (err) {
                message.error(String(err));
              }
            }}
            onDeleteDoh={async (id) => {
              try {
                if (isWailsRuntime()) {
                  setDnsConfig(await api.dns.deleteDoh(id));
                }
                message.success(t('app.dohDeleted'));
              } catch (err) {
                message.error(String(err));
              }
            }}
            onConfigRestored={loadAll}
          />
          </Suspense>
        </div>
        )}
      </main>

      <RuleModal
        open={presetRuleDraft !== null}
        initialDraft={presetRuleDraft}
        rules={rules}
        proxies={proxies}
        proxyGraphs={proxyGraphs}
        subscriptions={subscriptions}
        resolveTargetLabel={resolveTargetLabel}
        resolveTargetColor={resolveTargetColor}
        onCancel={() => setPresetRuleDraft(null)}
        onSave={async (rule) => {
          try {
            if (isWailsRuntime()) {
              const prevIds = new Set(rules.map((r) => r.id));
              const nextRules = await api.rule.save(rule);
              setRules(nextRules);
              const added = nextRules.find((r) => !prevIds.has(r.id));
              setHighlightedRuleId(added?.id || rule.id || null);
            }
            message.success(t('app.ruleSaved'));
            setPresetRuleDraft(null);
            setActiveNav('rules');
          } catch (err) {
            message.error(t('app.ruleSaveFailed', { error: formatErr(err) }));
          }
        }}
      />
    </div>
  );
};

export default function App() {
  const { locale } = useI18n();
  const themeMode = useConfigStore((s) => s.settings.themeMode);
  const flagFont = useConfigStore((s) => s.settings.flagFont);
  const primaryColor = useConfigStore((s) => s.settings.primaryColor);
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
  );

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const isDark = themeMode === 'dark' || (themeMode === 'system' && systemDark);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('theme-switching');
    root.dataset.theme = isDark ? 'dark' : 'light';
    root.style.colorScheme = isDark ? 'dark' : 'light';
    root.style.backgroundColor = isDark ? '#09090b' : '#fafafa';
    // Flush styles before re-enabling transitions so theme switches do not flash mid-gray.
    void root.offsetHeight;
    const rafId = window.requestAnimationFrame(() => {
      root.classList.remove('theme-switching');
    });
    return () => {
      window.cancelAnimationFrame(rafId);
      root.classList.remove('theme-switching');
    };
  }, [isDark]);

  useEffect(() => {
    document.documentElement.style.setProperty('--font-sans', flagFontStack(flagFont));
    const family = flagFontFamily(flagFont);
    if (!family) return;
    // Preload the active flag font during idle time so the first visit to a tab
    // containing flag emoji (e.g. proxy groups / nodes) doesn't stall decoding it.
    const loadFlagFont = () => {
      document.fonts?.load?.(`14px ${family}`, '\u{1F1F8}\u{1F1EC}').catch(() => {});
    };
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(loadFlagFont);
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(loadFlagFont, 200);
    return () => window.clearTimeout(timer);
  }, [flagFont]);

  useEffect(() => {
    const primary = (primaryColor || '#1677ff').trim();
    document.documentElement.style.setProperty('--primary', primary);
    document.documentElement.style.setProperty('--primary-foreground', '#ffffff');
    document.documentElement.style.setProperty('--ring', primary);
  }, [primaryColor]);

  return (
    <AppProvider isDark={isDark}>
      <ProxyDeckShell />
    </AppProvider>
  );
}
