//go:build windows

package sys

import (
	"fmt"
	"math"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	wsChild      = 0x40000000
	wsPopup      = 0x80000000
	wsVisible    = 0x10000000
	wsClipSibs   = 0x04000000
	gwlStyle     = -16

	wsExLayered    = 0x00080000
	wsExToolWindow = 0x00000080
	wsExNoActivate = 0x08000000
	wsExTopMost    = 0x00000008

	swpNoActivate = 0x0010
	swpShowWindow = 0x0040
	swpHideWindow = 0x0080
	swpFrameChg   = 0x0020
	hwndTop       = 0

	swShow = 5
	swHide = 0

	wmDestroy     = 0x0002
	wmClose       = 0x0010
	wmTimer       = 0x0113
	wmLButtonUp   = 0x0202
	wmUser        = 0x0400
	wmAppUpdate   = wmUser + 101
	wmAppSetVis   = wmUser + 102
	wmDpiChanged  = 0x02E0

	dtLeft        = 0x00000000
	dtRight       = 0x00000002
	dtVCenter     = 0x00000004
	dtSingleLine  = 0x00000020
	dtNoClip      = 0x00000100
	dtNoPrefix    = 0x00000800

	transparentBk = 1
	biRGB         = 0
	dibRGBColors  = 0
	ulwAlpha      = 0x00000002
	acSrcOver     = 0x00
	acSrcAlpha    = 0x01

	fwNormal           = 400
	defaultCharSet     = 1
	outDefaultPrecis   = 0
	clipDefaultPrecis  = 0
	antialiasedQuality = 4
	defaultPitch       = 0

	timerIDLayout = 1

	personalizeKeyPath = `Software\Microsoft\Windows\CurrentVersion\Themes\Personalize`
)

var (
	user32   = windows.NewLazySystemDLL("user32.dll")
	gdi32    = windows.NewLazySystemDLL("gdi32.dll")
	kernel32 = windows.NewLazySystemDLL("kernel32.dll")

	procRegisterClassExW        = user32.NewProc("RegisterClassExW")
	procCreateWindowExW         = user32.NewProc("CreateWindowExW")
	procDestroyWindow           = user32.NewProc("DestroyWindow")
	procDefWindowProcW          = user32.NewProc("DefWindowProcW")
	procGetMessageW             = user32.NewProc("GetMessageW")
	procTranslateMessage        = user32.NewProc("TranslateMessage")
	procDispatchMessageW        = user32.NewProc("DispatchMessageW")
	procPostMessageW            = user32.NewProc("PostMessageW")
	procPostQuitMessage         = user32.NewProc("PostQuitMessage")
	procFindWindowW             = user32.NewProc("FindWindowW")
	procFindWindowExW           = user32.NewProc("FindWindowExW")
	procGetWindowRect           = user32.NewProc("GetWindowRect")
	procSetParent               = user32.NewProc("SetParent")
	procSetWindowLongW          = user32.NewProc("SetWindowLongW")
	procGetWindowLongW          = user32.NewProc("GetWindowLongW")
	procSetWindowPos            = user32.NewProc("SetWindowPos")
	procShowWindow              = user32.NewProc("ShowWindow")
	procUpdateLayeredWindow     = user32.NewProc("UpdateLayeredWindow")
	procSetTimer                = user32.NewProc("SetTimer")
	procKillTimer               = user32.NewProc("KillTimer")
	procRegisterWindowMessageW  = user32.NewProc("RegisterWindowMessageW")
	procGetDpiForWindow         = user32.NewProc("GetDpiForWindow")
	procLoadCursorW             = user32.NewProc("LoadCursorW")
	procDrawTextW               = user32.NewProc("DrawTextW")
	procGetDC                   = user32.NewProc("GetDC")
	procReleaseDC               = user32.NewProc("ReleaseDC")
	procScreenToClient          = user32.NewProc("ScreenToClient")
	procIsWindow                = user32.NewProc("IsWindow")
	procIsWindowVisible         = user32.NewProc("IsWindowVisible")
	procGetParent               = user32.NewProc("GetParent")
	procGetClassNameW           = user32.NewProc("GetClassNameW")
	procEnumChildWindows        = user32.NewProc("EnumChildWindows")

	procCreateCompatibleDC = gdi32.NewProc("CreateCompatibleDC")
	procDeleteDC           = gdi32.NewProc("DeleteDC")
	procCreateDIBSection   = gdi32.NewProc("CreateDIBSection")
	procSelectObject       = gdi32.NewProc("SelectObject")
	procDeleteObject       = gdi32.NewProc("DeleteObject")
	procCreateFontW        = gdi32.NewProc("CreateFontW")
	procSetBkMode          = gdi32.NewProc("SetBkMode")
	procSetTextColor       = gdi32.NewProc("SetTextColor")

	procGetModuleHandleW = kernel32.NewProc("GetModuleHandleW")
)

