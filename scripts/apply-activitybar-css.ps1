#Requires -Version 5.1
<#
.SYNOPSIS
    Perkecil ikon activity bar VS Code jadi 16px lewat patch CSS inline.
.DESCRIPTION
    VS Code hardcode ukuran ikon activity bar 24px dan tidak punya setting ukuran.
    Script menyisipkan <style> ke workbench.html, di antara marker CUSTOM_CSS_START
    dan CUSTOM_CSS_END. Aman dijalankan berulang: blok lama diganti, bukan ditumpuk.
    Patch hilang setiap update VS Code, jalankan ulang setelah update.
.PARAMETER Restore
    Hapus blok CSS dan kembalikan workbench.html dari backup.
.PARAMETER CodeRoot
    Folder instalasi VS Code. Default: deteksi otomatis.
.EXAMPLE
    .\apply-activitybar-css.ps1
.EXAMPLE
    .\apply-activitybar-css.ps1 -Restore
#>
[CmdletBinding()]
param(
    [switch]$Restore,
    [string]$CodeRoot
)

$ErrorActionPreference = 'Stop'

$cssPath = Join-Path $PSScriptRoot '..\custom\activitybar.css'
$cssPath = (Resolve-Path $cssPath).Path
$startMarker = '<!-- CUSTOM_CSS_START -->'
$endMarker = '<!-- CUSTOM_CSS_END -->'

function Find-CodeRoot {
    param([string]$Explicit)
    if ($Explicit) {
        if (-not (Test-Path $Explicit)) { throw "Folder tidak ada: $Explicit" }
        return $Explicit
    }
    $candidates = @(
        "$env:LOCALAPPDATA\Programs\Microsoft VS Code",
        "$env:ProgramFiles\Microsoft VS Code",
        "${env:ProgramFiles(x86)}\Microsoft VS Code"
    )
    foreach ($path in $candidates) {
        if ($path -and (Test-Path $path)) { return $path }
    }
    throw 'Instalasi VS Code tidak ditemukan. Pakai -CodeRoot "<folder VS Code>".'
}

function Find-WorkbenchHtml {
    param([string]$Root)
    $hit = Get-ChildItem -Path (Join-Path $Root 'resources\app\out') -Recurse -Filter 'workbench.html' -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -match 'workbench\\workbench\.html$' } |
        Select-Object -First 1
    if (-not $hit) { throw "workbench.html tidak ditemukan di $Root" }
    return $hit.FullName
}

$root = Find-CodeRoot -Explicit $CodeRoot
$htmlPath = Find-WorkbenchHtml -Root $root
$backupPath = "$htmlPath.bak"
$html = Get-Content $htmlPath -Raw

if ($Restore) {
    if (-not (Test-Path $backupPath)) { throw "Backup tidak ada: $backupPath" }
    Copy-Item $backupPath $htmlPath -Force
    Write-Host "Restored: $htmlPath" -ForegroundColor Green
    Write-Host 'Restart VS Code untuk menerapkan.' -ForegroundColor Yellow
    return
}

if (-not (Test-Path $backupPath)) {
    Copy-Item $htmlPath $backupPath
    Write-Host "Backup dibuat: $backupPath"
}

$css = Get-Content $cssPath -Raw
$block = "$startMarker`r`n`t`t<style>`r`n$css`t`t</style>`r`n`t`t$endMarker"
$pattern = '(?s)' + [regex]::Escape($startMarker) + '.*?' + [regex]::Escape($endMarker)

if ($html -match [regex]::Escape($startMarker)) {
    $updated = [regex]::Replace($html, $pattern, $block.Replace('$', '$$'))
    Write-Host 'Blok CSS lama diganti.'
}
else {
    $updated = $html -replace '(?s)(\r?\n)(\t*</head>)', ("`$1`t`t$($block.Replace('$', '$$'))`$1`$2")
    if ($updated -eq $html) {
        # Fallback: selipkan tepat sebelum </head> tanpa asumsi newline.
        $updated = $html.Replace('</head>', "$block`r`n`t</head>")
    }
    Write-Host 'Blok CSS ditambahkan.'
}

Set-Content -Path $htmlPath -Value $updated -NoNewline
Write-Host "Patched: $htmlPath" -ForegroundColor Green
Write-Host 'Reload window VS Code (Ctrl+Shift+P -> Developer: Reload Window).' -ForegroundColor Yellow
