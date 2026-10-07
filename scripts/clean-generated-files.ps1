$ErrorActionPreference = 'Stop'
$workspaceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))

function Remove-GeneratedTree([string]$relativePath) {
  $target = [IO.Path]::GetFullPath((Join-Path $workspaceRoot $relativePath))
  if (-not $target.StartsWith($workspaceRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Generated cleanup target escaped the workspace'
  }
  if (-not (Test-Path -LiteralPath $target)) { return }
  $items = @(Get-ChildItem -LiteralPath $target -Recurse -Force)
  foreach ($item in $items) {
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Refusing linked generated path: $($item.FullName)" }
    if (-not ([IO.Path]::GetFullPath($item.FullName)).StartsWith($target + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
      throw 'Generated item escaped its target'
    }
  }
  foreach ($file in @($items | Where-Object { -not $_.PSIsContainer })) { Remove-Item -LiteralPath $file.FullName -Force }
  foreach ($directory in @($items | Where-Object { $_.PSIsContainer } | Sort-Object { $_.FullName.Length } -Descending)) {
    Remove-Item -LiteralPath $directory.FullName -Force
  }
  Remove-Item -LiteralPath $target -Force
}

Remove-GeneratedTree '.tmp-pi-prompt-compare'
Remove-GeneratedTree '__pycache__'
$vendorRoot = Join-Path $workspaceRoot 'resources\extensions\mempalace\vendor'
$cacheFiles = @(Get-ChildItem -LiteralPath $vendorRoot -File -Filter '*.pyc' -Recurse)
foreach ($cacheFile in $cacheFiles) {
  $cachePath = [IO.Path]::GetFullPath($cacheFile.FullName)
  if (-not $cachePath.StartsWith($vendorRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Python cache escaped the vendor directory'
  }
  Remove-Item -LiteralPath $cachePath -Force
}
Write-Output "Removed $($cacheFiles.Count) generated Python bytecode files."
