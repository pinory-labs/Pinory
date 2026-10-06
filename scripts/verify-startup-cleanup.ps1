param([string]$ReportPath = 'reports/pinory-kernel-plan-2026-10-03/startup-cleanup-verification.json')

$ErrorActionPreference = 'Stop'
$workspaceRoot = Split-Path -Parent $PSScriptRoot
$nodePath = Join-Path $workspaceRoot 'runtime\node\node.exe'
$cleanupPath = Join-Path $PSScriptRoot 'stop-piagentui.ps1'

function New-MockProcess([int]$Id, [int]$ParentId, [string]$Name, [string]$Command, [string]$Executable) {
  [pscustomobject]@{ ProcessId = $Id; ParentProcessId = $ParentId; Name = $Name; CommandLine = $Command; ExecutablePath = $Executable }
}

function Invoke-MockCleanup([object[]]$Inventory, [int[]]$FailIds = @()) {
  $cleanupMock = [pscustomobject]@{
    Inventory = $Inventory
    FailIds = $FailIds
    Stopped = [System.Collections.Generic.List[int]]::new()
    InventoryReads = 0
  }
  function Get-CimInstance {
    param([string]$ClassName)
    if ($ClassName -ne 'Win32_Process') { throw "Unexpected inventory: $ClassName" }
    $cleanupMock.InventoryReads++
    $cleanupMock.Inventory
  }
  function Stop-Process {
    [CmdletBinding()]
    param([int]$Id, [switch]$Force)
    if ($Id -in $cleanupMock.FailIds) { throw "Mock stop denied for $Id" }
    $cleanupMock.Stopped.Add($Id)
  }
  function Get-Process {
    [CmdletBinding()]
    param([int]$Id)
    if ($Id -in $cleanupMock.FailIds) { $cleanupMock.Inventory | Where-Object ProcessId -eq $Id }
  }
  $failure = $null
  try { & $cleanupPath } catch { $failure = $_.Exception.Message }
  [pscustomobject]@{ Stopped = @($cleanupMock.Stopped); InventoryReads = $cleanupMock.InventoryReads; Error = $failure }
}

$inventory = @(
  (New-MockProcess $PID 990001 'powershell.exe' 'current cleanup' 'powershell.exe'),
  (New-MockProcess 990001 990002 'cmd.exe' "cmd /c $workspaceRoot\start.cmd" 'cmd.exe'),
  (New-MockProcess 990002 0 'cmd.exe' "cmd /c $workspaceRoot\start.cmd" 'cmd.exe'),
  (New-MockProcess 990011 990010 'cmd.exe' "cmd /c $nodePath $workspaceRoot\app\server\server.ts" 'cmd.exe'),
  (New-MockProcess 990012 990011 'node.exe' "$nodePath --experimental-strip-types $workspaceRoot\app\server\server.ts" $nodePath),
  (New-MockProcess 990013 990010 'node.exe' "$nodePath $workspaceRoot\node_modules\vite\bin\vite.js" $nodePath),
  (New-MockProcess 990014 0 'node.exe' 'node build/server/server.js' $nodePath.Replace('\', '/')),
  (New-MockProcess 990015 0 'node.exe' "node $workspaceRoot\build\server\server.js" 'C:\other\node.exe'),
  (New-MockProcess 990016 0 'node.exe' "$nodePath $workspaceRoot\other-tool.js" $nodePath),
  (New-MockProcess 990017 0 'cmd.exe' "cmd /c ${workspaceRoot}-other\start.cmd" 'cmd.exe'),
  (New-MockProcess 990018 0 'node.exe' 'C:\other\node.exe C:\other\app\server\server.ts' 'C:\other\node.exe'),
  (New-MockProcess 990019 990010 'node.exe' "$nodePath $workspaceRoot\runtime\node\node_modules\npm\bin\npm-cli.js" $nodePath),
  (New-MockProcess 990010 0 'cmd.exe' "cmd /c $workspaceRoot\start.cmd" 'cmd.exe')
)

$normal = Invoke-MockCleanup $inventory
$expected = @(990010, 990011, 990012, 990013, 990014, 990015, 990019)
if ($normal.Error -or $normal.InventoryReads -ne 1 -or $normal.Stopped[0] -ne 990010 -or
  (@($normal.Stopped | Sort-Object) -join ',') -ne (@($expected | Sort-Object) -join ',')) {
  throw "Cleanup ordering or ownership failed: $($normal | ConvertTo-Json -Compress)"
}
$failure = Invoke-MockCleanup $inventory @(990014)
if ($failure.Error -notlike '*Failed to stop Pinory processes*990014*' -or 990014 -in $failure.Stopped) {
  throw "Stop failure was not propagated: $($failure | ConvertTo-Json -Compress)"
}

$report = [ordered]@{
  verifiedAt = [DateTime]::UtcNow.ToString('o')
  passed = $true
  realProcessesStopped = 0
  currentLauncherAndAncestorsProtected = $true
  oldLauncherStoppedFirst = $true
  otherWorkspaceAndToolProcessesExcluded = $true
  sourceCompiledAndViteMatched = $true
  stopFailurePropagated = $true
  cases = @($normal, $failure)
}
$absoluteReport = [System.IO.Path]::GetFullPath((Join-Path $workspaceRoot $ReportPath))
New-Item -ItemType Directory -Path (Split-Path -Parent $absoluteReport) -Force | Out-Null
$json = $report | ConvertTo-Json -Depth 5
Set-Content -LiteralPath $absoluteReport -Value $json -Encoding UTF8
Write-Output $json
