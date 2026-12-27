//go:build darwin

package sys

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa

#import <Cocoa/Cocoa.h>
#include <stdlib.h>

extern void proxydeckMenuBarClick(void);
extern void proxydeckMenuBarMenuAction(int index);

@interface PDStatusItemController : NSObject
- (void)handleClick:(id)sender;
- (void)handleMenuItem:(NSMenuItem *)sender;
@end

static NSStatusItem *gStatusItem = nil;
static NSMenu *gStatusMenu = nil;
static PDStatusItemController *gController = nil;
static NSImage *gBaseIcon = nil;

static const CGFloat kItemHeight = 22.0;
static const CGFloat kIconSize = 22.0;
static const CGFloat kIconSpeedGap = 6.0;
static const CGFloat kSpeedBlockWidth = 68.0;
static const CGFloat kCombinedWidth = kIconSize + kIconSpeedGap + kSpeedBlockWidth;

@implementation PDStatusItemController
- (void)handleClick:(id)sender {
    (void)sender;
    NSEvent *event = [NSApp currentEvent];
    BOOL isRightOrCtrl = (event != nil) &&
        (event.type == NSEventTypeRightMouseUp ||
         event.type == NSEventTypeRightMouseDown ||
         (event.modifierFlags & NSEventModifierFlagControl) != 0);
    if (isRightOrCtrl && gStatusMenu != nil && gStatusItem != nil) {
        gStatusItem.menu = gStatusMenu;
        [gStatusItem.button performClick:nil];
        gStatusItem.menu = nil;
        return;
    }
    proxydeckMenuBarClick();
}

- (void)handleMenuItem:(NSMenuItem *)sender {
    proxydeckMenuBarMenuAction((int)sender.tag);
}
@end

static void runOnMain(BOOL syncIfMain, dispatch_block_t block) {
    if (syncIfMain && [NSThread isMainThread]) {
        block();
        return;
    }
    dispatch_async(dispatch_get_main_queue(), block);
}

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

static NSImage* buildIconOnlyImage(void) {
    if (gBaseIcon == nil) {
        return nil;
    }
    NSImage *img = [[NSImage alloc] initWithSize:NSMakeSize(kIconSize, kItemHeight)];
    [img lockFocusFlipped:NO];
    [gBaseIcon drawInRect:NSMakeRect(0.0, 0.0, kIconSize, kItemHeight)
                 fromRect:NSZeroRect
                operation:NSCompositingOperationSourceOver
                 fraction:1.0];
    [img unlockFocus];
    [img setTemplate:YES];
    return img;
}

static NSImage* buildCombinedImage(NSString *upStr, NSString *downStr) {
    CGFloat xOffset = (gBaseIcon != nil) ? (kIconSize + kIconSpeedGap) : 0.0;
    CGFloat totalWidth = xOffset + kSpeedBlockWidth;

    NSImage *img = [[NSImage alloc] initWithSize:NSMakeSize(totalWidth, kItemHeight)];
    [img lockFocusFlipped:NO];

    if (gBaseIcon != nil) {
        [gBaseIcon drawInRect:NSMakeRect(0.0, 0.0, kIconSize, kItemHeight)
                     fromRect:NSZeroRect
                    operation:NSCompositingOperationSourceOver
                     fraction:1.0];
    }

    // Draw in monochrome black and mark as a macOS template image so the system
    // automatically matches the menu bar icon tint, vibrancy, and light/dark appearance.
    NSColor *monoColor = [NSColor blackColor];

    drawUpRightArrow(NSMakeRect(xOffset + 2.0, 12.6, 6.2, 6.2), monoColor);
    drawDownLeftArrow(NSMakeRect(xOffset + 2.0, 3.2, 6.2, 6.2), monoColor);

    NSFont *font = [NSFont monospacedDigitSystemFontOfSize:9.0 weight:NSFontWeightMedium];
    NSMutableParagraphStyle *para = [[NSMutableParagraphStyle alloc] init];
    para.alignment = NSTextAlignmentRight;
    para.lineBreakMode = NSLineBreakByClipping;

    NSDictionary *attrs = @{
        NSFontAttributeName: font,
        NSForegroundColorAttributeName: monoColor,
        NSParagraphStyleAttributeName: para
    };

    [upStr drawInRect:NSMakeRect(xOffset + 9.0, 10.6, kSpeedBlockWidth - 11.0, 11.0) withAttributes:attrs];
    [downStr drawInRect:NSMakeRect(xOffset + 9.0, 1.2, kSpeedBlockWidth - 11.0, 11.0) withAttributes:attrs];

    [img unlockFocus];
    [img setTemplate:YES];
    return img;
}

