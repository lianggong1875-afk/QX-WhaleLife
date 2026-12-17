#Requires -Version 7.4
[CmdletBinding()]
param([string]$Root='D:\0QX-WhaleLife-Trial', [string]$ReportDirectory)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
. (Join-Path (Split-Path $PSScriptRoot -Parent) 'install-v05/Common.ps1')
try {
  $L=Layout $Root
  $formatFile=Join-Path $L.Native 'native-runtime.format'
  $ownerFile=Join-Path $L.Managed 'native-owner-v1'
  function IsMarker([string]$File,[string]$Contents){
    NoLinks $File
    return (Test-Path -LiteralPath $File -PathType Leaf) -and
      ((Get-Item -LiteralPath $File).Length -le 128) -and ([IO.File]::ReadAllText($File).Trim() -ceq $Contents)
  }
  $compatible=(IsMarker $formatFile $script:NativeFormat) -and (IsMarker $ownerFile 'qx-native-v1')
  $lockFile=Join-Path $L.Native 'native-runtime.lock'; NoLinks $lockFile
  $lockPresent=Test-Path -LiteralPath $lockFile
  $result=[ordered]@{mode='inspect-only';nativeV1MarkersAgree=$compatible;lockPresent=$lockPresent;oldDataMigrated=$false;personalFilesRead=$false;
      findings=@('检查标记，不读取配置、SQLite、聊天或历史记录。','升级前在隔离副本验证。锁存在时不得迁移或删除，先正常停止实际窗口。','没有已授权的 DSH/Horon 数据映射；本工具不访问或模拟导入真实数据库。')}
  $json=$result|ConvertTo-Json -Depth 4
  if($ReportDirectory){
    $dir=LocalPath $ReportDirectory;NoLinks $dir
    foreach($protected in @($L.Root,$L.Native,$L.Legacy,$L.Repo,$L.Upstream)){
      if($dir -ieq $protected -or $dir.StartsWith($protected+'\',[StringComparison]::OrdinalIgnoreCase)){
        throw 'Choose a separate report directory, outside the installation root.'
      }
    }
    $null=New-Item -Path $dir -ItemType Directory -Force
    $jsonPath=Join-Path $dir 'migration-inspection.json';$mdPath=Join-Path $dir 'migration-inspection.md'
    NoLinks $jsonPath;NoLinks $mdPath
    if((Test-Path -LiteralPath $jsonPath) -or (Test-Path -LiteralPath $mdPath)){throw 'Choose an empty report destination.'}
    Utf8 $jsonPath $json
    Utf8 $mdPath ("# 迁移静态检查`n`n- 原生 V1 标记：$compatible`n- 原生锁存在：$lockPresent`n- 未读取个人数据，未执行迁移。")
  }
  $json
  if(!$compatible){exit 4}
  if($lockPresent){exit 5}
  exit 0
}catch{
  '{"mode":"inspect-only","ok":false,"reason":"invalid-layout-or-report-path"}'
  exit 2
}
