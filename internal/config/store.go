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
			{
				ID:        "rule-catchall",
				Name:      model.DefaultRuleName,
				Processes: []string{},
				Dests:     []string{"*"},
				Target:    "DIRECT",
				Enabled:   true,
				Hits:      0,
				Note:      "未命中规则默认直连",
			},
		},
		DNS: model.DNSConfig{
			Mode:           "fake-ip",
			FakeIPCidr:     "198.18.0.1/16",
			FakeIPPoolSize: 65535,
			DohProxyID:     "DIRECT",
			SelectedDohID:  "doh1",
			DohServers: []model.DohServer{
				{ID: "doh1", Name: "Google DNS", URL: "https://dns.google/dns-query"},
				{ID: "doh2", Name: "Cloudflare", URL: "https://cloudflare-dns.com/dns-query"},
				{ID: "doh3", Name: "AliDNS (阿里)", URL: "https://dns.alidns.com/dns-query"},
				{ID: "doh4", Name: "DNSPod (腾讯)", URL: "https://doh.pub/dns-query"},
			},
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
			LatencyTestURL: "http://cp.cloudflare.com/generate_204",
			LatencyTestURLs: []string{
				"http://cp.cloudflare.com/generate_204",
				"http://www.gstatic.com/generate_204",
				"http://www.google.com/generate_204",
				"http://connect.rom.miui.com/generate_204",
			},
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
	return cloneConfig(s.cfg)
}

// Update atomically applies mutator to the config and persists it to disk.
func (s *Store) Update(mutator func(cfg *model.Config) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	draft := cloneConfig(s.cfg)
	if err := mutator(&draft); err != nil {
		return err
	}
	s.cfg = draft
	s.normalizeLocked()
	return s.saveLocked()
}

// Save replaces the entire config and writes it atomically.
func (s *Store) Save(cfg model.Config) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cfg = cloneConfig(cfg)
	s.normalizeLocked()
	return s.saveLocked()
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
		catchAll = def.Rules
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
	if len(s.cfg.DNS.DohServers) == 0 {
		s.cfg.DNS.DohServers = def.DNS.DohServers
	}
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
	if len(s.cfg.Settings.LatencyTestURLs) == 0 {
		s.cfg.Settings.LatencyTestURLs = def.Settings.LatencyTestURLs
	}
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

func cloneConfig(src model.Config) model.Config {
	data, _ := json.Marshal(src)
	var dst model.Config
	_ = json.Unmarshal(data, &dst)
	return dst
}
