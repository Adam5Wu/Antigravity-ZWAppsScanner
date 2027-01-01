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
    [switch]$AlwaysClean,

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
        Name     = 'Registration'
        Kind     = 'ps1'
        Path     = Join-Path $PSScriptRoot 'Test-Registration.ps1'
        UsesNode = $true
        Weight   = 40
        CiSafe   = $true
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
        Name      = 'EncodingAndSyntax'
        Kind      = 'ps1'
        Path      = Join-Path $repoRoot 'shared\test\Invoke-RepoEncodingAndDocsCheck.ps1'
        Arguments = @(
            '-RepoRoot', $repoRoot,
            '-ExpectedPluginId', 'esp-zw-app-scanner',
            '-RequirePluginManifest',
            '-RequireReadmeSkeleton'
        )
        UsesNode  = $true
        Weight    = 10
        CiSafe    = $true
    },
    [pscustomobject]@{
        Name             = 'ScreenshotCheck'
        Kind             = 'mjs'
        Path             = Join-Path $repoRoot 'scripts\screenshots\capture-screenshots.mjs'
        RequiresBrowser  = $true
        UseSidecarLoader = $true
        OmitNodeTestFlag = $true
        Arguments        = @('--check')
        Weight           = 25
        CiSafe           = $true
    }
)

$aliasMap = @{
    'Encoding'    = @('EncodingAndSyntax')
    'Docs'        = @('EncodingAndSyntax')
    'Register'    = @('Registration')
    'Unit'        = @('ScannerUnit')
    'Api'         = @('SidecarApi')
    'Browser'     = @('BrowserUi')
    'Ui'          = @('BrowserUi')
    'Screenshots' = @('ScreenshotCheck')
}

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
    -AlwaysClean:$AlwaysClean `
    -JsonReport $JsonReport `
    -QuietPass:$QuietPass `
    -CiOnly:$CiOnly `
    -MaxWorkers $MaxWorkers `
    -OrderSalt 'Run-ProgrammaticChecks' `
    -SuiteBudgetSeconds 60.0 `
    -TotalBudgetSeconds 180.0 `
    -MinParallelUtilization 0.85

if ($runOut.Summary.TotalFailed -gt 0) {
    exit 1
}
exit 0
