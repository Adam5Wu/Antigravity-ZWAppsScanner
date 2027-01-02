# Antigravity ZW Appliance Scanner (`esp-zw-app-scanner`)

Discover, inspect, and manage ESPZWApplianceT2 ESP8266 devices on your local IPv4 network from a Google Antigravity Auxiliary Side Pane and agent skill.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/panel-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="assets/panel-light.png">
    <img alt="ZW Appliances Auxiliary Side Pane in Google Antigravity" src="assets/panel-dark.png" width="540">
  </picture>
</p>

## Overview

Antigravity ZW Appliance Scanner combines an **ZW Appliances** Auxiliary Side Pane, a zero-dependency Node.js subnet discovery engine, and an Antigravity agent skill for locating and managing [ESPZWApplianceT2](https://github.com/Adam5Wu/ESPZWApplianceT2) appliances on a local IPv4 network. See [Architecture](docs/ARCHITECTURE.md) and [Security](docs/SECURITY.md) for design and trust-boundary details.

## Quick Start / Install

**Prerequisites**: Windows 10 or Windows 11 with Windows PowerShell 5.1 and Google Antigravity.

1. Download the release archive (`esp-zw-app-scanner-vX.Y.Z.zip`) and `SHA256SUMS.txt` from GitHub Releases and verify the checksum with `Get-FileHash .\esp-zw-app-scanner-vX.Y.Z.zip -Algorithm SHA256`.
2. Extract the archive into a temporary folder and install into your Antigravity plugins directory:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\Register-Plugin.ps1
```

The release archive includes flattened runtime helpers from `shared/`, so no git installation or submodule initialization is required. Pass `-PluginRoot <path>` to install into a custom directory.

**Upgrading from an earlier `git clone` install**: Because `Register-Plugin.ps1` preserves `.git` folders, delete any legacy direct clone at `$HOME\.gemini\config\plugins\esp-zw-app-scanner` before running `Register-Plugin.ps1` from the unpacked release zip.

For source checkouts, `-LinkSource` development registration, and automated verification, see `DEVELOPMENT.md` in the [source repository](https://github.com/Adam5Wu/Antigravity-ZWAppsScanner/blob/main/DEVELOPMENT.md).

## Usage

### Side Panel

Open **ZW Appliances** (`sidecar://esp-zw-app-scanner/scanner/`) from the Antigravity Auxiliary Side Pane `+` menu or ask an agent to open it.

| Control | Behavior |
| :--- | :--- |
| **Range Bar** | Edit the `/24` subnet prefix and host octet bounds, adjust octets with mouse wheel, paste ranges (such as CIDR or hyphenated bounds), or click **All** to reset. |
| **Scan / Refresh / Re-scan** | Click **Scan** when empty. When devices are listed, one click arms **Refresh** (runs refresh on expiry) and a second click within the arm window runs a full **Re-scan** (`Esc` cancels). |
| **Cascading Sort Pills** | Sort by up to three criteria across IP, effective name, nickname, hostname, location, or firmware app/version. |
| **Nicknames and Locations** | Edit local nicknames (indexed by MAC on newer firmware) or persist on-device locations on supported firmware. |
| **Web Links and Reboot** | Click the status pill to open `/` or click **Configure** to open `/config/`. **Reboot** arms a server-verified `bootSerial` confirmation before triggering a reboot. |

### Standalone CLI

Run the zero-dependency scanner directly with Node.js:

```powershell
node "$HOME\.gemini\config\plugins\esp-zw-app-scanner\sidecars\scanner\scanner.mjs"
node "$HOME\.gemini\config\plugins\esp-zw-app-scanner\sidecars\scanner\scanner.mjs" 192.168.1.32-127
```

## Configuration / Env Vars

| Variable | Purpose | Default |
| :--- | :--- | :--- |
| `ANTIGRAVITY_APP_DATA_DIR` | Base Antigravity application data root used when resolving sidecar state paths. | `~/.gemini/antigravity` |
| `ANTIGRAVITY_EXECUTABLE_DATA_DIR` | Host-injected sidecar data directory override; ignored if it points to another plugin's `sidecar_data` folder, falling back to `<ANTIGRAVITY_APP_DATA_DIR>/sidecar_data/esp-zw-app-scanner/scanner/data`. | Unset |

## Troubleshooting

- **Devices missing during scan**: Verify the host and appliances share an IPv4 `/24` subnet, and check Windows Firewall or AP client isolation on HTTP port `80`; sleepy ESP8266 devices in modem-sleep mode are retried automatically.
- **Panel fails to load or shows stale state**: Reload the Antigravity window or re-run `Register-Plugin.ps1` from the unpacked release zip to refresh the registered sidecar files.

## Uninstall

Remove the installed plugin directory under `$HOME\.gemini\config\plugins\esp-zw-app-scanner` and optionally delete persisted sidecar state under `ANTIGRAVITY_APP_DATA_DIR` (`sidecar_data\esp-zw-app-scanner`).

## License

Released under the [MIT License](LICENSE).
