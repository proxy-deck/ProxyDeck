package subscription

import (
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"proxydeck/internal/model"
)

// UserInfo holds parsed metadata from the Subscription-Userinfo response header.
type UserInfo struct {
	UsedGB     float64
	TotalGB    float64
	ExpireDate string
}

// ParseUserInfo parses Clash Subscription-Userinfo header values.
// Format: "upload=123; download=456; total=789; expire=1735689600"
func ParseUserInfo(header string) UserInfo {
	var info UserInfo
	var upload, download, total int64
	var expire int64
	parts := strings.Split(header, ";")
	for _, part := range parts {
		kv := strings.SplitN(strings.TrimSpace(part), "=", 2)
		if len(kv) != 2 {
			continue
		}
		k := strings.ToLower(strings.TrimSpace(kv[0]))
		v, err := strconv.ParseInt(strings.TrimSpace(kv[1]), 10, 64)
		if err != nil {
			continue
		}
		switch k {
		case "upload":
			upload = v
		case "download":
			download = v
		case "total":
			total = v
		case "expire":
			expire = v
		}
	}
	const gb = 1024 * 1024 * 1024
	if upload+download > 0 {
		info.UsedGB = math.Round(float64(upload+download)/float64(gb)*100) / 100
	}
	if total > 0 {
		info.TotalGB = math.Round(float64(total)/float64(gb)*100) / 100
	}
	if expire > 0 {
		info.ExpireDate = time.Unix(expire, 0).Format("2006-01-02")
	}
	return info
}

type clashConfig struct {
	Proxies       []map[string]any          `yaml:"proxies"`
	ProxyGroups   []map[string]any          `yaml:"proxy-groups"`
	Rules         []string                  `yaml:"rules"`
	RuleProviders map[string]map[string]any `yaml:"rule-providers"`
	SubRules      map[string][]string       `yaml:"sub-rules"`
}

// ParsedSubscription holds nodes plus Clash outbound policy metadata (proxy-groups, rules, rule-providers).
type ParsedSubscription struct {
	Nodes         []model.ProxyNode
	ProxyGroups   []model.SubscriptionProxyGroup
	Rules         []string
	RuleProviders map[string]model.SubscriptionRuleProvider
	SubRules      map[string][]string
}

// ParseSubscriptionFull parses either Clash YAML (including proxy-groups, rules,
// rule-providers, and sub-rules) or a Base64/plain URI list.
func ParseSubscriptionFull(body []byte, subID, subName string) (*ParsedSubscription, error) {
	trimmed := strings.TrimSpace(string(body))
	if trimmed == "" {
		return nil, errors.New("empty subscription response")
	}

	// 1. Try Clash YAML.
	var cc clashConfig
	if err := yaml.Unmarshal([]byte(trimmed), &cc); err == nil && len(cc.Proxies) > 0 {
		nodes := make([]model.ProxyNode, 0, len(cc.Proxies))
		for i, raw := range cc.Proxies {
			if n, ok := parseClashProxy(raw, subID, subName, i); ok {
				nodes = append(nodes, n)
			}
		}
		if len(nodes) > 0 {
			dedupeNodeIDs(nodes)
			groups := parseClashProxyGroups(cc.ProxyGroups)
			rules := cleanClashRules(cc.Rules)
			providers := parseClashRuleProviders(cc.RuleProviders)
			subRules := make(map[string][]string, len(cc.SubRules))
			for k, v := range cc.SubRules {
				cleaned := cleanClashRules(v)
				if len(cleaned) > 0 {
					subRules[k] = cleaned
				}
			}
			if len(subRules) == 0 {
				subRules = nil
			}
			return &ParsedSubscription{
				Nodes:         nodes,
				ProxyGroups:   groups,
				Rules:         rules,
				RuleProviders: providers,
				SubRules:      subRules,
			}, nil
		}
	}

	// 2. Fallback: base64-encoded or plain URI list.
	text := trimmed
	if decoded, err := decodeBase64Flexible(trimmed); err == nil && strings.Contains(string(decoded), "://") {
		text = string(decoded)
	}
	lines := strings.Split(text, "\n")
	nodes := make([]model.ProxyNode, 0)
	for i, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" || !strings.Contains(line, "://") {
			continue
		}
		if n, ok := parseProxyURI(line, subID, subName, i); ok {
			nodes = append(nodes, n)
		}
	}
	if len(nodes) == 0 {
		return nil, errors.New("no supported proxy nodes found in subscription")
	}
	dedupeNodeIDs(nodes)
	return &ParsedSubscription{Nodes: nodes}, nil
}

func dedupeNodeIDs(nodes []model.ProxyNode) {
	seen := make(map[string]int, len(nodes))
	for i := range nodes {
		base := nodes[i].ID
		if seen[base] == 0 {
			seen[base] = 1
			continue
		}
		n := seen[base] + 1
		for {
			candidate := fmt.Sprintf("%s-%d", base, n)
			if seen[candidate] == 0 {
				nodes[i].ID = candidate
				seen[base] = n
				seen[candidate] = 1
				break
			}
			n++
		}
	}
}

