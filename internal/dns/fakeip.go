package dns

import (
	"fmt"
	"net/netip"
	"strings"
	"sync"

	"proxydeck/internal/model"
)

// FakeIPPool allocates fake IPv4 addresses from a configured CIDR and maintains bidirectional mappings.
type FakeIPPool struct {
	mu       sync.RWMutex
	prefix   netip.Prefix
	maxSize  int
	next     netip.Addr
	byDomain map[string]*fakeEntry
	byIP     map[netip.Addr]string
	order    []string // FIFO eviction order when pool fills up
}

type fakeEntry struct {
	domain string
	ip     netip.Addr
	hits   int64
}

// NewFakeIPPool initializes a Fake-IP pool over cidrStr (default 198.18.0.1/16).
func NewFakeIPPool(cidrStr string, maxSize int) (*FakeIPPool, error) {
	if cidrStr == "" {
		cidrStr = "198.18.0.1/16"
	}
	pfx, err := netip.ParsePrefix(cidrStr)
	if err != nil {
		return nil, fmt.Errorf("invalid fake-ip cidr %q: %w", cidrStr, err)
	}
	if !pfx.Addr().Is4() {
		return nil, fmt.Errorf("fake-ip pool requires IPv4 CIDR, got %q", cidrStr)
	}
	masked := pfx.Masked()
	if maxSize <= 0 {
		maxSize = 65535
	}
	// Reserve .0 (network), .1 (gateway/DNS), .2 if available start at .10 or .2
	start := masked.Addr().Next().Next()
	if !masked.Contains(start) {
		start = masked.Addr()
	}
	return &FakeIPPool{
		prefix:   masked,
		maxSize:  maxSize,
		next:     start,
		byDomain: make(map[string]*fakeEntry),
		byIP:     make(map[netip.Addr]string),
	}, nil
}

// Contains returns true if ip belongs to this Fake-IP CIDR.
func (p *FakeIPPool) Contains(ip netip.Addr) bool {
	p.mu.RLock()
	defer p.mu.RUnlock()
	return p.prefix.Contains(ip)
}

// Allocate returns an existing or newly assigned Fake-IP for domain.
func (p *FakeIPPool) Allocate(domain string) (netip.Addr, error) {
	dom := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(domain)), ".")
	if dom == "" {
		return netip.Addr{}, fmt.Errorf("empty domain")
	}

	p.mu.Lock()
	defer p.mu.Unlock()

	if entry, ok := p.byDomain[dom]; ok {
		entry.hits++
		return entry.ip, nil
	}

	if len(p.byDomain) >= p.maxSize && len(p.order) > 0 {
		oldest := p.order[0]
		p.order = p.order[1:]
		if oldEntry, ok := p.byDomain[oldest]; ok {
			delete(p.byIP, oldEntry.ip)
			delete(p.byDomain, oldest)
			p.next = oldEntry.ip
		}
	}

	candidate := p.next
	var assigned netip.Addr
	for i := 0; i < p.maxSize+16; i++ {
		if !p.prefix.Contains(candidate) {
			candidate = p.prefix.Addr().Next().Next()
		}
		if _, used := p.byIP[candidate]; !used {
			assigned = candidate
			p.next = candidate.Next()
			break
		}
		candidate = candidate.Next()
	}
	if !assigned.IsValid() {
		return netip.Addr{}, fmt.Errorf("fake-ip pool exhausted")
	}

	p.byDomain[dom] = &fakeEntry{domain: dom, ip: assigned, hits: 1}
	p.byIP[assigned] = dom
	p.order = append(p.order, dom)
	return assigned, nil
}

// LookupDomain resolves a Fake-IP back to its original domain name.
func (p *FakeIPPool) LookupDomain(ip netip.Addr) (string, bool) {
	p.mu.RLock()
	defer p.mu.RUnlock()
	dom, ok := p.byIP[ip.Unmap()]
	return dom, ok
}

// LookupIP returns the assigned Fake-IP for a domain if present.
func (p *FakeIPPool) LookupIP(domain string) (netip.Addr, bool) {
	dom := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(domain)), ".")
	p.mu.RLock()
	defer p.mu.RUnlock()
	entry, ok := p.byDomain[dom]
	if !ok {
		return netip.Addr{}, false
	}
	return entry.ip, true
}

// Delete removes a domain mapping from the pool.
func (p *FakeIPPool) Delete(domain string) {
	dom := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(domain)), ".")
	p.mu.Lock()
	defer p.mu.Unlock()
	if entry, ok := p.byDomain[dom]; ok {
		delete(p.byIP, entry.ip)
		delete(p.byDomain, dom)
	}
}

// Clear drops all Fake-IP mappings.
func (p *FakeIPPool) Clear() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.byDomain = make(map[string]*fakeEntry)
	p.byIP = make(map[netip.Addr]string)
	p.order = nil
	p.next = p.prefix.Addr().Next().Next()
}

// Entries lists all active Fake-IP mappings formatted for the UI cache table.
func (p *FakeIPPool) Entries() []model.DNSCacheEntry {
	p.mu.RLock()
	defer p.mu.RUnlock()
	out := make([]model.DNSCacheEntry, 0, len(p.byDomain))
	for _, e := range p.byDomain {
		out = append(out, model.DNSCacheEntry{
			ID:         "fake:" + e.domain,
			Domain:     e.domain,
			RecordType: "A",
			IP:         e.ip.String(),
			FakeIP:     e.ip.String(),
			TTL:        60,
			MaxTTL:     60,
			Source:     "Fake-IP 映射表",
			Hits:       e.hits,
		})
	}
	return out
}
