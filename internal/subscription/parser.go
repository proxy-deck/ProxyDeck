package subscription

import (
	"crypto/sha1"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/url"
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

func parseClashProxy(m map[string]any, subID, subName string, idx int) (model.ProxyNode, bool) {
	typ := strings.ToLower(asString(m["type"]))
	name := asString(m["name"])
	server := asString(m["server"])
	port := asInt(m["port"])
	if server == "" || port <= 0 {
		return model.ProxyNode{}, false
	}
	if name == "" {
		name = fmt.Sprintf("%s-%d", strings.ToUpper(typ), idx+1)
	}
	extra := &model.ProxyExtra{
		TLS:            asBool(m["tls"]),
		SNI:            asString(m["servername"]),
		SkipCertVerify: asBool(m["skip-cert-verify"]),
		Network:        strings.ToLower(asString(m["network"])),
	}
	if extra.SNI == "" {
		extra.SNI = asString(m["sni"])
	}
	if alpnList, ok := m["alpn"].([]any); ok {
		for _, a := range alpnList {
			if s := asString(a); s != "" {
				extra.ALPN = append(extra.ALPN, s)
			}
		}
	}
	if wsOpts, ok := m["ws-opts"].(map[string]any); ok {
		extra.WSPath = asString(wsOpts["path"])
		if hdrs, ok := wsOpts["headers"].(map[string]any); ok {
			extra.WSHeaders = make(map[string]string)
			for k, v := range hdrs {
				sv := asString(v)
				extra.WSHeaders[k] = sv
				if strings.EqualFold(k, "Host") {
					extra.WSHost = sv
				}
			}
		}
	}

	node := model.ProxyNode{
		ID:             makeNodeID(subID, name, server, port, idx),
		Name:           name,
		Host:           server,
		Port:           port,
		UDP:            asBoolDefault(m["udp"], true),
		Source:         subName,
		SubscriptionID: subID,
		Latency:        0,
		Status:         "unknown",
		Remark:         "Clash 订阅自动同步",
		Extra:          extra,
	}

	switch typ {
	case "ss", "shadowsocks":
		node.Protocol = "SS"
		node.Password = asString(m["password"])
		extra.Cipher = asString(m["cipher"])
		if extra.Cipher == "" {
			extra.Cipher = "aes-256-gcm"
		}
	case "vmess":
		node.Protocol = "VMess"
		extra.UUID = asString(m["uuid"])
		node.Password = extra.UUID
		extra.AlterID = asInt(m["alterId"])
		extra.Security = asString(m["cipher"])
		if extra.Security == "" {
			extra.Security = "auto"
		}
	case "trojan":
		node.Protocol = "Trojan"
		node.Password = asString(m["password"])
		extra.TLS = true
	case "socks5":
		node.Protocol = "SOCKS5"
		node.Username = asString(m["username"])
		node.Password = asString(m["password"])
	case "http":
		if extra.TLS {
			node.Protocol = "HTTPS"
		} else {
			node.Protocol = "HTTP"
		}
		node.Username = asString(m["username"])
		node.Password = asString(m["password"])
		node.UDP = false
	default:
		return model.ProxyNode{}, false
	}
	return node, true
}

func parseProxyURI(raw, subID, subName string, idx int) (model.ProxyNode, bool) {
	switch {
	case strings.HasPrefix(raw, "trojan://"):
		u, err := url.Parse(raw)
		if err != nil {
			return model.ProxyNode{}, false
		}
		port, _ := strconv.Atoi(u.Port())
		if port <= 0 {
			port = 443
		}
		name := u.Fragment
		if un, err := url.PathUnescape(name); err == nil && un != "" {
			name = un
		}
		if name == "" {
			name = u.Hostname()
		}
		q := u.Query()
		extra := &model.ProxyExtra{
			TLS:            true,
			SNI:            q.Get("sni"),
			SkipCertVerify: q.Get("allowInsecure") == "1" || strings.EqualFold(q.Get("allowInsecure"), "true"),
			Network:        q.Get("type"),
			WSPath:         q.Get("path"),
			WSHost:         q.Get("host"),
		}
		if peer := q.Get("peer"); extra.SNI == "" && peer != "" {
			extra.SNI = peer
		}
		return model.ProxyNode{
			ID:             makeNodeID(subID, name, u.Hostname(), port, idx),
			Name:           name,
			Protocol:       "Trojan",
			Host:           u.Hostname(),
			Port:           port,
			Password:       u.User.Username(),
			UDP:            true,
			Source:         subName,
			SubscriptionID: subID,
			Status:         "unknown",
			Remark:         "订阅链接导入",
			Extra:          extra,
		}, true

	case strings.HasPrefix(raw, "vmess://"):
		encoded := strings.TrimPrefix(raw, "vmess://")
		decoded, err := decodeBase64Flexible(encoded)
		if err != nil {
			return model.ProxyNode{}, false
		}
		var v map[string]any
		if err := json.Unmarshal(decoded, &v); err != nil {
			return model.ProxyNode{}, false
		}
		host := asString(v["add"])
		port := asInt(v["port"])
		if host == "" || port <= 0 {
			return model.ProxyNode{}, false
		}
		name := asString(v["ps"])
		if name == "" {
			name = host
		}
		uuid := asString(v["id"])
		netType := strings.ToLower(asString(v["net"]))
		useTLS := strings.EqualFold(asString(v["tls"]), "tls")
		sec := asString(v["scy"])
		if sec == "" {
			sec = "auto"
		}
		return model.ProxyNode{
			ID:             makeNodeID(subID, name, host, port, idx),
			Name:           name,
			Protocol:       "VMess",
			Host:           host,
			Port:           port,
			Password:       uuid,
			UDP:            true,
			Source:         subName,
			SubscriptionID: subID,
			Status:         "unknown",
			Remark:         "订阅链接导入",
			Extra: &model.ProxyExtra{
				TLS:      useTLS,
				SNI:      asString(v["sni"]),
				UUID:     uuid,
				AlterID:  asInt(v["aid"]),
				Security: sec,
				Network:  netType,
				WSPath:   asString(v["path"]),
				WSHost:   asString(v["host"]),
			},
		}, true

	case strings.HasPrefix(raw, "ss://"):
		u, err := url.Parse(raw)
		if err != nil {
			return model.ProxyNode{}, false
		}
		name := u.Fragment
		if un, err := url.PathUnescape(name); err == nil && un != "" {
			name = un
		}
		cipher := ""
		pass := ""
		host := u.Hostname()
		port, _ := strconv.Atoi(u.Port())

		if u.User != nil {
			userInfo := u.User.Username()
			if pw, hasPw := u.User.Password(); hasPw {
				cipher = userInfo
				pass = pw
			} else if decoded, err := decodeBase64Flexible(userInfo); err == nil {
				parts := strings.SplitN(string(decoded), ":", 2)
				if len(parts) == 2 {
					cipher = parts[0]
					pass = parts[1]
				}
			}
		} else if host == "" {
			rest := strings.TrimPrefix(raw, "ss://")
			rest = strings.SplitN(rest, "#", 2)[0]
			decoded, err := decodeBase64Flexible(rest)
			if err != nil {
				return model.ProxyNode{}, false
			}
			atParts := strings.SplitN(string(decoded), "@", 2)
			if len(atParts) != 2 {
				return model.ProxyNode{}, false
			}
			cp := strings.SplitN(atParts[0], ":", 2)
			hp := strings.SplitN(atParts[1], ":", 2)
			if len(cp) != 2 || len(hp) != 2 {
				return model.ProxyNode{}, false
			}
			cipher, pass, host = cp[0], cp[1], hp[0]
			port, _ = strconv.Atoi(hp[1])
		}
		if host == "" || port <= 0 || cipher == "" {
			return model.ProxyNode{}, false
		}
		if name == "" {
			name = host
		}
		return model.ProxyNode{
			ID:             makeNodeID(subID, name, host, port, idx),
			Name:           name,
			Protocol:       "SS",
			Host:           host,
			Port:           port,
			Password:       pass,
			UDP:            true,
			Source:         subName,
			SubscriptionID: subID,
			Status:         "unknown",
			Remark:         "订阅链接导入",
			Extra: &model.ProxyExtra{
				Cipher: cipher,
			},
		}, true

	case strings.HasPrefix(raw, "socks5://"), strings.HasPrefix(raw, "http://"), strings.HasPrefix(raw, "https://"):
		u, err := url.Parse(raw)
		if err != nil {
			return model.ProxyNode{}, false
		}
		port, _ := strconv.Atoi(u.Port())
		if port <= 0 {
			switch u.Scheme {
			case "https":
				port = 443
			case "http":
				port = 8080
			default:
				port = 1080
			}
		}
		proto := strings.ToUpper(u.Scheme)
		user := ""
		pass := ""
		if u.User != nil {
			user = u.User.Username()
			pass, _ = u.User.Password()
		}
		name := u.Fragment
		if un, err := url.PathUnescape(name); err == nil && un != "" {
			name = un
		}
		if name == "" {
			name = u.Hostname()
		}
		return model.ProxyNode{
			ID:             makeNodeID(subID, name, u.Hostname(), port, idx),
			Name:           name,
			Protocol:       proto,
			Host:           u.Hostname(),
			Port:           port,
			Username:       user,
			Password:       pass,
			UDP:            proto == "SOCKS5",
			Source:         subName,
			SubscriptionID: subID,
			Status:         "unknown",
			Remark:         "订阅链接导入",
			Extra:          &model.ProxyExtra{TLS: proto == "HTTPS"},
		}, true
	}
	return model.ProxyNode{}, false
}

func decodeBase64Flexible(s string) ([]byte, error) {
	s = strings.TrimSpace(s)
	s = strings.ReplaceAll(s, "\r", "")
	s = strings.ReplaceAll(s, "\n", "")
	if b, err := base64.StdEncoding.DecodeString(s); err == nil {
		return b, nil
	}
	if b, err := base64.RawStdEncoding.DecodeString(s); err == nil {
		return b, nil
	}
	if b, err := base64.URLEncoding.DecodeString(s); err == nil {
		return b, nil
	}
	return base64.RawURLEncoding.DecodeString(s)
}

func asString(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case fmt.Stringer:
		return x.String()
	case int:
		return strconv.Itoa(x)
	case int64:
		return strconv.FormatInt(x, 10)
	case float64:
		return strconv.Itoa(int(x))
	default:
		return ""
	}
}

func asInt(v any) int {
	switch x := v.(type) {
	case int:
		return x
	case int64:
		return int(x)
	case float64:
		return int(x)
	case string:
		n, _ := strconv.Atoi(strings.TrimSpace(x))
		return n
	default:
		return 0
	}
}

func asBool(v any) bool {
	switch x := v.(type) {
	case bool:
		return x
	case string:
		return strings.EqualFold(x, "true") || x == "1"
	default:
		return false
	}
}

func asBoolDefault(v any, def bool) bool {
	if v == nil {
		return def
	}
	return asBool(v)
}
