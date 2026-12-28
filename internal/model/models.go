package model

import (
	"sort"
	"strings"
)

// ProxyExtra holds extended protocol-specific options (Clash YAML / URI params).
type ProxyExtra struct {
	TLS            bool              `json:"tls,omitempty"`
	SNI            string            `json:"sni,omitempty"`
	SkipCertVerify bool              `json:"skipCertVerify,omitempty"`
	ALPN           []string          `json:"alpn,omitempty"`
	Cipher         string            `json:"cipher,omitempty"`
	UUID           string            `json:"uuid,omitempty"`
	AlterID        int               `json:"alterId,omitempty"`
	Security       string            `json:"security,omitempty"`
	Network        string            `json:"network,omitempty"`
	WSPath         string            `json:"wsPath,omitempty"`
	WSHost         string            `json:"wsHost,omitempty"`
	WSHeaders      map[string]string `json:"wsHeaders,omitempty"`
	Obfs           string            `json:"obfs,omitempty"`
	ObfsPassword   string            `json:"obfsPassword,omitempty"`
	Flow           string            `json:"flow,omitempty"`
	// uTLS & REALITY options
	ClientFingerprint   string `json:"clientFingerprint,omitempty"`
	RealityPublicKey    string `json:"realityPublicKey,omitempty"`
	RealityShortID      string `json:"realityShortId,omitempty"`
	RealitySupportMLKEM bool   `json:"realitySupportMLKEM,omitempty"`
	// gRPC options
	GRPCServiceName string `json:"grpcServiceName,omitempty"`
	// SSH options
	TimeoutSec int `json:"timeoutSec,omitempty"` // connection & handshake timeout in seconds (default 30)
}

// ProxyNode represents an upstream proxy server.
type ProxyNode struct {
	ID             string      `json:"id"`
	Name           string      `json:"name"`
	Protocol       string      `json:"protocol"` // SOCKS5 | HTTP | HTTPS | SSH | Trojan | VMess | SS
	Host           string      `json:"host"`
	Port           int         `json:"port"`
	Username       string      `json:"username,omitempty"`
	Password       string      `json:"password,omitempty"`
	AuthType       string      `json:"authType,omitempty"` // Password | PrivateKey (SSH)
	PrivateKeyPath string      `json:"privateKeyPath,omitempty"`
	UDP            bool        `json:"udp"`
	Source         string      `json:"source"`
	SubscriptionID string      `json:"subscriptionId,omitempty"`
	Latency        int         `json:"latency"`                // ms; 0 = untested, -1 = timeout/error
	LastTestedAt   int64       `json:"lastTestedAt,omitempty"` // unix seconds of last latency test
	LastError      string      `json:"lastError,omitempty"`    // failure reason from last latency test
	Status         string      `json:"status"`                 // online | timeout | unknown
	Remark         string      `json:"remark,omitempty"`
	Raw            string      `json:"raw,omitempty"` // verbatim source URI or Clash proxy YAML/JSON for future re-parsing
	Extra          *ProxyExtra `json:"extra,omitempty"`
}

// SubscriptionProxyGroup represents a proxy-group parsed from a Clash YAML subscription.
type SubscriptionProxyGroup struct {
	Name      string   `json:"name"`
	Type      string   `json:"type"` // select | url-test | fallback | load-balance | relay
	Proxies   []string `json:"proxies"`
	URL       string   `json:"url,omitempty"`
	Interval  int      `json:"interval,omitempty"`
	Tolerance int      `json:"tolerance,omitempty"`
	Strategy  string   `json:"strategy,omitempty"`
	Selected  string   `json:"selected,omitempty"` // user-selected active member for select groups
}

// SubscriptionRuleProvider represents a rule-providers entry parsed from a Clash YAML subscription.
type SubscriptionRuleProvider struct {
	Name     string `json:"name"`
	Type     string `json:"type"`               // http | file | inline
	Behavior string `json:"behavior,omitempty"` // domain | ipcidr | classical
	Format   string `json:"format,omitempty"`   // yaml | text | mrs
	URL      string `json:"url,omitempty"`
	Path     string `json:"path,omitempty"`
	Interval int    `json:"interval,omitempty"`
	RawJSON  string `json:"rawJson,omitempty"`
}

