#requires -Version 5.1
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string] $WhaleLife,
  [ValidateRange(1,3)][int] $Runs=3,
  [string] $ReportDir,
  [string] $Chromium,
  [string] $Python
)
$ErrorActionPreference='Stop'
$root=Split-Path $PSScriptRoot -Parent
$node=(Get-Command node -ErrorAction Stop).Source
$up=(Resolve-Path -LiteralPath $WhaleLife).Path
$oldRoot=$env:WHALELIFE_ROOT
$rows=@()
Push-Location -LiteralPath $root
try {
  $env:WHALELIFE_ROOT=$up
  $browser=$null
  if($Chromium){$browser=(Resolve-Path -LiteralPath $Chromium).Path}
  $nativeScript=Join-Path $root 'native-runtime/test-native.py'
  $pythonPath=if($Python){(Get-Command $Python -ErrorAction Stop).Source}else{$null}
  for($i=1;$i -le $Runs;$i++){
    Write-Host "离线回归 $i/$Runs"
    $started=[DateTimeOffset]::UtcNow
    # The Node test suite controls its own isolated data. Do not copy a user profile.
    $files=@(Get-ChildItem -LiteralPath $root -Filter '*.test.mjs' | ForEach-Object { $_.FullName })
    $nested=@(foreach($folder in @('memory-v05','memory-v06','tools-v06')){
      $dir=Join-Path $root $folder
      if(Test-Path -LiteralPath $dir -PathType Container){
        Get-ChildItem -LiteralPath $dir -Filter '*.test.mjs' -File | ForEach-Object { $_.FullName }
      }
    })
    $out=@(& $node --test --test-concurrency=1 --test-reporter=tap @files @nested)
    $rc=$LASTEXITCODE
    $lines=$out -join "`n"
    function ReadCount([string]$name){
      $match=[regex]::Match($lines,("(?m)^# "+$name+" ([0-9]+)\s*$"))
      if($match.Success){return [int]$match.Groups[1].Value}
      return $null
    }
    # Retain counters only. Diagnostic stdout can contain fixture data and is not exported by default.
    $browserState='not-run-no-python'
    if($pythonPath){
      $browserArgs=@($nativeScript,'--upstream',$up,'--node',$node)
      if($browser){$browserArgs+=@('--chromium',$browser)}
      Write-Host "原生浏览器验收 $i/$Runs"
      $browserOut=@(& $pythonPath @browserArgs 2>&1)
      $browserRc=$LASTEXITCODE
      $browserState=if($browserRc -eq 0){'passed'}else{'failed'}
      if($browserRc -ne 0){$rc=$browserRc;Write-Host '原生交互未通过；请独立运行 test-native.py 查看合成用例失败位置。'}
    }
    $rows+=@{round=$i;exitCode=$rc;nativeBrowser=$browserState;tests=(ReadCount 'tests');pass=(ReadCount 'pass');fail=(ReadCount 'fail');skipped=(ReadCount 'skipped');durationMs=[int]([DateTimeOffset]::UtcNow-$started).TotalMilliseconds}
    Write-Host ("退出码：{0}；通过：{1}；跳过：{2}" -f $rc,$rows[-1].pass,$rows[-1].skipped)
  }
  $result=[ordered]@{kind='qx-offline';node=(& $node -p 'process.versions.node');platform=$env:OS;runs=$rows;ok=@($rows|Where-Object {$_.exitCode -ne 0}).Count -eq 0}
  $json=$result|ConvertTo-Json -Depth 6
  if($ReportDir){
    [void](New-Item -ItemType Directory -Path $ReportDir -Force)
    Set-Content -LiteralPath (Join-Path $ReportDir 'qx-offline.json') -Value $json -Encoding UTF8
    $md=@('# QX 离线回归','', '使用临时数据、未调用付费模型。测试跳过不计为已验收。','')
    foreach($row in $rows){$md+="- 第 $($row.round) 轮：通过 $($row.pass) / $($row.tests)，失败 $($row.fail)，跳过 $($row.skipped)，原生浏览器 $($row.nativeBrowser)，退出码 $($row.exitCode)"}
    Set-Content -LiteralPath (Join-Path $ReportDir 'qx-offline.md') -Value $md -Encoding UTF8
  }
  $json
  if(-not $result.ok){exit 1}
} finally {
  Pop-Location
  $env:WHALELIFE_ROOT=$oldRoot
}
