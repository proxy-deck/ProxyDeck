package backup

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"proxydeck/internal/model"
)

func TestEnvelopeRoundTrip(t *testing.T) {
	cfg := model.Config{
		Proxies: []model.ProxyNode{{
			ID:           "p1",
			Name:         "HK",
			Protocol:     "SOCKS5",
			Host:         "127.0.0.1",
			Port:         1080,
			Latency:      42,
			LastTestedAt: 1700000000,
			LastError:    "timeout",
			Status:       "online",
		}},
	}
	data, err := EncodeEnvelope(cfg, time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatalf("EncodeEnvelope failed: %v", err)
	}
	// Original config must not be mutated.
	if cfg.Proxies[0].Latency != 42 || cfg.Proxies[0].Status != "online" || cfg.Proxies[0].LastTestedAt != 1700000000 || cfg.Proxies[0].LastError != "timeout" {
		t.Fatalf("EncodeEnvelope mutated input proxy: %+v", cfg.Proxies[0])
	}
	env, err := DecodeEnvelope(data)
	if err != nil {
		t.Fatalf("DecodeEnvelope failed: %v", err)
	}
	if env.App != "ProxyDeck" || env.Version != EnvelopeVersion {
		t.Fatalf("unexpected envelope header: %+v", env)
	}
	if len(env.Config.Proxies) != 1 || env.Config.Proxies[0].ID != "p1" {
		t.Fatalf("unexpected proxies: %+v", env.Config.Proxies)
	}
	got := env.Config.Proxies[0]
	if got.Latency != 0 || got.LastTestedAt != 0 || got.LastError != "" || got.Status != "unknown" {
		t.Fatalf("expected latency fields stripped in backup, got: %+v", got)
	}
}

func TestICloudProviderCRUDAndPrune(t *testing.T) {
	root := t.TempDir()
	p, err := newICloudProviderWithRoot(root, "ProxyDeck/backups")
	if err != nil {
		t.Fatalf("newICloudProviderWithRoot failed: %v", err)
	}
	ctx := context.Background()
	if err := p.Test(ctx); err != nil {
		t.Fatalf("Test failed: %v", err)
	}

	snap1, err := p.Upload(ctx, "proxydeck-backup-20261226-100000.json", []byte(`{"version":1,"app":"ProxyDeck","createdAt":"2026-12-26T10:00:00Z","config":{}}`))
	if err != nil {
		t.Fatalf("Upload 1 failed: %v", err)
	}
	_, err = p.Upload(ctx, "proxydeck-backup-20261226-110000.json", []byte(`{"version":1,"app":"ProxyDeck","createdAt":"2026-12-26T11:00:00Z","config":{}}`))
	if err != nil {
		t.Fatalf("Upload 2 failed: %v", err)
	}

	items, err := p.List(ctx)
	if err != nil {
		t.Fatalf("List failed: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("expected 2 items, got %d", len(items))
	}
	if items[0].Name != "proxydeck-backup-20261226-110000.json" {
		t.Fatalf("expected newest first, got %s", items[0].Name)
	}

	data, err := p.Download(ctx, snap1.Key)
	if err != nil {
		t.Fatalf("Download failed: %v", err)
	}
	if !strings.Contains(string(data), "10:00:00Z") {
		t.Fatalf("unexpected downloaded data: %s", string(data))
	}

	PruneSnapshots(ctx, p, 1)
	items, err = p.List(ctx)
	if err != nil {
		t.Fatalf("List after prune failed: %v", err)
	}
	if len(items) != 1 || items[0].Name != "proxydeck-backup-20261226-110000.json" {
		t.Fatalf("unexpected items after prune: %+v", items)
	}
}

func TestS3ProviderMockServer(t *testing.T) {
	var mu sync.Mutex
	objects := map[string][]byte{}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.Header.Get("Authorization"), "AWS4-HMAC-SHA256 ") {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte("missing sigv4"))
			return
		}
		key := strings.TrimPrefix(r.URL.Path, "/my-bucket/")
		mu.Lock()
		defer mu.Unlock()
		switch r.Method {
		case http.MethodGet:
			if r.URL.Query().Get("list-type") == "2" {
				var b strings.Builder
				b.WriteString(`<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">`)
				for k, v := range objects {
					fmt.Fprintf(&b, `<Contents><Key>%s</Key><LastModified>2026-12-26T12:00:00Z</LastModified><Size>%d</Size></Contents>`, k, len(v))
				}
				b.WriteString(`</ListBucketResult>`)
				w.Header().Set("Content-Type", "application/xml")
				_, _ = w.Write([]byte(b.String()))
				return
			}
			v, ok := objects[key]
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			_, _ = w.Write(v)
		case http.MethodPut:
			body, _ := io.ReadAll(r.Body)
			objects[key] = body
			w.WriteHeader(http.StatusOK)
		case http.MethodDelete:
			delete(objects, key)
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer srv.Close()

	p, err := NewS3Provider(S3Config{
		Endpoint:  srv.URL,
		Region:    "auto",
		Bucket:    "my-bucket",
		Prefix:    "proxydeck/backups",
		AccessKey: "ak-test",
		SecretKey: "sk-test",
		PathStyle: true,
	})
	if err != nil {
		t.Fatalf("NewS3Provider failed: %v", err)
	}
	ctx := context.Background()
	if err := p.Test(ctx); err != nil {
		t.Fatalf("Test failed: %v", err)
	}
	snap, err := p.Upload(ctx, "proxydeck-backup-20261226-120000.json", []byte(`{"ok":true}`))
	if err != nil {
		t.Fatalf("Upload failed: %v", err)
	}
	items, err := p.List(ctx)
	if err != nil {
		t.Fatalf("List failed: %v", err)
	}
	if len(items) != 1 || items[0].Key != snap.Key {
		t.Fatalf("unexpected list: %+v", items)
	}
	got, err := p.Download(ctx, snap.Key)
	if err != nil {
		t.Fatalf("Download failed: %v", err)
	}
	if string(got) != `{"ok":true}` {
		t.Fatalf("unexpected download: %s", string(got))
	}
	if err := p.Delete(ctx, snap.Key); err != nil {
		t.Fatalf("Delete failed: %v", err)
	}
}