// Subscription represents a Clash / URI subscription source.
type Subscription struct {
	ID            string                              `json:"id"`
	Name          string                              `json:"name"`
	URL           string                              `json:"url"`
	NodeCount     int                                 `json:"nodeCount"`
	UsedGB        float64                             `json:"usedGb"`
	TotalGB       float64                             `json:"totalGb"`
	ExpireDate    string                              `json:"expireDate"`
	LastUpdated   string                              `json:"lastUpdated"`
	AutoUpdate    bool                                `json:"autoUpdate"`
	IntervalHours int                                 `json:"intervalHours"`
	ProxyID       string                              `json:"proxyId,omitempty"`
	ProxyGroups   []SubscriptionProxyGroup            `json:"proxyGroups,omitempty"`
	Rules         []string                            `json:"rules,omitempty"`
	RuleProviders map[string]SubscriptionRuleProvider `json:"ruleProviders,omitempty"`
	SubRules      map[string][]string                 `json:"subRules,omitempty"`
	RulePatch     *SubscriptionRulePatch              `json:"rulePatch,omitempty"`
}

// AddSubscriptionRequest is the payload for importing a subscription.
type AddSubscriptionRequest struct {
	Name          string `json:"name"`
	URL           string `json:"url"`
	AutoUpdate    bool   `json:"autoUpdate"`
	IntervalHours int    `json:"intervalHours"`
	ProxyID       string `json:"proxyId,omitempty"`
}

// ProxyGroup is the legacy flat load-balance or multi-hop chain proxy group model.
// Kept solely for migrating older SQLite databases and config.json files to ProxyGraph.
type ProxyGroup struct {
	ID               string   `json:"id"`
	Name             string   `json:"name"`
	Mode             string   `json:"mode"`     // load-balance | chain
	Strategy         string   `json:"strategy"` // round-robin | least-conn | lowest-latency | random
	Members          []string `json:"members"`
	Remark           string   `json:"remark,omitempty"`
	ProbeIntervalSec int      `json:"probeIntervalSec,omitempty"` // health-check interval in seconds for lowest-latency (0 = manual only)
	ProbeMethod      string   `json:"probeMethod,omitempty"`      // http | tcp
	ProbeURL         string   `json:"probeUrl,omitempty"`         // optional override for settings.LatencyTestURL
	ToleranceMs      int      `json:"toleranceMs,omitempty"`      // switch threshold in ms to avoid flapping
}

// ProxyGraph constants describing canvas kinds, node kinds, and fixed port IDs.
const (
	GraphKindLoadBalance = "load-balance"
	GraphKindChain       = "chain"

	CanvasNodeKindProxy = "proxy" // fixed single node: ProxyNode.ID | DIRECT | REJECT | sub-group:... | sub-pg:...
	CanvasNodeKindGraph = "graph" // reference to another ProxyGraph.ID

	GraphEntryNodeID = "__entry__"
	GraphExitNodeID  = "__exit__"
)

// LoadBalanceConfig holds strategy and probe settings for a load-balance ProxyGraph.
type LoadBalanceConfig struct {
	Strategy         string `json:"strategy"`                   // lowest-latency | round-robin | least-conn | random
	ProbeIntervalSec int    `json:"probeIntervalSec,omitempty"` // 0 = manual only
	ProbeMethod      string `json:"probeMethod,omitempty"`      // http | tcp
	ProbeURL         string `json:"probeUrl,omitempty"`
	ToleranceMs      int    `json:"toleranceMs,omitempty"`
}

// GraphCanvasNode represents a single node placed on a ProxyGraph canvas.
type GraphCanvasNode struct {
	ID       string  `json:"id"`
	Kind     string  `json:"kind"`               // "proxy" | "graph"
	TargetID string  `json:"targetId"`           // ProxyNode.ID / DIRECT / REJECT / sub-... OR ProxyGraph.ID
	Label    string  `json:"label,omitempty"`
	Disabled bool    `json:"disabled,omitempty"`
	Weight   int     `json:"weight,omitempty"` // used in load-balance canvas (default 1)
	X        float64 `json:"x,omitempty"`
	Y        float64 `json:"y,omitempty"`
}

// GraphEdge connects a source port/node to a target node/port within a ProxyGraph canvas.
type GraphEdge struct {
	ID     string `json:"id"`
	Source string `json:"source"` // "__entry__" or GraphCanvasNode.ID
	Target string `json:"target"` // "__exit__" or GraphCanvasNode.ID
}

// GraphProbeConfig defines per-graph connectivity probing settings for both Chain and LB graphs.
type GraphProbeConfig struct {
	Method      string `json:"method,omitempty"`      // "http" | "tcp"
	URL         string `json:"url,omitempty"`         // empty = follow global settings.LatencyTestURL
	IntervalSec int    `json:"intervalSec,omitempty"` // 0 = manual only
	TimeoutSec  int    `json:"timeoutSec,omitempty"`  // 0 = follow global settings
	Concurrency int    `json:"concurrency,omitempty"` // 0 = default (8)
}

