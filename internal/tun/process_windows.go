//go:build windows

package tun

import (
	"encoding/binary"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modIphlpapi              = windows.NewLazySystemDLL("iphlpapi.dll")
	procGetExtendedTcpTable  = modIphlpapi.NewProc("GetExtendedTcpTable")
	procGetExtendedUdpTable  = modIphlpapi.NewProc("GetExtendedUdpTable")
)

const (
	tcpTableOwnerPIDAll = 5
	udpTableOwnerPID    = 1
	afINET              = 2
)

// FindProcessByPort resolves the local process owning a source TCP/UDP port on Windows.
func FindProcessByPort(network string, _ string, srcPort uint16) (string, int) {
	if srcPort == 0 {
		return "unknown", 0
	}
	var pid uint32
	if strings.HasPrefix(strings.ToLower(network), "udp") {
		pid = lookupUDPPID(srcPort)
	} else {
		pid = lookupTCPPID(srcPort)
	}
	if pid == 0 {
		return "unknown", 0
	}
	return processNameByPID(pid), int(pid)
}

func lookupTCPPID(srcPort uint16) uint32 {
	var size uint32
	_, _, _ = procGetExtendedTcpTable.Call(0, uintptr(unsafe.Pointer(&size)), 0, afINET, tcpTableOwnerPIDAll, 0)
	if size == 0 {
		return 0
	}
	buf := make([]byte, size)
	ret, _, _ := procGetExtendedTcpTable.Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)), 0, afINET, tcpTableOwnerPIDAll, 0)
	if ret != 0 || len(buf) < 4 {
		return 0
	}
	count := binary.LittleEndian.Uint32(buf[:4])
	const rowSize = 24 // MIB_TCPROW_OWNER_PID
	for i := uint32(0); i < count; i++ {
		off := 4 + int(i)*rowSize
		if off+rowSize > len(buf) {
			break
		}
		port := binary.BigEndian.Uint16(buf[off+8 : off+10])
		if port == srcPort {
			return binary.LittleEndian.Uint32(buf[off+20 : off+24])
		}
	}
	return 0
}

func lookupUDPPID(srcPort uint16) uint32 {
	var size uint32
	_, _, _ = procGetExtendedUdpTable.Call(0, uintptr(unsafe.Pointer(&size)), 0, afINET, udpTableOwnerPID, 0)
	if size == 0 {
		return 0
	}
	buf := make([]byte, size)
	ret, _, _ := procGetExtendedUdpTable.Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)), 0, afINET, udpTableOwnerPID, 0)
	if ret != 0 || len(buf) < 4 {
		return 0
	}
	count := binary.LittleEndian.Uint32(buf[:4])
	const rowSize = 12 // MIB_UDPROW_OWNER_PID
	for i := uint32(0); i < count; i++ {
		off := 4 + int(i)*rowSize
		if off+rowSize > len(buf) {
			break
		}
		port := binary.BigEndian.Uint16(buf[off+4 : off+6])
		if port == srcPort {
			return binary.LittleEndian.Uint32(buf[off+8 : off+12])
		}
	}
	return 0
}

func processNameByPID(pid uint32) string {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return "unknown"
	}
	defer windows.CloseHandle(h)

	buf := make([]uint16, 1024)
	size := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &size); err != nil {
		return "unknown"
	}
	return filepath.Base(windows.UTF16ToString(buf[:size]))
}
