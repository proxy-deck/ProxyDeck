//go:build !windows

package sys

import (
	"fmt"
	"sync"
)

// TaskbarWidget tracks live speed display state on non-Windows platforms.
// On macOS, it drives a single unified NSStatusItem containing both the
// ProxyDeck template icon and two stacked speed rows with diagonal arrows.
type TaskbarWidget struct {
	mu        sync.Mutex
	visible   bool
	started   bool
	up        int64
	down      int64
	lastKey   string
	onClick   func()
	onLabel   func(string)
	baseIcon  []byte
	menuItems []TrayMenuItem
}

func NewTaskbarWidget(onClick func()) *TaskbarWidget {
	return &TaskbarWidget{onClick: onClick}
}
func (w *TaskbarWidget) SetPrimaryColor(_ string) {}
func (w *TaskbarWidget) SetBaseIcon(icon []byte) {
	w.mu.Lock()
	w.baseIcon = icon
	w.mu.Unlock()
	setNativeMenuBarIcon(icon)
}
func (w *TaskbarWidget) SetMenuItems(items []TrayMenuItem) {
	w.mu.Lock()
	w.menuItems = items
	onClick := w.onClick
	w.mu.Unlock()
	setNativeMenuBarMenu(onClick, items)
}
func (w *TaskbarWidget) SetIconHandler(_ func([]byte)) {}

func (w *TaskbarWidget) Start() {
	w.mu.Lock()
	w.started = true
	visible := w.visible
	icon := w.baseIcon
	items := w.menuItems
	onClick := w.onClick
	w.mu.Unlock()
	if len(icon) > 0 {
		setNativeMenuBarIcon(icon)
	}
	if len(items) > 0 || onClick != nil {
		setNativeMenuBarMenu(onClick, items)
	}
	initNativeMenuBarSpeed(visible)
	w.emit(true)
}

func (w *TaskbarWidget) Stop() {
	w.mu.Lock()
	w.started = false
	w.mu.Unlock()
	stopNativeMenuBarSpeed()
}

// SetLabelHandler registers a callback invoked whenever the formatted status label changes.
func (w *TaskbarWidget) SetLabelHandler(fn func(string)) {
	w.mu.Lock()
	w.onLabel = fn
	w.mu.Unlock()
	w.emit(true)
}

func (w *TaskbarWidget) SetVisible(v bool) {
	w.mu.Lock()
	w.visible = v
	w.mu.Unlock()
	w.emit(false)
}

func (w *TaskbarWidget) IsVisible() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.visible
}

func (w *TaskbarWidget) Update(up, down int64) {
	w.mu.Lock()
	w.up = up
	w.down = down
	w.mu.Unlock()
	w.emit(false)
}

func (w *TaskbarWidget) emit(force bool) {
	w.mu.Lock()
	started := w.started
	onLabel := w.onLabel
	visible := w.visible
	up := w.up
	down := w.down

	var key, upText, downText, label string
	if visible {
		upText = formatMenuBarRate(up)
		downText = formatMenuBarRate(down)
		key = "on|" + upText + "|" + downText
		label = fmt.Sprintf("↑%s ↓%s", upText, downText)
	} else {
		key = "off"
		upText = "0 B/s"
		downText = "0 B/s"
	}
	if !force && key == w.lastKey {
		w.mu.Unlock()
		return
	}
	w.lastKey = key
	w.mu.Unlock()

	if started {
		updateNativeMenuBarSpeed(visible, upText, downText)
	}
	if onLabel != nil {
		onLabel(label)
	}
}

func formatMenuBarRate(b int64) string {
	if b <= 0 {
		return "0 B/s"
	}
	const (
		kb = 1024
		mb = 1024 * kb
		gb = 1024 * mb
	)
	switch {
	case b < kb:
		return fmt.Sprintf("%d B/s", b)
	case b < 100*kb:
		return fmt.Sprintf("%.1f KB/s", float64(b)/kb)
	case b < mb:
		return fmt.Sprintf("%.0f KB/s", float64(b)/kb)
	case b < 100*mb:
		return fmt.Sprintf("%.1f MB/s", float64(b)/mb)
	case b < gb:
		return fmt.Sprintf("%.0f MB/s", float64(b)/mb)
	default:
		return fmt.Sprintf("%.1f GB/s", float64(b)/gb)
	}
}
