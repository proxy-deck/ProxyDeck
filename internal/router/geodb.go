package router

import (
	"context"
	"errors"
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
// into homeDir atomically (write to .tmp then rename). onProgress, when non-nil, receives
// live progress events for the frontend.
func UpdateGeoDB(
	ctx context.Context,
	homeDir string,
	dial func(ctx context.Context, network, addr string) (net.Conn, error),
	onProgress func(model.GeoDBProgress),
) (model.GeoDBStatus, error) {
	total := len(defaultGeoDBSpecs)
	report := func(p model.GeoDBProgress) {
		if onProgress == nil {
			return
		}
		p.FileTotal = total
		if p.Percent < 0 {
			p.Percent = 0
		}
		if p.Percent > 100 {
			p.Percent = 100
		}
		onProgress(p)
	}

	if homeDir == "" {
		err := fmt.Errorf("GeoDB directory is empty")
		report(model.GeoDBProgress{Stage: "error", Message: err.Error()})
		return GetGeoDBStatus(homeDir), err
	}
	if err := os.MkdirAll(homeDir, 0o755); err != nil {
		wrapped := fmt.Errorf("create GeoDB directory: %w", err)
		report(model.GeoDBProgress{Stage: "error", Message: wrapped.Error()})
		return GetGeoDBStatus(homeDir), wrapped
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

	report(model.GeoDBProgress{Stage: "starting"})

	var errs []error
	for i, spec := range defaultGeoDBSpecs {
		basePercent := i * 100 / total
		nextPercent := (i + 1) * 100 / total
		report(model.GeoDBProgress{
			Stage:     "downloading",
			File:      spec.name,
			FileIndex: i + 1,
			DoneFiles: i,
			Percent:   basePercent,
		})
		onBytes := func(downloaded, size int64) {
			frac := 0.0
			if size > 0 {
				frac = float64(downloaded) / float64(size)
				if frac > 1 {
					frac = 1
				}
			}
			report(model.GeoDBProgress{
				Stage:      "downloading",
				File:       spec.name,
				FileIndex:  i + 1,
				DoneFiles:  i,
				Downloaded: downloaded,
				Total:      size,
				Percent:    basePercent + int(float64(nextPercent-basePercent)*frac),
			})
		}
		if err := downloadWithFallback(ctx, client, homeDir, spec, onBytes); err != nil {
			slog.Warn("geodb download failed", "file", spec.name, "error", err)
			errs = append(errs, err)
			report(model.GeoDBProgress{
				Stage:     "error",
				File:      spec.name,
				FileIndex: i + 1,
				DoneFiles: i,
				Percent:   nextPercent,
				Message:   err.Error(),
			})
			continue
		}
		report(model.GeoDBProgress{
			Stage:     "file-done",
			File:      spec.name,
			FileIndex: i + 1,
			DoneFiles: i + 1,
			Percent:   nextPercent,
		})
	}
	if len(errs) > 0 {
		err := errors.Join(errs...)
		report(model.GeoDBProgress{
			Stage:     "error",
			DoneFiles: total - len(errs),
			Percent:   100,
			Message:   err.Error(),
		})
		return GetGeoDBStatus(homeDir), err
	}
	report(model.GeoDBProgress{Stage: "done", DoneFiles: total, Percent: 100})
	return GetGeoDBStatus(homeDir), nil
}

func downloadWithFallback(
	ctx context.Context,
	client *http.Client,
	dir string,
	spec geoDBSpec,
	onBytes func(downloaded, total int64),
) error {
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
		size := resp.ContentLength
		if onBytes != nil {
			onBytes(0, size)
		}
		f, err := os.Create(tmp)
		if err != nil {
			_ = resp.Body.Close()
			return fmt.Errorf("create temp %s: %w", spec.name, err)
		}
		_, copyErr := copyWithProgress(io.LimitReader(resp.Body, 128<<20), f, size, onBytes)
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

// copyWithProgress copies r into w while invoking onBytes with throttled progress updates.
func copyWithProgress(r io.Reader, w io.Writer, total int64, onBytes func(downloaded, total int64)) (int64, error) {
	const progressInterval = 120 * time.Millisecond
	buf := make([]byte, 64*1024)
	var written int64
	lastEmit := time.Time{}
	for {
		n, readErr := r.Read(buf)
		if n > 0 {
			nw, writeErr := w.Write(buf[:n])
			written += int64(nw)
			if writeErr != nil {
				return written, writeErr
			}
			if nw != n {
				return written, io.ErrShortWrite
			}
			if onBytes != nil && (lastEmit.IsZero() || time.Since(lastEmit) >= progressInterval) {
				onBytes(written, total)
				lastEmit = time.Now()
			}
		}
		if readErr != nil {
			if readErr == io.EOF {
				break
			}
			return written, readErr
		}
	}
	if onBytes != nil {
		onBytes(written, total)
	}
	return written, nil
}
