param([switch]$RequireFreePorts)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent (Split-Path -Parent $PSCommandPath)
$normalizedRoot = $root.Replace("/", "\").ToLowerInvariant()
$argumentStart = '(?:^|[\s"])'
$argumentEnd = '(?=$|[\s"])'
$rootPathPattern = [regex]::Escape("$normalizedRoot\")
$managedNpmPattern = $argumentStart + '(?:' + $rootPathPattern + '|\.\\)?runtime\\node\\[^\\]+\\win32-(?:x64|arm64)\\node_modules\\npm\\bin\\npm-cli\.js' + $argumentEnd
$launcherPattern = $argumentStart + $rootPathPattern + 'start\.cmd' + $argumentEnd
$relativeLauncherPattern = $argumentStart + '(?:\.\\)?start\.cmd' + $argumentEnd
$runtimeEntrypoints = @(
  'app\server\server.ts',
  'build\server\server.js',
  'node_modules\vite\bin\vite.js',
  'scripts\launch-pinory.mjs',
  'scripts\start-development.cmd'
)
$entrypointAlternatives = ($runtimeEntrypoints | ForEach-Object { [regex]::Escape($_) }) -join '|'
# Entrypoints may be absolute, relative, or prefixed with .\; match whole arguments.
$runtimePattern = $argumentStart + '(?:' + $rootPathPattern + '|\.\\)?(?:' + $entrypointAlternatives + ')' + $argumentEnd

# The development/release launcher asks only that its ports be free. Avoid a
# full WMI process inventory on the normal cold-start path; inspect command
# lines only when one of Pinory's ports is actually occupied.
if ($RequireFreePorts) {
  $apiPort = 30143
  $configuredPort = 0
  if ([int]::TryParse($env:PINORY_PORT, [ref]$configuredPort) -and $configuredPort -ge 1 -and $configuredPort -le 65535) {
    $apiPort = $configuredPort
  }
  $initialBusyPorts = @([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
    Where-Object { $_.Port -eq 30142 -or $_.Port -eq $apiPort } |
    Select-Object -ExpandProperty Port -Unique)
  if ($initialBusyPorts.Count -eq 0) { return }
}

$verifiedApiProcessIds = [System.Collections.Generic.HashSet[int]]::new()
if ($RequireFreePorts -and $initialBusyPorts -contains $apiPort) {
  $pinoryHomePath = if ([string]::IsNullOrWhiteSpace($env:PINORY_HOME)) { Join-Path $root 'userdata' }
    elseif ([IO.Path]::IsPathRooted($env:PINORY_HOME)) { $env:PINORY_HOME }
    else { Join-Path $root $env:PINORY_HOME }
  $expectedAgentDir = [IO.Path]::GetFullPath((Join-Path $pinoryHomePath '.pi')).TrimEnd('\')
  try {
    $health = Invoke-RestMethod -Uri "http://127.0.0.1:$apiPort/api/health" -TimeoutSec 2
    $reportedAgentDir = if ($health.agentDir) { [IO.Path]::GetFullPath([string]$health.agentDir).TrimEnd('\') } else { '' }
    if ($health.status -eq 'ready' -and [string]::Equals($reportedAgentDir, $expectedAgentDir, [StringComparison]::OrdinalIgnoreCase)) {
      foreach ($listener in @(Get-NetTCPConnection -State Listen -LocalPort $apiPort -ErrorAction SilentlyContinue)) {
        [void]$verifiedApiProcessIds.Add([int]$listener.OwningProcess)
      }
    }
  } catch { }
}

if ($RequireFreePorts) {
  $listenerIds = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalPort -eq 30142 -or $_.LocalPort -eq $apiPort } |
    Select-Object -ExpandProperty OwningProcess -Unique)
  $processInventory = @($listenerIds | ForEach-Object {
    Get-CimInstance Win32_Process -Filter ('ProcessId = ' + [int]$_) -ErrorAction SilentlyContinue
  } | Where-Object { $_ })
} else {
  $processInventory = @(Get-CimInstance Win32_Process)
}
$processById = @{}
foreach ($process in $processInventory) {
  $processById[[int]$process.ProcessId] = $process
}

# Preserve the launcher invoking this cleanup and its parent shells.
$protectedIds = [System.Collections.Generic.HashSet[int]]::new()
$ancestorId = [int]$PID
while ($ancestorId -gt 0 -and $protectedIds.Add($ancestorId)) {
  $ancestor = $processById[$ancestorId]
  if ($null -eq $ancestor) { break }
  $ancestorId = [int]$ancestor.ParentProcessId
}

$targets = @($processInventory | Where-Object {
  if ($protectedIds.Contains([int]$_.ProcessId)) { return $false }
  if ($_.Name -ne "node.exe" -and $_.Name -ne "cmd.exe") {
    return $false
  }
  if ($verifiedApiProcessIds.Contains([int]$_.ProcessId)) { return $_.Name -eq 'node.exe' }
  $commandLineValue = $_.CommandLine
  if ($null -eq $commandLineValue) {
    $commandLineValue = ""
  }
  $commandLine = $commandLineValue.Replace("/", "\").ToLowerInvariant()
  $executablePath = if ($_.ExecutablePath) { $_.ExecutablePath.Replace("/", "\").ToLowerInvariant() } else { "" }
  if (!$commandLine.Contains("$normalizedRoot\") -and !$executablePath.StartsWith("$normalizedRoot\")) {
    return $false
  }
  $commandLine -match $launcherPattern -or $commandLine -match $runtimePattern -or $commandLine -match $managedNpmPattern
})

# A relative start.cmd has no project path; its owned runtime children prove ownership.
$targetIds = [System.Collections.Generic.HashSet[int]]::new()
$launcherIds = [System.Collections.Generic.HashSet[int]]::new()
foreach ($process in $targets) {
  [void]$targetIds.Add([int]$process.ProcessId)
  $commandLine = ([string]$process.CommandLine).Replace('/', '\').ToLowerInvariant()
  if (($process.Name -eq 'cmd.exe' -and $commandLine -match $launcherPattern) -or $commandLine -match ($argumentStart + $rootPathPattern + 'scripts\\(?:launch-pinory\.mjs|start-development\.cmd)' + $argumentEnd)) {
    [void]$launcherIds.Add([int]$process.ProcessId)
  }
}
foreach ($process in @($targets)) {
  $visitedIds = [System.Collections.Generic.HashSet[int]]::new()
  $ancestorId = [int]$process.ParentProcessId
  while ($ancestorId -gt 0 -and !$protectedIds.Contains($ancestorId) -and $visitedIds.Add($ancestorId)) {
    $ancestor = $processById[$ancestorId]
    if ($null -eq $ancestor) { break }
    $ancestorCommand = ([string]$ancestor.CommandLine).Replace('/', '\').ToLowerInvariant()
    if ($ancestor.Name -eq 'cmd.exe' -and $ancestorCommand -match $relativeLauncherPattern) {
      [void]$launcherIds.Add($ancestorId)
      if ($targetIds.Add($ancestorId)) { $targets += $ancestor }
    }
    $ancestorId = [int]$ancestor.ParentProcessId
  }
}

# Old launchers run cleanup after Vite exits; stop them before their children.
$targets = @($targets | Sort-Object {
  if ($launcherIds.Contains([int]$_.ProcessId)) { 0 } else { 1 }
})

$failures = @()
foreach ($process in $targets) {
  try {
    Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop
  } catch {
    if (Get-Process -Id $process.ProcessId -ErrorAction SilentlyContinue) {
      $failures += "PID $($process.ProcessId): $($_.Exception.Message)"
    }
  }
}

if ($failures.Count -gt 0) {
  throw "Failed to stop Pinory processes: $($failures -join '; ')"
}

if ($RequireFreePorts) {
  # Process termination can precede the release of its listening sockets.
  $portDeadline = [DateTime]::UtcNow.AddSeconds(5)
  do {
    $busyPorts = @([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
      Where-Object { $_.Port -eq 30142 -or $_.Port -eq $apiPort } |
      Select-Object -ExpandProperty Port -Unique)
    if ($busyPorts.Count -eq 0 -or [DateTime]::UtcNow -ge $portDeadline) { break }
    Start-Sleep -Milliseconds 100
  } while ($true)
  if ($busyPorts.Count -gt 0) {
    $owners = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
      Where-Object { $_.LocalPort -in $busyPorts } |
      ForEach-Object { "$($_.LocalAddress):$($_.LocalPort) (PID $($_.OwningProcess))" }
    $portDetails = if (@($owners).Count -gt 0) { $owners -join ', ' } else { $busyPorts -join ', ' }
    throw "Pinory ports are still in use: $portDetails. Close the owning service before starting Pinory."
  }
}
