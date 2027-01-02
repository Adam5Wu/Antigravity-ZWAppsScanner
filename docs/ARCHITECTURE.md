# Architecture

Antigravity-ZWAppsScanner combines a Node.js discovery engine, an Antigravity sidecar web server, a modular browser interface, and an agent skill to manage ESPZWApplianceT2 devices on a local network.

## Module Map

| Path | Responsibility |
| :--- | :--- |
| [plugin.json](../plugin.json) | Antigravity plugin manifest declaring metadata and sidecar discovery. |
| `Register-Plugin.ps1` | Windows installer and updater delegating bundle mirroring, manifest rewriting, and layout validation to `shared/ps/Mirror-PluginFiles.ps1`. |
| [sidecars/scanner/scanner.mjs](../sidecars/scanner/scanner.mjs) | Zero-dependency subnet prober, firmware fingerprinter, sorter, reboot coordinator, and standalone CLI tool. |
| [sidecars/scanner/stateStore.mjs](../sidecars/scanner/stateStore.mjs) | Persisted inventory management, atomic `state.json` writes, revision tracking, and long-poll waiter coordination. |
| [sidecars/scanner/uiApi.mjs](../sidecars/scanner/uiApi.mjs) | Classic UI bundle serving via `registerClassicUiRoutes` (prepending [themeTokens.css](../shared/ui/themeTokens.css) before styles and appending [components.css](../shared/ui/components.css) after), payload validation, and authenticated POST-only API route registration. |
| [sidecars/scanner/main.mjs](../sidecars/scanner/main.mjs) | Sidecar bootstrap (`startSidecar`), scan/refresh/reboot orchestration, and lifecycle hooks via [sidecarBootstrap.mjs](../shared/js/sidecarBootstrap.mjs). |
| [sidecars/scanner/app.js](../sidecars/scanner/app.js) | Browser module entrypoint wiring DOM events, visibility observers, [toast.js](../shared/ui/toast.js) notifications, [twoClickArm.js](../shared/ui/twoClickArm.js) controllers, [sidecarClient.js](../shared/ui/sidecarClient.js), [themeSync.js](../shared/ui/themeSync.js), and the state long-poll loop. |
| [sidecars/scanner/ui/deviceRules.js](../sidecars/scanner/ui/deviceRules.js) | Zero-dependency device sorting comparators, sort rule normalization, subnet range parsing, and location validation shared between Node and browser UI. |
| [sidecars/scanner/ui/sort.js](../sidecars/scanner/ui/sort.js) | Sort bar markup builder for cascading multi-level device sorting. |
| [sidecars/scanner/ui/render.js](../sidecars/scanner/ui/render.js) | Header, progress bar, device card DOM rendering, and HTML/CSS escaping helpers. |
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
3. Persisted inventory (`state.json`) lives under the resolved data directory: [stateStore.mjs](../sidecars/scanner/stateStore.mjs) honors the test-only `ZWAPPS_SCANNER_DATA_DIR` override when set, and otherwise delegates to `resolveOwnSidecarDataDir` in [dataDir.mjs](../shared/js/dataDir.mjs), which honors `ANTIGRAVITY_EXECUTABLE_DATA_DIR` (ignoring foreign `sidecar_data` plugin folders) and falls back to `ANTIGRAVITY_APP_DATA_DIR`.
4. Tunable timings, worker concurrency, and validation limits are defined directly in [scanner.mjs](../sidecars/scanner/scanner.mjs), [stateStore.mjs](../sidecars/scanner/stateStore.mjs), [uiApi.mjs](../sidecars/scanner/uiApi.mjs), [main.mjs](../sidecars/scanner/main.mjs), and [app.js](../sidecars/scanner/app.js).

## Shared Infrastructure and Standalone Packaging

During development, the repository mounts `Antigravity-PluginCommon` as the `shared/` git submodule. Release archives built with `shared/ps/Build-PluginRelease.ps1` flatten only required runtime helpers from `shared/` alongside bundled panel screenshots (`assets/*.png`) into the archive, and `Register-Plugin.ps1` copies those helpers into the target plugin folder so installed plugins remain self-contained without git or submodule access.
