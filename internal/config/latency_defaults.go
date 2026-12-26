package config

// DefaultLatencyTestURLs returns the built-in, deduplicated list of HTTP 204
// and captive-portal connectivity check URLs used for proxy latency and health checks.
// This list is kept built-in and is not persisted to SQLite.
func DefaultLatencyTestURLs() []string {
	return []string{
		// Global HTTP 204 endpoints
		"http://cp.cloudflare.com/generate_204",
		"http://www.gstatic.com/generate_204",
		"http://www.google.com/generate_204",
		"http://connectivitycheck.gstatic.com/generate_204",
		"http://clients3.google.com/generate_204",
		"https://www.google-analytics.com/generate_204",
		"http://connectivitycheck.android.com/generate_204",
		"http://edge.microsoft.com/captiveportal/generate_204",
		"https://captive.v2ex.co/generate_204",
		// Mainland China friendly HTTP 204 endpoints
		"http://connect.rom.miui.com/generate_204",
		"http://www.qualcomm.cn/generate_204",
		"http://connectivitycheck.platform.hicloud.com/generate_204",
		"http://wifi.vivo.com.cn/generate_204",
		// OS / browser captive-portal checks (HTTP 200)
		"http://captive.apple.com/hotspot-detect.html",
		"http://www.apple.com/library/test/success.html",
		"http://www.msftconnecttest.com/connecttest.txt",
		"http://detectportal.firefox.com/success.txt",
		"https://www.cloudflare.com/cdn-cgi/trace",
	}
}
