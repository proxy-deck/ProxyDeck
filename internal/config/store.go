package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"proxydeck/internal/model"
	"proxydeck/internal/storage"
)

// Store handles thread-safe atomic persistence of the application configuration.
type Store struct {
	mu   sync.RWMutex
	path string
	db   *storage.DB
	cfg  model.Config
}

// DefaultPath returns the default configuration file path under UserConfigDir.
func DefaultPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("resolve user config dir: %w", err)
	}
	return filepath.Join(dir, "ProxyDeck", "config.json"), nil
}

// DefaultFlagFont returns the platform-appropriate default flag emoji font.
// macOS ships complete country flag glyphs natively in Apple Color Emoji;
// Windows (Segoe UI Emoji) lacks flag glyphs and defaults to bundled Twemoji.
func DefaultFlagFont() string {
	if runtime.GOOS == "darwin" {
		return "system"
	}
	return "twemoji"
}

func defaultLANRule() model.RoutingRule {
	return model.RoutingRule{
		ID:        model.DefaultLANRuleID,
		Name:      model.DefaultLANRuleName,
		Processes: []string{},
		Dests: []string{
			"localhost",
			"*.local",
			"*.lan",
			"*.home.arpa",
			"127.0.0.0/8",
			"10.0.0.0/8",
			"172.16.0.0/12",
			"192.168.0.0/16",
			"169.254.0.0/16",
			"100.64.0.0/10",
			"224.0.0.0/4",
			"255.255.255.255/32",
			"::1/128",
			"fc00::/7",
			"fe80::/10",
			"ff00::/8",
		},
		Target:  "DIRECT",
		Enabled: true,
		Hits:    0,
	}
}

func defaultCatchAllRule() model.RoutingRule {
	return model.RoutingRule{
		ID:        model.DefaultRuleID,
		Name:      model.DefaultRuleName,
		Processes: []string{},
		Dests:     []string{"*"},
		Target:    "DIRECT",
		Enabled:   true,
		Hits:      0,
	}
}

// DefaultConfig creates a clean default configuration aligned with the ProxyDeck prototype.
func DefaultConfig() model.Config {
	tunName := "utun"
	if runtime.GOOS == "windows" {
		tunName = "wintun0"
	}
	return model.Config{
		Proxies:       []model.ProxyNode{},
		Subscriptions: []model.Subscription{},
		ProxyGraphs:   []model.ProxyGraph{},
		Rules: []model.RoutingRule{
			defaultLANRule(),
			defaultCatchAllRule(),
		},
		DNS: model.DNSConfig{
			Mode:           "fake-ip",
			FakeIPCidr:     "198.18.0.1/16",
			FakeIPPoolSize: 65535,
			DohProxyID:     "DIRECT",
			SelectedDohID:  "doh1",
			DohServers:     DefaultDohServers(),
			CacheDefaultTTL: 300,
			CacheMinTTL:     60,
			CacheMaxTTL:     3600,
		},
		StaticDNS: []model.StaticDNSRule{},
		ExcludedDomains: []string{
			"*.lan",
			"*.local",
			"localhost",
			"*.home.arpa",
			"*.msftconnecttest.com",
			"time.windows.com",
		},
		Settings: model.AppSettings{
			Language:       "system",
			ThemeMode:      "light",
			PrimaryColor:   "#1677ff",
			WindowPlatform: "auto",
			FlagFont:       DefaultFlagFont(),
			AutoStart:      false,
			AutoStartTun:   false,
			StartMinimized:   false,
			ShowTaskbarSpeed: true,
			CloseAction:      "tray",
			TunName:        tunName,
			TunMTU:         9000,
			LogRetention:   storage.DefaultLogMaxRows,
			LatencyTestURL:  "http://cp.cloudflare.com/generate_204",
			LatencyTestURLs: DefaultLatencyTestURLs(),
			LatencyTestTimeoutSec: model.DefaultLatencyTestTimeoutSec,
		},
	}
}

// NewStoreWithDB creates a config store backed by SQLite.
// If the database has no config yet, it migrates legacy config.json from the same directory if present.
func NewStoreWithDB(db *storage.DB) (*Store, error) {
	if db == nil {
		return nil, errors.New("sqlite db is nil")
	}
	s := &Store{
		path: db.Path(),
		db:   db,
		cfg:  DefaultConfig(),
	}
	cfg, ok, err := db.LoadConfig()
	if err != nil {
		return nil, err
	}
	if ok {
		s.cfg = cfg
		s.normalizeLocked()
		s.loadRulePatchesLocked()
		return s, nil
	}
	// Migrate legacy config.json if it exists alongside the SQLite database.
	legacyPath := filepath.Join(filepath.Dir(db.Path()), "config.json")
	if data, err := os.ReadFile(legacyPath); err == nil {
		var legacyCfg model.Config
		if json.Unmarshal(data, &legacyCfg) == nil {
			s.cfg = legacyCfg
		}
	}
	s.normalizeLocked()
	s.loadRulePatchesLocked()
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	return s, nil
}

