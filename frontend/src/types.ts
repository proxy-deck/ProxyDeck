export type ProxyProtocol = 'SOCKS5' | 'HTTP' | 'HTTPS' | 'SSH' | 'Trojan' | 'VMess' | 'SS';

export interface ProxyExtra {
  tls?: boolean;
  sni?: string;
  skipCertVerify?: boolean;
  alpn?: string[];
  cipher?: string;
  uuid?: string;
  alterId?: number;
  security?: string;
  network?: string;
  wsPath?: string;
  wsHost?: string;
  wsHeaders?: Record<string, string>;
  timeoutSec?: number;
}

export interface ProxyNode {
  id: string;
  name: string;
  protocol: string;
  host: string;
  port: number;
  username?: string;
  password?: string;
  authType?: string;
  privateKeyPath?: string;
  udp: boolean;
  source: string;
  subscriptionId?: string;
  latency: number;
  lastTestedAt?: number;
  lastError?: string;
  status: string;
  remark?: string;
  raw?: string;
  extra?: ProxyExtra;
}

export interface SubscriptionProxyGroup {
  name: string;
  type: 'select' | 'url-test' | 'fallback' | 'load-balance' | 'relay' | string;
  proxies: string[];
  url?: string;
  interval?: number;
  tolerance?: number;
  strategy?: string;
  selected?: string;
}

export interface SubscriptionRuleProvider {
  name: string;
  type: string;
  behavior?: string;
  format?: string;
  url?: string;
  path?: string;
  interval?: number;
  rawJson?: string;
}

export interface Subscription {
  id: string;
  name: string;
  url: string;
  nodeCount: number;
  usedGb: number;
  totalGb: number;
  expireDate: string;
  lastUpdated: string;
  autoUpdate: boolean;
  intervalHours: number;
  proxyGroups?: SubscriptionProxyGroup[];
  rules?: string[];
  ruleProviders?: Record<string, SubscriptionRuleProvider>;
  subRules?: Record<string, string[]>;
}

export interface AddSubscriptionRequest {
  name: string;
  url: string;
  autoUpdate: boolean;
  intervalHours: number;
}

export interface ProxyGroup {
  id: string;
  name: string;
  mode: 'load-balance' | 'chain' | string;
  strategy: 'round-robin' | 'least-conn' | 'lowest-latency' | 'random' | string;
  members: string[];
  remark?: string;
  probeIntervalSec?: number;
  probeMethod?: 'http' | 'tcp' | string;
  probeUrl?: string;
  toleranceMs?: number;
}

export interface RoutingRule {
  id: string;
  name?: string;
  processes: string[];
  dests: string[];
  target: string;
  enabled: boolean;
  hits: number;
  note?: string;
  subscriptionId?: string;
  subMode?: '' | 'follow' | 'override' | string;
  overrideTarget?: string;
  fallbackTarget?: string;
}

export interface GeoDBFile {
  name: string;
  exists: boolean;
  sizeBytes: number;
  updatedAt?: string;
}

export interface GeoDBStatus {
  dir: string;
  ready: boolean;
  files: GeoDBFile[];
}

export interface GeoDBProgress {
  stage: 'starting' | 'downloading' | 'file-done' | 'done' | 'error' | string;
  file?: string;
  fileIndex?: number;
  fileTotal: number;
  doneFiles: number;
  downloaded: number;
  total: number;
  percent: number;
  message?: string;
}

export interface RuleMatchResult {
  matched: boolean;
  index: number;
  rule?: RoutingRule;
  targetLabel: string;
  subRule?: string;
  subTarget?: string;
  finalTarget?: string;
  overridden?: boolean;
  resolutionPath?: string;
}

export interface ActiveConnection {
  id: string;
  process: string;
  pid: number;
  domain: string;
  port: number;
  protocol: string;
  fakeIp: string;
  realIp: string;
  ruleId: string;
  ruleLabel: string;
  target: string;
  subRule?: string;
  resolutionPath?: string;
  startTimeUnix: number;
  durationSec: number;
  upBytes: number;
  downBytes: number;
  upRate: number;
  downRate: number;
}

