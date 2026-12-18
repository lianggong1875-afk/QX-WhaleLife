#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$WhaleLife,
    [ValidateSet('Full','World','Memory','LifeSimulation','Plugins')][string]$Suite='Full',
    [string]$Root='D:\0QX-WhaleLife-Trial',
    [ValidateRange(1,3)][int]$Runs=3,
    [string]$ReportDirectory,
    [string]$Python,
    [string]$Chromium,
    [switch]$InstallAfterPass,
    [ValidatePattern('^[a-f0-9]{40}$')][string]$Commit
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$original=$env:WHALELIFE_ROOT
Push-Location -LiteralPath (Split-Path $PSScriptRoot -Parent)
try{
    $node=(Get-Command node -ErrorAction Stop).Source
    $pwsh=(Get-Command pwsh -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $env:WHALELIFE_ROOT=(Resolve-Path -LiteralPath $WhaleLife).Path
    if($InstallAfterPass -and ($Suite -ne 'Full' -or !$Commit)){
        throw 'Use Full and an exact commit for optional isolated installation.'
    }
    if($InstallAfterPass){
        $git=(Get-Command git -ErrorAction Stop).Source
        $testCommit=(& $git rev-parse HEAD).Trim()
        if($LASTEXITCODE -ne 0 -or $testCommit -cne $Commit -or @(& $git status --porcelain --untracked-files=all).Count){
            throw 'The tested checkout must be clean and pinned to the deployment commit.'
        }
    }
    $report=[ordered]@{mode=$Suite;workspace='isolated-fixtures-only';runs=@();benchmark=$null;simulation=$null;
        installer='not-run';winDesktop='not-run';sourceExport='not-run';ok=$false}
    $temp=[IO.Directory]::CreateTempSubdirectory('qx-acceptance-')
    if($Suite -eq 'Full'){
        Write-Host '运行 Node 离线回归及已配置的浏览器验收。'
        $argsOld=@('-NoProfile','-NonInteractive','-File',(Join-Path $PWD 'install-v05/Test-QX-Offline.ps1'),
            '-WhaleLife',$env:WHALELIFE_ROOT,'-Runs',$Runs,'-ReportDir',$temp.FullName)
        if($Python){$argsOld+=@('-Python',$Python)}
        if($Chromium){$argsOld+=@('-Chromium',$Chromium)}
        $null=& $pwsh @argsOld
        if($LASTEXITCODE -ne 0){throw 'Offline regression did not pass. Check the prior progress line or run Test-QX-Offline separately.'}
        $report.runs=(Get-Content -LiteralPath (Join-Path $temp.FullName 'qx-offline.json') -Raw|ConvertFrom-Json).runs
    }
    $checks=@()
    if($Suite -eq 'World'){$checks=@('world-v06.test.mjs')}
    if($Suite -eq 'Memory'){$checks=@('memory-v06/lifecycle.test.mjs')}
    if($Suite -eq 'Plugins'){$checks=@('runtime-tools/tools.test.mjs')}
    if($checks.Count){
        foreach($n in 1..$Runs){
            Write-Host "第 ${n} / $Runs 轮：$Suite"
            $out=& $node --test --test-concurrency=1 --test-reporter=tap @checks
            if($LASTEXITCODE -ne 0){throw 'Selected Node test failed.'}
            $row=[ordered]@{round=$n;exitCode=0}
            foreach($key in @('tests','pass','fail','skipped')){
                $found=[regex]::Match(($out -join "`n"),("(?m)^# "+$key+" (\d+)\s*$"))
                if(!$found.Success){throw 'Invalid Node test summary.'}
                $row[$key]=[int]$found.Groups[1].Value
            }
            if($row.tests -le 0 -or $row.fail -ne 0){throw 'No passing test evidence.'}
            $report.runs+=@($row)
        }
    }
    if($Suite -in @('Full','Memory')){
        Write-Host '运行合成语料的记忆算法对比。'
        $metrics=& $node memory-v06/benchmark.mjs
        if($LASTEXITCODE -ne 0){throw 'Memory benchmark failed.'}
        $report.benchmark=($metrics -join "`n")|ConvertFrom-Json
    }
    if($Suite -in @('Full','World','LifeSimulation')){
        Write-Host '运行 7 / 30 / 180 / 365 天合成生活模拟。'
        $metrics=& $node world-v06.sim.mjs
        if($LASTEXITCODE -ne 0){throw 'Life simulation failed.'}
        $report.simulation=($metrics -join "`n")|ConvertFrom-Json
    }
    if($Suite -in @('Full','Plugins')){
        Write-Host '在带中文和空格路径的合成目录验证插件源码导出。'
        $metrics=& $pwsh -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'Test-QX-PluginSources.ps1')
        if($LASTEXITCODE -ne 0){throw 'Source export tests failed.'}
        $report.sourceExport=($metrics -join "`n")|ConvertFrom-Json
    }
    if($InstallAfterPass){
        # Combined acceptance never claims the shared production shortcut.
        # It must not deploy over the known production layout.
        if(!$IsWindows -or [IO.Path]::GetFullPath($Root).TrimEnd('\') -ieq 'D:\0QX-WhaleLife-Trial'){
            throw 'Combined run only supports a disposable non-default Windows root.'
        }
        Write-Host '部署到独立根目录，保留现有快捷方式。'
        & $pwsh -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'Install-QX.ps1') -Root $Root -Commit $Commit -Apply -NoShortcut
        if($LASTEXITCODE -ne 0){throw 'Isolated install did not finish.'}
        $report.installer='isolated-no-shortcut-passed'
        & $pwsh -NoProfile -NonInteractive -File (Join-Path $PWD 'install-v05/Test-QX-Desktop.ps1') -Root $Root -Rounds $Runs
        if($LASTEXITCODE -ne 0){throw 'Native desktop did not pass all requested rounds.'}
        $report.winDesktop='isolated-smoke-passed'
    }
    $report.ok=$true
    $json=$report|ConvertTo-Json -Depth 20
    if($ReportDirectory){
        if(![IO.Path]::IsPathFullyQualified($ReportDirectory)){throw 'Report directory must be absolute.'}
        # Refuse to overwrite an existing report or follow a reparse point.
        $destination=[IO.Path]::GetFullPath($ReportDirectory)
        for($cursor=$destination;$cursor;$cursor=[IO.Path]::GetDirectoryName($cursor)){
            $item=Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
            if($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Report path contains a link.'}
        }
        $null=New-Item -ItemType Directory -Path $destination -Force
        $jsonPath=Join-Path $destination 'qx-0.6-acceptance.json'
        $mdPath=Join-Path $destination 'qx-0.6-acceptance.md'
        if((Test-Path -LiteralPath $jsonPath) -or (Test-Path -LiteralPath $mdPath)){throw 'Choose a fresh report destination.'}
        $summary=@('# 千星 0.6 验收','',"- 范围：$Suite","- Windows 装机：$($report.installer)","- Windows 桌面：$($report.winDesktop)",
            '- 所有模型、浏览和绘画数据都是离线合成夹具。未配置的路径不计入通过。')
        foreach($row in $report.runs){
            $browser=if($row.PSObject.Properties['nativeBrowser']){$row.nativeBrowser}else{'not-run'}
            $summary+="- 回归 $($row.round)：通过 $($row.pass) / $($row.tests)，跳过 $($row.skipped)，浏览器 $browser"
        }
        foreach($item in @(@{p=$jsonPath;v=$json},@{p=$mdPath;v=$summary -join "`n"})){
            $stream=[IO.File]::Open($item.p,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
            try{
                $bytes=[Text.Encoding]::UTF8.GetBytes($item.v);$stream.Write($bytes,0,$bytes.Length)
            } finally {$stream.Dispose()}
        }
    }
    $json
    exit 0
} catch{
    '{"ok":false,"reason":"acceptance-incomplete","detail":"Review the last progress step. Production data was not read."}'
    exit 1
} finally{
    if((Get-Variable temp -ErrorAction SilentlyContinue) -and $temp){$temp.Delete($true)}
    $env:WHALELIFE_ROOT=$original
    Pop-Location
}
