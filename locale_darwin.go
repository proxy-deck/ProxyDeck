//go:build darwin

package main

/*
#cgo LDFLAGS: -framework CoreFoundation
#include <CoreFoundation/CoreFoundation.h>
#include <stdlib.h>

static char* proxydeckPreferredLocale(void) {
	CFArrayRef langs = CFLocaleCopyPreferredLanguages();
	if (langs == NULL) {
		return NULL;
	}
	char* result = NULL;
	if (CFArrayGetCount(langs) > 0) {
		CFStringRef lang = (CFStringRef)CFArrayGetValueAtIndex(langs, 0);
		CFIndex len = CFStringGetMaximumSizeForEncoding(CFStringGetLength(lang), kCFStringEncodingUTF8) + 1;
		result = (char*)malloc((size_t)len);
		if (result != NULL && !CFStringGetCString(lang, result, len, kCFStringEncodingUTF8)) {
			free(result);
			result = NULL;
		}
	}
	CFRelease(langs);
	return result;
}
*/
import "C"

import "unsafe"

// systemLocaleTag reads the user's preferred language via CoreFoundation.
// Finder/Dock-launched apps usually have no LANG/LC_* environment variables.
func systemLocaleTag() string {
	p := C.proxydeckPreferredLocale()
	if p == nil {
		return ""
	}
	defer C.free(unsafe.Pointer(p))
	return C.GoString(p)
}
