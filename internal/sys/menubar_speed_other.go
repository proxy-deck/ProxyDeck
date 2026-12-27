//go:build !darwin && !windows

package sys

func setNativeMenuBarIcon(_ []byte)                        {}
func setNativeMenuBarMenu(_ func(), _ []TrayMenuItem)      {}
func initNativeMenuBarSpeed(_ bool)                        {}
func updateNativeMenuBarSpeed(_ bool, _, _ string)         {}
func stopNativeMenuBarSpeed()                              {}