// NewStore loads configuration from path, or creates and saves DefaultConfig if absent.
// When path is empty or ends with ".db", SQLite is used; explicit ".json" paths use JSON files.
func NewStore(path string) (*Store, error) {
	if path == "" {
		db, err := storage.Open("")
		if err != nil {
			return nil, err
		}
		return NewStoreWithDB(db)
	}
	if strings.HasSuffix(strings.ToLower(path), ".db") {
		db, err := storage.Open(path)
		if err != nil {
			return nil, err
		}
		return NewStoreWithDB(db)
	}
	s := &Store{
		path: path,
		cfg:  DefaultConfig(),
	}
	if err := s.load(); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			if saveErr := s.saveLocked(); saveErr != nil {
				return nil, saveErr
			}
			return s, nil
		}
		return nil, err
	}
	s.normalizeLocked()
	s.loadRulePatchesLocked()
	return s, nil
}

// DB returns the backing SQLite database, or nil for JSON-only stores.
func (s *Store) DB() *storage.DB {
	return s.db
}

// Path returns the underlying config file path.
func (s *Store) Path() string {
	return s.path
}

// Get returns a deep copy of the current configuration.
func (s *Store) Get() model.Config {
	s.mu.RLock()
	defer s.mu.RUnlock()
	cp, err := cloneConfig(s.cfg)
	if err != nil {
		return s.cfg
	}
	return cp
}

// Update atomically applies mutator to the config and persists it to disk.
func (s *Store) Update(mutator func(cfg *model.Config) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	draft, err := cloneConfig(s.cfg)
	if err != nil {
		return fmt.Errorf("clone config: %w", err)
	}
	if err := mutator(&draft); err != nil {
		return err
	}
	// Validate draft is JSON-serializable before replacing in-memory config.
	if _, err := cloneConfig(draft); err != nil {
		return fmt.Errorf("invalid config update: %w", err)
	}
	prev := s.cfg
	s.cfg = draft
	s.normalizeLocked()
	if err := s.saveLocked(); err != nil {
		s.cfg = prev
		return err
	}
	return nil
}

// Save replaces the entire config and writes it atomically.
func (s *Store) Save(cfg model.Config) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	draft, err := cloneConfig(cfg)
	if err != nil {
		return fmt.Errorf("invalid config: %w", err)
	}
	prev := s.cfg
	s.cfg = draft
	s.normalizeLocked()
	if err := s.saveLocked(); err != nil {
		s.cfg = prev
		return err
	}
	return nil
}

func (s *Store) load() error {
	data, err := os.ReadFile(s.path)
	if err != nil {
		return err
	}
	var cfg model.Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return fmt.Errorf("parse config %s: %w", s.path, err)
	}
	s.cfg = cfg
	return nil
}

