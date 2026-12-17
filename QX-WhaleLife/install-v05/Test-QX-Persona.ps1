#requires -Version 5.1
[CmdletBinding()]
param(
  [switch] $Enable,
  [string] $Config,
  [ValidatePattern('^[A-Za-z_][A-Za-z0-9_]*$')][string] $KeyEnv='QX_PERSONA_API_KEY',
  [string] $ReportDir
)
$ErrorActionPreference='Stop'
if(-not $Enable){'{"enabled":false,"calls":0}';exit 0}
if(-not $Config){throw 'Explicit -Config is required; no profiles are loaded automatically.'}
$node=(Get-Command node -ErrorAction Stop).Source
$program=Join-Path (Split-Path $PSScriptRoot -Parent) 'verify-v05/persona.mjs'
$json=& $node $program --enabled (Resolve-Path -LiteralPath $Config).Path $KeyEnv
$rc=$LASTEXITCODE
if($ReportDir){
  [void](New-Item -ItemType Directory -Path $ReportDir -Force)
  Set-Content -LiteralPath (Join-Path $ReportDir 'qx-persona.json') -Value $json -Encoding UTF8
  $r=$json|ConvertFrom-Json
  @('# QX persona experiment',"- Requests: $($r.calls)","- Status: $rc",'Numeric indicators only. No conversation, credentials or answer texts exported.')|
    Set-Content -LiteralPath (Join-Path $ReportDir 'qx-persona.md') -Encoding UTF8
}
$json
exit $rc
