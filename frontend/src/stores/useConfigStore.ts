import { create } from 'zustand';
import { isWailsRuntime } from '../api/client';
import { DEFAULT_DNS, DEFAULT_RUNTIME, DEFAULT_SETTINGS, LANGUAGE_STORAGE_KEY, THEME_MODE_STORAGE_KEY } from '../constants/defaults';
import type {
  AppSettings,
  DNSConfig,
  ProxyGraph,
  ProxyNode,
  RoutingRule,
  RuntimeInfo,
  StaticDNSRule,
  Subscription,
} from '../types';

type Updater<T> = T | ((prev: T) => T);
const resolveUpdater = <T,>(next: Updater<T>, prev: T): T =>
  typeof next === 'function' ? (next as (p: T) => T)(prev) : next;

export interface ConfigState {
  runtimeInfo: RuntimeInfo;
  runtimeLoaded: boolean;
  settings: AppSettings;
  proxies: ProxyNode[];
  subscriptions: Subscription[];
  proxyGraphs: ProxyGraph[];
  rules: RoutingRule[];
  dnsConfig: DNSConfig;
  staticDns: StaticDNSRule[];
  excludedDomains: string[];

  setRuntimeInfo: (next: Updater<RuntimeInfo>) => void;
  setRuntimeLoaded: (loaded: boolean) => void;
  setTunRunning: (running: boolean) => void;
  setSettings: (next: Updater<AppSettings>) => void;
  setProxies: (next: Updater<ProxyNode[]>) => void;
  setSubscriptions: (next: Updater<Subscription[]>) => void;
  setProxyGraphs: (next: Updater<ProxyGraph[]>) => void;
  setRules: (next: Updater<RoutingRule[]>) => void;
  setDnsConfig: (next: Updater<DNSConfig>) => void;
  setStaticDns: (next: Updater<StaticDNSRule[]>) => void;
  setExcludedDomains: (next: Updater<string[]>) => void;
}

export const useConfigStore = create<ConfigState>((set) => ({
  runtimeInfo: DEFAULT_RUNTIME,
  runtimeLoaded: !isWailsRuntime(),
  settings: DEFAULT_SETTINGS,
  proxies: [],
  subscriptions: [],
  proxyGraphs: [],
  rules: [],
  dnsConfig: DEFAULT_DNS,
  staticDns: [],
  excludedDomains: ['*.lan', '*.local', 'localhost', '*.home.arpa'],

  setRuntimeInfo: (next) =>
    set((s) => ({ runtimeInfo: resolveUpdater(next, s.runtimeInfo) })),
  setRuntimeLoaded: (loaded) =>
    set((s) => (s.runtimeLoaded === loaded ? s : { runtimeLoaded: loaded })),
  setTunRunning: (running) =>
    set((s) =>
      s.runtimeInfo.tunRunning === running
        ? s
        : { runtimeInfo: { ...s.runtimeInfo, tunRunning: running } }
    ),
  setSettings: (next) =>
    set((s) => {
      const resolved = resolveUpdater(next, s.settings);
      try {
        if (resolved.themeMode === 'light' || resolved.themeMode === 'dark' || resolved.themeMode === 'system') {
          localStorage.setItem(THEME_MODE_STORAGE_KEY, resolved.themeMode);
        }
        if (
          resolved.language === 'system' ||
          resolved.language === 'zh-CN' ||
          resolved.language === 'en' ||
          resolved.language === 'ja' ||
          resolved.language === 'ko' ||
          resolved.language === 'fr' ||
          resolved.language === 'ru'
        ) {
          localStorage.setItem(LANGUAGE_STORAGE_KEY, resolved.language);
        }
      } catch {
        // Ignore storage access errors.
      }
      return { settings: resolved };
    }),
  setProxies: (next) =>
    set((s) => ({ proxies: resolveUpdater(next, s.proxies) })),
  setSubscriptions: (next) =>
    set((s) => ({ subscriptions: resolveUpdater(next, s.subscriptions) })),
  setProxyGraphs: (next) =>
    set((s) => ({ proxyGraphs: resolveUpdater(next, s.proxyGraphs) })),
  setRules: (next) =>
    set((s) => ({ rules: resolveUpdater(next, s.rules) })),
  setDnsConfig: (next) =>
    set((s) => ({ dnsConfig: resolveUpdater(next, s.dnsConfig) })),
  setStaticDns: (next) =>
    set((s) => ({ staticDns: resolveUpdater(next, s.staticDns) })),
  setExcludedDomains: (next) =>
    set((s) => ({ excludedDomains: resolveUpdater(next, s.excludedDomains) })),
}));
