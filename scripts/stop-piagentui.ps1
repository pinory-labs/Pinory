param([switch]$RequireFreePorts)

$ErrorActionPreference = "Stop"

$root = Split-Path -Parent (Split-Path -Parent $PSCommandPath)
$normalizedRoot = $root.Replace("/", "\").ToLowerInvariant()

$processInventory = @(Get-CimInstance Win32_Process)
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
  $commandLineValue = $_.CommandLine
  if ($null -eq $commandLineValue) {
    $commandLineValue = ""
  }
  $commandLine = $commandLineValue.Replace("/", "\").ToLowerInvariant()
  $executablePath = if ($_.ExecutablePath) { $_.ExecutablePath.Replace("/", "\").ToLowerInvariant() } else { "" }
  if (!$commandLine.Contains("$normalizedRoot\") -and !$executablePath.StartsWith("$normalizedRoot\")) {
    return $false
  }
  $commandLine.Contains("$normalizedRoot\start.cmd") -or
    $commandLine.Contains("\app\server\server.ts") -or
    $commandLine.Contains("build\server\server.js") -or
    $commandLine.Contains("\node_modules\vite\bin\vite.js") -or
    $commandLine.Contains("\runtime\node\node_modules\npm\bin\npm-cli.js")
})

# Old launchers run cleanup after Vite exits; stop them before their children.
$targets = @($targets | Sort-Object {
  if ($_.Name -eq "cmd.exe" -and ([string]$_.CommandLine).Replace("/", "\").ToLowerInvariant().Contains("$normalizedRoot\start.cmd")) { 0 } else { 1 }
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
      Where-Object { $_.Port -eq 30142 -or $_.Port -eq 30143 } |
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
