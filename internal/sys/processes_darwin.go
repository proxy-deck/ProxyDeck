//go:build darwin

package sys

/*
#include <dlfcn.h>
#include <pthread.h>
#include <unistd.h>

typedef pid_t (*resp_fn_t)(pid_t);
static resp_fn_t g_resp_fn = NULL;
static pthread_once_t g_resp_once = PTHREAD_ONCE_INIT;

static void init_resp_fn(void) {
	void *sym = dlsym(RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid");
	if (!sym) {
		void *h = dlopen("/usr/lib/system/libquarantine.dylib", RTLD_LAZY);
		if (h) {
			sym = dlsym(h, "responsibility_get_pid_responsible_for_pid");
		}
	}
	g_resp_fn = (resp_fn_t)sym;
}

static int get_responsible_pid(int pid) {
	pthread_once(&g_resp_once, init_resp_fn);
	if (!g_resp_fn || pid <= 0) {
		return -1;
	}
	return (int)g_resp_fn((pid_t)pid);
}
*/
import "C"

import (
	"bytes"
	"context"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// ListProcEntries snapshots all currently running macOS processes with PID, PPID, and executable path.
// For XPC services launched by launchd (PPID <= 1), it resolves the macOS responsible PID
// (same parent relationship shown in Activity Monitor) so child services such as
// com.apple.WebKit.Networking attach under their host app (e.g. Safari).
func ListProcEntries() []ProcEntry {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	out, err := exec.CommandContext(ctx, "ps", "-axo", "pid=,ppid=,comm=").Output()
	if err != nil || len(out) == 0 {
		return nil
	}

	lines := bytes.Split(out, []byte{'\n'})
	entries := make([]ProcEntry, 0, len(lines))
	for _, rawLine := range lines {
		pid, ppid, comm, ok := parsePSLine(string(rawLine))
		if !ok {
			continue
		}
		// Strip login shell prefix (e.g. "-zsh" -> "zsh").
		comm = strings.TrimPrefix(comm, "-")
		name := strings.TrimSpace(filepath.Base(comm))
		if name == "" || name == "kernel_task" {
			continue
		}
		if ppid <= 1 {
			if rpid := int(C.get_responsible_pid(C.int(pid))); rpid > 1 && rpid != pid {
				ppid = rpid
			}
		}
		appPath, appName := ExtractAppBundle(comm)
		entries = append(entries, ProcEntry{
			PID:     pid,
			PPID:    ppid,
			Name:    name,
			Path:    comm,
			AppPath: appPath,
			AppName: appName,
		})
	}
	return entries
}
