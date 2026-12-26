//go:build !darwin && !windows

package sys

func initNativeMenuBarSpeed(_ bool)                 {}
func updateNativeMenuBarSpeed(_ bool, _, _ string) {}
func stopNativeMenuBarSpeed()                      {}
