//go:build darwin

package daemon

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"os"
	"strings"
	"syscall"

	"golang.org/x/sys/unix"
)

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
		if xu, err := unix.GetsockoptXucred(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERCRED); err == nil && xu != nil {
			creds.UID = xu.Uid
			creds.HasUID = true
		}
		if pid, err := unix.GetsockoptInt(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERPID); err == nil && pid > 0 {
			creds.PID = pid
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

func peerUIDFromContext(ctx context.Context) (uint32, bool) {
	creds := peerCredsFromContext(ctx)
	return creds.UID, creds.HasUID
}

func processOwnerUID(pid int) (uint32, bool) {
	if pid <= 0 {
		return 0, false
	}
	kp, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	if err != nil || kp == nil {
		return 0, false
	}
	return kp.Eproc.Ucred.Uid, true
}

func processExecutablePath(pid int) (string, error) {
	if pid <= 0 {
		return "", errors.New("invalid pid")
	}
	buf, err := unix.SysctlRaw("kern.procargs2", pid)
	if err != nil {
		return "", err
	}
	if len(buf) < 4 {
		return "", errors.New("kern.procargs2 buffer too short")
	}
	_ = binary.LittleEndian.Uint32(buf[:4])
	rest := buf[4:]
	end := bytes.IndexByte(rest, 0)
	if end <= 0 {
		return "", errors.New("executable path missing in kern.procargs2")
	}
	return string(rest[:end]), nil
}

func validateSSHKeyOwnership(keyPath string, peerUID uint32) error {
	p := strings.TrimSpace(keyPath)
	if p == "" {
		return nil
	}
	if strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`) {
		return errors.New("SSH 私钥路径请使用绝对路径（不支持在后台服务中展开 ~）")
	}
	info, err := os.Stat(p)
	if err != nil {
		return fmt.Errorf("无法访问 SSH 私钥文件 %s：%w", p, err)
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return nil
	}
	if st.Uid != peerUID {
		return fmt.Errorf("拒绝使用非当前用户拥有的 SSH 私钥文件：%s", p)
	}
	return nil
}
