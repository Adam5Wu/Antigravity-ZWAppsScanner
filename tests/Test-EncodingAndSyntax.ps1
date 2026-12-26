#Requires -Version 5.1
<#
.SYNOPSIS
    Verifies UTF-8 BOM/no-BOM rules, PowerShell syntax, JSON validity, and DOCS_STYLE.md hygiene.
#>
[CmdletBinding(PositionalBinding = $false)]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Split-Path -Parent $PSScriptRoot).TrimEnd('\', '/')
$utf8Strict = New-Object System.Text.UTF8Encoding($false, $true)
$errors = New-Object System.Collections.Generic.List[string]

$sharedPrefix = ($repoRoot + '\shared\').ToLowerInvariant()
$distPrefix = ($repoRoot + '\dist\').ToLowerInvariant()
$gitPrefix = ($repoRoot + '\.git\').ToLowerInvariant()
$nodePrefix = ($repoRoot + '\node_modules\').ToLowerInvariant()

$files = Get-ChildItem -LiteralPath $repoRoot -Recurse -File | Where-Object {
    $low = $_.FullName.ToLowerInvariant()
    (-not $low.StartsWith($sharedPrefix)) -and
    (-not $low.StartsWith($distPrefix)) -and
    (-not $low.StartsWith($gitPrefix)) -and
    (-not $low.StartsWith($nodePrefix))
}

$checkedCount = 0
$mdFiles = New-Object System.Collections.Generic.List[object]

foreach ($f in $files) {
    $rel = $f.FullName.Substring($repoRoot.Length).TrimStart('\')
    $ext = $f.Extension.ToLowerInvariant()
    if ($ext -notin @('.ps1', '.psd1', '.psm1', '.json', '.mjs', '.js', '.md', '.yml', '.yaml', '.css', '.html')) {
        continue
    }
    $checkedCount++
    $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
    $hasBom = ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)

    if ($ext -in @('.ps1', '.psd1', '.psm1')) {
        if (-not $hasBom) {
            $errors.Add("${rel}: expected UTF-8 BOM")
        }
        else {
            $payload = New-Object byte[] ($bytes.Length - 3)
            [Array]::Copy($bytes, 3, $payload, 0, $payload.Length)
            try { [void]$utf8Strict.GetString($payload) } catch { $errors.Add("${rel}: invalid UTF-8") }
        }

        $parseErrors = $null
        $tokens = $null
        [void][System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$tokens, [ref]$parseErrors)
        if ($null -ne $parseErrors -and $parseErrors.Count -gt 0) {
            foreach ($pe in $parseErrors) {
                $errors.Add("${rel}:$($pe.Extent.StartLineNumber): $($pe.Message)")
            }
        }
    }
    else {
        if ($hasBom) {
            $errors.Add("${rel}: unexpected UTF-8 BOM")
        }
        try {
            $text = $utf8Strict.GetString($bytes)
            if ($ext -eq '.json') {
                [void]($text | ConvertFrom-Json)
            }
            if ($ext -eq '.md') {
                $mdFiles.Add([pscustomobject]@{ Rel = $rel; Text = $text })
            }
        }
        catch {
            $errors.Add("${rel}: $($_.Exception.Message)")
        }
    }
}

# DOCS_STYLE.md checks
$forbiddenTokens = @('WIN11DEV', 'C:\Users\adam', 'C:/Users/adam', 'Model 5B', 'chip-unread-pill')
foreach ($mf in $mdFiles) {
    foreach ($tok in $forbiddenTokens) {
        if ($mf.Text.IndexOf($tok, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
            $errors.Add("$($mf.Rel): contains forbidden token '$tok'")
        }
    }

    # Check inline code-span density (<= 15 per 100 prose words)
    $noCodeBlocks = [regex]::Replace($mf.Text, '```[\s\S]*?```', ' ')
    $noFrontmatter = [regex]::Replace($noCodeBlocks, '\A---[\s\S]*?---\s*', ' ')
    $codeSpans = [regex]::Matches($noFrontmatter, '`[^`]+`')
    $plainProse = [regex]::Replace($noFrontmatter, '`[^`]+`', ' word ')
    $plainProse = [regex]::Replace($plainProse, '\[([^\]]+)\]\([^)]+\)', '$1')
    $words = @([regex]::Matches($plainProse, '\b[A-Za-z0-9_]+\b'))
    if ($words.Count -ge 40) {
        $density = ($codeSpans.Count / $words.Count) * 100.0
        if ($density -gt 15.0) {
            $errors.Add(("{0}: inline code span density {1:F1}/100 prose words exceeds 15 ({2} spans / {3} words)" -f $mf.Rel, $density, $codeSpans.Count, $words.Count))
        }
    }
}

$readmeEntry = $mdFiles | Where-Object { $_.Rel -ieq 'README.md' } | Select-Object -First 1
if ($null -eq $readmeEntry) {
    $errors.Add('Missing README.md')
}
else {
    foreach ($sec in @(
        '## Overview',
        '## Quick Start / Install',
        '## Usage',
        '## Configuration / Env Vars',
        '## Testing',
        '## Troubleshooting',
        '## Uninstall',
        '## License'
    )) {
        if ($readmeEntry.Text.IndexOf($sec, [System.StringComparison]::Ordinal) -lt 0) {
            $errors.Add("README.md missing required section '$sec'")
        }
    }
}

if ($errors.Count -gt 0) {
    foreach ($e in $errors) {
        Write-Host ("  [FAIL] {0}" -f $e) -ForegroundColor Red
    }
    exit 1
}

Write-Host ("Test-EncodingAndSyntax.ps1: checked {0} files, {1} markdown docs passed." -f $checkedCount, $mdFiles.Count) -ForegroundColor Green
