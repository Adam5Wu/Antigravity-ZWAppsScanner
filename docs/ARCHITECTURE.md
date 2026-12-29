# Architecture

Antigravity-ZWAppsScanner combines a Node.js discovery engine, an Antigravity sidecar web server, a modular browser interface, and an agent skill to manage ESPZWApplianceT2 devices on a local network.

## Module Map

| Path | Responsibility |
| :--- | :--- |
| [plugin.json](../plugin.json) | Antigravity plugin manifest declaring metadata and sidecar discovery. |
| [Register-Plugin.ps1](../Register-Plugin.ps1) | Windows installer and updater delegating bundle mirroring, manifest rewriting, and layout validation to [Mirror-PluginFiles.ps1](../shared/ps/Mirror-PluginFiles.ps1). |
| [sidecars/scanner/scanner.mjs](../sidecars/scanner/scanner.mjs) | Zero-dependency subnet prober, firmware fingerprinter, sorter, reboot coordinator, and standalone CLI tool. |
| [sidecars/scanner/stateStore.mjs](../sidecars/scanner/stateStore.mjs) | Persisted inventory management, atomic `state.json` writes, revision tracking, and long-poll waiter coordination. |
| [sidecars/scanner/uiApi.mjs](../sidecars/scanner/uiApi.mjs) | Classic UI bundle serving via `registerClassicUiRoutes`, payload validation, and authenticated POST-only API route registration. |
| [sidecars/scanner/main.mjs](../sidecars/scanner/main.mjs) | Sidecar bootstrap (`startSidecar`), scan/refresh/reboot orchestration, and lifecycle hooks via [sidecarBootstrap.mjs](../shared/js/sidecarBootstrap.mjs). |
| [sidecars/scanner/app.js](../sidecars/scanner/app.js) | Browser module entrypoint wiring DOM events, visibility observers, and the state long-poll loop. |
| [sidecars/scanner/ui/api.js](../sidecars/scanner/ui/api.js) | Client wrapper delegating fetch/theme sync to [sidecarClient.js](../shared/ui/sidecarClient.js) and [themeSync.js](../shared/ui/themeSync.js), plus range helpers and re-exported location validation. |
| [sidecars/scanner/ui/deviceRules.js](../sidecars/scanner/ui/deviceRules.js) | Zero-dependency device sorting comparators, sort rule normalization, and location validation shared between Node and browser UI. |
| [sidecars/scanner/ui/sort.js](../sidecars/scanner/ui/sort.js) | Sort bar markup builder and named re-exports of shared device sorting helpers. |
| [sidecars/scanner/ui/render.js](../sidecars/scanner/ui/render.js) | Header, progress bar, and device card DOM rendering helpers. |
| [sidecars/scanner/ui/armControls.js](../sidecars/scanner/ui/armControls.js) | Wrapper binding scan refresh/re-scan and reboot confirmation flows to [twoClickArm.js](../shared/ui/twoClickArm.js). |
| [skills/zw-appliance-scanner/SKILL.md](../skills/zw-appliance-scanner/SKILL.md) | Agent instructions for opening the panel, reading persisted device inventory, and running CLI scans. |

## Data Flow

```mermaid
flowchart LR
    UI["Browser UI (app.js + ui/*.js)"] -->|"POST /api/state (long-poll) & actions"| API["HTTP Routes (uiApi.mjs)"]
    API -->|"Orchestrates scans, refreshes, reboots"| SC["Coordinator (main.mjs)"]
    SC -->|"Serialized HTTP + DTIM retry"| MCU["ESPZWApplianceT2 Appliances"]
    SC <-->|"Atomic JSON read/write"| ST["State Store (stateStore.mjs / state.json)"]
    AG["Antigravity Agent"] -->|"Reads resolved inventory"| ST
```

## Runtime State and Long-Poll

1. The browser panel establishes a continuous long-poll cycle over `POST /api/state`, passing its last seen `revision` token and bounded wait budget.
2. When background scans, single-device refreshes, nickname/location edits, or reboot monitors mutate server state, `bumpRevision()` wakes waiting long-poll requests immediately with the updated snapshot.
3. Persisted inventory (`state.json`) lives under the resolved data directory from [dataDir.mjs](../shared/js/dataDir.mjs), honoring `ZWAPPS_SCANNER_DATA_DIR`, `ANTIGRAVITY_EXECUTABLE_DATA_DIR`, and `ANTIGRAVITY_APP_DATA_DIR`.
4. Tunable timings, worker concurrency, and validation limits are defined directly in [scanner.mjs](../sidecars/scanner/scanner.mjs), [stateStore.mjs](../sidecars/scanner/stateStore.mjs), [uiApi.mjs](../sidecars/scanner/uiApi.mjs), [main.mjs](../sidecars/scanner/main.mjs), and [armControls.js](../sidecars/scanner/ui/armControls.js).

## Shared Infrastructure and Standalone Packaging

During development, the repository mounts `Antigravity-PluginCommon` as the `shared/` git submodule. Release archives built with [Build-PluginRelease.ps1](../shared/ps/Build-PluginRelease.ps1) flatten only required runtime helpers from `shared/` into the archive, and [Register-Plugin.ps1](../Register-Plugin.ps1) copies those helpers into the target plugin folder so installed plugins remain self-contained without git or submodule access.
