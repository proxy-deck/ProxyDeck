package backup

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strings"
	"time"

	"proxydeck/internal/model"
)

// S3Config configures an S3-compatible object storage backup target.
type S3Config struct {
	Endpoint  string
	Region    string
	Bucket    string
	Prefix    string
	AccessKey string
	SecretKey string
	PathStyle bool
}

// S3Provider implements backup storage over any S3-compatible API using AWS SigV4.
type S3Provider struct {
	cfg    S3Config
	base   *url.URL
	client *http.Client
}

// NewS3Provider validates cfg and creates an S3Provider.
func NewS3Provider(cfg S3Config) (*S3Provider, error) {
	cfg.Endpoint = strings.TrimSpace(cfg.Endpoint)
	cfg.Region = strings.TrimSpace(cfg.Region)
	cfg.Bucket = strings.TrimSpace(cfg.Bucket)
	cfg.Prefix = cleanSubdir(cfg.Prefix)
	cfg.AccessKey = strings.TrimSpace(cfg.AccessKey)
	cfg.SecretKey = strings.TrimSpace(cfg.SecretKey)

	if cfg.Bucket == "" {
		return nil, errors.New("请填写 S3 存储桶名称（Bucket）")
	}
	if cfg.AccessKey == "" || cfg.SecretKey == "" {
		return nil, errors.New("请填写 Access Key 与 Secret Key")
	}
	if cfg.Region == "" {
		cfg.Region = "us-east-1"
	}
	if cfg.Endpoint == "" {
		cfg.Endpoint = fmt.Sprintf("https://s3.%s.amazonaws.com", cfg.Region)
	}
	if !strings.Contains(cfg.Endpoint, "://") {
		cfg.Endpoint = "https://" + cfg.Endpoint
	}
	parsed, err := url.Parse(cfg.Endpoint)
	if err != nil || parsed.Host == "" {
		return nil, fmt.Errorf("无效的 S3 Endpoint：%s", cfg.Endpoint)
	}
	return &S3Provider{
		cfg:    cfg,
		base:   parsed,
		client: &http.Client{Timeout: 30 * time.Second},
	}, nil
}

func (p *S3Provider) objectKey(name string) string {
	name = strings.TrimLeft(strings.TrimSpace(name), "/")
	if p.cfg.Prefix == "" {
		return name
	}
	if strings.HasPrefix(name, p.cfg.Prefix+"/") {
		return name
	}
	return p.cfg.Prefix + "/" + name
}

func (p *S3Provider) buildURL(objectKey string, query url.Values) (*url.URL, string) {
	u := *p.base
	basePath := strings.TrimRight(u.Path, "/")
	keyPath := strings.TrimLeft(objectKey, "/")

	var host string
	if p.cfg.PathStyle {
		host = u.Host
		if keyPath == "" {
			u.Path = basePath + "/" + p.cfg.Bucket
		} else {
			u.Path = basePath + "/" + p.cfg.Bucket + "/" + keyPath
		}
	} else {
		host = p.cfg.Bucket + "." + u.Host
		u.Host = host
		if keyPath == "" {
			u.Path = basePath + "/"
		} else {
			u.Path = basePath + "/" + keyPath
		}
	}
	if len(query) > 0 {
		u.RawQuery = query.Encode()
	} else {
		u.RawQuery = ""
	}
	return &u, host
}

func (p *S3Provider) signRequest(req *http.Request, payload []byte, host string, now time.Time) {
	amzDate := now.UTC().Format("20060102T150405Z")
	dateStamp := now.UTC().Format("20060102")

	payloadHashSum := sha256.Sum256(payload)
	payloadHash := hex.EncodeToString(payloadHashSum[:])

	req.Host = host
	req.Header.Set("Host", host)
	req.Header.Set("X-Amz-Date", amzDate)
	req.Header.Set("X-Amz-Content-Sha256", payloadHash)

	canonicalURI := encodeS3Path(req.URL.Path)
	canonicalQuery := encodeS3Query(req.URL.Query())

	canonicalHeaders := fmt.Sprintf("host:%s\nx-amz-content-sha256:%s\nx-amz-date:%s\n", host, payloadHash, amzDate)
	signedHeaders := "host;x-amz-content-sha256;x-amz-date"

	canonicalRequest := strings.Join([]string{
		req.Method,
		canonicalURI,
		canonicalQuery,
		canonicalHeaders,
		signedHeaders,
		payloadHash,
	}, "\n")

	crHash := sha256.Sum256([]byte(canonicalRequest))
	scope := fmt.Sprintf("%s/%s/s3/aws4_request", dateStamp, p.cfg.Region)
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		amzDate,
		scope,
		hex.EncodeToString(crHash[:]),
	}, "\n")

	kDate := hmacSHA256([]byte("AWS4"+p.cfg.SecretKey), dateStamp)
	kRegion := hmacSHA256(kDate, p.cfg.Region)
	kService := hmacSHA256(kRegion, "s3")
	kSigning := hmacSHA256(kService, "aws4_request")
	signature := hex.EncodeToString(hmacSHA256(kSigning, stringToSign))

	auth := fmt.Sprintf(
		"AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		p.cfg.AccessKey, scope, signedHeaders, signature,
	)
	req.Header.Set("Authorization", auth)
}

