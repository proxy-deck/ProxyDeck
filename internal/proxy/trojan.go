package proxy

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"

	"proxydeck/internal/model"
)

// TrojanDialer implements the Trojan protocol over TLS (and optional WebSocket).
type TrojanDialer struct {
	node  model.ProxyNode
	hooks *OutboundHooks
	hash  []byte
}

func NewTrojanDialer(node model.ProxyNode, hooks *OutboundHooks) *TrojanDialer {
	if hooks == nil {
		hooks = NewOutboundHooks()
	}
	sum := sha256.Sum224([]byte(node.Password))
	hashHex := hex.EncodeToString(sum[:])
	return &TrojanDialer{
		node:  node,
		hooks: hooks,
		hash:  []byte(hashHex),
	}
}

func (d *TrojanDialer) ID() string       { return d.node.ID }
func (d *TrojanDialer) Name() string     { return d.node.Name }
func (d *TrojanDialer) Protocol() string { return "Trojan" }
func (d *TrojanDialer) SupportUDP() bool { return d.node.UDP }
func (d *TrojanDialer) Close() error     { return nil }

func (d *TrojanDialer) dialTransport(ctx context.Context, upstream ContextDialer) (net.Conn, error) {
	serverAddr := net.JoinHostPort(d.node.Host, strconv.Itoa(d.node.Port))
	rawConn, err := upstream(ctx, "tcp", serverAddr)
	if err != nil {
		return nil, fmt.Errorf("trojan dial %s: %w", serverAddr, err)
	}
	var sni, network, wsPath, wsHost string
	var skipVerify bool
	var alpn []string
	var wsHeaders map[string]string
	useTLS := true
	if d.node.Extra != nil {
		sni = d.node.Extra.SNI
		skipVerify = d.node.Extra.SkipCertVerify
		alpn = d.node.Extra.ALPN
		network = d.node.Extra.Network
		wsPath = d.node.Extra.WSPath
		wsHost = d.node.Extra.WSHost
		wsHeaders = d.node.Extra.WSHeaders
	}
	return dialTLSOrWS(ctx, rawConn, d.node.Host, useTLS, sni, skipVerify, alpn, network, wsPath, wsHost, wsHeaders)
}

func (d *TrojanDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.DialThrough(ctx, d.hooks.DialContext, network, addr)
}

func (d *TrojanDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	if strings.HasPrefix(network, "udp") {
		return nil, errors.New("trojan: use ListenPacket for UDP")
	}
	conn, err := d.dialTransport(ctx, upstream)
	if err != nil {
		return nil, err
	}
	encAddr, err := encodeSocks5Addr(addr)
	if err != nil {
		_ = conn.Close()
		return nil, err
	}
	hdr := make([]byte, 0, len(d.hash)+2+1+len(encAddr)+2)
	hdr = append(hdr, d.hash...)
	hdr = append(hdr, '\r', '\n', 0x01) // CONNECT
	hdr = append(hdr, encAddr...)
	hdr = append(hdr, '\r', '\n')
	if _, err := conn.Write(hdr); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("trojan write header: %w", err)
	}
	return conn, nil
}

func (d *TrojanDialer) ListenPacket(ctx context.Context, _ string) (net.PacketConn, error) {
	conn, err := d.dialTransport(ctx, d.hooks.DialContext)
	if err != nil {
		return nil, err
	}
	encAddr, _ := encodeSocks5Addr("0.0.0.0:0")
	hdr := make([]byte, 0, len(d.hash)+2+1+len(encAddr)+2)
	hdr = append(hdr, d.hash...)
	hdr = append(hdr, '\r', '\n', 0x03) // UDP ASSOCIATE
	hdr = append(hdr, encAddr...)
	hdr = append(hdr, '\r', '\n')
	if _, err := conn.Write(hdr); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("trojan udp header: %w", err)
	}
	return &trojanPacketConn{Conn: conn}, nil
}

type trojanPacketConn struct {
	net.Conn
}

func (c *trojanPacketConn) WriteTo(p []byte, addr net.Addr) (int, error) {
	enc, err := encodeSocks5Addr(addr.String())
	if err != nil {
		return 0, err
	}
	frame := make([]byte, 0, len(enc)+4+len(p))
	frame = append(frame, enc...)
	lenBuf := make([]byte, 2)
	binary.BigEndian.PutUint16(lenBuf, uint16(len(p)))
	frame = append(frame, lenBuf...)
	frame = append(frame, '\r', '\n')
	frame = append(frame, p...)
	if _, err := c.Conn.Write(frame); err != nil {
		return 0, err
	}
	return len(p), nil
}

func (c *trojanPacketConn) ReadFrom(p []byte) (int, net.Addr, error) {
	atypBuf := make([]byte, 1)
	if _, err := io.ReadFull(c.Conn, atypBuf); err != nil {
		return 0, nil, err
	}
	var host string
	switch atypBuf[0] {
	case 0x01:
		b := make([]byte, 4)
		if _, err := io.ReadFull(c.Conn, b); err != nil {
			return 0, nil, err
		}
		host = net.IP(b).String()
	case 0x03:
		lb := make([]byte, 1)
		if _, err := io.ReadFull(c.Conn, lb); err != nil {
			return 0, nil, err
		}
		b := make([]byte, int(lb[0]))
		if _, err := io.ReadFull(c.Conn, b); err != nil {
			return 0, nil, err
		}
		host = string(b)
	case 0x04:
		b := make([]byte, 16)
		if _, err := io.ReadFull(c.Conn, b); err != nil {
			return 0, nil, err
		}
		host = net.IP(b).String()
	default:
		return 0, nil, fmt.Errorf("trojan udp unknown atyp: %d", atypBuf[0])
	}
	meta := make([]byte, 6) // 2 port + 2 len + 2 CRLF
	if _, err := io.ReadFull(c.Conn, meta); err != nil {
		return 0, nil, err
	}
	port := binary.BigEndian.Uint16(meta[0:2])
	payloadLen := int(binary.BigEndian.Uint16(meta[2:4]))
	payload := make([]byte, payloadLen)
	if _, err := io.ReadFull(c.Conn, payload); err != nil {
		return 0, nil, err
	}
	n := copy(p, payload)
	var addr net.Addr
	if ip := net.ParseIP(host); ip != nil {
		addr = &net.UDPAddr{IP: ip, Port: int(port)}
	} else {
		addr = &domainAddr{host: host, port: int(port)}
	}
	return n, addr, nil
}
