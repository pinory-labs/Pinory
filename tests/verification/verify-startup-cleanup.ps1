param([string]$ReportPath = '')

$ErrorActionPreference = 'Stop'
$workspaceRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$nodePath = Join-Path $workspaceRoot 'runtime\node\22.21.1\win32-x64\node.exe'
$cleanupPath = Join-Path $workspaceRoot 'scripts/stop-pinory.ps1'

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
  (New-MockProcess 990001 990002 'cmd.exe' 'cmd /c .\start.cmd' 'cmd.exe'),
  (New-MockProcess 990002 0 'cmd.exe' "cmd /c $workspaceRoot\start.cmd" 'cmd.exe'),
  (New-MockProcess 990011 990010 'cmd.exe' "cmd /c $nodePath $workspaceRoot\app\server\server.ts" 'cmd.exe'),
  (New-MockProcess 990012 990011 'node.exe' "$nodePath --experimental-strip-types $workspaceRoot\app\server\server.ts" $nodePath),
  (New-MockProcess 990013 990010 'node.exe' "$nodePath $workspaceRoot\node_modules\vite\bin\vite.js" $nodePath),
  (New-MockProcess 990014 0 'node.exe' 'node build/server/server.js' $nodePath.Replace('\', '/')),
  (New-MockProcess 990015 0 'node.exe' "node $workspaceRoot\build\server\server.js" 'C:\other\node.exe'),
  (New-MockProcess 990016 0 'node.exe' "$nodePath $workspaceRoot\other-tool.js" $nodePath),
  (New-MockProcess 990017 0 'cmd.exe' "cmd /c ${workspaceRoot}-other\start.cmd" 'cmd.exe'),
  (New-MockProcess 990018 0 'node.exe' 'C:\other\node.exe C:\other\app\server\server.ts' 'C:\other\node.exe'),
  (New-MockProcess 990019 990010 'node.exe' "$nodePath $workspaceRoot\runtime\node\22.21.1\win32-x64\node_modules\npm\bin\npm-cli.js" $nodePath),
  (New-MockProcess 990020 0 'node.exe' "$nodePath --experimental-strip-types app/server/server.ts" $nodePath),
  (New-MockProcess 990021 0 'node.exe' "$nodePath --experimental-strip-types ./app/server/server.ts" $nodePath),
  (New-MockProcess 990022 0 'node.exe' "$nodePath node_modules/vite/bin/vite.js --host 0.0.0.0 --port 30142" $nodePath),
  (New-MockProcess 990023 0 'node.exe' "$nodePath ./node_modules/vite/bin/vite.js" $nodePath),
  (New-MockProcess 990024 0 'node.exe' "$nodePath ./build/server/server.js" $nodePath),
  (New-MockProcess 990025 0 'node.exe' "$nodePath runtime/node/22.21.1/win32-x64/node_modules/npm/bin/npm-cli.js run server" $nodePath),
  (New-MockProcess 990026 0 'node.exe' "$nodePath $workspaceRoot\app\server\server.ts.backup" $nodePath),
  (New-MockProcess 990027 0 'node.exe' "$nodePath $workspaceRoot\tools\app\server\server.ts" $nodePath),
  (New-MockProcess 990028 0 'node.exe' "$nodePath C:\other\app\server\server.ts" $nodePath),
  (New-MockProcess 990029 0 'cmd.exe' "cmd /c $workspaceRoot\start.cmd.backup" 'cmd.exe'),
  (New-MockProcess 990030 0 'node.exe' "`"$nodePath`" --experimental-strip-types `"$workspaceRoot\app\server\server.ts`"" $nodePath),
  (New-MockProcess 990031 0 'node.exe' "$nodePath --experimental-strip-types `".\app\server\server.ts`"" $nodePath),
  (New-MockProcess 990032 0 'node.exe' "$nodePath $workspaceRoot\scripts\launch-pinory.mjs --development" $nodePath),
  (New-MockProcess 990033 990032 'cmd.exe' "cmd /d /c $workspaceRoot\scripts\start-development.cmd" 'C:\Windows\system32\cmd.exe'),
  (New-MockProcess 990040 0 'cmd.exe' 'cmd /c start.cmd' 'cmd.exe'),
  (New-MockProcess 990041 990040 'node.exe' "$nodePath ./node_modules/vite/bin/vite.js" $nodePath),
  (New-MockProcess 990042 0 'cmd.exe' 'cmd /c start.cmd' 'cmd.exe'),
  (New-MockProcess 990010 0 'cmd.exe' "cmd /c $workspaceRoot\start.cmd" 'cmd.exe')
)

$normal = Invoke-MockCleanup $inventory
$expected = @(990010, 990011, 990012, 990013, 990014, 990015, 990019, 990020, 990021, 990022, 990023, 990024, 990025, 990030, 990031, 990032, 990033, 990040, 990041)
$expectedLaunchers = @(990010, 990032, 990033, 990040)
$firstStopped = @($normal.Stopped | Select-Object -First $expectedLaunchers.Count | Sort-Object)
if ($normal.Error -or $normal.InventoryReads -ne 1 -or
  ($firstStopped -join ',') -ne (@($expectedLaunchers | Sort-Object) -join ',') -or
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
  launchersStoppedBeforeChildren = $true
  relativeLauncherOwnershipVerifiedFromChildren = $true
  otherWorkspaceAndToolProcessesExcluded = $true
  sourceCompiledAndViteMatched = $true
  absoluteRelativeAndQuotedPathsMatched = $true
  similarAndOtherProjectPathsExcluded = $true
  stopFailurePropagated = $true
  cases = @($normal, $failure)
}
$temporaryReport = [string]::IsNullOrWhiteSpace($ReportPath)
if ($temporaryReport) {
  $runtimeHome = if ([string]::IsNullOrWhiteSpace($env:PINORY_RUNTIME_HOME)) {
    Join-Path $workspaceRoot 'userdata\runtime-home'
  } else {
    [System.IO.Path]::GetFullPath($env:PINORY_RUNTIME_HOME)
  }
  $absoluteReport = Join-Path $runtimeHome 'Temp\pinory-verification-startup-cleanup.json'
} else {
  $absoluteReport = [System.IO.Path]::GetFullPath((Join-Path $workspaceRoot $ReportPath))
}
New-Item -ItemType Directory -Path (Split-Path -Parent $absoluteReport) -Force | Out-Null
$json = $report | ConvertTo-Json -Depth 5
Set-Content -LiteralPath $absoluteReport -Value $json -Encoding UTF8
Write-Output $json
if ($temporaryReport) { Remove-Item -LiteralPath $absoluteReport -Force -ErrorAction SilentlyContinue }
