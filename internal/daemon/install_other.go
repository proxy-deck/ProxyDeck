//go:build !darwin && !windows

package daemon

import "errors"

func IsInstalled() bool          { return false }
func Install(_ string) error     { return errors.New("当前系统暂不支持自动安装后台服务") }
func Uninstall() error           { return errors.New("当前系统暂不支持自动卸载后台服务") }
