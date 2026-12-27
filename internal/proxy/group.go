package proxy

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"net"
	"sort"
	"sync"
	"sync/atomic"
)

// LoadBalanceDialer distributes connections across member dialers with automatic failover.
type LoadBalanceDialer struct {
	id        string
	name      string
	strategy  string // round-robin | least-conn | lowest-latency | random
	registry  *Registry
	members   []string
	rrCounter atomic.Uint64
	mu        sync.Mutex
	active    map[string]*atomic.Int64
}

func NewLoadBalanceDialer(id, name, strategy string, members []string, reg *Registry) *LoadBalanceDialer {
	if strategy == "" {
		strategy = "round-robin"
	}
	active := make(map[string]*atomic.Int64, len(members))
	for _, m := range members {
		active[m] = &atomic.Int64{}
	}
	return &LoadBalanceDialer{
		id:       id,
		name:     name,
		strategy: strategy,
		registry: reg,
		members:  append([]string(nil), members...),
		active:   active,
	}
}

func (d *LoadBalanceDialer) ID() string       { return d.id }
func (d *LoadBalanceDialer) Name() string     { return d.name }
func (d *LoadBalanceDialer) Protocol() string { return "LB" }
func (d *LoadBalanceDialer) Close() error     { return nil }

func (d *LoadBalanceDialer) SupportUDP() bool {
	return d.supportUDPVisited(map[string]bool{d.id: true})
}

