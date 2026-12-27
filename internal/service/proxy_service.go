package service

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"proxydeck/internal/config"
	"proxydeck/internal/daemon"
	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/subscription"
)

// ProxyService manages manual proxy nodes, Clash subscriptions, proxy groups, and latency tests.
type ProxyService struct {
	store            *config.Store
	registry         *proxy.Registry
	subs             *subscription.Manager
	helper           *daemon.Client
	onChange         func()
	syncHelper       func()
	emit             func(name string, data any)
	probeMu          sync.Mutex
	probeCancel      context.CancelFunc
	lastProbed       map[string]time.Time
	graphTestMu      sync.Mutex
	graphTestCancels map[string]context.CancelFunc
}

func NewProxyService(store *config.Store, reg *proxy.Registry, subMgr *subscription.Manager) *ProxyService {
	return &ProxyService{
		store:    store,
		registry: reg,
		subs:     subMgr,
	}
}

func (s *ProxyService) SetOnChange(fn func()) {
	s.onChange = fn
}

// SetSyncHelper registers a lightweight callback that pushes config to the helper daemon
// without triggering cloud backup auto-sync (used before latency checks).
func (s *ProxyService) SetSyncHelper(fn func()) {
	s.syncHelper = fn
}

func (s *ProxyService) syncHelperOnly() {
	if s.syncHelper != nil {
		s.syncHelper()
		return
	}
	if s.onChange != nil {
		s.onChange()
	}
}

// SetHelper wires the privileged helper client so latency tests can run through
// its TUN-safe outbound path when TUN is managed by the helper.
func (s *ProxyService) SetHelper(helper *daemon.Client) {
	s.helper = helper
}

// SetEventEmitter wires the frontend event emitter used for live latency progress.
func (s *ProxyService) SetEventEmitter(emit func(name string, data any)) {
	s.emit = emit
}

func (s *ProxyService) RebuildRegistry() error {
	s.reparseSavedRawNodes()
	s.migrateLegacyNodeIDs()
	cfg := s.store.Get()
	err := s.registry.Rebuild(cfg.Proxies, cfg.ProxyGraphs, cfg.Subscriptions)
	if s.onChange != nil {
		s.onChange()
	}
	return err
}

// migrateLegacyNodeIDs upgrades saved references pointing at old index-based
// subscription node IDs (pre-idx-removal format) to the current stable IDs.
func (s *ProxyService) migrateLegacyNodeIDs() {
	cfg := s.store.Get()
	remap := buildLegacyNodeIDRemap(&cfg)
	if len(remap) == 0 {
		return
	}
	migrated := 0
	if err := s.store.Update(func(c *model.Config) error {
		migrated = remapProxyIDReferences(c, remap)
		return nil
	}); err != nil {
		slog.Warn("legacy node ID migration failed", "error", err)
		return
	}
	if migrated > 0 {
		slog.Info("migrated legacy subscription node ID references", "count", migrated)
	}
}

// reparseSavedRawNodes automatically upgrades previously unsupported nodes
// when their saved Raw definition can now be parsed as a supported protocol.
func needsRawReparse(p model.ProxyNode) bool {
	if strings.TrimSpace(p.Raw) == "" {
		return false
	}
	if strings.HasPrefix(p.Remark, "暂不支持") {
		return true
	}
	if strings.Contains(p.Raw, "reality-opts") && (p.Extra == nil || p.Extra.RealityPublicKey == "") {
		return true
	}
	if strings.Contains(p.Raw, "grpc-opts") && (p.Extra == nil || p.Extra.GRPCServiceName == "") {
		return true
	}
	if strings.Contains(p.Raw, "client-fingerprint") && (p.Extra == nil || p.Extra.ClientFingerprint == "") {
		return true
	}
	return false
}

