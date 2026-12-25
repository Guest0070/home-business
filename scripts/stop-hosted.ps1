$ErrorActionPreference = 'Stop'
$Node = 'C:\Program Files\nodejs\node.exe'
if (!(Test-Path $Node)) { $Node = 'node' }
& $Node (Join-Path $PSScriptRoot 'app.mjs') stop
