#Requires -Version 5.1
<#
.SYNOPSIS
    Tests Register-Plugin.ps1 and standalone release zip registration in isolated temp directories.
#>
[CmdletBinding(PositionalBinding = $false)]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$registerScript = Join-Path $repoRoot 'Register-Plugin.ps1'
$buildReleaseScript = Join-Path $repoRoot 'shared\ps\Build-PluginRelease.ps1'
. (Join-Path $repoRoot 'shared\ps\SafeDelete.ps1')
. (Join-Path $repoRoot 'shared\ps\Mirror-PluginFiles.ps1')
. (Join-Path $repoRoot 'shared\test\TestCliResolvers.ps1')
. (Join-Path $repoRoot 'shared\test\TestOrder.ps1')

Add-Type -AssemblyName System.IO.Compression.FileSystem

$script:Passed = 0
$script:Failed = 0
$script:RegisteredCases = New-Object System.Collections.Generic.List[object]

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) {
        throw "Assertion failed: $Message"
    }
}

function Assert-Equal {
    param($Actual, $Expected, [string]$Message)
    if ($Actual -ne $Expected) {
        throw "Assertion failed ($Message): expected '$Expected', got '$Actual'."
    }
}

function Register-TestCase {
    param([string]$Name, [scriptblock]$Body)
    $script:RegisteredCases.Add([pscustomobject]@{
        Name = $Name
        Body = $Body
    })
}

function Invoke-TestCase {
    param([string]$Name, [scriptblock]$Body)
    try {
        & $Body
        $script:Passed++
        Write-Host ("  [PASS] {0}" -f $Name) -ForegroundColor Green
    }
    catch {
        $script:Failed++
        Write-Host ("  [FAIL] {0}: {1}" -f $Name, $_.Exception.Message) -ForegroundColor Red
    }
}

$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('zw_reg_test_' + [Guid]::NewGuid().ToString('N'))
[void][System.IO.Directory]::CreateDirectory($tempRoot)

