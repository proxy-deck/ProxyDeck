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

export const protocolColor = (proto: string): string => {
  const map: Record<string, string> = {
    SOCKS5: 'blue',
    HTTP: 'cyan',
    HTTPS: 'cyan',
    SSH: 'purple',
    Trojan: 'volcano',
    VMess: 'geekblue',
    SS: 'magenta',
  };
  return map[proto] || 'default';
};

export const latencyColorClass = (ms: number): string => {
  if (!ms || ms < 0) return 'opacity-50';
  if (ms < 100) return 'text-[#389e0d]';
  if (ms < 220) return 'text-[#d48806]';
  return 'text-[#cf1322]';
};

export const isCatchAllRule = (rule?: RoutingRule): boolean =>
  Boolean(
    rule &&
      (!rule.processes || rule.processes.length === 0) &&
      Array.isArray(rule.dests) &&
      rule.dests.length === 1 &&
      rule.dests[0] === '*'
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
