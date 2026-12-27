//go:build !darwin && !windows

package daemon

import (
	"context"
	"errors"
	"net"
)

func peerConnContext(ctx context.Context, _ net.Conn) context.Context {
	return ctx
}

func peerCredsFromContext(_ context.Context) peerCreds {
	return peerCreds{}
}

func peerUIDFromContext(_ context.Context) (uint32, bool) {
	return 0, false
}

func processOwnerUID(_ int) (uint32, bool) {
	return 0, false
}

func processExecutablePath(_ int) (string, error) {
	return "", errors.New("peer executable path inspection unsupported on this platform")
}

func validateSSHKeyOwnership(_ string, _ uint32) error {
	return nil
}
