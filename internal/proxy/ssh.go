package proxy

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/ssh"

	"proxydeck/internal/model"
)

// DefaultSSHTimeout is the default connection and handshake timeout for SSH nodes.
const DefaultSSHTimeout = 30 * time.Second

const (
	defaultSSHKeepaliveInterval = 25 * time.Second
	defaultSSHKeepaliveTimeout  = 10 * time.Second
	sshDirectPoolKey            = "direct"
)

type sshPoolEntry struct {
	mu            sync.Mutex
	retired       atomic.Bool
	client        *ssh.Client
	upstreamTrace *DialTrace
	cancelKA      context.CancelFunc

	dialCancelMu sync.Mutex
	cancelDial   context.CancelFunc
}

func (e *sshPoolEntry) setDialCancel(cancel context.CancelFunc) {
	e.dialCancelMu.Lock()
	e.cancelDial = cancel
	e.dialCancelMu.Unlock()
}

func (e *sshPoolEntry) abortDial() {
	e.dialCancelMu.Lock()
	cancel := e.cancelDial
	e.dialCancelMu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (e *sshPoolEntry) closeAndRetire() error {
	e.retired.Store(true)
	e.abortDial()
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.cancelKA != nil {
		e.cancelKA()
		e.cancelKA = nil
	}
	var err error
	if e.client != nil {
		err = e.client.Close()
		e.client = nil
	}
	e.upstreamTrace = nil
	return err
}

// SSHDialer tunnels TCP traffic over persistent multiplexed SSH connections.
// Both direct connections and chained connections (keyed by upstream route) are
// pooled and kept alive with SSH keepalive probes so subsequent TCP streams
// open lightweight direct-tcpip channels without repeating SSH handshakes.
type SSHDialer struct {
	node              model.ProxyNode
	hooks             *OutboundHooks
	keepaliveInterval time.Duration
	keepaliveTimeout  time.Duration

	mu     sync.Mutex
	name   string
	closed bool
	pools  map[string]*sshPoolEntry
}

func NewSSHDialer(node model.ProxyNode, hooks *OutboundHooks) *SSHDialer {
	if hooks == nil {
		hooks = NewOutboundHooks()
	}
	return &SSHDialer{
		node:              node,
		hooks:             hooks,
		keepaliveInterval: defaultSSHKeepaliveInterval,
		keepaliveTimeout:  defaultSSHKeepaliveTimeout,
		name:              node.Name,
		pools:             make(map[string]*sshPoolEntry),
	}
}

func (d *SSHDialer) ID() string { return d.node.ID }
func (d *SSHDialer) Name() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.name
}
func (d *SSHDialer) Protocol() string { return "SSH" }
func (d *SSHDialer) SupportUDP() bool { return false }

// UpdateName updates the displayed node name without disturbing pooled SSH sessions.
func (d *SSHDialer) UpdateName(name string) {
	d.mu.Lock()
	d.name = name
	d.mu.Unlock()
}

// ConfigEqual reports whether other has identical SSH connection parameters,
// allowing Registry.Rebuild to preserve active pooled SSH sessions across
// unrelated config updates or latency probes.
func (d *SSHDialer) ConfigEqual(other model.ProxyNode) bool {
	if !strings.EqualFold(d.node.Protocol, other.Protocol) {
		return false
	}
	if d.node.Host != other.Host ||
		d.node.Port != other.Port ||
		d.node.Username != other.Username ||
		d.node.Password != other.Password ||
		!strings.EqualFold(d.node.AuthType, other.AuthType) ||
		d.node.PrivateKeyPath != other.PrivateKeyPath ||
		d.node.Raw != other.Raw {
		return false
	}
	return sshNodeTimeoutSec(d.node) == sshNodeTimeoutSec(other)
}

func sshNodeTimeoutSec(n model.ProxyNode) int {
	if n.Extra != nil && n.Extra.TimeoutSec > 0 {
		return n.Extra.TimeoutSec
	}
	return 0
}

