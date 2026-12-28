# Antigravity-ZWAppsScanner

## Overview

Antigravity-ZWAppsScanner provides an Auxiliary Side Pane (**ZW Appliances**), a zero-dependency ESP8266 subnet discovery engine, and an Antigravity agent skill for inspecting and managing [ESPZWApplianceT2](https://github.com/Adam5Wu/ESPZWApplianceT2) microcontroller appliances on a local IPv4 network.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/panel-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/panel-light.png">
    <img alt="ZW Appliances Auxiliary Side Pane in Google Antigravity" src="assets/panel-dark.png" width="540">
  </picture>
</p>

See [Architecture](docs/ARCHITECTURE.md) and [Security](docs/SECURITY.md) for design and threat-boundary details.

## Quick Start / Install

### Option A: Release Zip Archive (Recommended)

1. Download the release archive (`esp-zw-app-scanner-vX.Y.Z.zip`) and `SHA256SUMS.txt` from GitHub Releases and verify the SHA-256 checksum.
2. Extract the archive into a temporary folder and install into your Antigravity plugins directory on Windows:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\Register-Plugin.ps1
```

The release archive includes flattened runtime helpers from `shared/`, so no git installation or submodule initialization is required.

### Option B: Git Submodule Checkout

Clone recursively (including the `shared/` submodule) and install with `Register-Plugin.ps1`:

```powershell
git clone --recurse-submodules https://github.com/Adam5Wu/Antigravity-ZWAppsScanner.git
cd Antigravity-ZWAppsScanner
powershell -NoProfile -ExecutionPolicy Bypass -File .\Register-Plugin.ps1
```

Pass `-LinkSource` during active development to point `sidecar.json` directly at your checkout's sidecar entrypoint, or `-PluginRoot <path>` (alias `-PluginDir`) to target a custom plugin directory. On macOS or Linux, clone recursively directly into `$HOME/.gemini/config/plugins/esp-zw-app-scanner`.

## Usage

### Side Panel

Open **ZW Appliances** from the Antigravity Auxiliary Side Pane `+` menu or ask an agent to open it.

| Control | Behavior |
| :--- | :--- |
| **Range Bar** | Edit the `/24` subnet prefix and host octet bounds, adjust octets with mouse wheel, paste ranges (such as CIDR or hyphenated bounds), or click **All** to reset. |
| **Scan / Refresh / Re-scan** | Click **Scan** when empty. When devices are listed, one click arms **Refresh** (runs refresh on expiry) and a second click within the arm window runs a full **Re-scan** (`Esc` cancels). |
| **Cascading Sort Pills** | Sort by up to three criteria across IP, effective name, nickname, hostname, location, or firmware app/version. |
| **Nicknames and Locations** | Edit local nicknames (indexed by MAC on newer firmware) or persist on-device locations on supported firmware. |
| **Web Links and Reboot** | Click the status pill to open `/` or click **Configure** to open `/config/`. **Reboot** arms a server-verified `bootSerial` confirmation before triggering a reboot. |

### Standalone CLI

Run the zero-dependency scanner directly with Node.js (or Antigravity's `agy-node.cmd` on Windows):

```bash
node sidecars/scanner/scanner.mjs
node sidecars/scanner/scanner.mjs 192.168.1.32-127
```

## Configuration / Env Vars

| Variable | Purpose | Default |
| :--- | :--- | :--- |
| `ANTIGRAVITY_APP_DATA_DIR` | Base Antigravity application data root used when resolving sidecar state paths. | `~/.gemini/antigravity` |
| `ANTIGRAVITY_EXECUTABLE_DATA_DIR` | Host-injected sidecar data directory override for this sidecar process. | `<ANTIGRAVITY_APP_DATA_DIR>/sidecar_data/esp-zw-app-scanner/scanner/data` |
| `ZWAPPS_SCANNER_DATA_DIR` | Explicit override directory for `state.json` (used by standalone CLI or tests). | Falls back to `ANTIGRAVITY_EXECUTABLE_DATA_DIR` or default sidecar data path |

## Testing

Run the programmatic verification suite (Windows PowerShell 5.1) in parallel mode by default, including headless Chromium UI checks (`BrowserUi`):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\Run-ProgrammaticChecks.ps1
```

Worker concurrency defaults to CPU/SMT-aware detection (`-MaxWorkers 0`) and honors explicit `-MaxWorkers N` or `AGY_TEST_MAX_WORKERS`. Supported flags include `-Only`, `-Order` (shuffle, reverse, or canonical), `-OrderSeed`, `-NoRamTemp`, `-JsonReport`, and `-QuietPass`. Reserve `-CiOnly` for GitHub Actions CI (`windows-latest`), and reserve `-Sequential` (alias `-Serial`) strictly for failure triage or reproduction. Sub-suites target 60s in parallel (45s isolated during optimization) within a 180s soft total budget exempted above 85% parallel utilization; see [TESTING_STANDARDS.md](shared/TESTING_STANDARDS.md).

## Troubleshooting

- **Missing `shared/` helpers during registration**: Run `git submodule update --init --recursive` in a git checkout, or install from a packaged release zip archive.
- **Devices missing during scan**: Verify the host and appliances share an IPv4 `/24` subnet and port `80` is reachable; sleepy ESP8266 devices in modem-sleep mode are retried automatically.
- **Unauthenticated API errors**: All `/api/*` endpoints require `POST` with the host `x-sidecar-token` header; browser requests from the side panel attach this automatically via `window.sidecar.fetch`.

## Uninstall

Remove the installed plugin directory under `$HOME/.gemini/config/plugins/esp-zw-app-scanner` (taking care not to follow any source links when installed with `-LinkSource`) and optionally delete persisted sidecar state under `ANTIGRAVITY_APP_DATA_DIR` (`sidecar_data/esp-zw-app-scanner`).

## License

Released under the [MIT License](LICENSE).
