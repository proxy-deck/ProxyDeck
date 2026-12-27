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
	tcpTableOwnerPIDAll     = 5
	udpTableOwnerPID        = 1
	afINET                  = 2
	afINET6                 = 23
	errorInsufficientBuffer = 122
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

func getExtendedTable(proc *windows.LazyProc, af uintptr, tableClass uintptr) []byte {
	var size uint32
	for attempt := 0; attempt < 6; attempt++ {
		if size == 0 {
			ret, _, _ := proc.Call(0, uintptr(unsafe.Pointer(&size)), 0, af, tableClass, 0)
			if size == 0 || (ret != 0 && ret != errorInsufficientBuffer) {
				return nil
			}
		}
		buf := make([]byte, size)
		ret, _, _ := proc.Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)), 0, af, tableClass, 0)
		if ret == 0 {
			return buf
		}
		if ret != errorInsufficientBuffer {
			return nil
		}
	}
	return nil
}

func lookupTCPPID(srcPort uint16) uint32 {
	if pid := scanTCPTable(afINET, 24, 8, 20, srcPort); pid != 0 {
		return pid
	}
	// MIB_TCP6ROW_OWNER_PID: 56 bytes, LocalPort @ +20, OwningPid @ +52
	return scanTCPTable(afINET6, 56, 20, 52, srcPort)
}

func scanTCPTable(af uintptr, rowSize, portOff, pidOff int, srcPort uint16) uint32 {
	buf := getExtendedTable(procGetExtendedTcpTable, af, tcpTableOwnerPIDAll)
	if len(buf) < 4 {
		return 0
	}
	count := binary.LittleEndian.Uint32(buf[:4])
	for i := uint32(0); i < count; i++ {
		off := 4 + int(i)*rowSize
		if off+rowSize > len(buf) {
			break
		}
		port := binary.BigEndian.Uint16(buf[off+portOff : off+portOff+2])
		if port == srcPort {
			return binary.LittleEndian.Uint32(buf[off+pidOff : off+pidOff+4])
		}
	}
	return 0
}

func lookupUDPPID(srcPort uint16) uint32 {
	if pid := scanUDPTable(afINET, 12, 4, 8, srcPort); pid != 0 {
		return pid
	}
	// MIB_UDP6ROW_OWNER_PID: 28 bytes, LocalPort @ +20, OwningPid @ +24
	return scanUDPTable(afINET6, 28, 20, 24, srcPort)
}

func scanUDPTable(af uintptr, rowSize, portOff, pidOff int, srcPort uint16) uint32 {
	buf := getExtendedTable(procGetExtendedUdpTable, af, udpTableOwnerPID)
	if len(buf) < 4 {
		return 0
	}
	count := binary.LittleEndian.Uint32(buf[:4])
	for i := uint32(0); i < count; i++ {
		off := 4 + int(i)*rowSize
		if off+rowSize > len(buf) {
			break
		}
		port := binary.BigEndian.Uint16(buf[off+portOff : off+portOff+2])
		if port == srcPort {
			return binary.LittleEndian.Uint32(buf[off+pidOff : off+pidOff+4])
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
