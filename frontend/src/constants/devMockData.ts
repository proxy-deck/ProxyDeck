import {
  GRAPH_ENTRY_NODE_ID,
  GRAPH_EXIT_NODE_ID,
  type ActiveConnection,
  type AppSettings,
  type ConnectionLog,
  type DNSCacheEntry,
  type DNSLogEntry,
  type GraphRuntimeState,
  type ProxyGraph,
  type ProxyNode,
  type RoutingRule,
  type RuntimeInfo,
  type StaticDNSRule,
  type Subscription,
  type TrafficPoint,
} from '../types';
import { DEFAULT_SETTINGS } from './defaults';

function formatLocalTime(sec: number): string {
  const d = new Date(sec * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatClock(sec: number): string {
  const d = new Date(sec * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export interface DevMockDataset {
  runtimeInfo: RuntimeInfo;
  settings: AppSettings;
  subscriptions: Subscription[];
  proxies: ProxyNode[];
  proxyGraphs: ProxyGraph[];
  graphRuntimeStates: Record<string, GraphRuntimeState>;
  rules: RoutingRule[];
  connections: ActiveConnection[];
  connLogs: ConnectionLog[];
  connLogMeta: { total: number; groupTotal: number; allTotal: number; blockedCount: number; proxyCount: number; directCount: number };
  dnsLogs: DNSLogEntry[];
  dnsLogMeta: { total: number; allTotal: number };
  dnsCache: DNSCacheEntry[];
  staticDns: StaticDNSRule[];
  trafficHistory: TrafficPoint[];
  upRate: number;
  downRate: number;
  totalUpBytes: number;
  totalDownBytes: number;
}

export function buildDevMockData(): DevMockDataset {
  const nowSec = Math.floor(Date.now() / 1000);

  const subscriptions: Subscription[] = [
    {
      id: 'sub-alpha',
      name: 'Alpha Cloud',
      url: 'https://alpha.example.com/api/v1/subscribe?token=demo-token-1',
      nodeCount: 6,
      usedGb: 142.6,
      totalGb: 300,
      expireDate: '2027-06-18',
      lastUpdated: formatLocalTime(nowSec - 12 * 3600),
      autoUpdate: true,
      intervalHours: 12,
      proxyGroups: [
        { name: '自动选择', type: 'url-test', proxies: ['🇭🇰 香港 01', '🇭🇰 香港 04'], url: 'http://cp.cloudflare.com/generate_204', interval: 300 },
        { name: '负载均衡', type: 'load-balance', proxies: ['🇯🇵 日本 01', '🇸🇬 新加坡 01'], strategy: 'round-robin' },
      ],
      rules: [
        'DOMAIN-SUFFIX,openai.com,自动选择',
        'DOMAIN-SUFFIX,github.com,自动选择',
        'DOMAIN-KEYWORD,google,负载均衡',
        'DOMAIN-SUFFIX,doubleclick.net,REJECT',
        'GEOSITE,cn,DIRECT',
        'GEOIP,CN,DIRECT,no-resolve',
        'MATCH,自动选择',
      ],
    },
    {
      id: 'sub-beta',
      name: 'Beta Network',
      url: 'https://beta.example.org/clash/profile.yaml',
      nodeCount: 4,
      usedGb: 88.2,
      totalGb: 200,
      expireDate: '2027-03-01',
      lastUpdated: formatLocalTime(nowSec - 12 * 3600),
      autoUpdate: true,
      intervalHours: 24,
      proxyGroups: [
        { name: 'Beta-优选', type: 'url-test', proxies: ['🇹🇼 台湾 01', '🇹🇼 台湾 02'], interval: 300 },
      ],
      rules: ['DOMAIN-SUFFIX,netflix.com,Beta-优选'],
    },
    {
      id: 'sub-gamma',
      name: 'Gamma Relay',
      url: 'https://gamma.example.net/sub/demo-profile?clash=1',
      nodeCount: 5,
      usedGb: 281.4,
      totalGb: 300,
      expireDate: '2027-01-20',
      lastUpdated: formatLocalTime(nowSec - 24 * 60),
      autoUpdate: true,
      intervalHours: 6,
      proxyId: 'grp-hk',
      proxyGroups: [
        { name: 'Gamma-均衡', type: 'load-balance', proxies: ['🇺🇸 美国 01', '🇺🇸 美国 02'], strategy: 'consistent-hashing' },
      ],
      rules: [],
    },
    {
      id: 'sub-delta',
      name: 'Delta Transit',
      url: 'https://delta.example.com/sub?target=clash&list=all',
      nodeCount: 4,
      usedGb: 45.0,
      totalGb: 500,
      expireDate: '2027-11-30',
      lastUpdated: formatLocalTime(nowSec - 24 * 60),
      autoUpdate: false,
      intervalHours: 24,
      proxyGroups: [],
      rules: ['DOMAIN-SUFFIX,claude.ai,DIRECT'],
    },
    {
      id: 'sub-epsilon',
      name: 'Epsilon Edge',
      url: 'https://epsilon.example.org/s/demo-subscription',
      nodeCount: 3,
      usedGb: 64.5,
      totalGb: 250,
      expireDate: '2027-08-10',
      lastUpdated: formatLocalTime(nowSec - 23 * 60),
      autoUpdate: true,
      intervalHours: 12,
      proxyGroups: [
        { name: 'Epsilon-中转链', type: 'relay', proxies: ['🇭🇰 香港 07', '🇯🇵 日本 02'] },
      ],
      rules: [],
    },
  ];

  const proxies: ProxyNode[] = [
    // 手动添加
    {
      id: 'px-ssh',
      name: 'demo-ssh',
      protocol: 'SSH',
      host: 'ssh.example.com',
      port: 22,
      authType: 'PrivateKey',
      udp: true,
      source: '手动添加',
      latency: 86,
      lastTestedAt: nowSec - 120,
      status: 'ok',
    },
    {
      id: 'px-local',
      name: 'local-socks',
      protocol: 'SOCKS5',
      host: '127.0.0.1',
      port: 1080,
      udp: true,
      source: '手动添加',
      latency: 12,
      lastTestedAt: nowSec - 90,
      status: 'ok',
      remark: '本地 SOCKS5 示例',
    },
    // Alpha Cloud
    { id: 'px-hk1', name: '🇭🇰 香港 01', protocol: 'VMess', host: 'hk-01.alpha.example.com', port: 443, udp: true, source: 'Alpha Cloud', subscriptionId: 'sub-alpha', latency: 68, lastTestedAt: nowSec - 300, status: 'ok' },
    { id: 'px-hk2', name: '🇭🇰 香港 02', protocol: 'VMess', host: 'hk-02.alpha.example.com', port: 8443, udp: false, source: 'Alpha Cloud', subscriptionId: 'sub-alpha', latency: 133, lastTestedAt: nowSec - 300, status: 'ok' },
    { id: 'px-hk3', name: '🇭🇰 香港 03', protocol: 'Trojan', host: 'hk-03.alpha.example.com', port: 443, udp: true, source: 'Alpha Cloud', subscriptionId: 'sub-alpha', latency: 240, lastTestedAt: nowSec - 300, status: 'ok' },
    { id: 'px-hk4', name: '🇭🇰 香港 04', protocol: 'VMess', host: 'hk-04.alpha.example.com', port: 8443, udp: false, source: 'Alpha Cloud', subscriptionId: 'sub-alpha', latency: 54, lastTestedAt: nowSec - 300, status: 'ok' },
    { id: 'px-hk5', name: '🇭🇰 香港 05', protocol: 'VLESS', host: 'hk-05.alpha.example.com', port: 443, udp: true, source: 'Alpha Cloud', subscriptionId: 'sub-alpha', latency: -1, lastError: 'i/o timeout after 5s', lastTestedAt: nowSec - 300, status: 'error' },
    { id: 'px-hk6', name: '🇭🇰 香港 06', protocol: 'VMess', host: 'hk-06.alpha.example.com', port: 10086, udp: false, source: 'Alpha Cloud', subscriptionId: 'sub-alpha', latency: 0, status: 'unknown' },
    // Beta Network
    { id: 'px-tw1', name: '🇹🇼 台湾 01', protocol: 'Trojan', host: 'tw-01.beta.example.org', port: 8443, udp: true, source: 'Beta Network', subscriptionId: 'sub-beta', latency: 92, lastTestedAt: nowSec - 260, status: 'ok' },
    { id: 'px-tw2', name: '🇹🇼 台湾 02', protocol: 'VMess', host: 'tw-02.beta.example.org', port: 443, udp: false, source: 'Beta Network', subscriptionId: 'sub-beta', latency: 178, lastTestedAt: nowSec - 260, status: 'ok' },
    { id: 'px-tw3', name: '🇹🇼 台湾 03', protocol: 'VLESS', host: 'tw-03.beta.example.org', port: 443, udp: true, source: 'Beta Network', subscriptionId: 'sub-beta', latency: 272, lastTestedAt: nowSec - 260, status: 'ok' },
    { id: 'px-tw4', name: '🇹🇼 台湾 04', protocol: 'SS', host: 'tw-04.beta.example.org', port: 8388, udp: true, source: 'Beta Network', subscriptionId: 'sub-beta', latency: -1, lastError: 'connection refused', lastTestedAt: nowSec - 260, status: 'error' },
    // Gamma Relay
    { id: 'px-us1', name: '🇺🇸 美国 01', protocol: 'SS', host: 'us-01.gamma.example.net', port: 8388, udp: true, source: 'Gamma Relay', subscriptionId: 'sub-gamma', latency: 196, lastTestedAt: nowSec - 180, status: 'ok' },
    { id: 'px-us2', name: '🇺🇸 美国 02', protocol: 'Hysteria2', host: 'us-02.gamma.example.net', port: 443, udp: true, source: 'Gamma Relay', subscriptionId: 'sub-gamma', latency: 158, lastTestedAt: nowSec - 180, status: 'ok' },
    { id: 'px-us3', name: '🇺🇸 美国 03', protocol: 'Trojan', host: 'us-03.gamma.example.net', port: 443, udp: true, source: 'Gamma Relay', subscriptionId: 'sub-gamma', latency: 312, lastTestedAt: nowSec - 180, status: 'ok' },
    { id: 'px-us4', name: '🇺🇸 美国 04', protocol: 'VLESS', host: 'us-04.gamma.example.net', port: 443, udp: true, source: 'Gamma Relay', subscriptionId: 'sub-gamma', latency: 0, status: 'unknown' },
    { id: 'px-us5', name: '🇺🇸 美国 05', protocol: 'SS', host: 'us-05.gamma.example.net', port: 8388, udp: false, source: 'Gamma Relay', subscriptionId: 'sub-gamma', latency: 229, lastTestedAt: nowSec - 180, status: 'ok' },
    // Delta Transit
    { id: 'px-jp1', name: '🇯🇵 日本 01', protocol: 'Trojan', host: 'jp-01.delta.example.com', port: 443, udp: true, source: 'Delta Transit', subscriptionId: 'sub-delta', latency: 79, lastTestedAt: nowSec - 210, status: 'ok' },
    { id: 'px-jp2', name: '🇯🇵 日本 02', protocol: 'VMess', host: 'jp-02.delta.example.com', port: 8443, udp: true, source: 'Delta Transit', subscriptionId: 'sub-delta', latency: 142, lastTestedAt: nowSec - 210, status: 'ok' },
    { id: 'px-sg1', name: '🇸🇬 新加坡 01', protocol: 'Hysteria2', host: 'sg-01.delta.example.com', port: 443, udp: true, source: 'Delta Transit', subscriptionId: 'sub-delta', latency: 118, lastTestedAt: nowSec - 210, status: 'ok' },
    { id: 'px-sg2', name: '🇸🇬 新加坡 02', protocol: 'Trojan', host: 'sg-02.delta.example.com', port: 443, udp: true, source: 'Delta Transit', subscriptionId: 'sub-delta', latency: 311, lastTestedAt: nowSec - 210, status: 'ok' },
    // Epsilon Edge
    { id: 'px-hk7', name: '🇭🇰 香港 07', protocol: 'Trojan', host: 'hk-07.epsilon.example.org', port: 443, udp: true, source: 'Epsilon Edge', subscriptionId: 'sub-epsilon', latency: 48, lastTestedAt: nowSec - 150, status: 'ok' },
    { id: 'px-hk8', name: '🇭🇰 香港 08', protocol: 'Trojan', host: 'hk-08.epsilon.example.org', port: 443, udp: true, source: 'Epsilon Edge', subscriptionId: 'sub-epsilon', latency: 62, lastTestedAt: nowSec - 150, status: 'ok' },
    { id: 'px-hk9', name: '🇭🇰 香港 09', protocol: 'VLESS', host: 'hk-09.epsilon.example.org', port: 443, udp: true, source: 'Epsilon Edge', subscriptionId: 'sub-epsilon', latency: -1, lastError: 'TLS handshake timeout', lastTestedAt: nowSec - 150, status: 'error' },
  ];

  const makeLbEdges = (ids: string[]) =>
    ids.flatMap((id, idx) => [
      { id: `e-in-${idx}`, source: GRAPH_ENTRY_NODE_ID, target: id },
      { id: `e-out-${idx}`, source: id, target: GRAPH_EXIT_NODE_ID },
    ]);

  const proxyGraphs: ProxyGraph[] = [
    {
      id: 'grp-hk',
      name: '香港',
      kind: 'load-balance',
      probe: { method: 'http', url: '', intervalSec: 300 },
      loadBalance: { strategy: 'lowest-latency', probeIntervalSec: 300 },
      nodes: [
        { id: 'n1', kind: 'proxy', targetId: 'px-hk1', x: 260, y: 60 },
        { id: 'n2', kind: 'proxy', targetId: 'px-hk4', x: 260, y: 170 },
        { id: 'n3', kind: 'proxy', targetId: 'px-hk7', x: 260, y: 280 },
        { id: 'n4', kind: 'proxy', targetId: 'px-hk8', x: 260, y: 390 },
      ],
      edges: makeLbEdges(['n1', 'n2', 'n3', 'n4']),
    },
    {
      id: 'grp-jp',
      name: '日本',
      kind: 'load-balance',
      probe: { method: 'http', url: '', intervalSec: 300 },
      loadBalance: { strategy: 'lowest-latency', probeIntervalSec: 300 },
      nodes: [
        { id: 'n1', kind: 'proxy', targetId: 'px-jp1', x: 260, y: 60 },
        { id: 'n2', kind: 'proxy', targetId: 'px-jp2', x: 260, y: 170 },
      ],
      edges: makeLbEdges(['n1', 'n2']),
    },
    {
      id: 'grp-us',
      name: '美国',
      kind: 'load-balance',
      remark: 'AI 服务专用出口池',
      probe: { method: 'http', url: '', intervalSec: 300 },
      loadBalance: { strategy: 'least-conn', probeIntervalSec: 300 },
      nodes: [
        { id: 'n1', kind: 'proxy', targetId: 'px-us1', x: 260, y: 60 },
        { id: 'n2', kind: 'proxy', targetId: 'px-us2', x: 260, y: 170 },
        { id: 'n3', kind: 'proxy', targetId: 'px-us3', x: 260, y: 280 },
        { id: 'n4', kind: 'proxy', targetId: 'px-us5', x: 260, y: 390 },
      ],
      edges: makeLbEdges(['n1', 'n2', 'n3', 'n4']),
    },
    {
      id: 'grp-sg',
      name: '新加坡',
      kind: 'load-balance',
      probe: { method: 'http', url: 'https://www.gstatic.com/generate_204', intervalSec: 0 },
      loadBalance: { strategy: 'lowest-latency', probeUrl: 'https://www.gstatic.com/generate_204' },
      nodes: [
        { id: 'n1', kind: 'proxy', targetId: 'px-sg1', x: 260, y: 60 },
        { id: 'n2', kind: 'proxy', targetId: 'px-sg2', x: 260, y: 170 },
      ],
      edges: makeLbEdges(['n1', 'n2']),
    },
    {
      id: 'grp-chain1',
      name: 'CHAIN-1',
      kind: 'chain',
      remark: '香港前置 → 示例 SSH → 美国落地',
      nodes: [
        { id: 'c1', kind: 'graph', targetId: 'grp-hk', x: 210, y: 70 },
        { id: 'c2', kind: 'proxy', targetId: 'px-ssh', x: 496, y: 70 },
        { id: 'c3', kind: 'graph', targetId: 'grp-us', x: 782, y: 70 },
      ],
      edges: [
        { id: 'ec1', source: GRAPH_ENTRY_NODE_ID, target: 'c1' },
        { id: 'ec2', source: 'c1', target: 'c2' },
        { id: 'ec3', source: 'c2', target: 'c3' },
        { id: 'ec4', source: 'c3', target: GRAPH_EXIT_NODE_ID },
      ],
    },
    {
      id: 'grp-draft',
      name: '实验链路（草稿）',
      kind: 'chain',
      remark: '尚未完成入口与出口连线',
      nodes: [
        { id: 'd1', kind: 'proxy', targetId: 'px-tw1', x: 210, y: 70 },
      ],
      edges: [],
    },
    // 订阅同步代理编排
    {
      id: 'grp-sub-alpha',
      name: 'Alpha Cloud · 自动选择',
      kind: 'load-balance',
      source: 'Alpha Cloud',
      subscriptionId: 'sub-alpha',
      loadBalance: { strategy: 'lowest-latency', probeIntervalSec: 300 },
      nodes: [
        { id: 's1', kind: 'proxy', targetId: 'px-hk1', x: 260, y: 60 },
        { id: 's2', kind: 'proxy', targetId: 'px-hk4', x: 260, y: 170 },
      ],
      edges: makeLbEdges(['s1', 's2']),
    },
    {
      id: 'grp-sub-epsilon',
      name: 'Epsilon-中转链',
      kind: 'chain',
      source: 'Epsilon Edge',
      subscriptionId: 'sub-epsilon',
      nodes: [
        { id: 'sc1', kind: 'proxy', targetId: 'px-hk7', x: 210, y: 70 },
        { id: 'sc2', kind: 'proxy', targetId: 'px-jp2', x: 496, y: 70 },
      ],
      edges: [
        { id: 'esc1', source: GRAPH_ENTRY_NODE_ID, target: 'sc1' },
        { id: 'esc2', source: 'sc1', target: 'sc2' },
        { id: 'esc3', source: 'sc2', target: GRAPH_EXIT_NODE_ID },
      ],
    },
  ];

  const graphRuntimeStates: Record<string, GraphRuntimeState> = {
    'grp-hk': { id: 'grp-hk', ready: true, latency: 48, activeTargetId: 'px-hk7', lastTestedAt: nowSec - 95 },
    'grp-jp': { id: 'grp-jp', ready: true, latency: 142, activeTargetId: 'px-jp2', lastTestedAt: nowSec - 140 },
    'grp-us': { id: 'grp-us', ready: true, latency: 268, activeTargetId: 'px-us2', lastTestedAt: nowSec - 210 },
    'grp-sg': { id: 'grp-sg', ready: true, latency: 118, activeTargetId: 'px-sg1', lastTestedAt: nowSec - 180 },
    'grp-chain1': { id: 'grp-chain1', ready: true, latency: 384, lastTestedAt: nowSec - 259 },
    'grp-draft': { id: 'grp-draft', ready: false, error: '尚未从「本机」连出任何节点', latency: 0 },
    'grp-sub-alpha': { id: 'grp-sub-alpha', ready: true, latency: 54, activeTargetId: 'px-hk4', lastTestedAt: nowSec - 320 },
    'grp-sub-epsilon': { id: 'grp-sub-epsilon', ready: true, latency: -1, error: '检测超时', lastTestedAt: nowSec - 410 },
  };

  const rules: RoutingRule[] = [
    { id: 'r-ai', name: 'AI 服务', processes: [], dests: ['*.openai.com', '*.anthropic.com', '*.claude.ai'], target: 'grp-chain1', enabled: true, hits: 1428, note: '固定走美国落地链' },
    { id: 'r-dev', name: 'GitHub & 开发', processes: ['git', 'code'], dests: ['*.github.com', '*.githubusercontent.com', '*.npmjs.org'], target: 'grp-hk', enabled: true, hits: 862 },
    { id: 'r-media', name: '流媒体', processes: [], dests: ['*.youtube.com', '*.netflix.com', '*.spotify.com'], target: 'grp-sg', enabled: true, hits: 519 },
    { id: 'r-ad', name: '广告拦截', processes: [], dests: ['*.doubleclick.net', '*.googlesyndication.com'], target: 'REJECT', enabled: true, hits: 2341, note: '阻断常见广告域名' },
    { id: 'r-cn', name: '国内直连', processes: [], dests: ['geosite:cn', 'geoip:cn'], target: 'DIRECT', enabled: true, hits: 9420 },
    { id: 'r-default', name: '默认规则', processes: [], dests: ['*'], target: 'grp-hk', enabled: true, hits: 3118 },
  ];

  const connections: ActiveConnection[] = [
    {
      id: 'c1', process: 'Google Chrome', pid: 4120, domain: 'api.openai.com', port: 443, protocol: 'TCP',
      fakeIp: '198.18.0.42', realIp: '', ruleId: 'r-ai', ruleLabel: 'AI 服务', target: 'grp-chain1',
      resolutionPath: 'CHAIN-1 → 香港 → demo-ssh → 美国', startTimeUnix: nowSec - 185, durationSec: 185,
      upBytes: 184320, downBytes: 1428480, upRate: 12400, downRate: 86200,
    },
    {
      id: 'c2', process: 'Code', pid: 3811, domain: 'github.com', port: 443, protocol: 'TCP',
      fakeIp: '198.18.0.19', realIp: '', ruleId: 'r-dev', ruleLabel: 'GitHub & 开发', target: 'grp-hk',
      startTimeUnix: nowSec - 420, durationSec: 420, upBytes: 98304, downBytes: 512000, upRate: 4200, downRate: 18600,
    },
    {
      id: 'c3', process: 'Google Chrome', pid: 4120, domain: 'www.youtube.com', port: 443, protocol: 'UDP',
      fakeIp: '198.18.0.77', realIp: '', ruleId: 'r-media', ruleLabel: '流媒体', target: 'grp-sg',
      startTimeUnix: nowSec - 62, durationSec: 62, upBytes: 42000, downBytes: 6840000, upRate: 8100, downRate: 342000,
    },
    {
      id: 'c4', process: 'WeChat', pid: 2104, domain: 'szlong.weixin.qq.com', port: 443, protocol: 'TCP',
      fakeIp: '', realIp: '183.3.234.11', ruleId: 'r-cn', ruleLabel: '国内直连', target: 'DIRECT',
      startTimeUnix: nowSec - 1290, durationSec: 1290, upBytes: 128000, downBytes: 392000, upRate: 1200, downRate: 2400,
    },
    {
      id: 'c5', process: 'curl', pid: 8912, domain: 'registry.npmjs.org', port: 443, protocol: 'TCP',
      fakeIp: '198.18.0.103', realIp: '', ruleId: 'r-dev', ruleLabel: 'GitHub & 开发', target: 'grp-hk',
      startTimeUnix: nowSec - 9, durationSec: 9, upBytes: 8192, downBytes: 245760, upRate: 0, downRate: 19400,
    },
  ];

  const connLogs: ConnectionLog[] = [
    {
      id: 'cl1', time: formatClock(nowSec - 15), firstTime: formatClock(nowSec - 400),
      process: 'Google Chrome', pid: 4120, domain: 'pagead2.googlesyndication.com', port: 443, protocol: 'TCP', ip: '198.18.0.88',
      action: 'REJECT', reasonType: 'RULE', reason: '广告拦截', count: 14,
      destinations: [
        { domain: 'pagead2.googlesyndication.com', port: 443, protocol: 'TCP', count: 9, time: formatClock(nowSec - 15) },
        { domain: 'stats.doubleclick.net', port: 443, protocol: 'TCP', count: 5, time: formatClock(nowSec - 62) },
      ],
    },
    {
      id: 'cl2', time: formatClock(nowSec - 28), firstTime: formatClock(nowSec - 620),
      process: 'Google Chrome', pid: 4120, domain: 'api.openai.com', port: 443, protocol: 'TCP', ip: '198.18.0.42',
      action: 'PROXY', targetLabel: 'CHAIN-1', reasonType: 'RULE', reason: 'AI 服务', count: 23,
    },
    {
      id: 'cl3', time: formatClock(nowSec - 45), firstTime: formatClock(nowSec - 880),
      process: 'Code', pid: 3811, domain: 'api.github.com', port: 443, protocol: 'TCP', ip: '198.18.0.19',
      action: 'PROXY', targetLabel: '香港', reasonType: 'RULE', reason: 'GitHub & 开发', count: 11,
    },
    {
      id: 'cl4', time: formatClock(nowSec - 75), firstTime: formatClock(nowSec - 1200),
      process: 'WeChat', pid: 2104, domain: 'szlong.weixin.qq.com', port: 443, protocol: 'TCP', ip: '183.3.234.11',
      action: 'DIRECT', targetLabel: 'DIRECT', reasonType: 'RULE', reason: '国内直连', count: 31,
    },
  ];

  const dnsLogs: DNSLogEntry[] = [
    { id: 'dl1', time: formatClock(nowSec - 6), domain: 'api.openai.com', qtype: 'A', mode: 'FAKE-IP', replyIp: '198.18.0.42', detail: '分配 Fake-IP 映射', latencyMs: 1 },
    { id: 'dl2', time: formatClock(nowSec - 18), domain: 'github.com', qtype: 'AAAA', mode: 'FAKE-IP', replyIp: '198.18.0.19', detail: '命中 Fake-IP 池缓存', latencyMs: 0 },
    { id: 'dl3', time: formatClock(nowSec - 32), domain: 'dns.alidns.com', qtype: 'A', mode: 'DOH_CACHE', replyIp: '223.5.5.5', detail: '命中本地 TTL 缓存', latencyMs: 2 },
    { id: 'dl4', time: formatClock(nowSec - 54), domain: 'api.internal.dev', qtype: 'A', mode: 'STATIC', replyIp: '10.0.8.22', detail: '命中固定 DNS 规则', latencyMs: 0 },
    { id: 'dl5', time: formatClock(nowSec - 88), domain: 'nas.lan', qtype: 'A', mode: 'EXCLUDED', replyIp: '192.168.1.50', detail: '排除域名，直连系统 DNS', latencyMs: 4 },
    { id: 'dl6', time: formatClock(nowSec - 120), domain: 'www.youtube.com', qtype: 'A', mode: 'DOH_UPSTREAM', replyIp: '142.250.199.46', detail: '经香港 DoH 查询成功', latencyMs: 64 },
  ];

  const dnsCache: DNSCacheEntry[] = [
    { id: 'dc1', domain: 'api.openai.com', recordType: 'A', ip: '198.18.0.42', fakeIp: '198.18.0.42', ttl: 240, maxTtl: 300, source: 'Fake-IP 池', hits: 48 },
    { id: 'dc2', domain: 'github.com', recordType: 'A', ip: '198.18.0.19', fakeIp: '198.18.0.19', ttl: 195, maxTtl: 300, source: 'Fake-IP 池', hits: 31 },
    { id: 'dc3', domain: 'www.youtube.com', recordType: 'A', ip: '142.250.199.46', fakeIp: '', ttl: 512, maxTtl: 600, source: 'Cloudflare DoH', hits: 19 },
    { id: 'dc4', domain: 'dns.alidns.com', recordType: 'A', ip: '223.5.5.5', fakeIp: '', ttl: 1840, maxTtl: 3600, source: 'AliDNS DoH', hits: 7 },
  ];

  const staticDns: StaticDNSRule[] = [
    { id: 'sd1', domain: 'api.internal.dev', ip: '10.0.8.22', enabled: true, remark: '公司内网网关' },
    { id: 'sd2', domain: 'nas.home.arpa', ip: '192.168.10.50', enabled: true, remark: '家里 NAS' },
  ];

  const trafficHistory: TrafficPoint[] = Array.from({ length: 16 }, (_, i) => {
    const t = nowSec - (15 - i) * 4;
    const wave = Math.sin(i * 0.7) * 0.5 + 0.5;
    return {
      time: formatClock(t),
      up: Math.round(18 + wave * 65),
      down: Math.round(120 + Math.cos(i * 0.55) * 140 + wave * 280),
    };
  });

  return {
    runtimeInfo: {
      os: 'darwin',
      isElevated: false,
      helperInstalled: true,
      helperRunning: true,
      tunRunning: true,
      version: '1.0.0-dev',
    },
    settings: {
      ...DEFAULT_SETTINGS,
      themeMode: 'dark',
    },
    subscriptions,
    proxies,
    proxyGraphs,
    graphRuntimeStates,
    rules,
    connections,
    connLogs,
    connLogMeta: { total: connLogs.length, groupTotal: connLogs.length, allTotal: 79, blockedCount: 14, proxyCount: 45, directCount: 20 },
    dnsLogs,
    dnsLogMeta: { total: dnsLogs.length, allTotal: dnsLogs.length },
    dnsCache,
    staticDns,
    trafficHistory,
    upRate: 25900,
    downRate: 468600,
    totalUpBytes: 184 * 1024 * 1024,
    totalDownBytes: 2480 * 1024 * 1024,
  };
}