type wndClassExW struct {
	cbSize        uint32
	style         uint32
	lpfnWndProc   uintptr
	cbClsExtra    int32
	cbWndExtra    int32
	hInstance     windows.Handle
	hIcon         windows.Handle
	hCursor       windows.Handle
	hbrBackground windows.Handle
	lpszMenuName  *uint16
	lpszClassName *uint16
	hIconSm       windows.Handle
}

type rect struct {
	left, top, right, bottom int32
}

type point struct {
	x, y int32
}

type size struct {
	cx, cy int32
}

type msg struct {
	hwnd    windows.Handle
	message uint32
	wParam  uintptr
	lParam  uintptr
	time    uint32
	pt      point
}

type bitmapInfoHeader struct {
	biSize          uint32
	biWidth         int32
	biHeight        int32
	biPlanes        uint16
	biBitCount      uint16
	biCompression   uint32
	biSizeImage     uint32
	biXPelsPerMeter int32
	biYPelsPerMeter int32
	biClrUsed       uint32
	biClrImportant  uint32
}

type bitmapInfo struct {
	bmiHeader bitmapInfoHeader
	bmiColors [1]uint32
}

type blendFunction struct {
	blendOp             byte
	blendFlags          byte
	sourceConstantAlpha byte
	alphaFormat         byte
}

// TaskbarWidget renders live upload/download speeds inside the Windows taskbar
// immediately to the left of the system tray area (TrayNotifyWnd).
type TaskbarWidget struct {
	mu      sync.Mutex
	started bool
	visible atomic.Bool

	upRate   atomic.Int64
	downRate atomic.Int64
	onClick  func()

	primaryR atomic.Uint32
	primaryG atomic.Uint32
	primaryB atomic.Uint32

	hwnd           atomic.Uintptr
	taskbarHwnd    windows.Handle
	msgTaskbarCrtd uint32
	embedded       bool
	forcePopup     bool

	curW, curH   int32
	curX, curY   int32
	curDPI       uint32
	lightTheme   bool
	font         windows.Handle
	fontSmall    windows.Handle
	stopCh       chan struct{}
	doneCh       chan struct{}
}

var (
	activeWidgetMu sync.Mutex
	activeWidget   *TaskbarWidget

	taskbarWndProcOnce sync.Once
	taskbarWndProcCB   uintptr

	enumSiblingOnce     sync.Once
	enumSiblingCallback uintptr
	enumSiblingMu       sync.Mutex
	enumSiblingTaskbar  windows.Handle
	enumSiblingSelf     windows.Handle
	enumSiblingMaxW     int32
	enumSiblingRects    []rect
)

// NewTaskbarWidget creates a Windows taskbar traffic indicator widget.
// onClick is invoked on a goroutine when the user clicks the widget.
func NewTaskbarWidget(onClick func()) *TaskbarWidget {
	w := &TaskbarWidget{
		onClick: onClick,
		stopCh:  make(chan struct{}),
		doneCh:  make(chan struct{}),
	}
	w.visible.Store(true)
	// Default Ant Design primary blue (#1677ff) to match TitleBar.
	w.primaryR.Store(0x16)
	w.primaryG.Store(0x77)
	w.primaryB.Store(0xff)
	return w
}

// SetPrimaryColor updates the upload arrow icon color (hex "#RRGGBB").
func (w *TaskbarWidget) SetPrimaryColor(hexColor string) {
	if r, g, b, ok := parseHexColor(hexColor); ok {
		w.primaryR.Store(r)
		w.primaryG.Store(g)
		w.primaryB.Store(b)
		if h := windows.Handle(w.hwnd.Load()); h != 0 {
			procPostMessageW.Call(uintptr(h), wmAppUpdate, 0, 0)
		}
	}
}

// Start launches the Win32 message loop on a dedicated OS thread.
func (w *TaskbarWidget) Start() {
	w.mu.Lock()
	if w.started {
		w.mu.Unlock()
		return
	}
	w.started = true
	w.mu.Unlock()

	activeWidgetMu.Lock()
	activeWidget = w
	activeWidgetMu.Unlock()

	go w.runLoop()
}

