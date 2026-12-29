//go:build !windows && !darwin

package main

// systemLocaleTag leaves system-language detection to the LC_ALL/LC_MESSAGES/LANG
// environment fallback in resolveTrayLocale.
func systemLocaleTag() string { return "" }
