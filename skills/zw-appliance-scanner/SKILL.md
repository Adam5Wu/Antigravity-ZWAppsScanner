---
name: zw-appliance-scanner
description: Discover, inspect, and open the ZW Appliances side panel for ESPZWApplianceT2 microcontroller devices on the local network. Activate when the user asks to open the ZW Appliances panel, find deployed ESP8266 / ESPZWApplianceT2 devices, check their firmware versions, or resolve device locations, hostnames, MAC addresses, or nicknames to IP addresses.
---

# ZW Appliance Scanner

Provides an Auxiliary Side Pane (**ZW Appliances**), persisted device inventory, and a standalone CLI subnet scanner for ESPZWApplianceT2 microcontroller appliances. See [README.md](../../README.md) for installation, CLI usage, and environment configuration.

## Opening the Side Panel in Chat

Emit this markdown link to give the user a one-click pill to open or toggle the **ZW Appliances** Auxiliary Side Pane:

```markdown
[ZW Appliances](sidecar://esp-zw-app-scanner/scanner/)
```

## Resolving Persisted Device Inventory

Persisted scan configuration, nicknames, MAC-indexed nicknames, and discovered devices are stored in `state.json` under the resolved sidecar data directory:

1. If `ZWAPPS_SCANNER_DATA_DIR` is set, read `state.json` from that directory.
2. Otherwise, if `ANTIGRAVITY_EXECUTABLE_DATA_DIR` is set (host-injected sidecar data override honored by ZW), read `state.json` from that directory.
3. Otherwise, resolve the base Antigravity app data root from `ANTIGRAVITY_APP_DATA_DIR` (defaulting to `~/.gemini/antigravity`) and read `<ANTIGRAVITY_APP_DATA_DIR>/sidecar_data/esp-zw-app-scanner/scanner/data/state.json`.

Read `state.json` first whenever the user refers to an appliance by location, hostname, MAC address, nickname, or firmware project name.

- **Upgraded devices (`supportsDiscover: true`, `v1.1.11+`)**: Carry permanent hardware MACs, active hostnames, and on-device locations, and reconcile automatically across DHCP IP changes.
- **Legacy devices (`supportsDiscover: false`, `<= v1.1.10`)**: Tracked via IP-bound nicknames in `nicknames`.

## On-Demand CLI Subnet Scan

When no persisted inventory exists yet or when probing an explicit subnet range, run `sidecars/scanner/scanner.mjs` relative to the plugin root as documented in [README.md](../../README.md). The CLI outputs structured JSON (`{ scanConfig, count, elapsedMs, devices }`) to standard output.

## Appliance Protocol Rules

- **Upgraded discovery**: Probe `/!sys/discover` over `GET` to retrieve boot serial, identity (`mac`, `hostname`, `location`), and firmware metadata in a single request.
- **On-device identity**: Read or update `{ hostname, location }` via `/!sys/config?section=identity`.
- **Legacy fallback**: When `/!sys/discover` returns `404`, probe `/!sys/boot_serial` followed sequentially by `/!sys/ota/state`.
- **Safety constraints**: Never probe `/!sys/prov/sta.aplist` during discovery (triggers a blocking Wi-Fi scan), and always serialize HTTP requests per IP with `Connection: close`.
