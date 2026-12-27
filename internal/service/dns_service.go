package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"strings"
	"time"

	"proxydeck/internal/config"
	"proxydeck/internal/daemon"
	"proxydeck/internal/dns"
	"proxydeck/internal/logger"
	"proxydeck/internal/model"
)

// DNSService manages DNS modes, DoH servers, logs, cache, static records, and excluded domains.
type DNSService struct {
	store    *config.Store
	engine   *dns.Engine
	helper   *daemon.Client
	onChange func()
}

func NewDNSService(store *config.Store, engine *dns.Engine, helper *daemon.Client) *DNSService {
	return &DNSService{
		store:  store,
		engine: engine,
		helper: helper,
	}
}

func (s *DNSService) SetOnChange(fn func()) {
	s.onChange = fn
}

func (s *DNSService) notifyChange() {
	if s.onChange != nil {
		s.onChange()
	}
}

func (s *DNSService) GetConfig() model.DNSConfig {
	return s.store.Get().DNS
}

func (s *DNSService) TestResolve(domain, qtype string, cfg model.DNSConfig) model.DNSTestResult {
	slog.Info("testing DNS DoH resolution", "domain", domain, "qtype", qtype, "selected_doh", cfg.SelectedDohID, "doh_proxy", cfg.DohProxyID)
	res := s.engine.TestDoH(context.Background(), domain, qtype, cfg)
	if res.Status == "error" {
		slog.Warn("DNS DoH test failed", "domain", res.Domain, "qtype", res.QType, "doh_url", logger.RedactURL(res.DohURL), "proxy", res.Proxy, "latency_ms", res.LatencyMs, "error", res.Error)
	} else {
		slog.Info("DNS DoH test completed", "domain", res.Domain, "qtype", res.QType, "doh_url", logger.RedactURL(res.DohURL), "proxy", res.Proxy, "latency_ms", res.LatencyMs, "answers", len(res.Answers))
	}
	return res
}

func (s *DNSService) SaveConfig(cfg model.DNSConfig) (model.DNSConfig, error) {
	if err := s.engine.UpdateConfig(cfg); err != nil {
		slog.Error("save dns config failed", "error", err)
		return cfg, err
	}
	err := s.store.Update(func(root *model.Config) error {
		root.DNS = cfg
		return nil
	})
	if err != nil {
		slog.Error("persist dns config failed", "error", err)
	} else {
		slog.Info("dns config saved", "mode", cfg.Mode, "selected_doh", cfg.SelectedDohID, "doh_proxy", cfg.DohProxyID, "fake_ip_cidr", cfg.FakeIPCidr)
	}
	s.notifyChange()
	return s.store.Get().DNS, err
}

func (s *DNSService) SetMode(mode string) (model.DNSConfig, error) {
	if mode != "fake-ip" && mode != "local-doh" {
		return model.DNSConfig{}, errors.New("不支持的 DNS 模式")
	}
	var next model.DNSConfig
	err := s.store.Update(func(root *model.Config) error {
		root.DNS.Mode = mode
		next = root.DNS
		return nil
	})
	if err != nil {
		slog.Error("set dns mode failed", "mode", mode, "error", err)
		return next, err
	}
	if err := s.engine.UpdateConfig(next); err != nil {
		slog.Error("apply dns mode failed", "mode", mode, "error", err)
		return next, err
	}
	slog.Info("dns mode changed", "mode", mode)
	s.notifyChange()
	return next, nil
}

func (s *DNSService) AddDohServer(name, rawURL string) (model.DNSConfig, error) {
	u := strings.TrimSpace(rawURL)
	parsed, err := url.Parse(u)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return model.DNSConfig{}, errors.New("DoH 地址必须为有效的 https:// URL")
	}
	n := strings.TrimSpace(name)
	if n == "" {
		n = "自定义 DoH"
	}
	var next model.DNSConfig
	err = s.store.Update(func(root *model.Config) error {
		id := fmt.Sprintf("doh-%d", time.Now().UnixNano())
		root.DNS.DohServers = append(root.DNS.DohServers, model.DohServer{
			ID:   id,
			Name: n,
			URL:  u,
		})
		root.DNS.SelectedDohID = id
		next = root.DNS
		return nil
	})
	if err != nil {
		return next, err
	}
	_ = s.engine.UpdateConfig(next)
	s.notifyChange()
	return next, nil
}

