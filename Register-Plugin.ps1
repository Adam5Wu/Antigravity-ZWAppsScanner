#Requires -Version 5.1
<#
.SYNOPSIS
    Installs or updates Antigravity-ZWAppsScanner in an Antigravity plugin directory.

.DESCRIPTION
    Copies a self-contained plugin bundle (manifest, license, assets, docs, skill,
    sidecar, and required shared runtime helpers) into the target plugin root and
    updates `sidecar.json` from source metadata.

    Pass `-LinkSource` during active development in a worktree to point the
    registered sidecar directly at this checkout's `sidecars/scanner/main.mjs`.
#>
[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Mandatory = $false)]
    [string]$PluginRoot = (Join-Path $HOME '.gemini\config\plugins\esp-zw-app-scanner'),

    [Parameter(Mandatory = $false)]
    [switch]$LinkSource,

    [Parameter(Mandatory = $false)]
    [switch]$Force
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$srcRoot = (Resolve-Path -LiteralPath (Split-Path -Parent $MyInvocation.MyCommand.Path)).Path.TrimEnd('\', '/')
$providerPluginRoot = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($PluginRoot)
$regDir = [System.IO.Path]::GetFullPath($providerPluginRoot).TrimEnd('\', '/')

$mirrorHelper = Join-Path $srcRoot 'shared\ps\Mirror-PluginFiles.ps1'
if (-not [System.IO.File]::Exists($mirrorHelper)) {
    throw "Missing required shared helper: '$mirrorHelper'. Initialize git submodules or unpack a release archive."
}
. $mirrorHelper

$baseRequired = @(
    'plugin.json',
    'LICENSE',
    'assets\logo.svg',
    'assets\panel-dark.png',
    'assets\panel-light.png',
    'skills\zw-appliance-scanner\SKILL.md',
    'sidecars\scanner\sidecar.json'
)

$copyRequired = $baseRequired + @(
    'sidecars\scanner\package.json',
    'sidecars\scanner\main.mjs',
    'sidecars\scanner\stateStore.mjs',
    'sidecars\scanner\uiApi.mjs',
    'sidecars\scanner\scanner.mjs',
    'sidecars\scanner\index.html',
    'sidecars\scanner\styles.css',
    'sidecars\scanner\app.js',
    'sidecars\scanner\ui\deviceRules.js',
    'sidecars\scanner\ui\sort.js',
    'sidecars\scanner\ui\render.js',
    'shared\js\sidecarBootstrap.mjs',
    'shared\js\dataDir.mjs',
    'shared\js\fsAtomic.mjs',
    'shared\js\classicUiBundle.mjs',
    'shared\ui\twoClickArm.js',
    'shared\ui\sidecarClient.js',
    'shared\ui\themeSync.js',
    'shared\ui\themeTokens.css',
    'shared\ui\toast.js',
    'shared\ui\components.css'
)

$forbidden = @(
    'shared\.git',
    'shared\test',
    'shared\tests'
)

Invoke-AgyPluginRegistration `
    -SourceRoot $srcRoot `
    -PluginRoot $regDir `
    -PluginId 'esp-zw-app-scanner' `
    -SidecarManifestRelPath 'sidecars\scanner\sidecar.json' `
    -SidecarEntryRelPath 'sidecars\scanner\main.mjs' `
    -BaseBundleFiles @(
        'plugin.json',
        'LICENSE',
        'assets\logo.svg',
        'skills\zw-appliance-scanner\SKILL.md'
    ) `
    -OptionalFiles @('README.md', 'CHANGELOG.md') `
    -MirrorDirs @('skills') `
    -HasToolsDir $false `
    -LinkToolsDir $false `
    -LinkSharedDir $false `
    -SyncTimestampEnvVar 'ZWAPPS_SCANNER_SYNCED_AT' `
    -RequiredRelPaths $copyRequired `
    -LinkRequiredRelPaths $baseRequired `
    -ForbiddenRelPaths $forbidden `
    -LinkForbiddenRelPaths $forbidden `
    -LinkSource:$LinkSource `
    -Force:$Force