func (d *LoadBalanceDialer) supportUDPVisited(visited map[string]bool) bool {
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

func (d *LoadBalanceDialer) orderedCandidates() []string {
	candidates := make([]string, 0, len(d.members))
	for _, m := range d.members {
		if m == d.id {
			continue
		}
		if _, ok := d.registry.Get(m); ok {
			candidates = append(candidates, m)
		}
	}
	if len(candidates) <= 1 {
		return candidates
	}
	switch d.strategy {
	case "least-conn":
		sort.SliceStable(candidates, func(i, j int) bool {
			return d.getActive(candidates[i]).Load() < d.getActive(candidates[j]).Load()
		})
	case "lowest-latency":
		sort.SliceStable(candidates, func(i, j int) bool {
			li := d.registry.LatencyOf(candidates[i])
			lj := d.registry.LatencyOf(candidates[j])
			if li <= 0 {
				li = 999999
			}
			if lj <= 0 {
				lj = 999999
			}
			return li < lj
		})
	case "random":
		rand.Shuffle(len(candidates), func(i, j int) {
			candidates[i], candidates[j] = candidates[j], candidates[i]
		})
	default: // round-robin
		start := int((d.rrCounter.Add(1) - 1) % uint64(len(candidates)))
		rotated := make([]string, len(candidates))
		for i := range candidates {
			rotated[i] = candidates[(start+i)%len(candidates)]
		}
		candidates = rotated
	}
	return candidates
}

func (d *LoadBalanceDialer) getActive(id string) *atomic.Int64 {
	d.mu.Lock()
	defer d.mu.Unlock()
	c, ok := d.active[id]
	if !ok {
		c = &atomic.Int64{}
		d.active[id] = c
	}
	return c
}

func (d *LoadBalanceDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.DialThrough(ctx, nil, network, addr)
}

func (d *LoadBalanceDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	nextCtx, ok := enterDialGroup(ctx, d.id)
	if !ok {
		return nil, fmt.Errorf("proxy group %s detected cycle", d.name)
	}
	candidates := d.orderedCandidates()
	if len(candidates) == 0 {
		return nil, fmt.Errorf("proxy group %s has no available members", d.name)
	}
	var lastErr error
	for _, m := range candidates {
		if err := nextCtx.Err(); err != nil {
			return nil, err
		}
		md, exists := d.registry.Get(m)
		if !exists {
			continue
		}
		counter := d.getActive(m)
		counter.Add(1)
		var conn net.Conn
		var err error
		if upstream != nil {
			conn, err = md.DialThrough(nextCtx, upstream, network, addr)
		} else {
			conn, err = md.DialContext(nextCtx, network, addr)
		}
		if err == nil {
			return &countedConn{Conn: conn, counter: counter}, nil
		}
		counter.Add(-1)
		lastErr = err
	}
	if lastErr == nil {
		lastErr = errors.New("all load-balance members failed")
	}
	return nil, lastErr
}

func (d *LoadBalanceDialer) ListenPacket(ctx context.Context, addr string) (net.PacketConn, error) {
	nextCtx, ok := enterDialGroup(ctx, d.id)
	if !ok {
		return nil, fmt.Errorf("proxy group %s detected cycle", d.name)
	}
	candidates := d.orderedCandidates()
	var lastErr error
	for _, m := range candidates {
		if err := nextCtx.Err(); err != nil {
			return nil, err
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
		lastErr = fmt.Errorf("proxy group %s has no UDP-capable members", d.name)
	}
	return nil, lastErr
}

type countedConn struct {
	net.Conn
	counter *atomic.Int64
	once    sync.Once
}

func (c *countedConn) Close() error {
	c.once.Do(func() {
		c.counter.Add(-1)
	})
	return c.Conn.Close()
}

func (c *countedConn) CloseWrite() error {
	if cw, ok := c.Conn.(interface{ CloseWrite() error }); ok {
		return cw.CloseWrite()
	}
	return nil
}

// ChainDialer routes connections sequentially through multiple proxy hops.
type ChainDialer struct {
	id       string
	name     string
	members  []string
	registry *Registry
}

func NewChainDialer(id, name string, members []string, reg *Registry) *ChainDialer {
	return &ChainDialer{
		id:       id,
		name:     name,
		members:  append([]string(nil), members...),
		registry: reg,
	}
}

func (d *ChainDialer) ID() string       { return d.id }
func (d *ChainDialer) Name() string     { return d.name }
func (d *ChainDialer) Protocol() string { return "Chain" }
func (d *ChainDialer) SupportUDP() bool { return false }
func (d *ChainDialer) Close() error     { return nil }

func (d *ChainDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.DialThrough(ctx, nil, network, addr)
}

func (d *ChainDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	visited := map[string]bool{d.id: true}
	var flat []Dialer
	if err := d.flatten(d.members, visited, &flat); err != nil {
		return nil, err
	}
	if len(flat) == 0 {
		return nil, fmt.Errorf("chain group %s has no available hops", d.name)
	}

	var curDial ContextDialer = upstream
	curKey := UpstreamPoolKeyFromContext(ctx)
	if curDial == nil {
		curDial = d.registry.hooks.DialContext
		curKey = sshDirectPoolKey
	}
	for _, hop := range flat {
		h := hop
		prev := curDial
		hopPoolKey := curKey
		curDial = func(c context.Context, n, a string) (net.Conn, error) {
			return h.DialThrough(WithUpstreamPoolKey(c, hopPoolKey), prev, n, a)
		}
		curKey = joinPoolKey(curKey, "node:"+h.ID())
	}
	return curDial(ctx, network, addr)
}

func (d *ChainDialer) flatten(ids []string, visited map[string]bool, out *[]Dialer) error {
	for _, id := range ids {
		if visited[id] {
			return fmt.Errorf("proxy chain cycle detected involving %s", id)
		}
		md, ok := d.registry.Get(id)
		if !ok {
			return fmt.Errorf("chain hop %s not found", id)
		}
		if subChain, isChain := md.(*ChainDialer); isChain {
			visited[id] = true
			if err := d.flatten(subChain.members, visited, out); err != nil {
				return err
			}
			delete(visited, id)
			continue
		}
		*out = append(*out, md)
	}
	return nil
}

func (d *ChainDialer) ListenPacket(context.Context, string) (net.PacketConn, error) {
	return nil, errors.New("chain proxy groups do not support UDP directly")
}
