package backup

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"proxydeck/internal/model"
)

// ICloudProvider stores backup snapshots in a subfolder of macOS iCloud Drive.
type ICloudProvider struct {
	root   string
	subdir string
	dir    string
}

// NewICloudProvider creates an iCloud Drive provider rooted at the system CloudDocs folder.
func NewICloudProvider(subdir string) (*ICloudProvider, error) {
	root, available := DetectICloudRoot()
	if !available {
		return nil, errors.New("未检测到 iCloud Drive 目录，请确认已在 macOS 系统设置中登录 iCloud 并开启 iCloud 云盘")
	}
	return newICloudProviderWithRoot(root, subdir)
}

func newICloudProviderWithRoot(root, subdir string) (*ICloudProvider, error) {
	sub := cleanSubdir(subdir)
	if sub == "" {
		sub = DefaultICloudDir
	}
	dir := filepath.Join(root, filepath.FromSlash(sub))
	return &ICloudProvider{
		root:   root,
		subdir: sub,
		dir:    dir,
	}, nil
}

func cleanSubdir(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.ReplaceAll(s, "\\", "/")
	s = strings.Trim(s, "/")
	if s == "" {
		return ""
	}
	parts := strings.Split(s, "/")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" || p == "." || p == ".." {
			continue
		}
		out = append(out, p)
	}
	return strings.Join(out, "/")
}

func (p *ICloudProvider) Test(_ context.Context) error {
	if err := os.MkdirAll(p.dir, 0o755); err != nil {
		return fmt.Errorf("创建 iCloud 目录失败：%w", err)
	}
	probe := filepath.Join(p.dir, ".proxydeck-write-test")
	if err := os.WriteFile(probe, []byte("ok"), 0o600); err != nil {
		return fmt.Errorf("写入 iCloud 目录失败：%w", err)
	}
	_ = os.Remove(probe)
	return nil
}

func (p *ICloudProvider) Upload(_ context.Context, name string, data []byte) (model.BackupSnapshotInfo, error) {
	if err := os.MkdirAll(p.dir, 0o755); err != nil {
		return model.BackupSnapshotInfo{}, fmt.Errorf("创建 iCloud 备份目录失败：%w", err)
	}
	base := filepath.Base(strings.TrimSpace(name))
	if base == "" || base == "." || base == ".." {
		base = SnapshotFileName(time.Now())
	}
	target := filepath.Join(p.dir, base)
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return model.BackupSnapshotInfo{}, fmt.Errorf("写入临时备份文件失败：%w", err)
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		return model.BackupSnapshotInfo{}, fmt.Errorf("提交备份文件到 iCloud 失败：%w", err)
	}
	return model.BackupSnapshotInfo{
		Key:       base,
		Name:      base,
		SizeBytes: int64(len(data)),
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}, nil
}

func (p *ICloudProvider) List(_ context.Context) ([]model.BackupSnapshotInfo, error) {
	entries, err := os.ReadDir(p.dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return []model.BackupSnapshotInfo{}, nil
		}
		return nil, fmt.Errorf("读取 iCloud 备份目录失败：%w", err)
	}
	items := make([]model.BackupSnapshotInfo, 0, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		if !strings.HasSuffix(strings.ToLower(name), FileSuffix) || strings.HasPrefix(name, ".") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		item := model.BackupSnapshotInfo{
			Key:       name,
			Name:      name,
			SizeBytes: info.Size(),
			CreatedAt: info.ModTime().UTC().Format(time.RFC3339),
		}
		if raw, err := os.ReadFile(filepath.Join(p.dir, name)); err == nil && len(raw) < 4*1024*1024 {
			var meta struct {
				CreatedAt string `json:"createdAt"`
				Device    string `json:"device"`
			}
			if json.Unmarshal(raw, &meta) == nil {
				if meta.CreatedAt != "" {
					item.CreatedAt = meta.CreatedAt
				}
				item.Device = meta.Device
			}
		}
		items = append(items, item)
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].CreatedAt != items[j].CreatedAt {
			return items[i].CreatedAt > items[j].CreatedAt
		}
		return items[i].Name > items[j].Name
	})
	return items, nil
}

func (p *ICloudProvider) Download(_ context.Context, key string) ([]byte, error) {
	base := filepath.Base(strings.TrimSpace(key))
	if base == "" || base == "." || base == ".." {
		return nil, errors.New("无效的备份文件名")
	}
	data, err := os.ReadFile(filepath.Join(p.dir, base))
	if err != nil {
		return nil, fmt.Errorf("读取 iCloud 备份文件失败：%w", err)
	}
	return data, nil
}

func (p *ICloudProvider) Delete(_ context.Context, key string) error {
	base := filepath.Base(strings.TrimSpace(key))
	if base == "" || base == "." || base == ".." {
		return errors.New("无效的备份文件名")
	}
	if err := os.Remove(filepath.Join(p.dir, base)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("删除 iCloud 备份文件失败：%w", err)
	}
	return nil
}
