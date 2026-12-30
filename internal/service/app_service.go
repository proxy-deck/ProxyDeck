package service

import (
	"context"
	"errors"
	"log/slog"
	"runtime"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"proxydeck/internal/config"
	"proxydeck/internal/daemon"
	"proxydeck/internal/dns"
	"proxydeck/internal/model"
	"proxydeck/internal/sys"
	"proxydeck/internal/tracker"
	"proxydeck/internal/tun"
)

const AppVersion = "0.5.0"

// AppService exposes runtime info, global settings, TUN control, and window management.
type AppService struct {
	mu               sync.Mutex
	store            *config.Store
	tun              *tun.Engine
	dns              *dns.Engine
	tracker          *tracker.Tracker
	helper           *daemon.Client
	app              *application.App
	window           *application.WebviewWindow
	taskbarWidget    *sys.TaskbarWidget
	onLanguageChange func(string)
	lastErr          string

	syncRulesMu      sync.Mutex
	syncRulesRunning bool
	syncRulesPending bool

	syncCfgMu      sync.Mutex
	syncCfgRunning bool
	syncCfgPending bool
}

func NewAppService(store *config.Store, tunEng *tun.Engine, dnsEng *dns.Engine, trk *tracker.Tracker, helper *daemon.Client) *AppService {
	return &AppService{
		store:   store,
		tun:     tunEng,
		dns:     dnsEng,
		tracker: trk,
		helper:  helper,
	}
}

// AttachWails connects the Wails v3 App and main window references after initialization.
func (s *AppService) AttachWails(app *application.App, win *application.WebviewWindow) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.app = app
	s.window = win
}

// SetTaskbarWidget attaches the Windows taskbar speed indicator so settings changes apply immediately.
func (s *AppService) SetTaskbarWidget(w *sys.TaskbarWidget) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.taskbarWidget = w
}

// SetOnLanguageChange registers a callback invoked after settings change the UI language.
func (s *AppService) SetOnLanguageChange(fn func(string)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.onLanguageChange = fn
}

func (s *AppService) GetRuntimeInfo() model.RuntimeInfo {
	s.mu.Lock()
	lastErr := s.lastErr
	s.mu.Unlock()

	helperRunning := false
	helperOutdated := false
	helperAuthError := ""
	tunRunning := s.tun != nil && s.tun.IsRunning()

	if s.helper != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
		if ping, err := s.helper.Ping(ctx); err == nil && ping.OK {
			helperRunning = true
			helperOutdated = ping.Version != daemon.HelperVersion
			helperAuthError = ping.AuthError
			tunRunning = ping.TunRunning
			if lastErr == "" {
				lastErr = ping.LastError
			}
		}
		cancel()
	}
	// A responding helper is necessarily installed; skip the slower install probe when running.
	helperInstalled := helperRunning || daemon.IsInstalled()
	if lastErr == "" && s.tun != nil {
		lastErr = s.tun.LastError()
	}
	return model.RuntimeInfo{
		OS:              runtime.GOOS,
		IsElevated:      sys.IsElevated(),
		HelperInstalled: helperInstalled,
		HelperRunning:   helperRunning,
		HelperOutdated:  helperOutdated,
		HelperAuthError: helperAuthError,
		TunRunning:      tunRunning,
		TunError:        lastErr,
		Version:         AppVersion,
	}
}

// CheckForUpdates checks GitHub Releases for a newer version of ProxyDeck.
func (s *AppService) CheckForUpdates() (model.UpdateCheckResult, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return checkLatestRelease(ctx, githubReleasesFeedURL, AppVersion)
}

// InstallHelper installs the privileged proxydeck-helper daemon (one-time admin prompt).
func (s *AppService) InstallHelper() (model.RuntimeInfo, error) {
	slog.Info("installing privileged helper daemon")
	if err := daemon.Install(""); err != nil {
		slog.Error("install helper daemon failed", "error", err)
		return s.GetRuntimeInfo(), err
	}
	s.mu.Lock()
	s.lastErr = ""
	s.mu.Unlock()
	// Wait briefly for LaunchDaemon / Task Scheduler to bring up the new helper and verify auth.
	// Windows Scheduled Tasks can take several seconds to spawn the helper after registration,
	// so poll until the matching helper accepts our token and client identity (or time out).
	if s.helper != nil {
		s.helper.CloseIdleConnections()
		deadline := time.Now().Add(15 * time.Second)
		for time.Now().Before(deadline) {
			ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
			ping, err := s.helper.Ping(ctx)
			cancel()
			if err == nil && ping.OK && ping.Version == daemon.HelperVersion && ping.AuthError == "" {
				break
			}
			time.Sleep(200 * time.Millisecond)
		}
	}
	info := s.GetRuntimeInfo()
	slog.Info("helper daemon install finished", "installed", info.HelperInstalled, "running", info.HelperRunning)
	return info, nil
}

