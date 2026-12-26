//go:build !darwin

package sys

// SetDockIconVisible is a no-op on non-macOS platforms.
func SetDockIconVisible(_ bool) {}
