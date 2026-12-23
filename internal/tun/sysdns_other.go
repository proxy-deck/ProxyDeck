//go:build !darwin && !windows

package tun

type systemDNSBackup struct{}

func newSystemDNSBackup() *systemDNSBackup          { return &systemDNSBackup{} }
func (b *systemDNSBackup) discoverFirstDNS() string { return "223.5.5.5:53" }
func (b *systemDNSBackup) systemServer() string     { return "223.5.5.5:53" }
func (b *systemDNSBackup) applyTUN(_ string) error  { return nil }
func (b *systemDNSBackup) restore()                 {}