// UninstallHelper stops TUN and removes the privileged proxydeck-helper daemon.
func (s *AppService) UninstallHelper() (model.RuntimeInfo, error) {
	slog.Info("uninstalling privileged helper daemon")
	if s.helper != nil && s.helper.IsRunning() {
		_, _ = s.helper.StopTUN(context.Background())
	}
	if err := daemon.Uninstall(); err != nil {
		slog.Error("uninstall helper daemon failed", "error", err)
		return s.GetRuntimeInfo(), err
	}
	s.mu.Lock()
	s.lastErr = ""
	s.mu.Unlock()
	// Wait briefly for the helper process / socket to shut down cleanly.
	if s.helper != nil {
		s.helper.CloseIdleConnections()
		for i := 0; i < 20; i++ {
			if !s.helper.IsRunning() {
				break
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	slog.Info("helper daemon uninstalled")
	return s.GetRuntimeInfo(), nil
}

// SyncHelperConfig pushes the current config snapshot to the running helper daemon.
func (s *AppService) SyncHelperConfig() {
	if s.helper == nil || !s.helper.IsRunning() {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	_ = s.helper.SyncConfig(ctx, s.store.Get())
}

// SyncHelperConfigAsync pushes the current config snapshot in the background,
// coalescing rapid updates so UI actions never stall on helper IPC.
func (s *AppService) SyncHelperConfigAsync() {
	if s.helper == nil || !s.helper.IsRunning() {
		return
	}
	s.syncCfgMu.Lock()
	if s.syncCfgRunning {
		s.syncCfgPending = true
		s.syncCfgMu.Unlock()
		return
	}
	s.syncCfgRunning = true
	s.syncCfgMu.Unlock()

	go func() {
		for {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			_ = s.helper.SyncConfig(ctx, s.store.Get())
			cancel()

			s.syncCfgMu.Lock()
			if s.syncCfgPending {
				s.syncCfgPending = false
				s.syncCfgMu.Unlock()
				continue
			}
			s.syncCfgRunning = false
			s.syncCfgMu.Unlock()
			return
		}
	}()
}

// SyncHelperRules asynchronously pushes only the routing rules to the helper daemon,
// coalescing rapid changes so rule toggles never block the UI.
// Falls back to SyncHelperConfig if an older helper lacks /v1/rules/sync.
func (s *AppService) SyncHelperRules() {
	if s.helper == nil || !s.helper.IsRunning() {
		return
	}
	s.syncRulesMu.Lock()
	if s.syncRulesRunning {
		s.syncRulesPending = true
		s.syncRulesMu.Unlock()
		return
	}
	s.syncRulesRunning = true
	s.syncRulesMu.Unlock()

	go func() {
		for {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			err := s.helper.SyncRules(ctx, s.store.Get().Rules)
			cancel()
			if err != nil {
				ctx2, cancel2 := context.WithTimeout(context.Background(), 3*time.Second)
				_ = s.helper.SyncConfig(ctx2, s.store.Get())
				cancel2()
			}

			s.syncRulesMu.Lock()
			if s.syncRulesPending {
				s.syncRulesPending = false
				s.syncRulesMu.Unlock()
				continue
			}
			s.syncRulesRunning = false
			s.syncRulesMu.Unlock()
			return
		}
	}()
}

func (s *AppService) GetSettings() model.AppSettings {
	return s.store.Get().Settings
}

func (s *AppService) SaveSettings(settings model.AppSettings) (model.AppSettings, error) {
	if settings.TunMTU <= 0 {
		settings.TunMTU = 9000
	}
	if settings.LogRetention <= 0 {
		settings.LogRetention = 10000
	}
	if settings.LogRetention > 10000 {
		settings.LogRetention = 10000
	}
	if settings.LatencyTestTimeoutSec <= 0 {
		settings.LatencyTestTimeoutSec = model.DefaultLatencyTestTimeoutSec
	}
	if settings.LatencyTestTimeoutSec > 60 {
		settings.LatencyTestTimeoutSec = 60
	}
	switch settings.Language {
	case "system", "zh-CN", "en", "ja", "ko", "fr", "ru":
	default:
		settings.Language = "system"
	}
	switch settings.FlagFont {
	case "system", "twemoji", "noto", "openmoji":
	default:
		settings.FlagFont = config.DefaultFlagFont()
	}
	prevSettings := s.store.Get().Settings
	prevAutoStart := prevSettings.AutoStart
	if prevAutoStart != settings.AutoStart {
		if err := sys.SetAutoStart(settings.AutoStart, ""); err != nil {
			slog.Error("autostart update failed", "enable", settings.AutoStart, "error", err)
			return s.store.Get().Settings, err
		}
	}
	if err := s.store.Update(func(cfg *model.Config) error {
		cfg.Settings = settings
		return nil
	}); err != nil {
		return settings, err
	}
	slog.Info("settings saved", "tun_name", settings.TunName, "tun_mtu", settings.TunMTU, "auto_start", settings.AutoStart, "auto_start_tun", settings.AutoStartTun, "log_retention", settings.LogRetention)
	s.dns.SetLogRetention(settings.LogRetention)
	s.tracker.SetLogRetention(settings.LogRetention)
	s.mu.Lock()
	tw := s.taskbarWidget
	onLang := s.onLanguageChange
	s.mu.Unlock()
	if tw != nil {
		tw.SetPrimaryColor(settings.PrimaryColor)
		tw.SetVisible(settings.ShowTaskbarSpeed)
	}
	if onLang != nil {
		onLang(settings.Language)
	}
	if prevSettings.LogRetention != settings.LogRetention || prevSettings.TunName != settings.TunName || prevSettings.TunMTU != settings.TunMTU {
		s.SyncHelperConfigAsync()
	}
	return settings, nil
}

func (s *AppService) ToggleTUN(enable bool) (model.RuntimeInfo, error) {
	slog.Info("toggle TUN requested", "enable", enable)
	// Prefer privileged helper daemon so the main GUI never needs root.
	if s.helper != nil && s.helper.IsRunning() {
		var err error
		if enable {
			_, err = s.helper.StartTUN(context.Background(), s.store.Get())
		} else {
			_, err = s.helper.StopTUN(context.Background())
		}
		s.mu.Lock()
		if err != nil {
			s.lastErr = err.Error()
			slog.Error("toggle TUN via helper failed", "enable", enable, "error", err)
		} else {
			s.lastErr = ""
			slog.Info("toggle TUN via helper succeeded", "enable", enable)
		}
		s.mu.Unlock()
		return s.GetRuntimeInfo(), err
	}

	if s.tun == nil {
		return s.GetRuntimeInfo(), errors.New("TUN engine unavailable")
	}
	if !enable {
		err := s.tun.Stop()
		s.mu.Lock()
		if err != nil {
			s.lastErr = err.Error()
		} else {
			s.lastErr = ""
		}
		s.mu.Unlock()
		return s.GetRuntimeInfo(), err
	}

	if !sys.IsElevated() {
		errMsg := "HELPER_REQUIRED: 尚未安装或启动特权后台服务（仅需授权一次，之后主程序免密运行）。"
		s.mu.Lock()
		s.lastErr = errMsg
		s.mu.Unlock()
		return s.GetRuntimeInfo(), errors.New(errMsg)
	}

	cfg := s.store.Get()
	err := s.tun.Start(context.Background(), cfg.Settings, cfg.DNS)
	s.mu.Lock()
	if err != nil {
		s.lastErr = err.Error()
	} else {
		s.lastErr = ""
	}
	s.mu.Unlock()
	if err != nil {
		return s.GetRuntimeInfo(), err
	}
	return s.GetRuntimeInfo(), nil
}

func (s *AppService) WindowMinimize() {
	s.mu.Lock()
	win := s.window
	s.mu.Unlock()
	if win != nil {
		win.Minimise()
	}
}

func (s *AppService) WindowToggleMaximize() {
	s.mu.Lock()
	win := s.window
	s.mu.Unlock()
	if win != nil {
		win.ToggleMaximise()
	}
}

// StopTUNOnExit stops TUN in the privileged helper daemon (if running) and the local engine.
func (s *AppService) StopTUNOnExit() {
	if s.helper != nil && s.helper.IsRunning() {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		if _, err := s.helper.StopTUN(ctx); err != nil {
			slog.Warn("stop helper TUN on exit failed", "error", err)
		}
		cancel()
	}
	if s.tun != nil {
		_ = s.tun.Stop()
	}
}

func (s *AppService) WindowClose() {
	s.mu.Lock()
	win := s.window
	app := s.app
	s.mu.Unlock()
	if s.store.Get().Settings.CloseAction == "quit" {
		s.StopTUNOnExit()
		if app != nil {
			app.Quit()
		}
		return
	}
	if win != nil {
		win.Hide()
		sys.SetDockIconVisible(false)
	}
}

func (s *AppService) Quit() {
	s.mu.Lock()
	app := s.app
	s.mu.Unlock()
	s.StopTUNOnExit()
	if app != nil {
		app.Quit()
	}
}