func TestEncryptedEnvelopeRoundTripAndFailures(t *testing.T) {
	cfg := model.Config{
		Proxies: []model.ProxyNode{{
			ID:       "p-secret",
			Name:     "SecretNode",
			Protocol: "SOCKS5",
			Host:     "example.com",
			Port:     1080,
			Password: "super-secret-password",
		}},
	}
	now := time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC)

	enc, err := EncodeEnvelopeEncrypted(cfg, now, "correct-horse-battery-staple")
	if err != nil {
		t.Fatalf("EncodeEnvelopeEncrypted failed: %v", err)
	}
	if strings.Contains(string(enc), "super-secret-password") {
		t.Fatalf("encrypted envelope must not contain plaintext password")
	}

	// Decrypt with right password.
	env, err := DecodeEnvelopeWithPassword(enc, "correct-horse-battery-staple")
	if err != nil {
		t.Fatalf("DecodeEnvelopeWithPassword failed: %v", err)
	}
	if len(env.Config.Proxies) != 1 || env.Config.Proxies[0].Password != "super-secret-password" {
		t.Fatalf("unexpected decrypted config: %+v", env.Config.Proxies)
	}

	// Wrong password fails.
	if _, err := DecodeEnvelopeWithPassword(enc, "wrong-password"); err == nil {
		t.Fatalf("expected wrong password to fail")
	}

	// Missing password fails.
	if _, err := DecodeEnvelopeWithPassword(enc, ""); err == nil {
		t.Fatalf("expected missing password to fail")
	}

	// Tampered ciphertext fails.
	tampered := strings.Replace(string(enc), `"ciphertext": "`, `"ciphertext": "AA`, 1)
	if _, err := DecodeEnvelopeWithPassword([]byte(tampered), "correct-horse-battery-staple"); err == nil {
		t.Fatalf("expected tampered ciphertext to fail")
	}

	// Backwards-compatible plaintext snapshot still decodes.
	plain, err := EncodeEnvelope(cfg, now)
	if err != nil {
		t.Fatalf("EncodeEnvelope failed: %v", err)
	}
	envPlain, err := DecodeEnvelopeWithPassword(plain, "")
	if err != nil {
		t.Fatalf("expected plaintext backup to decode: %v", err)
	}
	if len(envPlain.Config.Proxies) != 1 || envPlain.Config.Proxies[0].ID != "p-secret" {
		t.Fatalf("unexpected plaintext decoded config: %+v", envPlain.Config.Proxies)
	}
}
