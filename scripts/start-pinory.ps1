param([switch]$Development)
$ErrorActionPreference = 'Stop'
$installation = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$runtimeRoot = if ($env:PINORY_RUNTIME_DIR) { [IO.Path]::GetFullPath($(if ([IO.Path]::IsPathRooted($env:PINORY_RUNTIME_DIR)) { $env:PINORY_RUNTIME_DIR } else { Join-Path $installation $env:PINORY_RUNTIME_DIR })) } else { Join-Path $installation 'runtime' }
function Test-Node([string]$candidate) {
  if (!(Test-Path -LiteralPath $candidate -PathType Leaf)) { return $false }
  try { $version = & $candidate --version 2>$null; return $LASTEXITCODE -eq 0 -and $version -match '^v(\d+\.\d+\.\d+)$' -and [version]$Matches[1] -ge [version]'22.21.1' } catch { return $false }
}
function Test-ManagedNode([string]$candidate, [string]$version, [string]$architecture) {
  if (!(Test-Node $candidate)) { return $false }
  try {
    $manifest = Get-Content -LiteralPath (Join-Path (Split-Path -Parent $candidate) '.pinory-runtime.json') -Raw | ConvertFrom-Json
    return $manifest.language -eq 'node' -and $manifest.version -eq $version -and $manifest.platform -eq 'win32' `
      -and $manifest.arch -eq $architecture -and $manifest.executable -eq 'node.exe'
  } catch { return $false }
}
$nodeCommand = $null
$explicitNode = $false
if ($env:PINORY_NODE) {
  if (!(Test-Node $env:PINORY_NODE)) { throw "Configured PINORY_NODE is not compatible: $env:PINORY_NODE" }
  $nodeCommand = $env:PINORY_NODE
  $explicitNode = $true
}
if (!$nodeCommand) {
  $managedRoot = Join-Path $runtimeRoot 'node'
  if (Test-Path -LiteralPath $managedRoot) {
    $architecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
    # This only bootstraps JavaScript. The shared runtime resolver chooses the actual version.
    foreach ($versionDir in (Get-ChildItem -LiteralPath $managedRoot -Directory | Where-Object Name -Match '^\d+\.\d+\.\d+$')) {
      $platformDir = Join-Path $versionDir.FullName "win32-$architecture"
      $candidate = Join-Path $platformDir 'node.exe'
      if (Test-ManagedNode $candidate $versionDir.Name $architecture) { $nodeCommand = $candidate; break }
    }
  }
}
if (!$nodeCommand) {
  # This is the only bootstrap that cannot use JavaScript: Node is not installed yet.
  $version = '22.21.1'
  $architecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  $name = "node-v$version-win-$architecture"
  $destination = Join-Path $runtimeRoot "node\$version\win32-$architecture"
  $nodeCommand = Join-Path $destination 'node.exe'
  New-Item -ItemType Directory -Path (Split-Path $destination) -Force | Out-Null
  $lockPath = "$destination.bootstrap.lock"
  $lockHandle = $null
  $deadline = [DateTime]::UtcNow.AddMinutes(5)
  while (!$lockHandle) {
    try { $lockHandle = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch { if ([DateTime]::UtcNow -ge $deadline) { throw "Node bootstrap is busy: $destination" }; Start-Sleep -Milliseconds 200 }
  }
  try {
    if (!(Test-Node $nodeCommand)) {
      if (Test-Path -LiteralPath $destination) { throw "Managed Node is incomplete or corrupt; repair it explicitly: $destination" }
      $stage = "$destination.partial-$([Guid]::NewGuid().ToString('N'))"
      New-Item -ItemType Directory -Path $stage | Out-Null
      try {
        $base = "https://nodejs.org/dist/v$version"
        $sums = (Invoke-WebRequest "$base/SHASUMS256.txt" -UseBasicParsing -TimeoutSec 60).Content
        $expected = (($sums -split "`n" | Where-Object { $_.Trim().EndsWith("  $name.zip") }) -split '\s+')[0]
        if ($expected -notmatch '^[a-f0-9]{64}$') { throw 'Node checksum is unavailable' }
        $archive = Join-Path $stage "$name.zip"
        Invoke-WebRequest "$base/$name.zip" -OutFile $archive -UseBasicParsing -TimeoutSec 180
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { throw 'Node checksum mismatch' }
        Expand-Archive -LiteralPath $archive -DestinationPath $stage
        $extractedNode = Join-Path $stage "$name\node.exe"
        if (!(Test-Node $extractedNode)) { throw 'Downloaded Node failed validation' }
        $manifest = @{ language = 'node'; version = $version; platform = 'win32'; arch = $architecture } | ConvertTo-Json -Compress
        [IO.File]::WriteAllText((Join-Path (Join-Path $stage $name) '.pinory-runtime.json'), $manifest + "`n", [Text.UTF8Encoding]::new($false))
        Move-Item -LiteralPath (Join-Path $stage $name) -Destination $destination
      } finally {
        $resolvedStage = [IO.Path]::GetFullPath($stage)
        if (!$resolvedStage.StartsWith([IO.Path]::GetFullPath($runtimeRoot) + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid bootstrap cleanup path' }
        Remove-Item -LiteralPath $resolvedStage -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
  } finally { $lockHandle.Dispose() }
}
if ($explicitNode) { $env:PINORY_NODE = $nodeCommand }
else { $env:PINORY_BOOTSTRAP_NODE = $nodeCommand }
& $nodeCommand (Join-Path $PSScriptRoot 'launch-pinory.mjs') $(if ($Development) { '--development' } else { '--release' })
exit $LASTEXITCODE
