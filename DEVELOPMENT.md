# Development Guide (`Antigravity-ZWAppsScanner`)

Developer setup, registration, verification, and documentation workflows for source checkouts of **Antigravity-ZWAppsScanner** (`esp-zw-app-scanner`). This file stays in the Git repository and is omitted from release archives and installed plugin bundles.

## Setup & Dev Registration

Clone recursively so the `shared/` submodule (`Antigravity-PluginCommon`) is populated before running tests or registering from source:

```powershell
git clone --recurse-submodules -b dev https://github.com/Adam5Wu/Antigravity-ZWAppsScanner.git
cd Antigravity-ZWAppsScanner
powershell -NoProfile -ExecutionPolicy Bypass -File .\Register-Plugin.ps1 -LinkSource
```

If an existing checkout is missing files under `shared/`, run `git submodule update --init --recursive`.

- Pass `-LinkSource` during active worktree development to point `sidecar.json` directly at your checkout's `sidecars/scanner/main.mjs` instead of copying sidecar and shared runtime files.
- Omit `-LinkSource` to perform a copy-mode installation into `$HOME\.gemini\config\plugins\esp-zw-app-scanner` (or a custom directory via `-PluginRoot <path>`, adding `-Force` to override non-empty directory guards).
- To unlink a `-LinkSource` registration and switch back to copy mode, re-run `Register-Plugin.ps1` without `-LinkSource`, or delete the registered plugin directory when uninstalling.

## Testing

Follow [shared/TESTING_STANDARDS.md](shared/TESTING_STANDARDS.md) for the shared test runner contract, randomized ordering, RAMDisk scratch retention, performance budgets, and verification policy.

- **Targeted local runs**: For routine edits touching at most half of repository modules without changes to the shared submodule, test runner, registration, or release packaging, run targeted suites via `-Only` covering the affected areas plus `EncodingAndSyntax` (relying on GitHub Actions CI for full `-CiOnly` and lint coverage).
- **Mandatory full runs**: Run the full parallel shuffled matrix whenever more than half of modules change, when updating the shared submodule, `Register-Plugin.ps1`, or test runner infrastructure, or before cutting a release.

```powershell
# Targeted example (sidecar UI/API + encoding/docs checks)
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\Run-ProgrammaticChecks.ps1 -Only SidecarApi,BrowserUi,EncodingAndSyntax -QuietPass

# Full parallel shuffled verification matrix
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\Run-ProgrammaticChecks.ps1 -QuietPass
```

Available suites in [tests/Run-ProgrammaticChecks.ps1](tests/Run-ProgrammaticChecks.ps1) (all suites are CI-safe):

| Suite | Aliases | Scope |
| :--- | :--- | :--- |
| `EncodingAndSyntax` | `Encoding`, `Docs` | Encoding, BOM, JS/PS syntax, manifest parity, and documentation rules |
| `Registration` | `Register` | Copy-mode and `-LinkSource` registration plus standalone release zip smoke checks |
| `ScannerUnit` | `Unit` | Pure subnet scanner, range parsing, and device sorting unit checks |
| `SidecarApi` | `Api` | Sidecar HTTP API, persistence, and state-store integration checks |
| `BrowserUi` | `Browser`, `Ui` | Headless Chromium side-pane UI verification (`ANTIGRAVITY_TEST_BROWSER` override) |
| `ScreenshotCheck` | `Screenshots` | Zero-mutation dry-run verification of dark and light panel screenshots |

Common runner flags: `-Only <names>`, `-MaxWorkers <int>` (default 0 for CPU/SMT sizing), `-Order <shuffle|reverse|canonical>`, `-OrderSeed <int>`, `-NoRamTemp`, `-AlwaysClean`, `-QuietPass`, `-JsonReport <path>`, `-Sequential` (failure triage only), and `-CiOnly` (reserved for GitHub Actions). Run linters locally when needed via `shared/test/Invoke-PluginLint.ps1`.

Test-only environment overrides used by automated suites:

- `ZWAPPS_SCANNER_DATA_DIR`: overrides the `state.json` directory in `stateStore.mjs` for isolated sidecar/CLI tests.
- `ANTIGRAVITY_TEST_BROWSER`: overrides the Chromium/Edge executable path used by `BrowserUi` and `ScreenshotCheck`.

## Screenshots & Docs Hygiene

- Follow [shared/DOCS_STYLE.md](shared/DOCS_STYLE.md) when updating repository documentation: keep end-user installation and usage in [README.md](README.md), keep contributor workflows in this file, and avoid relative links from shipped docs to files excluded from release archives.
- Regenerate or verify deterministic panel screenshots using the workflow documented in [scripts/screenshots/README.md](scripts/screenshots/README.md).
- Refresh the root SLoC summary (`SLoC.md`, configured by `sloc.config.json`) via `shared/test/Update-RepoSlocDoc.ps1` before cutting a release.