func (s *ProxyService) reparseSavedRawNodes() {
	cfg := s.store.Get()
	var needUpdate bool
	for _, p := range cfg.Proxies {
		if !needsRawReparse(p) {
			continue
		}
		reparsed, ok := subscription.ReparseNodeRaw(p)
		if ok && (!strings.HasPrefix(reparsed.Remark, "暂不支持") ||
			(reparsed.Extra != nil && (reparsed.Extra.RealityPublicKey != "" || reparsed.Extra.GRPCServiceName != "" || reparsed.Extra.ClientFingerprint != ""))) {
			needUpdate = true
			break
		}
	}
	if !needUpdate {
		return
	}
	_ = s.store.Update(func(c *model.Config) error {
		for i, p := range c.Proxies {
			if !needsRawReparse(p) {
				continue
			}
			reparsed, ok := subscription.ReparseNodeRaw(p)
			if ok {
				c.Proxies[i] = reparsed
			}
		}
		return nil
	})
}

func (s *ProxyService) ResolveTargetLabel(targetID string) string {
	return model.ResolveTargetLabel(s.store.Get(), targetID)
}

func (s *ProxyService) ListProxies() []model.ProxyNode {
	proxies := s.store.Get().Proxies
	s.registry.ApplyNodeLatencies(proxies)
	return proxies
}

// ListSSHKeys returns discovered local SSH private key paths for the current user.
func (s *ProxyService) ListSSHKeys() []string {
	return proxy.ListLocalSSHKeys()
}

func (s *ProxyService) SaveProxy(node model.ProxyNode) (model.ProxyNode, error) {
	if strings.TrimSpace(node.Name) == "" || strings.TrimSpace(node.Host) == "" {
		return node, errors.New("节点名称与服务器地址不能为空")
	}
	if node.Port <= 0 || node.Port > 65535 {
		node.Port = 1080
	}
	if node.Protocol == "" {
		node.Protocol = "SOCKS5"
	}
	if strings.EqualFold(node.Protocol, "SSH") &&
		(strings.EqualFold(node.AuthType, "PrivateKey") || strings.TrimSpace(node.PrivateKeyPath) != "") {
		node.PrivateKeyPath = proxy.ExpandSSHKeyPath(node.PrivateKeyPath)
	}
	if node.Source == "" {
		node.Source = "手动添加"
	}
	// Runtime latency state lives in memory (proxy.Registry), never in persisted node config.
	node.Latency = 0
	node.LastTestedAt = 0
	node.LastError = ""
	node.Status = "unknown"
	isNew := node.ID == ""
	if isNew {
		node.ID = fmt.Sprintf("proxy-%d", time.Now().UnixNano())
	}

	err := s.store.Update(func(cfg *model.Config) error {
		if isNew {
			cfg.Proxies = append([]model.ProxyNode{node}, cfg.Proxies...)
			return nil
		}
		for i, p := range cfg.Proxies {
			if p.ID == node.ID {
				// Preserve source/raw if not provided
				if node.SubscriptionID == "" {
					node.SubscriptionID = p.SubscriptionID
				}
				if node.Raw == "" && p.Raw != "" {
					node.Raw = p.Raw
				}
				cfg.Proxies[i] = node
				return nil
			}
		}
		cfg.Proxies = append([]model.ProxyNode{node}, cfg.Proxies...)
		return nil
	})
	if err != nil {
		slog.Error("save proxy failed", "proxy_id", node.ID, "name", node.Name, "error", err)
		return node, err
	}
	slog.Info("proxy saved", "proxy_id", node.ID, "name", node.Name, "protocol", node.Protocol, "host", node.Host, "port", node.Port, "is_new", isNew)
	_ = s.RebuildRegistry()
	return node, nil
}

func (s *ProxyService) DeleteProxy(id string) error {
	err := s.store.Update(func(cfg *model.Config) error {
		next := make([]model.ProxyNode, 0, len(cfg.Proxies))
		for _, p := range cfg.Proxies {
			if p.ID != id {
				next = append(next, p)
			}
		}
		cfg.Proxies = next
		// Intentionally preserve ProxyGraph canvas slots referencing deleted proxies
		// so chains never silently drop a hop; the UI marks missing nodes as invalid.
		return nil
	})
	if err != nil {
		slog.Error("delete proxy failed", "proxy_id", id, "error", err)
		return err
	}
	slog.Info("proxy deleted", "proxy_id", id)
	_ = s.RebuildRegistry()
	return nil
}
