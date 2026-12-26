//go:build darwin

package sys

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa
#import <Cocoa/Cocoa.h>

static void setDockIconVisible(int visible) {
    void (^apply)(void) = ^{
        NSApplicationActivationPolicy target = visible
            ? NSApplicationActivationPolicyRegular
            : NSApplicationActivationPolicyAccessory;
        if ([NSApp activationPolicy] != target) {
            [NSApp setActivationPolicy:target];
            if (visible) {
                [NSApp activateIgnoringOtherApps:YES];
            }
        }
    };
    if ([NSThread isMainThread]) {
        apply();
    } else {
        dispatch_async(dispatch_get_main_queue(), apply);
    }
}
*/
import "C"

// SetDockIconVisible controls whether the app icon appears in the macOS Dock.
// Showing the icon switches the app to Regular activation policy; hiding it
// switches back to Accessory (menu bar only).
func SetDockIconVisible(visible bool) {
	v := C.int(0)
	if visible {
		v = 1
	}
	C.setDockIconVisible(v)
}