// SetBaseIcon is a no-op on Windows where the taskbar widget draws directly.
func (w *TaskbarWidget) SetBaseIcon(_ []byte) {}

// SetMenuItems is a no-op on Windows where Wails manages the system tray menu.
func (w *TaskbarWidget) SetMenuItems(_ []TrayMenuItem) {}

// SetIconHandler is a no-op on Windows where the taskbar widget draws directly.
func (w *TaskbarWidget) SetIconHandler(_ func([]byte)) {}

// SetLabelHandler is a no-op on Windows where the taskbar widget draws directly.
func (w *TaskbarWidget) SetLabelHandler(_ func(string)) {}

// Stop destroys the taskbar window and exits the Win32 message loop.
func (w *TaskbarWidget) Stop() {
	w.mu.Lock()
	if !w.started {
		w.mu.Unlock()
		return
	}
	select {
	case <-w.stopCh:
		w.mu.Unlock()
		return
	default:
		close(w.stopCh)
	}
	w.mu.Unlock()

	if h := windows.Handle(w.hwnd.Load()); h != 0 {
		procPostMessageW.Call(uintptr(h), wmClose, 0, 0)
	}
	<-w.doneCh
}

// Update sets the latest upload/download rates in bytes/sec and triggers a redraw.
func (w *TaskbarWidget) Update(upRate, downRate int64) {
	w.upRate.Store(upRate)
	w.downRate.Store(downRate)
	if h := windows.Handle(w.hwnd.Load()); h != 0 {
		procPostMessageW.Call(uintptr(h), wmAppUpdate, 0, 0)
	}
}

// SetVisible shows or hides the taskbar indicator.
func (w *TaskbarWidget) SetVisible(vis bool) {
	w.visible.Store(vis)
	if h := windows.Handle(w.hwnd.Load()); h != 0 {
		var flag uintptr
		if vis {
			flag = 1
		}
		procPostMessageW.Call(uintptr(h), wmAppSetVis, flag, 0)
	}
}

// IsVisible reports whether the widget is currently configured to be shown.
func (w *TaskbarWidget) IsVisible() bool {
	return w.visible.Load()
}

func (w *TaskbarWidget) runLoop() {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	defer close(w.doneCh)
	defer w.releaseFonts()
	defer func() {
		activeWidgetMu.Lock()
		if activeWidget == w {
			activeWidget = nil
		}
		activeWidgetMu.Unlock()
	}()

	className, _ := windows.UTF16PtrFromString("ProxyDeckTaskbarSpeed")
	winTitle, _ := windows.UTF16PtrFromString("ProxyDeck Speed")
	tbCreatedStr, _ := windows.UTF16PtrFromString("TaskbarCreated")
	r, _, _ := procRegisterWindowMessageW.Call(uintptr(unsafe.Pointer(tbCreatedStr)))
	w.msgTaskbarCrtd = uint32(r)

	hInst, _, _ := procGetModuleHandleW.Call(0)
	cursor, _, _ := procLoadCursorW.Call(0, 32649) // IDC_HAND

	taskbarWndProcOnce.Do(func() {
		taskbarWndProcCB = syscall.NewCallback(taskbarWndProc)
	})
	wc := wndClassExW{
		cbSize:        uint32(unsafe.Sizeof(wndClassExW{})),
		lpfnWndProc:   taskbarWndProcCB,
		hInstance:     windows.Handle(hInst),
		hCursor:       windows.Handle(cursor),
		lpszClassName: className,
	}
	procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))

	select {
	case <-w.stopCh:
		return
	default:
	}

	exStyle := uintptr(wsExLayered | wsExToolWindow | wsExNoActivate | wsExTopMost)
	style := uintptr(wsPopup | wsClipSibs)
	hwndPtr, _, _ := procCreateWindowExW.Call(
		exStyle,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(winTitle)),
		style,
		0, 0, 110, 48,
		0, 0, hInst, 0,
	)
	if hwndPtr == 0 {
		return
	}
	hwnd := windows.Handle(hwndPtr)
	w.hwnd.Store(hwndPtr)
	defer w.hwnd.Store(0)

	// Re-check stopCh after publishing hwnd to avoid Stop() racing before hwnd was stored.
	select {
	case <-w.stopCh:
		procDestroyWindow.Call(hwndPtr)
		return
	default:
	}

	w.lightTheme = isTaskbarLightTheme()
	w.attachAndLayout(hwnd)
	w.render(hwnd)

	procSetTimer.Call(hwndPtr, timerIDLayout, 1000, 0)

	var m msg
	for {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(ret) <= 0 {
			break
		}
		procTranslateMessage.Call(uintptr(unsafe.Pointer(&m)))
		procDispatchMessageW.Call(uintptr(unsafe.Pointer(&m)))
	}
}

