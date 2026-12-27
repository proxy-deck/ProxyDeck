package service

import (
	"path/filepath"
	"strings"
	"testing"

	"proxydeck/internal/config"
	"proxydeck/internal/model"
	"proxydeck/internal/storage"
)

func TestBackupServiceMaskingAndEncryption(t *testing.T) {
	dir := t.TempDir()
	db, err := storage.Open(filepath.Join(dir, "proxydeck.db"))
	if err != nil {
		t.Fatalf("storage.Open: %v", err)
	}
	defer func() { _ = db.Close() }()

	store, err := config.NewStoreWithDB(db)
	if err != nil {
		t.Fatalf("config.NewStoreWithDB: %v", err)
	}
	if err := store.Update(func(c *model.Config) error {
		c.Proxies = append(c.Proxies, model.ProxyNode{
			ID:       "p-enc",
			Name:     "EncNode",
			Protocol: "SOCKS5",
			Host:     "example.com",
			Port:     1080,
			Password: "node-password-xyz",
		})
		return nil
	}); err != nil {
		t.Fatalf("store.Update: %v", err)
	}

	svc := NewBackupService(store, db)
	var emitted []model.BackupTarget
	svc.SetEventEmitter(func(name string, data any) {
		if name == "backup:updated" {
			if list, ok := data.([]model.BackupTarget); ok {
				emitted = list
			}
		}
	})

	// 1. Save S3 target with real secret key and encryption password; returned list must be masked.
	saved, err := svc.SaveTarget(model.BackupTarget{
		Name:               "TestS3",
		Provider:           model.BackupProviderS3,
		Enabled:            true,
		S3Bucket:           "bucket",
		S3AccessKey:        "AKIA123",
		S3SecretKey:        "REAL-SECRET-KEY",
		EncryptionPassword: "REAL-ENC-PASSWORD",
	})
	if err != nil {
		t.Fatalf("SaveTarget: %v", err)
	}
	findByName := func(list []model.BackupTarget, name string) (model.BackupTarget, bool) {
		for _, item := range list {
			if item.Name == name {
				return item, true
			}
		}
		return model.BackupTarget{}, false
	}

	gotSaved, ok := findByName(saved, "TestS3")
	if !ok {
		t.Fatalf("saved target TestS3 not found in %+v", saved)
	}
	if gotSaved.S3SecretKey != MaskedSecretSentinel || gotSaved.EncryptionPassword != MaskedSecretSentinel {
		t.Fatalf("expected masked secrets on SaveTarget, got secret=%q enc=%q", gotSaved.S3SecretKey, gotSaved.EncryptionPassword)
	}

	// 2. ListTargets must also mask secrets.
	listed, err := svc.ListTargets()
	if err != nil {
		t.Fatalf("ListTargets: %v", err)
	}
	gotListed, ok := findByName(listed, "TestS3")
	if !ok {
		t.Fatalf("listed target TestS3 not found")
	}
	if gotListed.S3SecretKey != MaskedSecretSentinel || gotListed.EncryptionPassword != MaskedSecretSentinel {
		t.Fatalf("expected masked secrets on ListTargets, got secret=%q enc=%q", gotListed.S3SecretKey, gotListed.EncryptionPassword)
	}

	// 3. Re-saving with MaskedSecretSentinel must preserve real secrets in SQLite.
	updated := gotListed
	updated.Name = "TestS3Renamed"
	if _, err := svc.SaveTarget(updated); err != nil {
		t.Fatalf("SaveTarget rename: %v", err)
	}
	rawTargets, err := db.ListBackupTargets()
	if err != nil {
		t.Fatalf("db.ListBackupTargets: %v", err)
	}
	rawRenamed, ok := findByName(rawTargets, "TestS3Renamed")
	if !ok {
		t.Fatalf("renamed target not found in DB")
	}
	if rawRenamed.S3SecretKey != "REAL-SECRET-KEY" || rawRenamed.EncryptionPassword != "REAL-ENC-PASSWORD" {
		t.Fatalf("re-save with sentinel clobbered real secrets: secret=%q enc=%q", rawRenamed.S3SecretKey, rawRenamed.EncryptionPassword)
	}

	// 4. Event emitter on sync status update must not expose plaintext secrets.
	svc.updateTargetSyncStatus(rawRenamed.ID, "uploaded", "")
	emittedTarget, ok := findByName(emitted, "TestS3Renamed")
	if !ok {
		t.Fatalf("expected backup:updated event containing TestS3Renamed, got %+v", emitted)
	}
	if emittedTarget.S3SecretKey != MaskedSecretSentinel || emittedTarget.EncryptionPassword != MaskedSecretSentinel {
		t.Fatalf("expected masked secrets in backup:updated event, got %+v", emittedTarget)
	}
	if strings.Contains(emittedTarget.S3SecretKey, "REAL") {
		t.Fatalf("plaintext secret leaked in event")
	}
}
