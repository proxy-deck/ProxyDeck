# Changelog

## [0.2.1] - 2026-12-27

### Fixed
- Fixed load-balance graph latency testing so both the card refresh button and the canvas "Test All Nodes" button share the same unified concurrent probing logic with configurable concurrency.
- Fixed canvas blanking after completing full-node latency tests by preserving measured node dimensions in React Flow updates.
- Fixed load-balance strategy selection (`lowest-latency`, `round-robin`, `least-conn`, `random`) to exclude timed-out and disabled nodes until re-verified healthy on the next full probe.
- Improved canvas visual clarity by dimming timed-out nodes in gray and highlighting the currently active branch.
