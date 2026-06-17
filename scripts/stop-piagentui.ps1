$ErrorActionPreference = "Stop"

$root = Split-Path -Parent (Split-Path -Parent $PSCommandPath)
$normalizedRoot = $root.Replace("/", "\").ToLowerInvariant()

$targets = Get-CimInstance Win32_Process | Where-Object {
  if ($_.Name -ne "node.exe" -and $_.Name -ne "cmd.exe") {
    return $false
  }
  $commandLineValue = $_.CommandLine
  if ($null -eq $commandLineValue) {
    $commandLineValue = ""
  }
  $commandLine = $commandLineValue.Replace("/", "\").ToLowerInvariant()
  if (!$commandLine.Contains($normalizedRoot)) {
    return $false
  }
  $commandLine.Contains("\app\server\server.ts") -or
    $commandLine.Contains("\node_modules\vite\bin\vite.js") -or
    $commandLine.Contains("\runtime\node\node_modules\npm\bin\npm-cli.js") -or
    $commandLine.Contains("\start.cmd")
}

foreach ($process in $targets) {
  try {
    Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop
  } catch {
    Write-Warning "Failed to stop PID $($process.ProcessId): $($_.Exception.Message)"
  }
}
