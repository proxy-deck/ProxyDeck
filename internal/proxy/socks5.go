package proxy

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"

	"proxydeck/internal/model"
)

// SOCKS5Dialer implements RFC 1928 SOCKS5 TCP CONNECT and UDP ASSOCIATE.
type SOCKS5Dialer struct {
	node  model.ProxyNode
	hooks *OutboundHooks
}

func NewSOCKS5Dialer(node model.ProxyNode, hooks *OutboundHooks) *SOCKS5Dialer {
	if hooks == nil {
		hooks = NewOutboundHooks()
	}
	return &SOCKS5Dialer{node: node, hooks: hooks}
}

func (d *SOCKS5Dialer) ID() string       { return d.node.ID }
func (d *SOCKS5Dialer) Name() string     { return d.node.Name }
func (d *SOCKS5Dialer) Protocol() string { return "SOCKS5" }
func (d *SOCKS5Dialer) SupportUDP() bool { return d.node.UDP }
func (d *SOCKS5Dialer) Close() error     { return nil }

func (d *SOCKS5Dialer) serverAddr() string {
	return net.JoinHostPort(d.node.Host, strconv.Itoa(d.node.Port))
}

func (d *SOCKS5Dialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.DialThrough(ctx, d.hooks.DialContext, network, addr)
}

func (d *SOCKS5Dialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	if strings.HasPrefix(network, "udp") {
		return nil, errors.New("socks5: use ListenPacket for UDP")
	}
	conn, err := upstream(ctx, "tcp", d.serverAddr())
	if err != nil {
		return nil, fmt.Errorf("socks5 dial %s: %w", d.serverAddr(), err)
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
		defer func() { _ = conn.SetDeadline(timeZero) }()
	}
	if err := d.handshake(conn); err != nil {
		_ = conn.Close()
		return nil, err
	}
	if _, err := d.request(conn, 0x01, addr); err != nil {
		_ = conn.Close()
		return nil, err
	}
	return conn, nil
}

func (d *SOCKS5Dialer) ListenPacket(ctx context.Context, _ string) (net.PacketConn, error) {
	ctrlConn, err := d.hooks.DialContext(ctx, "tcp", d.serverAddr())
	if err != nil {
		return nil, fmt.Errorf("socks5 udp ctrl dial: %w", err)
	}
	if err := d.handshake(ctrlConn); err != nil {
		_ = ctrlConn.Close()
		return nil, err
	}
	relayAddr, err := d.request(ctrlConn, 0x03, "0.0.0.0:0")
	if err != nil {
		_ = ctrlConn.Close()
		return nil, err
	}
	rHost, rPort, err := net.SplitHostPort(relayAddr)
	if err != nil {
		_ = ctrlConn.Close()
		return nil, err
	}
	if rHost == "0.0.0.0" || rHost == "::" || rHost == "" {
		rHost = d.node.Host
	}
	udpAddr, err := d.hooks.ResolveUDPAddr(ctx, "udp", net.JoinHostPort(rHost, rPort))
	if err != nil {
		_ = ctrlConn.Close()
		return nil, err
	}
	pc, err := d.hooks.ListenPacket(ctx, "udp", ":0")
	if err != nil {
		_ = ctrlConn.Close()
		return nil, err
	}
	return &socks5PacketConn{
		PacketConn: pc,
		ctrlConn:   ctrlConn,
		relayAddr:  udpAddr,
	}, nil
}

func (d *SOCKS5Dialer) handshake(conn net.Conn) error {
	useAuth := d.node.Username != ""
	if useAuth {
		_, err := conn.Write([]byte{0x05, 0x02, 0x00, 0x02})
		if err != nil {
			return fmt.Errorf("socks5 greeting: %w", err)
		}
	} else {
		_, err := conn.Write([]byte{0x05, 0x01, 0x00})
		if err != nil {
			return fmt.Errorf("socks5 greeting: %w", err)
		}
	}
	resp := make([]byte, 2)
	if _, err := io.ReadFull(conn, resp); err != nil {
		return fmt.Errorf("socks5 greeting reply: %w", err)
	}
	if resp[0] != 0x05 {
		return fmt.Errorf("socks5 invalid version: %d", resp[0])
	}
	switch resp[1] {
	case 0x00:
		return nil
	case 0x02:
		if len(d.node.Username) > 255 || len(d.node.Password) > 255 {
			return errors.New("socks5 credentials too long")
		}
		buf := make([]byte, 0, 3+len(d.node.Username)+len(d.node.Password))
		buf = append(buf, 0x01, byte(len(d.node.Username)))
		buf = append(buf, d.node.Username...)
		buf = append(buf, byte(len(d.node.Password)))
		buf = append(buf, d.node.Password...)
		if _, err := conn.Write(buf); err != nil {
			return fmt.Errorf("socks5 auth write: %w", err)
		}
		authResp := make([]byte, 2)
		if _, err := io.ReadFull(conn, authResp); err != nil {
			return fmt.Errorf("socks5 auth reply: %w", err)
		}
		if authResp[1] != 0x00 {
			return errors.New("socks5 authentication failed")
		}
		return nil
	default:
		return fmt.Errorf("socks5 no acceptable auth method: %d", resp[1])
	}
}

