package sys

// TrayMenuItem describes a native menu item attached to the macOS status bar item.
type TrayMenuItem struct {
	Label     string
	Separator bool
	OnClick   func()
}
