//go:build darwin

package tun

import (
	"bufio"
	"context"
	"encoding/json"
	"net"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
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

// discoverInterfaceDNS queries DHCP DNS servers for ifaceName via ipconfig.
// Unlike scutil --dns, this still returns the real physical DNS server while TUN
// has overridden system DNS to the Fake-IP hijacker (198.18.x.x).
func discoverInterfaceDNS(ctx context.Context, ifaceName string) string {
	ifaceName = strings.TrimSpace(ifaceName)
	if ifaceName == "" {
		return ""
	}
	qctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(qctx, "ipconfig", "getoption", ifaceName, "domain_name_server").Output()
	if err != nil {
		return ""
	}
	return parseDNSServerList(string(out))
}

// parseDNSServerList extracts the first usable DNS server IP (preferring IPv4,
// skipping Fake-IP 198.18.x.x addresses) as host:53.
func parseDNSServerList(raw string) string {
	var firstV6 string
	for _, field := range strings.FieldsFunc(raw, func(r rune) bool {
		return r == ' ' || r == '\t' || r == '\n' || r == '\r' || r == ',' || r == ';'
	}) {
		token := strings.TrimSpace(field)
		ip := net.ParseIP(token)
		if ip == nil {
			continue
		}
		if v4 := ip.To4(); v4 != nil {
			s := v4.String()
			if strings.HasPrefix(s, "198.18.") {
				continue
			}
			return net.JoinHostPort(s, "53")
		}
		if firstV6 == "" {
			firstV6 = net.JoinHostPort(ip.String(), "53")
		}
	}
	return firstV6
}

// parseServicesForDevice parses `networksetup -listnetworkserviceorder` output
// and returns enabled network service names bound to ifaceName, in priority order.
func parseServicesForDevice(raw, ifaceName string) []string {
	ifaceName = strings.TrimSpace(ifaceName)
	if ifaceName == "" {
		return nil
	}
	var (
		services       []string
		currentService string
		currentEnabled bool
	)
	sc := bufio.NewScanner(strings.NewReader(raw))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			currentService = ""
			currentEnabled = false
			continue
		}
		if strings.HasPrefix(line, "(") {
			if strings.HasPrefix(line, "(*)") {
				currentService = ""
				currentEnabled = false
				continue
			}
			if strings.Contains(line, "Device:") {
				if currentEnabled && currentService != "" {
					idx := strings.Index(line, "Device:")
					dev := strings.TrimSpace(line[idx+len("Device:"):])
					dev = strings.TrimRight(dev, ")")
					dev = strings.TrimSpace(dev)
					if dev == ifaceName {
						services = append(services, currentService)
					}
				}
				continue
			}
			if closeIdx := strings.Index(line, ")"); closeIdx > 1 {
				numPart := strings.TrimSpace(line[1:closeIdx])
				allDigits := len(numPart) > 0
				for _, r := range numPart {
					if r < '0' || r > '9' {
						allDigits = false
						break
					}
				}
				if allDigits {
					currentService = strings.TrimSpace(line[closeIdx+1:])
					currentEnabled = currentService != ""
				}
			}
		}
	}
	return services
}

