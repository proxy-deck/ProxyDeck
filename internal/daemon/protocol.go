package daemon

import (
	"runtime"

	"proxydeck/internal/model"
)

// DefaultSocketPath returns the platform default Unix domain socket path for proxydeck-helper.
func DefaultSocketPath() string {
	if runtime.GOOS == "windows" {
		return `C:\ProgramData\ProxyDeck\proxydeck-helper.sock`
	}
	return "/var/run/proxydeck-helper.sock"
}

// PingResponse is returned by GET /v1/ping.
type PingResponse struct {
	OK         bool   `json:"ok"`
	Version    string `json:"version"`
	Elevated   bool   `json:"elevated"`
	TunRunning bool   `json:"tunRunning"`
	LastError  string `json:"lastError,omitempty"`
	AuthError  string `json:"authError,omitempty"`
}

// ErrorResponse is returned on non-2xx helper API responses.
type ErrorResponse struct {
	Error string `json:"error"`
}

// EditCacheRequest is the payload for POST /v1/dns/cache/edit.
type EditCacheRequest struct {
	Domain string `json:"domain"`
	IP     string `json:"ip"`
	TTL    int    `json:"ttl"`
}

// DomainRequest is used for POST /v1/dns/cache/delete.
type DomainRequest struct {
	Domain string `json:"domain"`
}

// IDRequest is used for POST /v1/conn/close.
type IDRequest struct {
	ID string `json:"id"`
}

// PIDRequest is used for POST /v1/conn/kill-pid.
type PIDRequest struct {
	PID int `json:"pid"`
}

// CloseCountResponse is returned by close-all and kill-pid.
type CloseCountResponse struct {
	Closed int `json:"closed"`
}

// StartTUNRequest contains the full config snapshot needed to start TUN in the daemon.
type StartTUNRequest struct {
	Config model.Config `json:"config"`
}

// LatencyTestRequest asks the helper to test proxy node latency using its TUN-safe outbound path.
type LatencyTestRequest struct {
	IDs         []string `json:"ids"`
	Concurrency int      `json:"concurrency,omitempty"`
	TimeoutMs   int64    `json:"timeoutMs,omitempty"`
	Method      string   `json:"method,omitempty"`
	TestURL     string   `json:"testUrl,omitempty"`
}

// GraphTestRequest asks the helper to probe a ProxyGraph end-to-end and return its DialTrace.
type GraphTestRequest struct {
	ID        string                 `json:"id"`
	TimeoutMs int64                  `json:"timeoutMs,omitempty"`
	Method    string                 `json:"method,omitempty"`
	TestURL   string                 `json:"testUrl,omitempty"`
	Options   model.GraphTestOptions `json:"options,omitempty"`
}

// FetchSubscriptionRequest asks the helper to download and parse a subscription URL.
type FetchSubscriptionRequest struct {
	URL       string `json:"url"`
	ID        string `json:"id"`
	Name      string `json:"name"`
	ProxyID   string `json:"proxyId,omitempty"`
	TimeoutMs int64  `json:"timeoutMs,omitempty"`
}

// FetchSubscriptionResponse carries the parsed subscription snapshot returned by the helper.
type FetchSubscriptionResponse struct {
	Nodes         []model.ProxyNode                         `json:"nodes"`
	ProxyGroups   []model.SubscriptionProxyGroup            `json:"proxyGroups,omitempty"`
	Rules         []string                                  `json:"rules,omitempty"`
	RuleProviders map[string]model.SubscriptionRuleProvider `json:"ruleProviders,omitempty"`
	SubRules      map[string][]string                       `json:"subRules,omitempty"`
	UsedGB        float64                                   `json:"usedGb"`
	TotalGB       float64                                   `json:"totalGb"`
	ExpireDate    string                                    `json:"expireDate"`
	ProfileName   string                                    `json:"profileName,omitempty"`
	FetchedAt     int64                                     `json:"fetchedAt"`
}