// ProxyGraph is a reusable single-entry, single-exit proxy canvas asset.
type ProxyGraph struct {
	ID             string             `json:"id"`
	Name           string             `json:"name"`
	Kind           string             `json:"kind"` // "load-balance" | "chain"
	Remark         string             `json:"remark,omitempty"`
	Source         string             `json:"source,omitempty"`         // subscription name when synced from a subscription
	SubscriptionID string             `json:"subscriptionId,omitempty"` // non-empty for read-only subscription-managed graphs
	Probe          *GraphProbeConfig  `json:"probe,omitempty"`
	LoadBalance    *LoadBalanceConfig `json:"loadBalance,omitempty"`
	Nodes          []GraphCanvasNode  `json:"nodes"`
	Edges          []GraphEdge        `json:"edges"`
}

// GraphReferences lists every place referencing a given ProxyGraph ID.
type GraphReferences struct {
	GraphIDs          []string `json:"graphIds"`
	GraphNames        []string `json:"graphNames"`
	RuleIDs           []string `json:"ruleIds"`
	RuleNames         []string `json:"ruleNames"`
	SubscriptionIDs   []string `json:"subscriptionIds"`
	SubscriptionNames []string `json:"subscriptionNames"`
	UsedByDNS         bool     `json:"usedByDns"`
}

// GraphRuntimeState reports live readiness, latency, and active branch status of a ProxyGraph.
type GraphRuntimeState struct {
	ID             string `json:"id"`
	Ready          bool   `json:"ready"`
	Error          string `json:"error,omitempty"`
	Latency        int    `json:"latency"`                // effective latency in ms; 0 untested, -1 failed
	ActiveNodeID   string `json:"activeNodeId,omitempty"` // canvas node ID currently selected for lowest-latency LB
	ActiveTargetID string `json:"activeTargetId,omitempty"`
	LastTestedAt   int64  `json:"lastTestedAt,omitempty"`
}

// GraphTestOptions configures an interactive or targeted ProxyGraph connectivity test.
type GraphTestOptions struct {
	RunID           string            `json:"runId,omitempty"`
	Method          string            `json:"method,omitempty"`
	TestURL         string            `json:"testUrl,omitempty"`
	TimeoutSec      int               `json:"timeoutSec,omitempty"`
	Concurrency     int               `json:"concurrency,omitempty"`
	StopAtNodeID    string            `json:"stopAtNodeId,omitempty"`
	SelectedNodeIDs []string          `json:"selectedNodeIds,omitempty"`
	BranchOverrides map[string]string `json:"branchOverrides,omitempty"`
	StepByStep      bool              `json:"stepByStep,omitempty"`
}

// GraphNodeTestStatus reports per-node testing state during or after a ProxyGraph test.
type GraphNodeTestStatus struct {
	GraphID  string `json:"graphId"`
	NodeID   string `json:"nodeId"`
	NodeKey  string `json:"nodeKey"`
	TargetID string `json:"targetId,omitempty"`
	Label    string `json:"label,omitempty"`
	Status   string `json:"status"` // "pending" | "testing" | "passed" | "failed" | "skipped"
	Latency  int    `json:"latency,omitempty"`
	Error    string `json:"error,omitempty"`
}

// GraphEdgeTestStatus reports per-edge connection state and latency during or after a ProxyGraph test.
type GraphEdgeTestStatus struct {
	GraphID string `json:"graphId"`
	Source  string `json:"source"`  // canvas node ID or "__entry__"
	Target  string `json:"target"`  // canvas node ID or "__exit__"
	EdgeKey string `json:"edgeKey"` // "<graphId>:<source>-><target>"
	Status  string `json:"status"`  // "pending" | "testing" | "passed" | "failed" | "skipped"
	Latency int    `json:"latency,omitempty"`
	Error   string `json:"error,omitempty"`
}

// GraphTestProgress is streamed for each phase of a progressive ProxyGraph test.
type GraphTestProgress struct {
	RunID        string                `json:"runId"`
	GraphID      string                `json:"graphId"`
	Phase        string                `json:"phase"` // "start" | "step" | "done"
	ActiveNodeID string                `json:"activeNodeId,omitempty"`
	ActiveEdge   string                `json:"activeEdge,omitempty"` // "<graphId>:<source>-><target>"
	StepIndex    int                   `json:"stepIndex"`
	TotalSteps   int                   `json:"totalSteps"`
	Nodes        []GraphNodeTestStatus `json:"nodes"`
	Edges        []GraphEdgeTestStatus `json:"edges,omitempty"`
	Result       *GraphTestResult      `json:"result,omitempty"`
}

