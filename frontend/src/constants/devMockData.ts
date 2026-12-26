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
      id: 'sub-stc',
      name: 'STC-SPADES',
      url: 'https://sub.stc-spades.example.com/api/v1/client/subscribe?token=demo9812',
      nodeCount: 6,
      usedGb: 142.6,
      totalGb: 300,
      expireDate: '2027-06-18',
      lastUpdated: formatLocalTime(nowSec - 12 * 3600),
      autoUpdate: true,
      intervalHours: 12,
      proxyGroups: [
        { name: '自动选择', type: 'url-test', proxies: ['🇭🇰 香港 A01V', '🇭🇰 香港 A04V'], url: 'http://cp.cloudflare.com/generate_204', interval: 300 },
        { name: '负载均衡', type: 'load-balance', proxies: ['🇯🇵 日本 A01', '🇸🇬 新加坡 X1'], strategy: 'round-robin' },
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
      id: 'sub-adx',
      name: '阿达西',
      url: 'https://feed.adx-net.example.org/clash/profile/main.yaml',
      nodeCount: 4,
      usedGb: 88.2,
      totalGb: 200,
      expireDate: '2027-03-01',
      lastUpdated: formatLocalTime(nowSec - 12 * 3600),
      autoUpdate: true,
      intervalHours: 24,
      proxyGroups: [
        { name: '阿达西-优选', type: 'url-test', proxies: ['🇹🇼 台湾 A01', '🇹🇼 台湾 A02'], interval: 300 },
      ],
      rules: ['DOMAIN-SUFFIX,netflix.com,阿达西-优选'],
    },
    {
      id: 'sub-clashx',
      name: 'clashx_Shadowsocks',
      url: 'https://ss-panel.example.net/link/k8d29s?clash=1',
      nodeCount: 5,
      usedGb: 281.4,
      totalGb: 300,
      expireDate: '2027-01-20',
      lastUpdated: formatLocalTime(nowSec - 24 * 60),
      autoUpdate: true,
      intervalHours: 6,
      proxyId: 'grp-hk',
      proxyGroups: [
        { name: 'SS-均衡', type: 'load-balance', proxies: ['🇺🇸 美国 H4', '🇺🇸 美国 A03V'], strategy: 'consistent-hashing' },
      ],
      rules: [],
    },
    {
      id: 'sub-xsus',
      name: 'XSUS',
      url: 'https://api.xsus.example.io/sub?target=clash&list=all',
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
      id: 'sub-cute',
      name: '最萌的云 - CuteCloud',
      url: 'https://cutecloud.example.com/s/demo-subscription-url',
      nodeCount: 3,
      usedGb: 64.5,
      totalGb: 250,
      expireDate: '2027-08-10',
      lastUpdated: formatLocalTime(nowSec - 23 * 60),
      autoUpdate: true,
      intervalHours: 12,
      proxyGroups: [
        { name: 'Cute-中转链', type: 'relay', proxies: ['🇭🇰 香港 04', '🇯🇵 日本 A04'] },
      ],
      rules: [],
    },
  ];

  const proxies: ProxyNode[] = [
    // 手动添加
    {
      id: 'px-vps',
      name: 'vps',
      protocol: 'SSH',
      host: 'vps.xec.one',
      port: 22,
      authType: 'PrivateKey',
      udp: true,
      source: '手动添加',
      latency: 86,
      lastTestedAt: nowSec - 120,
      status: 'ok',
    },
    {
      id: 'px-home',
      name: 'home-socks',
      protocol: 'SOCKS5',
      host: '192.168.10.2',
      port: 1080,
      udp: true,
      source: '手动添加',
      latency: 12,
      lastTestedAt: nowSec - 90,
      status: 'ok',
      remark: '家庭局域网出口',
    },
    // STC-SPADES
    { id: 'px-hk1', name: '🇭🇰 香港 A01V', protocol: 'VMess', host: 'hk-01.stc-demo.net', port: 30043, udp: true, source: 'STC-SPADES', subscriptionId: 'sub-stc', latency: 68, lastTestedAt: nowSec - 300, status: 'ok' },
    { id: 'px-hk2', name: '🇭🇰 香港 A02V', protocol: 'VMess', host: 'hk-02.stc-demo.net', port: 30044, udp: false, source: 'STC-SPADES', subscriptionId: 'sub-stc', latency: 133, lastTestedAt: nowSec - 300, status: 'ok' },
    { id: 'px-hk3', name: '🇭🇰 香港 A03V', protocol: 'Trojan', host: 'hk-03.stc-demo.net', port: 443, udp: true, source: 'STC-SPADES', subscriptionId: 'sub-stc', latency: 240, lastTestedAt: nowSec - 300, status: 'ok' },
    { id: 'px-hk4', name: '🇭🇰 香港 A04V', protocol: 'VMess', host: 'hk-04.stc-demo.net', port: 30046, udp: false, source: 'STC-SPADES', subscriptionId: 'sub-stc', latency: 54, lastTestedAt: nowSec - 300, status: 'ok' },
    { id: 'px-hk5', name: '🇭🇰 香港 A05V', protocol: 'VLESS', host: 'hk-05.stc-demo.net', port: 443, udp: true, source: 'STC-SPADES', subscriptionId: 'sub-stc', latency: -1, lastError: 'i/o timeout after 5s', lastTestedAt: nowSec - 300, status: 'error' },
    { id: 'px-hk6', name: '🇭🇰 香港 A06V', protocol: 'VMess', host: 'hk-06.stc-demo.net', port: 30048, udp: false, source: 'STC-SPADES', subscriptionId: 'sub-stc', latency: 0, status: 'unknown' },
    // 阿达西
    { id: 'px-tw1', name: '🇹🇼 台湾 A01 | 专线', protocol: 'Trojan', host: 'tw-01.adx-demo.org', port: 8443, udp: true, source: '阿达西', subscriptionId: 'sub-adx', latency: 92, lastTestedAt: nowSec - 260, status: 'ok' },
    { id: 'px-tw2', name: '🇹🇼 台湾 A02V', protocol: 'VMess', host: 'tw-02.adx-demo.org', port: 30080, udp: false, source: '阿达西', subscriptionId: 'sub-adx', latency: 178, lastTestedAt: nowSec - 260, status: 'ok' },
    { id: 'px-tw3', name: '🇹🇼 台湾 A03V', protocol: 'VLESS', host: 'tw-03.adx-demo.org', port: 443, udp: true, source: '阿达西', subscriptionId: 'sub-adx', latency: 272, lastTestedAt: nowSec - 260, status: 'ok' },
    { id: 'px-tw4', name: '🇹🇼 台湾 A04 | 备用', protocol: 'SS', host: 'tw-04.adx-demo.org', port: 9001, udp: true, source: '阿达西', subscriptionId: 'sub-adx', latency: -1, lastError: 'connection refused', lastTestedAt: nowSec - 260, status: 'error' },
    // clashx_Shadowsocks
    { id: 'px-us1', name: '🇺🇸 美国 A03V', protocol: 'SS', host: 'us-03.ss-demo.net', port: 8388, udp: true, source: 'clashx_Shadowsocks', subscriptionId: 'sub-clashx', latency: 196, lastTestedAt: nowSec - 180, status: 'ok' },
    { id: 'px-us2', name: '🇺🇸 美国 H4 | 直连', protocol: 'Hysteria2', host: 'us-h4.ss-demo.net', port: 443, udp: true, source: 'clashx_Shadowsocks', subscriptionId: 'sub-clashx', latency: 158, lastTestedAt: nowSec - 180, status: 'ok' },
    { id: 'px-us3', name: '🇺🇸 美国 高速 01', protocol: 'Trojan', host: 'us-01.ss-demo.net', port: 443, udp: true, source: 'clashx_Shadowsocks', subscriptionId: 'sub-clashx', latency: 312, lastTestedAt: nowSec - 180, status: 'ok' },
    { id: 'px-us4', name: '🇺🇸 美国 圣何塞', protocol: 'VLESS', host: 'sjc.ss-demo.net', port: 443, udp: true, source: 'clashx_Shadowsocks', subscriptionId: 'sub-clashx', latency: 0, status: 'unknown' },
    { id: 'px-us5', name: '🇺🇸 美国 洛杉矶', protocol: 'SS', host: 'lax.ss-demo.net', port: 18388, udp: false, source: 'clashx_Shadowsocks', subscriptionId: 'sub-clashx', latency: 229, lastTestedAt: nowSec - 180, status: 'ok' },
    // XSUS
    { id: 'px-jp1', name: '🇯🇵 日本 A1 | 中转', protocol: 'Trojan', host: 'jp-01.xsus-demo.io', port: 443, udp: true, source: 'XSUS', subscriptionId: 'sub-xsus', latency: 79, lastTestedAt: nowSec - 210, status: 'ok' },
    { id: 'px-jp2', name: '🇯🇵 日本 A4 | 中转', protocol: 'VMess', host: 'jp-04.xsus-demo.io', port: 2443, udp: true, source: 'XSUS', subscriptionId: 'sub-xsus', latency: 142, lastTestedAt: nowSec - 210, status: 'ok' },
    { id: 'px-sg1', name: '🇸🇬 新加坡 X1 | 专线', protocol: 'Hysteria2', host: 'sg-01.xsus-demo.io', port: 443, udp: true, source: 'XSUS', subscriptionId: 'sub-xsus', latency: 118, lastTestedAt: nowSec - 210, status: 'ok' },
    { id: 'px-sg2', name: '🇸🇬 狮城 04 TR', protocol: 'Trojan', host: 'sg-04.xsus-demo.io', port: 443, udp: true, source: 'XSUS', subscriptionId: 'sub-xsus', latency: 311, lastTestedAt: nowSec - 210, status: 'ok' },
    // 最萌的云 - CuteCloud
    { id: 'px-hk7', name: '🇭🇰 香港 04 | 专线', protocol: 'Trojan', host: 'hk04.cute-demo.com', port: 443, udp: true, source: '最萌的云 - CuteCloud', subscriptionId: 'sub-cute', latency: 48, lastTestedAt: nowSec - 150, status: 'ok' },
    { id: 'px-hk8', name: '🇭🇰 香港 05 | 专线', protocol: 'Trojan', host: 'hk05.cute-demo.com', port: 443, udp: true, source: '最萌的云 - CuteCloud', subscriptionId: 'sub-cute', latency: 62, lastTestedAt: nowSec - 150, status: 'ok' },
    { id: 'px-hk9', name: '🇭🇰 香港 08 | BGP', protocol: 'VLESS', host: 'hk08.cute-demo.com', port: 443, udp: true, source: '最萌的云 - CuteCloud', subscriptionId: 'sub-cute', latency: -1, lastError: 'TLS handshake timeout', lastTestedAt: nowSec - 150, status: 'error' },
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
      remark: '香港前置 → 自建 VPS → 美国落地',
      nodes: [
        { id: 'c1', kind: 'graph', targetId: 'grp-hk', x: 210, y: 70 },
        { id: 'c2', kind: 'proxy', targetId: 'px-vps', x: 496, y: 70 },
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
    // 订阅同步代理图
    {
      id: 'grp-sub-stc',
      name: 'STC-SPADES · 自动选择',
      kind: 'load-balance',
      source: 'STC-SPADES',
      subscriptionId: 'sub-stc',
      loadBalance: { strategy: 'lowest-latency', probeIntervalSec: 300 },
      nodes: [
        { id: 's1', kind: 'proxy', targetId: 'px-hk1', x: 260, y: 60 },
        { id: 's2', kind: 'proxy', targetId: 'px-hk4', x: 260, y: 170 },
      ],
      edges: makeLbEdges(['s1', 's2']),
    },
    {
      id: 'grp-sub-cute',
      name: 'Cute-中转链',
      kind: 'chain',
      source: '最萌的云 - CuteCloud',
      subscriptionId: 'sub-cute',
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
    'grp-sub-stc': { id: 'grp-sub-stc', ready: true, latency: 54, activeTargetId: 'px-hk4', lastTestedAt: nowSec - 320 },
    'grp-sub-cute': { id: 'grp-sub-cute', ready: true, latency: -1, error: '检测超时', lastTestedAt: nowSec - 410 },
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
      resolutionPath: 'CHAIN-1 → 香港 → vps → 美国', startTimeUnix: nowSec - 185, durationSec: 185,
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
