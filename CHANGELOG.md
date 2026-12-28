# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Mounted `Antigravity-PluginCommon` as the `shared/` git submodule for shared sidecar bootstrap, data-directory resolution, browser UI helpers (twoClickArm, sidecarClient, themeSync), plugin mirroring, release packaging, and test runner utilities.
- Added `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, and this `CHANGELOG.md`.
- Added `eslint.config.mjs`, GitHub Actions CI/release workflows, and programmatic test suites under `tests/` (including headless Chromium `BrowserUi` verification).
- Split the sidecar backend into `stateStore.mjs`, `uiApi.mjs`, and `main.mjs`, exporting `startSidecar(options)` with clean shutdown handling and cooperative scan cancellation.

### Changed
- Converted `/api/state` from GET to POST, renamed `etag` to `revision`, and replaced fixed-interval client polling with bounded long-poll state updates.
- Split `sidecars/scanner/app.js` into modular browser ES modules under `sidecars/scanner/ui/` (api, sort, render, armControls) consuming shared `sidecarClient.js`, `themeSync.js`, and `twoClickArm.js` utilities.
- Standardized two-click arming CSS class to `.armed` across `styles.css`, `ui/render.js`, and browser tests, and renamed panel screenshots to `assets/panel-dark.png` and `assets/panel-light.png`.
- Updated `Register-Plugin.ps1` to resolve relative paths via PowerShell provider location, rewrite sidecar manifests via `Write-RegisteredSidecarManifest`, bundle the split sidecar modules and shared UI helpers, and set `private: true` on `sidecars/scanner/package.json`.
- Standardized input validation and error responses across API endpoints (400, 409, and 502 on single-device refresh failure).
- Migrated `tests/Run-ProgrammaticChecks.ps1` and sub-suites to `TestRunnerCore.ps1` (persistent PowerShell worker pool, CPU/SMT-aware workers, hoisted probes, 60s/45s/180s/>85% performance budget), `Invoke-RepoEncodingAndDocsCheck.ps1`, `Invoke-PluginLint.ps1`, and shared `mockSidecarLoader.mjs`.

### Fixed
- Fixed case-sensitive CLI entrypoint detection on POSIX hosts by adopting `isEntrypoint` from `shared/js/sidecarBootstrap.mjs` in `sidecars/scanner/scanner.mjs`.
- Removed module-level persisted state loading and unconditional server startup on module import in `sidecars/scanner/main.mjs`.
- Fixed `Register-Plugin.ps1` relative `-PluginRoot` path resolution when PowerShell's working directory differs from the Win32 process directory.

## [1.1.0] - 2026-11-16

### Added
- Added cascading multi-level device sorting (up to three levels), hardware MAC reconciliation for upgraded appliances, inline on-device location editing, and dual-action Refresh / Re-scan behavior.

## [1.0.0] - 2026-11-16

### Added
- Initial release of the ZW Appliances Auxiliary Side Pane, ESP8266 subnet discovery engine, and agent skill.
