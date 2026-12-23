package main

import (
	"flag"
	"log"
	"os"
	"os/signal"
	"syscall"

	"proxydeck/internal/daemon"
)

func main() {
	socketPath := flag.String("socket", daemon.DefaultSocketPath(), "Unix domain socket path for IPC")
	flag.Parse()

	srv, err := daemon.NewServer(*socketPath)
	if err != nil {
		log.Fatalf("init helper server: %v", err)
	}
	if err := srv.Start(); err != nil {
		log.Fatalf("start helper server: %v", err)
	}
	log.Printf("proxydeck-helper %s listening on %s (uid=%d)", daemon.HelperVersion, *socketPath, os.Geteuid())

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	<-sigCh

	log.Println("proxydeck-helper shutting down, restoring network state...")
	_ = srv.Stop()
}
