# Architecture

Antigravity-ZWAppsScanner combines a Node.js discovery engine, an Antigravity sidecar web server, a modular browser interface, and an agent skill to manage ESPZWApplianceT2 devices on a local network.

## Module Map

| Path | Responsibility |
| :--- | :--- |
| [plugin.json](../plugin.json) | Antigravity plugin manifest declaring metadata and sidecar discovery. |
| [Register-Plugin.ps1](../Register-Plugin.ps1) | Windows installer and updater delegating bundle mirroring and layout validation to [Mirror-PluginFiles.ps1](../shared/ps/Mirror-PluginFiles.ps1). |
| [sidecars/scanner/scanner.mjs](../sidecars/scanner/scanner.mjs) | Zero-dependency subnet prober, firmware fingerprinter, sorter, reboot coordinator, and standalone CLI tool. |
| [sidecars/scanner/main.mjs](../sidecars/scanner/main.mjs) | Sidecar HTTP server lifecycle (`startSidecar`), persisted state store, long-poll coordinator, and authenticated API routes. |
| [sidecars/scanner/app.js](../sidecars/scanner/app.js) | Browser module entrypoint wiring DOM events, visibility observers, and the state long-poll loop. |
| [sidecars/scanner/ui/api.js](../sidecars/scanner/ui/api.js) | Authenticated fetch helpers, location validation, range paste parsing, and host theme synchronization. |
| [sidecars/scanner/ui/sort.js](../sidecars/scanner/ui/sort.js) | Multi-level device comparators and sort bar markup builder. |
| [sidecars/scanner/ui/render.js](../sidecars/scanner/ui/render.js) | Header, progress bar, and device card DOM rendering helpers. |
| [sidecars/scanner/ui/armControls.js](../sidecars/scanner/ui/armControls.js) | Wrapper binding scan refresh/re-scan and reboot confirmation flows to [TwoClickArmController](../shared/ui/twoClickArm.js). |
| [skills/zw-appliance-scanner/SKILL.md](../skills/zw-appliance-scanner/SKILL.md) | Agent instructions for opening the panel, reading persisted device inventory, and running CLI scans. |

## Data Flow

```mermaid
flowchart LR
    UI["Browser UI (app.js + ui/*.js)"] -->|"POST /api/state (long-poll) & actions"| SC["Sidecar Server (main.mjs)"]
    SC -->|"Serialized HTTP + DTIM retry"| MCU["ESPZWApplianceT2 Appliances"]
    SC <-->|"Atomic JSON read/write"| ST["Persisted state.json"]
    AG["Antigravity Agent"] -->|"Reads resolved inventory"| ST
```

## Runtime State and Long-Poll

1. The browser panel establishes a continuous long-poll cycle over `POST /api/state`, passing its last seen `revision` token and bounded wait budget.
2. When background scans, single-device refreshes, nickname/location edits, or reboot monitors mutate server state, `bumpRevision()` wakes waiting long-poll requests immediately with the updated snapshot.
3. Persisted inventory (`state.json`) lives under the resolved data directory from [dataDir.mjs](../shared/js/dataDir.mjs), honoring `ZWAPPS_SCANNER_DATA_DIR`, `ANTIGRAVITY_EXECUTABLE_DATA_DIR`, and `ANTIGRAVITY_APP_DATA_DIR`.
4. Tunable timings, worker concurrency, and validation limits are defined directly in [scanner.mjs](../sidecars/scanner/scanner.mjs), [main.mjs](../sidecars/scanner/main.mjs), and [armControls.js](../sidecars/scanner/ui/armControls.js).

## Shared Infrastructure and Standalone Packaging

During development, the repository mounts `Antigravity-PluginCommon` as the `shared/` git submodule. Release archives built with [Build-PluginRelease.ps1](../shared/ps/Build-PluginRelease.ps1) flatten only required runtime helpers from `shared/` into the archive, and [Register-Plugin.ps1](../Register-Plugin.ps1) copies those helpers into the target plugin folder so installed plugins remain self-contained without git or submodule access.