func (s *DNSService) DeleteDohServer(id string) (model.DNSConfig, error) {
	if !strings.HasPrefix(id, "doh-") {
		return s.store.Get().DNS, errors.New("内置 DoH 服务器不支持删除")
	}
	var next model.DNSConfig
	err := s.store.Update(func(root *model.Config) error {
		filtered := make([]model.DohServer, 0, len(root.DNS.DohServers))
		found := false
		for _, srv := range root.DNS.DohServers {
			if srv.ID == id {
				found = true
				continue
			}
			filtered = append(filtered, srv)
		}
		if !found {
			return errors.New("未找到指定的自定义 DoH 服务器")
		}
		root.DNS.DohServers = filtered
		if root.DNS.SelectedDohID == id && len(filtered) > 0 {
			root.DNS.SelectedDohID = filtered[0].ID
		}
		next = root.DNS
		return nil
	})
	if err != nil {
		return next, err
	}
	_ = s.engine.UpdateConfig(next)
	s.notifyChange()
	return next, nil
}

func (s *DNSService) ListLogs() []model.DNSLogEntry {
	if s.helper != nil && s.helper.IsRunning() {
		if logs, err := s.helper.ListDNSLogs(context.Background()); err == nil {
			return logs
		}
	}
	return s.engine.ListLogs()
}

func (s *DNSService) QueryLogs(q model.DNSLogQuery) model.DNSLogPage {
	if s.helper != nil && s.helper.IsRunning() {
		if page, err := s.helper.QueryDNSLogs(context.Background(), q); err == nil {
			return page
		}
	}
	return s.engine.QueryLogs(q)
}

func (s *DNSService) ClearLogs() {
	if s.helper != nil && s.helper.IsRunning() {
		_ = s.helper.ClearDNSLogs(context.Background())
		return
	}
	s.engine.ClearLogs()
}

func (s *DNSService) ListCache() []model.DNSCacheEntry {
	if s.helper != nil && s.helper.IsRunning() {
		if list, err := s.helper.ListDNSCache(context.Background()); err == nil {
			return list
		}
	}
	return s.engine.ListCache()
}

func (s *DNSService) EditCacheEntry(domain, ip string, ttl int) bool {
	if s.helper != nil && s.helper.IsRunning() {
		if ok, err := s.helper.EditDNSCache(context.Background(), domain, ip, ttl); err == nil {
			return ok
		}
	}
	return s.engine.EditCacheEntry(domain, ip, ttl)
}

func (s *DNSService) DeleteCacheEntry(domain string) {
	if s.helper != nil && s.helper.IsRunning() {
		_ = s.helper.DeleteDNSCache(context.Background(), domain)
		return
	}
	s.engine.DeleteCacheEntry(domain)
}

func (s *DNSService) ClearCache() {
	slog.Info("clearing DNS cache")
	if s.helper != nil && s.helper.IsRunning() {
		_ = s.helper.ClearDNSCache(context.Background())
		return
	}
	s.engine.ClearCache()
}

func (s *DNSService) ListStatic() []model.StaticDNSRule {
	return s.store.Get().StaticDNS
}

func (s *DNSService) AddStatic(rule model.StaticDNSRule) ([]model.StaticDNSRule, error) {
	rule.Domain = strings.TrimSpace(rule.Domain)
	rule.IP = strings.TrimSpace(rule.IP)
	rule.Remark = strings.TrimSpace(rule.Remark)
	if rule.Domain == "" || rule.IP == "" {
		return nil, errors.New("域名与目标 IP 不能为空")
	}
	if net.ParseIP(rule.IP) == nil {
		return nil, errors.New("请输入有效的 IP 地址")
	}
	if rule.ID == "" {
		rule.ID = fmt.Sprintf("sd-%d", time.Now().UnixNano())
	}
	rule.Enabled = true
	err := s.store.Update(func(root *model.Config) error {
		root.StaticDNS = append([]model.StaticDNSRule{rule}, root.StaticDNS...)
		return nil
	})
	if err != nil {
		return nil, err
	}
	list := s.store.Get().StaticDNS
	s.engine.SetStaticRules(list)
	s.notifyChange()
	return list, nil
}