// ActivePoolCount returns the number of currently connected pooled SSH sessions.
func (d *SSHDialer) ActivePoolCount() int {
	d.mu.Lock()
	entries := make([]*sshPoolEntry, 0, len(d.pools))
	for _, e := range d.pools {
		entries = append(entries, e)
	}
	d.mu.Unlock()

	count := 0
	for _, e := range entries {
		e.mu.Lock()
		if e.client != nil {
			count++
		}
		e.mu.Unlock()
	}
	return count
}

// ResetPools closes all active pooled SSH sessions without closing the dialer,
// allowing subsequent dials to lazily re-establish connections (e.g. after TUN bind changes).
func (d *SSHDialer) ResetPools() {
	d.mu.Lock()
	entries := make([]*sshPoolEntry, 0, len(d.pools))
	for k, e := range d.pools {
		entries = append(entries, e)
		delete(d.pools, k)
	}
	d.mu.Unlock()

	for _, e := range entries {
		_ = e.closeAndRetire()
	}
}

// PrunePoolsMatching closes and removes chained SSH pool entries whose upstream
// route references any modified/deleted node or graph ID.
func (d *SSHDialer) PrunePoolsMatching(changedNodes, affectedGraphs map[string]bool) {
	if len(changedNodes) == 0 && len(affectedGraphs) == 0 {
		return
	}
	d.mu.Lock()
	var toClose []*sshPoolEntry
	for k, e := range d.pools {
		if k == sshDirectPoolKey {
			continue
		}
		if poolKeyAffected(k, changedNodes, affectedGraphs) {
			toClose = append(toClose, e)
			delete(d.pools, k)
		}
	}
	d.mu.Unlock()

	for _, e := range toClose {
		_ = e.closeAndRetire()
	}
}

func poolKeyAffected(poolKey string, changedNodes, affectedGraphs map[string]bool) bool {
	for _, seg := range strings.Split(poolKey, "|") {
		switch {
		case strings.HasPrefix(seg, "node:"):
			if changedNodes[strings.TrimPrefix(seg, "node:")] {
				return true
			}
		case strings.HasPrefix(seg, "graph:"):
			if affectedGraphs[strings.TrimPrefix(seg, "graph:")] {
				return true
			}
		case strings.HasPrefix(seg, "lb:"):
			if affectedGraphs[strings.TrimPrefix(seg, "lb:")] {
				return true
			}
		}
	}
	return false
}

func (d *SSHDialer) Close() error {
	d.mu.Lock()
	d.closed = true
	entries := make([]*sshPoolEntry, 0, len(d.pools))
	for k, e := range d.pools {
		entries = append(entries, e)
		delete(d.pools, k)
	}
	d.mu.Unlock()

	var firstErr error
	for _, e := range entries {
		if err := e.closeAndRetire(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// ListLocalSSHKeys returns absolute paths of likely SSH private key files found in ~/.ssh.
func ListLocalSSHKeys() []string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return nil
	}
	sshDir := filepath.Join(home, ".ssh")
	entries, err := os.ReadDir(sshDir)
	if err != nil {
		return nil
	}
	skipNames := map[string]bool{
		"config":          true,
		"known_hosts":     true,
		"known_hosts.old": true,
		"authorized_keys": true,
		"environment":     true,
	}
	preferredOrder := []string{"id_ed25519", "id_ecdsa", "id_rsa", "id_dsa"}
	found := make(map[string]string, len(entries))
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		name := entry.Name()
		lower := strings.ToLower(name)
		if strings.HasSuffix(lower, ".pub") || strings.HasPrefix(lower, "known_hosts") || strings.HasPrefix(lower, "config.") || skipNames[lower] {
			continue
		}
		fullPath := filepath.Join(sshDir, name)
		info, err := os.Stat(fullPath)
		if err != nil || info.IsDir() {
			continue
		}
		found[name] = fullPath
	}

	var keys []string
	added := make(map[string]bool, len(found))
	for _, name := range preferredOrder {
		if p, ok := found[name]; ok {
			keys = append(keys, p)
			added[name] = true
		}
	}
	for _, entry := range entries {
		name := entry.Name()
		if added[name] {
			continue
		}
		if p, ok := found[name]; ok {
			keys = append(keys, p)
		}
	}
	return keys
}

