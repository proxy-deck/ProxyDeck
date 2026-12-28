package sys

import (
	"reflect"
	"testing"
)

func TestExtractAppBundle(t *testing.T) {
	cases := []struct {
		name     string
		execPath string
		wantPath string
		wantName string
	}{
		{
			name:     "safari cryptex",
			execPath: "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app/Contents/MacOS/Safari",
			wantPath: "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app",
			wantName: "Safari.app",
		},
		{
			name:     "nested helper app picks outermost bundle",
			execPath: "/Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Renderer).app/Contents/MacOS/Antigravity Helper (Renderer)",
			wantPath: "/Applications/Antigravity.app",
			wantName: "Antigravity.app",
		},
		{
			name:     "xpc service inside safari app",
			execPath: "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app/Contents/XPCServices/com.apple.Safari.SandboxBroker.xpc/Contents/MacOS/com.apple.Safari.SandboxBroker",
			wantPath: "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app",
			wantName: "Safari.app",
		},
		{
			name:     "non bundle binary",
			execPath: "/opt/homebrew/bin/node",
			wantPath: "",
			wantName: "",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			gotPath, gotName := ExtractAppBundle(tc.execPath)
			if gotPath != tc.wantPath || gotName != tc.wantName {
				t.Fatalf("ExtractAppBundle(%q) = (%q, %q), want (%q, %q)", tc.execPath, gotPath, gotName, tc.wantPath, tc.wantName)
			}
		})
	}
}

func TestParsePSLinePreservesSpaces(t *testing.T) {
	line := " 58698 58685 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Renderer).app/Contents/MacOS/Antigravity Helper (Renderer)"
	pid, ppid, comm, ok := parsePSLine(line)
	if !ok {
		t.Fatalf("expected ok=true")
	}
	if pid != 58698 || ppid != 58685 {
		t.Fatalf("got pid=%d ppid=%d, want 58698 58685", pid, ppid)
	}
	want := "/Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Renderer).app/Contents/MacOS/Antigravity Helper (Renderer)"
	if comm != want {
		t.Fatalf("got comm=%q, want %q", comm, want)
	}
}