func taskbarWndProc(hwnd windows.Handle, uMsg uint32, wParam, lParam uintptr) uintptr {
	activeWidgetMu.Lock()
	w := activeWidget
	activeWidgetMu.Unlock()

	if w != nil {
		if w.msgTaskbarCrtd != 0 && uMsg == w.msgTaskbarCrtd {
			w.taskbarHwnd = 0
			w.embedded = false
			w.attachAndLayout(hwnd)
			w.render(hwnd)
			return 0
		}
		switch uMsg {
		case wmTimer:
			if wParam == timerIDLayout {
				light := isTaskbarLightTheme()
				themeChanged := light != w.lightTheme
				w.lightTheme = light
				moved := w.attachAndLayout(hwnd)
				if themeChanged || moved {
					w.render(hwnd)
				}
			}
			return 0
		case wmAppUpdate:
			w.render(hwnd)
			return 0
		case wmAppSetVis:
			if wParam != 0 {
				w.attachAndLayout(hwnd)
				w.render(hwnd)
				procShowWindow.Call(uintptr(hwnd), swShow)
			} else {
				procShowWindow.Call(uintptr(hwnd), swHide)
			}
			return 0
		case wmLButtonUp:
			if w.onClick != nil {
				go w.onClick()
			}
			return 0
		case wmDpiChanged:
			w.attachAndLayout(hwnd)
			w.render(hwnd)
			return 0
		case wmClose:
			procKillTimer.Call(uintptr(hwnd), timerIDLayout)
			procDestroyWindow.Call(uintptr(hwnd))
			return 0
		case wmDestroy:
			procPostQuitMessage.Call(0)
			return 0
		}
	}

	r, _, _ := procDefWindowProcW.Call(uintptr(hwnd), uintptr(uMsg), wParam, lParam)
	return r
}

func (w *TaskbarWidget) attachAndLayout(hwnd windows.Handle) bool {
	if !w.visible.Load() {
		procShowWindow.Call(uintptr(hwnd), swHide)
		return false
	}

	tbClass, _ := windows.UTF16PtrFromString("Shell_TrayWnd")
	tnClass, _ := windows.UTF16PtrFromString("TrayNotifyWnd")

	hTaskbar, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(tbClass)), 0)
	if hTaskbar == 0 {
		return false
	}
	hNotify, _, _ := procFindWindowExW.Call(hTaskbar, 0, uintptr(unsafe.Pointer(tnClass)), 0)
	if hNotify == 0 {
		return false
	}

	var tbRect, tnRect rect
	procGetWindowRect.Call(hTaskbar, uintptr(unsafe.Pointer(&tbRect)))
	procGetWindowRect.Call(hNotify, uintptr(unsafe.Pointer(&tnRect)))

	var dpi uint32 = 96
	if procGetDpiForWindow.Find() == nil {
		dpiRaw, _, _ := procGetDpiForWindow.Call(hTaskbar)
		if dpiRaw != 0 {
			dpi = uint32(dpiRaw)
		}
	}
	scale := func(px int32) int32 {
		return int32((int64(px)*int64(dpi) + 48) / 96)
	}

	// Embed into Shell_TrayWnd when taskbar changes (re-attaches after Explorer restart).
	if !w.forcePopup && (windows.Handle(hTaskbar) != w.taskbarHwnd || !w.embedded) {
		if windows.Handle(hTaskbar) != 0 {
			if r, _, _ := procIsWindow.Call(hTaskbar); r != 0 {
				style, _, _ := procGetWindowLongW.Call(uintptr(hwnd), int32ToUintptr(gwlStyle))
				style = (style &^ wsPopup) | wsChild | wsVisible
				procSetWindowLongW.Call(uintptr(hwnd), int32ToUintptr(gwlStyle), style)
				procSetParent.Call(uintptr(hwnd), hTaskbar)
				w.taskbarHwnd = windows.Handle(hTaskbar)
				w.embedded = true
			}
		}
	}

	tbH := tbRect.bottom - tbRect.top
	if tbH <= 0 {
		tbH = scale(48)
	}
	width := scale(100)
	height := tbH
	gap := scale(4)

	// Place immediately to the left of TrayNotifyWnd in screen coordinates,
	// automatically shifting left past any other visible third-party child windows
	// embedded in Shell_TrayWnd (e.g., TrafficMonitor).
	screenX := tnRect.left - width - gap
	screenY := tbRect.top
	screenX = avoidSiblingWindows(windows.Handle(hTaskbar), hwnd, tbRect, screenX, width, gap)

	var posX, posY int32
	if w.embedded {
		pt := point{x: screenX, y: screenY}
		procScreenToClient.Call(hTaskbar, uintptr(unsafe.Pointer(&pt)))
		posX, posY = pt.x, pt.y
	} else {
		posX, posY = screenX, screenY
	}

	sizeChanged := width != w.curW || height != w.curH || dpi != w.curDPI
	posChanged := posX != w.curX || posY != w.curY
	w.curW, w.curH, w.curX, w.curY = width, height, posX, posY

	if dpi != w.curDPI {
		w.curDPI = dpi
		w.rebuildFonts(dpi)
	}

	if sizeChanged || posChanged {
		insertAfter := uintptr(hwndTop)
		if !w.embedded {
			insertAfter = ^uintptr(0) // HWND_TOPMOST
		}
		procSetWindowPos.Call(
			uintptr(hwnd),
			insertAfter,
			uintptr(posX), uintptr(posY),
			uintptr(width), uintptr(height),
			swpNoActivate|swpShowWindow,
		)
	}
	return sizeChanged
}