func (p *S3Provider) do(ctx context.Context, method, key string, query url.Values, body []byte, contentType string) (*http.Response, error) {
	u, host := p.buildURL(key, query)
	var bodyReader io.Reader
	if len(body) > 0 {
		bodyReader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, u.String(), bodyReader)
	if err != nil {
		return nil, err
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	p.signRequest(req, body, host, time.Now())
	return p.client.Do(req)
}

func (p *S3Provider) Test(ctx context.Context) error {
	q := url.Values{}
	q.Set("list-type", "2")
	q.Set("max-keys", "1")
	if p.cfg.Prefix != "" {
		q.Set("prefix", p.cfg.Prefix+"/")
	}
	resp, err := p.do(ctx, http.MethodGet, "", q, nil, "")
	if err != nil {
		return fmt.Errorf("连接 S3 存储桶失败：%w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return nil
	}
	msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
	return fmt.Errorf("S3 连接测试失败（HTTP %d）：%s", resp.StatusCode, strings.TrimSpace(string(msg)))
}

func (p *S3Provider) Upload(ctx context.Context, name string, data []byte) (model.BackupSnapshotInfo, error) {
	base := path.Base(strings.TrimSpace(name))
	if base == "" || base == "." || base == "/" {
		base = SnapshotFileName(time.Now())
	}
	key := p.objectKey(base)
	resp, err := p.do(ctx, http.MethodPut, key, nil, data, "application/json")
	if err != nil {
		return model.BackupSnapshotInfo{}, fmt.Errorf("上传备份到 S3 失败：%w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return model.BackupSnapshotInfo{}, fmt.Errorf("S3 上传失败（HTTP %d）：%s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return model.BackupSnapshotInfo{
		Key:       key,
		Name:      base,
		SizeBytes: int64(len(data)),
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}, nil
}

type listBucketResultV2 struct {
	Contents []struct {
		Key          string `xml:"Key"`
		LastModified string `xml:"LastModified"`
		Size         int64  `xml:"Size"`
	} `xml:"Contents"`
}

const (
	maxS3ListBytes     int64 = 16 << 20 // 16 MiB
	maxS3DownloadBytes int64 = 64 << 20 // 64 MiB
)

func (p *S3Provider) validateKey(key string) error {
	k := strings.TrimSpace(key)
	if k == "" {
		return errors.New("备份对象 Key 不能为空")
	}
	for _, seg := range strings.Split(k, "/") {
		if seg == ".." {
			return errors.New("非法的备份对象 Key")
		}
	}
	if p.cfg.Prefix != "" && !strings.HasPrefix(k, p.cfg.Prefix+"/") {
		return errors.New("备份对象 Key 超出配置的 Prefix 范围")
	}
	return nil
}

func (p *S3Provider) List(ctx context.Context) ([]model.BackupSnapshotInfo, error) {
	q := url.Values{}
	q.Set("list-type", "2")
	q.Set("max-keys", "100")
	if p.cfg.Prefix != "" {
		q.Set("prefix", p.cfg.Prefix+"/")
	}
	resp, err := p.do(ctx, http.MethodGet, "", q, nil, "")
	if err != nil {
		return nil, fmt.Errorf("获取 S3 备份列表失败：%w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return nil, fmt.Errorf("S3 列表查询失败（HTTP %d）：%s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxS3ListBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > maxS3ListBytes {
		return nil, errors.New("S3 列表响应过大")
	}
	var parsed listBucketResultV2
	if err := xml.Unmarshal(raw, &parsed); err != nil {
		return nil, fmt.Errorf("解析 S3 列表响应失败：%w", err)
	}
	items := make([]model.BackupSnapshotInfo, 0, len(parsed.Contents))
	for _, obj := range parsed.Contents {
		if !strings.HasSuffix(strings.ToLower(obj.Key), FileSuffix) {
			continue
		}
		items = append(items, model.BackupSnapshotInfo{
			Key:       obj.Key,
			Name:      path.Base(obj.Key),
			SizeBytes: obj.Size,
			CreatedAt: obj.LastModified,
		})
	}
	sort.Slice(items, func(i, j int) bool {
		if items[i].CreatedAt != items[j].CreatedAt {
			return items[i].CreatedAt > items[j].CreatedAt
		}
		return items[i].Name > items[j].Name
	})
	return items, nil
}

func (p *S3Provider) Download(ctx context.Context, key string) ([]byte, error) {
	if err := p.validateKey(key); err != nil {
		return nil, err
	}
	resp, err := p.do(ctx, http.MethodGet, key, nil, nil, "")
	if err != nil {
		return nil, fmt.Errorf("从 S3 下载备份失败：%w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return nil, fmt.Errorf("S3 下载失败（HTTP %d）：%s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxS3DownloadBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxS3DownloadBytes {
		return nil, errors.New("备份文件超出 64 MiB 限制")
	}
	return data, nil
}

func (p *S3Provider) Delete(ctx context.Context, key string) error {
	if err := p.validateKey(key); err != nil {
		return err
	}
	resp, err := p.do(ctx, http.MethodDelete, key, nil, nil, "")
	if err != nil {
		return fmt.Errorf("删除 S3 备份失败：%w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("S3 删除失败（HTTP %d）：%s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return nil
}

func hmacSHA256(key []byte, data string) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(data))
	return mac.Sum(nil)
}

func awsEncode(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func encodeS3Path(p string) string {
	if p == "" {
		return "/"
	}
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	segs := strings.Split(p, "/")
	for i, seg := range segs {
		segs[i] = awsEncode(seg)
	}
	return strings.Join(segs, "/")
}

func encodeS3Query(q url.Values) string {
	if len(q) == 0 {
		return ""
	}
	keys := make([]string, 0, len(q))
	for k := range q {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		vals := append([]string(nil), q[k]...)
		sort.Strings(vals)
		for _, v := range vals {
			parts = append(parts, awsEncode(k)+"="+awsEncode(v))
		}
	}
	return strings.Join(parts, "&")
}
