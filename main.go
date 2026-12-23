package main

import (
	"context"
	"embed"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"proxydeck/internal/config"
	"proxydeck/internal/daemon"
	"proxydeck/internal/dns"
	"proxydeck/internal/model"
	"proxydeck/internal/proxy"
	"proxydeck/internal/router"
	"proxydeck/internal/service"
	"proxydeck/internal/subscription"
	"proxydeck/internal/sys"
	"proxydeck/internal/tracker"
	"proxydeck/internal/tun"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed build/appicon.png
var appIcon []byte

func main() {
	store, err := config.NewStore("")
	if err != nil {
		log.Fatalf("init config store: %v", err)
	}
	cfg := store.Get()

	hooks := proxy.NewOutboundHooks()
	registry := proxy.NewRegistry(hooks)
	_ = registry.Rebuild(cfg.Proxies, cfg.ProxyGroups, cfg.Subscriptions)

	subMgr := subscription.NewManagerWithDialer(hooks.DialContext)
	proxySvc := service.NewProxyService(store, registry, subMgr)

	ruleEng := router.NewEngine(cfg.Rules, proxySvc.ResolveTargetLabel)
	dnsEng, err := dns.NewEngine(cfg.DNS, cfg.StaticDNS, cfg.ExcludedDomains, cfg.Settings.LogRetention, registry)
	if err != nil {
		log.Fatalf("init dns engine: %v", err)
	}
	trk := tracker.NewTracker(cfg.Settings.LogRetention)
	tunEng := tun.NewEngine(registry, ruleEng, dnsEng, trk, proxySvc.ResolveTargetLabel)
	helperClient := daemon.NewClient("")
	proxySvc.SetHelper(helperClient)

	appSvc := service.NewAppService(store, tunEng, dnsEng, trk, helperClient)
	ruleSvc := service.NewRuleService(store, ruleEng)
	connSvc := service.NewConnectionService(trk, helperClient)
	dnsSvc := service.NewDNSService(store, dnsEng, helperClient)

	proxySvc.SetOnChange(appSvc.SyncHelperConfig)
	ruleSvc.SetOnChange(appSvc.SyncHelperConfig)
	dnsSvc.SetOnChange(appSvc.SyncHelperConfig)

	// Start background subscription auto-sync and proxy group health probing.
	subMgr.StartAutoSync(proxySvc.ListSubscriptions, func(id string) {
		_, _ = proxySvc.SyncSubscription(id)
	})
	proxySvc.StartGroupProber()

	// Auto-start TUN without root when the helper daemon is running (or when elevated directly).
	if cfg.Settings.AutoStartTun && (helperClient.IsRunning() || sys.IsElevated()) {
		if _, err := appSvc.ToggleTUN(true); err != nil {
			log.Printf("auto-start TUN failed: %v", err)
		}
	}

	app := application.New(application.Options{
		Name:        "ProxyDeck",
		Description: "Cross-platform transparent proxy desktop client",
		Icon:        appIcon,
		Services: []application.Service{
			application.NewService(appSvc),
			application.NewService(proxySvc),
			application.NewService(ruleSvc),
			application.NewService(connSvc),
			application.NewService(dnsSvc),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
		OnShutdown: func() {
			trk.Stop()
			subMgr.Stop()
			proxySvc.StopGroupProber()
			_ = tunEng.Stop()
			_ = registry.Close()
		},
	})

	win := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:           "ProxyDeck",
		Width:           1280,
		Height:          860,
		MinWidth:        960,
		MinHeight:       680,
		Frameless:       true,
		Hidden:          cfg.Settings.StartMinimized,
		DevToolsEnabled: true,
		URL:             "/",
		KeyBindings: map[string]func(window application.Window){
			"F12": func(window application.Window) {
				window.OpenDevTools()
			},
		},
		Mac: application.MacWindow{
			TitleBar:                application.MacTitleBarHiddenInset,
			InvisibleTitleBarHeight: 46,
			Backdrop:                application.MacBackdropNormal,
		},
	})

	win.OnWindowEvent(events.Common.WindowRuntimeReady, func(_ *application.WindowEvent) {
		win.OpenDevTools()
	})

	proxySvc.SetEventEmitter(func(name string, data any) {
		app.Event.Emit(name, data)
	})
	appSvc.AttachWails(app, win)

	// Intercept window close according to settings.CloseAction.
	win.RegisterHook(events.Common.WindowClosing, func(e *application.WindowEvent) {
		if store.Get().Settings.CloseAction == "tray" {
			e.Cancel()
			win.Hide()
			return
		}
		_ = tunEng.Stop()
	})

	// System tray menu.
	tray := app.SystemTray.New()
	tray.SetIcon(appIcon)
	tray.SetLabel("ProxyDeck")
	menu := app.NewMenu()
	menu.Add("显示主窗口").OnClick(func(_ *application.Context) {
		win.Show()
		win.Focus()
	})
	menu.Add("开启 / 停止 TUN").OnClick(func(_ *application.Context) {
		_, _ = appSvc.ToggleTUN(!tunEng.IsRunning())
	})
	menu.AddSeparator()
	menu.Add("退出 ProxyDeck").OnClick(func(_ *application.Context) {
		appSvc.Quit()
	})
	tray.SetMenu(menu)
	tray.OnClick(func() {
		win.Show()
		win.Focus()
	})

	// Emit telemetry snapshots to frontend every 1s (preferring helper daemon when running).
	trk.Start(tunEng.IsRunning, ruleEng.HitsSnapshot, func(snap model.TelemetrySnapshot) {
		if helperClient.IsRunning() {
			ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
			if hSnap, err := helperClient.GetTelemetry(ctx); err == nil {
				cancel()
				app.Event.Emit("telemetry:snapshot", hSnap)
				return
			}
			cancel()
		}
		app.Event.Emit("telemetry:snapshot", snap)
	})

	// Guarantee route & DNS cleanup on OS termination signals.
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigCh
		trk.Stop()
		subMgr.Stop()
		proxySvc.StopGroupProber()
		_ = tunEng.Stop()
		app.Quit()
	}()

	if err := app.Run(); err != nil {
		_ = tunEng.Stop()
		log.Fatal(err)
	}
}