try {
    $utf8Strict = New-Object System.Text.UTF8Encoding($false, $true)
    $pluginJson = ([System.IO.File]::ReadAllText((Join-Path $repoRoot 'plugin.json'), $utf8Strict)) | ConvertFrom-Json
    $expectedTag = "v$($pluginJson.version)"

    Register-TestCase 'Register-Plugin: self-contained install copies shared/, LICENSE, ui/*.js & excludes screenshots' {
        $dest = Join-Path $tempRoot 'reg_self'
        & $registerScript -PluginRoot $dest

        $valid = Test-PluginRegisteredLayout `
            -PluginRoot $dest `
            -RequiredRelPaths @(
                'plugin.json',
                'LICENSE',
                'README.md',
                'CHANGELOG.md',
                'docs\ARCHITECTURE.md',
                'docs\SECURITY.md',
                'assets\logo.svg',
                'skills\zw-appliance-scanner\SKILL.md',
                'sidecars\scanner\sidecar.json',
                'sidecars\scanner\package.json',
                'sidecars\scanner\main.mjs',
                'sidecars\scanner\stateStore.mjs',
                'sidecars\scanner\uiApi.mjs',
                'sidecars\scanner\scanner.mjs',
                'sidecars\scanner\index.html',
                'sidecars\scanner\styles.css',
                'sidecars\scanner\app.js',
                'sidecars\scanner\ui\api.js',
                'sidecars\scanner\ui\deviceRules.js',
                'sidecars\scanner\ui\sort.js',
                'sidecars\scanner\ui\render.js',
                'sidecars\scanner\ui\armControls.js',
                'shared\js\sidecarBootstrap.mjs',
                'shared\js\dataDir.mjs',
                'shared\js\fsAtomic.mjs',
                'shared\js\classicUiBundle.mjs',
                'shared\ui\twoClickArm.js',
                'shared\ui\sidecarClient.js',
                'shared\ui\themeSync.js'
            ) `
            -ForbiddenRelPaths @(
                'assets\panel-dark.png',
                'assets\panel-light.png',
                'shared\.git',
                'shared\test',
                'shared\tests'
            ) `
            -ThrowOnFailure
        Assert-True $valid 'Layout valid'

        $pkgCfg = ([System.IO.File]::ReadAllText((Join-Path $dest 'sidecars\scanner\package.json'), $utf8Strict)) | ConvertFrom-Json
        Assert-True ([bool]$pkgCfg.private) 'Registered sidecar package.json has private: true'

        $sidecarCfg = ([System.IO.File]::ReadAllText((Join-Path $dest 'sidecars\scanner\sidecar.json'), $utf8Strict)) | ConvertFrom-Json
        Assert-Equal $sidecarCfg.args[0] 'main.mjs' 'Self-contained args[0] is main.mjs'
        Assert-True ($null -ne $sidecarCfg.PSObject.Properties['env']) 'Registered sidecar.json defines env'
        Assert-True (-not [string]::IsNullOrWhiteSpace($sidecarCfg.env.ZWAPPS_SCANNER_SYNCED_AT)) 'Synced timestamp stamped'
    }

    Register-TestCase 'Register-Plugin: resolves relative -PluginRoot against PowerShell provider location' {
        $cwdRoot = Join-Path $tempRoot 'rel_cwd'
        [void][System.IO.Directory]::CreateDirectory($cwdRoot)
        Push-Location -LiteralPath $cwdRoot
        try {
            & $registerScript -PluginRoot '.\rel_plugin_dir'
        }
        finally {
            Pop-Location
        }
        $expectedDest = Join-Path $cwdRoot 'rel_plugin_dir'
        Assert-True ([System.IO.File]::Exists((Join-Path $expectedDest 'plugin.json'))) 'Relative -PluginRoot resolved against PowerShell CWD'
        Assert-True ([System.IO.File]::Exists((Join-Path $expectedDest 'sidecars\scanner\stateStore.mjs'))) 'Relative -PluginRoot copied stateStore.mjs'
    }

    Register-TestCase 'Register-Plugin: -PluginDir alias prunes stale files, screenshots & __pycache__ while preserving logs' {
        $dest = Join-Path $tempRoot 'reg_prune'
        & $registerScript -PluginRoot $dest

        $staleJs = Join-Path $dest 'sidecars\scanner\obsolete.js'
        $stalePng = Join-Path $dest 'assets\panel-dark.png'
        $stalePyDir = Join-Path $dest 'sidecars\scanner\__pycache__'
        $keepLog = Join-Path $dest 'sidecars\scanner\sidecar.log'

        [System.IO.File]::WriteAllText($staleJs, 'stale')
        [System.IO.File]::WriteAllText($stalePng, 'png')
        [void][System.IO.Directory]::CreateDirectory($stalePyDir)
        [System.IO.File]::WriteAllText((Join-Path $stalePyDir 'x.pyc'), 'pyc')
        [System.IO.File]::WriteAllText($keepLog, 'keep-log')

        & $registerScript -PluginDir $dest

        Assert-True (-not (Test-Path -LiteralPath $staleJs)) 'Stale js pruned'
        Assert-True (-not (Test-Path -LiteralPath $stalePng)) 'Stale screenshot pruned'
        Assert-True (-not (Test-Path -LiteralPath $stalePyDir)) 'Stale __pycache__ pruned'
        Assert-True ([System.IO.File]::Exists($keepLog)) 'Log file preserved'
    }

    Register-TestCase 'Register-Plugin: -LinkSource links main.mjs and prunes copied sidecar files' {
        $dest = Join-Path $tempRoot 'reg_link'
        & $registerScript -PluginRoot $dest
        Assert-True ([System.IO.File]::Exists((Join-Path $dest 'sidecars\scanner\main.mjs'))) 'Initial self-contained main.mjs exists before linking'
        Assert-True ([System.IO.File]::Exists((Join-Path $dest 'shared\js\sidecarBootstrap.mjs'))) 'Initial shared/ exists before linking'

        & $registerScript -PluginRoot $dest -LinkSource

        $sidecarCfg = ([System.IO.File]::ReadAllText((Join-Path $dest 'sidecars\scanner\sidecar.json'), $utf8Strict)) | ConvertFrom-Json
        $expectedArg = ($repoRoot.TrimEnd('\', '/') -replace '\\', '/') + '/sidecars/scanner/main.mjs'
        Assert-Equal $sidecarCfg.args[0] $expectedArg 'Linked args[0] points to source main.mjs'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $dest 'sidecars\scanner\main.mjs'))) 'Self-contained main.mjs pruned when linked'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $dest 'shared\js\sidecarBootstrap.mjs'))) 'Copied shared/ pruned when linked'
    }

    Register-TestCase 'Release Zip: Build-PluginRelease + unpack without git + isolated Register-Plugin + import check' {
        $zipWork = Join-Path $tempRoot 'reg_zip'
        $distDir = Join-Path $zipWork 'dist'
        $releaseRes = & $buildReleaseScript -RepoRoot $repoRoot -TagName $expectedTag -OutputDir $distDir
        $zipPath = $releaseRes.ZipPath
        $sumsPath = $releaseRes.Sha256Sums

        Assert-True ([System.IO.File]::Exists($zipPath)) 'Release zip created'
        Assert-True ([System.IO.File]::Exists($sumsPath)) 'SHA256SUMS.txt created'

        $sumsText = [System.IO.File]::ReadAllText($sumsPath, $utf8Strict).Trim()
        $zipName = [System.IO.Path]::GetFileName($zipPath)
        $actualHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
        Assert-Equal $sumsText "$actualHash  $zipName" 'SHA256SUMS.txt matches release zip digest'

        $unpackedDir = Join-Path $zipWork 'unpacked_zip'
        [System.IO.Compression.ZipFile]::ExtractToDirectory($zipPath, $unpackedDir)

        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir '.git'))) 'No .git in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'shared\.git'))) 'No shared/.git in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'shared\test'))) 'No shared/test in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'shared\py'))) 'No shared/py in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'shared\ps\TestRamScratch.ps1'))) 'No shared/ps/TestRamScratch.ps1 in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'TODO.md'))) 'No TODO.md in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'tests'))) 'No tests/ in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'assets\panel-dark.png'))) 'No dev dark screenshot in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'assets\panel-light.png'))) 'No dev light screenshot in release zip'

        $installedFromZip = Join-Path $zipWork 'installed_from_zip'
        & (Join-Path $unpackedDir 'Register-Plugin.ps1') -PluginRoot $installedFromZip

        $valid = Test-PluginRegisteredLayout `
            -PluginRoot $installedFromZip `
            -RequiredRelPaths @(
                'plugin.json',
                'LICENSE',
                'assets\logo.svg',
                'skills\zw-appliance-scanner\SKILL.md',
                'sidecars\scanner\sidecar.json',
                'sidecars\scanner\main.mjs',
                'sidecars\scanner\stateStore.mjs',
                'sidecars\scanner\uiApi.mjs',
                'sidecars\scanner\scanner.mjs',
                'sidecars\scanner\app.js',
                'sidecars\scanner\ui\deviceRules.js',
                'sidecars\scanner\ui\armControls.js',
                'shared\js\sidecarBootstrap.mjs',
                'shared\js\dataDir.mjs',
                'shared\js\fsAtomic.mjs',
                'shared\js\classicUiBundle.mjs',
                'shared\ui\twoClickArm.js',
                'shared\ui\sidecarClient.js',
                'shared\ui\themeSync.js'
            ) `
            -ForbiddenRelPaths @(
                'assets\panel-dark.png',
                'assets\panel-light.png',
                'shared\test',
                'shared\tests'
            ) `
            -ThrowOnFailure
        Assert-True $valid 'Installed layout from unpacked zip is valid'

        # Confirm the standalone installed sidecar module imports cleanly with zero repo references
        $nodeExe = Resolve-AgyNodeCommand -AllowSystemNodeFallback
        $installedMainUri = ([System.Uri](Join-Path $installedFromZip 'sidecars\scanner\main.mjs')).AbsoluteUri
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $global:LASTEXITCODE = 0
            $nodeOut = & $nodeExe --input-type=module -e "const m = await import('$installedMainUri'); if (typeof m.startSidecar !== 'function') process.exit(2);" 2>&1
            $nodeEc = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
        }
        finally {
            $ErrorActionPreference = $prevEap
        }
        Assert-Equal $nodeEc 0 ("Standalone installed main.mjs imports cleanly via Node: " + ($nodeOut -join ' '))
    }

    Invoke-OrderedTestCases -Cases @($script:RegisteredCases.ToArray()) -Salt 'Test-Registration' -InvokeCase {
        param($caseItem)
        Invoke-TestCase -Name $caseItem.Name -Body $caseItem.Body
    }
}
finally {
    if (Test-Path -LiteralPath $tempRoot) {
        Remove-DirectoryReparseSafe -Path $tempRoot
    }
}

Write-Host ''
Write-Host ("Test-Registration.ps1: {0} passed, {1} failed." -f $script:Passed, $script:Failed) -ForegroundColor $(if ($script:Failed -eq 0) { 'Green' } else { 'Red' })
if ($script:Failed -gt 0) {
    exit 1
}
