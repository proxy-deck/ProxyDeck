//go:build darwin

package sys

import "C"
import "sync"

var (
	menuBarCallbackMu sync.RWMutex
	menuBarOnClick    func()
	menuBarActions    []func()
)

func setMenuBarCallbacks(onClick func(), actions []func()) {
	menuBarCallbackMu.Lock()
	menuBarOnClick = onClick
	menuBarActions = actions
	menuBarCallbackMu.Unlock()
}

//export proxydeckMenuBarClick
func proxydeckMenuBarClick() {
	menuBarCallbackMu.RLock()
	fn := menuBarOnClick
	menuBarCallbackMu.RUnlock()
	if fn != nil {
		go fn()
	}
}

//export proxydeckMenuBarMenuAction
func proxydeckMenuBarMenuAction(index C.int) {
	menuBarCallbackMu.RLock()
	i := int(index)
	var fn func()
	if i >= 0 && i < len(menuBarActions) {
		fn = menuBarActions[i]
	}
	menuBarCallbackMu.RUnlock()
	if fn != nil {
		go fn()
	}
}
