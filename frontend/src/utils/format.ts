import type { RoutingRule } from '../types';

export const formatBytes = (bytes: number): string => {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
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

export const formatRelativeAgo = (targetSec: number, nowSec: number): string => {
  const diff = Math.max(0, nowSec - targetSec);
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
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

export const latencyErrorLabel = (errorText?: string): string => {
  const raw = (errorText || '').trim();
  if (!raw) return '失败';
  const s = raw.toLowerCase();
  if (s.includes('timeout') || s.includes('deadline exceeded')) return '超时';
  if (s.includes('connection reset')) return '连接重置';
  if (s.includes('connection refused')) return '拒绝连接';
  if (s.includes('broken pipe') || /\beof\b/.test(s)) return '连接断开';
  if (s.includes('no such host') || s.includes('lookup ')) return 'DNS 失败';
  if (s.includes('x509') || s.includes('certificate') || s.includes('tls')) return 'TLS 错误';
  if (
    s.includes('unknown version') ||
    s.includes('unsupported') ||
    s.includes('malformed') ||
    s.includes('invalid reply')
  ) {
    return '协议错误';
  }
  if (s.includes('authentication failed') || s.includes('unauthorized') || s.includes('forbidden')) {
    return '认证失败';
  }
  if (s.includes('unreachable')) return '网络不可达';
  const httpMatch = raw.match(/\bHTTP\s+(\d{3})\b/i);
  if (httpMatch) return `HTTP ${httpMatch[1]}`;
  return '失败';
};

export const DEFAULT_RULE_ID = 'rule-catchall';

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

export const LB_STRATEGY_LABELS: Record<string, string> = {
  'round-robin': '轮询 (Round-Robin)',
  'least-conn': '最少连接 (Least-Conn)',
  'lowest-latency': '最低延迟 (Lowest-Latency)',
  random: '随机 (Random)',
};

export const PRIMARY_COLORS = [
  { hex: '#1677ff', name: '拂晓蓝' },
  { hex: '#722ed1', name: '酱紫' },
  { hex: '#13c2c2', name: '明青' },
  { hex: '#52c41a', name: '极光绿' },
  { hex: '#fa541c', name: '火山橙' },
];
