#Requires -Version 7.4
[CmdletBinding()]
param(
  [string]$Root='D:\0QX-WhaleLife-Trial',
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Commit,
  [switch]$Apply,
  [switch]$NoShortcut
)
$ErrorActionPreference='Stop'
$installer=Join-Path (Split-Path $PSScriptRoot -Parent) 'install-v05/Install-QX.ps1'
& $installer -Root $Root -Commit $Commit -ExpectedVersion '0.6.0' -Apply:$Apply -NoShortcut:$NoShortcut
exit $LASTEXITCODE
