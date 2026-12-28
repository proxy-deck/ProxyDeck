package service

import (
	"context"
	"encoding/xml"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"proxydeck/internal/model"
)

const (
	githubReleasesFeedURL = "https://github.com/proxy-deck/ProxyDeck/releases.atom"
	githubReleasesPageURL = "https://github.com/proxy-deck/ProxyDeck/releases"
)

type atomFeed struct {
	Entries []atomEntry `xml:"entry"`
}

type atomEntry struct {
	ID      string     `xml:"id"`
	Title   string     `xml:"title"`
	Updated string     `xml:"updated"`
	Links   []atomLink `xml:"link"`
}

type atomLink struct {
	Rel  string `xml:"rel,attr"`
	Href string `xml:"href,attr"`
}

// parseSemver parses a version string like "v1.2.3" or "1.2.3-beta.1" into numeric core parts and prerelease tag.
func parseSemver(raw string) ([]int, string) {
	s := strings.TrimSpace(raw)
	s = strings.TrimPrefix(strings.TrimPrefix(s, "v"), "V")
	if idx := strings.IndexByte(s, '+'); idx >= 0 {
		s = s[:idx]
	}
	prerelease := ""
	if idx := strings.IndexByte(s, '-'); idx >= 0 {
		prerelease = s[idx+1:]
		s = s[:idx]
	}
	if s == "" {
		return nil, prerelease
	}
	segs := strings.Split(s, ".")
	parts := make([]int, 0, len(segs))
	for _, seg := range segs {
		n, err := strconv.Atoi(strings.TrimSpace(seg))
		if err != nil {
			break
		}
		parts = append(parts, n)
	}
	return parts, prerelease
}

// compareVersions returns:
//   -1 if current < latest
//    0 if current == latest
//    1 if current > latest
func compareVersions(current, latest string) int {
	cParts, cPre := parseSemver(current)
	lParts, lPre := parseSemver(latest)
	maxLen := len(cParts)
	if len(lParts) > maxLen {
		maxLen = len(lParts)
	}
	for i := 0; i < maxLen; i++ {
		c, l := 0, 0
		if i < len(cParts) {
			c = cParts[i]
		}
		if i < len(lParts) {
			l = lParts[i]
		}
		if c < l {
			return -1
		}
		if c > l {
			return 1
		}
	}
	// Core versions are equal: a prerelease is considered older than a stable release.
	if cPre != "" && lPre == "" {
		return -1
	}
	if cPre == "" && lPre != "" {
		return 1
	}
	if cPre < lPre {
		return -1
	}
	if cPre > lPre {
		return 1
	}
	return 0
}

func extractEntryLinkAndTag(e atomEntry) (string, string) {
	href := ""
	for _, l := range e.Links {
		if l.Href == "" {
			continue
		}
		if l.Rel == "alternate" || href == "" {
			href = strings.TrimSpace(l.Href)
		}
	}

	tag := ""
	if idx := strings.Index(href, "/releases/tag/"); idx >= 0 {
		rawTag := href[idx+len("/releases/tag/"):]
		if q := strings.IndexAny(rawTag, "?#"); q >= 0 {
			rawTag = rawTag[:q]
		}
		if unescaped, err := url.PathUnescape(rawTag); err == nil {
			tag = strings.TrimSpace(unescaped)
		} else {
			tag = strings.TrimSpace(rawTag)
		}
	}
	if tag == "" && e.ID != "" {
		if idx := strings.LastIndexByte(e.ID, '/'); idx >= 0 && idx+1 < len(e.ID) {
			tag = strings.TrimSpace(e.ID[idx+1:])
		}
	}
	if tag == "" {
		tag = strings.TrimSpace(e.Title)
	}
	return href, tag
}

func checkLatestRelease(ctx context.Context, feedURL, currentVersion string) (model.UpdateCheckResult, error) {
	result := model.UpdateCheckResult{
		CurrentVersion: currentVersion,
		LatestVersion:  currentVersion,
		ReleaseURL:     githubReleasesPageURL,
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, feedURL, nil)
	if err != nil {
		return result, err
	}
	req.Header.Set("Accept", "application/atom+xml, application/xml, text/xml")
	req.Header.Set("User-Agent", "ProxyDeck/"+currentVersion)

	client := &http.Client{Timeout: 10 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return result, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		return result, nil
	}
	if resp.StatusCode != http.StatusOK {
		return result, fmt.Errorf("GitHub releases feed returned HTTP %d", resp.StatusCode)
	}

	var feed atomFeed
	if err := xml.NewDecoder(resp.Body).Decode(&feed); err != nil {
		return result, err
	}

	var (
		bestVersion string
		bestEntry   atomEntry
		bestURL     string
	)
	for _, entry := range feed.Entries {
		href, tag := extractEntryLinkAndTag(entry)
		parts, pre := parseSemver(tag)
		if len(parts) == 0 || pre != "" {
			continue
		}
		ver := strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(tag), "v"), "V")
		if bestVersion == "" || compareVersions(bestVersion, ver) < 0 {
			bestVersion = ver
			bestEntry = entry
			bestURL = href
		}
	}

	if bestVersion == "" {
		return result, nil
	}
	result.LatestVersion = bestVersion
	result.ReleaseName = strings.TrimSpace(bestEntry.Title)
	result.PublishedAt = strings.TrimSpace(bestEntry.Updated)
	if bestURL != "" {
		result.ReleaseURL = bestURL
	}
	result.HasUpdate = compareVersions(currentVersion, bestVersion) < 0
	return result, nil
}