// GraphTestResult reports the outcome of testing a ProxyGraph end-to-end.
type GraphTestResult struct {
	ID             string                `json:"id"`
	RunID          string                `json:"runId,omitempty"`
	Latency        int                   `json:"latency"`
	Status         string                `json:"status"` // online | timeout
	Error          string                `json:"error,omitempty"`
	ActiveNodeID   string                `json:"activeNodeId,omitempty"`
	ActiveTargetID string                `json:"activeTargetId,omitempty"`
	TracePath      string                `json:"tracePath,omitempty"`
	TraceNodes     []string              `json:"traceNodes,omitempty"` // "<graphId>:<nodeId>" keys traversed on success
	FailedNodeID   string                `json:"failedNodeId,omitempty"`
	FailedNodeKey  string                `json:"failedNodeKey,omitempty"`
	NodeResults    []GraphNodeTestStatus `json:"nodeResults,omitempty"`
	EdgeResults    []GraphEdgeTestStatus `json:"edgeResults,omitempty"`
	LastTestedAt   int64                 `json:"lastTestedAt,omitempty"`
}

// RoutingRule represents a top-to-bottom priority routing rule.
type RoutingRule struct {
	ID             string   `json:"id"`
	Name           string   `json:"name,omitempty"`
	Processes      []string `json:"processes"`
	Dests          []string `json:"dests"`
	Target         string   `json:"target"` // DIRECT | REJECT | nodeId | groupId | sub-group:<subId> | sub-policy:<subId>
	Enabled        bool     `json:"enabled"`
	Hits           int64    `json:"hits"`
	Note           string   `json:"note,omitempty"`
	SubscriptionID string   `json:"subscriptionId,omitempty"` // used when routing via a Clash subscription's rules
	SubMode        string   `json:"subMode,omitempty"`        // "" | "follow" | "override"
	OverrideTarget string   `json:"overrideTarget,omitempty"` // target ID for non-DIRECT/REJECT matches in override mode
	FallbackTarget string   `json:"fallbackTarget,omitempty"` // target ID when subscription missing or no rule matched
}

// IsSubscriptionPolicy reports whether this rule delegates matching to a Clash subscription's rules.
func (r RoutingRule) IsSubscriptionPolicy() bool {
	return (r.SubMode == "follow" || r.SubMode == "override") && strings.TrimSpace(r.SubscriptionID) != ""
}

// GeoDBFile describes a single GeoIP / GeoSite / ASN database file used by mihomo rules.
type GeoDBFile struct {
	Name      string `json:"name"`
	Exists    bool   `json:"exists"`
	SizeBytes int64  `json:"sizeBytes"`
	UpdatedAt string `json:"updatedAt,omitempty"`
}

// GeoDBStatus reports the location and readiness of mihomo Geo data files.
type GeoDBStatus struct {
	Dir   string      `json:"dir"`
	Ready bool        `json:"ready"`
	Files []GeoDBFile `json:"files"`
}

// GeoDBProgress reports live download progress emitted while updating GeoDB files.
type GeoDBProgress struct {
	Stage      string `json:"stage"` // "starting" | "downloading" | "file-done" | "done" | "error"
	File       string `json:"file,omitempty"`
	FileIndex  int    `json:"fileIndex,omitempty"` // 1-based index of the current file
	FileTotal  int    `json:"fileTotal"`
	DoneFiles  int    `json:"doneFiles"`
	Downloaded int64  `json:"downloaded"`
	Total      int64  `json:"total"`
	Percent    int    `json:"percent"`
	Message    string `json:"message,omitempty"`
}

// RuleMatchResult is returned by the rule simulator.
type RuleMatchResult struct {
	Matched        bool         `json:"matched"`
	Index          int          `json:"index"` // 1-based priority index
	Rule           *RoutingRule `json:"rule,omitempty"`
	TargetLabel    string       `json:"targetLabel"`
	SubRule        string       `json:"subRule,omitempty"`
	SubTarget      string       `json:"subTarget,omitempty"`
	FinalTarget    string       `json:"finalTarget,omitempty"`
	Overridden     bool         `json:"overridden,omitempty"`
	ResolutionPath string       `json:"resolutionPath,omitempty"`
}

