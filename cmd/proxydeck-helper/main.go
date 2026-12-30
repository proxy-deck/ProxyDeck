package main

import (
	"flag"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"proxydeck/internal/daemon"
	"proxydeck/internal/logger"
)

func main() {
	socketPath := flag.String("socket", daemon.DefaultSocketPath(), "Unix domain socket path for IPC")
	logFile := flag.String("log-file", "", "Path to helper rotating log file")
	flag.Parse()

	resolvedLog := *logFile
	if resolvedLog == "" {
		resolvedLog = filepath.Join(filepath.Dir(*socketPath), "logs", "proxydeck-helper.log")
	}
	closeLog := logger.Init(logger.Options{
		Component:     "helper",
		FilePath:      resolvedLog,
		DisableStderr: true,
	})
	defer closeLog()

	srv, err := daemon.NewServer(*socketPath)
	if err != nil {
		slog.Error("init helper server failed", "socket", *socketPath, "error", err)
		os.Exit(1)
	}
	if err := srv.Start(); err != nil {
		slog.Error("start helper server failed", "socket", *socketPath, "error", err)
		os.Exit(1)
	}
	slog.Info("proxydeck-helper started", "version", daemon.HelperVersion, "socket", *socketPath, "euid", os.Geteuid())

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	sig := <-sigCh

	slog.Info("proxydeck-helper shutting down, restoring network state", "signal", sig.String())
	if err := srv.Stop(); err != nil {
		slog.Error("helper stop returned error", "error", err)
	}
}
