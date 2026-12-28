package service

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCompareVersions(t *testing.T) {
	cases := []struct {
		current string
		latest  string
		want    int
	}{
		{"0.3.0", "0.3.1", -1},
		{"0.3.0", "v0.4.0", -1},
		{"0.9.9", "0.10.0", -1},
		{"v0.3.0", "0.3.0", 0},
		{"0.3.0", "v0.3.0", 0},
		{"0.4.0", "0.3.9", 1},
		{"1.0.0-beta.1", "1.0.0", -1},
		{"1.0.0", "1.0.0-beta.1", 1},
		{"0.3", "0.3.1", -1},
	}
	for _, tc := range cases {
		if got := compareVersions(tc.current, tc.latest); got != tc.want {
			t.Errorf("compareVersions(%q, %q) = %d, want %d", tc.current, tc.latest, got, tc.want)
		}
	}
}

func TestCheckLatestRelease(t *testing.T) {
	newerFeed := `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Release notes from ProxyDeck</title>
  <entry>
    <id>tag:github.com,2008:Repository/123/v0.5.0-beta.1</id>
    <updated>2026-12-28T11:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/proxy-deck/ProxyDeck/releases/tag/v0.5.0-beta.1"/>
    <title>ProxyDeck v0.5.0-beta.1</title>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/123/v0.4.0</id>
    <updated>2026-12-28T10:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/proxy-deck/ProxyDeck/releases/tag/v0.4.0"/>
    <title>ProxyDeck v0.4.0</title>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/123/v0.3.0</id>
    <updated>2026-12-20T10:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/proxy-deck/ProxyDeck/releases/tag/v0.3.0"/>
    <title>ProxyDeck v0.3.0</title>
  </entry>
</feed>`

	sameFeed := `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>tag:github.com,2008:Repository/123/v0.3.0</id>
    <updated>2026-12-20T10:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/proxy-deck/ProxyDeck/releases/tag/v0.3.0"/>
    <title>ProxyDeck v0.3.0</title>
  </entry>
</feed>`

	emptyFeed := `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"></feed>`

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/newer":
			w.Header().Set("Content-Type", "application/atom+xml")
			_, _ = w.Write([]byte(newerFeed))
		case "/same":
			w.Header().Set("Content-Type", "application/atom+xml")
			_, _ = w.Write([]byte(sameFeed))
		case "/empty":
			w.Header().Set("Content-Type", "application/atom+xml")
			_, _ = w.Write([]byte(emptyFeed))
		case "/missing":
			w.WriteHeader(http.StatusNotFound)
		default:
			w.WriteHeader(http.StatusInternalServerError)
		}
	}))
	defer srv.Close()

	res, err := checkLatestRelease(context.Background(), srv.URL+"/newer", "0.3.0")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if !res.HasUpdate || res.LatestVersion != "0.4.0" || res.ReleaseURL != "https://github.com/proxy-deck/ProxyDeck/releases/tag/v0.4.0" {
		t.Fatalf("unexpected result (should pick highest stable v0.4.0 and skip v0.5.0-beta.1): %+v", res)
	}

	res, err = checkLatestRelease(context.Background(), srv.URL+"/same", "0.3.0")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res.HasUpdate {
		t.Fatalf("expected no update, got %+v", res)
	}

	res, err = checkLatestRelease(context.Background(), srv.URL+"/empty", "0.3.0")
	if err != nil {
		t.Fatalf("unexpected error on empty feed: %v", err)
	}
	if res.HasUpdate {
		t.Fatalf("expected no update on empty feed, got %+v", res)
	}

	res, err = checkLatestRelease(context.Background(), srv.URL+"/missing", "0.3.0")
	if err != nil {
		t.Fatalf("expected nil error on 404, got %v", err)
	}
	if res.HasUpdate {
		t.Fatalf("expected no update on 404, got %+v", res)
	}

	if _, err := checkLatestRelease(context.Background(), srv.URL+"/err", "0.3.0"); err == nil {
		t.Fatalf("expected error on 500")
	}
}