// ParseSubscription parses either Clash YAML or a Base64/plain URI list into ProxyNodes.
func ParseSubscription(body []byte, subID, subName string) ([]model.ProxyNode, error) {
	parsed, err := ParseSubscriptionFull(body, subID, subName)
	if err != nil {
		return nil, err
	}
	return parsed.Nodes, nil
}

func parseClashProxyGroups(rawGroups []map[string]any) []model.SubscriptionProxyGroup {
	if len(rawGroups) == 0 {
		return nil
	}
	out := make([]model.SubscriptionProxyGroup, 0, len(rawGroups))
	for _, m := range rawGroups {
		name := asString(m["name"])
		typ := strings.ToLower(asString(m["type"]))
		if name == "" || typ == "" {
			continue
		}
		var proxies []string
		if list, ok := m["proxies"].([]any); ok {
			for _, item := range list {
				if s := asString(item); s != "" {
					proxies = append(proxies, s)
				}
			}
		}
		if len(proxies) == 0 {
			continue
		}
		out = append(out, model.SubscriptionProxyGroup{
			Name:      name,
			Type:      typ,
			Proxies:   proxies,
			URL:       asString(m["url"]),
			Interval:  asInt(m["interval"]),
			Tolerance: asInt(m["tolerance"]),
			Strategy:  strings.ToLower(asString(m["strategy"])),
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func cleanClashRules(rawRules []string) []string {
	if len(rawRules) == 0 {
		return nil
	}
	out := make([]string, 0, len(rawRules))
	for _, r := range rawRules {
		s := strings.TrimSpace(r)
		if s == "" || strings.HasPrefix(s, "#") {
			continue
		}
		out = append(out, s)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func parseClashRuleProviders(raw map[string]map[string]any) map[string]model.SubscriptionRuleProvider {
	if len(raw) == 0 {
		return nil
	}
	out := make(map[string]model.SubscriptionRuleProvider, len(raw))
	for name, m := range raw {
		name = strings.TrimSpace(name)
		if name == "" || len(m) == 0 {
			continue
		}
		rawJSON, _ := json.Marshal(m)
		out[name] = model.SubscriptionRuleProvider{
			Name:     name,
			Type:     strings.ToLower(asString(m["type"])),
			Behavior: strings.ToLower(asString(m["behavior"])),
			Format:   strings.ToLower(asString(m["format"])),
			URL:      asString(m["url"]),
			Path:     asString(m["path"]),
			Interval: asInt(m["interval"]),
			RawJSON:  string(rawJSON),
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func makeNodeID(subID string, name string, host string, port int, _ int) string {
	h := sha1.Sum([]byte(fmt.Sprintf("%s|%s|%s|%d", subID, name, host, port)))
	return fmt.Sprintf("sub-%s-%s", shortHash(subID), hex.EncodeToString(h[:4]))
}

// LegacyNodeID computes the pre-index-free subscription node ID format
// (which included the node's position idx in the subscription list).
// Used solely to migrate existing references saved before makeNodeID dropped idx.
func LegacyNodeID(subID string, name string, host string, port int, idx int) string {
	h := sha1.Sum([]byte(fmt.Sprintf("%s|%s|%s|%d|%d", subID, name, host, port, idx)))
	return fmt.Sprintf("sub-%s-%s", shortHash(subID), hex.EncodeToString(h[:4]))
}

func shortHash(s string) string {
	h := sha1.Sum([]byte(s))
	return hex.EncodeToString(h[:3])
}

// ReparseNodeRaw re-parses a node's saved Raw source string (Clash JSON/YAML or URI)
// while preserving its ID, source metadata, and cached latency state.
func ReparseNodeRaw(node model.ProxyNode) (model.ProxyNode, bool) {
	raw := strings.TrimSpace(node.Raw)
	if raw == "" {
		return node, false
	}
	var parsed model.ProxyNode
	var ok bool
	if strings.HasPrefix(raw, "{") {
		var m map[string]any
		if err := json.Unmarshal([]byte(raw), &m); err == nil {
			parsed, ok = parseClashProxy(m, node.SubscriptionID, node.Source, 0)
		}
	} else if strings.Contains(raw, "://") {
		parsed, ok = parseProxyURI(raw, node.SubscriptionID, node.Source, 0)
	} else {
		var m map[string]any
		if err := yaml.Unmarshal([]byte(raw), &m); err == nil && len(m) > 0 {
			parsed, ok = parseClashProxy(m, node.SubscriptionID, node.Source, 0)
		}
	}
	if !ok {
		return node, false
	}
	parsed.ID = node.ID
	parsed.Raw = node.Raw
	parsed.Latency = node.Latency
	parsed.LastTestedAt = node.LastTestedAt
	parsed.LastError = node.LastError
	parsed.Status = node.Status
	return parsed, true
}