// ActiveConnection represents a live tracked TCP/UDP connection.
type ActiveConnection struct {
	ID             string `json:"id"`
	Process        string `json:"process"`
	PID            int    `json:"pid"`
	Domain         string `json:"domain"`
	Port           int    `json:"port"`
	Protocol       string `json:"protocol"` // TCP | UDP
	FakeIP         string `json:"fakeIp"`
	RealIP         string `json:"realIp"`
	RuleID         string `json:"ruleId"`
	RuleLabel      string `json:"ruleLabel"`
	Target         string `json:"target"`
	SubRule        string `json:"subRule,omitempty"`
	ResolutionPath string `json:"resolutionPath,omitempty"`
	StartTimeUnix  int64  `json:"startTimeUnix"`
	DurationSec    int64  `json:"durationSec"`
	UpBytes        int64  `json:"upBytes"`
	DownBytes      int64  `json:"downBytes"`
	UpRate         int64  `json:"upRate"`
	DownRate       int64  `json:"downRate"`
}

// ConnectionLog represents a historical connection routing decision.
type ConnectionLog struct {
	ID             string `json:"id"`
	Time           string `json:"time"`
	Process        string `json:"process"`
	PID            int    `json:"pid"`
	Domain         string `json:"domain"`
	Port           int    `json:"port"`
	Protocol       string `json:"protocol"`
	IP             string `json:"ip"`
	Action         string `json:"action"` // PROXY | DIRECT | REJECT
	TargetLabel    string `json:"targetLabel,omitempty"`
	ReasonType     string `json:"reasonType"` // RULE | FALLBACK
	Reason         string `json:"reason"`
	SubRule        string `json:"subRule,omitempty"`
	ResolutionPath string `json:"resolutionPath,omitempty"`
	// Count and FirstTime describe repeated events folded into this row when
	// queried with aggregation (same process + matched rule).
	Count        int                        `json:"count,omitempty"`
	FirstTime    string                     `json:"firstTime,omitempty"`
	Destinations []ConnectionLogDestination `json:"destinations,omitempty"`
}

// ConnectionLogDestination summarizes repeated events to one destination address
// within an aggregated connection log group.
type ConnectionLogDestination struct {
	Domain    string `json:"domain"`
	Port      int    `json:"port"`
	Protocol  string `json:"protocol"`
	IP        string `json:"ip,omitempty"`
	Action    string `json:"action,omitempty"`
	Time      string `json:"time,omitempty"`
	FirstTime string `json:"firstTime,omitempty"`
	Count     int    `json:"count"`
}

// ConnectionLogGroupKey is the aggregation bucket for connection logs:
// the same process matched by the same rule (with the same action).
type ConnectionLogGroupKey struct {
	Process    string
	Action     string
	ReasonType string
	Reason     string
}

// ConnectionLogDestinationKey identifies one destination address inside a group.
type ConnectionLogDestinationKey struct {
	Domain   string
	Port     int
	Protocol string
}

// AggregateConnectionLogs folds logs sharing a process, action, and matched rule
// into a single group row. Input must be ordered newest first; each group keeps the
// newest entry's fields (time, pid, domain, ...) while Count/FirstTime summarize the
// folded events and Destinations lists per-destination counts.
func AggregateConnectionLogs(logs []ConnectionLog) []ConnectionLog {
	out := make([]ConnectionLog, 0, len(logs))
	groupIndex := make(map[ConnectionLogGroupKey]int, len(logs))
	destIndex := make(map[ConnectionLogGroupKey]map[ConnectionLogDestinationKey]int, len(logs))
	newDest := func(entry ConnectionLog) ConnectionLogDestination {
		return ConnectionLogDestination{
			Domain:    entry.Domain,
			Port:      entry.Port,
			Protocol:  entry.Protocol,
			IP:        entry.IP,
			Action:    entry.Action,
			Time:      entry.Time,
			FirstTime: entry.Time,
			Count:     1,
		}
	}
	for _, entry := range logs {
		key := ConnectionLogGroupKey{Process: entry.Process, Action: entry.Action, ReasonType: entry.ReasonType, Reason: entry.Reason}
		idx, ok := groupIndex[key]
		if !ok {
			entry.Count = 1
			entry.FirstTime = entry.Time
			dest := newDest(entry)
			entry.Destinations = []ConnectionLogDestination{dest}
			groupIndex[key] = len(out)
			destIndex[key] = map[ConnectionLogDestinationKey]int{
				{Domain: entry.Domain, Port: entry.Port, Protocol: entry.Protocol}: 0,
			}
			out = append(out, entry)
			continue
		}
		row := &out[idx]
		row.Count++
		row.FirstTime = entry.Time
		dests := destIndex[key]
		dk := ConnectionLogDestinationKey{Domain: entry.Domain, Port: entry.Port, Protocol: entry.Protocol}
		if di, exists := dests[dk]; exists {
			row.Destinations[di].Count++
			row.Destinations[di].FirstTime = entry.Time
		} else {
			dests[dk] = len(row.Destinations)
			row.Destinations = append(row.Destinations, newDest(entry))
		}
	}
	for i := range out {
		dests := out[i].Destinations
		sort.SliceStable(dests, func(a, b int) bool {
			if dests[a].Count != dests[b].Count {
				return dests[a].Count > dests[b].Count
			}
			return dests[a].Time > dests[b].Time
		})
	}
	return out
}

