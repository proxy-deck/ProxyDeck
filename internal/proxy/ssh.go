package proxy

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"proxydeck/internal/model"
)

// SSHDialer tunnels TCP traffic over an SSH connection with lazy pooling.
type SSHDialer struct {
	node   model.ProxyNode
	hooks  *OutboundHooks
	mu     sync.Mutex
	client *ssh.Client
}

func NewSSHDialer(node model.ProxyNode, hooks *OutboundHooks) *SSHDialer {
	if hooks == nil {
		hooks = NewOutboundHooks()
	}
	return &SSHDialer{node: node, hooks: hooks}
}

func (d *SSHDialer) ID() string       { return d.node.ID }
func (d *SSHDialer) Name() string     { return d.node.Name }
func (d *SSHDialer) Protocol() string { return "SSH" }
func (d *SSHDialer) SupportUDP() bool { return false }

func (d *SSHDialer) Close() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.client != nil {
		err := d.client.Close()
		d.client = nil
		return err
	}
	return nil
}

func (d *SSHDialer) buildSSHConfig() (*ssh.ClientConfig, error) {
	var authMethods []ssh.AuthMethod
	useKey := strings.EqualFold(d.node.AuthType, "PrivateKey") || d.node.PrivateKeyPath != ""
	if useKey {
		keyPath := d.node.PrivateKeyPath
		if keyPath == "" {
			keyPath = "~/.ssh/id_ed25519"
		}
		if strings.HasPrefix(keyPath, "~/") {
			if home, err := os.UserHomeDir(); err == nil {
				keyPath = filepath.Join(home, keyPath[2:])
			}
		}
		keyBytes, err := os.ReadFile(keyPath)
		if err != nil {
			return nil, fmt.Errorf("read ssh private key %s: %w", keyPath, err)
		}
		var signer ssh.Signer
		if d.node.Password != "" {
			signer, err = ssh.ParsePrivateKeyWithPassphrase(keyBytes, []byte(d.node.Password))
		} else {
			signer, err = ssh.ParsePrivateKey(keyBytes)
		}
		if err != nil {
			return nil, fmt.Errorf("parse ssh private key: %w", err)
		}
		authMethods = append(authMethods, ssh.PublicKeys(signer))
	}
	if d.node.Password != "" {
		authMethods = append(authMethods, ssh.Password(d.node.Password))
	}
	if len(authMethods) == 0 {
		return nil, errors.New("ssh: no password or private key configured")
	}
	user := d.node.Username
	if user == "" {
		user = "root"
	}
	return &ssh.ClientConfig{
		User:            user,
		Auth:            authMethods,
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         15 * time.Second,
	}, nil
}

func (d *SSHDialer) getPooledClient(ctx context.Context) (*ssh.Client, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.client != nil {
		return d.client, nil
	}
	cfg, err := d.buildSSHConfig()
	if err != nil {
		return nil, err
	}
	serverAddr := net.JoinHostPort(d.node.Host, strconv.Itoa(d.node.Port))
	rawConn, err := d.hooks.DialContext(ctx, "tcp", serverAddr)
	if err != nil {
		return nil, fmt.Errorf("ssh dial %s: %w", serverAddr, err)
	}
	c, chans, reqs, err := ssh.NewClientConn(rawConn, serverAddr, cfg)
	if err != nil {
		_ = rawConn.Close()
		return nil, fmt.Errorf("ssh handshake %s: %w", serverAddr, err)
	}
	d.client = ssh.NewClient(c, chans, reqs)
	return d.client, nil
}

func (d *SSHDialer) resetClient(target *ssh.Client) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.client == target {
		_ = d.client.Close()
		d.client = nil
	}
}

func (d *SSHDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	if strings.HasPrefix(network, "udp") {
		return nil, errors.New("ssh proxy does not support UDP")
	}
	client, err := d.getPooledClient(ctx)
	if err != nil {
		return nil, err
	}
	conn, err := client.DialContext(ctx, "tcp", addr)
	if err != nil {
		// Retry once with a fresh SSH connection in case the pooled session dropped.
		d.resetClient(client)
		client, err = d.getPooledClient(ctx)
		if err != nil {
			return nil, err
		}
		return client.DialContext(ctx, "tcp", addr)
	}
	return conn, nil
}

func (d *SSHDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	if strings.HasPrefix(network, "udp") {
		return nil, errors.New("ssh proxy does not support UDP")
	}
	if upstream == nil {
		return d.DialContext(ctx, network, addr)
	}
	cfg, err := d.buildSSHConfig()
	if err != nil {
		return nil, err
	}
	serverAddr := net.JoinHostPort(d.node.Host, strconv.Itoa(d.node.Port))
	rawConn, err := upstream(ctx, "tcp", serverAddr)
	if err != nil {
		return nil, fmt.Errorf("ssh chain dial %s: %w", serverAddr, err)
	}
	c, chans, reqs, err := ssh.NewClientConn(rawConn, serverAddr, cfg)
	if err != nil {
		_ = rawConn.Close()
		return nil, fmt.Errorf("ssh chain handshake %s: %w", serverAddr, err)
	}
	client := ssh.NewClient(c, chans, reqs)
	conn, err := client.DialContext(ctx, "tcp", addr)
	if err != nil {
		_ = client.Close()
		return nil, err
	}
	return &sshScopedConn{Conn: conn, client: client}, nil
}

func (d *SSHDialer) ListenPacket(context.Context, string) (net.PacketConn, error) {
	return nil, errors.New("ssh proxy does not support UDP")
}

type sshScopedConn struct {
	net.Conn
	client *ssh.Client
}

func (c *sshScopedConn) Close() error {
	err := c.Conn.Close()
	_ = c.client.Close()
	return err
}
