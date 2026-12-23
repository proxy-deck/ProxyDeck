//go:build windows

package tun

import (
	"sync"
)

type systemDNSBackup struct {
	mu      sync.Mutex
	primary string
}

func newSystemDNSBackup() *systemDNSBackup {
	return &systemDNSBackup{primary: "223.5.5.5:53"}
}

func (b *systemDNSBackup) discoverFirstDNS() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.primary == "" {
		return "223.5.5.5:53"
	}
	return b.primary
}

func (b *systemDNSBackup) systemServer() string {
	b.mu.Lock()
	primary := b.primary
	b.mu.Unlock()
	if primary != "" {
		return primary
	}
	return "223.5.5.5:53"
}

// On Windows, sing-tun manages Wintun interface DNS automatically when AutoRoute is enabled.
func (b *systemDNSBackup) applyTUN(_ string) error {
	return nil
}

func (b *systemDNSBackup) restore() {}
