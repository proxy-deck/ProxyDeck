package sys

import (
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"proxydeck/internal/model"
)

// ProcEntry represents a single OS process snapshot entry.
type ProcEntry struct {
	PID     int
	PPID    int
	Name    string
	Path    string
	AppPath string
	AppName string
}

// ExtractAppBundle finds the outermost macOS .app bundle in execPath.
// For example:
//   - "/Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app/Contents/MacOS/Antigravity Helper"
//     -> ("/Applications/Antigravity.app", "Antigravity.app")
//   - "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app/Contents/XPCServices/com.apple.Safari.SandboxBroker.xpc/Contents/MacOS/com.apple.Safari.SandboxBroker"
//     -> ("/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app", "Safari.app")
func ExtractAppBundle(execPath string) (appPath, appName string) {
	norm := filepath.ToSlash(strings.TrimSpace(execPath))
	if norm == "" {
		return "", ""
	}
	hasLeadingSlash := strings.HasPrefix(norm, "/")
	parts := strings.Split(norm, "/")
	for i, seg := range parts {
		if len(seg) > 4 && strings.HasSuffix(strings.ToLower(seg), ".app") {
			joined := strings.Join(parts[:i+1], "/")
			if hasLeadingSlash && !strings.HasPrefix(joined, "/") {
				joined = "/" + joined
			}
			return joined, seg
		}
	}
	return "", ""
}

// ListRunningProcesses returns deduplicated running processes sorted alphabetically.
func ListRunningProcesses() []model.SystemProcess {
	return aggregateProcesses(ListProcEntries())
}

