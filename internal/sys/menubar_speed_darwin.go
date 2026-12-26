//go:build darwin

package sys

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa

#import <Cocoa/Cocoa.h>
#include <stdlib.h>

static NSStatusItem *gSpeedStatusItem = nil;
static const CGFloat kSpeedItemWidth = 68.0;
static const CGFloat kSpeedItemHeight = 22.0;

static void drawUpRightArrow(NSRect rect, NSColor *color) {
    NSBezierPath *path = [NSBezierPath bezierPath];
    path.lineWidth = 1.3;
    path.lineCapStyle = NSLineCapStyleRound;
    path.lineJoinStyle = NSLineJoinStyleRound;

    CGFloat x0 = NSMinX(rect) + 0.5;
    CGFloat y0 = NSMinY(rect) + 0.5;
    CGFloat x1 = NSMaxX(rect) - 0.5;
    CGFloat y1 = NSMaxY(rect) - 0.5;

    [path moveToPoint:NSMakePoint(x0, y0)];
    [path lineToPoint:NSMakePoint(x1, y1)];

    CGFloat head = rect.size.width * 0.48;
    [path moveToPoint:NSMakePoint(x1 - head, y1)];
    [path lineToPoint:NSMakePoint(x1, y1)];
    [path lineToPoint:NSMakePoint(x1, y1 - head)];

    [color setStroke];
    [path stroke];
}

static void drawDownLeftArrow(NSRect rect, NSColor *color) {
    NSBezierPath *path = [NSBezierPath bezierPath];
    path.lineWidth = 1.3;
    path.lineCapStyle = NSLineCapStyleRound;
    path.lineJoinStyle = NSLineJoinStyleRound;

    CGFloat x0 = NSMinX(rect) + 0.5;
    CGFloat y0 = NSMinY(rect) + 0.5;
    CGFloat x1 = NSMaxX(rect) - 0.5;
    CGFloat y1 = NSMaxY(rect) - 0.5;

    [path moveToPoint:NSMakePoint(x1, y1)];
    [path lineToPoint:NSMakePoint(x0, y0)];

    CGFloat head = rect.size.width * 0.48;
    [path moveToPoint:NSMakePoint(x0 + head, y0)];
    [path lineToPoint:NSMakePoint(x0, y0)];
    [path lineToPoint:NSMakePoint(x0, y0 + head)];

    [color setStroke];
    [path stroke];
}

static NSImage* buildSpeedNSImage(NSString *upStr, NSString *downStr) {
    NSImage *img = [[NSImage alloc] initWithSize:NSMakeSize(kSpeedItemWidth, kSpeedItemHeight)];
    [img lockFocusFlipped:NO];

    // Draw in monochrome black and mark as a macOS template image so the system
    // automatically matches the menu bar icon tint, vibrancy, and light/dark appearance.
    NSColor *monoColor = [NSColor blackColor];

    drawUpRightArrow(NSMakeRect(2.0, 12.6, 6.2, 6.2), monoColor);
    drawDownLeftArrow(NSMakeRect(2.0, 3.2, 6.2, 6.2), monoColor);

    NSFont *font = [NSFont monospacedDigitSystemFontOfSize:9.0 weight:NSFontWeightMedium];
    NSMutableParagraphStyle *para = [[NSMutableParagraphStyle alloc] init];
    para.alignment = NSTextAlignmentRight;
    para.lineBreakMode = NSLineBreakByClipping;

    NSDictionary *attrs = @{
        NSFontAttributeName: font,
        NSForegroundColorAttributeName: monoColor,
        NSParagraphStyleAttributeName: para
    };

    [upStr drawInRect:NSMakeRect(9.0, 10.6, kSpeedItemWidth - 11.0, 11.0) withAttributes:attrs];
    [downStr drawInRect:NSMakeRect(9.0, 1.2, kSpeedItemWidth - 11.0, 11.0) withAttributes:attrs];

    [img unlockFocus];
    [img setTemplate:YES];
    return img;
}

static void ensureSpeedStatusItem(void) {
    if (gSpeedStatusItem == nil) {
        gSpeedStatusItem = [[NSStatusBar systemStatusBar] statusItemWithLength:kSpeedItemWidth];
        [gSpeedStatusItem setAutosaveName:@"com.proxydeck.menubar.speed"];
        gSpeedStatusItem.button.imageScaling = NSImageScaleNone;
        gSpeedStatusItem.button.imagePosition = NSImageOnly;
        gSpeedStatusItem.button.toolTip = @"ProxyDeck 实时网速";
    }
}

static void initMenuBarSpeedStatusItem(int visible) {
    // Run synchronously on the main thread when invoked before app.Run(),
    // so this item is registered in NSStatusBar before Wails creates its tray icon.
    // On macOS, earlier-created status items appear to the RIGHT of later ones,
    // which places the ProxyDeck app icon on the LEFT and speed on the RIGHT.
    if ([NSThread isMainThread]) {
        ensureSpeedStatusItem();
        [gSpeedStatusItem setLength:kSpeedItemWidth];
        [gSpeedStatusItem setVisible:(visible != 0)];
        if (visible) {
            gSpeedStatusItem.button.image = buildSpeedNSImage(@"0 B/s", @"0 B/s");
        }
        return;
    }
    dispatch_async(dispatch_get_main_queue(), ^{
        ensureSpeedStatusItem();
        [gSpeedStatusItem setLength:kSpeedItemWidth];
        [gSpeedStatusItem setVisible:(visible != 0)];
        if (visible) {
            gSpeedStatusItem.button.image = buildSpeedNSImage(@"0 B/s", @"0 B/s");
        }
    });
}

static void updateMenuBarSpeedStatusItem(int visible, const char *upCStr, const char *downCStr) {
    NSString *upStr = [NSString stringWithUTF8String:upCStr ? upCStr : "0 B/s"];
    NSString *downStr = [NSString stringWithUTF8String:downCStr ? downCStr : "0 B/s"];

    dispatch_async(dispatch_get_main_queue(), ^{
        if (!visible) {
            if (gSpeedStatusItem != nil) {
                [gSpeedStatusItem setVisible:NO];
            }
            return;
        }
        ensureSpeedStatusItem();
        [gSpeedStatusItem setLength:kSpeedItemWidth];
        [gSpeedStatusItem setVisible:YES];
        gSpeedStatusItem.button.image = buildSpeedNSImage(upStr, downStr);
    });
}

static void removeMenuBarSpeedStatusItem(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (gSpeedStatusItem != nil) {
            [[NSStatusBar systemStatusBar] removeStatusItem:gSpeedStatusItem];
            gSpeedStatusItem = nil;
        }
    });
}
*/
import "C"
import "unsafe"

func initNativeMenuBarSpeed(visible bool) {
	v := C.int(0)
	if visible {
		v = 1
	}
	C.initMenuBarSpeedStatusItem(v)
}

func updateNativeMenuBarSpeed(visible bool, upText, downText string) {
	v := C.int(0)
	if visible {
		v = 1
	}
	cUp := C.CString(upText)
	cDown := C.CString(downText)
	defer C.free(unsafe.Pointer(cUp))
	defer C.free(unsafe.Pointer(cDown))
	C.updateMenuBarSpeedStatusItem(v, cUp, cDown)
}

func stopNativeMenuBarSpeed() {
	C.removeMenuBarSpeedStatusItem()
}
