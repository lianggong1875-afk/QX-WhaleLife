#requires -Version 7.4
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('Demo','Inventory','WorldCandidate','Preview','Review','Init','Import','Status','Archive','Activate','PauseProjection','ResumeProjection','Retract')][string]$Action,
  [Parameter(Mandatory)][string]$Spec
)
$ErrorActionPreference='Stop'
$target=(Resolve-Path -LiteralPath $Spec).ProviderPath
if($IsWindows){
  $drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($target))
  if($drive.DriveType -ne [IO.DriveType]::Fixed){throw '试验仅允许本地固定盘。'}
}
$node=(Get-Command node -CommandType Application -ErrorAction Stop).Source
$major=& $node -p 'Number(process.versions.node.split(".")[0])'
if($LASTEXITCODE -ne 0 -or [int]$major -lt 24){throw '需要 Node.js 24 或更新版本。'}
if($Action -eq 'Demo'){
  & $node (Join-Path $PSScriptRoot 'demo-synthetic.mjs') --parent $target
}elseif($Action -eq 'Inventory'){
  & $node (Join-Path (Split-Path $PSScriptRoot -Parent) 'migration-v10/windows/inventory.mjs') --spec $target
}else{
  & $node (Join-Path $PSScriptRoot 'cli.mjs') ($Action.ToLowerInvariant()) --spec $target
}
exit $LASTEXITCODE