// backupDNSForInterface returns the original manually configured/static DNS
// server backed up for the macOS network service(s) owning ifaceName, if any.
func (b *systemDNSBackup) backupDNSForInterface(ctx context.Context, ifaceName string) string {
	ifaceName = strings.TrimSpace(ifaceName)
	if ifaceName == "" {
		return ""
	}
	qctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	out, err := exec.CommandContext(qctx, "networksetup", "-listnetworkserviceorder").Output()
	if err != nil {
		return ""
	}
	svcs := parseServicesForDevice(string(out), ifaceName)
	if len(svcs) == 0 {
		return ""
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.loadFromDiskLocked()
	for _, svc := range svcs {
		if prev := b.services[svc]; len(prev) > 0 {
			if server := parseDNSServerList(strings.Join(prev, " ")); server != "" {
				return server
			}
		}
	}
	return ""
}

// refreshPrimary re-discovers and caches the active physical interface's DNS server.
// Priority: backed-up manual/static DNS for the service -> DHCP DNS via ipconfig -> scutil/fallback.
func (b *systemDNSBackup) refreshPrimary(ctx context.Context, ifaceName string) string {
	server := b.backupDNSForInterface(ctx, ifaceName)
	if server == "" {
		server = discoverInterfaceDNS(ctx, ifaceName)
	}
	if server == "" {
		server = b.discoverFirstDNS()
	}
	b.mu.Lock()
	b.primary = server
	b.mu.Unlock()
	return server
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

// parseNetworksetupDNS parses `networksetup -getdnsservers <svc>` output.
// It returns the list of valid non-Fake-IP DNS server IPs and whether the output
// contained any 198.18.x.x (TUN) address.
func parseNetworksetupDNS(curStr, dnsServer string) (ips []string, hasTunDNS bool) {
	if strings.Contains(curStr, "aren't any DNS Servers") {
		return nil, false
	}
	for _, line := range strings.Split(curStr, "\n") {
		ip := strings.TrimSpace(line)
		if ip == "" {
			continue
		}
		if ip == dnsServer || strings.HasPrefix(ip, "198.18.") {
			hasTunDNS = true
			continue
		}
		if net.ParseIP(ip) != nil {
			ips = append(ips, ip)
		}
	}
	return ips, hasTunDNS
}

func (b *systemDNSBackup) applyTUN(dnsServer string) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.primary == "" || strings.HasPrefix(b.primary, "198.18.") {
		b.primary = b.discoverFirstDNS()
	}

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
	backupChanged := !hasExistingDiskBackup
	for _, raw := range strings.Split(string(out), "\n") {
		svc := strings.TrimSpace(raw)
		if svc == "" || strings.HasPrefix(svc, "*") || strings.HasPrefix(svc, "An asterisk") {
			continue
		}
		if _, exists := b.services[svc]; !exists {
			curOut, err := exec.Command("networksetup", "-getdnsservers", svc).Output()
			if err == nil {
				prev, hasTun := parseNetworksetupDNS(strings.TrimSpace(string(curOut)), dnsServer)
				if !hasTun || len(prev) > 0 {
					b.services[svc] = prev
					backupChanged = true
				}
			}
		}
		_ = exec.Command("networksetup", "-setdnsservers", svc, dnsServer).Run()
	}
	if backupChanged {
		b.saveToDiskLocked()
	}
	return nil
}

// ensureTUN re-applies dnsServer to any enabled macOS network service whose DNS
// drifted or was newly added after a network change, preserving original backups.
func (b *systemDNSBackup) ensureTUN(ctx context.Context, dnsServer string) {
	if dnsServer == "" || ctx.Err() != nil {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.loadFromDiskLocked()
	listCtx, cancelList := context.WithTimeout(ctx, 3*time.Second)
	out, err := exec.CommandContext(listCtx, "networksetup", "-listallnetworkservices").Output()
	cancelList()
	if err != nil {
		return
	}
	backupChanged := false
	for _, raw := range strings.Split(string(out), "\n") {
		if ctx.Err() != nil {
			break
		}
		svc := strings.TrimSpace(raw)
		if svc == "" || strings.HasPrefix(svc, "*") || strings.HasPrefix(svc, "An asterisk") {
			continue
		}
		getCtx, cancelGet := context.WithTimeout(ctx, 2*time.Second)
		curOut, err := exec.CommandContext(getCtx, "networksetup", "-getdnsservers", svc).Output()
		cancelGet()
		if err != nil {
			continue
		}
		curStr := strings.TrimSpace(string(curOut))
		if curStr == dnsServer {
			continue
		}
		// If the user/OS changed this service's DNS to a real non-TUN value (e.g.
		// switched from DHCP to static IP with manual DNS, or plugged in a new adapter),
		// update the saved backup so both refreshPrimary() and restore() preserve it.
		prev, hasTun := parseNetworksetupDNS(curStr, dnsServer)
		if _, exists := b.services[svc]; !exists || !hasTun {
			b.services[svc] = prev
			backupChanged = true
		}
		setCtx, cancelSet := context.WithTimeout(ctx, 2*time.Second)
		_ = exec.CommandContext(setCtx, "networksetup", "-setdnsservers", svc, dnsServer).Run()
		cancelSet()
	}
	if backupChanged {
		b.saveToDiskLocked()
	}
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
	b.primary = ""
	_ = os.Remove(sysDNSBackupFile)
}