// ExpandSSHKeyPath expands leading ~ against the current user's home directory.
// When raw is empty, it returns the first discovered local SSH key if available.
func ExpandSSHKeyPath(raw string) string {
	keyPath := strings.TrimSpace(raw)
	if keyPath == "" {
		if keys := ListLocalSSHKeys(); len(keys) > 0 {
			return keys[0]
		}
		keyPath = "~/.ssh/id_ed25519"
	}
	if keyPath == "~" {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			return home
		}
		return keyPath
	}
	if strings.HasPrefix(keyPath, "~/") || strings.HasPrefix(keyPath, `~\`) {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			return filepath.Join(home, keyPath[2:])
		}
	}
	return keyPath
}

func (d *SSHDialer) timeout() time.Duration {
	if d.node.Extra != nil && d.node.Extra.TimeoutSec > 0 {
		return time.Duration(d.node.Extra.TimeoutSec) * time.Second
	}
	return DefaultSSHTimeout
}

func (d *SSHDialer) buildSSHConfig() (*ssh.ClientConfig, error) {
	var authMethods []ssh.AuthMethod
	useKey := strings.EqualFold(d.node.AuthType, "PrivateKey") || d.node.PrivateKeyPath != ""
	if useKey {
		keyPath := ExpandSSHKeyPath(d.node.PrivateKeyPath)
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
	} else if d.node.Password != "" {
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
		HostKeyCallback: tofuHostKeyCallback(),
		Timeout:         d.timeout(),
	}, nil
}

func (d *SSHDialer) isClosed() bool {
	d.mu.Lock()
	closed := d.closed
	d.mu.Unlock()
	return closed
}

func (d *SSHDialer) getOrCreatePoolEntry(poolKey string) (*sshPoolEntry, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.closed {
		return nil, net.ErrClosed
	}
	if d.pools == nil {
		d.pools = make(map[string]*sshPoolEntry)
	}
	entry, ok := d.pools[poolKey]
	if !ok {
		entry = &sshPoolEntry{}
		d.pools[poolKey] = entry
	}
	return entry, nil
}

func (d *SSHDialer) getOrDialPooled(
	ctx context.Context,
	poolKey string,
	dialRaw ContextDialer,
	isChain bool,
) (*sshPoolEntry, *ssh.Client, *DialTrace, error) {
	for {
		entry, err := d.getOrCreatePoolEntry(poolKey)
		if err != nil {
			return nil, nil, nil, err
		}

		entry.mu.Lock()
		if d.isClosed() {
			entry.mu.Unlock()
			return nil, nil, nil, net.ErrClosed
		}
		if entry.retired.Load() {
			entry.mu.Unlock()
			continue
		}
		if entry.client != nil {
			client := entry.client
			upTrace := entry.upstreamTrace
			entry.mu.Unlock()
			return entry, client, upTrace, nil
		}

		cfg, err := d.buildSSHConfig()
		if err != nil {
			entry.mu.Unlock()
			return nil, nil, nil, err
		}
		serverAddr := net.JoinHostPort(d.node.Host, strconv.Itoa(d.node.Port))
		dialCtx, cancel := context.WithTimeout(ctx, d.timeout())
		entry.setDialCancel(cancel)

		var upTrace *DialTrace
		rawCtx := dialCtx
		if isChain {
			upTrace = &DialTrace{}
			rawCtx = withExistingDialTrace(dialCtx, upTrace)
		}

		rawConn, err := dialRaw(rawCtx, "tcp", serverAddr)
		if err != nil {
			entry.setDialCancel(nil)
			cancel()
			entry.mu.Unlock()
			if upTrace != nil {
				if parentTrace := DialTraceFromContext(ctx); parentTrace != nil {
					parentTrace.SetFailureIfEmpty(upTrace.FirstFailure())
				}
			}
			if isChain {
				return nil, nil, nil, fmt.Errorf("ssh chain dial %s: %w", serverAddr, err)
			}
			return nil, nil, nil, fmt.Errorf("ssh dial %s: %w", serverAddr, err)
		}
		if deadline, ok := dialCtx.Deadline(); ok {
			_ = rawConn.SetDeadline(deadline)
		}
		c, chans, reqs, err := ssh.NewClientConn(rawConn, serverAddr, cfg)
		entry.setDialCancel(nil)
		cancel()
		if err != nil {
			_ = rawConn.Close()
			entry.mu.Unlock()
			if isChain {
				return nil, nil, nil, fmt.Errorf("ssh chain handshake %s: %w", serverAddr, err)
			}
			return nil, nil, nil, fmt.Errorf("ssh handshake %s: %w", serverAddr, err)
		}
		_ = rawConn.SetDeadline(time.Time{})
		client := ssh.NewClient(c, chans, reqs)

		if d.isClosed() {
			_ = client.Close()
			entry.mu.Unlock()
			return nil, nil, nil, net.ErrClosed
		}
		if entry.retired.Load() {
			_ = client.Close()
			entry.mu.Unlock()
			continue
		}

		entry.client = client
		entry.upstreamTrace = upTrace
		entry.cancelKA = d.startKeepalive(poolKey, entry, client)
		entry.mu.Unlock()
		slog.Info("ssh pooled session established", "node", d.Name(), "server", serverAddr, "pool_key", poolKey)
		return entry, client, upTrace, nil
	}
}

func (d *SSHDialer) startKeepalive(poolKey string, entry *sshPoolEntry, client *ssh.Client) context.CancelFunc {
	kaCtx, cancel := context.WithCancel(context.Background())
	interval := d.keepaliveInterval
	kaTimeout := d.keepaliveTimeout
	if kaTimeout <= 0 {
		kaTimeout = defaultSSHKeepaliveTimeout
	}

	waitDone := make(chan struct{})
	go func() {
		_ = client.Wait()
		close(waitDone)
	}()

	go func() {
		var ticker *time.Ticker
		var tickCh <-chan time.Time
		if interval > 0 {
			ticker = time.NewTicker(interval)
			defer ticker.Stop()
			tickCh = ticker.C
		}
		for {
			select {
			case <-kaCtx.Done():
				return
			case <-waitDone:
				d.resetPoolClient(poolKey, entry, client)
				return
			case <-tickCh:
				reqDone := make(chan error, 1)
				go func() {
					_, _, err := client.SendRequest("keepalive@openssh.com", true, nil)
					reqDone <- err
				}()
				timer := time.NewTimer(kaTimeout)
				select {
				case err := <-reqDone:
					timer.Stop()
					if err != nil {
						slog.Info("ssh keepalive failed, resetting pooled session",
							"node", d.Name(), "pool_key", poolKey, "error", err)
						d.resetPoolClient(poolKey, entry, client)
						return
					}
				case <-timer.C:
					slog.Warn("ssh keepalive timed out, resetting pooled session",
						"node", d.Name(), "pool_key", poolKey, "timeout", kaTimeout.String())
					d.resetPoolClient(poolKey, entry, client)
					return
				case <-waitDone:
					timer.Stop()
					d.resetPoolClient(poolKey, entry, client)
					return
				case <-kaCtx.Done():
					timer.Stop()
					return
				}
			}
		}
	}()
	return cancel
}

func (d *SSHDialer) resetPoolClient(poolKey string, entry *sshPoolEntry, target *ssh.Client) {
	if entry == nil || target == nil {
		return
	}
	entry.mu.Lock()
	defer entry.mu.Unlock()
	if entry.client != target {
		return
	}
	if entry.cancelKA != nil {
		entry.cancelKA()
		entry.cancelKA = nil
	}
	_ = entry.client.Close()
	entry.client = nil
	entry.upstreamTrace = nil
	slog.Info("ssh pooled session closed", "node", d.Name(), "pool_key", poolKey)
}

func isSSHChannelOpenError(err error) bool {
	var openErr *ssh.OpenChannelError
	return errors.As(err, &openErr)
}

func (d *SSHDialer) dialWithPool(
	ctx context.Context,
	poolKey string,
	dialRaw ContextDialer,
	isChain bool,
	addr string,
) (net.Conn, error) {
	entry, client, upTrace, err := d.getOrDialPooled(ctx, poolKey, dialRaw, isChain)
	if err != nil {
		return nil, err
	}
	conn, err := client.DialContext(ctx, "tcp", addr)
	if err == nil {
		if upTrace != nil {
			if tr := DialTraceFromContext(ctx); tr != nil {
				tr.Commit(upTrace)
			}
		}
		return conn, nil
	}
	// If the SSH server rejected opening the target channel (e.g. target refused)
	// or the caller canceled the dial context, keep the healthy SSH tunnel alive.
	if isSSHChannelOpenError(err) || ctx.Err() != nil {
		return nil, err
	}

	// Retry once with a fresh SSH connection in case the pooled session dropped.
	d.resetPoolClient(poolKey, entry, client)
	_, client, upTrace, err = d.getOrDialPooled(ctx, poolKey, dialRaw, isChain)
	if err != nil {
		return nil, err
	}
	conn, err = client.DialContext(ctx, "tcp", addr)
	if err != nil {
		return nil, err
	}
	if upTrace != nil {
		if tr := DialTraceFromContext(ctx); tr != nil {
			tr.Commit(upTrace)
		}
	}
	return conn, nil
}

func (d *SSHDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	if strings.HasPrefix(network, "udp") {
		return nil, errors.New("ssh proxy does not support UDP")
	}
	return d.dialWithPool(ctx, sshDirectPoolKey, d.hooks.DialContext, false, addr)
}

func (d *SSHDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	if strings.HasPrefix(network, "udp") {
		return nil, errors.New("ssh proxy does not support UDP")
	}
	if upstream == nil {
		return d.DialContext(ctx, network, addr)
	}
	if poolKey := UpstreamPoolKeyFromContext(ctx); poolKey != "" && !HasBranchOverrides(ctx) {
		return d.dialWithPool(ctx, poolKey, upstream, poolKey != sshDirectPoolKey, addr)
	}
	// Ad-hoc upstream or explicit branch-override probe: use a scoped one-shot SSH client.
	cfg, err := d.buildSSHConfig()
	if err != nil {
		return nil, err
	}
	serverAddr := net.JoinHostPort(d.node.Host, strconv.Itoa(d.node.Port))
	dialCtx, cancel := context.WithTimeout(ctx, d.timeout())
	defer cancel()
	rawConn, err := upstream(dialCtx, "tcp", serverAddr)
	if err != nil {
		return nil, fmt.Errorf("ssh chain dial %s: %w", serverAddr, err)
	}
	if deadline, ok := dialCtx.Deadline(); ok {
		_ = rawConn.SetDeadline(deadline)
	}
	c, chans, reqs, err := ssh.NewClientConn(rawConn, serverAddr, cfg)
	if err != nil {
		_ = rawConn.Close()
		return nil, fmt.Errorf("ssh chain handshake %s: %w", serverAddr, err)
	}
	_ = rawConn.SetDeadline(time.Time{})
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

func (c *sshScopedConn) CloseWrite() error {
	if cw, ok := c.Conn.(interface{ CloseWrite() error }); ok {
		return cw.CloseWrite()
	}
	return nil
}
