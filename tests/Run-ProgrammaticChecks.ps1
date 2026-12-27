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
    [switch]$NoRamTemp
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$envResolversPath = Join-Path $repoRoot 'shared\ps\TestEnvResolvers.ps1'
if (-not [System.IO.File]::Exists($envResolversPath)) {
    throw "Missing shared TestEnvResolvers.ps1 at '$envResolversPath'. Run git submodule update --init --recursive."
}
. $envResolversPath

$allSuites = @('EncodingAndSyntax', 'Registration', 'ScannerUnit', 'SidecarApi', 'BrowserUi', 'RunnerContract', 'Lint')
if (@($Only).Count -gt 0) {
    $normOnly = @($Only | ForEach-Object { $_.Split(',') } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    foreach ($o in $normOnly) {
        if ($allSuites -notcontains $o) {
            throw "Unknown suite '$o'. Valid suites: $($allSuites -join ', ')"
        }
    }
    $selectedSuites = @($normOnly)
}
else {
    $selectedSuites = @($allSuites)
}

function Invoke-CapturedProcess {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $false)][string[]]$Arguments = @(),
        [Parameter(Mandatory = $false)][hashtable]$ExtraEnv = @{}
    )

    $savedEnv = @{}
    foreach ($k in $ExtraEnv.Keys) {
        $savedEnv[$k] = [System.Environment]::GetEnvironmentVariable($k, 'Process')
        [System.Environment]::SetEnvironmentVariable($k, [string]$ExtraEnv[$k], 'Process')
    }

    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $global:LASTEXITCODE = 0
        $out = & $FilePath @Arguments 2>&1
        $ec = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
    }
    finally {
        $ErrorActionPreference = $prevEap
        foreach ($k in $savedEnv.Keys) {
            [System.Environment]::SetEnvironmentVariable($k, $savedEnv[$k], 'Process')
        }
    }

    $lines = New-Object System.Collections.Generic.List[string]
    foreach ($line in @($out)) {
        if ($null -ne $line) {
            $msg = if ($line -is [System.Management.Automation.ErrorRecord]) {
                $line.Exception.Message
            }
            else {
                $line.ToString()
            }
            $lines.Add($msg)
        }
    }

    return [pscustomobject]@{
        ExitCode = $ec
        Output   = @($lines.ToArray())
    }
}