func (w *TaskbarWidget) releaseFonts() {
	if w.font != 0 {
		procDeleteObject.Call(uintptr(w.font))
		w.font = 0
	}
	if w.fontSmall != 0 {
		procDeleteObject.Call(uintptr(w.fontSmall))
		w.fontSmall = 0
	}
}

func (w *TaskbarWidget) rebuildFonts(dpi uint32) {
	w.releaseFonts()
	faceName, _ := windows.UTF16PtrFromString("Segoe UI")
	fontH := -int32((int64(11)*int64(dpi) + 36) / 72)
	if fontH > -11 {
		fontH = -11
	}
	f, _, _ := procCreateFontW.Call(
		uintptr(fontH), 0, 0, 0,
		fwNormal, 0, 0, 0,
		defaultCharSet, outDefaultPrecis, clipDefaultPrecis,
		antialiasedQuality, defaultPitch,
		uintptr(unsafe.Pointer(faceName)),
	)
	w.font = windows.Handle(f)
}

func (w *TaskbarWidget) render(hwnd windows.Handle) {
	if !w.visible.Load() || w.curW <= 0 || w.curH <= 0 {
		return
	}
	if w.font == 0 {
		dpi := w.curDPI
		if dpi == 0 {
			dpi = 96
		}
		w.rebuildFonts(dpi)
	}

	width := int(w.curW)
	height := int(w.curH)

	screenDC, _, _ := procGetDC.Call(0)
	if screenDC == 0 {
		return
	}
	defer procReleaseDC.Call(0, screenDC)

	memDC, _, _ := procCreateCompatibleDC.Call(screenDC)
	if memDC == 0 {
		return
	}
	defer procDeleteDC.Call(memDC)

	var bi bitmapInfo
	bi.bmiHeader.biSize = uint32(unsafe.Sizeof(bitmapInfoHeader{}))
	bi.bmiHeader.biWidth = int32(width)
	bi.bmiHeader.biHeight = -int32(height) // top-down DIB
	bi.bmiHeader.biPlanes = 1
	bi.bmiHeader.biBitCount = 32
	bi.bmiHeader.biCompression = biRGB

	var bits unsafe.Pointer
	hBmp, _, _ := procCreateDIBSection.Call(
		memDC,
		uintptr(unsafe.Pointer(&bi)),
		dibRGBColors,
		uintptr(unsafe.Pointer(&bits)),
		0, 0,
	)
	if hBmp == 0 || bits == nil {
		return
	}
	defer procDeleteObject.Call(hBmp)

	oldBmp, _, _ := procSelectObject.Call(memDC, hBmp)
	defer procSelectObject.Call(memDC, oldBmp)

	// Zero-fill DIB so background is fully transparent.
	pixelCount := width * height
	pixels := unsafe.Slice((*uint32)(bits), pixelCount)
	clear(pixels)

	oldFont, _, _ := procSelectObject.Call(memDC, uintptr(w.font))

	procSetBkMode.Call(memDC, transparentBk)
	// Draw white text on black so we can extract clean alpha from luminance.
	procSetTextColor.Call(memDC, 0x00FFFFFF)

	upText := formatRate(w.upRate.Load())
	downText := formatRate(w.downRate.Load())
	upLine, _ := windows.UTF16FromString(upText)
	downLine, _ := windows.UTF16FromString(downText)

	dpi := maxDPI(w.curDPI)
	scale := func(px float64) float64 {
		return px * float64(dpi) / 96.0
	}
	padX := int32(math.Round(scale(4)))
	iconSize := scale(15)
	iconGap := int32(math.Round(scale(3)))
	midY := w.curH / 2
	maxRowH := max(int32(1), midY-int32(math.Round(scale(1))))
	rowH := min(int32(math.Round(scale(16))), maxRowH)
	upTop := midY - rowH
	downBottom := midY + rowH
	textRight := w.curW - padX - int32(math.Ceil(iconSize)) - iconGap

	rcUp := rect{left: padX, top: upTop, right: textRight, bottom: midY}
	rcDown := rect{left: padX, top: midY, right: textRight, bottom: downBottom}

	upPtr := &upLine[0]
	downPtr := &downLine[0]
	drawFlags := uintptr(dtRight | dtVCenter | dtSingleLine | dtNoClip | dtNoPrefix)
	procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(upPtr)), uintptr(len(upLine)-1), uintptr(unsafe.Pointer(&rcUp)), drawFlags)
	procDrawTextW.Call(memDC, uintptr(unsafe.Pointer(downPtr)), uintptr(len(downLine)-1), uintptr(unsafe.Pointer(&rcDown)), drawFlags)
	// Deselect w.font immediately before UpdateLayeredWindow can trigger attachAndLayout -> rebuildFonts.
	procSelectObject.Call(memDC, oldFont)

	// Convert grayscale mask into premultiplied ARGB with theme-appropriate text color.
	var tr, tg, tb uint32
	if w.lightTheme {
		tr, tg, tb = 20, 20, 20
	} else {
		tr, tg, tb = 245, 245, 245
	}
	for i, px := range pixels {
		// GDI leaves alpha = 0; luminance is in the RGB channels.
		r := (px >> 16) & 0xFF
		g := (px >> 8) & 0xFF
		b := px & 0xFF
		a := (r + g + b) / 3
		if a == 0 {
			pixels[i] = 0
			continue
		}
		pr := (tr * a) / 255
		pg := (tg * a) / 255
		pb := (tb * a) / 255
		pixels[i] = (a << 24) | (pr << 16) | (pg << 8) | pb
	}

	// Render crisp vector ArrowUpRight (primary color) and ArrowDownLeft (#52c41a)
	// matching the TitleBar telemetry icons, positioned to the right of the rate text.
	iconX := float64(w.curW-padX) - iconSize
	upIconY := float64(upTop) + (float64(rowH)-iconSize)/2.0
	downIconY := float64(midY) + (float64(rowH)-iconSize)/2.0

	drawArrowUpRight(pixels, width, height, iconX, upIconY, iconSize,
		w.primaryR.Load(), w.primaryG.Load(), w.primaryB.Load())
	drawArrowDownLeft(pixels, width, height, iconX, downIconY, iconSize,
		0x52, 0xc4, 0x1a)

	sz := size{cx: w.curW, cy: w.curH}
	srcPt := point{x: 0, y: 0}
	bf := blendFunction{
		blendOp:             acSrcOver,
		blendFlags:          0,
		sourceConstantAlpha: 255,
		alphaFormat:         acSrcAlpha,
	}

	// Ensure widget stays visible and positioned.
	r1, _, _ := procUpdateLayeredWindow.Call(
		uintptr(hwnd),
		screenDC,
		0,
		uintptr(unsafe.Pointer(&sz)),
		memDC,
		uintptr(unsafe.Pointer(&srcPt)),
		0,
		uintptr(unsafe.Pointer(&bf)),
		ulwAlpha,
	)
	if r1 == 0 && w.embedded {
		// Fallback to topmost popup layered window if cross-process child UpdateLayeredWindow fails.
		procSetParent.Call(uintptr(hwnd), 0)
		style, _, _ := procGetWindowLongW.Call(uintptr(hwnd), int32ToUintptr(gwlStyle))
		style = (style &^ wsChild) | wsPopup | wsVisible
		procSetWindowLongW.Call(uintptr(hwnd), int32ToUintptr(gwlStyle), style)
		w.embedded = false
		w.forcePopup = true
		w.curX, w.curY = -1, -1
		w.attachAndLayout(hwnd)
		procUpdateLayeredWindow.Call(
			uintptr(hwnd),
			screenDC,
			0,
			uintptr(unsafe.Pointer(&sz)),
			memDC,
			uintptr(unsafe.Pointer(&srcPt)),
			0,
			uintptr(unsafe.Pointer(&bf)),
			ulwAlpha,
		)
	}
}

