$ErrorActionPreference = 'Stop'
$Node = 'C:\Program Files\nodejs\node.exe'
if (!(Test-Path $Node)) { $Node = 'node' }
& $Node (Join-Path $PSScriptRoot 'app.mjs') stop
if (Test-Path (Join-Path $PSScriptRoot '..\tools\pgsql\bin\pg_ctl.exe')) { & (Join-Path $PSScriptRoot 'stop-postgres.ps1') }
