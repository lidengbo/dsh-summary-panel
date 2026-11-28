param(
    [string]$Package = 'summary-bridge-panel'
)

# Repoint a locally installed workbench to its newest promoted generation.
#
# Reason: install_local_workbench(replace = true) promotes a new generation into
# profiles/.generations/live but leaves three records in the profile manifest on
# the FIRST version ever installed. Restarting then loads the old code.
#
# This script rewrites those three records and rebuilds the node_modules junction.
# A timestamped backup of package.json is written first.

$ErrorActionPreference = 'Stop'
$harness = Join-Path $env:APPDATA 'dsh-desktop\harness'
$profile = Join-Path $harness 'profiles\desktop'
$live = Join-Path $harness 'profiles\.generations\live'
$manifest = Join-Path $profile 'package.json'

$generation = Get-ChildItem $live -Directory -ErrorAction Stop |
    Where-Object { $_.Name -like "$Package+*" } |
    Sort-Object { [version](($_.Name -split '\+')[1]) } |
    Select-Object -Last 1
if ($null -eq $generation) { throw "no generation found for $Package under $live" }

$parts = $generation.Name -split '\+'
$version = $parts[1]
$generationId = $generation.Name
$target = Join-Path $generation.FullName "node_modules\$Package"
if (-not (Test-Path $target)) { throw "generation is incomplete: $target" }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item $manifest "$manifest.bak-repin-$stamp" -Force

$text = [System.IO.File]::ReadAllText($manifest, [System.Text.Encoding]::UTF8)
$text = [regex]::Replace($text, [regex]::Escape($Package) + '\+[0-9][^"+]*\+[0-9a-f]+', $generationId)

# The dependency entry (before "overrides") keeps a bare version; the pnpm
# override inside "overrides" keeps a link: spec. Split on the overrides key so
# the two records cannot be confused for one another.
$overridesAt = $text.IndexOf('"overrides"')
if ($overridesAt -lt 0) { throw 'manifest has no pnpm.overrides block' }
$head = $text.Substring(0, $overridesAt)
$tail = $text.Substring($overridesAt)
$quoted = '"' + [regex]::Escape($Package) + '"'
$head = [regex]::Replace($head, $quoted + ': "[^"]*"', $quoted + ': "' + $version + '"')
$tail = [regex]::Replace(
    $tail,
    $quoted + ': "[^"]*"',
    $quoted + ': "link:../.generations/live/' + $generationId + '/node_modules/' + $Package + '"'
)
$text = $head + $tail
$text = [regex]::Replace($text, '"visibleVersion": "[^"]+"(?=,[^{}]*\})', '"visibleVersion": "' + $version + '"')
[System.IO.File]::WriteAllText($manifest, $text, (New-Object System.Text.UTF8Encoding($false)))

$link = Join-Path $profile "node_modules\$Package"
if (Test-Path $link) { cmd /c "rmdir `"$link`"" | Out-Null }
New-Item -ItemType Junction -Path $link -Target $target | Out-Null

$loaded = ([System.IO.File]::ReadAllText((Join-Path $link 'package.json'), [System.Text.Encoding]::UTF8) | ConvertFrom-Json).version
$json = [System.IO.File]::ReadAllText($manifest, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$dep = $json.dependencies.$Package
$override = $json.pnpm.overrides.$Package
$projection = $json.dsh.desktop.generationProjection.plugins.$Package.generationId

Write-Output "generation = $generationId"
Write-Output "node_modules = $loaded"
Write-Output "dependency   = $dep"
Write-Output "override     = $override"
Write-Output "projection   = $projection"
Write-Output "backup       = $manifest.bak-repin-$stamp"

if ($loaded -ne $version -or $dep -ne $version -or $projection -ne $generationId) {
    throw 'repoint did not converge; inspect the manifest manually'
}
Write-Output 'OK: pinned to newest generation'
