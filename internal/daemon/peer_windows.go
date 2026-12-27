//go:build windows

package daemon

import (
	"context"
	"errors"
	"net"
	"unsafe"

	"golang.org/x/sys/windows"
)

const sioAfUnixGetPeerPid = 0x58000100

type peerCredsContextKey struct{}

func peerConnContext(ctx context.Context, c net.Conn) context.Context {
	uc, ok := c.(*net.UnixConn)
	if !ok {
		return ctx
	}
	raw, err := uc.SyscallConn()
	if err != nil {
		return ctx
	}
	var creds peerCreds
	_ = raw.Control(func(fd uintptr) {
		var pid uint32
		var bytesReturned uint32
		err := windows.WSAIoctl(
			windows.Handle(fd),
			sioAfUnixGetPeerPid,
			nil,
			0,
			(*byte)(unsafe.Pointer(&pid)),
			uint32(unsafe.Sizeof(pid)),
			&bytesReturned,
			nil,
			0,
		)
		if err == nil && pid != 0 {
			creds.PID = int(pid)
			creds.HasPID = true
		}
	})
	return context.WithValue(ctx, peerCredsContextKey{}, creds)
}

func peerCredsFromContext(ctx context.Context) peerCreds {
	if ctx == nil {
		return peerCreds{}
	}
	creds, _ := ctx.Value(peerCredsContextKey{}).(peerCreds)
	return creds
}

func peerUIDFromContext(_ context.Context) (uint32, bool) {
	return 0, false
}

func processOwnerUID(_ int) (uint32, bool) {
	return 0, false
}

func processExecutablePath(pid int) (string, error) {
	if pid <= 0 {
		return "", errors.New("invalid pid")
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return "", err
	}
	defer func() { _ = windows.CloseHandle(h) }()

	buf := make([]uint16, 1024)
	size := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &size); err != nil {
		return "", err
	}
	return windows.UTF16ToString(buf[:size]), nil
}

func validateSSHKeyOwnership(_ string, _ uint32) error {
	return nil
}
