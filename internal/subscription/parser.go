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
	Proxies []map[string]any `yaml:"proxies"`
}

// ParseSubscription parses either Clash YAML or a Base64/plain URI list into ProxyNodes.
func ParseSubscription(body []byte, subID, subName string) ([]model.ProxyNode, error) {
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
			return nodes, nil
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
	return nodes, nil
}

func makeNodeID(subID string, name string, host string, port int, idx int) string {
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
