param(
  [Parameter(Mandatory=$true)][string]$WhaleLife,
  [string]$DataDir,
  [string]$Profiles
)
$ErrorActionPreference = 'Stop'
if (-not $DataDir) { $DataDir = Join-Path $env:LOCALAPPDATA 'QX-WhaleLife-Trial-v03' }
$HostRoot = (Resolve-Path -LiteralPath $WhaleLife).Path
$Main = Join-Path $PSScriptRoot 'gateway.mjs'
$Node = (Get-Command node -ErrorAction Stop).Source
$ArgsForNode = @($Main, $HostRoot, $DataDir)
if ($Profiles) { $ArgsForNode += (Resolve-Path -LiteralPath $Profiles).Path }
Write-Host 'QX trial: open the loopback URL printed below. Ctrl+C stops the trial.'
& $Node @ArgsForNode
exit $LASTEXITCODE
