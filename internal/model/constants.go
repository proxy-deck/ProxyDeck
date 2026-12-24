package model

import "time"

// DefaultHTTPTimeout is the unified timeout applied to outbound and IPC HTTP requests.
const DefaultHTTPTimeout = 30 * time.Second

// DefaultLatencyTestTimeoutSec is the default per-node latency test timeout in seconds.
const DefaultLatencyTestTimeoutSec = 5
