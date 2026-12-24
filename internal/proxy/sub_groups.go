package proxy

import (
	"context"
	"errors"
	"fmt"
	"net"
	"sync/atomic"
)

// SelectorDialer routes traffic to a single user-selected member (Clash `select` group).
// Switching the active member is atomic and does not require rebuilding the registry.
type SelectorDialer struct {
	id       string
	name     string
	members  []string
	registry *Registry
	selected atomic.Value // string (dialer ID)
}

func NewSelectorDialer(id, name string, members []string, initial string, reg *Registry) *SelectorDialer {
	d := &SelectorDialer{
		id:       id,
		name:     name,
		members:  append([]string(nil), members...),
		registry: reg,
	}
	if initial != "" {
		d.selected.Store(initial)
	} else if len(members) > 0 {
		d.selected.Store(members[0])
	} else {
		d.selected.Store("DIRECT")
	}
	return d
}

func (d *SelectorDialer) ID() string       { return d.id }
func (d *SelectorDialer) Name() string     { return d.name }
func (d *SelectorDialer) Protocol() string { return "SELECT" }
func (d *SelectorDialer) Close() error     { return nil }

func (d *SelectorDialer) Selected() string {
	if v, ok := d.selected.Load().(string); ok && v != "" {
		return v
	}
	if len(d.members) > 0 {
		return d.members[0]
	}
	return "DIRECT"
}

func (d *SelectorDialer) SetSelected(memberID string) {
	if memberID != "" {
		d.selected.Store(memberID)
	}
}

func (d *SelectorDialer) SupportUDP() bool {
	if target, ok := d.registry.Get(d.Selected()); ok && target.ID() != d.id {
		return target.SupportUDP()
	}
	return false
}

func (d *SelectorDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.DialThrough(ctx, nil, network, addr)
}

func (d *SelectorDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	targetID := d.Selected()
	if targetID == d.id {
		return nil, fmt.Errorf("selector group %q refers to itself", d.name)
	}
	target, ok := d.registry.Get(targetID)
	if !ok {
		return nil, fmt.Errorf("selector group %q target %q unavailable", d.name, targetID)
	}
	if upstream != nil {
		return target.DialThrough(ctx, upstream, network, addr)
	}
	return target.DialContext(ctx, network, addr)
}

func (d *SelectorDialer) ListenPacket(ctx context.Context, addr string) (net.PacketConn, error) {
	targetID := d.Selected()
	if targetID == d.id {
		return nil, fmt.Errorf("selector group %q refers to itself", d.name)
	}
	target, ok := d.registry.Get(targetID)
	if !ok {
		return nil, fmt.Errorf("selector group %q target %q unavailable", d.name, targetID)
	}
	return target.ListenPacket(ctx, addr)
}

// FallbackDialer tries members strictly in order until one succeeds (Clash `fallback` group).
type FallbackDialer struct {
	id       string
	name     string
	members  []string
	registry *Registry
}

func NewFallbackDialer(id, name string, members []string, reg *Registry) *FallbackDialer {
	return &FallbackDialer{
		id:       id,
		name:     name,
		members:  append([]string(nil), members...),
		registry: reg,
	}
}

func (d *FallbackDialer) ID() string       { return d.id }
func (d *FallbackDialer) Name() string     { return d.name }
func (d *FallbackDialer) Protocol() string { return "FALLBACK" }
func (d *FallbackDialer) Close() error     { return nil }

func (d *FallbackDialer) SupportUDP() bool {
	for _, m := range d.members {
		if m == d.id {
			continue
		}
		if md, ok := d.registry.Get(m); ok && md.SupportUDP() {
			return true
		}
	}
	return false
}

func (d *FallbackDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.DialThrough(ctx, nil, network, addr)
}

func (d *FallbackDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	var lastErr error
	for _, m := range d.members {
		if m == d.id {
			continue
		}
		md, ok := d.registry.Get(m)
		if !ok {
			continue
		}
		var (
			conn net.Conn
			err  error
		)
		if upstream != nil {
			conn, err = md.DialThrough(ctx, upstream, network, addr)
		} else {
			conn, err = md.DialContext(ctx, network, addr)
		}
		if err == nil {
			return conn, nil
		}
		lastErr = err
	}
	if lastErr == nil {
		lastErr = errors.New("no available members in fallback group")
	}
	return nil, fmt.Errorf("fallback group %q failed: %w", d.name, lastErr)
}

func (d *FallbackDialer) ListenPacket(ctx context.Context, addr string) (net.PacketConn, error) {
	var lastErr error
	for _, m := range d.members {
		if m == d.id {
			continue
		}
		md, ok := d.registry.Get(m)
		if !ok || !md.SupportUDP() {
			continue
		}
		pc, err := md.ListenPacket(ctx, addr)
		if err == nil {
			return pc, nil
		}
		lastErr = err
	}
	if lastErr == nil {
		lastErr = errors.New("no UDP-capable member in fallback group")
	}
	return nil, fmt.Errorf("fallback group %q UDP failed: %w", d.name, lastErr)
}
