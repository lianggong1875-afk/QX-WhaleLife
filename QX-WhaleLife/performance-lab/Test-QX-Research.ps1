#Requires -Version 5.1
[CmdletBinding()]
param(
  [ValidateSet('Hippocampus','Memory-Lifecycle','LongTerm-Simulation','Context-Stability','Cache-Offline','DeepSeek-Cache','Compaction-AB','Export-Memory-Review','All')][string]$Suite='All',
  [Parameter(Mandatory=$true)][string]$Upstream,
  [Parameter(Mandatory=$true)][string]$Out,
  [switch]$Paid,
  [decimal]$BudgetCny=0
)
$ErrorActionPreference='Stop'
if (!(Test-Path -LiteralPath $Upstream -PathType Container) -or ![IO.Path]::IsPathRooted($Upstream) -or ![IO.Path]::IsPathRooted($Out)) { throw 'Supply absolute isolated checkout and fresh output paths.' }
if ((Test-Path -LiteralPath $Out) -or !(Test-Path -LiteralPath (Split-Path -Parent $Out) -PathType Container)) { throw 'Choose a new output directory under an existing parent.' }
if ($Paid -and $Suite -ne 'DeepSeek-Cache') { throw 'Paid mode requires the explicit DeepSeek-Cache suite.' }
if (!$Paid -and $BudgetCny -ne 0) { throw 'An offline run does not accept a billing budget.' }
if ($Suite -eq 'DeepSeek-Cache') {
  & (Join-Path $PSScriptRoot '../dialogue-study/Invoke-QX-Study.ps1') -Upstream $Upstream -Out $Out -Suite C -Paid:$Paid -BudgetCny $BudgetCny
  return
}
$project=Split-Path -Parent $PSScriptRoot
$runner=(Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$previous=$env:WHALELIFE_ROOT
$proof=[ordered]@{ suite=$Suite; synthetic=$true; paidRequests=0; steps=@(); success=$false; platform=[Environment]::OSVersion.Platform.ToString() }
function FullStep([string]$Name,[string[]]$ArgsList) {
  $path=Join-Path $Out ($Name+'.log')
  & $runner @ArgsList 2>&1 | Out-File -LiteralPath $path -Encoding utf8
  $status=$LASTEXITCODE
  $proof.steps+=@{name=$Name;exitCode=$status}
  if($status -ne 0){throw "Failed synthetic step: $Name"}
}
Push-Location $project
try {
  New-Item -ItemType Directory -Path $Out -ErrorAction Stop | Out-Null
  $env:WHALELIFE_ROOT=$Upstream
  if ($Suite -in @('All','Hippocampus','Memory-Lifecycle','Export-Memory-Review')) {
    $files=@(Get-ChildItem -LiteralPath './continuity/tests' -Filter '*hippocampus*.test.mjs' | ForEach-Object { $_.FullName }) + @('./continuity/tests/arbiter.test.mjs')
    FullStep 'memory-tests' (@('--test') + $files)
  }
  if ($Suite -in @('All','LongTerm-Simulation','Export-Memory-Review')) {FullStep 'long-run' @('./performance-lab/long-run.mjs','--out',(Join-Path $Out 'memory')) }
  if ($Suite -in @('All','Context-Stability','Cache-Offline')) {FullStep 'cache-growth' @('./performance-lab/cache-growth.mjs','--upstream',$Upstream) }
  if ($Suite -in @('All','Compaction-AB')) {FullStep 'compaction-matrix' @('./performance-lab/matrix.mjs','--upstream',$Upstream,'--out',(Join-Path $Out 'matrix')) }
  $proof.success=$true
} finally {
  $env:WHALELIFE_ROOT=$previous
  Pop-Location
  if(Test-Path -LiteralPath $Out -PathType Container) {
    $proof | ConvertTo-Json -Depth 8 | Out-File -LiteralPath (Join-Path $Out 'validation.json') -Encoding utf8
    @('# QX isolated validation','',('Succeeded: '+$proof.success),('Paid calls: '+$proof.paidRequests),'') + @($proof.steps|ForEach-Object{('- '+$_.name+': exit '+$_.exitCode)}) | Out-File -LiteralPath (Join-Path $Out 'validation.md') -Encoding utf8
  }
}
