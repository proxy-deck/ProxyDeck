//go:build darwin

package tun

import (
	"bufio"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"strings"
	"sync"
)

const sysDNSBackupFile = "/var/run/proxydeck-sysdns-backup.json"

// systemDNSBackup stores macOS network service DNS settings so Stop() always restores them.
// It also persists the backup to disk so DNS can be recovered after a crash or SIGKILL.
type systemDNSBackup struct {
	mu       sync.Mutex
	services map[string][]string // service name -> previous DNS servers (empty = DHCP/empty)
	primary  string
}

func newSystemDNSBackup() *systemDNSBackup {
	return &systemDNSBackup{services: make(map[string][]string)}
}

func (b *systemDNSBackup) discoverFirstDNS() string {
	out, err := exec.Command("scutil", "--dns").Output()
	if err == nil {
		sc := bufio.NewScanner(strings.NewReader(string(out)))
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if strings.HasPrefix(line, "nameserver[0] :") {
				ip := strings.TrimSpace(strings.TrimPrefix(line, "nameserver[0] :"))
				if ip != "" && !strings.HasPrefix(ip, "198.18.") {
					return net.JoinHostPort(ip, "53")
				}
			}
		}
	}
	return "223.5.5.5:53"
}

// systemServer returns the physical DNS server captured before TUN changed system DNS.
func (b *systemDNSBackup) systemServer() string {
	b.mu.Lock()
	primary := b.primary
	b.mu.Unlock()
	if primary != "" && !strings.HasPrefix(primary, "198.18.") {
		return primary
	}
	return b.discoverFirstDNS()
}

func (b *systemDNSBackup) loadFromDiskLocked() {
	if len(b.services) > 0 {
		return
	}
	data, err := os.ReadFile(sysDNSBackupFile)
	if err != nil {
		return
	}
	var saved map[string][]string
	if err := json.Unmarshal(data, &saved); err == nil && len(saved) > 0 {
		b.services = saved
	}
}

func (b *systemDNSBackup) saveToDiskLocked() {
	if len(b.services) == 0 {
		return
	}
	data, err := json.Marshal(b.services)
	if err != nil {
		return
	}
	_ = os.WriteFile(sysDNSBackupFile, data, 0o600)
}

func (b *systemDNSBackup) applyTUN(dnsServer string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.primary = b.discoverFirstDNS()

	// If a backup file already exists from a previous crash, preserve it instead
	// of overwriting it with stale TUN DNS servers (e.g. 198.18.0.2).
	hasExistingDiskBackup := false
	if _, err := os.Stat(sysDNSBackupFile); err == nil {
		b.loadFromDiskLocked()
		hasExistingDiskBackup = len(b.services) > 0
	}

	out, err := exec.Command("networksetup", "-listallnetworkservices").Output()
	if err != nil {
		return err
	}
	if !hasExistingDiskBackup {
		b.services = make(map[string][]string)
	}
	for _, raw := range strings.Split(string(out), "\n") {
		svc := strings.TrimSpace(raw)
		if svc == "" || strings.HasPrefix(svc, "*") || strings.HasPrefix(svc, "An asterisk") {
			continue
		}
		if !hasExistingDiskBackup {
			curOut, err := exec.Command("networksetup", "-getdnsservers", svc).Output()
			if err == nil {
				curStr := strings.TrimSpace(string(curOut))
				var prev []string
				if !strings.Contains(curStr, "aren't any DNS Servers") {
					for _, line := range strings.Split(curStr, "\n") {
						ip := strings.TrimSpace(line)
						if ip == "" || ip == dnsServer || strings.HasPrefix(ip, "198.18.") {
							continue
						}
						if net.ParseIP(ip) != nil {
							prev = append(prev, ip)
						}
					}
				}
				b.services[svc] = prev
			}
		}
		_ = exec.Command("networksetup", "-setdnsservers", svc, dnsServer).Run()
	}
	if !hasExistingDiskBackup {
		b.saveToDiskLocked()
	}
	return nil
}

func (b *systemDNSBackup) restore() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.loadFromDiskLocked()
	for svc, prev := range b.services {
		args := []string{"-setdnsservers", svc}
		if len(prev) == 0 {
			args = append(args, "empty")
		} else {
			args = append(args, prev...)
		}
		_ = exec.Command("networksetup", args...).Run()
	}
	b.services = make(map[string][]string)
	_ = os.Remove(sysDNSBackupFile)
}