// ConnectionLogQuery specifies server-side filtering for SQLite connection logs.
type ConnectionLogQuery struct {
	Search          string   `json:"search,omitempty"`
	Action          string   `json:"action,omitempty"` // ALL | REJECT | PROXY | DIRECT | ALLOW
	HiddenProcesses []string `json:"hiddenProcesses,omitempty"`
	Limit           int      `json:"limit,omitempty"`
}

// ConnectionLogPage is the paginated/filtered result returned by connection log queries.
type ConnectionLogPage struct {
	Items        []ConnectionLog `json:"items"`
	Total        int             `json:"total"`      // matched raw log rows
	GroupTotal   int             `json:"groupTotal"` // matched aggregated groups
	AllTotal     int             `json:"allTotal"`
	BlockedCount int             `json:"blockedCount"`
	ProxyCount   int             `json:"proxyCount"`
	DirectCount  int             `json:"directCount"`
}

// DohServer represents an upstream DoH endpoint.
type DohServer struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	URL  string `json:"url"`
}

// DNSConfig holds DNS interception engine settings.
type DNSConfig struct {
	Mode            string      `json:"mode"` // fake-ip | local-doh
	FakeIPCidr      string      `json:"fakeIpCidr"`
	FakeIPPoolSize  int         `json:"fakeIpPoolSize"`
	DohProxyID      string      `json:"dohProxyId"` // DIRECT | nodeId | groupId
	SelectedDohID   string      `json:"selectedDohId"`
	DohServers      []DohServer `json:"dohServers"`
	CacheDefaultTTL int         `json:"cacheDefaultTtl"`
	CacheMinTTL     int         `json:"cacheMinTtl"`
	CacheMaxTTL     int         `json:"cacheMaxTtl"`
}

// DNSCacheEntry represents a Fake-IP mapping or local DoH cache record.
type DNSCacheEntry struct {
	ID         string `json:"id"`
	Domain     string `json:"domain"`
	RecordType string `json:"recordType"`
	IP         string `json:"ip"`
	FakeIP     string `json:"fakeIp"`
	TTL        int    `json:"ttl"`
	MaxTTL     int    `json:"maxTtl"`
	Source     string `json:"source"`
	Hits       int64  `json:"hits"`
}

// DNSLogEntry represents a DNS query event log entry.
type DNSLogEntry struct {
	ID        string `json:"id"`
	Time      string `json:"time"`
	Domain    string `json:"domain"`
	QType     string `json:"qtype"`
	Mode      string `json:"mode"` // FAKE-IP | DOH_CACHE | DOH_UPSTREAM | STATIC | EXCLUDED
	ReplyIP   string `json:"replyIp"`
	Detail    string `json:"detail"`
	LatencyMs int    `json:"latencyMs"`
}

// DNSLogQuery specifies server-side filtering for SQLite DNS logs.
type DNSLogQuery struct {
	Search string `json:"search,omitempty"`
	Mode   string `json:"mode,omitempty"` // ALL | FAKE-IP | DOH | STATIC | EXCLUDED
	Limit  int    `json:"limit,omitempty"`
}

// DNSLogPage is the paginated/filtered result returned by DNS log queries.
type DNSLogPage struct {
	Items    []DNSLogEntry `json:"items"`
	Total    int           `json:"total"`
	AllTotal int           `json:"allTotal"`
}

// DNSTestAnswer represents a single DNS answer record returned by a test query.
type DNSTestAnswer struct {
	Name  string `json:"name"`
	Type  string `json:"type"`
	Value string `json:"value"`
	TTL   int    `json:"ttl"`
}