func formatRate(bytesPerSec int64) string {
	if bytesPerSec < 0 {
		bytesPerSec = 0
	}
	f := float64(bytesPerSec)
	switch {
	case f < 1024:
		return fmt.Sprintf("%.0f B/s", f)
	case f < 1024*1024:
		return fmt.Sprintf("%.1f KB/s", f/1024)
	case f < 1024*1024*1024:
		return fmt.Sprintf("%.2f MB/s", f/(1024*1024))
	default:
		return fmt.Sprintf("%.2f GB/s", f/(1024*1024*1024))
	}
}

func isTaskbarLightTheme() bool {
	k, err := registry.OpenKey(registry.CURRENT_USER, personalizeKeyPath, registry.QUERY_VALUE)
	if err != nil {
		return false
	}
	defer k.Close()
	v, _, err := k.GetIntegerValue("SystemUsesLightTheme")
	if err != nil {
		return false
	}
	return v != 0
}

func maxDPI(dpi uint32) uint32 {
	if dpi == 0 {
		return 96
	}
	return dpi
}

func int32ToUintptr(v int32) uintptr {
	return uintptr(v)
}

var systemTaskbarClasses = map[string]struct{}{
	"ReBarWindow32":                                      {},
	"TrayNotifyWnd":                                      {},
	"Start":                                              {},
	"MSTaskSwWClass":                                     {},
	"MSTaskListWClass":                                   {},
	"TrayShowDesktopButtonWClass":                        {},
	"TrayInputIndicatorWClass":                           {},
	"InputIndicatorButton":                               {},
	"ToolbarWindow32":                                    {},
	"WorkerW":                                            {},
	"DesktopWindowXamlSource":                            {},
	"Windows.UI.Core.CoreWindow":                         {},
	"Windows.UI.Composition.DesktopWindowContentBridge":  {},
	"TrayClockWClass":                                    {},
	"Button":                                             {},
	"SysPager":                                           {},
}