export interface ConnectionLog {
  id: string;
  time: string;
  process: string;
  pid: number;
  domain: string;
  port: number;
  protocol: string;
  ip: string;
  action: 'PROXY' | 'DIRECT' | 'REJECT' | string;
  targetLabel?: string;
  reasonType: 'RULE' | 'FALLBACK' | string;
  reason: string;
  subRule?: string;
  resolutionPath?: string;
  /** Number of repeated events (same process + matched rule) folded into this row. */
  count?: number;
  /** Earliest event time within the folded group. */
  firstTime?: string;
  /** Per-destination breakdown within the folded group (for expandable rows). */
  destinations?: ConnectionLogDestination[];
}

export interface ConnectionLogDestination {
  domain: string;
  port: number;
  protocol: string;
  ip?: string;
  action?: string;
  time?: string;
  firstTime?: string;
  count: number;
}

export interface ConnectionLogQuery {
  search?: string;
  action?: string;
  hiddenProcesses?: string[];
  limit?: number;
}

export interface ConnectionLogPage {
  items: ConnectionLog[];
  total: number;
  groupTotal: number;
  allTotal: number;
  blockedCount: number;
}

export interface DohServer {
  id: string;
  name: string;
  url: string;
}

export interface DNSConfig {
  mode: 'fake-ip' | 'local-doh' | string;
  fakeIpCidr: string;
  fakeIpPoolSize: number;
  dohProxyId: string;
  selectedDohId: string;
  dohServers: DohServer[];
  cacheDefaultTtl: number;
  cacheMinTtl: number;
  cacheMaxTtl: number;
}

export interface DNSCacheEntry {
  id: string;
  domain: string;
  recordType: string;
  ip: string;
  fakeIp: string;
  ttl: number;
  maxTtl: number;
  source: string;
  hits: number;
}

export interface DNSLogEntry {
  id: string;
  time: string;
  domain: string;
  qtype: string;
  mode: 'FAKE-IP' | 'DOH_CACHE' | 'DOH_UPSTREAM' | 'STATIC' | 'EXCLUDED' | string;
  replyIp: string;
  detail: string;
  latencyMs: number;
}

export interface DNSLogQuery {
  search?: string;
  mode?: string;
  limit?: number;
}

export interface DNSLogPage {
  items: DNSLogEntry[];
  total: number;
  allTotal: number;
}

export interface StaticDNSRule {
  id: string;
  domain: string;
  ip: string;
  enabled: boolean;
  remark?: string;
}

export interface AppSettings {
  themeMode: 'light' | 'dark' | 'system' | string;
  primaryColor: string;
  windowPlatform: 'auto' | 'mac' | 'win' | string;
  flagFont: 'twemoji' | 'noto' | 'openmoji' | string;
  autoStart: boolean;
  autoStartTun: boolean;
  startMinimized: boolean;
  showTaskbarSpeed: boolean;
  closeAction: 'tray' | 'quit' | string;
  tunName: string;
  tunMtu: number;
  logRetention: number;
  latencyTestUrl: string;
  latencyTestUrls: string[];
  latencyTestTimeoutSec: number;
}

export interface RuntimeInfo {
  os: string;
  isElevated: boolean;
  helperInstalled?: boolean;
  helperRunning?: boolean;
  helperOutdated?: boolean;
  tunRunning: boolean;
  tunError?: string;
  version: string;
}

export interface TrafficPoint {
  time: string;
  up: number;
  down: number;
}

export interface TelemetrySnapshot {
  tunRunning: boolean;
  upRate: number;
  downRate: number;
  totalUpBytes: number;
  totalDownBytes: number;
  connections: ActiveConnection[];
  ruleHits: Record<string, number>;
  latestPoint: TrafficPoint;
}

export type NavKey = 'proxies' | 'rules' | 'connections' | 'dns' | 'settings';
