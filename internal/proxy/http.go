package proxy

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"proxydeck/internal/model"
)

var timeZero = time.Time{}

// HTTPDialer implements HTTP and HTTPS CONNECT tunneling.
type HTTPDialer struct {
	node  model.ProxyNode
	hooks *OutboundHooks
}

func NewHTTPDialer(node model.ProxyNode, hooks *OutboundHooks) *HTTPDialer {
	if hooks == nil {
		hooks = NewOutboundHooks()
	}
	return &HTTPDialer{node: node, hooks: hooks}
}

func (d *HTTPDialer) ID() string       { return d.node.ID }
func (d *HTTPDialer) Name() string     { return d.node.Name }
func (d *HTTPDialer) Protocol() string { return d.node.Protocol }
func (d *HTTPDialer) SupportUDP() bool { return false }
func (d *HTTPDialer) Close() error     { return nil }

func (d *HTTPDialer) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	return d.DialThrough(ctx, d.hooks.DialContext, network, addr)
}

func (d *HTTPDialer) DialThrough(ctx context.Context, upstream ContextDialer, network, addr string) (net.Conn, error) {
	if strings.HasPrefix(network, "udp") {
		return nil, errors.New("http proxy does not support UDP")
	}
	serverAddr := net.JoinHostPort(d.node.Host, strconv.Itoa(d.node.Port))
	conn, err := upstream(ctx, "tcp", serverAddr)
	if err != nil {
		return nil, fmt.Errorf("http proxy dial %s: %w", serverAddr, err)
	}
	useTLS := strings.EqualFold(d.node.Protocol, "HTTPS") || (d.node.Extra != nil && d.node.Extra.TLS)
	if useTLS {
		sni := d.node.Host
		skipVerify := false
		if d.node.Extra != nil {
			if d.node.Extra.SNI != "" {
				sni = d.node.Extra.SNI
			}
			skipVerify = d.node.Extra.SkipCertVerify
		}
		tlsConn := tls.Client(conn, &tls.Config{
			ServerName:         sni,
			InsecureSkipVerify: skipVerify,
		})
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			_ = conn.Close()
			return nil, fmt.Errorf("http proxy tls: %w", err)
		}
		conn = tlsConn
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
		defer func() { _ = conn.SetDeadline(timeZero) }()
	}

	req := fmt.Sprintf("CONNECT %s HTTP/1.1\r\nHost: %s\r\n", addr, addr)
	if d.node.Username != "" {
		req += fmt.Sprintf("Proxy-Authorization: %s\r\n", basicAuthHeader(d.node.Username, d.node.Password))
	}
	req += "Proxy-Connection: keep-alive\r\n\r\n"
	if _, err := conn.Write([]byte(req)); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("http connect write: %w", err)
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, &http.Request{Method: http.MethodConnect})
	if err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("http connect read: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		_ = conn.Close()
		return nil, fmt.Errorf("http connect rejected: %s", resp.Status)
	}
	return &bufferedConn{Conn: conn, reader: br}, nil
}

func (d *HTTPDialer) ListenPacket(context.Context, string) (net.PacketConn, error) {
	return nil, errors.New("http proxy does not support UDP")
}

type bufferedConn struct {
	net.Conn
	reader *bufio.Reader
}

func (c *bufferedConn) Read(p []byte) (int, error) {
	return c.reader.Read(p)
}