func initEnumSiblingCallback() {
	enumSiblingOnce.Do(func() {
		enumSiblingCallback = syscall.NewCallback(func(child windows.Handle, _ uintptr) uintptr {
			if child == 0 || child == enumSiblingSelf {
				return 1
			}
			if parent, _, _ := procGetParent.Call(uintptr(child)); windows.Handle(parent) != enumSiblingTaskbar {
				return 1
			}
			if vis, _, _ := procIsWindowVisible.Call(uintptr(child)); vis == 0 {
				return 1
			}
			var classBuf [128]uint16
			n, _, _ := procGetClassNameW.Call(uintptr(child), uintptr(unsafe.Pointer(&classBuf[0])), uintptr(len(classBuf)))
			if n > 0 {
				cls := windows.UTF16ToString(classBuf[:n])
				if _, isSys := systemTaskbarClasses[cls]; isSys {
					return 1
				}
			}
			var rc rect
			if r, _, _ := procGetWindowRect.Call(uintptr(child), uintptr(unsafe.Pointer(&rc))); r == 0 {
				return 1
			}
			cw := rc.right - rc.left
			ch := rc.bottom - rc.top
			// Skip zero-sized or full/half-taskbar-width container windows.
			if cw <= 0 || ch <= 0 || cw > enumSiblingMaxW {
				return 1
			}
			enumSiblingRects = append(enumSiblingRects, rc)
			return 1
		})
	})
}

func avoidSiblingWindows(hTaskbar, self windows.Handle, tbRect rect, startX, width, gap int32) int32 {
	initEnumSiblingCallback()
	tbW := tbRect.right - tbRect.left
	maxW := tbW / 2
	if maxW <= 0 {
		maxW = 400
	}

	enumSiblingMu.Lock()
	enumSiblingTaskbar = hTaskbar
	enumSiblingSelf = self
	enumSiblingMaxW = maxW
	enumSiblingRects = enumSiblingRects[:0]
	procEnumChildWindows.Call(uintptr(hTaskbar), enumSiblingCallback, 0)
	siblings := make([]rect, len(enumSiblingRects))
	copy(siblings, enumSiblingRects)
	enumSiblingMu.Unlock()

	x := startX
	minX := tbRect.left + gap
	for range 16 {
		shifted := false
		for _, rc := range siblings {
			// Check vertical overlap with the taskbar row.
			if rc.bottom <= tbRect.top || rc.top >= tbRect.bottom {
				continue
			}
			// Check horizontal overlap with [x, x+width].
			if x < rc.right && x+width > rc.left {
				nextX := rc.left - width - gap
				if nextX < x {
					x = nextX
					shifted = true
				}
			}
		}
		if !shifted {
			break
		}
	}
	if x < minX {
		x = minX
	}
	return x
}

