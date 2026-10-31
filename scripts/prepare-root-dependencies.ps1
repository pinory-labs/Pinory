param(
  [Parameter(Mandatory = $true)][string]$Root
)

$ErrorActionPreference = "Stop"

$resolvedRoot = [System.IO.Path]::GetFullPath($Root).TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar)
$nodeModules = [System.IO.Path]::GetFullPath((Join-Path $resolvedRoot "node_modules"))
$expectedParent = [System.IO.Path]::GetDirectoryName($nodeModules).TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar)

if ($expectedParent -ne $resolvedRoot -or [System.IO.Path]::GetFileName($nodeModules) -ne "node_modules") {
  throw "Refusing to prepare dependencies outside the project root: $nodeModules"
}

$nodeArchitecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
$dependencyNode = Join-Path $resolvedRoot "runtime/node/22.21.1/win32-$nodeArchitecture/node.exe"
& $dependencyNode (Join-Path $resolvedRoot "scripts/check-dependencies.mjs") $resolvedRoot --inputs-only
if ($LASTEXITCODE -ne 0) {
  throw "Dependency source files are incomplete or out of date. Existing node_modules has been preserved."
}
& $dependencyNode (Join-Path $resolvedRoot "scripts/check-dependencies.mjs") $resolvedRoot
if ($LASTEXITCODE -eq 0) {
  exit 0
}

Write-Warning "Dependency validation failed. Existing node_modules has been preserved; reconcile it with node scripts/pnpm.mjs install --frozen-lockfile --ignore-scripts."