// DNSTestResult reports the outcome and latency of a manual DNS resolution test.
type DNSTestResult struct {
	Domain    string          `json:"domain"`
	QType     string          `json:"qtype"`
	DohURL    string          `json:"dohUrl"`
	Proxy     string          `json:"proxy"`
	LatencyMs int             `json:"latencyMs"`
	Status    string          `json:"status"` // ok | error
	RCode     string          `json:"rcode,omitempty"`
	Answers   []DNSTestAnswer `json:"answers,omitempty"`
	Error     string          `json:"error,omitempty"`
}

// StaticDNSRule maps a domain pattern to a fixed IP address.
type StaticDNSRule struct {
	ID      string `json:"id"`
	Domain  string `json:"domain"`
	IP      string `json:"ip"`
	Enabled bool   `json:"enabled"`
	Remark  string `json:"remark,omitempty"`
}

// AppSettings holds desktop application preferences and kernel parameters.
type AppSettings struct {
	Language              string   `json:"language"`       // system | zh-CN | en | ja | ko | fr | ru
	ThemeMode             string   `json:"themeMode"`      // light | dark | system
	PrimaryColor          string   `json:"primaryColor"`   // hex string
	WindowPlatform        string   `json:"windowPlatform"` // auto | mac | win
	FlagFont              string   `json:"flagFont"`       // system | twemoji | noto | openmoji
	AutoStart             bool     `json:"autoStart"`
	AutoStartTun          bool     `json:"autoStartTun"`
	StartMinimized        bool     `json:"startMinimized"`
	ShowTaskbarSpeed      bool     `json:"showTaskbarSpeed"`
	CloseAction           string   `json:"closeAction"` // tray | quit
	TunName               string   `json:"tunName"`
	TunMTU                int      `json:"tunMtu"`
	LogRetention          int      `json:"logRetention"`
	LatencyTestURL        string   `json:"latencyTestUrl"`
	LatencyTestURLs       []string `json:"latencyTestUrls"`
	LatencyTestTimeoutSec int      `json:"latencyTestTimeoutSec"`
}

// RuntimeInfo describes the current OS runtime, helper daemon, and TUN status.
type RuntimeInfo struct {
	OS              string `json:"os"` // darwin | windows | linux
	IsElevated      bool   `json:"isElevated"`
	HelperInstalled bool   `json:"helperInstalled"`
	HelperRunning   bool   `json:"helperRunning"`
	HelperOutdated  bool   `json:"helperOutdated,omitempty"`
	HelperAuthError string `json:"helperAuthError,omitempty"`
	TunRunning      bool   `json:"tunRunning"`
	TunError        string `json:"tunError,omitempty"`
	Version         string `json:"version"`
}

// UpdateCheckResult describes the latest GitHub release comparison.
type UpdateCheckResult struct {
	HasUpdate      bool   `json:"hasUpdate"`
	CurrentVersion string `json:"currentVersion"`
	LatestVersion  string `json:"latestVersion"`
	ReleaseURL     string `json:"releaseUrl"`
	ReleaseName    string `json:"releaseName,omitempty"`
	PublishedAt    string `json:"publishedAt,omitempty"`
}

// TrafficPoint represents one sample on the throughput area chart (KB/s).
type TrafficPoint struct {
	Time string `json:"time"`
	Up   int64  `json:"up"`
	Down int64  `json:"down"`
}

// TelemetrySnapshot is emitted periodically via Wails events.
type TelemetrySnapshot struct {
	TunRunning     bool               `json:"tunRunning"`
	UpRate         int64              `json:"upRate"`
	DownRate       int64              `json:"downRate"`
	TotalUpBytes   int64              `json:"totalUpBytes"`
	TotalDownBytes int64              `json:"totalDownBytes"`
	Connections    []ActiveConnection `json:"connections"`
	RuleHits       map[string]int64   `json:"ruleHits"`
	LatestPoint    TrafficPoint       `json:"latestPoint"`
}

// LatencyResult reports the outcome of testing a single proxy node.
type LatencyResult struct {
	ID           string `json:"id"`
	Latency      int    `json:"latency"`
	Status       string `json:"status"`
	Error        string `json:"error,omitempty"`
	LastTestedAt int64  `json:"lastTestedAt,omitempty"`
}

