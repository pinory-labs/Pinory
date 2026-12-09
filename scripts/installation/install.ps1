$ErrorActionPreference = 'Stop'
$directory = Join-Path $PSScriptRoot 'scripts'
$current = [Environment]::GetEnvironmentVariable('Path', 'User')
$entries = @($current -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -ne $directory })
[Environment]::SetEnvironmentVariable('Path', ((@($directory) + $entries) -join ';'), 'User')
$env:Path = "$directory;$env:Path"
Write-Host "Pinory CLI installed for this user. Open a new terminal and run: pinory start"
