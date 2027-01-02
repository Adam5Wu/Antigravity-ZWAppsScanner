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
$docsCheckScript = Join-Path $repoRoot 'shared\test\Invoke-RepoEncodingAndDocsCheck.ps1'
. (Join-Path $repoRoot 'shared\ps\SafeDelete.ps1')
. (Join-Path $repoRoot 'shared\ps\Mirror-PluginFiles.ps1')
. (Join-Path $repoRoot 'shared\test\ReleaseSmokeCheck.ps1')
. (Join-Path $repoRoot 'shared\test\TestAssertions.ps1')

Initialize-TestSuiteState

$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('zw_reg_test_' + [Guid]::NewGuid().ToString('N'))
[void][System.IO.Directory]::CreateDirectory($tempRoot)

$basePluginFiles = @(
    'plugin.json',
    'LICENSE',
    'assets\logo.svg',
    'assets\panel-dark.png',
    'assets\panel-light.png',
    'skills\zw-appliance-scanner\SKILL.md',
    'sidecars\scanner\sidecar.json'
)
$docBundleFiles = @(
    'README.md',
    'CHANGELOG.md',
    'docs\ARCHITECTURE.md',
    'docs\SECURITY.md'
)
$scannerBundleFiles = @(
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
    'sidecars\scanner\ui\render.js'
)
$sharedRuntimeRelPaths = @(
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
$commonForbiddenRelPaths = @(
    'scripts',
    'SLoC.md',
    'sloc.config.json',
    'DEVELOPMENT.md',
    'TODO.md',
    'shared\.git',
    'shared\test',
    'shared\tests',
    'sidecars\scanner\ui\api.js',
    'sidecars\scanner\ui\armControls.js'
)
$selfContainedRequiredPaths = $basePluginFiles + $docBundleFiles + $scannerBundleFiles + $sharedRuntimeRelPaths
$zipInstalledRequiredPaths = $basePluginFiles + $scannerBundleFiles + $sharedRuntimeRelPaths

try {
    $utf8Strict = New-Object System.Text.UTF8Encoding($false, $true)
    $pluginJson = ([System.IO.File]::ReadAllText((Join-Path $repoRoot 'plugin.json'), $utf8Strict)) | ConvertFrom-Json
    $expectedTag = "v$($pluginJson.version)"

    Register-TestCase 'Register-Plugin: self-contained install copies shared/, LICENSE, ui/*.js, screenshots & excludes dev files' {
        $dest = Join-Path $tempRoot 'reg_self'
        & $registerScript -PluginRoot $dest

        $valid = Test-PluginRegisteredLayout `
            -PluginRoot $dest `
            -RequiredRelPaths $selfContainedRequiredPaths `
            -ForbiddenRelPaths $commonForbiddenRelPaths `
            -ThrowOnFailure
        Assert-True $valid 'Layout valid'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $dest 'scripts'))) 'No scripts/ in self-contained install'

        $global:LASTEXITCODE = 0
        & $docsCheckScript -RepoRoot $dest -CheckRelativeLinksOnly -Quiet
        Assert-Equal ([int]$LASTEXITCODE) 0 'Self-contained install relative Markdown links are valid'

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

    Register-TestCase 'Register-Plugin: -PluginRoot re-sync prunes stale files & __pycache__ while preserving shipped PNGs and logs' {
        $dest = Join-Path $tempRoot 'reg_prune'
        & $registerScript -PluginRoot $dest

        $staleJs = Join-Path $dest 'sidecars\scanner\obsolete.js'
        $stalePng = Join-Path $dest 'assets\stale-unused.png'
        $shippedPng = Join-Path $dest 'assets\panel-dark.png'
        $stalePyDir = Join-Path $dest 'sidecars\scanner\__pycache__'
        $keepLog = Join-Path $dest 'sidecars\scanner\sidecar.log'

        [System.IO.File]::WriteAllText($staleJs, 'stale')
        [System.IO.File]::WriteAllText($stalePng, 'png')
        [void][System.IO.Directory]::CreateDirectory($stalePyDir)
        [System.IO.File]::WriteAllText((Join-Path $stalePyDir 'x.pyc'), 'pyc')
        [System.IO.File]::WriteAllText($keepLog, 'keep-log')

        & $registerScript -PluginRoot $dest

        Assert-True (-not (Test-Path -LiteralPath $staleJs)) 'Stale js pruned'
        Assert-True (-not (Test-Path -LiteralPath $stalePng)) 'Stale unused png pruned'
        Assert-True ([System.IO.File]::Exists($shippedPng)) 'Shipped panel-dark.png preserved'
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

    Register-TestCase 'Register-Plugin: Assert-SafePluginRoot refuses non-empty foreign dir without -Force and accepts -Force' {
        $dest = Join-Path $tempRoot 'reg_foreign'
        [void][System.IO.Directory]::CreateDirectory($dest)
        $foreignMarker = Join-Path $dest 'foreign-marker.txt'
        $foreignManifest = Join-Path $dest 'plugin.json'
        $foreignAsset = Join-Path $dest 'assets\foreign-asset.txt'
        [void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $foreignAsset))
        [System.IO.File]::WriteAllText($foreignMarker, 'keep-foreign', $utf8Strict)
        [System.IO.File]::WriteAllText($foreignAsset, 'stale-foreign-asset', $utf8Strict)
        [System.IO.File]::WriteAllText($foreignManifest, '{"name":"some-other-plugin","version":"1.0.0"}', $utf8Strict)

        Assert-Throws -Body {
            Assert-SafePluginRoot -PluginRoot $dest -ExpectedPluginId 'esp-zw-app-scanner'
        } -ExpectedPattern 'Refusing to modify|Pass -Force' -Message 'Assert-SafePluginRoot refuses non-empty foreign dir without -Force'

        Assert-Throws -Body {
            & $registerScript -PluginRoot $dest
        } -ExpectedPattern 'Refusing to modify|Pass -Force' -Message 'Register-Plugin refuses non-empty foreign dir without -Force'

        Assert-True ([System.IO.File]::Exists($foreignMarker)) 'Foreign marker preserved after refusal'
        Assert-True ([System.IO.File]::Exists($foreignAsset)) 'Foreign asset preserved after refusal'

        Assert-SafePluginRoot -PluginRoot $dest -ExpectedPluginId 'esp-zw-app-scanner' -AllowForce
        & $registerScript -PluginRoot $dest -Force

        $installedManifest = ([System.IO.File]::ReadAllText((Join-Path $dest 'plugin.json'), $utf8Strict)) | ConvertFrom-Json
        Assert-Equal $installedManifest.name 'esp-zw-app-scanner' 'Plugin manifest updated when -Force supplied'
        Assert-True (-not (Test-Path -LiteralPath $foreignAsset)) 'Stale foreign asset pruned under -Force'
        Assert-True ([System.IO.File]::Exists((Join-Path $dest 'sidecars\scanner\main.mjs'))) 'Self-contained main.mjs installed under -Force'
    }

    Register-TestCase 'Release Zip: Build-PluginRelease + unpack without git + isolated Register-Plugin + import check' {
        $zipWork = Join-Path $tempRoot 'reg_zip'
        $smokeRes = Invoke-PluginReleaseSmokeCheck `
            -RepoRoot $repoRoot `
            -TagName $expectedTag `
            -WorkDir $zipWork `
            -SidecarRelDir 'sidecars\scanner' `
            -SidecarExportName 'startSidecar' `
            -RequiredUnpackedRelPaths @(
                'shared\ui\themeTokens.css',
                'shared\ui\toast.js',
                'shared\ui\components.css'
            ) `
            -ForbiddenUnpackedRelPaths @(
                'shared\py',
                'shared\ps\TestRamScratch.ps1',
                'sidecars\scanner\ui\api.js',
                'sidecars\scanner\ui\armControls.js'
            ) `
            -RequiredInstalledRelPaths $zipInstalledRequiredPaths `
            -ForbiddenInstalledRelPaths $commonForbiddenRelPaths `
            -VerifySourceBundleParity

        Assert-True ([System.IO.File]::Exists($smokeRes.ZipPath)) 'Release zip created'
        Assert-True ([System.IO.File]::Exists($smokeRes.Sha256SumsPath)) 'SHA256SUMS.txt created'
    }

    Invoke-RegisteredTestCases -Salt 'Test-Registration'
}
finally {
    if (Test-Path -LiteralPath $tempRoot) {
        Remove-DirectoryReparseSafe -Path $tempRoot
    }
}

Complete-TestSuite -SuiteName 'Test-Registration.ps1'
