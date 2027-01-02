# ZW Appliances Screenshot Pipeline

Generates deterministic dark and light side-panel PNG assets using headless Chromium and an isolated in-memory fixture.

## Recapture Screenshots

Run from the repository root to regenerate both panel images in the assets directory:

```powershell
node --import=./shared/test/mockSidecarLoader.mjs scripts/screenshots/capture-screenshots.mjs
```

Supported flags include `--theme` (dark, light, or both), `--out-dir` (output directory), `--scale` (device pixel ratio), and `--check` (verify rendering in memory without writing files).

## Verify Without Modifying Files

Run the dry-run verification pass or invoke the `ScreenshotCheck` test suite directly:

```powershell
node --import=./shared/test/mockSidecarLoader.mjs scripts/screenshots/capture-screenshots.mjs --check
```

## Updating Fixture Data

Edit `mock-data.json` in this folder to adjust the subnet scan range, cascading sort rules, or seeded appliance entries. The capture script isolates all sidecar state in a temporary directory and mocks network discovery and reboot operations so live LAN devices are never touched.
