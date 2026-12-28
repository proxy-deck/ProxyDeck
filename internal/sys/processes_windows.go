//go:build windows

package sys

import (
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

// ListProcEntries snapshots all currently running Windows processes with PID, PPID, and best-effort image path.
func ListProcEntries() []ProcEntry {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil
	}
	defer windows.CloseHandle(snap)

	var pe windows.ProcessEntry32
	pe.Size = uint32(unsafe.Sizeof(pe))
	if err := windows.Process32First(snap, &pe); err != nil {
		return nil
	}

	var entries []ProcEntry
	for {
		pid := int(pe.ProcessID)
		ppid := int(pe.ParentProcessID)
		name := strings.TrimSpace(windows.UTF16ToString(pe.ExeFile[:]))
		if pid > 0 && name != "" {
			entries = append(entries, ProcEntry{
				PID:  pid,
				PPID: ppid,
				Name: name,
				Path: queryWindowsProcessPath(pe.ProcessID),
			})
		}
		if err := windows.Process32Next(snap, &pe); err != nil {
			break
		}
	}
	return entries
}

func queryWindowsProcessPath(pid uint32) string {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(h)

	buf := make([]uint16, 1024)
	size := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(h, 0, &buf[0], &size); err != nil {
		return ""
	}
	return windows.UTF16ToString(buf[:size])
}
