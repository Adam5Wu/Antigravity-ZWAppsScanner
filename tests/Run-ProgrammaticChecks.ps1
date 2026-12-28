#Requires -Version 5.1
<#
.SYNOPSIS
    Runs all programmatic verification suites for Antigravity-ZWAppsScanner.
#>
[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Mandatory = $false)]
    [string[]]$Only = @(),

    [Parameter(Mandatory = $false)]
    [Alias('Serial')]
    [switch]$Sequential,

    [Parameter(Mandatory = $false)]
    [string]$JsonReport = '',

    [Parameter(Mandatory = $false)]
    [switch]$QuietPass,

    [Parameter(Mandatory = $false)]
    [switch]$CiOnly,

    [Parameter(Mandatory = $false)]
    [ValidateSet('shuffle', 'reverse', 'canonical')]
    [string]$Order = 'shuffle',

    [Parameter(Mandatory = $false)]
    [Nullable[int]]$OrderSeed = $null,

    [Parameter(Mandatory = $false)]
    [switch]$NoRamTemp,

    [Parameter(Mandatory = $false)]
    [int]$MaxWorkers = 0
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$runnerCorePath = Join-Path $repoRoot 'shared\test\TestRunnerCore.ps1'
if (-not [System.IO.File]::Exists($runnerCorePath)) {
    throw "Missing shared TestRunnerCore.ps1 at '$runnerCorePath'. Run git submodule update --init --recursive."
}
. $runnerCorePath

$psExe = Join-Path $PSHOME 'powershell.exe'
$lintScript = Join-Path $repoRoot 'shared\test\Invoke-PluginLint.ps1'

$suites = @(
    [pscustomobject]@{
        Name            = 'BrowserUi'
        Kind            = 'mjs'
        Path            = Join-Path $PSScriptRoot 'Test-BrowserUi.mjs'
        RequiresBrowser = $true
        UseSidecarLoader = $true
        Weight          = 50
        CiSafe          = $true
    },
    [pscustomobject]@{
        Name   = 'Registration'
        Kind   = 'ps1'
        Path   = Join-Path $PSScriptRoot 'Test-Registration.ps1'
        Weight = 40
        CiSafe = $true
    },
    [pscustomobject]@{
        Name                = 'SidecarApi'
        Kind                = 'mjs'
        Path                = Join-Path $PSScriptRoot 'Test-SidecarApi.mjs'
        UseSidecarLoader    = $true
        ExposeHostLoaderEnv = $true
        Weight              = 30
        CiSafe              = $true
    },
    [pscustomobject]@{
        Name   = 'ScannerUnit'
        Kind   = 'mjs'
        Path   = Join-Path $PSScriptRoot 'Test-ScannerUnit.mjs'
        Weight = 20
        CiSafe = $true
    },
    [pscustomobject]@{
        Name   = 'RunnerContract'
        Kind   = 'ps1'
        Path   = Join-Path $PSScriptRoot 'Test-RunnerContract.ps1'
        Weight = 15
        CiSafe = $true
    },
    [pscustomobject]@{
        Name   = 'EncodingAndSyntax'
        Kind   = 'ps1'
        Path   = Join-Path $PSScriptRoot 'Test-EncodingAndSyntax.ps1'
        Weight = 10
        CiSafe = $true
    },
    [pscustomobject]@{
        Name       = 'Lint'
        Kind       = 'custom'
        FilePath   = $psExe
        Arguments  = @(
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $lintScript,
            '-RepoRoot', $repoRoot,
            '-EslintTargets', '.',
            '-AllowMissingTools'
        )
        SerialOnly = $true
        Weight     = 10
        CiSafe     = $true
    }
)

$aliasMap = @{
    'Encoding' = @('EncodingAndSyntax')
    'Docs'     = @('EncodingAndSyntax')
    'Register' = @('Registration')
    'Unit'     = @('ScannerUnit')
    'Api'      = @('SidecarApi')
    'Browser'  = @('BrowserUi')
    'Ui'       = @('BrowserUi')
    'Runner'   = @('RunnerContract')
}

