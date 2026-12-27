package model

// Backup provider identifiers.
const (
	BackupProviderICloud = "icloud"
	BackupProviderS3     = "s3"
)

// BackupTarget represents a configured cloud backup destination.
type BackupTarget struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Provider   string `json:"provider"` // "icloud" | "s3"
	Enabled    bool   `json:"enabled"`
	AutoSync   bool   `json:"autoSync"`
	Configured bool   `json:"configured"`

	// iCloud Drive options
	ICloudSubdir string `json:"icloudSubdir,omitempty"`

	// S3-compatible options (AWS S3, Cloudflare R2, Tencent COS, Aliyun OSS, MinIO, etc.)
	S3Endpoint  string `json:"s3Endpoint,omitempty"`
	S3Region    string `json:"s3Region,omitempty"`
	S3Bucket    string `json:"s3Bucket,omitempty"`
	S3Prefix    string `json:"s3Prefix,omitempty"`
	S3AccessKey string `json:"s3AccessKey,omitempty"`
	S3SecretKey        string `json:"s3SecretKey,omitempty"`
	S3PathStyle        bool   `json:"s3PathStyle,omitempty"`
	EncryptionPassword string `json:"encryptionPassword,omitempty"`

	// Retention & sync status metadata
	KeepCount      int    `json:"keepCount,omitempty"`
	LastSyncAt     string `json:"lastSyncAt,omitempty"`
	LastSyncAction string `json:"lastSyncAction,omitempty"` // "uploaded" | "restored" | "error"
	LastSyncError  string `json:"lastSyncError,omitempty"`
}

// BackupSnapshotInfo describes a remote backup file stored in iCloud or S3.
type BackupSnapshotInfo struct {
	Key       string `json:"key"`
	Name      string `json:"name"`
	SizeBytes int64  `json:"sizeBytes"`
	CreatedAt string `json:"createdAt"`
	Device    string `json:"device,omitempty"`
}

// BackupEnvelope is the JSON payload stored in each remote backup file.
type BackupEnvelope struct {
	Version   int    `json:"version"`
	App       string `json:"app"`
	CreatedAt string `json:"createdAt"`
	Device    string `json:"device,omitempty"`
	Note      string `json:"note,omitempty"`
	Config    Config `json:"config"`
}

// BackupEnvironmentInfo reports platform availability for backup providers.
type BackupEnvironmentInfo struct {
	OS              string `json:"os"`
	ICloudAvailable bool   `json:"icloudAvailable"`
	ICloudRoot      string `json:"icloudRoot,omitempty"`
}
