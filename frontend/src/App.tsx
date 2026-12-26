import React, { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { System, Window } from '@wailsio/runtime';
import { AppProvider, useApp, useThemeToken } from './components/ui';
import { api, isWailsRuntime } from './api/client';
import { TitleBar } from './components/TitleBar';
import { SubNavBar, type SubNavItem } from './components/SubNavBar';
import { TunStoppedBanner } from './components/TunStoppedBanner';
import { ProxyPoolView } from './views/ProxyPoolView';
import { RuleModal } from './views/RuleModal';
import { buildDevMockData } from './constants/devMockData';
import { flagFontFamily, flagFontStack } from './constants/flagFonts';
import { useConfigStore, useProxiesWithLatency, useTelemetryStore, useUIStore } from './stores';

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

const ViewLoadingFallback: React.FC = () => (
  <div className="flex-1 min-h-0 flex items-center justify-center text-xs text-[var(--muted-foreground)]">
    正在加载页面...
  </div>
);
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
    const refresh = () => {
      const tel = useTelemetryStore.getState();
      if (shouldPollConnLogs) {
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
          .catch(() => {});
      }
      if (shouldPollDnsLogs) {
        api.dns
          .queryLogs(dnsLogQuery)
          .then((page) => {
            if (!cancelled) {
              tel.setDnsLogs(page.items, { total: page.total, allTotal: page.allTotal });
            }
          })
          .catch(() => {});
      }
      if (shouldPollDnsCache) {
        api.dns
          .listCache()
          .then((items) => {
            if (!cancelled) tel.setDnsCache(items);
          })
          .catch(() => {});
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
          { key: 'subs', label: 'Clash 订阅源', count: subscriptions.length },
          { key: 'nodes', label: '代理节点', count: proxiesCount },
          { key: 'groups', label: '代理编排', count: proxyGraphsCount },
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
        items: [{ key: 'rules', label: '分流规则引擎', count: rulesCount }],
        activeKey: 'rules',
        onSelect: () => {},
      };
    }
    if (activeNav === 'connections') {
      return {
        items: [
          { key: 'active', label: '活跃连接', count: activeConnCount },
          { key: 'logs', label: '连接日志', count: connLogAllTotal },
        ],
        activeKey: connSubTab,
        onSelect: (key) => setConnSubTab(key as ConnectionsSubTab),
      };
    }
    if (activeNav === 'dns') {
      return {
        items: [
          { key: 'logs', label: 'DNS 请求日志', count: dnsLogAllTotal },
          { key: 'cache', label: '本地 DNS 缓存', count: dnsCacheCount },
          { key: 'static', label: '固定 DNS 解析', count: staticDnsCount },
          { key: 'exclude', label: '排除域名', count: excludedDomainsCount },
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
  Omit<React.ComponentProps<typeof ProxyPoolView>, 'proxies' | 'graphRuntimeStates'>
> = (props) => {
  const baseProxies = useConfigStore((s) => s.proxies);
  const needsLiveLatency = props.activeTab !== 'subs';
  const proxies = useProxiesWithLatency(baseProxies, needsLiveLatency);
  const graphRuntimeStates = useTelemetryStore((s) => s.graphRuntimeStates);
  return <ProxyPoolView {...props} proxies={proxies} graphRuntimeStates={graphRuntimeStates} />;
};

/** Connects ConnectionsView to high-frequency telemetry without re-rendering ProxyDeckShell. */
const ConnectedConnectionsView: React.FC<{
  resolveTargetLabel: (id: string) => string;
  resolveTargetColor: (id: string) => string;
}> = ({ resolveTargetLabel, resolveTargetColor }) => {
  const { message } = useApp();
  const activeTab = useUIStore((s) => s.connSubTab);
  const setPresetRuleDraft = useUIStore((s) => s.setPresetRuleDraft);
  const dnsMode = useConfigStore((s) => s.dnsConfig.mode);
  const primaryColor = useConfigStore((s) => s.settings.primaryColor);

  const connections = useTelemetryStore((s) => s.connections);
  const upRate = useTelemetryStore((s) => s.upRate);
  const downRate = useTelemetryStore((s) => s.downRate);
  const totalUpBytes = useTelemetryStore((s) => s.totalUpBytes);
  const totalDownBytes = useTelemetryStore((s) => s.totalDownBytes);
  const trafficRange = useTelemetryStore((s) => s.trafficRange);
  const trafficHistory = useTelemetryStore((s) => s.trafficHistory);
  const livePaused = useTelemetryStore((s) => s.livePaused);
  const connLogs = useTelemetryStore((s) => s.connLogs);
  const connLogMeta = useTelemetryStore((s) => s.connLogMeta);
  const toggleLivePaused = useTelemetryStore((s) => s.toggleLivePaused);
  const setTrafficRange = useTelemetryStore((s) => s.setTrafficRange);
  const setTrafficHistory = useTelemetryStore((s) => s.setTrafficHistory);
  const setConnections = useTelemetryStore((s) => s.setConnections);
  const setConnLogQuery = useTelemetryStore((s) => s.setConnLogQuery);
  const clearConnLogs = useTelemetryStore((s) => s.clearConnLogs);

  // Lazy-load traffic history & active connections when entering the Connections view.
  useEffect(() => {
    if (!isWailsRuntime()) return;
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
    return () => {
      cancelled = true;
    };
    // Only fetch on mount or explicit tab entry; subsequent range changes are fetched in onChangeRange.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
      onChangeRange={async (range) => {
        setTrafficRange(range);
        if (isWailsRuntime()) {
          setTrafficHistory(await api.conn.getHistory(range));
        }
      }}
      onCloseConn={async (id) => {
        try {
          if (isWailsRuntime()) {
            await api.conn.close(id);
            setConnections(await api.conn.listActive());
          }
          message.info('已断开该连接');
        } catch (err) {
          message.error(`断开连接失败：${formatErr(err)}`);
        }
      }}
      onCloseAll={async () => {
        try {
          if (isWailsRuntime()) {
            await api.conn.closeAll();
            setConnections([]);
          }
          message.info('已断开全部活跃连接');
        } catch (err) {
          message.error(`断开全部连接失败：${formatErr(err)}`);
        }
      }}
      onKillProcess={async (conn) => {
        if (isWailsRuntime()) {
          try {
            const closed = await api.conn.killProcess(conn.pid);
            setConnections(await api.conn.listActive());
            message.info(`已结束 ${conn.process} (PID ${conn.pid})，断开 ${closed} 条连接`);
          } catch (err) {
            message.error(`结束进程失败：${String(err)}`);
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
          message.info('已清空连接日志');
        } catch (err) {
          message.error(`清空连接日志失败：${formatErr(err)}`);
        }
      }}
      onQuickAddLogRule={(log, mode) => {
        setPresetRuleDraft({
          name: mode === 'DOMAIN' ? `${log.process} → ${log.domain}` : `${log.process} 放行`,
          processes: [log.process],
          dests: mode === 'DOMAIN' ? [log.domain] : ['*'],
          note: '',
        });
      }}
    />
  );
};

/** Connects DnsView to high-frequency DNS logs/cache without re-rendering ProxyDeckShell. */
const ConnectedDnsView: React.FC = () => {
  const { message } = useApp();
  const activeTab = useUIStore((s) => s.dnsSubTab);
  const dnsConfig = useConfigStore((s) => s.dnsConfig);
  const staticDns = useConfigStore((s) => s.staticDns);
  const excludedDomains = useConfigStore((s) => s.excludedDomains);
  const setDnsConfig = useConfigStore((s) => s.setDnsConfig);
  const setStaticDns = useConfigStore((s) => s.setStaticDns);
  const setExcludedDomains = useConfigStore((s) => s.setExcludedDomains);

  const dnsLogs = useTelemetryStore((s) => s.dnsLogs);
  const dnsLogMeta = useTelemetryStore((s) => s.dnsLogMeta);
  const dnsCache = useTelemetryStore((s) => s.dnsCache);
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
          message.success(mode === 'fake-ip' ? '已切换为 Fake-IP 模式' : '已切换为本地 DoH + 智能缓存模式');
        } catch (err) {
          message.error(`切换 DNS 模式失败：${formatErr(err)}`);
        }
      }}
      onClearLogs={async () => {
        try {
          if (isWailsRuntime()) await api.dns.clearLogs();
          clearDnsLogs();
          message.info('已清空 DNS 请求日志');
        } catch (err) {
          message.error(`清空 DNS 日志失败：${formatErr(err)}`);
        }
      }}
      onEditCache={async (domain, ip, ttl) => {
        try {
          if (isWailsRuntime()) {
            await api.dns.editCache(domain, ip, ttl);
            setDnsCache(await api.dns.listCache());
          }
          message.success('已更新本地 DNS 缓存');
        } catch (err) {
          message.error(`更新 DNS 缓存失败：${formatErr(err)}`);
          throw err;
        }
      }}
      onDeleteCache={async (domain) => {
        try {
          if (isWailsRuntime()) {
            await api.dns.deleteCache(domain);
            setDnsCache(await api.dns.listCache());
          }
          message.info(dnsConfig.mode === 'fake-ip' ? `已移除 ${domain} 映射` : `已移除 ${domain} 缓存`);
        } catch (err) {
          message.error(`移除 DNS 缓存失败：${formatErr(err)}`);
        }
      }}
      onClearCache={async () => {
        try {
          if (isWailsRuntime()) await api.dns.clearCache();
          setDnsCache([]);
          message.info(dnsConfig.mode === 'fake-ip' ? '已清空 Fake-IP 映射' : '已清空本地 DNS 缓存');
        } catch (err) {
          message.error(`清空 DNS 缓存失败：${formatErr(err)}`);
        }
      }}
      onAddStatic={async (rule) => {
        try {
          if (isWailsRuntime()) {
            setStaticDns(await api.dns.addStatic(rule));
          }
          message.success('已添加固定 DNS 解析');
        } catch (err) {
          message.error(`添加固定 DNS 解析失败：${formatErr(err)}`);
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
          message.success('已更新固定 DNS 解析');
        } catch (err) {
          message.error(`更新固定 DNS 解析失败：${formatErr(err)}`);
          throw err;
        }
      }}
      onToggleStatic={async (id, enabled) => {
        try {
          if (isWailsRuntime()) {
            setStaticDns(await api.dns.toggleStatic(id, enabled));
          }
        } catch (err) {
          message.error(`切换固定 DNS 解析状态失败：${formatErr(err)}`);
        }
      }}
      onDeleteStatic={async (id) => {
        try {
          if (isWailsRuntime()) {
            setStaticDns(await api.dns.deleteStatic(id));
          }
          message.info('已删除固定解析记录');
        } catch (err) {
          message.error(`删除固定 DNS 解析失败：${formatErr(err)}`);
        }
      }}
      onAddExcluded={async (pat) => {
        try {
          if (isWailsRuntime()) {
            setExcludedDomains(await api.dns.addExcluded(pat));
          }
          message.success(`已排除域名模式「${pat}」`);
        } catch (err) {
          message.error(`添加排除域名失败：${formatErr(err)}`);
          throw err;
        }
      }}
      onRemoveExcluded={async (pat) => {
        try {
          if (isWailsRuntime()) {
            setExcludedDomains(await api.dns.removeExcluded(pat));
          }
          message.info(`已移除排除规则「${pat}」`);
        } catch (err) {
          message.error(`移除排除域名失败：${formatErr(err)}`);
        }
      }}
    />
  );
};

const ProxyDeckShell: React.FC = () => {
  const { message, modal } = useApp();
  const { token } = useThemeToken();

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
      message.error(`初始化数据失败：${String(err)}`);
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
    return () => {
      if (flushTimer !== null) {
        window.clearTimeout(flushTimer);
        flushTimer = null;
      }
      pending = [];
      unsub();
      unsubGraph();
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
      if (targetId === 'DIRECT') return 'DIRECT · 直连';
      if (targetId === 'REJECT') return 'REJECT · 阻断';
      if (targetId.startsWith('sub-group:')) {
        const subId = targetId.slice('sub-group:'.length);
        const sub = subscriptions.find((s) => s.id === subId);
        return sub ? `订阅节点池 · ${sub.name}` : '订阅节点池';
      }
      if (targetId.startsWith('sub-policy:')) {
        const subId = targetId.slice('sub-policy:'.length);
        const sub = subscriptions.find((s) => s.id === subId);
        return sub ? `订阅策略 · ${sub.name}` : '订阅策略';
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
    [proxies, proxyGraphs, subscriptions]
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
      message.info('请在 Wails 桌面客户端中安装特权后台服务');
      return;
    }
    setHelperAction('install');
    const hide = message.loading('正在请求系统授权并安装后台守护服务...', 0);
    try {
      const info = await api.app.installHelper();
      setRuntimeInfo(info);
      hide();
      if (info.helperRunning) {
        message.success('后台守护服务安装并启动成功，现在可免密开启 TUN！');
      } else {
        message.warning('后台服务已安装，正在等待启动');
      }
    } catch (err) {
      hide();
      message.error(`安装后台服务失败：${String(err)}`);
    } finally {
      setHelperAction(null);
    }
  };

  const handleUninstallHelper = async () => {
    if (helperAction) return;
    if (!isWailsRuntime()) return;
    setHelperAction('uninstall');
    const hide = message.loading('正在请求系统授权并卸载后台守护服务...', 0);
    try {
      const info = await api.app.uninstallHelper();
      setRuntimeInfo(info);
      hide();
      if (!info.helperInstalled && !info.helperRunning) {
        message.info('已卸载后台守护服务');
      } else {
        message.warning('卸载命令已执行，但检测到服务或进程仍在运行，请稍后刷新或重试');
      }
    } catch (err) {
      hide();
      message.error(`卸载后台服务失败：${String(err)}`);
    } finally {
      setHelperAction(null);
    }
  };

  const handleToggleTun = async (enable: boolean) => {
    if (!isWailsRuntime()) {
      message.info('当前为浏览器预览模式，请在 Wails 桌面客户端中启用真实 TUN');
      return;
    }
    setTunLoading(true);
    try {
      const info = await api.app.toggleTUN(enable);
      setRuntimeInfo(info);
      message.success(enable ? 'TUN 虚拟网卡已启动，gVisor 协议栈接管流量' : '已停止 TUN 流量拦截并恢复系统 DNS');
    } catch (err) {
      const msg = String(err);
      if (msg.includes('HELPER_REQUIRED') || msg.includes('PRIVILEGE_REQUIRED')) {
        modal.confirm({
          title: '需要安装特权后台服务（仅需一次授权）',
          content:
            '主程序本身不需要 root / 管理员权限运行。点击「立即安装」后，系统会请求一次管理员密码，将 proxydeck-helper 注册为开机自启的后台服务；之后开机与开关 TUN 均无需再输入密码。',
          okText: '立即安装',
          cancelText: '稍后再说',
          onOk: handleInstallHelper,
        });
      } else {
        message.error(`TUN 操作失败：${msg}`);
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
      message.success(node.id ? `已更新节点「${node.name}」` : `已添加节点「${node.name}」`);
    } catch (err) {
      message.error(`保存节点失败：${String(err)}`);
    }
  }, [message, setProxies]);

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
      message.info(`已删除节点「${name}」`);
    } catch (err) {
      message.error(`删除节点失败：${formatErr(err)}`);
    }
  }, [message, setProxies]);

  const handleTestOne = useCallback(async (id: string) => {
    if (!isWailsRuntime()) {
      message.info('浏览器预览模式不支持真实代理测速');
      return;
    }
    try {
      const res = await api.proxy.testOne(id);
      useTelemetryStore.getState().seedProxyLatencies(await api.proxy.list());
      if (res && res.latency < 0) {
        message.warning(res.error ? `测速失败：${res.error}` : '节点测速超时');
      } else {
        message.success('单节点测速完成');
      }
    } catch (err) {
      message.error(`测速失败：${formatErr(err)}`);
    }
  }, [message]);

  const handleTestGroup = useCallback(async (source: string) => {
    if (!isWailsRuntime()) return;
    try {
      await api.proxy.testGroup(source);
      useTelemetryStore.getState().seedProxyLatencies(await api.proxy.list());
      message.success(`已完成「${source}」分组测速`);
    } catch (err) {
      message.error(`分组测速失败：${formatErr(err)}`);
    }
  }, [message]);

  const handleTestAll = useCallback(async () => {
    if (!isWailsRuntime()) return;
    try {
      await api.proxy.testAll();
      useTelemetryStore.getState().seedProxyLatencies(await api.proxy.list());
      message.success('已完成全部代理节点延迟测速');
    } catch (err) {
      message.error(`全部测速失败：${formatErr(err)}`);
    }
  }, [message]);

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
        message.success(`订阅「${sub.name}」已拉取 ${sub.nodeCount} 个节点`);
      }
    } catch (err) {
      message.error(`拉取订阅失败：${String(err)}`);
      throw err;
    }
  }, [message, setProxies, setProxyGraphs, setSubscriptions]);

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
        message.success(`订阅「${updated.name || sub.name}」已保存`);
      } else {
        setSubscriptions((prev) =>
          prev.map((s) => (s.id === sub.id ? { ...s, ...sub } : s))
        );
        message.success(`订阅「${sub.name}」已保存`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      message.error(`保存订阅失败：${msg}`);
      throw err;
    }
  }, [message, setProxies, setProxyGraphs, setSubscriptions]);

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
        message.success(`已同步「${updated.name}」(${updated.nodeCount} 个节点)`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      message.error(`更新「${sub.name}」失败：${msg}`);
      throw err;
    }
  }, [message, setProxies, setProxyGraphs, setSubscriptions]);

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
      message.warning(`已完成 ${ok} 个订阅更新，${failed} 个失败：${failedNames.join('、')}`);
    } else {
      message.success(`已完成全部 ${ok} 个订阅更新`);
    }
    return failedMap;
  }, [message]);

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
      message.error(`切换自动更新失败：${formatErr(err)}`);
    }
  }, [message]);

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
      message.info(`已删除订阅「${sub.name}」`);
    } catch (err) {
      message.error(`删除订阅失败：${formatErr(err)}`);
    }
  }, [message]);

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
        message.success(`已保存代理编排「${saved.name}」`);
        return saved;
      }
      const saved = graph.id ? graph : { ...graph, id: `graph-${Date.now()}` };
      setProxyGraphs((prev) =>
        graph.id ? prev.map((g) => (g.id === graph.id ? saved : g)) : [saved, ...prev]
      );
      message.success(`已保存代理编排「${saved.name}」`);
      return saved;
    } catch (err) {
      message.error(`保存代理编排失败：${String(err)}`);
      throw err;
    }
  }, [message]);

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
      message.info(`已删除代理编排「${graph.name}」`);
    } catch (err) {
      message.error(`删除代理编排失败：${String(err)}`);
    }
  }, [message]);

  const handleGetGraphReferences = useCallback(async (id: string) => {
    if (isWailsRuntime()) {
      return api.proxy.getGraphReferences(id);
    }
    return { graphIds: [], graphNames: [], ruleIds: [], ruleNames: [], subscriptionIds: [], subscriptionNames: [], usedByDns: false };
  }, []);

  const handleTestGraph = useCallback(async (id: string) => {
    if (!isWailsRuntime()) {
      throw new Error('浏览器预览模式不支持真实链路测试');
    }
    const res = await api.proxy.testGraph(id);
    useTelemetryStore.getState().setGraphRuntimeStates(await api.proxy.getGraphRuntimeStates());
    return res;
  }, []);

  const handleTestGraphWithOptions = useCallback(async (id: string, opts: GraphTestOptions) => {
    if (!isWailsRuntime()) {
      throw new Error('浏览器预览模式不支持真实链路测试');
    }
    const res = await api.proxy.testGraphWithOptions(id, opts);
    useTelemetryStore.getState().setGraphRuntimeStates(await api.proxy.getGraphRuntimeStates());
    return res;
  }, []);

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
      message.success(`已切换「${groupName}」→ ${member}`);
    } catch (err) {
      message.error(`切换策略组成员失败：${formatErr(err)}`);
    }
  }, [message]);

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
        onMinimize={() => (isWailsRuntime() ? api.app.minimize() : message.info('桌面窗口最小化'))}
        onToggleMaximize={() => (isWailsRuntime() ? api.app.toggleMaximize() : message.info('桌面窗口最大化切换'))}
        onClose={() => (isWailsRuntime() ? api.app.close() : message.info('关闭窗口'))}
      />

      <AppSubNavBar />

      <TunStoppedBanner
        tunStopped={runtimeLoaded && !runtimeInfo.tunRunning}
        helperOutdated={runtimeLoaded && Boolean(runtimeInfo.helperRunning && runtimeInfo.helperOutdated)}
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
          key={activeNav}
          className={`page-transition min-w-0 ${
            activeNav === 'settings' ? 'w-full' : 'flex-1 min-h-0 flex flex-col'
          }`}
        >
        {activeNav === 'proxies' && (
          <ConnectedProxyPoolView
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
        )}

        {activeNav === 'rules' && (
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
                message.success('规则已保存并实时热加载');
              } catch (err) {
                message.error(`保存规则失败：${formatErr(err)}`);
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
                message.info('已删除分流规则');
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
                message.success('规则优先级已更新');
              } catch (err) {
                message.error(`更新规则优先级失败：${formatErr(err)}`);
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
                message.error(`切换规则状态失败：${formatErr(err)}`);
              }
            }}
            onUpdateTarget={async (id, target) => {
              try {
                if (isWailsRuntime()) {
                  const next = await api.rule.updateTarget(id, target);
                  setRules(next);
                  useTelemetryStore.getState().seedRuleHits(next);
                }
                message.success(`已切换至 ${resolveTargetLabel(target)}`);
              } catch (err) {
                message.error(`切换规则目标失败：${formatErr(err)}`);
              }
            }}
            onTestMatch={(proc, dom) => api.rule.testMatch(proc, dom)}
            onJumpConnections={() => {
              setConnSubTab('active');
              setActiveNav('connections');
            }}
          />
          </Suspense>
        )}

        {activeNav === 'connections' && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <ConnectedConnectionsView
              resolveTargetLabel={resolveTargetLabel}
              resolveTargetColor={resolveTargetColor}
            />
          </Suspense>
        )}

        {activeNav === 'dns' && (
          <Suspense fallback={<ViewLoadingFallback />}>
            <ConnectedDnsView />
          </Suspense>
        )}

        {activeNav === 'settings' && (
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
                message.success('设置已保存');
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                message.error(`保存设置失败：${msg}`);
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
                message.success('已保存 DNS 引擎配置');
              } catch (err) {
                message.error(`保存 DNS 配置失败：${formatErr(err)}`);
              }
            }}
            onAddDoh={async (name, url) => {
              try {
                if (isWailsRuntime()) {
                  setDnsConfig(await api.dns.addDoh(name, url));
                }
                message.success('已添加并选中自定义 DoH 上游');
              } catch (err) {
                message.error(String(err));
              }
            }}
            onDeleteDoh={async (id) => {
              try {
                if (isWailsRuntime()) {
                  setDnsConfig(await api.dns.deleteDoh(id));
                }
                message.success('已删除自定义 DoH 上游');
              } catch (err) {
                message.error(String(err));
              }
            }}
            onConfigRestored={loadAll}
          />
          </Suspense>
        )}
        </div>
      </main>

      <RuleModal
        open={presetRuleDraft !== null}
        initialDraft={presetRuleDraft}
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
              setHighlightedRuleId(added?.id || null);
            }
            message.success('规则已保存并实时热加载');
            setPresetRuleDraft(null);
            setActiveNav('rules');
          } catch (err) {
            message.error(`保存规则失败：${formatErr(err)}`);
          }
        }}
      />
    </div>
  );
};

export default function App() {
  const themeMode = useConfigStore((s) => s.settings.themeMode);
  const flagFont = useConfigStore((s) => s.settings.flagFont);
  const primaryColor = useConfigStore((s) => s.settings.primaryColor);
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
  );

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
