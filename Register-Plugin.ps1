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
    [Alias('PluginDir')]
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

if ($srcRoot.Equals($regDir, [System.StringComparison]::OrdinalIgnoreCase)) {
    Write-Host "Repository is already located at '$regDir'; no registration copy required." -ForegroundColor Green
    exit 0
}

$mirrorHelper = Join-Path $srcRoot 'shared\ps\Mirror-PluginFiles.ps1'
if (-not [System.IO.File]::Exists($mirrorHelper)) {
    throw "Missing required shared helper: '$mirrorHelper'. Initialize git submodules or unpack a release archive."
}
. $mirrorHelper

Assert-SafePluginRoot -PluginRoot $regDir -ExpectedPluginId 'esp-zw-app-scanner' -AllowForce:$Force

$sidecarSrcPath = Join-Path $srcRoot 'sidecars\scanner\sidecar.json'
if (-not [System.IO.File]::Exists($sidecarSrcPath)) {
    throw "Missing source sidecar manifest: '$sidecarSrcPath'"
}

$normSrcRoot = $srcRoot -replace '\\', '/'
$sidecarArgs = if ($LinkSource) {
    @("$normSrcRoot/sidecars/scanner/main.mjs")
}
else {
    @('main.mjs')
}
$targetDesc = if ($LinkSource) {
    "$normSrcRoot/sidecars/scanner/main.mjs (linked)"
}
else {
    "$regDir\sidecars\scanner\main.mjs (self-contained)"
}

$baseBundleFiles = @(
    'plugin.json',
    'LICENSE',
    'assets\logo.svg',
    'skills\zw-appliance-scanner\SKILL.md'
)
$optionalFiles = @('README.md', 'CHANGELOG.md')
$mirrorDirs = @('docs')
$pruneDirs = @('assets', 'docs', 'shared', 'sidecars\scanner', 'skills')
$preservePaths = @('sidecars\scanner\sidecar.json')

$requiredLayout = @(
    'plugin.json',
    'LICENSE',
    'assets\logo.svg',
    'skills\zw-appliance-scanner\SKILL.md',
    'sidecars\scanner\sidecar.json'
)

if (-not $LinkSource) {
    $sidecarBundleFiles = @(
        'sidecars\scanner\package.json',
        'sidecars\scanner\main.mjs',
        'sidecars\scanner\stateStore.mjs',
        'sidecars\scanner\uiApi.mjs',
        'sidecars\scanner\scanner.mjs',
        'sidecars\scanner\index.html',
        'sidecars\scanner\styles.css',
        'sidecars\scanner\app.js',
        'shared\js\sidecarBootstrap.mjs',
        'shared\js\dataDir.mjs',
        'shared\js\fsAtomic.mjs',
        'shared\js\classicUiBundle.mjs',
        'shared\ui\twoClickArm.js',
        'shared\ui\sidecarClient.js',
        'shared\ui\themeSync.js',
        'shared\ui\themeTokens.css'
    )
    $bundleFiles = $baseBundleFiles + $sidecarBundleFiles
    $mirrorDirs += 'sidecars\scanner\ui'
    $requiredLayout += $sidecarBundleFiles + @(
        'sidecars\scanner\ui\api.js',
        'sidecars\scanner\ui\deviceRules.js',
        'sidecars\scanner\ui\sort.js',
        'sidecars\scanner\ui\render.js',
        'sidecars\scanner\ui\armControls.js'
    )
}
else {
    $bundleFiles = $baseBundleFiles
    $pruneDirs = @('assets', 'docs', 'sidecars\scanner', 'skills')
    $destSharedDir = Join-Path $regDir 'shared'
    if (Test-Path -LiteralPath $destSharedDir) {
        Remove-DirectoryReparseSafe -Path $destSharedDir
    }
}

[void](Sync-PluginBundleFiles `
    -SourceRoot $srcRoot `
    -DestRoot $regDir `
    -BundleFiles $bundleFiles `
    -OptionalFiles $optionalFiles `
    -MirrorDirs $mirrorDirs `
    -PruneDirs $pruneDirs `
    -PreserveDestRelPaths $preservePaths)

Write-RegisteredSidecarManifest `
    -SourcePath $sidecarSrcPath `
    -DestPath (Join-Path $regDir 'sidecars\scanner\sidecar.json') `
    -CommandArgs $sidecarArgs `
    -SyncTimestampEnvVar 'ZWAPPS_SCANNER_SYNCED_AT'

[void](Test-PluginRegisteredLayout `
    -PluginRoot $regDir `
    -RequiredRelPaths $requiredLayout `
    -ForbiddenRelPaths @('assets\panel-dark.png', 'assets\panel-light.png', 'shared\.git', 'shared\test', 'shared\tests') `
    -ThrowOnFailure)

Write-Host "Registered plugin 'esp-zw-app-scanner' -> $targetDesc" -ForegroundColor Green
