#requires -Version 5.1
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string] $OutputDirectory,
  [string] $OfflineSummary
)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$head=(& git -C $root rev-parse HEAD).Trim()
if($LASTEXITCODE -ne 0 -or $head -cnotmatch '^[a-f0-9]{40}$'){throw '无法核对源码提交'}
$branch=(& git -C $root branch --show-current)
$safeBranch=if($branch -eq 'feat/qx-whalelife-acceptance'){$branch}else{'other-or-detached'}
$dirty=@(& git -C $root status --porcelain=v1).Count -ne 0
$report=[ordered]@{kind='qx-review';commit=$head;branch=$safeBranch;dirty=$dirty;verification=$null}
if($OfflineSummary){
  $file=Get-Item -LiteralPath $OfflineSummary
  if($file.Length -gt 32768){throw '仅接受测试脚本输出的摘要'}
  $raw=Get-Content -LiteralPath $file.FullName -Raw|ConvertFrom-Json
  if($raw.kind -ne 'qx-offline' -or @($raw.runs).Count -gt 3){throw '不是离线测试摘要'}
  $report.verification=@($raw.runs|ForEach-Object {
    [ordered]@{round=[int]$_.round;tests=[int]$_.tests;passed=[int]$_.pass;failed=[int]$_.fail;skipped=[int]$_.skipped;exitCode=[int]$_.exitCode}
  })
}
[void](New-Item -ItemType Directory -Path $OutputDirectory -Force)
$json=$report|ConvertTo-Json -Depth 6
Set-Content -LiteralPath (Join-Path $OutputDirectory 'qx-review.json') -Value $json -Encoding UTF8
$md=@('# 千星验收证据导出','',"- Git SHA: $head","- Git 有未提交改动：$dirty",'','只导出固定字段，不收集配置、聊天或凭据。未导入测试摘要时，不表示已执行测试。')
foreach($r in $report.verification){$md+="- 离线第 $($r.round) 轮：通过 $($r.passed) / $($r.tests)，跳过 $($r.skipped)，退出码 $($r.exitCode)"}
Set-Content -LiteralPath (Join-Path $OutputDirectory 'qx-review.md') -Value $md -Encoding UTF8
$json
