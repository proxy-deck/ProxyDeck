import { create } from 'zustand';
import type {
  ConnectionsSubTab,
  DnsSubTab,
  NavKey,
  ProxyPoolSubTab,
  RoutingRule,
  UpdateCheckResult,
} from '../types';

export interface UIState {
  activeNav: NavKey;
  proxySubTab: ProxyPoolSubTab;
  connSubTab: ConnectionsSubTab;
  dnsSubTab: DnsSubTab;
  proxyGraphResetSeq: number;
  tunLoading: boolean;
  helperAction: 'install' | 'uninstall' | null;
  presetRuleDraft: Partial<RoutingRule> | null;
  highlightedRuleId: string | null;
  isFullscreen: boolean;
  updateInfo: UpdateCheckResult | null;
  updateChecking: boolean;
  updateError: string | null;
  updateCheckedAt: number | null;

  setActiveNav: (nav: NavKey) => void;
  setProxySubTab: (tab: ProxyPoolSubTab) => void;
  setConnSubTab: (tab: ConnectionsSubTab) => void;
  setDnsSubTab: (tab: DnsSubTab) => void;
  bumpProxyGraphResetSeq: () => void;
  setTunLoading: (loading: boolean) => void;
  setHelperAction: (action: 'install' | 'uninstall' | null) => void;
  setPresetRuleDraft: (draft: Partial<RoutingRule> | null) => void;
  setHighlightedRuleId: (id: string | null) => void;
  setIsFullscreen: (fs: boolean) => void;
  setUpdateInfo: (info: UpdateCheckResult | null) => void;
  setUpdateChecking: (checking: boolean) => void;
  setUpdateError: (error: string | null) => void;
  setUpdateCheckedAt: (ts: number | null) => void;
}

export const useUIStore = create<UIState>((set) => ({
  activeNav: 'proxies',
  proxySubTab: 'subs',
  connSubTab: 'active',
  dnsSubTab: 'logs',
  proxyGraphResetSeq: 0,
  tunLoading: false,
  helperAction: null,
  presetRuleDraft: null,
  highlightedRuleId: null,
  isFullscreen: false,
  updateInfo: null,
  updateChecking: false,
  updateError: null,
  updateCheckedAt: null,

  setActiveNav: (nav) => set({ activeNav: nav }),
  setProxySubTab: (tab) => set({ proxySubTab: tab }),
  setConnSubTab: (tab) => set({ connSubTab: tab }),
  setDnsSubTab: (tab) => set({ dnsSubTab: tab }),
  bumpProxyGraphResetSeq: () =>
    set((s) => ({ proxyGraphResetSeq: s.proxyGraphResetSeq + 1 })),
  setTunLoading: (loading) => set({ tunLoading: loading }),
  setHelperAction: (action) => set({ helperAction: action }),
  setPresetRuleDraft: (draft) => set({ presetRuleDraft: draft }),
  setHighlightedRuleId: (id) => set({ highlightedRuleId: id }),
  setIsFullscreen: (fs) =>
    set((s) => (s.isFullscreen === fs ? s : { isFullscreen: fs })),
  setUpdateInfo: (info) => set({ updateInfo: info }),
  setUpdateChecking: (checking) => set({ updateChecking: checking }),
  setUpdateError: (error) => set({ updateError: error }),
  setUpdateCheckedAt: (ts) => set({ updateCheckedAt: ts }),
}));
