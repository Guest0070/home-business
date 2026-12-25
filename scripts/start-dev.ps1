$ErrorActionPreference = 'Stop'
# Uses the PostgreSQL copy in tools\pgsql when there is one. Otherwise PostgreSQL must already be running.
if (Test-Path (Join-Path $PSScriptRoot '..\tools\pgsql\bin\pg_ctl.exe')) { & (Join-Path $PSScriptRoot 'start-postgres.ps1') }
$Node = 'C:\Program Files\nodejs\node.exe'
if (!(Test-Path $Node)) { $Node = 'node' }
& $Node (Join-Path $PSScriptRoot 'app.mjs') start dev
exit $LASTEXITCODE
