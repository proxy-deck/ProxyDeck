package router

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"proxydeck/internal/model"
)

type geoDBSpec struct {
	name string
	urls []string
}

var defaultGeoDBSpecs = []geoDBSpec{
	{
		name: "Country.mmdb",
		urls: []string{
			"https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/country.mmdb",
			"https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/country.mmdb",
		},
	},
	{
		name: "geoip.dat",
		urls: []string{
			"https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geoip.dat",
			"https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geoip.dat",
		},
	},
	{
		name: "geosite.dat",
		urls: []string{
			"https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/geosite.dat",
			"https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/geosite.dat",
		},
	},
	{
		name: "ASN.mmdb",
		urls: []string{
			"https://github.com/MetaCubeX/meta-rules-dat/releases/download/latest/GeoLite2-ASN.mmdb",
			"https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/GeoLite2-ASN.mmdb",
		},
	},
}

// GetGeoDBStatus checks which mihomo Geo data files exist in homeDir.
func GetGeoDBStatus(homeDir string) model.GeoDBStatus {
	st := model.GeoDBStatus{
		Dir:   homeDir,
		Files: make([]model.GeoDBFile, 0, len(defaultGeoDBSpecs)),
		Ready: true,
	}
	for _, spec := range defaultGeoDBSpecs {
		f := model.GeoDBFile{Name: spec.name}
		if homeDir != "" {
			if info, err := os.Stat(filepath.Join(homeDir, spec.name)); err == nil && !info.IsDir() {
				f.Exists = true
				f.SizeBytes = info.Size()
				f.UpdatedAt = info.ModTime().Format("2006-01-02 15:04:05")
			}
		}
		if !f.Exists {
			st.Ready = false
		}
		st.Files = append(st.Files, f)
	}
	return st
}

// UpdateGeoDB downloads or refreshes Country.mmdb, geoip.dat, geosite.dat, and ASN.mmdb
// into homeDir atomically (write to .tmp then rename).
func UpdateGeoDB(ctx context.Context, homeDir string, dial func(ctx context.Context, network, addr string) (net.Conn, error)) (model.GeoDBStatus, error) {
	if homeDir == "" {
		return GetGeoDBStatus(homeDir), fmt.Errorf("GeoDB directory is empty")
	}
	if err := os.MkdirAll(homeDir, 0o755); err != nil {
		return GetGeoDBStatus(homeDir), fmt.Errorf("create GeoDB directory: %w", err)
	}
	SetMihomoHomeDir(homeDir)

	client := &http.Client{Timeout: 90 * time.Second}
	if dial != nil {
		if base, ok := http.DefaultTransport.(*http.Transport); ok {
			tr := base.Clone()
			tr.DialContext = dial
			client.Transport = tr
		} else {
			client.Transport = &http.Transport{DialContext: dial}
		}
	}

	var firstErr error
	for _, spec := range defaultGeoDBSpecs {
		if err := downloadWithFallback(ctx, client, homeDir, spec); err != nil {
			slog.Warn("geodb download failed", "file", spec.name, "error", err)
			if firstErr == nil {
				firstErr = err
			}
		}
	}
	return GetGeoDBStatus(homeDir), firstErr
}

func downloadWithFallback(ctx context.Context, client *http.Client, dir string, spec geoDBSpec) error {
	var lastErr error
	dest := filepath.Join(dir, spec.name)
	tmp := dest + ".tmp"
	for _, url := range spec.urls {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			lastErr = err
			continue
		}
		req.Header.Set("User-Agent", "ProxyDeck/1.0")
		resp, err := client.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			_ = resp.Body.Close()
			lastErr = fmt.Errorf("HTTP %s for %s", resp.Status, spec.name)
			continue
		}
		f, err := os.Create(tmp)
		if err != nil {
			_ = resp.Body.Close()
			return fmt.Errorf("create temp %s: %w", spec.name, err)
		}
		_, copyErr := io.Copy(f, io.LimitReader(resp.Body, 128<<20))
		closeErr := f.Close()
		_ = resp.Body.Close()
		if copyErr != nil || closeErr != nil {
			_ = os.Remove(tmp)
			if copyErr != nil {
				lastErr = copyErr
			} else {
				lastErr = closeErr
			}
			continue
		}
		if err := os.Rename(tmp, dest); err != nil {
			_ = os.Remove(tmp)
			return fmt.Errorf("rename %s: %w", spec.name, err)
		}
		slog.Info("geodb file updated", "file", spec.name, "url", url)
		return nil
	}
	return fmt.Errorf("download %s failed: %w", spec.name, lastErr)
}
