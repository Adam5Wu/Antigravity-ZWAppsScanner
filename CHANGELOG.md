# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Breaking Changes
- Narrowed the supported platform and installation model to Windows 10/11 standalone release archives registered via `Register-Plugin.ps1`, retiring direct-clone macOS and Linux installations.
- Renamed registration and test-runner flags by replacing the deprecated plugin-directory and serial switches with `-PluginRoot` and `-Sequential`.
- Converted the `/api/state` endpoint from `GET` to authenticated `POST` (replacing `etag` with `revision` for bounded long-poll updates), and dropped legacy v1 persisted state normalization along with unused firmware metadata fields.

### Added
- Added `Antigravity-PluginCommon` as the `shared/` submodule for common sidecar lifecycle, data-directory resolution, atomic file writes, UI helpers, plugin mirroring, release packaging, and test orchestration.
- Added `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `DEVELOPMENT.md`, `SLoC.md`, `sloc.config.json`, `eslint.config.mjs`, and GitHub Actions CI and release workflows.
- Split the sidecar backend into `stateStore.mjs`, `uiApi.mjs`, and `main.mjs` exporting `startSidecar`, and modularized the browser UI into `sidecars/scanner/ui/` with shared range parsing, sorting, and UTF-8 location validation.
- Added dynamic `#panel-version` header rendering, cache-busted classic UI bundling with `Cache-Control: no-store` headers, and a deterministic Chromium screenshot pipeline bundled into release archives and installed plugins.
- Added programmatic test suites across unit, API, registration, encoding/docs, headless Chromium UI, and zero-mutation `ScreenshotCheck` verification backed by `tests/lib/zwSidecarTestHarness.mjs`.

### Changed
- Delegated `Register-Plugin.ps1` copy-mode and `-LinkSource` mirroring, manifest rewriting, stale-file pruning, and package configuration to `Invoke-AgyPluginRegistration`, bundling runtime `shared/` modules and panel PNG screenshots while excluding development docs and test scripts.
- Adopted shared classic UI routing, `themeTokens.css`, `components.css`, toast notifications, and `TwoClickArmController` progress styling with unified `.armed` selectors.
- Guarded `ANTIGRAVITY_EXECUTABLE_DATA_DIR` resolution in `dataDir.mjs` so paths targeting another plugin's `sidecar_data` directory are ignored and fall back to the scanner's own data directory.
- Adopted the shared `TestRunnerCore.ps1` matrix runner with persistent PowerShell workers, CPU/SMT-aware concurrency, RAMDisk scratch retention (`-AlwaysClean`), and a 60s per-suite / 180s total / >85% utilization performance budget, alongside shared lint, SLoC, docs, and release-smoke checks.
- Deduplicated scan error toasts using a scalar error identifier reset when the active scan clears its error.

### Fixed
- Fixed case-sensitive CLI entrypoint detection via `isEntrypoint`, removed module-level state loading and server startup side effects on import, and fixed relative `-PluginRoot` path resolution against PowerShell's provider working directory.

## [1.1.0] - 2026-11-16

### Added
- Added cascading multi-level device sorting (up to three levels), hardware MAC reconciliation for upgraded appliances, inline on-device location editing, and dual-action Refresh / Re-scan behavior.

## [1.0.0] - 2026-11-16

### Added
- Initial release of the ZW Appliances Auxiliary Side Pane, ESP8266 subnet discovery engine, and agent skill.