func (d *SOCKS5Dialer) request(conn net.Conn, cmd byte, addr string) (string, error) {
	encoded, err := encodeSocks5Addr(addr)
	if err != nil {
		return "", err
	}
	req := make([]byte, 0, 3+len(encoded))
	req = append(req, 0x05, cmd, 0x00)
	req = append(req, encoded...)
	if _, err := conn.Write(req); err != nil {
		return "", fmt.Errorf("socks5 request write: %w", err)
	}
	hdr := make([]byte, 4)
	if _, err := io.ReadFull(conn, hdr); err != nil {
		return "", fmt.Errorf("socks5 request reply: %w", err)
	}
	if hdr[0] != 0x05 {
		return "", fmt.Errorf("socks5 invalid reply version: %d", hdr[0])
	}
	if hdr[1] != 0x00 {
		return "", fmt.Errorf("socks5 command %d failed with status %d", cmd, hdr[1])
	}
	var host string
	switch hdr[3] {
	case 0x01:
		b := make([]byte, 4)
		if _, err := io.ReadFull(conn, b); err != nil {
			return "", err
		}
		host = net.IP(b).String()
	case 0x03:
		lb := make([]byte, 1)
		if _, err := io.ReadFull(conn, lb); err != nil {
			return "", err
		}
		b := make([]byte, int(lb[0]))
		if _, err := io.ReadFull(conn, b); err != nil {
			return "", err
		}
		host = string(b)
	case 0x04:
		b := make([]byte, 16)
		if _, err := io.ReadFull(conn, b); err != nil {
			return "", err
		}
		host = net.IP(b).String()
	default:
		return "", fmt.Errorf("socks5 unknown ATYP: %d", hdr[3])
	}
	pb := make([]byte, 2)
	if _, err := io.ReadFull(conn, pb); err != nil {
		return "", err
	}
	port := binary.BigEndian.Uint16(pb)
	return net.JoinHostPort(host, strconv.Itoa(int(port))), nil
}

type socks5PacketConn struct {
	net.PacketConn
	ctrlConn  net.Conn
	relayAddr *net.UDPAddr
}

func (c *socks5PacketConn) WriteTo(p []byte, addr net.Addr) (int, error) {
	enc, err := encodeSocks5Addr(addr.String())
	if err != nil {
		return 0, err
	}
	frame := make([]byte, 0, 3+len(enc)+len(p))
	frame = append(frame, 0x00, 0x00, 0x00)
	frame = append(frame, enc...)
	frame = append(frame, p...)
	if _, err := c.PacketConn.WriteTo(frame, c.relayAddr); err != nil {
		return 0, err
	}
	return len(p), nil
}

func (c *socks5PacketConn) ReadFrom(p []byte) (int, net.Addr, error) {
	buf := make([]byte, len(p)+512)
	n, _, err := c.PacketConn.ReadFrom(buf)
	if err != nil {
		return 0, nil, err
	}
	if n < 7 {
		return 0, nil, errors.New("socks5 udp short packet")
	}
	atyp := buf[3]
	offset := 4
	var host string
	switch atyp {
	case 0x01:
		if n < offset+6 {
			return 0, nil, errors.New("socks5 udp invalid ipv4 packet")
		}
		host = net.IP(buf[offset : offset+4]).String()
		offset += 4
	case 0x03:
		l := int(buf[offset])
		offset++
		if n < offset+l+2 {
			return 0, nil, errors.New("socks5 udp invalid domain packet")
		}
		host = string(buf[offset : offset+l])
		offset += l
	case 0x04:
		if n < offset+18 {
			return 0, nil, errors.New("socks5 udp invalid ipv6 packet")
		}
		host = net.IP(buf[offset : offset+16]).String()
		offset += 16
	default:
		return 0, nil, fmt.Errorf("socks5 udp unknown atyp: %d", atyp)
	}
	port := binary.BigEndian.Uint16(buf[offset : offset+2])
	offset += 2
	copied := copy(p, buf[offset:n])
	var addr net.Addr
	if ip := net.ParseIP(host); ip != nil {
		addr = &net.UDPAddr{IP: ip, Port: int(port)}
	} else {
		addr = &domainAddr{host: host, port: int(port)}
	}
	return copied, addr, nil
}

func (c *socks5PacketConn) Close() error {
	_ = c.ctrlConn.Close()
	return c.PacketConn.Close()
}

type domainAddr struct {
	host string
	port int
}

func (a *domainAddr) Network() string { return "udp" }
func (a *domainAddr) String() string  { return net.JoinHostPort(a.host, strconv.Itoa(a.port)) }
