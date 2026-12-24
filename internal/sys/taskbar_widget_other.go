//go:build !windows

package sys

// TaskbarWidget is a no-op stub on non-Windows platforms.
type TaskbarWidget struct{}

func NewTaskbarWidget(_ func()) *TaskbarWidget { return &TaskbarWidget{} }
func (w *TaskbarWidget) Start()                {}
func (w *TaskbarWidget) Stop()                 {}
func (w *TaskbarWidget) Update(_, _ int64)     {}
func (w *TaskbarWidget) SetVisible(_ bool)     {}
func (w *TaskbarWidget) SetPrimaryColor(_ string) {}
func (w *TaskbarWidget) IsVisible() bool       { return false }
