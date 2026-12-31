//go:build !darwin && !windows

package tun

import "context"

type systemDNSBackup struct{}

func newSystemDNSBackup() *systemDNSBackup                         { return &systemDNSBackup{} }
func (b *systemDNSBackup) discoverFirstDNS() string                { return "223.5.5.5:53" }
func (b *systemDNSBackup) systemServer() string                    { return "223.5.5.5:53" }
func (b *systemDNSBackup) applyTUN(_ string) error                 { return nil }
func (b *systemDNSBackup) refreshPrimary(_ context.Context, _ string) string { return "223.5.5.5:53" }
func (b *systemDNSBackup) ensureTUN(_ context.Context, _ string)   {}
func (b *systemDNSBackup) restore()                                {}
