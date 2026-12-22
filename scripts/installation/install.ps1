$ErrorActionPreference = 'Stop'
$directory = Join-Path $PSScriptRoot 'scripts'
$current = [Environment]::GetEnvironmentVariable('Path', 'User')
$entries = @($current -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -ne $directory })
[Environment]::SetEnvironmentVariable('Path', ((@($directory) + $entries) -join ';'), 'User')
$env:Path = "$directory;$env:Path"
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'pinory-image.tar.gz') -PathType Leaf) {
    Write-Host "In $PSScriptRoot, run: docker load -i pinory-image.tar.gz"
    Write-Host 'Then run: docker compose up -d'
} else {
    Write-Host 'Pinory CLI installed for this user. Open a new terminal and run: pinory start'
}