func aggregateProcesses(entries []ProcEntry) []model.SystemProcess {
	if len(entries) == 0 {
		return []model.SystemProcess{}
	}
	type agg struct {
		proc model.SystemProcess
	}
	byKey := make(map[string]*agg, len(entries))
	for _, e := range entries {
		name := strings.TrimSpace(e.Name)
		if name == "" {
			continue
		}
		key := strings.ToLower(name)
		item, ok := byKey[key]
		if !ok {
			byKey[key] = &agg{
				proc: model.SystemProcess{
					Name:      name,
					Path:      e.Path,
					AppBundle: e.AppName,
					AppPath:   e.AppPath,
					Count:     1,
				},
			}
			continue
		}
		item.proc.Count++
		if item.proc.AppPath == "" && e.AppPath != "" {
			item.proc.Path = e.Path
			item.proc.AppBundle = e.AppName
			item.proc.AppPath = e.AppPath
		} else if item.proc.Path == "" && e.Path != "" {
			item.proc.Path = e.Path
		}
	}

	out := make([]model.SystemProcess, 0, len(byKey))
	for _, item := range byKey {
		out = append(out, item.proc)
	}
	sort.Slice(out, func(i, j int) bool {
		li := strings.ToLower(out[i].Name)
		lj := strings.ToLower(out[j].Name)
		if li != lj {
			return li < lj
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// ExpandRelatedProcesses inspects live OS processes and returns all processes
// linked to seedNames via the process tree (non-system ancestors and all descendants).
func ExpandRelatedProcesses(seedNames []string) model.RelatedProcessesResult {
	return expandRelatedFromEntries(ListProcEntries(), seedNames)
}

func expandRelatedFromEntries(entries []ProcEntry, seedNames []string) model.RelatedProcessesResult {
	empty := model.RelatedProcessesResult{
		Processes: []string{},
		Added:     []string{},
	}

	seeds := make([]string, 0, len(seedNames))
	seedExactLower := make(map[string]bool, len(seedNames))
	for _, raw := range seedNames {
		s := strings.TrimSpace(raw)
		if s == "" || s == "*" {
			continue
		}
		l := strings.ToLower(s)
		if seedExactLower[l] {
			continue
		}
		seedExactLower[l] = true
		seeds = append(seeds, s)
	}
	if len(seeds) == 0 || len(entries) == 0 {
		return empty
	}

	byPID := make(map[int]ProcEntry, len(entries))
	children := make(map[int][]int, len(entries))

	for _, e := range entries {
		if e.PID <= 0 || strings.TrimSpace(e.Name) == "" {
			continue
		}
		byPID[e.PID] = e
		if e.PPID > 0 {
			children[e.PPID] = append(children[e.PPID], e.PID)
		}
	}

	matchesSeedName := func(e ProcEntry) bool {
		nameLower := strings.ToLower(e.Name)
		for _, seed := range seeds {
			sLower := strings.ToLower(seed)
			if strings.Contains(sLower, "*") {
				if matchWildcardCI(sLower, nameLower) {
					return true
				}
				continue
			}
			if nameLower == sLower {
				return true
			}
		}
		return false
	}

	queue := make([]int, 0)
	visitedPIDs := make(map[int]bool)

	enqueue := func(pid int) bool {
		if pid <= 0 || visitedPIDs[pid] {
			return false
		}
		if _, ok := byPID[pid]; !ok {
			return false
		}
		visitedPIDs[pid] = true
		queue = append(queue, pid)
		return true
	}

	// Start from all PIDs matching seed process names, and climb to their non-system ancestors.
	for pid, e := range byPID {
		if !matchesSeedName(e) {
			continue
		}
		enqueue(pid)
		cur := e
		for cur.PPID > 1 {
			parent, ok := byPID[cur.PPID]
			if !ok || isUpwardBoundary(parent.Name) || !enqueue(parent.PID) {
				break
			}
			cur = parent
		}
	}
	if len(queue) == 0 {
		return empty
	}

	// Recursively include ALL descendant child processes (no downward shell/app filtering).
	for len(queue) > 0 {
		pid := queue[0]
		queue = queue[1:]
		for _, cPID := range children[pid] {
			enqueue(cPID)
		}
	}

	finalSeedNames := make([]string, 0)
	finalOtherNames := make([]string, 0)
	seenNames := make(map[string]bool)
	for pid := range visitedPIDs {
		e := byPID[pid]
		name := strings.TrimSpace(e.Name)
		if name == "" {
			continue
		}
		l := strings.ToLower(name)
		if seenNames[l] {
			continue
		}
		seenNames[l] = true
		if matchesSeedName(e) {
			finalSeedNames = append(finalSeedNames, name)
		} else {
			finalOtherNames = append(finalOtherNames, name)
		}
	}

	sortCI := func(slice []string) {
		sort.Slice(slice, func(i, j int) bool {
			li := strings.ToLower(slice[i])
			lj := strings.ToLower(slice[j])
			if li != lj {
				return li < lj
			}
			return slice[i] < slice[j]
		})
	}
	sortCI(finalSeedNames)
	sortCI(finalOtherNames)

	processes := make([]string, 0, len(finalSeedNames)+len(finalOtherNames))
	processes = append(processes, finalSeedNames...)
	processes = append(processes, finalOtherNames...)

	added := make([]string, 0)
	for _, name := range processes {
		if !seedExactLower[strings.ToLower(name)] {
			added = append(added, name)
		}
	}

	return model.RelatedProcessesResult{
		Processes:   processes,
		Added:       added,
		MatchedPIDs: len(visitedPIDs),
	}
}

var upwardBoundaries = map[string]bool{
	"login":               true,
	"zsh":                 true,
	"bash":                true,
	"sh":                  true,
	"fish":                true,
	"tcsh":                true,
	"csh":                 true,
	"dash":                true,
	"ksh":                 true,
	"cmd.exe":             true,
	"powershell.exe":      true,
	"pwsh.exe":            true,
	"launchd":             true,
	"kernel_task":         true,
	"init":                true,
	"systemd":             true,
	"sshd":                true,
	"sudo":                true,
	"su":                  true,
	"tmux":                true,
	"screen":              true,
	"terminal":            true,
	"iterm2":              true,
	"warp":                true,
	"alacritty":           true,
	"kitty":               true,
	"wezterm-gui":         true,
	"ghostty":             true,
	"system":              true,
	"smss.exe":            true,
	"csrss.exe":           true,
	"wininit.exe":         true,
	"services.exe":        true,
	"lsass.exe":           true,
	"svchost.exe":         true,
	"explorer.exe":        true,
	"conhost.exe":         true,
	"windowsterminal.exe": true,
}

func isUpwardBoundary(name string) bool {
	return upwardBoundaries[strings.ToLower(strings.TrimSpace(name))]
}

// matchWildcardCI matches value against a case-insensitive pattern where '*' matches any substring.
func matchWildcardCI(pattern, value string) bool {
	p := strings.ToLower(pattern)
	v := strings.ToLower(value)
	if p == "" || p == "*" {
		return true
	}
	parts := strings.Split(p, "*")
	if len(parts) == 1 {
		return p == v
	}
	if !strings.HasPrefix(v, parts[0]) {
		return false
	}
	v = v[len(parts[0]):]
	last := parts[len(parts)-1]
	for _, mid := range parts[1 : len(parts)-1] {
		if mid == "" {
			continue
		}
		idx := strings.Index(v, mid)
		if idx < 0 {
			return false
		}
		v = v[idx+len(mid):]
	}
	return strings.HasSuffix(v, last)
}

// parsePSLine parses a single line formatted as "pid ppid comm..." without splitting spaces in comm.
func parsePSLine(line string) (pid, ppid int, comm string, ok bool) {
	s := strings.TrimLeftFunc(line, unicode.IsSpace)
	if s == "" {
		return 0, 0, "", false
	}
	i := strings.IndexFunc(s, unicode.IsSpace)
	if i < 0 {
		return 0, 0, "", false
	}
	p, err := strconv.Atoi(s[:i])
	if err != nil || p <= 0 {
		return 0, 0, "", false
	}
	s = strings.TrimLeftFunc(s[i:], unicode.IsSpace)
	j := strings.IndexFunc(s, unicode.IsSpace)
	if j < 0 {
		return 0, 0, "", false
	}
	pp, err := strconv.Atoi(s[:j])
	if err != nil || pp < 0 {
		return 0, 0, "", false
	}
	c := strings.TrimSpace(s[j:])
	if c == "" {
		return 0, 0, "", false
	}
	return p, pp, c, true
}