// Config is the persisted root configuration document.
type Config struct {
	Proxies         []ProxyNode     `json:"proxies"`
	Subscriptions   []Subscription  `json:"subscriptions"`
	ProxyGraphs     []ProxyGraph    `json:"proxyGraphs"`
	ProxyGroups     []ProxyGroup    `json:"proxyGroups,omitempty"` // legacy migration-only
	Rules           []RoutingRule   `json:"rules"`
	DNS             DNSConfig       `json:"dns"`
	StaticDNS       []StaticDNSRule `json:"staticDns"`
	ExcludedDomains []string        `json:"excludedDomains"`
	Settings        AppSettings     `json:"settings"`
}

// DefaultRuleID is the stable identifier of the built-in catch-all rule.
const DefaultRuleID = "rule-catchall"

// DefaultRuleName is the display name of the built-in catch-all rule.
const DefaultRuleName = "默认规则"

// DefaultLANRuleID is the stable identifier of the default LAN direct rule.
const DefaultLANRuleID = "rule-lan"

// DefaultLANRuleName is the display name of the default LAN direct rule.
const DefaultLANRuleName = "LAN 直连"

// RuleDisplayName returns the explicit rule name, or a readable derived name
// based on its matchers. The catch-all rule always defaults to 默认规则.
func RuleDisplayName(r RoutingRule) string {
	if name := strings.TrimSpace(r.Name); name != "" {
		return name
	}
	if IsCatchAllRule(r) {
		return DefaultRuleName
	}
	for _, proc := range r.Processes {
		if v := strings.TrimSpace(proc); v != "" {
			return v
		}
	}
	for _, dest := range r.Dests {
		if v := strings.TrimSpace(dest); v != "" && v != "*" {
			return v
		}
	}
	return "未命名规则"
}

// IsCatchAllRule returns true when a rule is the built-in catch-all rule
// (including when configured to use a Clash subscription policy) or a
// non-subscription-policy rule matching all processes and "*".
func IsCatchAllRule(r RoutingRule) bool {
	if strings.TrimSpace(r.ID) == DefaultRuleID {
		return true
	}
	return !r.IsSubscriptionPolicy() && len(r.Processes) == 0 && len(r.Dests) == 1 && r.Dests[0] == "*"
}

// ResolveTargetLabel returns a human-readable label for a routing target ID.
func ResolveTargetLabel(cfg Config, targetID string) string {
	switch {
	case targetID == "DIRECT":
		return "DIRECT · 直连"
	case targetID == "REJECT":
		return "REJECT · 阻断"
	case strings.HasPrefix(targetID, "sub-group:"):
		subID := strings.TrimPrefix(targetID, "sub-group:")
		for _, sub := range cfg.Subscriptions {
			if sub.ID == subID {
				return "订阅节点池 · " + sub.Name
			}
		}
		return "订阅节点池"
	case strings.HasPrefix(targetID, "sub-policy:"):
		subID := strings.TrimPrefix(targetID, "sub-policy:")
		for _, sub := range cfg.Subscriptions {
			if sub.ID == subID {
				return "订阅策略 · " + sub.Name
			}
		}
		return "订阅策略"
	case strings.HasPrefix(targetID, "sub-pg:"):
		rest := strings.TrimPrefix(targetID, "sub-pg:")
		if idx := strings.IndexByte(rest, ':'); idx > 0 {
			subID := rest[:idx]
			groupName := rest[idx+1:]
			for _, sub := range cfg.Subscriptions {
				if sub.ID == subID {
					return sub.Name + " · " + groupName
				}
			}
			return groupName
		}
		return rest
	}
	for _, g := range cfg.ProxyGraphs {
		if g.ID == targetID {
			if g.Kind == GraphKindChain {
				return g.Name + " (Chain)"
			}
			return g.Name + " (LB)"
		}
	}
	for _, g := range cfg.ProxyGroups {
		if g.ID == targetID {
			if g.Mode == "chain" {
				return g.Name + " (Chain)"
			}
			return g.Name + " (LB)"
		}
	}
	for _, p := range cfg.Proxies {
		if p.ID == targetID {
			return p.Name
		}
	}
	return targetID
}

// SystemProcess describes a running process entry exposed for routing rule autocomplete.
type SystemProcess struct {
	Name      string `json:"name"`
	Path      string `json:"path,omitempty"`
	AppBundle string `json:"appBundle,omitempty"`
	AppPath   string `json:"appPath,omitempty"`
	Count     int    `json:"count"`
}

// RelatedProcessesResult describes the processes discovered via parent/child process tree expansion.
type RelatedProcessesResult struct {
	Processes   []string `json:"processes"`
	Added       []string `json:"added"`
	MatchedPIDs int      `json:"matchedPids"`
}