func (s *DNSService) UpdateStatic(rule model.StaticDNSRule) ([]model.StaticDNSRule, error) {
	rule.ID = strings.TrimSpace(rule.ID)
	rule.Domain = strings.TrimSpace(rule.Domain)
	rule.IP = strings.TrimSpace(rule.IP)
	rule.Remark = strings.TrimSpace(rule.Remark)
	if rule.ID == "" {
		return nil, errors.New("未找到固定解析记录")
	}
	if rule.Domain == "" || rule.IP == "" {
		return nil, errors.New("域名与目标 IP 不能为空")
	}
	if net.ParseIP(rule.IP) == nil {
		return nil, errors.New("请输入有效的 IP 地址")
	}
	err := s.store.Update(func(root *model.Config) error {
		for i := range root.StaticDNS {
			if root.StaticDNS[i].ID == rule.ID {
				root.StaticDNS[i].Domain = rule.Domain
				root.StaticDNS[i].IP = rule.IP
				root.StaticDNS[i].Remark = rule.Remark
				return nil
			}
		}
		return errors.New("未找到固定解析记录")
	})
	if err != nil {
		return nil, err
	}
	list := s.store.Get().StaticDNS
	s.engine.SetStaticRules(list)
	s.notifyChange()
	return list, nil
}

func (s *DNSService) ToggleStatic(id string, enabled bool) ([]model.StaticDNSRule, error) {
	err := s.store.Update(func(root *model.Config) error {
		for i := range root.StaticDNS {
			if root.StaticDNS[i].ID == id {
				root.StaticDNS[i].Enabled = enabled
				return nil
			}
		}
		return errors.New("未找到固定解析记录")
	})
	if err != nil {
		return nil, err
	}
	list := s.store.Get().StaticDNS
	s.engine.SetStaticRules(list)
	s.notifyChange()
	return list, nil
}

func (s *DNSService) DeleteStatic(id string) ([]model.StaticDNSRule, error) {
	err := s.store.Update(func(root *model.Config) error {
		next := make([]model.StaticDNSRule, 0, len(root.StaticDNS))
		for _, r := range root.StaticDNS {
			if r.ID != id {
				next = append(next, r)
			}
		}
		root.StaticDNS = next
		return nil
	})
	if err != nil {
		return nil, err
	}
	list := s.store.Get().StaticDNS
	s.engine.SetStaticRules(list)
	s.notifyChange()
	return list, nil
}

func (s *DNSService) ListExcluded() []string {
	return s.store.Get().ExcludedDomains
}

func (s *DNSService) AddExcluded(pattern string) ([]string, error) {
	pat := strings.TrimSpace(pattern)
	if pat == "" {
		return s.store.Get().ExcludedDomains, errors.New("排除域名模式不能为空")
	}
	err := s.store.Update(func(root *model.Config) error {
		for _, existing := range root.ExcludedDomains {
			if strings.EqualFold(existing, pat) {
				return nil
			}
		}
		root.ExcludedDomains = append(root.ExcludedDomains, pat)
		return nil
	})
	if err != nil {
		return nil, err
	}
	list := s.store.Get().ExcludedDomains
	s.engine.SetExcluded(list)
	s.notifyChange()
	return list, nil
}

func (s *DNSService) RemoveExcluded(pattern string) ([]string, error) {
	err := s.store.Update(func(root *model.Config) error {
		next := make([]string, 0, len(root.ExcludedDomains))
		for _, existing := range root.ExcludedDomains {
			if existing != pattern {
				next = append(next, existing)
			}
		}
		root.ExcludedDomains = next
		return nil
	})
	if err != nil {
		return nil, err
	}
	list := s.store.Get().ExcludedDomains
	s.engine.SetExcluded(list)
	s.notifyChange()
	return list, nil
}
