# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.0.0] - 2026-12-26

### Added
- Mounted `Antigravity-PluginCommon` as the `shared/` git submodule for shared sidecar bootstrap, data-directory resolution, two-click arming, plugin mirroring, release packaging, and test-environment helpers.
- Added `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, and this `CHANGELOG.md`.
- Added `eslint.config.mjs`, GitHub Actions CI/release workflows, and programmatic test suites under `tests/`.
- Exported `startSidecar(options)` in `sidecars/scanner/main.mjs` with clean shutdown signal handling and cooperative scan cancellation (`shouldCancel`).

### Changed
- Converted `/api/state` from `GET` to `POST`, renamed `etag` to `revision`, and replaced fixed-interval client polling with bounded long-poll state updates.
- Split `sidecars/scanner/app.js` into modular browser ES modules under `sidecars/scanner/ui/` (`api.js`, `sort.js`, `render.js`, `armControls.js`).
- Unified both two-step confirmation loops (Refresh to Full Re-scan and Reboot) onto `TwoClickArmController` from `shared/ui/twoClickArm.js`.
- Updated `Register-Plugin.ps1` to use `shared/ps/Mirror-PluginFiles.ps1`, accept `-PluginRoot` (`-PluginDir` alias), install `LICENSE` and required `shared/` runtime files, and exclude development screenshots.
- Standardized input validation across `/api/config`, `/api/scan`, `/api/open`, and mutation endpoints with structured JSON errors (`400` and `409`).

### Fixed
- Fixed case-sensitive CLI entrypoint detection on POSIX hosts by adopting `isEntrypoint` from `shared/js/sidecarBootstrap.mjs` in `sidecars/scanner/scanner.mjs`.
- Removed module-level persisted state loading and unconditional server startup on module import in `sidecars/scanner/main.mjs`.

## [1.1.0] - 2026-04-01

### Added
- Added cascading multi-level device sorting (up to three levels), hardware MAC reconciliation for upgraded appliances, inline on-device location editing, and dual-action Refresh / Re-scan behavior.

## [1.0.0] - 2026-03-01

### Added
- Initial release of the ZW Appliances Auxiliary Side Pane, ESP8266 subnet discovery engine, and agent skill.
