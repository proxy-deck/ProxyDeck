import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AppProvider, useApp, useThemeToken } from './components/ui';
import { api, isWailsRuntime } from './api/client';
import { TitleBar } from './components/TitleBar';
import { ProxyPoolView } from './views/ProxyPoolView';
import { RulesView } from './views/RulesView';
import { RuleModal } from './views/RuleModal';
import { ConnectionsView } from './views/ConnectionsView';
import { DnsView } from './views/DnsView';
import { SettingsView } from './views/SettingsView';
import { DEFAULT_DNS, DEFAULT_RUNTIME, DEFAULT_SETTINGS } from './constants/defaults';
import { flagFontFamily, flagFontStack } from './constants/flagFonts';
import type {
  ActiveConnection,
  AppSettings,
  ConnectionLog,
  ConnectionLogQuery,
  DNSCacheEntry,
  DNSConfig,
  DNSLogEntry,
  DNSLogQuery,
  NavKey,
  ProxyGroup,
  ProxyNode,
  RoutingRule,
  RuntimeInfo,
  StaticDNSRule,
  Subscription,
  TrafficPoint,
} from './types';

const ProxyDeckShell: React.FC<{
  settings: AppSettings;
  setSettings: React.Dispatch<React.SetStateAction<AppSettings>>;
}> = ({ settings, setSettings }) => {
  const { message, modal } = useApp();
  const { token } = useThemeToken();

  const [activeNav, setActiveNav] = useState<NavKey>('proxies');
  const [runtimeInfo, setRuntimeInfo] = useState<RuntimeInfo>(DEFAULT_RUNTIME);
  const [tunLoading, setTunLoading] = useState(false);
  const [helperAction, setHelperAction] = useState<'install' | 'uninstall' | null>(null);

  const [proxies, setProxies] = useState<ProxyNode[]>([]);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [proxyGroups, setProxyGroups] = useState<ProxyGroup[]>([]);
  const [rules, setRules] = useState<RoutingRule[]>([]);
  const [connections, setConnections] = useState<ActiveConnection[]>([]);
  const [connLogs, setConnLogs] = useState<ConnectionLog[]>([]);
  const [connLogMeta, setConnLogMeta] = useState({ total: 0, groupTotal: 0, allTotal: 0, blockedCount: 0 });
  const [connLogQuery, setConnLogQuery] = useState<ConnectionLogQuery>({ limit: 100 });
  const [dnsConfig, setDnsConfig] = useState<DNSConfig>(DEFAULT_DNS);
  const [dnsLogs, setDnsLogs] = useState<DNSLogEntry[]>([]);
  const [dnsLogMeta, setDnsLogMeta] = useState({ total: 0, allTotal: 0 });
  const [dnsLogQuery, setDnsLogQuery] = useState<DNSLogQuery>({ limit: 100 });
  const [dnsCache, setDnsCache] = useState<DNSCacheEntry[]>([]);
  const [staticDns, setStaticDns] = useState<StaticDNSRule[]>([]);
  const [excludedDomains, setExcludedDomains] = useState<string[]>([
    '*.lan',
    '*.local',
    'localhost',
    '*.home.arpa',
  ]);

  const [upRate, setUpRate] = useState(0);
  const [downRate, setDownRate] = useState(0);
  const [totalUpBytes, setTotalUpBytes] = useState(0);
  const [totalDownBytes, setTotalDownBytes] = useState(0);
  const [trafficRange, setTrafficRange] = useState('1m');
  const [trafficHistory, setTrafficHistory] = useState<TrafficPoint[]>([]);
  const [livePaused, setLivePaused] = useState(false);
  const [presetRuleDraft, setPresetRuleDraft] = useState<Partial<RoutingRule> | null>(null);
  const [highlightedRuleId, setHighlightedRuleId] = useState<string | null>(null);
  const clearHighlightedRule = useCallback(() => setHighlightedRuleId(null), []);

  const loadAll = useCallback(async () => {
    if (!isWailsRuntime()) return;
    try {
      const [rt, st, prx, subs, grps, rls, dnsCfg, stDns, excl, hist, conns, cLogs, dLogs, dCache] =
        await Promise.all([
          api.app.getRuntimeInfo(),
          api.app.getSettings(),
          api.proxy.list(),
          api.proxy.listSubs(),
          api.proxy.listGroups(),
          api.rule.list(),
          api.dns.getConfig(),
          api.dns.listStatic(),
          api.dns.listExcluded(),
          api.conn.getHistory('1m'),
          api.conn.listActive(),
          api.conn.queryLogs({ limit: 100 }),
          api.dns.queryLogs({ limit: 100 }),
          api.dns.listCache(),
        ]);
      setRuntimeInfo(rt);
      setSettings(st);
      setProxies(prx);
      setSubscriptions(subs);
      setProxyGroups(grps);
      setRules(rls);
      setDnsConfig(dnsCfg);
      setStaticDns(stDns);
      setExcludedDomains(excl);
      setTrafficHistory(hist);
      setConnections(conns);
      setConnLogs(cLogs.items);
      setConnLogMeta({ total: cLogs.total, groupTotal: cLogs.groupTotal ?? 0, allTotal: cLogs.allTotal, blockedCount: cLogs.blockedCount });
      setDnsLogs(dLogs.items);
      setDnsLogMeta({ total: dLogs.total, allTotal: dLogs.allTotal });
      setDnsCache(dCache);
    } catch (err) {
      message.error(`初始化数据失败：${String(err)}`);
    }
  }, [message, setSettings]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Subscribe to Wails 1s telemetry snapshot.
  useEffect(() => {
    if (!isWailsRuntime()) return;
    const unsub = api.subscribeTelemetry((snap) => {
      setRuntimeInfo((prev) =>
        prev.tunRunning === snap.tunRunning ? prev : { ...prev, tunRunning: snap.tunRunning }
      );
      if (livePaused) return;
      setUpRate(snap.upRate || 0);
      setDownRate(snap.downRate || 0);
      setTotalUpBytes(snap.totalUpBytes || 0);
      setTotalDownBytes(snap.totalDownBytes || 0);
      setConnections(snap.connections || []);
      if (snap.ruleHits) {
        setRules((prev) => {
          let changed = false;
          const next = prev.map((r) => {
            const hit = snap.ruleHits[r.id];
            if (hit !== undefined && hit !== r.hits) {
              changed = true;
              return { ...r, hits: hit };
            }
            return r;
          });
          return changed ? next : prev;
        });
      }
      if (trafficRange === '1m' && snap.latestPoint) {
        setTrafficHistory((prev) => [...prev.slice(-19), snap.latestPoint]);
      }
    });
    return unsub;
  }, [livePaused, trafficRange]);

  // Update each proxy's latency as soon as an individual test completes.
  useEffect(() => {
    if (!isWailsRuntime()) return;
    const unsub = api.subscribeProxyLatency((res) => {
      const testedAt = res.lastTestedAt && res.lastTestedAt > 0 ? res.lastTestedAt : Math.floor(Date.now() / 1000);
      setProxies((prev) =>
        prev.map((p) =>
          p.id === res.id
            ? {
                ...p,
                latency: res.latency,
                status: res.status,
                lastTestedAt: testedAt,
                lastError: res.latency > 0 ? '' : res.error || '',
              }
            : p
        )
      );
    });
    return unsub;
  }, []);

  // Keep connection/DNS logs (queried from SQLite) and DNS cache live while their pages are visible.
  useEffect(() => {
    if (!isWailsRuntime()) return;
    if (activeNav !== 'connections' && activeNav !== 'dns') return;
    let cancelled = false;
    const refresh = () => {
      if (activeNav === 'connections') {
        api.conn
          .queryLogs(connLogQuery)
          .then((page) => {
            if (!cancelled) {
              setConnLogs(page.items);
              setConnLogMeta({ total: page.total, groupTotal: page.groupTotal ?? 0, allTotal: page.allTotal, blockedCount: page.blockedCount });
            }
          })
          .catch(() => {});
      } else {
        api.dns
          .queryLogs(dnsLogQuery)
          .then((page) => {
            if (!cancelled) {
              setDnsLogs(page.items);
              setDnsLogMeta({ total: page.total, allTotal: page.allTotal });
            }
          })
          .catch(() => {});
        api.dns
          .listCache()
          .then((items) => {
            if (!cancelled) setDnsCache(items);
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
  }, [activeNav, connLogQuery, dnsLogQuery]);

  const effectivePlatform: 'mac' | 'win' = useMemo(() => {
    if (settings.windowPlatform === 'mac') return 'mac';
    if (settings.windowPlatform === 'win') return 'win';
    return runtimeInfo.os === 'windows' ? 'win' : 'mac';
  }, [settings.windowPlatform, runtimeInfo.os]);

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
      const grp = proxyGroups.find((g) => g.id === targetId);
      if (grp) return `${grp.name} (${grp.mode === 'chain' ? 'Chain' : 'LB'})`;
      const found = proxies.find((p) => p.id === targetId);
      return found ? found.name : targetId;
    },
    [proxies, proxyGroups, subscriptions]
  );

  const resolveTargetColor = useCallback(
    (targetId: string): string => {
      if (targetId === 'DIRECT') return 'green';
      if (targetId === 'REJECT') return 'red';
      if (targetId.startsWith('sub-group:') || targetId.startsWith('sub-policy:') || targetId.startsWith('sub-pg:')) {
        return 'geekblue';
      }
      const grp = proxyGroups.find((g) => g.id === targetId);
      if (grp) return grp.mode === 'chain' ? 'purple' : 'cyan';
      return 'blue';
    },
    [proxyGroups]
  );

  const activeConnCountByRule = useMemo(() => {
    const map: Record<string, number> = {};
    connections.forEach((c) => {
      if (c.ruleId) map[c.ruleId] = (map[c.ruleId] || 0) + 1;
    });
    return map;
  }, [connections]);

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
        setProxies(await api.proxy.list());
      } else {
        setProxies((prev) =>
          node.id ? prev.map((p) => (p.id === node.id ? node : p)) : [{ ...node, id: `p-${Date.now()}` }, ...prev]
        );
      }
      message.success(node.id ? `已更新节点「${node.name}」` : `已添加节点「${node.name}」`);
    } catch (err) {
      message.error(`保存节点失败：${String(err)}`);
    }
  }, [message]);

  const defaultTestUrl = settings.latencyTestUrl || 'http://cp.cloudflare.com/generate_204';
  const testUrls = useMemo(
    () =>
      settings.latencyTestUrls && settings.latencyTestUrls.length > 0
        ? settings.latencyTestUrls
        : [defaultTestUrl],
    [settings.latencyTestUrls, defaultTestUrl]
  );

  const handleDeleteProxy = useCallback(async (id: string, name: string) => {
    if (isWailsRuntime()) {
      await api.proxy.remove(id);
      setProxies(await api.proxy.list());
      setProxyGroups(await api.proxy.listGroups());
    } else {
      setProxies((prev) => prev.filter((p) => p.id !== id));
    }
    message.info(`已删除节点「${name}」`);
  }, [message]);

  const handleTestOne = useCallback(async (id: string) => {
    if (!isWailsRuntime()) {
      message.info('浏览器预览模式不支持真实代理测速');
      return;
    }
    const res = await api.proxy.testOne(id);
    setProxies(await api.proxy.list());
    if (res && res.latency < 0) {
      message.warning(res.error ? `测速失败：${res.error}` : '节点测速超时');
    } else {
      message.success('单节点测速完成');
    }
  }, [message]);

  const handleTestGroup = useCallback(async (source: string) => {
    if (!isWailsRuntime()) return;
    await api.proxy.testGroup(source);
    setProxies(await api.proxy.list());
    message.success(`已完成「${source}」分组测速`);
  }, [message]);

  const handleTestAll = useCallback(async () => {
    if (!isWailsRuntime()) return;
    await api.proxy.testAll();
    setProxies(await api.proxy.list());
    message.success('已完成全部代理节点延迟测速');
  }, [message]);

  const handleAddSub = useCallback(async (req: Parameters<typeof api.proxy.addSub>[0]) => {
    try {
      if (isWailsRuntime()) {
        const sub = await api.proxy.addSub(req);
        setSubscriptions(await api.proxy.listSubs());
        setProxies(await api.proxy.list());
        message.success(`订阅「${sub.name}」已拉取 ${sub.nodeCount} 个节点`);
      }
    } catch (err) {
      message.error(`拉取订阅失败：${String(err)}`);
      throw err;
    }
  }, [message]);

  const handleUpdateSub = useCallback(async (sub: Subscription) => {
    try {
      if (isWailsRuntime()) {
        const updated = await api.proxy.updateSub(sub);
        setSubscriptions(await api.proxy.listSubs());
        setProxies(await api.proxy.list());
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
  }, [message]);

  const handleSyncSub = useCallback(async (sub: Subscription) => {
    try {
      if (isWailsRuntime()) {
        const updated = await api.proxy.syncSub(sub.id);
        setSubscriptions(await api.proxy.listSubs());
        setProxies(await api.proxy.list());
        message.success(`已同步「${updated.name}」(${updated.nodeCount} 个节点)`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      message.error(`更新「${sub.name}」失败：${msg}`);
      throw err;
    }
  }, [message]);

  const handleSyncSubs = useCallback(async (subs: Subscription[]) => {
    const failedMap: Record<string, string> = {};
    if (!isWailsRuntime() || subs.length === 0) return failedMap;
    const results = await Promise.allSettled(subs.map((sub) => api.proxy.syncSub(sub.id)));
    setSubscriptions(await api.proxy.listSubs());
    setProxies(await api.proxy.list());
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
    if (isWailsRuntime()) {
      await api.proxy.updateSub(next);
      setSubscriptions(await api.proxy.listSubs());
    } else {
      setSubscriptions((prev) => prev.map((s) => (s.id === sub.id ? next : s)));
    }
  }, []);

  const handleDeleteSub = useCallback(async (sub: Subscription) => {
    if (isWailsRuntime()) {
      await api.proxy.removeSub(sub.id);
      setSubscriptions(await api.proxy.listSubs());
      setProxies(await api.proxy.list());
    }
    message.info(`已删除订阅「${sub.name}」`);
  }, [message]);

  const handleSaveGroup = useCallback(async (grp: ProxyGroup) => {
    try {
      if (isWailsRuntime()) {
        await api.proxy.saveGroup(grp);
        setProxyGroups(await api.proxy.listGroups());
      } else {
        setProxyGroups((prev) =>
          grp.id ? prev.map((g) => (g.id === grp.id ? grp : g)) : [{ ...grp, id: `g-${Date.now()}` }, ...prev]
        );
      }
      message.success(`已保存代理组「${grp.name}」`);
    } catch (err) {
      message.error(`保存代理组失败：${String(err)}`);
      throw err;
    }
  }, [message]);

  const handleDeleteGroup = useCallback(async (grp: ProxyGroup) => {
    if (isWailsRuntime()) {
      await api.proxy.removeGroup(grp.id);
      setProxyGroups(await api.proxy.listGroups());
    } else {
      setProxyGroups((prev) => prev.filter((g) => g.id !== grp.id));
    }
    message.info(`已删除代理组「${grp.name}」`);
  }, [message]);

  const handleSelectSubGroupMember = useCallback(async (subId: string, groupName: string, member: string) => {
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
  }, [message]);

  return (
    <div
      className="h-screen w-screen overflow-hidden flex flex-col"
      style={{ backgroundColor: token.colorBgLayout, color: token.colorText }}
    >
      <TitleBar
        activeNav={activeNav}
        onSelectNav={setActiveNav}
        platform={effectivePlatform}
        primaryColor={settings.primaryColor}
        tunRunning={runtimeInfo.tunRunning}
        tunLoading={tunLoading}
        upRate={upRate}
        downRate={downRate}
        onToggleTun={handleToggleTun}
        onMinimize={() => (isWailsRuntime() ? api.app.minimize() : message.info('桌面窗口最小化'))}
        onToggleMaximize={() => (isWailsRuntime() ? api.app.toggleMaximize() : message.info('桌面窗口最大化切换'))}
        onClose={() => (isWailsRuntime() ? api.app.close() : message.info('关闭窗口'))}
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
          <ProxyPoolView
            proxies={proxies}
            subscriptions={subscriptions}
            proxyGroups={proxyGroups}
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
            onSaveGroup={handleSaveGroup}
            onDeleteGroup={handleDeleteGroup}
            onSelectSubGroupMember={handleSelectSubGroupMember}
          />
        )}

        {activeNav === 'rules' && (
          <RulesView
            rules={rules}
            proxies={proxies}
            proxyGroups={proxyGroups}
            subscriptions={subscriptions}
            activeConnCountByRule={activeConnCountByRule}
            resolveTargetLabel={resolveTargetLabel}
            resolveTargetColor={resolveTargetColor}
            highlightedRuleId={highlightedRuleId}
            onClearHighlightedRule={clearHighlightedRule}
            onSaveRule={async (rule) => {
              if (isWailsRuntime()) {
                setRules(await api.rule.save(rule));
              }
              message.success('规则已保存并实时热加载');
            }}
            onDeleteRule={async (id) => {
              try {
                if (isWailsRuntime()) {
                  setRules(await api.rule.remove(id));
                }
                message.info('已删除分流规则');
              } catch (err) {
                message.error(String(err));
              }
            }}
            onReorderRules={async (ids) => {
              if (isWailsRuntime()) {
                setRules(await api.rule.reorder(ids));
              }
              message.success('规则优先级已更新');
            }}
            onToggleRule={async (id, enabled) => {
              if (isWailsRuntime()) {
                setRules(await api.rule.toggle(id, enabled));
              }
            }}
            onUpdateTarget={async (id, target) => {
              if (isWailsRuntime()) {
                setRules(await api.rule.updateTarget(id, target));
              }
              message.success(`已切换至 ${resolveTargetLabel(target)}`);
            }}
            onTestMatch={(proc, dom) => api.rule.testMatch(proc, dom)}
            onJumpConnections={() => setActiveNav('connections')}
          />
        )}

        {activeNav === 'connections' && (
          <ConnectionsView
            connections={connections}
            dnsMode={dnsConfig.mode}
            upRate={upRate}
            downRate={downRate}
            totalUpBytes={totalUpBytes}
            totalDownBytes={totalDownBytes}
            trafficRange={trafficRange}
            trafficHistory={trafficHistory}
            livePaused={livePaused}
            primaryColor={settings.primaryColor}
            onTogglePause={() => setLivePaused((v) => !v)}
            onChangeRange={async (range) => {
              setTrafficRange(range);
              if (isWailsRuntime()) {
                setTrafficHistory(await api.conn.getHistory(range));
              }
            }}
            onCloseConn={async (id) => {
              if (isWailsRuntime()) {
                await api.conn.close(id);
                setConnections(await api.conn.listActive());
              }
              message.info('已断开该连接');
            }}
            onCloseAll={async () => {
              if (isWailsRuntime()) {
                await api.conn.closeAll();
                setConnections([]);
              }
              message.info('已断开全部活跃连接');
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
                note: `来自活跃连接快速创建 (${conn.process})`,
              });
            }}
            resolveTargetLabel={resolveTargetLabel}
            resolveTargetColor={resolveTargetColor}
            logs={connLogs}
            totalLogCount={connLogMeta.total}
            groupTotal={connLogMeta.groupTotal}
            allTotalLogCount={connLogMeta.allTotal}
            blockedCount={connLogMeta.blockedCount}
            onLogQueryChange={setConnLogQuery}
            onClearLogs={async () => {
              if (isWailsRuntime()) await api.conn.clearLogs();
              setConnLogs([]);
              setConnLogMeta({ total: 0, groupTotal: 0, allTotal: 0, blockedCount: 0 });
              message.info('已清空连接日志');
            }}
            onQuickAddLogRule={(log, mode) => {
              setPresetRuleDraft({
                name:
                  mode === 'DOMAIN'
                    ? `${log.process} → ${log.domain}`
                    : `${log.process} 放行`,
                processes: [log.process],
                dests: mode === 'DOMAIN' ? [log.domain] : ['*'],
                note: mode === 'DOMAIN' ? `放行 ${log.process} 访问 ${log.domain}` : `来自连接日志一键放行`,
              });
            }}
          />
        )}

        {activeNav === 'dns' && (
          <DnsView
            dnsConfig={dnsConfig}
            dnsLogs={dnsLogs}
            dnsLogTotal={dnsLogMeta.total}
            dnsLogAllTotal={dnsLogMeta.allTotal}
            onLogQueryChange={setDnsLogQuery}
            dnsCache={dnsCache}
            staticDns={staticDns}
            excludedDomains={excludedDomains}
            onSetMode={async (mode) => {
              if (isWailsRuntime()) {
                setDnsConfig(await api.dns.setMode(mode));
                setDnsCache(await api.dns.listCache());
              } else {
                setDnsConfig((prev) => ({ ...prev, mode }));
              }
              message.success(mode === 'fake-ip' ? '已切换为 Fake-IP 模式' : '已切换为本地 DoH + 智能缓存模式');
            }}
            onClearLogs={async () => {
              if (isWailsRuntime()) await api.dns.clearLogs();
              setDnsLogs([]);
              setDnsLogMeta({ total: 0, allTotal: 0 });
              message.info('已清空 DNS 请求日志');
            }}
            onEditCache={async (domain, ip, ttl) => {
              if (isWailsRuntime()) {
                await api.dns.editCache(domain, ip, ttl);
                setDnsCache(await api.dns.listCache());
              }
              message.success('已更新本地 DNS 缓存');
            }}
            onDeleteCache={async (domain) => {
              if (isWailsRuntime()) {
                await api.dns.deleteCache(domain);
                setDnsCache(await api.dns.listCache());
              }
              message.info(dnsConfig.mode === 'fake-ip' ? `已移除 ${domain} 映射` : `已移除 ${domain} 缓存`);
            }}
            onClearCache={async () => {
              if (isWailsRuntime()) await api.dns.clearCache();
              setDnsCache([]);
              message.info(dnsConfig.mode === 'fake-ip' ? '已清空 Fake-IP 映射' : '已清空本地 DNS 缓存');
            }}
            onAddStatic={async (rule) => {
              if (isWailsRuntime()) {
                setStaticDns(await api.dns.addStatic(rule));
              }
              message.success('已添加固定 DNS 解析');
            }}
            onToggleStatic={async (id, enabled) => {
              if (isWailsRuntime()) {
                setStaticDns(await api.dns.toggleStatic(id, enabled));
              }
            }}
            onDeleteStatic={async (id) => {
              if (isWailsRuntime()) {
                setStaticDns(await api.dns.deleteStatic(id));
              }
              message.info('已删除固定解析记录');
            }}
            onAddExcluded={async (pat) => {
              if (isWailsRuntime()) {
                setExcludedDomains(await api.dns.addExcluded(pat));
              }
              message.success(`已排除域名模式「${pat}」`);
            }}
            onRemoveExcluded={async (pat) => {
              if (isWailsRuntime()) {
                setExcludedDomains(await api.dns.removeExcluded(pat));
              }
              message.info(`已移除排除规则「${pat}」`);
            }}
          />
        )}

        {activeNav === 'settings' && (
          <SettingsView
            settings={settings}
            dnsConfig={dnsConfig}
            runtimeInfo={runtimeInfo}
            proxies={proxies}
            proxyGroups={proxyGroups}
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
              if (isWailsRuntime()) {
                setDnsConfig(await api.dns.saveConfig(next));
              } else {
                setDnsConfig(next);
              }
              message.success('已保存 DNS 引擎配置');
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
          />
        )}
        </div>
      </main>

      <RuleModal
        open={presetRuleDraft !== null}
        initialDraft={presetRuleDraft}
        proxies={proxies}
        proxyGroups={proxyGroups}
        subscriptions={subscriptions}
        resolveTargetLabel={resolveTargetLabel}
        resolveTargetColor={resolveTargetColor}
        onCancel={() => setPresetRuleDraft(null)}
        onSave={async (rule) => {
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
        }}
      />
    </div>
  );
};

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [systemDark, setSystemDark] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)').matches : false
  );

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const isDark = settings.themeMode === 'dark' || (settings.themeMode === 'system' && systemDark);

  useEffect(() => {
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  }, [isDark]);

  useEffect(() => {
    const family = flagFontFamily(settings.flagFont);
    document.documentElement.style.setProperty('--flag-font', family);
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
  }, [settings.flagFont]);

  useEffect(() => {
    const primary = (settings.primaryColor || '#1677ff').trim();
    document.documentElement.style.setProperty('--primary', primary);
    document.documentElement.style.setProperty('--primary-foreground', '#ffffff');
    document.documentElement.style.setProperty('--ring', primary);
  }, [settings.primaryColor]);

  return (
    <AppProvider isDark={isDark}>
      <ProxyDeckShell settings={settings} setSettings={setSettings} />
    </AppProvider>
  );
}