static void ensureStatusItem(void) {
    if (gController == nil) {
        gController = [[PDStatusItemController alloc] init];
    }
    if (gStatusItem == nil) {
        // Use a single unified NSStatusItem for both the ProxyDeck icon and speed text
        // so macOS can never split or interleave them with other menu bar apps.
        gStatusItem = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
        [gStatusItem setAutosaveName:@"com.proxydeck.menubar"];
        gStatusItem.button.imageScaling = NSImageScaleNone;
        gStatusItem.button.imagePosition = NSImageOnly;
        gStatusItem.button.toolTip = @"ProxyDeck";
        gStatusItem.button.target = gController;
        gStatusItem.button.action = @selector(handleClick:);
        [gStatusItem.button sendActionOn:(NSEventMaskLeftMouseUp | NSEventMaskRightMouseUp)];
        [gStatusItem setVisible:YES];
    }
}

static void applyStatusItemContent(int showSpeed, NSString *upStr, NSString *downStr) {
    ensureStatusItem();
    if (showSpeed) {
        CGFloat width = (gBaseIcon != nil) ? kCombinedWidth : kSpeedBlockWidth;
        [gStatusItem setLength:width];
        gStatusItem.button.image = buildCombinedImage(upStr, downStr);
    } else {
        [gStatusItem setLength:NSVariableStatusItemLength];
        gStatusItem.button.image = buildIconOnlyImage();
    }
    [gStatusItem setVisible:YES];
}

static void setMenuBarBaseIcon(const void *bytes, int length) {
    NSData *data = (bytes != NULL && length > 0) ? [NSData dataWithBytes:bytes length:(NSUInteger)length] : nil;
    runOnMain(YES, ^{
        if (data != nil) {
            NSImage *icon = [[NSImage alloc] initWithData:data];
            if (icon != nil) {
                [icon setTemplate:YES];
            }
            gBaseIcon = icon;
        } else {
            gBaseIcon = nil;
        }
        if (gStatusItem != nil && gStatusItem.button.image == nil) {
            gStatusItem.button.image = buildIconOnlyImage();
        }
    });
}

static void beginMenuBarMenu(void) {
    runOnMain(YES, ^{
        if (gController == nil) {
            gController = [[PDStatusItemController alloc] init];
        }
        gStatusMenu = [[NSMenu alloc] initWithTitle:@"ProxyDeck"];
    });
}

static void addMenuBarMenuItem(const char *titleCStr, int tag) {
    NSString *title = [NSString stringWithUTF8String:titleCStr ? titleCStr : ""];
    runOnMain(YES, ^{
        if (gStatusMenu == nil) {
            return;
        }
        NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:title action:@selector(handleMenuItem:) keyEquivalent:@""];
        item.target = gController;
        item.tag = tag;
        [gStatusMenu addItem:item];
    });
}

static void addMenuBarMenuSeparator(void) {
    runOnMain(YES, ^{
        if (gStatusMenu == nil) {
            return;
        }
        [gStatusMenu addItem:[NSMenuItem separatorItem]];
    });
}

static void initMenuBarSpeedStatusItem(int showSpeed) {
    runOnMain(YES, ^{
        applyStatusItemContent(showSpeed, @"0 B/s", @"0 B/s");
    });
}

static void updateMenuBarSpeedStatusItem(int showSpeed, const char *upCStr, const char *downCStr) {
    NSString *upStr = [NSString stringWithUTF8String:upCStr ? upCStr : "0 B/s"];
    NSString *downStr = [NSString stringWithUTF8String:downCStr ? downCStr : "0 B/s"];
    runOnMain(NO, ^{
        applyStatusItemContent(showSpeed, upStr, downStr);
    });
}

static void removeMenuBarSpeedStatusItem(void) {
    runOnMain(NO, ^{
        if (gStatusItem != nil) {
            gStatusItem.menu = nil;
            [[NSStatusBar systemStatusBar] removeStatusItem:gStatusItem];
            gStatusItem = nil;
        }
        gStatusMenu = nil;
        gBaseIcon = nil;
        gController = nil;
    });
}
*/
import "C"
import "unsafe"

func setNativeMenuBarIcon(icon []byte) {
	if len(icon) == 0 {
		C.setMenuBarBaseIcon(nil, 0)
		return
	}
	C.setMenuBarBaseIcon(unsafe.Pointer(&icon[0]), C.int(len(icon)))
}

func setNativeMenuBarMenu(onClick func(), items []TrayMenuItem) {
	actions := make([]func(), 0, len(items))
	C.beginMenuBarMenu()
	for _, item := range items {
		if item.Separator {
			C.addMenuBarMenuSeparator()
			continue
		}
		tag := len(actions)
		actions = append(actions, item.OnClick)
		cTitle := C.CString(item.Label)
		C.addMenuBarMenuItem(cTitle, C.int(tag))
		C.free(unsafe.Pointer(cTitle))
	}
	setMenuBarCallbacks(onClick, actions)
}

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
	setMenuBarCallbacks(nil, nil)
	C.removeMenuBarSpeedStatusItem()
}
