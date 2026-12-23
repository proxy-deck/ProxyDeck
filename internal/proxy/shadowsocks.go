package proxy

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	shadowsocks "github.com/sagernet/sing-shadowsocks"
	"github.com/sagernet/sing-shadowsocks/shadowimpl"
	M "github.com/sagernet/sing/common/metadata"
	N "github.com/sagernet/sing/common/network"

	"proxydeck/internal/model"
)

// ShadowsocksDialer wraps github.com/sagernet/sing-shadowsocks.
type ShadowsocksDialer struct {
	node   model.ProxyNode
	hooks  *OutboundHooks
	method shadowsocks.Method
}

func NewShadowsocksDialer(node model.ProxyNode, hooks *OutboundHooks) (*ShadowsocksDialer, error) {
	if hooks == nil {
		hooks = NewOutboundHooks()
	}
	cipherName := "aes-256-gcm"
	if node.Extra != nil && node.Extra.Cipher != "" {
		cipherName = node.Extra.Cipher
	}
	method, err := shadowimpl.FetchMethod(cipherName, node.Password, time.Now)
	if err != nil {
		return nil, fmt.Errorf("shadowsocks method %s: %w", cipherName, err)
	}
	return &ShadowsocksDialer{
		node:   node,
		hooks:  hooks,
		method: method,
	}, nil
}

func (d *ShadowsocksDialer) ID() string       { return d.node.ID }
func (d *ShadowsocksDialer) Name() string     { return d.node.Name }
func (d *ShadowsocksDialer) Protocol() string { return "SS" }
func (d *ShadowsocksDialer) SupportUDP() bool { return d.node.UDP }
func (d *ShadowsocksDialer) Close() error     { return nil }

func (d *ShadowsocksDialer) serverAddr() string {
	return net.JoinHostPort(d.node.Host, strconv.Itoa(d.node.Port))
}

func (d *ShadowsocksDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.DialThrough(ctx, d.hooks.DialContext, network, addr)
}

func (d *ShadowsocksDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	if strings.HasPrefix(network, "udp") {
		return nil, errors.New("shadowsocks: use ListenPacket for UDP")
	}
	rawConn, err := upstream(ctx, "tcp", d.serverAddr())
	if err != nil {
		return nil, fmt.Errorf("shadowsocks dial %s: %w", d.serverAddr(), err)
	}
	dest := M.ParseSocksaddr(addr)
	conn, err := d.method.DialConn(rawConn, dest)
	if err != nil {
		_ = rawConn.Close()
		return nil, fmt.Errorf("shadowsocks wrap conn: %w", err)
	}
	return conn, nil
}

func (d *ShadowsocksDialer) ListenPacket(ctx context.Context, _ string) (net.PacketConn, error) {
	rawConn, err := d.hooks.ListenPacket(ctx, "udp", ":0")
	if err != nil {
		return nil, err
	}
	udpAddr, err := d.hooks.ResolveUDPAddr(ctx, "udp", d.serverAddr())
	if err != nil {
		_ = rawConn.Close()
		return nil, err
	}
	wrapped := d.method.DialPacketConn(&connectedPacketConn{PacketConn: rawConn, remote: udpAddr})
	return &ssPacketConn{pc: wrapped}, nil
}

type connectedPacketConn struct {
	net.PacketConn
	remote *net.UDPAddr
}

func (c *connectedPacketConn) Read(b []byte) (int, error) {
	n, _, err := c.PacketConn.ReadFrom(b)
	return n, err
}

func (c *connectedPacketConn) Write(b []byte) (int, error) {
	return c.PacketConn.WriteTo(b, c.remote)
}

func (c *connectedPacketConn) RemoteAddr() net.Addr { return c.remote }

type ssPacketConn struct {
	pc N.NetPacketConn
}

func (c *ssPacketConn) ReadFrom(p []byte) (int, net.Addr, error) {
	n, addr, err := c.pc.ReadFrom(p)
	return n, addr, err
}

func (c *ssPacketConn) WriteTo(p []byte, addr net.Addr) (int, error) {
	return c.pc.WriteTo(p, addr)
}

func (c *ssPacketConn) Close() error                       { return c.pc.Close() }
func (c *ssPacketConn) LocalAddr() net.Addr                { return c.pc.LocalAddr() }
func (c *ssPacketConn) SetDeadline(t time.Time) error      { return c.pc.SetDeadline(t) }
func (c *ssPacketConn) SetReadDeadline(t time.Time) error  { return c.pc.SetReadDeadline(t) }
func (c *ssPacketConn) SetWriteDeadline(t time.Time) error { return c.pc.SetWriteDeadline(t) }
