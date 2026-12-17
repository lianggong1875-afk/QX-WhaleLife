#Requires -Version 7.4
param(
    [string]$Root='D:\0QX-WhaleLife-Trial',
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Commit,
    [switch]$Apply,
    [switch]$NoShortcut,
    [string]$ExpectedVersion="0.5.0"
)
& (Join-Path (Split-Path $PSScriptRoot -Parent) 'installer/Install-QX.ps1') -Root $Root -Commit $Commit -Apply:$Apply -NoShortcut:$NoShortcut -ExpectedVersion $ExpectedVersion
exit $LASTEXITCODE
