#Requires -Version 5.1
<#
.SYNOPSIS
    Regression checks for Run-ProgrammaticChecks.ps1 CLI (-Only StrictMode & parallel Start-Job failure propagation).
#>
[CmdletBinding(PositionalBinding = $false)]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $repoRoot 'shared\ps\SafeDelete.ps1')
. (Join-Path $repoRoot 'shared\test\TestCliResolvers.ps1')
. (Join-Path $repoRoot 'shared\test\TestOrder.ps1')

$runnerPath = Join-Path $repoRoot 'tests\Run-ProgrammaticChecks.ps1'
$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('zw_runner_test_' + [Guid]::NewGuid().ToString('N'))
[void][System.IO.Directory]::CreateDirectory($tempRoot)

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

try {
    Register-TestCase 'Runner handles single-suite -Only without -Sequential under StrictMode' {
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $global:LASTEXITCODE = 0
            $singleOut = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $runnerPath -Only ScannerUnit -CiOnly -MaxWorkers 1 -QuietPass 2>&1
            $singleEc = $LASTEXITCODE
        }
        finally {
            $ErrorActionPreference = $prevEap
        }
        Assert-Equal $singleEc 0 ("Single-suite -Only ScannerUnit failed: " + ($singleOut -join ' '))
    }

    Register-TestCase 'Runner parallel worker pool propagates non-zero sub-suite exit code' {
        $probeRoot = Join-Path $tempRoot 'runner_fail_probe'
        foreach ($d in @('shared\ps', 'shared\test', 'tests')) {
            [void][System.IO.Directory]::CreateDirectory((Join-Path $probeRoot $d))
        }
        [System.IO.File]::Copy((Join-Path $repoRoot 'shared\ps\SafeDelete.ps1'), (Join-Path $probeRoot 'shared\ps\SafeDelete.ps1'), $true)
        [System.IO.File]::Copy((Join-Path $repoRoot 'shared\ps\FileAtomic.ps1'), (Join-Path $probeRoot 'shared\ps\FileAtomic.ps1'), $true)
        [System.IO.File]::Copy((Join-Path $repoRoot 'shared\ps\ProcessLiveness.ps1'), (Join-Path $probeRoot 'shared\ps\ProcessLiveness.ps1'), $true)
        [System.IO.File]::Copy((Join-Path $repoRoot 'shared\ps\TestRamScratch.ps1'), (Join-Path $probeRoot 'shared\ps\TestRamScratch.ps1'), $true)
        foreach ($tf in @(Get-ChildItem -LiteralPath (Join-Path $repoRoot 'shared\test') -Filter '*.ps1' -File)) {
            [System.IO.File]::Copy($tf.FullName, (Join-Path $probeRoot ("shared\test\" + $tf.Name)), $true)
        }
        [System.IO.File]::Copy($runnerPath, (Join-Path $probeRoot 'tests\Run-ProgrammaticChecks.ps1'), $true)
        $utf8Bom = New-Object System.Text.UTF8Encoding($true)
        [System.IO.File]::WriteAllText((Join-Path $probeRoot 'tests\Test-EncodingAndSyntax.ps1'), "Write-Host 'intentional failure'`r`nexit 1`r`n", $utf8Bom)
        [System.IO.File]::WriteAllText((Join-Path $probeRoot 'tests\Test-Registration.ps1'), "Write-Host 'ok'`r`nexit 0`r`n", $utf8Bom)

        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
            $global:LASTEXITCODE = 0
            $failOut = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $probeRoot 'tests\Run-ProgrammaticChecks.ps1') -Only EncodingAndSyntax,Registration -CiOnly -MaxWorkers 2 -QuietPass 2>&1
            $failEc = $LASTEXITCODE
        }
        finally {
            $ErrorActionPreference = $prevEap
        }
        Assert-True ($failEc -ne 0) ("Parallel Start-Job runner must exit non-zero on failing sub-suite, got $failEc; output: " + ($failOut -join ' '))
    }

    Invoke-OrderedTestCases -Cases @($script:RegisteredCases.ToArray()) -Salt 'Test-RunnerContract' -InvokeCase {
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
Write-Host ("Test-RunnerContract.ps1: {0} passed, {1} failed." -f $script:Passed, $script:Failed) -ForegroundColor $(if ($script:Failed -eq 0) { 'Green' } else { 'Red' })
if ($script:Failed -gt 0) {
    exit 1
}
