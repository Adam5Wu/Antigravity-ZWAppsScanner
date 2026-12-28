#Requires -Version 5.1
<#
.SYNOPSIS
    Verifies UTF-8 BOM/no-BOM rules, PowerShell/JS syntax, manifest parity, and DOCS_STYLE.md hygiene.
#>
[CmdletBinding(PositionalBinding = $false)]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Split-Path -Parent $PSScriptRoot).TrimEnd('\', '/')
$sharedCheck = Join-Path $repoRoot 'shared\test\Invoke-RepoEncodingAndDocsCheck.ps1'
if (-not [System.IO.File]::Exists($sharedCheck)) {
    throw "Missing shared Invoke-RepoEncodingAndDocsCheck.ps1 at '$sharedCheck'. Run git submodule update --init --recursive."
}

$global:LASTEXITCODE = 0
& $sharedCheck `
    -RepoRoot $repoRoot `
    -ExpectedPluginId 'esp-zw-app-scanner' `
    -RequirePluginManifest `
    -RequireReadmeSkeleton
$ec = if ($null -ne $LASTEXITCODE) { [int]$LASTEXITCODE } else { 0 }
if ($ec -ne 0) {
    exit $ec
}
exit 0
