# Security Model

This document describes the trust boundaries, HTTP authentication posture, input validation, and data isolation rules enforced by Antigravity-ZWAppsScanner.

## Trust Boundaries

- **Loopback sidecar server**: The sidecar binds strictly to the loopback interface (`127.0.0.1`) via Antigravity's `sidecar_sdk` and is never exposed directly to the local network.
- **UI actions vs. device network**: User actions in the Auxiliary Side Pane control local HTTP probes against appliances on the local IPv4 subnet. Destructive device actions (such as rebooting an MCU) require two-step confirmation both in the browser UI and on the server via a time-bounded `bootSerial` challenge.

## HTTP Method and Authentication Posture

Antigravity's host `sidecar_sdk` enforces the per-session `x-sidecar-token` header on non-`GET` requests while allowing unauthenticated `GET` requests for static page assets. To prevent unauthenticated cross-origin or local process reads of device inventory:

1. **Zero JSON data `GET` routes**: `GET` is restricted strictly to static HTML, CSS, and the bundled classic JavaScript entrypoint (`/`, `/styles.css`, bundled `/app.js`, and host-provided `/preload.js`). Internal UI and shared helper modules are bundled server-side via `createClassicUiBundleServer` and are never served as raw module routes.
2. **Authenticated `POST`-only APIs**: All data, long-poll (`/api/state`), and mutation endpoints require `POST`. Unauthenticated `POST` requests are rejected with HTTP `401`, and `GET` requests against API paths are rejected with HTTP `405`.

## Input Validation and Error Handling

- Every `/api/*` endpoint in [uiApi.mjs](../sidecars/scanner/uiApi.mjs) validates request payloads and returns structured `400`, `409`, or `502` JSON error objects (`{ ok: false, error, code }`) via [sidecarBootstrap.mjs](../shared/js/sidecarBootstrap.mjs) instead of exposing unhandled exceptions.
- **Subnet and range validation**: `/api/config` and `/api/scan` strictly validate IPv4 `/24` prefixes, host octet bounds, and range expressions, rejecting active-scan overlaps with HTTP `409`.
- **Browser launch safety**: `/api/open` validates the target IPv4 address and restricts the path to a safe relative HTTP path without traversal segments (`..`), invoking the Windows URL launcher (`rundll32.exe`) with `execFile` rather than a shell.
- **Appliance metadata**: Device locations are validated for control characters and UTF-8 byte length before issuing `PUT /!sys/config?section=identity`, and `bootSerial` tokens are verified server-side before issuing a reboot request.

## Data Directory Isolation

Persisted inventory (`state.json`) is stored inside the sidecar data directory: [stateStore.mjs](../sidecars/scanner/stateStore.mjs) honors the test-only `ZWAPPS_SCANNER_DATA_DIR` override when set, and otherwise delegates to `resolveOwnSidecarDataDir` in [dataDir.mjs](../shared/js/dataDir.mjs), which honors `ANTIGRAVITY_EXECUTABLE_DATA_DIR` (ignoring foreign `sidecar_data` plugin folders) and falls back to `ANTIGRAVITY_APP_DATA_DIR`. Test suites always pass isolated temporary directories so host plugin state and live user data are never modified.
