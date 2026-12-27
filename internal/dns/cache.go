package dns

import (
	"sort"
	"strings"
	"sync"
	"time"

	"proxydeck/internal/model"
)

type cacheEntry struct {
	domain     string
	recordType string
	ip         string
	fakeIP     string
	expiresAt  time.Time
	maxTTL     int
	source     string
	hits       int64
}

const defaultMaxCacheEntries = 4096

// Cache stores resolved DNS records with TTL expiration and manual editing support.
type Cache struct {
	mu         sync.RWMutex
	entries    map[string]*cacheEntry
	maxEntries int
}

func NewCache() *Cache {
	return &Cache{
		entries:    make(map[string]*cacheEntry),
		maxEntries: defaultMaxCacheEntries,
	}
}

func normalizeDomain(d string) string {
	return strings.TrimSuffix(strings.ToLower(strings.TrimSpace(d)), ".")
}

// Get returns a non-expired cached entry and increments its hit count.
func (c *Cache) Get(domain string) (model.DNSCacheEntry, bool) {
	dom := normalizeDomain(domain)
	now := time.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.entries[dom]
	if !ok {
		return model.DNSCacheEntry{}, false
	}
	if now.After(e.expiresAt) {
		delete(c.entries, dom)
		return model.DNSCacheEntry{}, false
	}
	e.hits++
	rem := int(time.Until(e.expiresAt).Seconds())
	if rem < 1 {
		rem = 1
	}
	return model.DNSCacheEntry{
		ID:         "cache:" + e.domain,
		Domain:     e.domain,
		RecordType: e.recordType,
		IP:         e.ip,
		FakeIP:     e.fakeIP,
		TTL:        rem,
		MaxTTL:     e.maxTTL,
		Source:     e.source,
		Hits:       e.hits,
	}, true
}

// Set inserts or replaces a DNS cache entry with the given TTL in seconds.
func (c *Cache) Set(domain, recordType, ip, fakeIP string, ttlSec int, source string) {
	dom := normalizeDomain(domain)
	if dom == "" || ip == "" {
		return
	}
	if ttlSec < 1 {
		ttlSec = 60
	}
	if recordType == "" {
		recordType = "A"
	}
	now := time.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, exists := c.entries[dom]; !exists && c.maxEntries > 0 && len(c.entries) >= c.maxEntries {
		for k, e := range c.entries {
			if now.After(e.expiresAt) {
				delete(c.entries, k)
			}
		}
		if len(c.entries) >= c.maxEntries {
			var oldestKey string
			var oldestTime time.Time
			for k, e := range c.entries {
				if oldestKey == "" || e.expiresAt.Before(oldestTime) {
					oldestKey = k
					oldestTime = e.expiresAt
				}
			}
			if oldestKey != "" {
				delete(c.entries, oldestKey)
			}
		}
	}
	c.entries[dom] = &cacheEntry{
		domain:     dom,
		recordType: recordType,
		ip:         ip,
		fakeIP:     fakeIP,
		expiresAt:  now.Add(time.Duration(ttlSec) * time.Second),
		maxTTL:     ttlSec,
		source:     source,
		hits:       1,
	}
}

// Edit updates an existing cached entry's IP and remaining TTL.
func (c *Cache) Edit(domain, ip string, ttlSec int) bool {
	dom := normalizeDomain(domain)
	if ttlSec < 1 {
		ttlSec = 60
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	e, ok := c.entries[dom]
	if !ok {
		return false
	}
	if ip != "" {
		e.ip = strings.TrimSpace(ip)
	}
	e.maxTTL = ttlSec
	e.expiresAt = time.Now().Add(time.Duration(ttlSec) * time.Second)
	return true
}

// Delete removes a cached entry by domain.
func (c *Cache) Delete(domain string) {
	dom := normalizeDomain(domain)
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.entries, dom)
}

// Clear removes all cached DNS entries.
func (c *Cache) Clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.entries = make(map[string]*cacheEntry)
}

// List returns all non-expired entries sorted by domain.
func (c *Cache) List() []model.DNSCacheEntry {
	now := time.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]model.DNSCacheEntry, 0, len(c.entries))
	for k, e := range c.entries {
		if now.After(e.expiresAt) {
			delete(c.entries, k)
			continue
		}
		rem := int(time.Until(e.expiresAt).Seconds())
		if rem < 1 {
			rem = 1
		}
		out = append(out, model.DNSCacheEntry{
			ID:         "cache:" + e.domain,
			Domain:     e.domain,
			RecordType: e.recordType,
			IP:         e.ip,
			FakeIP:     e.fakeIP,
			TTL:        rem,
			MaxTTL:     e.maxTTL,
			Source:     e.source,
			Hits:       e.hits,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Domain < out[j].Domain
	})
	return out
}
