package subscription

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"proxydeck/internal/model"
)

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
			Raw:            raw,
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
			Raw:            raw,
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
			Raw:            raw,
			Extra: &model.ProxyExtra{
				Cipher: cipher,
			},
		}, true

	case strings.HasPrefix(raw, "vless://"):
		u, err := url.Parse(raw)
		if err != nil || u.Hostname() == "" {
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
		sec := strings.ToLower(q.Get("security"))
		useTLS := sec == "tls" || sec == "reality"
		uuid := u.User.Username()
		return model.ProxyNode{
			ID:             makeNodeID(subID, name, u.Hostname(), port, idx),
			Name:           name,
			Protocol:       "VLESS",
			Host:           u.Hostname(),
			Port:           port,
			Password:       uuid,
			UDP:            true,
			Source:         subName,
			SubscriptionID: subID,
			Status:         "unknown",
			Remark:         "订阅链接导入",
			Raw:            raw,
			Extra: &model.ProxyExtra{
				TLS:               useTLS,
				SNI:               q.Get("sni"),
				SkipCertVerify:    q.Get("allowInsecure") == "1" || strings.EqualFold(q.Get("allowInsecure"), "true"),
				UUID:              uuid,
				Flow:              q.Get("flow"),
				Network:           strings.ToLower(q.Get("type")),
				WSPath:            q.Get("path"),
				WSHost:            q.Get("host"),
				ClientFingerprint: strings.ToLower(q.Get("fp")),
				RealityPublicKey:  q.Get("pbk"),
				RealityShortID:    q.Get("sid"),
				GRPCServiceName:   q.Get("serviceName"),
			},
		}, true

	case strings.HasPrefix(raw, "hysteria2://"), strings.HasPrefix(raw, "hy2://"):
		u, err := url.Parse(raw)
		if err != nil || u.Hostname() == "" {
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
		return model.ProxyNode{
			ID:             makeNodeID(subID, name, u.Hostname(), port, idx),
			Name:           name,
			Protocol:       "Hysteria2",
			Host:           u.Hostname(),
			Port:           port,
			Password:       u.User.Username(),
			UDP:            true,
			Source:         subName,
			SubscriptionID: subID,
			Status:         "unknown",
			Remark:         "订阅链接导入",
			Raw:            raw,
			Extra: &model.ProxyExtra{
				TLS:            true,
				SNI:            q.Get("sni"),
				SkipCertVerify: q.Get("insecure") == "1" || strings.EqualFold(q.Get("insecure"), "true"),
				Obfs:           q.Get("obfs"),
				ObfsPassword:   q.Get("obfs-password"),
			},
		}, true

	case strings.HasPrefix(raw, "anytls://"):
		u, err := url.Parse(raw)
		if err != nil || u.Hostname() == "" {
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
		return model.ProxyNode{
			ID:             makeNodeID(subID, name, u.Hostname(), port, idx),
			Name:           name,
			Protocol:       "AnyTLS",
			Host:           u.Hostname(),
			Port:           port,
			Password:       u.User.Username(),
			UDP:            false,
			Source:         subName,
			SubscriptionID: subID,
			Status:         "unknown",
			Remark:         "订阅链接导入",
			Raw:            raw,
			Extra: &model.ProxyExtra{
				TLS:            true,
				SNI:            q.Get("sni"),
				SkipCertVerify: q.Get("insecure") == "1" || strings.EqualFold(q.Get("insecure"), "true"),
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
			Raw:            raw,
			Extra:          &model.ProxyExtra{TLS: proto == "HTTPS"},
		}, true
	default:
		u, err := url.Parse(raw)
		if err != nil || u.Scheme == "" || u.Hostname() == "" {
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
		proto := formatProtocolName(u.Scheme)
		return model.ProxyNode{
			ID:             makeNodeID(subID, name, u.Hostname(), port, idx),
			Name:           name,
			Protocol:       proto,
			Host:           u.Hostname(),
			Port:           port,
			Password:       u.User.Username(),
			UDP:            true,
			Source:         subName,
			SubscriptionID: subID,
			Status:         "unknown",
			Remark:         fmt.Sprintf("暂不支持 %s 协议", proto),
			Raw:            raw,
		}, true
	}
}
