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
	return d.supportUDPVisited(map[string]bool{d.id: true})
}

func (d *SelectorDialer) supportUDPVisited(visited map[string]bool) bool {
	if target, ok := d.registry.Get(d.Selected()); ok {
		return supportUDPVisited(target, visited)
	}
	return false
}

func (d *SelectorDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.DialThrough(ctx, nil, network, addr)
}

func (d *SelectorDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	nextCtx, ok := enterDialGroup(ctx, d.id)
	if !ok {
		return nil, fmt.Errorf("selector group %q detected cycle", d.name)
	}
	targetID := d.Selected()
	target, exists := d.registry.Get(targetID)
	if !exists {
		return nil, fmt.Errorf("selector group %q target %q unavailable", d.name, targetID)
	}
	if upstream != nil {
		return target.DialThrough(nextCtx, upstream, network, addr)
	}
	return target.DialContext(nextCtx, network, addr)
}

func (d *SelectorDialer) ListenPacket(ctx context.Context, addr string) (net.PacketConn, error) {
	nextCtx, ok := enterDialGroup(ctx, d.id)
	if !ok {
		return nil, fmt.Errorf("selector group %q detected cycle", d.name)
	}
	targetID := d.Selected()
	target, exists := d.registry.Get(targetID)
	if !exists {
		return nil, fmt.Errorf("selector group %q target %q unavailable", d.name, targetID)
	}
	return target.ListenPacket(nextCtx, addr)
}

type dialVisitedKey struct{}

func enterDialGroup(ctx context.Context, groupID string) (context.Context, bool) {
	if ctx == nil {
		ctx = context.Background()
	}
	visited, _ := ctx.Value(dialVisitedKey{}).(map[string]bool)
	if visited != nil && visited[groupID] {
		return ctx, false
	}
	next := make(map[string]bool, len(visited)+1)
	for k, v := range visited {
		next[k] = v
	}
	next[groupID] = true
	return context.WithValue(ctx, dialVisitedKey{}, next), true
}

func supportUDPVisited(d Dialer, visited map[string]bool) bool {
	if d == nil {
		return false
	}
	id := d.ID()
	if visited[id] {
		return false
	}
	next := make(map[string]bool, len(visited)+1)
	for k, v := range visited {
		next[k] = v
	}
	next[id] = true
	switch g := d.(type) {
	case *SelectorDialer:
		return g.supportUDPVisited(next)
	case *FallbackDialer:
		return g.supportUDPVisited(next)
	case *LoadBalanceDialer:
		return g.supportUDPVisited(next)
	default:
		return d.SupportUDP()
	}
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
	return d.supportUDPVisited(map[string]bool{d.id: true})
}

func (d *FallbackDialer) supportUDPVisited(visited map[string]bool) bool {
	for _, m := range d.members {
		if visited[m] {
			continue
		}
		if md, ok := d.registry.Get(m); ok && supportUDPVisited(md, visited) {
			return true
		}
	}
	return false
}

func (d *FallbackDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.DialThrough(ctx, nil, network, addr)
}

func (d *FallbackDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	nextCtx, ok := enterDialGroup(ctx, d.id)
	if !ok {
		return nil, fmt.Errorf("fallback group %q detected cycle", d.name)
	}
	var lastErr error
	for _, m := range d.members {
		if err := nextCtx.Err(); err != nil {
			return nil, err
		}
		if m == d.id {
			continue
		}
		md, exists := d.registry.Get(m)
		if !exists {
			continue
		}
		var (
			conn net.Conn
			err  error
		)
		if upstream != nil {
			conn, err = md.DialThrough(nextCtx, upstream, network, addr)
		} else {
			conn, err = md.DialContext(nextCtx, network, addr)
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
	nextCtx, ok := enterDialGroup(ctx, d.id)
	if !ok {
		return nil, fmt.Errorf("fallback group %q detected cycle", d.name)
	}
	var lastErr error
	for _, m := range d.members {
		if err := nextCtx.Err(); err != nil {
			return nil, err
		}
		if m == d.id {
			continue
		}
		md, exists := d.registry.Get(m)
		if !exists || !supportUDPVisited(md, map[string]bool{d.id: true}) {
			continue
		}
		pc, err := md.ListenPacket(nextCtx, addr)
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
