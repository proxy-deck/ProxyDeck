package backup

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"golang.org/x/crypto/scrypt"

	"proxydeck/internal/model"
)

const (
	backupKDFScrypt = "scrypt"
	defaultScryptN  = 1 << 15
	defaultScryptR  = 8
	defaultScryptP  = 1
	scryptKeyLen    = 32
)

// EncryptedEnvelope wraps an AES-256-GCM encrypted backup payload derived via scrypt.
type EncryptedEnvelope struct {
	Version    int    `json:"version"`
	App        string `json:"app"`
	Encrypted  bool   `json:"encrypted"`
	KDF        string `json:"kdf"`
	N          int    `json:"n"`
	R          int    `json:"r"`
	P          int    `json:"p"`
	Salt       string `json:"salt"`
	Nonce      string `json:"nonce"`
	Ciphertext string `json:"ciphertext"`
}

// EncodeEnvelopeEncrypted serializes cfg as a JSON backup envelope and encrypts it
// with AES-256-GCM (key derived via scrypt) when password is non-empty.
func EncodeEnvelopeEncrypted(cfg model.Config, now time.Time, password string) ([]byte, error) {
	plain, err := EncodeEnvelope(cfg, now)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(password) == "" {
		return plain, nil
	}

	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return nil, fmt.Errorf("generate backup salt: %w", err)
	}
	key, err := scrypt.Key([]byte(password), salt, defaultScryptN, defaultScryptR, defaultScryptP, scryptKeyLen)
	if err != nil {
		return nil, fmt.Errorf("derive backup encryption key: %w", err)
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("init backup cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("init backup gcm: %w", err)
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return nil, fmt.Errorf("generate backup nonce: %w", err)
	}
	ciphertext := gcm.Seal(nil, nonce, plain, nil)

	enc := EncryptedEnvelope{
		Version:    EnvelopeVersion,
		App:        "ProxyDeck",
		Encrypted:  true,
		KDF:        backupKDFScrypt,
		N:          defaultScryptN,
		R:          defaultScryptR,
		P:          defaultScryptP,
		Salt:       base64.StdEncoding.EncodeToString(salt),
		Nonce:      base64.StdEncoding.EncodeToString(nonce),
		Ciphertext: base64.StdEncoding.EncodeToString(ciphertext),
	}
	return json.MarshalIndent(enc, "", "  ")
}

// DecodeEnvelopeWithPassword decrypts an EncryptedEnvelope (if encrypted) using password
// and decodes the inner BackupEnvelope. Plaintext snapshots remain backwards-compatible.
func DecodeEnvelopeWithPassword(data []byte, password string) (model.BackupEnvelope, error) {
	if len(strings.TrimSpace(string(data))) == 0 {
		return model.BackupEnvelope{}, errors.New("备份文件内容为空")
	}
	var enc EncryptedEnvelope
	if err := json.Unmarshal(data, &enc); err == nil && enc.Encrypted && enc.Ciphertext != "" {
		if strings.TrimSpace(password) == "" {
			return model.BackupEnvelope{}, errors.New("该备份已加密，请先在备份目标中填写加密密码后再还原")
		}
		if enc.KDF != backupKDFScrypt {
			return model.BackupEnvelope{}, fmt.Errorf("不支持的备份加密算法：%s", enc.KDF)
		}
		if !isValidScryptN(enc.N) || enc.R < 1 || enc.R > 32 || enc.P < 1 || enc.P > 16 {
			return model.BackupEnvelope{}, errors.New("非法的备份 KDF 参数")
		}
		salt, err := base64.StdEncoding.DecodeString(enc.Salt)
		if err != nil || len(salt) == 0 {
			return model.BackupEnvelope{}, errors.New("非法的备份加密盐值")
		}
		nonce, err := base64.StdEncoding.DecodeString(enc.Nonce)
		if err != nil || len(nonce) == 0 {
			return model.BackupEnvelope{}, errors.New("非法的备份加密随机数")
		}
		ciphertext, err := base64.StdEncoding.DecodeString(enc.Ciphertext)
		if err != nil || len(ciphertext) == 0 {
			return model.BackupEnvelope{}, errors.New("非法的备份密文数据")
		}
		key, err := scrypt.Key([]byte(password), salt, enc.N, enc.R, enc.P, scryptKeyLen)
		if err != nil {
			return model.BackupEnvelope{}, fmt.Errorf("派生解密密钥失败：%w", err)
		}
		block, err := aes.NewCipher(key)
		if err != nil {
			return model.BackupEnvelope{}, fmt.Errorf("初始化解密器失败：%w", err)
		}
		gcm, err := cipher.NewGCM(block)
		if err != nil {
			return model.BackupEnvelope{}, fmt.Errorf("初始化 GCM 失败：%w", err)
		}
		if len(nonce) != gcm.NonceSize() {
			return model.BackupEnvelope{}, errors.New("非法的备份加密 nonce 长度")
		}
		plain, err := gcm.Open(nil, nonce, ciphertext, nil)
		if err != nil {
			return model.BackupEnvelope{}, errors.New("备份解密失败，请检查加密密码是否正确")
		}
		return DecodeEnvelope(plain)
	}
	return DecodeEnvelope(data)
}

func isValidScryptN(n int) bool {
	if n < 1024 || n > 1<<20 {
		return false
	}
	return n&(n-1) == 0
}
