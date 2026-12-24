package subscription

import (
	"mime"
	"net/http"
	"strings"
	"unicode/utf8"
)

// ParseProfileName extracts a human-readable subscription name from common
// Clash / subscription response headers. Providers typically expose the site
// or profile name through Profile-Title (optionally base64-encoded) or
// Content-Disposition.
func ParseProfileName(headers http.Header) string {
	if headers == nil {
		return ""
	}
	for _, key := range []string{"Profile-Title", "X-Profile-Title"} {
		if name := normalizeProfileTitle(headers.Get(key)); name != "" {
			return name
		}
	}
	return profileNameFromContentDisposition(headers.Get("Content-Disposition"))
}

func normalizeProfileTitle(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	const prefix = "base64:"
	if len(s) > len(prefix) && strings.EqualFold(s[:len(prefix)], prefix) {
		decoded, err := decodeBase64Flexible(s[len(prefix):])
		if err != nil {
			return ""
		}
		s = string(decoded)
	}
	return cleanProfileName(s)
}

func profileNameFromContentDisposition(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	_, params, err := mime.ParseMediaType(raw)
	if err != nil {
		return ""
	}
	name := strings.TrimSpace(params["filename"])
	lower := strings.ToLower(name)
	for _, ext := range []string{".yaml", ".yml", ".txt", ".conf"} {
		if strings.HasSuffix(lower, ext) {
			name = name[:len(name)-len(ext)]
			break
		}
	}
	return cleanProfileName(name)
}

func cleanProfileName(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || !utf8.ValidString(s) {
		return ""
	}
	s = strings.Join(strings.Fields(s), " ")
	const maxRunes = 80
	if runes := []rune(s); len(runes) > maxRunes {
		s = strings.TrimSpace(string(runes[:maxRunes]))
	}
	return s
}
