package service

import (
	"context"
	"path/filepath"
	"testing"

	mdns "github.com/miekg/dns"

	"proxydeck/internal/config"
	"proxydeck/internal/dns"
	"proxydeck/internal/model"
)

func newTestDNSService(t *testing.T) (*config.Store, *dns.Engine, *DNSService) {
	t.Helper()
	cfgPath := filepath.Join(t.TempDir(), "config.json")
	store, err := config.NewStore(cfgPath)
	if err != nil {
		t.Fatalf("new store: %v", err)
	}
	cfg := store.Get()
	engine, err := dns.NewEngine(cfg.DNS, cfg.StaticDNS, cfg.ExcludedDomains, cfg.Settings.LogRetention, nil)
	if err != nil {
		t.Fatalf("new dns engine: %v", err)
	}
	return store, engine, NewDNSService(store, engine, nil)
}

func queryARecord(t *testing.T, engine *dns.Engine, domain string) string {
	t.Helper()
	req := new(mdns.Msg)
	req.SetQuestion(mdns.Fqdn(domain), mdns.TypeA)
	raw, err := req.Pack()
	if err != nil {
		t.Fatalf("pack query: %v", err)
	}
	respRaw, err := engine.HandleDNS(context.Background(), raw)
	if err != nil {
		t.Fatalf("handle dns: %v", err)
	}
	resp := new(mdns.Msg)
	if err := resp.Unpack(respRaw); err != nil {
		t.Fatalf("unpack response: %v", err)
	}
	for _, ans := range resp.Answer {
		if a, ok := ans.(*mdns.A); ok {
			return a.A.String()
		}
	}
	return ""
}

func TestAddAndUpdateStaticDNS(t *testing.T) {
	_, engine, svc := newTestDNSService(t)
	changes := 0
	svc.SetOnChange(func() {
		changes++
	})

	list, err := svc.AddStatic(model.StaticDNSRule{
		Domain: "  gateway.lan  ",
		IP:     " 192.168.2.1 ",
		Remark: "  Ubnt Gateway  ",
	})
	if err != nil {
		t.Fatalf("add first static rule: %v", err)
	}
	if len(list) != 1 {
		t.Fatalf("expected 1 rule, got %d", len(list))
	}
	first := list[0]
	if first.Domain != "gateway.lan" || first.IP != "192.168.2.1" || first.Remark != "Ubnt Gateway" || !first.Enabled {
		t.Fatalf("unexpected first rule: %+v", first)
	}

	list, err = svc.AddStatic(model.StaticDNSRule{
		Domain: "nas.lan",
		IP:     "192.168.2.5",
		Remark: "NAS",
	})
	if err != nil {
		t.Fatalf("add second static rule: %v", err)
	}
	if len(list) != 2 {
		t.Fatalf("expected 2 rules, got %d", len(list))
	}
	secondID := list[0].ID // AddStatic prepends

	// Disable the first rule, then update it while passing Enabled: true.
	if _, err := svc.ToggleStatic(first.ID, false); err != nil {
		t.Fatalf("toggle static rule off: %v", err)
	}
	beforeChanges := changes
	updated, err := svc.UpdateStatic(model.StaticDNSRule{
		ID:      first.ID,
		Domain:  "  router.lan  ",
		IP:      " 192.168.2.254 ",
		Remark:  "  Updated Gateway  ",
		Enabled: true, // must be ignored so existing false state is preserved
	})
	if err != nil {
		t.Fatalf("update disabled static rule: %v", err)
	}
	if changes != beforeChanges+1 {
		t.Fatalf("expected onChange to be called once, delta=%d", changes-beforeChanges)
	}
	if len(updated) != 2 || updated[0].ID != secondID || updated[1].ID != first.ID {
		t.Fatalf("expected slice order preserved, got %+v", updated)
	}
	got := updated[1]
	if got.Domain != "router.lan" || got.IP != "192.168.2.254" || got.Remark != "Updated Gateway" {
		t.Fatalf("unexpected updated fields: %+v", got)
	}
	if got.Enabled {
		t.Fatalf("expected disabled state to be preserved on update, got %+v", got)
	}

	// Re-enable and update again, verifying live DNS engine resolution.
	if _, err := svc.ToggleStatic(first.ID, true); err != nil {
		t.Fatalf("toggle static rule on: %v", err)
	}
	if _, err := svc.UpdateStatic(model.StaticDNSRule{
		ID:     first.ID,
		Domain: "core.lan",
		IP:     "10.0.0.9",
		Remark: "Core Router",
	}); err != nil {
		t.Fatalf("update enabled static rule: %v", err)
	}

	stored := svc.ListStatic()
	if stored[1].Domain != "core.lan" || stored[1].IP != "10.0.0.9" || stored[1].Remark != "Core Router" || !stored[1].Enabled {
		t.Fatalf("unexpected stored rule after second update: %+v", stored[1])
	}
	if ip := queryARecord(t, engine, "core.lan"); ip != "10.0.0.9" {
		t.Fatalf("expected core.lan -> 10.0.0.9, got %q", ip)
	}
}

func TestStaticDNSValidation(t *testing.T) {
	_, _, svc := newTestDNSService(t)

	invalidCases := []struct {
		name string
		rule model.StaticDNSRule
	}{
		{"empty domain", model.StaticDNSRule{Domain: "  ", IP: "10.0.0.1"}},
		{"empty ip", model.StaticDNSRule{Domain: "a.lan", IP: "  "}},
		{"non-ip string", model.StaticDNSRule{Domain: "a.lan", IP: "not-an-ip"}},
		{"out-of-range ipv4", model.StaticDNSRule{Domain: "a.lan", IP: "999.1.1.1"}},
	}

	for _, tc := range invalidCases {
		t.Run("Add_"+tc.name, func(t *testing.T) {
			if _, err := svc.AddStatic(tc.rule); err == nil {
				t.Fatalf("expected AddStatic to reject %s", tc.name)
			}
		})
	}

	list, err := svc.AddStatic(model.StaticDNSRule{
		Domain: "valid.lan",
		IP:     "192.168.1.10",
		Remark: "keep me",
	})
	if err != nil {
		t.Fatalf("add valid rule: %v", err)
	}
	existingID := list[0].ID

	for _, tc := range invalidCases {
		t.Run("Update_"+tc.name, func(t *testing.T) {
			rule := tc.rule
			rule.ID = existingID
			if _, err := svc.UpdateStatic(rule); err == nil {
				t.Fatalf("expected UpdateStatic to reject %s", tc.name)
			}
		})
	}

	if _, err := svc.UpdateStatic(model.StaticDNSRule{
		ID:     "",
		Domain: "new.lan",
		IP:     "192.168.1.11",
	}); err == nil {
		t.Fatal("expected UpdateStatic to reject empty ID")
	}

	if _, err := svc.UpdateStatic(model.StaticDNSRule{
		ID:     "sd-unknown",
		Domain: "new.lan",
		IP:     "192.168.1.11",
	}); err == nil {
		t.Fatal("expected UpdateStatic to reject unknown ID")
	}

	stored := svc.ListStatic()
	if len(stored) != 1 || stored[0].ID != existingID || stored[0].Domain != "valid.lan" || stored[0].IP != "192.168.1.10" || stored[0].Remark != "keep me" {
		t.Fatalf("stored rules modified by failed updates: %+v", stored)
	}
}
