package main

import (
	"context"
	"embed"
	"log/slog"
	"os"
	"os/signal"
	"runtime"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"proxydeck/internal/config"
	"proxydeck/internal/daemon"
	"proxydeck/internal/dns"
	"proxydeck/internal/logger"
	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/router"
	"proxydeck/internal/service"
	"proxydeck/internal/storage"
	"proxydeck/internal/subscription"
	"proxydeck/internal/sys"
	"proxydeck/internal/tracker"
	"proxydeck/internal/tun"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed build/appicon.png
var appIcon []byte

//go:embed build/tray_icon.png
var trayIcon []byte

//go:embed build/tray_template.png
var trayTemplateIcon []byte

func main() {
	closeLog := logger.Init(logger.Options{Component: "app"})
	defer closeLog()

	slog.Info("ProxyDeck starting")

	var (
		mainWin       *application.WebviewWindow
		db            *storage.DB
		registry      *proxy.Registry
		subMgr        *subscription.Manager
		proxySvc      *service.ProxyService
		appSvc        *service.AppService
		backupSvc     *service.BackupService
		trk           *tracker.Tracker
		taskbarWidget *sys.TaskbarWidget
	)

	// Acquire single-instance lock before opening SQLite, starting background
	// tasks, or auto-starting TUN. On a duplicate launch, Wails notifies the
	// running instance to focus its window and exits this process immediately.
	app := application.New(application.Options{
		Name:        "ProxyDeck",
		Description: "Cross-platform transparent proxy desktop client",
		Icon:        appIcon,
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			// 默认以 Accessory 启动（避免“启动时最小化”闪烁 Dock 图标）；
			// 主窗口显示时切回 Regular 在 Dock 显示，关闭到菜单栏时切回 Accessory 隐藏。
			ActivationPolicy: application.ActivationPolicyAccessory,
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: "com.proxydeck.app",
			OnSecondInstanceLaunch: func(_ application.SecondInstanceData) {
				if mainWin != nil {
					sys.SetDockIconVisible(true)
					mainWin.Show()
					mainWin.Focus()
				}
			},
		},
		OnShutdown: func() {
			slog.Info("ProxyDeck shutting down")
			if taskbarWidget != nil {
				taskbarWidget.Stop()
			}
			if trk != nil {
				trk.Stop()
			}
			if backupSvc != nil {
				backupSvc.Stop()
			}
			if subMgr != nil {
				subMgr.Stop()
			}
			if proxySvc != nil {
				proxySvc.StopGraphProber()
			}
			if appSvc != nil {
				appSvc.StopTUNOnExit()
			}
			if registry != nil {
				_ = registry.Close()
			}
			if db != nil {
				_ = db.Close()
			}
		},
	})

	var err error
	db, err = storage.Open("")
	if err != nil {
		slog.Error("init sqlite db failed", "error", err)
		os.Exit(1)
	}
	slog.Info("sqlite database opened", "path", db.Path())
	store, err := config.NewStoreWithDB(db)
	if err != nil {
		slog.Error("init config store failed", "error", err)
		os.Exit(1)
	}
	cfg := store.Get()

	hooks := proxy.NewOutboundHooks()
	registry = proxy.NewRegistry(hooks)
	if err := registry.Rebuild(cfg.Proxies, cfg.ProxyGraphs, cfg.Subscriptions); err != nil {
		slog.Warn("initial proxy registry rebuild warning", "error", err)
	}

	subMgr = subscription.NewManagerWithDialer(hooks.DialContext)
	proxySvc = service.NewProxyService(store, registry, subMgr)

	mihomoHome := ""
	if base, err := os.UserConfigDir(); err == nil && base != "" {
		mihomoHome = base + "/ProxyDeck/mihomo"
	}
	ruleEng := router.NewEngine(cfg.Rules, proxySvc.ResolveTargetLabel)
	ruleEng.SetLatencyResolver(registry.LatencyOf)
	ruleEng.SetSubscriptionPolicies(cfg.Subscriptions, cfg.Proxies, mihomoHome)
	dnsEng, err := dns.NewEngine(cfg.DNS, cfg.StaticDNS, cfg.ExcludedDomains, cfg.Settings.LogRetention, registry)
	if err != nil {
		slog.Error("init dns engine failed", "error", err)
		os.Exit(1)
	}
	dnsEng.SetDB(db)
	trk = tracker.NewTracker(cfg.Settings.LogRetention)
	trk.SetDB(db)
	tunEng := tun.NewEngine(registry, ruleEng, dnsEng, trk, proxySvc.ResolveTargetLabel)
	helperClient := daemon.NewClient("")
	proxySvc.SetHelper(helperClient)

	appSvc = service.NewAppService(store, tunEng, dnsEng, trk, helperClient)
	ruleSvc := service.NewRuleService(store, ruleEng)
	ruleSvc.SetDialer(hooks.DialContext)
	connSvc := service.NewConnectionService(trk, helperClient)
	dnsSvc := service.NewDNSService(store, dnsEng, helperClient)
	backupSvc = service.NewBackupService(store, db)

	app.RegisterService(application.NewService(appSvc))
	app.RegisterService(application.NewService(proxySvc))
	app.RegisterService(application.NewService(ruleSvc))
	app.RegisterService(application.NewService(connSvc))
	app.RegisterService(application.NewService(dnsSvc))
	app.RegisterService(application.NewService(backupSvc))

	backupSvc.SetOnRestore(func(restored model.Config) {
		if err := registry.Rebuild(restored.Proxies, restored.ProxyGraphs, restored.Subscriptions); err != nil {
			slog.Warn("rebuild proxy registry after restore warning", "error", err)
		}
		ruleEng.SetRules(restored.Rules)
		ruleEng.SetSubscriptionPolicies(restored.Subscriptions, restored.Proxies, mihomoHome)
		if err := dnsEng.UpdateConfig(restored.DNS); err != nil {
			slog.Warn("update dns config after restore warning", "error", err)
		}
		dnsEng.SetStaticRules(restored.StaticDNS)
		dnsEng.SetExcluded(restored.ExcludedDomains)
		dnsEng.SetLogRetention(restored.Settings.LogRetention)
		trk.SetLogRetention(restored.Settings.LogRetention)
		if taskbarWidget != nil {
			taskbarWidget.SetPrimaryColor(restored.Settings.PrimaryColor)
			taskbarWidget.SetVisible(restored.Settings.ShowTaskbarSpeed)
		}
		appSvc.SyncHelperConfig()
	})

	proxySvc.SetSyncHelper(appSvc.SyncHelperConfig)
	proxySvc.SetOnChange(func() {
		latest := store.Get()
		ruleEng.SetSubscriptionPolicies(latest.Subscriptions, latest.Proxies, mihomoHome)
		appSvc.SyncHelperConfig()
		backupSvc.TriggerAutoSync()
	})
	ruleSvc.SetOnChange(func() {
		appSvc.SyncHelperConfig()
		backupSvc.TriggerAutoSync()
	})
	dnsSvc.SetOnChange(func() {
		appSvc.SyncHelperConfig()
		backupSvc.TriggerAutoSync()
	})

	// Start background subscription auto-sync and proxy group health probing.
	subMgr.StartAutoSync(proxySvc.ListSubscriptions, func(id string) {
		_, _ = proxySvc.SyncSubscription(id)
	})
	proxySvc.StartGraphProber()

	// Auto-start TUN without root when the helper daemon is running (or when elevated directly).
	if cfg.Settings.AutoStartTun && (helperClient.IsRunning() || sys.IsElevated()) {
		slog.Info("auto-starting TUN")
		if _, err := appSvc.ToggleTUN(true); err != nil {
			slog.Error("auto-start TUN failed", "error", err)
		}
	}

	startDark := cfg.Settings.ThemeMode == "dark" || (cfg.Settings.ThemeMode == "system" && app.Env.IsDarkMode())
	winBg := application.NewRGB(250, 250, 250) // #fafafa (--bg-layout light)
	macAppearance := application.NSAppearanceNameAqua
	if startDark {
		winBg = application.NewRGB(9, 9, 11) // #09090b (--bg-layout dark)
		macAppearance = application.NSAppearanceNameDarkAqua
	}
	if cfg.Settings.ThemeMode == "system" {
		macAppearance = application.DefaultAppearance
	}

	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "ProxyDeck",
		Width:            1280,
		Height:           860,
		MinWidth:         960,
		MinHeight:        680,
		Frameless:        runtime.GOOS != "darwin",
		Hidden:           cfg.Settings.StartMinimized,
		BackgroundColour: winBg,
		DevToolsEnabled:  true,
		URL:              "/",
		KeyBindings: map[string]func(window application.Window){
			"F12": func(window application.Window) {
				window.OpenDevTools()
			},
		},
		Mac: application.MacWindow{
			Appearance: macAppearance,
			TitleBar: application.MacTitleBar{
				AppearsTransparent:   true,
				Hide:                 false,
				HideTitle:            true,
				FullSizeContent:      true,
				UseToolbar:           true,
				HideToolbarSeparator: true,
				ToolbarStyle:         application.MacToolbarStyleUnifiedCompact,
			},
			Backdrop: application.MacBackdropNormal,
		},
	})
	mainWin = win

	proxySvc.SetEventEmitter(func(name string, data any) {
		app.Event.Emit(name, data)
	})
	ruleSvc.SetEventEmitter(func(name string, data any) {
		app.Event.Emit(name, data)
	})
	backupSvc.SetEventEmitter(func(name string, data any) {
		app.Event.Emit(name, data)
	})
	appSvc.AttachWails(app, win)

	// Track whether the main window is visible so we skip full telemetry JSON/IPC pushes while hidden in tray.
	var mainWinVisible atomic.Bool
	mainWinVisible.Store(!cfg.Settings.StartMinimized)

	// Intercept window close according to settings.CloseAction.
	showMainWindow := func() {
		mainWinVisible.Store(true)
		sys.SetDockIconVisible(true)
		win.Show()
		win.Focus()
	}
	if !cfg.Settings.StartMinimized {
		app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(_ *application.ApplicationEvent) {
			sys.SetDockIconVisible(true)
		})
	}
	win.OnWindowEvent(events.Common.WindowShow, func(_ *application.WindowEvent) {
		mainWinVisible.Store(true)
		sys.SetDockIconVisible(true)
	})
	win.OnWindowEvent(events.Common.WindowHide, func(_ *application.WindowEvent) {
		mainWinVisible.Store(false)
		sys.SetDockIconVisible(false)
	})
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if store.Get().Settings.CloseAction == "tray" {
			e.Cancel()
			mainWinVisible.Store(false)
			win.Hide()
			sys.SetDockIconVisible(false)
			return
		}
		e.Cancel()
		appSvc.Quit()
	})
	win.OnWindowEvent(events.Common.WindowFullscreen, func(_ *application.WindowEvent) {
		app.Event.Emit("window:fullscreen", true)
	})
	win.OnWindowEvent(events.Common.WindowUnFullscreen, func(_ *application.WindowEvent) {
		app.Event.Emit("window:fullscreen", false)
	})

	toggleSpeed := func() {
		next := !taskbarWidget.IsVisible()
		taskbarWidget.SetVisible(next)
		_ = store.Update(func(c *model.Config) error {
			c.Settings.ShowTaskbarSpeed = next
			return nil
		})
	}

	// Taskbar / menu bar traffic speed indicator.
	// On macOS, icon and speed are merged into a single unified NSStatusItem so
	// macOS can never split or interleave them with other menu bar apps.
	taskbarWidget = sys.NewTaskbarWidget(showMainWindow)
	taskbarWidget.SetPrimaryColor(cfg.Settings.PrimaryColor)
	taskbarWidget.SetVisible(cfg.Settings.ShowTaskbarSpeed)
	if runtime.GOOS == "darwin" {
		taskbarWidget.SetBaseIcon(trayTemplateIcon)
		taskbarWidget.SetMenuItems([]sys.TrayMenuItem{
			{Label: "显示主窗口", OnClick: showMainWindow},
			{Label: "开启 / 停止 TUN", OnClick: func() { _, _ = appSvc.ToggleTUN(!tunEng.IsRunning()) }},
			{Label: "显示 / 隐藏菜单栏网速", OnClick: toggleSpeed},
			{Separator: true},
			{Label: "退出 ProxyDeck", OnClick: func() { appSvc.Quit() }},
		})
	}
	taskbarWidget.Start()
	appSvc.SetTaskbarWidget(taskbarWidget)

	// System tray menu (non-macOS; macOS uses the unified NSStatusItem above).
	if runtime.GOOS != "darwin" {
		tray := app.SystemTray.New()
		tray.SetIcon(trayIcon)
		tray.SetLabel("ProxyDeck")
		menu := app.NewMenu()
		menu.Add("显示主窗口").OnClick(func(_ *application.Context) {
			showMainWindow()
		})
		menu.Add("开启 / 停止 TUN").OnClick(func(_ *application.Context) {
			_, _ = appSvc.ToggleTUN(!tunEng.IsRunning())
		})
		menu.Add("显示 / 隐藏任务栏网速").OnClick(func(_ *application.Context) {
			toggleSpeed()
		})
		menu.AddSeparator()
		menu.Add("退出 ProxyDeck").OnClick(func(_ *application.Context) {
			appSvc.Quit()
		})
		tray.SetMenu(menu)
		tray.OnClick(showMainWindow)
	}

	// Emit telemetry snapshots to frontend every 1s while visible (preferring helper daemon when running).
	trk.Start(tunEng.IsRunning, ruleEng.HitsSnapshot, func(snap model.TelemetrySnapshot) {
		visible := mainWinVisible.Load()
		if helperClient.IsRunning() {
			ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
			if hSnap, err := helperClient.GetTelemetry(ctx); err == nil {
				cancel()
				taskbarWidget.Update(hSnap.UpRate, hSnap.DownRate)
				if visible {
					app.Event.Emit("telemetry:snapshot", hSnap)
				}
				return
			}
			cancel()
		}
		taskbarWidget.Update(snap.UpRate, snap.DownRate)
		if visible {
			app.Event.Emit("telemetry:snapshot", snap)
		}
	})

	// Guarantee route & DNS cleanup on OS termination signals.
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigCh
		taskbarWidget.Stop()
		trk.Stop()
		subMgr.Stop()
		proxySvc.StopGraphProber()
		_ = tunEng.Stop()
		app.Quit()
	}()

	if err := app.Run(); err != nil {
		_ = tunEng.Stop()
		slog.Error("application exited with error", "error", err)
		os.Exit(1)
	}
}
