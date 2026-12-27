package proxy

import (
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"sync"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

var (
	sshKnownHostsMu           sync.Mutex
	sshKnownHostsPathOverride string
)

func defaultSSHKnownHostsPath() (string, error) {
	if sshKnownHostsPathOverride != "" {
		return sshKnownHostsPathOverride, nil
	}
	if cfgDir, err := os.UserConfigDir(); err == nil && cfgDir != "" {
		return filepath.Join(cfgDir, "ProxyDeck", "ssh_known_hosts"), nil
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return "", errors.New("unable to determine config directory for ssh_known_hosts")
	}
	return filepath.Join(home, ".config", "ProxyDeck", "ssh_known_hosts"), nil
}

// tofuHostKeyCallback verifies SSH server host keys against ProxyDeck's known_hosts file.
// Unknown hosts are recorded on first connect (TOFU); changed keys are rejected to prevent MITM.
func tofuHostKeyCallback() ssh.HostKeyCallback {
	return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		sshKnownHostsMu.Lock()
		defer sshKnownHostsMu.Unlock()

		path, err := defaultSSHKnownHostsPath()
		if err != nil {
			return err
		}
		dir := filepath.Dir(path)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return fmt.Errorf("create known_hosts dir: %w", err)
		}
		// Ensure the file exists before knownhosts.New parses it.
		f, err := os.OpenFile(path, os.O_CREATE|os.O_RDONLY, 0o600)
		if err != nil {
			return fmt.Errorf("open known_hosts %s: %w", path, err)
		}
		_ = f.Close()

		cb, err := knownhosts.New(path)
		if err != nil {
			return fmt.Errorf("parse known_hosts %s: %w", path, err)
		}

		err = cb(hostname, remote, key)
		if err == nil {
			return nil
		}

		var keyErr *knownhosts.KeyError
		if errors.As(err, &keyErr) {
			if len(keyErr.Want) > 0 {
				fp := ssh.FingerprintSHA256(key)
				return fmt.Errorf("ssh host key mismatch for %s (received %s); possible MITM — remove the old entry from %s only after verifying out-of-band", hostname, fp, path)
			}
			// Unknown host: trust on first use (TOFU) and record host key.
			line := knownhosts.Line([]string{knownhosts.Normalize(hostname)}, key) + "\n"
			wf, wErr := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
			if wErr != nil {
				return fmt.Errorf("record ssh host key in %s: %w", path, wErr)
			}
			_, wErr = wf.WriteString(line)
			closeErr := wf.Close()
			if wErr != nil {
				return fmt.Errorf("write ssh host key to %s: %w", path, wErr)
			}
			if closeErr != nil {
				return fmt.Errorf("close known_hosts %s: %w", path, closeErr)
			}
			slog.Info("ssh TOFU recorded host key", "host", hostname, "fingerprint", ssh.FingerprintSHA256(key), "known_hosts", path)
			return nil
		}
		return err
	}
}
