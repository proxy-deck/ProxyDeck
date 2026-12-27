import type { RoutingRule } from '../types';
import { t, type TFunction } from '../i18n';

export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.max(0, Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1));
  const val = bytes / Math.pow(1024, i);
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[i]}`;
};

export const formatDuration = (sec: number): string => {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`;
};

export const parseLocalDateTimeSec = (raw?: string): number => {
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const normalized = trimmed.includes('T') ? trimmed : trimmed.replace(' ', 'T');
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
};

export const formatRelativeAgo = (targetSec: number, nowSec: number, tr: TFunction = t): string => {
  const diff = Math.max(0, nowSec - targetSec);
  if (diff < 60) return tr('common.justNow');
  if (diff < 3600) return tr('common.minutesAgo', { n: Math.floor(diff / 60) });
  if (diff < 86400) return tr('common.hoursAgo', { n: Math.floor(diff / 3600) });
  return tr('common.daysAgo', { n: Math.floor(diff / 86400) });
};

const SUPPORTED_PROTOCOLS = new Set([
  'SOCKS5',
  'SOCKS',
  'HTTP',
  'HTTPS',
  'SSH',
  'TROJAN',
  'VMESS',
  'VLESS',
  'SS',
  'SHADOWSOCKS',
  'SSR',
  'SHADOWSOCKSR',
  'SNELL',
  'HYSTERIA',
  'HY',
  'HYSTERIA2',
  'HY2',
  'ANYTLS',
  'TUIC',
  'WIREGUARD',
  'WG',
  'MIERU',
  'SUDOKU',
  'MASQUE',
  'TRUSTTUNNEL',
  'SHADOWQUIC',
  'GOST-RELAY',
  'OPENVPN',
  'TAILSCALE',
  'ZEROTIER',
  'EASYTIER',
]);

export const isSupportedProtocol = (proto: string): boolean =>
  SUPPORTED_PROTOCOLS.has((proto || '').toUpperCase());

export const protocolColor = (proto: string): string => {
  const map: Record<string, string> = {
    SOCKS5: 'blue',
    HTTP: 'cyan',
    HTTPS: 'cyan',
    SSH: 'purple',
    Trojan: 'volcano',
    VMess: 'geekblue',
    VLESS: 'processing',
    SS: 'magenta',
    Hysteria2: 'gold',
    AnyTLS: 'lime',
  };
  return map[proto] || 'default';
};

export const latencyColorClass = (ms: number): string => {
  if (!ms || ms < 0) return 'opacity-50';
  if (ms < 100) return 'text-emerald-600 dark:text-emerald-400';
  if (ms < 220) return 'text-amber-600 dark:text-amber-400';
  return 'text-rose-600 dark:text-rose-400';
};

export const latencyDotClass = (ms: number): string => {
  if (!ms || ms < 0) return 'bg-zinc-400 dark:bg-zinc-500';
  if (ms < 100) return 'bg-emerald-500';
  if (ms < 220) return 'bg-amber-500';
  return 'bg-rose-500';
};

export const latencyErrorLabel = (errorText?: string, tr: TFunction = t): string => {
  const raw = (errorText || '').trim();
  if (!raw) return tr('error.failed');
  const s = raw.toLowerCase();
  if (
    s.includes('timeout') ||
    s.includes('timed out') ||
    s.includes('deadline exceeded') ||
    s.includes('did not properly respond') ||
    raw.includes('超时')
  ) {
    return tr('error.timeout');
  }
  if (s.includes('connection reset') || s.includes('forcibly closed')) {
    return tr('error.connectionReset');
  }
  if (s.includes('connection refused') || s.includes('actively refused')) {
    return tr('error.connectionRefused');
  }
  if (
    s.includes('broken pipe') ||
    s.includes('connection was aborted') ||
    s.includes('connection abort') ||
    /\beof\b/.test(s)
  ) {
    return tr('error.connectionClosed');
  }
  if (s.includes('no such host') || s.includes('lookup ')) return tr('error.dnsFailed');
  if (s.includes('x509') || s.includes('certificate') || s.includes('tls')) return tr('error.tlsError');
  if (
    s.includes('unknown version') ||
    s.includes('unsupported') ||
    s.includes('malformed') ||
    s.includes('invalid reply')
  ) {
    return tr('error.protocolError');
  }
  if (s.includes('authentication failed') || s.includes('unauthorized') || s.includes('forbidden')) {
    return tr('error.authFailed');
  }
  if (
    s.includes('unreachable') ||
    s.includes('no route to host') ||
    s.includes('host is down') ||
    s.includes('network is down')
  ) {
    return tr('error.unreachable');
  }
  const httpMatch = raw.match(/\bHTTP\s+(\d{3})\b/i);
  if (httpMatch) return `HTTP ${httpMatch[1]}`;
  return tr('error.failed');
};

export const DEFAULT_RULE_ID = 'rule-catchall';
export const DEFAULT_LAN_RULE_ID = 'rule-lan';

export const isCatchAllRule = (rule?: RoutingRule): boolean =>
  Boolean(
    rule &&
      (rule.id === DEFAULT_RULE_ID ||
        (!((rule.subMode === 'follow' || rule.subMode === 'override') && Boolean(rule.subscriptionId)) &&
          (!rule.processes || rule.processes.length === 0) &&
          Array.isArray(rule.dests) &&
          rule.dests.length === 1 &&
          rule.dests[0] === '*'))
  );

export const getLbStrategyLabel = (strategy: string, tr: TFunction = t): string => {
  switch (strategy) {
    case 'round-robin':
      return tr('lb.roundRobin');
    case 'least-conn':
      return tr('lb.leastConn');
    case 'lowest-latency':
      return tr('lb.lowestLatency');
    case 'random':
      return tr('lb.random');
    default:
      return strategy;
  }
};

export const PRIMARY_COLORS = [
  { hex: '#1677ff', nameKey: 'color.blue' as const },
  { hex: '#722ed1', nameKey: 'color.purple' as const },
  { hex: '#13c2c2', nameKey: 'color.cyan' as const },
  { hex: '#52c41a', nameKey: 'color.green' as const },
  { hex: '#fa541c', nameKey: 'color.orange' as const },
];
