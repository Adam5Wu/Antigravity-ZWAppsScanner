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
$docsCheckScript = Join-Path $repoRoot 'shared\test\Invoke-RepoEncodingAndDocsCheck.ps1'
. (Join-Path $repoRoot 'shared\ps\SafeDelete.ps1')
. (Join-Path $repoRoot 'shared\ps\Mirror-PluginFiles.ps1')
. (Join-Path $repoRoot 'shared\test\TestCliResolvers.ps1')
. (Join-Path $repoRoot 'shared\test\TestAssertions.ps1')

Add-Type -AssemblyName System.IO.Compression.FileSystem

Initialize-TestSuiteState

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
                'shared\ui\themeSync.js',
                'shared\ui\themeTokens.css'
            ) `
            -ForbiddenRelPaths @(
                'assets\panel-dark.png',
                'assets\panel-light.png',
                'scripts',
                'SLoC.md',
                'sloc.config.json',
                'shared\.git',
                'shared\test',
                'shared\tests'
            ) `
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
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'SLoC.md'))) 'No SLoC.md in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'sloc.config.json'))) 'No sloc.config.json in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'tests'))) 'No tests/ in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'scripts'))) 'No scripts/ in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'assets\panel-dark.png'))) 'No dev dark screenshot in release zip'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $unpackedDir 'assets\panel-light.png'))) 'No dev light screenshot in release zip'
        Assert-True ([System.IO.File]::Exists((Join-Path $unpackedDir 'shared\ui\themeTokens.css'))) 'shared/ui/themeTokens.css included in release zip'

        $global:LASTEXITCODE = 0
        & $docsCheckScript -RepoRoot $unpackedDir -CheckRelativeLinksOnly -Quiet
        Assert-Equal ([int]$LASTEXITCODE) 0 'Unpacked release zip relative Markdown links are valid'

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
                'shared\ui\themeSync.js',
                'shared\ui\themeTokens.css'
            ) `
            -ForbiddenRelPaths @(
                'assets\panel-dark.png',
                'assets\panel-light.png',
                'scripts',
                'SLoC.md',
                'sloc.config.json',
                'shared\test',
                'shared\tests'
            ) `
            -ThrowOnFailure
        Assert-True $valid 'Installed layout from unpacked zip is valid'
        Assert-True (-not (Test-Path -LiteralPath (Join-Path $installedFromZip 'scripts'))) 'No scripts/ in zip-installed plugin'

        $global:LASTEXITCODE = 0
        & $docsCheckScript -RepoRoot $installedFromZip -CheckRelativeLinksOnly -Quiet
        Assert-Equal ([int]$LASTEXITCODE) 0 'Zip-installed bundle relative Markdown links are valid'

        # Confirm standalone installed main.mjs imports cleanly and classic-UI bundle compiles with source parity
        $nodeExe = Resolve-AgyNodeCommand -AllowSystemNodeFallback
        $launch = Resolve-NodeLaunchSpec -NodePath $nodeExe
        $smokeScript = @'
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';

const installedRoot = process.env.ZW_SMOKE_INSTALLED_ROOT;
const sourceRoot = process.env.ZW_SMOKE_SOURCE_ROOT;
const mainPath = path.join(installedRoot, 'sidecars', 'scanner', 'main.mjs');
const m = await import(pathToFileURL(mainPath).href);
if (typeof m.startSidecar !== 'function') {
  console.error('Missing startSidecar export from unpacked main.mjs');
  process.exit(2);
}

const installedBundleMod = await import(pathToFileURL(path.join(installedRoot, 'shared', 'js', 'classicUiBundle.mjs')).href);
const sourceBundleMod = await import(pathToFileURL(path.join(sourceRoot, 'shared', 'js', 'classicUiBundle.mjs')).href);

const installedScannerDir = path.join(installedRoot, 'sidecars', 'scanner');
const installedSharedUiDir = path.join(installedRoot, 'shared', 'ui');
const installedBundle = installedBundleMod.buildClassicUiBundle({
  entryPath: path.join(installedScannerDir, 'app.js'),
  allowedRoots: [installedScannerDir, installedSharedUiDir],
});
if (!installedBundle || typeof installedBundle.code !== 'string' || installedBundle.code.length === 0) {
  console.error('Installed classic-UI bundle produced empty code');
  process.exit(3);
}
new vm.Script(installedBundle.code, { filename: path.join(installedScannerDir, 'app.js') });

const sourceScannerDir = path.join(sourceRoot, 'sidecars', 'scanner');
const sourceSharedUiDir = path.join(sourceRoot, 'shared', 'ui');
const sourceBundle = sourceBundleMod.buildClassicUiBundle({
  entryPath: path.join(sourceScannerDir, 'app.js'),
  allowedRoots: [sourceScannerDir, sourceSharedUiDir],
});
if (installedBundle.hash !== sourceBundle.hash || installedBundle.code !== sourceBundle.code) {
  console.error(`Classic-UI bundle parity mismatch: installed=${installedBundle.hash} source=${sourceBundle.hash}`);
  process.exit(4);
}
'@
        $smokeScriptPath = Join-Path $zipWork 'smoke_check.mjs'
        [System.IO.File]::WriteAllText($smokeScriptPath, $smokeScript, $utf8Strict)

        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.UseShellExecute = $false
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true
        if ($launch.UseCmd) {
            $psi.FileName = 'cmd.exe'
            $psi.Arguments = '/d /c "' + (Join-NativeCommandArgs -Arguments @($launch.CmdPath, $smokeScriptPath)) + '"'
        }
        else {
            $psi.FileName = $launch.FilePath
            $psi.Arguments = Join-NativeCommandArgs -Arguments @($smokeScriptPath)
        }
        foreach ($lk in $launch.Env.Keys) {
            $psi.EnvironmentVariables[$lk] = [string]$launch.Env[$lk]
        }
        $psi.EnvironmentVariables['ZW_SMOKE_INSTALLED_ROOT'] = $installedFromZip
        $psi.EnvironmentVariables['ZW_SMOKE_SOURCE_ROOT'] = $repoRoot

        $proc = [System.Diagnostics.Process]::Start($psi)
        $stdout = $proc.StandardOutput.ReadToEnd()
        $stderr = $proc.StandardError.ReadToEnd()
        $proc.WaitForExit()
        $nodeEc = $proc.ExitCode
        $nodeOut = (@($stdout, $stderr) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) -join "`n"
        Assert-Equal $nodeEc 0 ("Standalone installed main.mjs and classic-UI bundle parity failed: " + $nodeOut)
    }

    Invoke-RegisteredTestCases -Salt 'Test-Registration'
}
finally {
    if (Test-Path -LiteralPath $tempRoot) {
        Remove-DirectoryReparseSafe -Path $tempRoot
    }
}

Complete-TestSuite -SuiteName 'Test-Registration.ps1'
