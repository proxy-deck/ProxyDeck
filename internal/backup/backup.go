package backup

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"proxydeck/internal/model"
)

const (
	EnvelopeVersion  = 1
	FilePrefix       = "proxydeck-backup-"
	FileSuffix       = ".json"
	DefaultICloudDir = "ProxyDeck/backups"
	DefaultS3Prefix  = "proxydeck/backups"
)

// Provider implements remote backup storage operations.
type Provider interface {
	Test(ctx context.Context) error
	Upload(ctx context.Context, name string, data []byte) (model.BackupSnapshotInfo, error)
	List(ctx context.Context) ([]model.BackupSnapshotInfo, error)
	Download(ctx context.Context, key string) ([]byte, error)
	Delete(ctx context.Context, key string) error
}

// NewProvider returns a Provider for the given BackupTarget.
func NewProvider(target model.BackupTarget) (Provider, error) {
	switch strings.ToLower(strings.TrimSpace(target.Provider)) {
	case model.BackupProviderICloud:
		return NewICloudProvider(target.ICloudSubdir)
	case model.BackupProviderS3:
		return NewS3Provider(S3Config{
			Endpoint:  target.S3Endpoint,
			Region:    target.S3Region,
			Bucket:    target.S3Bucket,
			Prefix:    target.S3Prefix,
			AccessKey: target.S3AccessKey,
			SecretKey: target.S3SecretKey,
			PathStyle: target.S3PathStyle,
		})
	default:
		return nil, fmt.Errorf("不支持的备份类型：%s", target.Provider)
	}
}

// EnvironmentInfo inspects host support for backup providers.
func EnvironmentInfo() model.BackupEnvironmentInfo {
	root, available := DetectICloudRoot()
	return model.BackupEnvironmentInfo{
		OS:              runtime.GOOS,
		ICloudAvailable: available,
		ICloudRoot:      root,
	}
}

// DetectICloudRoot returns the macOS iCloud Drive root path and whether it exists.
func DetectICloudRoot() (string, bool) {
	if runtime.GOOS != "darwin" {
		return "", false
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "", false
	}
	root := filepath.Join(home, "Library", "Mobile Documents", "com~apple~CloudDocs")
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return root, false
	}
	return root, true
}

// SnapshotFileName builds a sortable backup filename for the given time.
func SnapshotFileName(t time.Time) string {
	return FilePrefix + t.UTC().Format("20060102-150405") + FileSuffix
}

// stripLatencyData returns a copy of cfg without ephemeral proxy latency test results.
func stripLatencyData(cfg model.Config) model.Config {
	if len(cfg.Proxies) > 0 {
		proxies := make([]model.ProxyNode, len(cfg.Proxies))
		copy(proxies, cfg.Proxies)
		for i := range proxies {
			proxies[i].Latency = 0
			proxies[i].LastTestedAt = 0
			proxies[i].LastError = ""
			proxies[i].Status = "unknown"
		}
		cfg.Proxies = proxies
	}
	return cfg
}

// EncodeEnvelope wraps a Config document into a JSON backup payload.
// Ephemeral latency test fields are stripped before encoding.
func EncodeEnvelope(cfg model.Config, now time.Time) ([]byte, error) {
	host, _ := os.Hostname()
	env := model.BackupEnvelope{
		Version:   EnvelopeVersion,
		App:       "ProxyDeck",
		CreatedAt: now.UTC().Format(time.RFC3339),
		Device:    host,
		Config:    stripLatencyData(cfg),
	}
	return json.MarshalIndent(env, "", "  ")
}

// DecodeEnvelope parses a JSON backup payload and returns the embedded Config.
// It also tolerates raw Config JSON files without an envelope wrapper.
func DecodeEnvelope(data []byte) (model.BackupEnvelope, error) {
	if len(strings.TrimSpace(string(data))) == 0 {
		return model.BackupEnvelope{}, errors.New("备份文件内容为空")
	}
	var env model.BackupEnvelope
	if err := json.Unmarshal(data, &env); err == nil && env.Version > 0 && env.App != "" {
		return env, nil
	}
	var cfg model.Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return model.BackupEnvelope{}, fmt.Errorf("解析备份文件失败：%w", err)
	}
	return model.BackupEnvelope{
		Version: EnvelopeVersion,
		App:     "ProxyDeck",
		Config:  cfg,
	}, nil
}

// PruneSnapshots deletes oldest snapshots exceeding keepCount (when keepCount > 0).
func PruneSnapshots(ctx context.Context, p Provider, keepCount int) {
	if keepCount <= 0 {
		return
	}
	items, err := p.List(ctx)
	if err != nil || len(items) <= keepCount {
		return
	}
	for _, old := range items[keepCount:] {
		_ = p.Delete(ctx, old.Key)
	}
}