func TestAggregateProcesses(t *testing.T) {
	entries := []ProcEntry{
		{PID: 10, PPID: 1, Name: "chrome", Path: "", AppPath: "", AppName: ""},
		{PID: 11, PPID: 10, Name: "Chrome", Path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", AppPath: "/Applications/Google Chrome.app", AppName: "Google Chrome.app"},
		{PID: 20, PPID: 1, Name: "curl", Path: "/usr/bin/curl"},
	}
	got := aggregateProcesses(entries)
	if len(got) != 2 {
		t.Fatalf("got %d entries, want 2: %+v", len(got), got)
	}
	if got[0].Name != "chrome" || got[0].Count != 2 || got[0].AppBundle != "Google Chrome.app" {
		t.Fatalf("unexpected first aggregated entry: %+v", got[0])
	}
	if got[1].Name != "curl" || got[1].Count != 1 {
		t.Fatalf("unexpected second aggregated entry: %+v", got[1])
	}
}

func TestExpandRelatedFromEntries(t *testing.T) {
	entries := []ProcEntry{
		// System & terminal
		{PID: 1, PPID: 0, Name: "launchd", Path: "/sbin/launchd"},
		{PID: 100, PPID: 1, Name: "Terminal", Path: "/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal", AppPath: "/System/Applications/Utilities/Terminal.app", AppName: "Terminal.app"},
		{PID: 101, PPID: 100, Name: "zsh", Path: "/bin/zsh"},
		{PID: 102, PPID: 101, Name: "curl", Path: "/usr/bin/curl"},

		// Electron app (Antigravity) with helpers, language_server, child node, and child shell running ProxyDeck
		{PID: 58685, PPID: 1, Name: "Antigravity", Path: "/Applications/Antigravity.app/Contents/MacOS/Antigravity", AppPath: "/Applications/Antigravity.app", AppName: "Antigravity.app"},
		{PID: 58689, PPID: 58685, Name: "Antigravity Helper", Path: "/Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app/Contents/MacOS/Antigravity Helper", AppPath: "/Applications/Antigravity.app", AppName: "Antigravity.app"},
		{PID: 58698, PPID: 58685, Name: "Antigravity Helper (Renderer)", Path: "/Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Renderer).app/Contents/MacOS/Antigravity Helper (Renderer)", AppPath: "/Applications/Antigravity.app", AppName: "Antigravity.app"},
		{PID: 58700, PPID: 58685, Name: "language_server", Path: "/Applications/Antigravity.app/Contents/Resources/bin/language_server", AppPath: "/Applications/Antigravity.app", AppName: "Antigravity.app"},
		{PID: 58743, PPID: 58700, Name: "node", Path: "/opt/homebrew/bin/node"},
		{PID: 63572, PPID: 58700, Name: "zsh", Path: "/bin/zsh"},
		{PID: 63599, PPID: 63572, Name: "ProxyDeck", Path: "/Applications/ProxyDeck.app/Contents/MacOS/ProxyDeck", AppPath: "/Applications/ProxyDeck.app", AppName: "ProxyDeck.app"},

		// Safari & helpers all parented to launchd (PPID=1) sharing the same .app bundle
		{PID: 61898, PPID: 1, Name: "Safari", Path: "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app/Contents/MacOS/Safari", AppPath: "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app", AppName: "Safari.app"},
		{PID: 1030, PPID: 1, Name: "SafariLinkExtension", Path: "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app/Contents/Extensions/SafariLinkExtension.appex/Contents/MacOS/SafariLinkExtension", AppPath: "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app", AppName: "Safari.app"},
		{PID: 61915, PPID: 1, Name: "com.apple.Safari.SandboxBroker", Path: "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app/Contents/XPCServices/com.apple.Safari.SandboxBroker.xpc/Contents/MacOS/com.apple.Safari.SandboxBroker", AppPath: "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app", AppName: "Safari.app"},

		// Google Chrome bundle
		{PID: 700, PPID: 1, Name: "Google Chrome", Path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", AppPath: "/Applications/Google Chrome.app", AppName: "Google Chrome.app"},
		{PID: 701, PPID: 700, Name: "Google Chrome Helper", Path: "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper", AppPath: "/Applications/Google Chrome.app", AppName: "Google Chrome.app"},
	}

	t.Run("electron app includes all child processes including nested shell descendants", func(t *testing.T) {
		res := expandRelatedFromEntries(entries, []string{"Antigravity"})
		want := []string{"Antigravity", "Antigravity Helper", "Antigravity Helper (Renderer)", "language_server", "node", "ProxyDeck", "zsh"}
		if !reflect.DeepEqual(res.Processes, want) {
			t.Fatalf("got processes %v, want %v", res.Processes, want)
		}
		wantAdded := []string{"Antigravity Helper", "Antigravity Helper (Renderer)", "language_server", "node", "ProxyDeck", "zsh"}
		if !reflect.DeepEqual(res.Added, wantAdded) {
			t.Fatalf("got added %v, want %v", res.Added, wantAdded)
		}
	})

	t.Run("seed from child climbs to parent and adds all descendants", func(t *testing.T) {
		res := expandRelatedFromEntries(entries, []string{"language_server"})
		want := []string{"language_server", "Antigravity", "Antigravity Helper", "Antigravity Helper (Renderer)", "node", "ProxyDeck", "zsh"}
		if !reflect.DeepEqual(res.Processes, want) {
			t.Fatalf("got processes %v, want %v", res.Processes, want)
		}
	})

	t.Run("terminal includes all child processes without shell blocking", func(t *testing.T) {
		res := expandRelatedFromEntries(entries, []string{"Terminal"})
		want := []string{"Terminal", "curl", "zsh"}
		if !reflect.DeepEqual(res.Processes, want) {
			t.Fatalf("got processes %v, want %v", res.Processes, want)
		}
	})

	t.Run("same app bundle without parent-child relationship is not pulled in", func(t *testing.T) {
		res := expandRelatedFromEntries(entries, []string{"Safari"})
		want := []string{"Safari"}
		if !reflect.DeepEqual(res.Processes, want) {
			t.Fatalf("got processes %v, want %v", res.Processes, want)
		}
	})

	t.Run("cli process does not climb into zsh or terminal", func(t *testing.T) {
		res := expandRelatedFromEntries(entries, []string{"curl"})
		want := []string{"curl"}
		if !reflect.DeepEqual(res.Processes, want) {
			t.Fatalf("got processes %v, want %v", res.Processes, want)
		}
		if len(res.Added) != 0 {
			t.Fatalf("expected no added processes, got %v", res.Added)
		}
	})

	t.Run("wildcard seed matches helper and climbs to parent", func(t *testing.T) {
		res := expandRelatedFromEntries(entries, []string{"*Chrome Helper*"})
		want := []string{"Google Chrome Helper", "Google Chrome"}
		if !reflect.DeepEqual(res.Processes, want) {
			t.Fatalf("got processes %v, want %v", res.Processes, want)
		}
	})

	t.Run("cyclic ppid terminates cleanly", func(t *testing.T) {
		cyclic := []ProcEntry{
			{PID: 10, PPID: 20, Name: "procA"},
			{PID: 20, PPID: 10, Name: "procB"},
			{PID: 30, PPID: 20, Name: "procC"},
		}
		res := expandRelatedFromEntries(cyclic, []string{"procA"})
		want := []string{"procA", "procB", "procC"}
		if !reflect.DeepEqual(res.Processes, want) {
			t.Fatalf("got processes %v, want %v", res.Processes, want)
		}
	})
}
