package subscription

import (
	"encoding/base64"
	"net/http"
	"testing"
)

func TestParseProfileName(t *testing.T) {
	t.Run("plain profile-title", func(t *testing.T) {
		h := http.Header{}
		h.Set("Profile-Title", "  My Airport  ")
		if got := ParseProfileName(h); got != "My Airport" {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("base64 profile-title", func(t *testing.T) {
		h := http.Header{}
		encoded := base64.StdEncoding.EncodeToString([]byte("测试机场"))
		h.Set("Profile-Title", "base64:"+encoded)
		if got := ParseProfileName(h); got != "测试机场" {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("content-disposition filename", func(t *testing.T) {
		h := http.Header{}
		h.Set("Content-Disposition", `attachment; filename*=UTF-8''%E6%B5%8B%E8%AF%95%E6%9C%BA%E5%9C%BA.yaml`)
		if got := ParseProfileName(h); got != "测试机场" {
			t.Fatalf("got %q", got)
		}
	})
	t.Run("none", func(t *testing.T) {
		if got := ParseProfileName(http.Header{}); got != "" {
			t.Fatalf("got %q", got)
		}
	})
}