$savedProbedEnv = @{
    AGY_NODE_PATH            = [System.Environment]::GetEnvironmentVariable('AGY_NODE_PATH', 'Process')
    SIDECAR_SDK_LOADER       = [System.Environment]::GetEnvironmentVariable('SIDECAR_SDK_LOADER', 'Process')
    ANTIGRAVITY_TEST_BROWSER = [System.Environment]::GetEnvironmentVariable('ANTIGRAVITY_TEST_BROWSER', 'Process')
}

$onBeforeRun = {
    param($ctx)

    $selectedNames = @($ctx.Selected | ForEach-Object { [string]$_.Name })
    $needsNode = $false
    $needsSdkLoader = $false
    $needsBrowser = $false
    foreach ($n in $selectedNames) {
        if ($n -in @('BrowserUi', 'SidecarApi', 'ScannerUnit', 'Registration', 'EncodingAndSyntax')) {
            $needsNode = $true
        }
        if ($n -in @('BrowserUi', 'SidecarApi')) {
            $needsSdkLoader = $true
        }
        if ($n -eq 'BrowserUi') {
            $needsBrowser = $true
        }
    }

    if ($needsNode -and [string]::IsNullOrWhiteSpace($env:AGY_NODE_PATH)) {
        $probedNode = Resolve-AgyNodeCommand -AllowSystemNodeFallback -Optional
        if (-not [string]::IsNullOrWhiteSpace($probedNode)) {
            $env:AGY_NODE_PATH = $probedNode
        }
    }
    if ((-not $ctx.CiOnly) -and $needsSdkLoader -and [string]::IsNullOrWhiteSpace($env:SIDECAR_SDK_LOADER)) {
        $probedLoaderUri = Resolve-SidecarSdkLoaderUri -Optional
        if (-not [string]::IsNullOrWhiteSpace($probedLoaderUri)) {
            try {
                $env:SIDECAR_SDK_LOADER = ([System.Uri]$probedLoaderUri).LocalPath
            }
            catch {}
        }
    }
    if ($needsBrowser -and [string]::IsNullOrWhiteSpace($env:ANTIGRAVITY_TEST_BROWSER)) {
        $probedBrowser = Resolve-ChromiumCommand -Optional
        if (-not [string]::IsNullOrWhiteSpace($probedBrowser)) {
            $env:ANTIGRAVITY_TEST_BROWSER = $probedBrowser
        }
    }
}

try {
    $runOut = Invoke-AgyTestSuiteMatrix `
        -Suites $suites `
        -ProjectName 'Antigravity-ZWAppsScanner' `
        -RepoRoot $repoRoot `
        -Only $Only `
        -AliasMap $aliasMap `
        -Sequential:$Sequential `
        -Order $Order `
        -OrderExplicit:($PSBoundParameters.ContainsKey('Order')) `
        -OrderSeed $OrderSeed `
        -SeedExplicit:($PSBoundParameters.ContainsKey('OrderSeed')) `
        -NoRamTemp:$NoRamTemp `
        -JsonReport $JsonReport `
        -QuietPass:$QuietPass `
        -CiOnly:$CiOnly `
        -MaxWorkers $MaxWorkers `
        -OrderSalt 'Run-ProgrammaticChecks' `
        -SuiteBudgetSeconds 60.0 `
        -TotalBudgetSeconds 180.0 `
        -MinParallelUtilization 0.85 `
        -OnBeforeRun $onBeforeRun
}
finally {
    foreach ($ek in $savedProbedEnv.Keys) {
        [System.Environment]::SetEnvironmentVariable($ek, $savedProbedEnv[$ek], 'Process')
    }
}

if ($runOut.Summary.TotalFailed -gt 0) {
    exit 1
}
exit 0
