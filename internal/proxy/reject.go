package proxy

import (
	"context"
	"net"
)

// RejectDialer blocks all connections with ErrRejected.
type RejectDialer struct{}

func NewRejectDialer() *RejectDialer { return &RejectDialer{} }

func (d *RejectDialer) ID() string       { return "REJECT" }
func (d *RejectDialer) Name() string     { return "REJECT · 阻断" }
func (d *RejectDialer) Protocol() string { return "REJECT" }
func (d *RejectDialer) SupportUDP() bool { return false }

func (d *RejectDialer) DialContext(context.Context, string, string) (net.Conn, error) {
	return nil, ErrRejected
}

func (d *RejectDialer) DialThrough(context.Context, ContextDialer, string, string) (net.Conn, error) {
	return nil, ErrRejected
}

func (d *RejectDialer) ListenPacket(context.Context, string) (net.PacketConn, error) {
	return nil, ErrRejected
}

func (d *RejectDialer) Close() error { return nil }
