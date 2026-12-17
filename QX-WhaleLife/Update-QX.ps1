param(
  [Parameter(Mandatory=$false)][string]$Commit,
  [switch]$Rollback,
  [Parameter(Mandatory=$false)][string]$DataDir,
  [Parameter(Mandatory=$false)][string]$WhaleLife
)
$ErrorActionPreference = 'Stop'
$Repo = Split-Path -Parent $PSScriptRoot
$App = Join-Path $PSScriptRoot 'updater.mjs'
$Node = (Get-Command node -ErrorAction Stop).Source
if ($Rollback -and -not $Commit) { throw "Rollback requires the exact previous commit." }
if (-not $Commit) {
  & $Node $App check $Repo
} else {
  if (-not $DataDir -or -not $WhaleLife) { throw 'Set -DataDir and -WhaleLife to the existing trial paths.' }
  $Operation = if ($Rollback) { "rollback" } else { "apply" }
  & $Node $App $Operation $Repo $Commit $DataDir $WhaleLife
}
exit $LASTEXITCODE
