# Changelog

## [0.5.0] - 2026-12-30

### Added
- Persisted cumulative upload and download traffic statistics across restarts in a dedicated SQLite `traffic_stats` table (schema v5), with periodic flushing and shutdown flush.
- Added a reset statistics button with confirmation popover in the top-right corner of the Connections KPI panel, exposed via the daemon API (`POST /v1/traffic/reset`), `ConnectionService`, and Wails bindings across all 6 locales.

### Fixed
- Preloaded connection log counts when first entering the Connections monitor view so the Connection Logs tab badge shows the real count immediately instead of `0`.
- Followed the system locale for the system tray menu language.
- Cleared the privileged helper reinstall banner once the helper becomes ready.
- Serialized Wails bindings generation before the frontend build to prevent build races.

### Changed
- Reduced the taskbar speed widget font size for a more compact layout.

## [0.4.0] - 2026-12-29

### Added
- Added running process name autocomplete in the routing rule modal, merging live OS processes with recently seen connection processes and supporting keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`/`Tab`/`Esc`) with IME composition safety.
- Added an "Add Related Processes" button to automatically discover and include parent and all descendant child processes using the live OS process tree (with cycle protection and system/shell upward boundaries).
- Added an "Add to Existing Rule" mode in the routing rule modal to append candidate processes into an existing rule with smart rule preselection and live diff preview.
- Added cross-platform process discovery support for macOS (`ps`), Windows (`CreateToolhelp32Snapshot` + `QueryFullProcessImageName`), and POSIX systems.

### Fixed
- Left the destination input blank instead of prefilling `*` when quick-adding rules from connection logs.
- Wrapped the root `AppProvider` with `TooltipProvider` to prevent crashes when opening modals containing tooltips.
- Used pure Unix `PPID` on macOS process-tree expansion to avoid pulling in unrelated system XPC services.

### Changed
- Upgraded GitHub Actions in the release workflow to Node 24 versions.

## [0.3.1] - 2026-12-28

### Added
- Added an in-app update checker and hardened the privileged helper reinstall flow.

### Changed
- Updated the macOS release workflow runner configuration (`macos-latest`).

## [0.3.0] - 2026-12-28

### Added
- Added error tooltips on timed-out canvas nodes in the proxy graph workspace.
- Logged added and removed nodes during subscription sync.

### Fixed
- Hardened privileged helper authentication, core networking, backup cryptography, and UI safety.
- Migrated legacy subscription node IDs and remapped references during sync.
- Preserved subscription probe interval settings in `ProxyGraph`.

## [0.2.1] - 2026-12-27

### Fixed
- Fixed load-balance graph latency testing so both the card refresh button and the canvas "Test All Nodes" button share the same unified concurrent probing logic with configurable concurrency.
- Fixed canvas blanking after completing full-node latency tests by preserving measured node dimensions in React Flow updates.
- Fixed load-balance strategy selection (`lowest-latency`, `round-robin`, `least-conn`, `random`) to exclude timed-out and disabled nodes until re-verified healthy on the next full probe.
- Improved canvas visual clarity by dimming timed-out nodes in gray and highlighting the currently active branch.