func (s *Store) normalizeLocked() {
	def := DefaultConfig()
	if s.cfg.Proxies == nil {
		s.cfg.Proxies = []model.ProxyNode{}
	}
	if s.cfg.Subscriptions == nil {
		s.cfg.Subscriptions = []model.Subscription{}
	}
	for i := range s.cfg.Subscriptions {
		proxyID := strings.TrimSpace(s.cfg.Subscriptions[i].ProxyID)
		if strings.EqualFold(proxyID, "DIRECT") {
			proxyID = ""
		}
		s.cfg.Subscriptions[i].ProxyID = proxyID
	}
	if s.cfg.ProxyGraphs == nil {
		s.cfg.ProxyGraphs = []model.ProxyGraph{}
	}
	if len(s.cfg.ProxyGraphs) == 0 && len(s.cfg.ProxyGroups) > 0 {
		s.cfg.ProxyGraphs = model.MigrateLegacyProxyGroups(s.cfg.ProxyGroups)
		s.cfg.ProxyGroups = nil
	} else {
		for i := range s.cfg.ProxyGraphs {
			s.cfg.ProxyGraphs[i] = model.NormalizeProxyGraph(s.cfg.ProxyGraphs[i])
		}
		s.cfg.ProxyGroups = nil
	}
	model.SyncSubscriptionGraphs(&s.cfg)
	if s.cfg.StaticDNS == nil {
		s.cfg.StaticDNS = []model.StaticDNSRule{}
	}
	if s.cfg.ExcludedDomains == nil {
		s.cfg.ExcludedDomains = def.ExcludedDomains
	}
	if len(s.cfg.Rules) == 0 {
		s.cfg.Rules = def.Rules
	}
	// Ensure catch-all rule exists and stays at the bottom.
	var normal, catchAll []model.RoutingRule
	for _, r := range s.cfg.Rules {
		if r.Processes == nil {
			r.Processes = []string{}
		}
		if len(r.Dests) == 0 {
			r.Dests = []string{"*"}
		}
		if strings.TrimSpace(r.Name) == "" {
			r.Name = model.RuleDisplayName(r)
		}
		if model.IsCatchAllRule(r) {
			catchAll = append(catchAll, r)
		} else {
			normal = append(normal, r)
		}
	}
	if len(catchAll) == 0 {
		catchAll = []model.RoutingRule{defaultCatchAllRule()}
	}
	s.cfg.Rules = append(normal, catchAll...)

	if s.cfg.DNS.Mode != "fake-ip" && s.cfg.DNS.Mode != "local-doh" {
		s.cfg.DNS.Mode = def.DNS.Mode
	}
	if s.cfg.DNS.FakeIPCidr == "" {
		s.cfg.DNS.FakeIPCidr = def.DNS.FakeIPCidr
	}
	if s.cfg.DNS.FakeIPPoolSize <= 0 {
		s.cfg.DNS.FakeIPPoolSize = def.DNS.FakeIPPoolSize
	}
	if s.cfg.DNS.DohProxyID == "" {
		s.cfg.DNS.DohProxyID = "DIRECT"
	}
	s.cfg.DNS.DohServers = MergeDefaultDohServers(s.cfg.DNS.DohServers)
	if s.cfg.DNS.SelectedDohID == "" {
		s.cfg.DNS.SelectedDohID = s.cfg.DNS.DohServers[0].ID
	}
	if s.cfg.DNS.CacheDefaultTTL <= 0 {
		s.cfg.DNS.CacheDefaultTTL = def.DNS.CacheDefaultTTL
	}
	if s.cfg.DNS.CacheMinTTL <= 0 {
		s.cfg.DNS.CacheMinTTL = def.DNS.CacheMinTTL
	}
	if s.cfg.DNS.CacheMaxTTL < s.cfg.DNS.CacheMinTTL {
		s.cfg.DNS.CacheMaxTTL = def.DNS.CacheMaxTTL
	}

	switch s.cfg.Settings.Language {
	case "system", "zh-CN", "en", "ja", "ko", "fr", "ru":
	default:
		s.cfg.Settings.Language = "system"
	}
	if s.cfg.Settings.ThemeMode == "" {
		s.cfg.Settings.ThemeMode = def.Settings.ThemeMode
	}
	if s.cfg.Settings.PrimaryColor == "" {
		s.cfg.Settings.PrimaryColor = def.Settings.PrimaryColor
	}
	if s.cfg.Settings.WindowPlatform == "" {
		s.cfg.Settings.WindowPlatform = def.Settings.WindowPlatform
	}
	switch s.cfg.Settings.FlagFont {
	case "system", "twemoji", "noto", "openmoji":
	default:
		s.cfg.Settings.FlagFont = def.Settings.FlagFont
	}
	if s.cfg.Settings.CloseAction == "" {
		s.cfg.Settings.CloseAction = def.Settings.CloseAction
	}
	if s.cfg.Settings.TunName == "" {
		s.cfg.Settings.TunName = def.Settings.TunName
	}
	if s.cfg.Settings.TunMTU <= 0 {
		s.cfg.Settings.TunMTU = def.Settings.TunMTU
	}
	if s.cfg.Settings.LogRetention <= 0 {
		s.cfg.Settings.LogRetention = def.Settings.LogRetention
	}
	s.cfg.Settings.LatencyTestURLs = DefaultLatencyTestURLs()
	if strings.TrimSpace(s.cfg.Settings.LatencyTestURL) == "" {
		s.cfg.Settings.LatencyTestURL = s.cfg.Settings.LatencyTestURLs[0]
	}
	if s.cfg.Settings.LatencyTestTimeoutSec <= 0 {
		s.cfg.Settings.LatencyTestTimeoutSec = def.Settings.LatencyTestTimeoutSec
	}
}

func (s *Store) saveLocked() error {
	if s.db != nil {
		return s.db.SaveConfig(s.cfg)
	}
	dir := filepath.Dir(s.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create config dir %s: %w", dir, err)
	}
	data, err := json.MarshalIndent(s.cfg, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal config: %w", err)
	}

	tmpPath := s.path + ".tmp"
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return fmt.Errorf("open temp config: %w", err)
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("write temp config: %w", err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("sync temp config: %w", err)
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("close temp config: %w", err)
	}
	if err := os.Rename(tmpPath, s.path); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("rename temp config: %w", err)
	}
	return nil
}

func cloneConfig(src model.Config) (model.Config, error) {
	data, err := json.Marshal(src)
	if err != nil {
		return model.Config{}, err
	}
	var dst model.Config
	if err := json.Unmarshal(data, &dst); err != nil {
		return model.Config{}, err
	}
	return dst, nil
}