func parseHexColor(s string) (uint32, uint32, uint32, bool) {
	s = strings.TrimSpace(strings.TrimPrefix(s, "#"))
	if len(s) == 3 {
		s = string([]byte{s[0], s[0], s[1], s[1], s[2], s[2]})
	}
	if len(s) != 6 {
		return 0, 0, 0, false
	}
	v, err := strconv.ParseUint(s, 16, 32)
	if err != nil {
		return 0, 0, 0, false
	}
	return uint32((v >> 16) & 0xFF), uint32((v >> 8) & 0xFF), uint32(v & 0xFF), true
}

type seg2D struct {
	x1, y1, x2, y2 float64
}

// Lucide ArrowUpRight (viewBox 0 0 24 24): M7 7h10v10 M7 17 17 7
func drawArrowUpRight(pixels []uint32, w, h int, ox, oy, size float64, r, g, b uint32) {
	segs := []seg2D{
		{7, 17, 17, 7},
		{7, 7, 17, 7},
		{17, 7, 17, 17},
	}
	drawVectorIcon(pixels, w, h, ox, oy, size, 2.3, segs, r, g, b)
}

// Lucide ArrowDownLeft (viewBox 0 0 24 24): M17 7 7 17 M17 17H7V7
func drawArrowDownLeft(pixels []uint32, w, h int, ox, oy, size float64, r, g, b uint32) {
	segs := []seg2D{
		{17, 7, 7, 17},
		{17, 17, 7, 17},
		{7, 17, 7, 7},
	}
	drawVectorIcon(pixels, w, h, ox, oy, size, 2.3, segs, r, g, b)
}

func drawVectorIcon(pixels []uint32, w, h int, ox, oy, size, strokeViewBox float64, segs []seg2D, r, g, b uint32) {
	scale := size / 24.0
	halfStroke := (strokeViewBox * scale) / 2.0
	minX := max(0, int(math.Floor(ox-1)))
	maxX := min(w-1, int(math.Ceil(ox+size+1)))
	minY := max(0, int(math.Floor(oy-1)))
	maxY := min(h-1, int(math.Ceil(oy+size+1)))

	for py := minY; py <= maxY; py++ {
		cy := float64(py) + 0.5
		for px := minX; px <= maxX; px++ {
			cx := float64(px) + 0.5
			minDist := math.MaxFloat64
			for _, s := range segs {
				d := distToSegment(cx, cy,
					ox+s.x1*scale, oy+s.y1*scale,
					ox+s.x2*scale, oy+s.y2*scale,
				)
				if d < minDist {
					minDist = d
				}
			}
			// 1px anti-aliased edge coverage.
			cov := 0.5 + (halfStroke - minDist)
			if cov <= 0 {
				continue
			}
			if cov > 1 {
				cov = 1
			}
			srcA := uint32(math.Round(cov * 255))
			if srcA == 0 {
				continue
			}
			idx := py*w + px
			dst := pixels[idx]
			dstA := (dst >> 24) & 0xFF
			dstR := (dst >> 16) & 0xFF
			dstG := (dst >> 8) & 0xFF
			dstB := dst & 0xFF

			srcPR := (r * srcA) / 255
			srcPG := (g * srcA) / 255
			srcPB := (b * srcA) / 255
			invA := 255 - srcA

			outA := srcA + (dstA*invA)/255
			outR := min(uint32(255), srcPR+(dstR*invA)/255)
			outG := min(uint32(255), srcPG+(dstG*invA)/255)
			outB := min(uint32(255), srcPB+(dstB*invA)/255)
			pixels[idx] = (outA << 24) | (outR << 16) | (outG << 8) | outB
		}
	}
}

func distToSegment(px, py, x1, y1, x2, y2 float64) float64 {
	dx := x2 - x1
	dy := y2 - y1
	l2 := dx*dx + dy*dy
	if l2 == 0 {
		return math.Hypot(px-x1, py-y1)
	}
	t := ((px-x1)*dx + (py-y1)*dy) / l2
	if t < 0 {
		t = 0
	} else if t > 1 {
		t = 1
	}
	return math.Hypot(px-(x1+t*dx), py-(y1+t*dy))
}
