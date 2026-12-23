//go:build darwin

package tun

import (
	"bufio"
	"os/exec"
	"strings"
	"sync"
)

// systemDNSBackup stores macOS network service DNS settings so Stop() always restores them.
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
					return ip + ":53"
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

func (b *systemDNSBackup) applyTUN(dnsServer string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.primary = b.discoverFirstDNS()

	out, err := exec.Command("networksetup", "-listallnetworkservices").Output()
	if err != nil {
		return err
	}
	b.services = make(map[string][]string)
	for _, raw := range strings.Split(string(out), "\n") {
		svc := strings.TrimSpace(raw)
		if svc == "" || strings.HasPrefix(svc, "*") || strings.HasPrefix(svc, "An asterisk") {
			continue
		}
		curOut, err := exec.Command("networksetup", "-getdnsservers", svc).Output()
		if err != nil {
			continue
		}
		curStr := strings.TrimSpace(string(curOut))
		var prev []string
		if !strings.Contains(curStr, "aren't any DNS Servers") {
			for _, line := range strings.Split(curStr, "\n") {
				if ip := strings.TrimSpace(line); ip != "" {
					prev = append(prev, ip)
				}
			}
		}
		b.services[svc] = prev
		_ = exec.Command("networksetup", "-setdnsservers", svc, dnsServer).Run()
	}
	return nil
}

func (b *systemDNSBackup) restore() {
	b.mu.Lock()
	defer b.mu.Unlock()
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
}