function Invoke-SingleSuite {
    param([Parameter(Mandatory = $true)][string]$SuiteName)

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $status = 'PASS'
    $details = ''
    $outputLines = @()

    try {
        switch ($SuiteName) {
            'EncodingAndSyntax' {
                $scriptPath = Join-Path $PSScriptRoot 'Test-EncodingAndSyntax.ps1'
                $res = Invoke-CapturedProcess -FilePath 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath)
                $outputLines = $res.Output
                if ($res.ExitCode -ne 0) { throw "Test-EncodingAndSyntax.ps1 exited with code $($res.ExitCode)" }
                $details = 'Encoding, syntax, and docs hygiene passed'
            }
            'Registration' {
                $scriptPath = Join-Path $PSScriptRoot 'Test-Registration.ps1'
                $res = Invoke-CapturedProcess -FilePath 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath)
                $outputLines = $res.Output
                if ($res.ExitCode -ne 0) { throw "Test-Registration.ps1 exited with code $($res.ExitCode)" }
                $details = 'Isolated repo & zip registration passed'
            }
            'ScannerUnit' {
                $nodeExe = Resolve-AgyNodeCommand -AllowSystemNodeFallback
                $testFile = Join-Path $PSScriptRoot 'Test-ScannerUnit.mjs'
                $res = Invoke-CapturedProcess -FilePath $nodeExe -Arguments @('--test', $testFile)
                $outputLines = $res.Output
                if ($res.ExitCode -ne 0) { throw "Test-ScannerUnit.mjs exited with code $($res.ExitCode)" }
                $details = "Node ($nodeExe) unit suite passed"
            }
            'SidecarApi' {
                $nodeExe = Resolve-AgyNodeCommand -AllowSystemNodeFallback
                $testFile = Join-Path $PSScriptRoot 'Test-SidecarApi.mjs'
                $extraEnv = @{}
                if (-not $CiOnly) {
                    $loaderUri = Resolve-SidecarSdkLoaderUri -Optional
                    if ($loaderUri) {
                        $extraEnv['ZW_TEST_SIDECAR_SDK_LOADER'] = $loaderUri
                    }
                }
                else {
                    $extraEnv['ZW_TEST_CI_ONLY'] = '1'
                }
                $res = Invoke-CapturedProcess -FilePath $nodeExe -Arguments @('--test', $testFile) -ExtraEnv $extraEnv
                $outputLines = $res.Output
                if ($res.ExitCode -ne 0) { throw "Test-SidecarApi.mjs exited with code $($res.ExitCode)" }
                $details = "Node ($nodeExe) API suite passed"
            }
            'BrowserUi' {
                $browserExe = Resolve-ChromiumCommand -Optional
                if ([string]::IsNullOrWhiteSpace($browserExe)) {
                    if ($CiOnly -or $env:CI -eq 'true' -or $env:GITHUB_ACTIONS -eq 'true') {
                        throw 'No Chromium/Chrome/Edge executable found for BrowserUi in CI.'
                    }
                    $status = 'SKIP'
                    $details = 'SKIP: no local Chromium/Chrome/Edge executable found'
                    break
                }
                $nodeExe = Resolve-AgyNodeCommand -AllowSystemNodeFallback
                $loaderUri = Resolve-SidecarSdkLoaderOrMockUri -RepoRoot $repoRoot -ForceMock:$CiOnly
                $testFile = Join-Path $PSScriptRoot 'Test-BrowserUi.mjs'
                $extraEnv = @{
                    ANTIGRAVITY_TEST_BROWSER = $browserExe
                }
                if (-not [string]::IsNullOrWhiteSpace($env:AGY_BROWSER_ARTIFACT_DIR)) {
                    $extraEnv['AGY_BROWSER_ARTIFACT_DIR'] = $env:AGY_BROWSER_ARTIFACT_DIR
                }
                $res = Invoke-CapturedProcess -FilePath $nodeExe -Arguments @("--import=$loaderUri", '--test', $testFile) -ExtraEnv $extraEnv
                $outputLines = $res.Output
                if ($res.ExitCode -ne 0) { throw "Test-BrowserUi.mjs exited with code $($res.ExitCode)" }
                $details = "Chromium UI suite passed ($browserExe)"
            }
            'RunnerContract' {
                $scriptPath = Join-Path $PSScriptRoot 'Test-RunnerContract.ps1'
                $res = Invoke-CapturedProcess -FilePath 'powershell.exe' -Arguments @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $scriptPath)
                $outputLines = $res.Output
                if ($res.ExitCode -ne 0) { throw "Test-RunnerContract.ps1 exited with code $($res.ExitCode)" }
                $details = 'Runner contract regression suite passed'
            }
            'Lint' {
                $ran = New-Object System.Collections.Generic.List[string]
                $skipped = New-Object System.Collections.Generic.List[string]

                $psaMod = Get-Module -ListAvailable -Name 'PSScriptAnalyzer' | Select-Object -First 1
                if ($null -ne $psaMod) {
                    Import-Module PSScriptAnalyzer
                    $sharedPrefix = ($repoRoot.TrimEnd('\', '/') + '\shared\').ToLowerInvariant()
                    $distPrefix = ($repoRoot.TrimEnd('\', '/') + '\dist\').ToLowerInvariant()
                    $psFiles = Get-ChildItem -LiteralPath $repoRoot -Include *.ps1,*.psd1,*.psm1 -Recurse -File | Where-Object {
                        $low = $_.FullName.ToLowerInvariant()
                        (-not $low.StartsWith($sharedPrefix)) -and (-not $low.StartsWith($distPrefix))
                    }
                    $findings = @()
                    $settings = Join-Path $repoRoot 'shared\lint\PSScriptAnalyzerSettings.psd1'
                    foreach ($pf in $psFiles) {
                        $findings += Invoke-ScriptAnalyzer -Path $pf.FullName -Settings $settings
                    }
                    $blocking = @($findings | Where-Object { $_.Severity -in @('Error', 'Warning') })
                    if ($blocking.Count -gt 0) {
                        $outputLines += ($blocking | Format-Table -AutoSize | Out-String)
                        throw "PSScriptAnalyzer reported $($blocking.Count) finding(s)"
                    }
                    $ran.Add('PSScriptAnalyzer')
                }
                else {
                    $skipped.Add('PSScriptAnalyzer')
                }

                $eslintCmd = Get-Command 'eslint' -ErrorAction SilentlyContinue
                if ($null -ne $eslintCmd) {
                    $ec = Invoke-NodeEslint -ConfigPath (Join-Path $repoRoot 'eslint.config.mjs') -Targets @('.') -WorkingDirectory $repoRoot
                    if ($ec -ne 0) {
                        throw "eslint exited with code $ec"
                    }
                    $ran.Add('eslint')
                }
                else {
                    $skipped.Add('eslint')
                }

                if ($ran.Count -eq 0 -and $CiOnly) {
                    $status = 'SKIP'
                    $details = 'SKIP: linters run in dedicated CI steps'
                }
                elseif ($ran.Count -eq 0) {
                    $status = 'SKIP'
                    $details = "SKIP: local linters not installed ($($skipped -join ', '))"
                }
                else {
                    $skipNote = if ($skipped.Count -gt 0) { "; skipped: $($skipped -join ', ')" } else { '' }
                    $details = "Ran: $($ran -join ', ')$skipNote"
                }
            }
        }
    }
    catch {
        $status = 'FAIL'
        $details = $_.Exception.Message
    }

    $sw.Stop()
    return [pscustomobject]@{
        Name           = $SuiteName
        Status         = $status
        ElapsedSeconds = $sw.Elapsed.TotalSeconds
        Details        = $details
        Output         = $outputLines
    }
}

$savedOrderEnv = [System.Environment]::GetEnvironmentVariable('AGY_TEST_ORDER', 'Process')
$savedSeedEnv = [System.Environment]::GetEnvironmentVariable('AGY_TEST_SEED', 'Process')
$orderCfg = Resolve-TestOrderConfig `
    -Order $Order `
    -OrderExplicit:($PSBoundParameters.ContainsKey('Order')) `
    -OrderSeed $OrderSeed `
    -SeedExplicit:($PSBoundParameters.ContainsKey('OrderSeed')) `
    -Quiet:$QuietPass

$totalSw = [System.Diagnostics.Stopwatch]::StartNew()
$results = New-Object System.Collections.Generic.List[object]

$parallelEligible = @('EncodingAndSyntax', 'Registration', 'ScannerUnit', 'SidecarApi', 'BrowserUi')
$suiteWeights = @{
    'BrowserUi'         = 50
    'Registration'      = 40
    'SidecarApi'        = 30
    'ScannerUnit'       = 20
    'RunnerContract'    = 15
    'EncodingAndSyntax' = 10
    'Lint'              = 10
}
$useParallel = (-not $Sequential) -and (@($selectedSuites).Count -gt 1)
$ramScratch = $null

try {
    $ramScratch = Enter-TestRamScratch -ProjectName 'Antigravity-ZWAppsScanner' -NoRamTemp:($NoRamTemp -or $CiOnly) -Quiet:$QuietPass

    if ($useParallel) {
        $jobs = New-Object System.Collections.Generic.List[object]
        $parallelCandidates = New-Object System.Collections.Generic.List[string]
        $remainingSerial = New-Object System.Collections.Generic.List[string]
        foreach ($s in $selectedSuites) {
            if ($parallelEligible -contains $s) {
                $parallelCandidates.Add($s)
            }
            else {
                $remainingSerial.Add($s)
            }
        }
        $parallelOrdered = @(
            $parallelCandidates | Sort-Object -Property @{
                Expression = { if ($suiteWeights.ContainsKey($_)) { [int]$suiteWeights[$_] } else { 0 } }
                Descending = $true
            }
        )

        foreach ($s in $parallelOrdered) {
            $job = Start-Job -ScriptBlock {
                param($RunnerPath, $SuiteName, $IsCiOnly, $OrderMode, $SeedValue)
                $ErrorActionPreference = 'Stop'
                $global:LASTEXITCODE = 0
                & $RunnerPath -Only $SuiteName -Sequential -CiOnly:$IsCiOnly -NoRamTemp -Order $OrderMode -OrderSeed $SeedValue -QuietPass
                if ($LASTEXITCODE -ne 0) {
                    throw "Suite '$SuiteName' failed with exit code $LASTEXITCODE."
                }
            } -ArgumentList $MyInvocation.MyCommand.Path, $s, ([bool]$CiOnly), $orderCfg.Mode, $orderCfg.Seed
            $jobs.Add([pscustomobject]@{
                Suite = $s
                Job   = $job
                Sw    = [System.Diagnostics.Stopwatch]::StartNew()
            })
        }

        $pending = @{}
        foreach ($entry in $jobs) {
            $pending[$entry.Job.Id] = $entry
        }
        $completedEntries = New-Object System.Collections.Generic.List[object]
        while ($pending.Count -gt 0) {
            $activeJobObjs = @($pending.Values | ForEach-Object { $_.Job })
            $doneJob = Wait-Job -Job $activeJobObjs -Any
            $entry = $pending[$doneJob.Id]
            $entry.Sw.Stop()
            $pending.Remove($doneJob.Id)
            $completedEntries.Add($entry)
        }

        foreach ($entry in $completedEntries) {
            $prevEap = $ErrorActionPreference
            $ErrorActionPreference = 'Continue'
            try {
                $jobOut = @(Receive-Job -Job $entry.Job 2>&1)
            }
            finally {
                $ErrorActionPreference = $prevEap
            }
            $childFailed = (@($entry.Job.ChildJobs | Where-Object { $_.JobStateInfo.State -ne 'Completed' }).Count -gt 0)
            $hasErrorRecord = (@($jobOut | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] }).Count -gt 0)
            $failed = ($entry.Job.State -ne 'Completed') -or $childFailed -or $hasErrorRecord
            $reasonMsgs = @(
                $entry.Job.ChildJobs |
                    Where-Object { $null -ne $_.JobStateInfo.Reason } |
                    ForEach-Object { $_.JobStateInfo.Reason.Message }
            )
            Remove-Job -Job $entry.Job -Force

            $lines = @(
                $jobOut | ForEach-Object {
                    if ($null -eq $_) { return }
                    if ($_ -is [System.Management.Automation.ErrorRecord]) {
                        $_.Exception.Message
                    }
                    else {
                        $_.ToString()
                    }
                }
            )
            $status = if ($failed) { 'FAIL' } else { 'PASS' }
            $details = if ($failed) {
                if ($lines.Count -gt 0) { ($lines | Select-Object -Last 3) -join ' | ' }
                elseif ($reasonMsgs.Count -gt 0) { $reasonMsgs -join ' | ' }
                else { "$($entry.Suite) failed" }
            }
            else {
                "$($entry.Suite) passed"
            }

            if (-not $QuietPass -or $failed) {
                Write-Host ("==> {0} [{1}]" -f $entry.Suite, $status) -ForegroundColor $(if ($failed) { 'Red' } else { 'Cyan' })
                foreach ($ln in $lines) {
                    Write-Host $ln
                }
                if ($failed -and $lines.Count -eq 0 -and $reasonMsgs.Count -gt 0) {
                    Write-Host ($reasonMsgs -join ' | ') -ForegroundColor Red
                }
            }
            $results.Add([pscustomobject]@{
                Name           = $entry.Suite
                Status         = $status
                ElapsedSeconds = $entry.Sw.Elapsed.TotalSeconds
                Details        = $details
            })
        }

        foreach ($s in $remainingSerial) {
            if (-not $QuietPass) {
                Write-Host ("==> Running {0}..." -f $s) -ForegroundColor Cyan
            }
            $r = Invoke-SingleSuite -SuiteName $s
            if (-not $QuietPass -or $r.Status -eq 'FAIL') {
                foreach ($ln in @($r.Output)) {
                    Write-Host $ln
                }
                if ($r.Status -eq 'FAIL') {
                    Write-Host ("  [FAIL] {0}: {1}" -f $r.Name, $r.Details) -ForegroundColor Red
                }
            }
            $results.Add([pscustomobject]@{
                Name           = $r.Name
                Status         = $r.Status
                ElapsedSeconds = $r.ElapsedSeconds
                Details        = $r.Details
            })
        }
    }
    else {
        $orderedSerialSuites = Get-OrderedTestItems -Items $selectedSuites -Mode $orderCfg.Mode -Seed $orderCfg.Seed -Salt 'Run-ProgrammaticChecks'
        foreach ($s in $orderedSerialSuites) {
            if (-not $QuietPass) {
                Write-Host ("==> Running {0}..." -f $s) -ForegroundColor Cyan
            }
            $r = Invoke-SingleSuite -SuiteName $s
            if (-not $QuietPass -or $r.Status -eq 'FAIL') {
                foreach ($ln in @($r.Output)) {
                    Write-Host $ln
                }
                if ($r.Status -eq 'FAIL') {
                    Write-Host ("  [FAIL] {0}: {1}" -f $r.Name, $r.Details) -ForegroundColor Red
                }
            }
            $results.Add([pscustomobject]@{
                Name           = $r.Name
                Status         = $r.Status
                ElapsedSeconds = $r.ElapsedSeconds
                Details        = $r.Details
            })
        }
    }
}
finally {
    Exit-TestRamScratch -Handle $ramScratch -Quiet:$QuietPass
    if ($null -eq $savedOrderEnv) { Remove-Item Env:\AGY_TEST_ORDER -ErrorAction SilentlyContinue } else { $env:AGY_TEST_ORDER = $savedOrderEnv }
    if ($null -eq $savedSeedEnv) { Remove-Item Env:\AGY_TEST_SEED -ErrorAction SilentlyContinue } else { $env:AGY_TEST_SEED = $savedSeedEnv }
}

$totalSw.Stop()
$summary = Write-PerfBudgetSummary `
    -Results @($results.ToArray()) `
    -TotalElapsedSeconds $totalSw.Elapsed.TotalSeconds `
    -JsonReport $JsonReport `
    -OrderMode $orderCfg.Mode `
    -OrderSeed $orderCfg.Seed `
    -QuietPass:$QuietPass

if ($summary.TotalFailed -gt 0) {
    exit 1
}
