package config

import (
	"strings"

	"proxydeck/internal/model"
)

// DefaultDohServers returns the built-in DoH upstream server list,
// starting with the 4 core defaults followed by DoH resolvers from
// DNSCrypt/dnscrypt-resolvers (v3 public-resolvers.md).
// IPv6-literal-only entries and per-city dnscry.pt duplicates are excluded.
func DefaultDohServers() []model.DohServer {
	return []model.DohServer{
		{ID: "doh1", Name: "Google DNS", URL: "https://dns.google/dns-query"},
		{ID: "doh2", Name: "Cloudflare", URL: "https://cloudflare-dns.com/dns-query"},
		{ID: "doh3", Name: "AliDNS (阿里)", URL: "https://dns.alidns.com/dns-query"},
		{ID: "doh4", Name: "DNSPod (腾讯)", URL: "https://doh.pub/dns-query"},
		{ID: "dnscrypt-a-and-a", Name: "a-and-a", URL: "https://dns.aa.net.uk/dns-query"},
		{ID: "dnscrypt-adfilter-adl", Name: "adfilter-adl", URL: "https://adl.adfilter.net/dns-query"},
		{ID: "dnscrypt-adfilter-per", Name: "adfilter-per", URL: "https://per.adfilter.net/dns-query"},
		{ID: "dnscrypt-adfilter-syd", Name: "adfilter-syd", URL: "https://syd.adfilter.net/dns-query"},
		{ID: "dnscrypt-adguard-dns-doh", Name: "adguard-dns-doh", URL: "https://94.140.14.14/dns-query"},
		{ID: "dnscrypt-adguard-dns-doh-ipv6", Name: "adguard-dns-doh-ipv6", URL: "https://dns.adguard-dns.com/dns-query"},
		{ID: "dnscrypt-adguard-dns-family-doh", Name: "adguard-dns-family-doh", URL: "https://94.140.14.15/dns-query"},
		{ID: "dnscrypt-adguard-dns-family-doh-ipv6", Name: "adguard-dns-family-doh-ipv6", URL: "https://family.adguard-dns.com/dns-query"},
		{ID: "dnscrypt-adguard-dns-unfiltered-doh", Name: "adguard-dns-unfiltered-doh", URL: "https://94.140.14.140/dns-query"},
		{ID: "dnscrypt-adguard-dns-unfiltered-doh-ipv6", Name: "adguard-dns-unfiltered-doh-ipv6", URL: "https://unfiltered.adguard-dns.com/dns-query"},
		{ID: "dnscrypt-alidns-doh", Name: "alidns-doh", URL: "https://223.5.5.5/dns-query"},
		{ID: "dnscrypt-artikel10-doh-ipv4", Name: "artikel10-doh-ipv4", URL: "https://dns.artikel10.org/dns-query"},
		{ID: "dnscrypt-beatquantum", Name: "beatquantum", URL: "https://beatquantum.com/dns-query"},
		{ID: "dnscrypt-blahdns-de-doh", Name: "blahdns-de-doh", URL: "https://doh-de.blahdns.com/dns-query"},
		{ID: "dnscrypt-bortzmeyer", Name: "bortzmeyer", URL: "https://doh.bortzmeyer.fr/"},
		{ID: "dnscrypt-cira-family", Name: "cira-family", URL: "https://family.canadianshield.cira.ca/dns-query"},
		{ID: "dnscrypt-cira-private", Name: "cira-private", URL: "https://private.canadianshield.cira.ca/dns-query"},
		{ID: "dnscrypt-cira-protected", Name: "cira-protected", URL: "https://protected.canadianshield.cira.ca/dns-query"},
		{ID: "dnscrypt-circl-doh", Name: "circl-doh", URL: "https://dns.circl.lu/dns-query"},
		{ID: "dnscrypt-cisco-doh", Name: "cisco-doh", URL: "https://doh.opendns.com/dns-query"},
		{ID: "dnscrypt-cleanbrowsing-adult-doh", Name: "cleanbrowsing-adult-doh", URL: "https://cleanbrowsing.org/doh/adult-filter"},
		{ID: "dnscrypt-cleanbrowsing-family-doh", Name: "cleanbrowsing-family-doh", URL: "https://cleanbrowsing.org/doh/family-filter"},
		{ID: "dnscrypt-cleanbrowsing-security-doh", Name: "cleanbrowsing-security-doh", URL: "https://cleanbrowsing.org/doh/security-filter"},
		{ID: "dnscrypt-cloudflare", Name: "cloudflare", URL: "https://dns.cloudflare.com/dns-query"},
		{ID: "dnscrypt-cloudflare-family", Name: "cloudflare-family", URL: "https://1.0.0.3/dns-query"},
		{ID: "dnscrypt-cloudflare-security", Name: "cloudflare-security", URL: "https://1.0.0.2/dns-query"},
		{ID: "dnscrypt-comss-one", Name: "comss.one", URL: "https://dns.comss.one/dns-query"},
		{ID: "dnscrypt-controld-block-malware", Name: "controld-block-malware", URL: "https://freedns.controld.com/p1"},
		{ID: "dnscrypt-controld-block-malware-ad", Name: "controld-block-malware-ad", URL: "https://freedns.controld.com/p2"},
		{ID: "dnscrypt-controld-block-malware-ad-social", Name: "controld-block-malware-ad-social", URL: "https://freedns.controld.com/p3"},
		{ID: "dnscrypt-controld-family-friendly", Name: "controld-family-friendly", URL: "https://freedns.controld.com/family"},
		{ID: "dnscrypt-controld-uncensored", Name: "controld-uncensored", URL: "https://freedns.controld.com/uncensored"},
		{ID: "dnscrypt-controld-unfiltered", Name: "controld-unfiltered", URL: "https://freedns.controld.com/p0"},
		{ID: "dnscrypt-dns-digitale-gesellschaft-ch", Name: "dns.digitale-gesellschaft.ch", URL: "https://dns.digitale-gesellschaft.ch/dns-query"},
		{ID: "dnscrypt-dns-digitalsize-net", Name: "dns.digitalsize.net", URL: "https://dns.digitalsize.net/dns-query"},
		{ID: "dnscrypt-dns-sb", Name: "dns.sb", URL: "https://185.222.222.222/dns-query"},
		{ID: "dnscrypt-dns4all-ipv4", Name: "dns4all-ipv4", URL: "https://doh.dns4all.eu/dns-query"},
		{ID: "dnscrypt-dns4eu", Name: "dns4eu", URL: "https://unfiltered.joindns4.eu/dns-query"},
		{ID: "dnscrypt-dns4eu-protective", Name: "dns4eu-protective", URL: "https://protective.joindns4.eu/dns-query"},
		{ID: "dnscrypt-dnsbunker", Name: "dnsbunker", URL: "https://dnsbunker.org/dns-query"},
		{ID: "dnscrypt-dnscrypt-ca-ipv4-doh", Name: "dnscrypt.ca-ipv4-doh", URL: "https://dns1.dnscrypt.ca/dns-query"},
		{ID: "dnscrypt-dnsforfamily-doh", Name: "dnsforfamily-doh", URL: "https://dns-doh.dnsforfamily.com/dns-query"},
		{ID: "dnscrypt-dnsforfamily-doh-no-safe-search", Name: "dnsforfamily-doh-no-safe-search", URL: "https://dns-doh-no-safe-search.dnsforfamily.com/dns-query"},
		{ID: "dnscrypt-dnsforge-de", Name: "dnsforge.de", URL: "https://dnsforge.de/dns-query"},
		{ID: "dnscrypt-dnsforge-de-nofilter", Name: "dnsforge.de-nofilter", URL: "https://blank.dnsforge.de/dns-query"},
		{ID: "dnscrypt-dnshome-de", Name: "dnshome-de", URL: "https://dns.dnshome.de/dns-query"},
		{ID: "dnscrypt-dnslow-me", Name: "dnslow.me", URL: "https://dnslow.me/dns-query"},
		{ID: "dnscrypt-dnspod", Name: "dnspod", URL: "https://120.53.53.53/dns-query"},
		{ID: "dnscrypt-doh-cleanbrowsing-adult", Name: "doh-cleanbrowsing-adult", URL: "https://doh.cleanbrowsing.org/doh/adult-filter/"},
		{ID: "dnscrypt-doh-cleanbrowsing-family", Name: "doh-cleanbrowsing-family", URL: "https://doh.cleanbrowsing.org/doh/family-filter/"},
		{ID: "dnscrypt-doh-cleanbrowsing-security", Name: "doh-cleanbrowsing-security", URL: "https://doh.cleanbrowsing.org/doh/security-filter/"},
		{ID: "dnscrypt-doh-crypto-sx", Name: "doh-crypto-sx", URL: "https://doh.crypto.sx/dns-query"},
		{ID: "dnscrypt-doh-crypto-sx-ipv6", Name: "doh-crypto-sx-ipv6", URL: "https://doh-ipv6.crypto.sx/dns-query"},
		{ID: "dnscrypt-doh-appliedprivacy-net", Name: "doh.appliedprivacy.net", URL: "https://doh.appliedprivacy.net/query"},
		{ID: "dnscrypt-doh-ffmuc-net", Name: "doh.ffmuc.net", URL: "https://doh.ffmuc.net/dns-query"},
		{ID: "dnscrypt-doh-ibksturm", Name: "doh.ibksturm", URL: "https://ibksturm.synology.me/dns-query"},
		{ID: "dnscrypt-doh-tiar-app-doh", Name: "doh.tiar.app-doh", URL: "https://doh.tiar.app/dns-query"},
		{ID: "dnscrypt-doh-tiarap-org", Name: "doh.tiarap.org", URL: "https://doh.tiarap.org/dns-query"},
		{ID: "dnscrypt-dremaxx", Name: "dremaxx", URL: "https://open.dns.dremaxx.com/dns-query"},
		{ID: "dnscrypt-dremaxx-family", Name: "dremaxx-family", URL: "https://family.dns.dremaxx.com/dns-query"},
		{ID: "dnscrypt-fdn", Name: "fdn", URL: "https://ns1.fdn.fr/dns-query"},
		{ID: "dnscrypt-fdn-ipv6", Name: "fdn-ipv6", URL: "https://ns0.fdn.fr/dns-query"},
		{ID: "dnscrypt-google", Name: "google", URL: "https://8.8.8.8/dns-query"},
		{ID: "dnscrypt-he", Name: "he", URL: "https://ordns.he.net/dns-query"},
		{ID: "dnscrypt-hostuxdns", Name: "hostuxdns", URL: "https://dns.hostux.net/dns-query"},
		{ID: "dnscrypt-hostuxdns-ads", Name: "hostuxdns-ads", URL: "https://dns.hostux.net/ads"},
		{ID: "dnscrypt-hostuxdns-family", Name: "hostuxdns-family", URL: "https://dns.hostux.net/family"},
		{ID: "dnscrypt-hostuxdns-strict", Name: "hostuxdns-strict", URL: "https://dns.hostux.net/strict"},
		{ID: "dnscrypt-iadns", Name: "iadns", URL: "https://dns.iakovf1.com/dns-query"},
		{ID: "dnscrypt-iij", Name: "iij", URL: "https://public.dns.iij.jp/dns-query"},
		{ID: "dnscrypt-la-contre-voie", Name: "la-contre-voie", URL: "https://doh.lacontrevoie.fr/dns-query"},
		{ID: "dnscrypt-ledns-de", Name: "ledns-de", URL: "https://ledns.eu/dns-query"},
		{ID: "dnscrypt-libredns", Name: "libredns", URL: "https://doh.libredns.gr/dns-query"},
		{ID: "dnscrypt-libredns-noads", Name: "libredns-noads", URL: "https://doh.libredns.gr/noads"},
		{ID: "dnscrypt-moklav-dns", Name: "moklav-dns", URL: "https://dns.moklav.co.jp/dns-query"},
		{ID: "dnscrypt-nextdns", Name: "nextdns", URL: "https://anycast.dns.nextdns.io/dns-query"},
		{ID: "dnscrypt-nextdns-ultralow", Name: "nextdns-ultralow", URL: "https://dns.nextdns.io/dnscrypt-proxy"},
		{ID: "dnscrypt-nic-cz", Name: "nic.cz", URL: "https://odvr.nic.cz/dns-query"},
		{ID: "dnscrypt-njalla-doh", Name: "njalla-doh", URL: "https://dns.njal.la/dns-query"},
		{ID: "dnscrypt-olilo-doh", Name: "olilo-doh", URL: "https://dns.as212683.net/dns-query"},
		{ID: "dnscrypt-pidoh-mapledns", Name: "pidoh-mapledns", URL: "https://pidoh.mapledns.net/dns-query"},
		{ID: "dnscrypt-plan9dns-mx-doh", Name: "plan9dns-mx-doh", URL: "https://helios.plan9-dns.com/dns-query"},
		{ID: "dnscrypt-qihoo360-doh", Name: "qihoo360-doh", URL: "https://doh.360.cn/dns-query"},
		{ID: "dnscrypt-quad9-doh-ip4-port443-filter-ecs-pri", Name: "quad9-doh-ip4-port443-filter-ecs-pri", URL: "https://dns11.quad9.net/dns-query"},
		{ID: "dnscrypt-quad9-doh-ip4-port443-filter-pri", Name: "quad9-doh-ip4-port443-filter-pri", URL: "https://dns9.quad9.net/dns-query"},
		{ID: "dnscrypt-quad9-doh-ip4-port443-nofilter-ecs-pri", Name: "quad9-doh-ip4-port443-nofilter-ecs-pri", URL: "https://dns12.quad9.net/dns-query"},
		{ID: "dnscrypt-quad9-doh-ip4-port443-nofilter-pri", Name: "quad9-doh-ip4-port443-nofilter-pri", URL: "https://dns10.quad9.net/dns-query"},
		{ID: "dnscrypt-quad9-doh-ip6-port443-filter-pri", Name: "quad9-doh-ip6-port443-filter-pri", URL: "https://dns.quad9.net/dns-query"},
		{ID: "dnscrypt-restena-doh-ipv4", Name: "restena-doh-ipv4", URL: "https://dnspub.restena.lu/dns-query"},
		{ID: "dnscrypt-rethinkdns-doh", Name: "rethinkdns-doh", URL: "https://sky.rethinkdns.com/dns-query"},
		{ID: "dnscrypt-safesurfer-doh", Name: "safesurfer-doh", URL: "https://doh.safesurfer.io/dns-query"},
		{ID: "dnscrypt-safesurfer-doh-secondary-ipv4", Name: "safesurfer-doh-secondary-ipv4", URL: "https://dns.safesurfer.co.nz/dns-query"},
		{ID: "dnscrypt-switch", Name: "switch", URL: "https://130.59.31.248/dns-query"},
		{ID: "dnscrypt-uncensoreddns-dk-ipv4", Name: "uncensoreddns-dk-ipv4", URL: "https://unicast.uncensoreddns.org/dns-query"},
		{ID: "dnscrypt-uncensoreddns-ipv4", Name: "uncensoreddns-ipv4", URL: "https://anycast.uncensoreddns.org/dns-query"},
		{ID: "dnscrypt-wikimedia", Name: "wikimedia", URL: "https://wikimedia-dns.org/dns-query"},
		{ID: "dnscrypt-yandex", Name: "yandex", URL: "https://77.88.8.1/dns-query"},
		{ID: "dnscrypt-yandex-safe", Name: "yandex-safe", URL: "https://77.88.8.2/dns-query"},
		{ID: "dnscrypt-yunzheng", Name: "yunzheng", URL: "https://dns.yunzheng.space/dns-query"},
		{ID: "dnscrypt-yunzheng-dns64", Name: "yunzheng-dns64", URL: "https://dns64.dns.yunzheng.space/dns-query"},
		{ID: "dnscrypt-yunzheng-filtered", Name: "yunzheng-filtered", URL: "https://filter.dns.yunzheng.space/dns-query"},
	}
}

// MergeDefaultDohServers appends any built-in DoH servers missing from existing
// (matched by normalized URL, case-insensitive without trailing slash) while
// preserving user ordering and custom servers.
func MergeDefaultDohServers(existing []model.DohServer) []model.DohServer {
	defaults := DefaultDohServers()
	if len(existing) == 0 {
		return defaults
	}
	seenURL := make(map[string]struct{}, len(existing))
	seenID := make(map[string]struct{}, len(existing))
	out := make([]model.DohServer, 0, len(existing)+len(defaults))
	for _, s := range existing {
		out = append(out, s)
		seenURL[normalizeDohURL(s.URL)] = struct{}{}
		seenID[s.ID] = struct{}{}
	}
	for _, d := range defaults {
		key := normalizeDohURL(d.URL)
		if _, ok := seenURL[key]; ok {
			continue
		}
		if _, ok := seenID[d.ID]; ok {
			continue
		}
		out = append(out, d)
		seenURL[key] = struct{}{}
		seenID[d.ID] = struct{}{}
	}
	return out
}

func normalizeDohURL(raw string) string {
	return strings.TrimRight(strings.ToLower(strings.TrimSpace(raw)), "/")
}
