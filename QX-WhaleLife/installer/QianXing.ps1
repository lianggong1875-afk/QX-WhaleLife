#Requires -Version 7.4
[CmdletBinding()]
param(
    [ValidateSet('Menu','Start','Tray','Stop','Update','Diagnose','Recover','CleanCache','Backup','InspectBackup','RestoreBackup','RestorePrevious')][string]$Action='Menu',
    [string]$Root,
    [ValidatePattern('^[a-f0-9]{40}$')][string]$Commit,
    [ValidateSet('Stable','Candidate')][string]$Channel='Stable',
    [switch]$PromoteFrom012,
    [switch]$NoShortcut,
    [string]$BackupDirectory,
    [ValidateSet(1,2)][int]$KeepCopies=1,
    [string]$Archive,
    [string]$RestoreTo,
    [string]$PreviousTideCheckout,
    [ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$ArchiveSha256
)
. (Join-Path $PSScriptRoot 'Common.ps1')
. (Join-Path $PSScriptRoot 'Recovery.ps1')
. (Join-Path $PSScriptRoot 'ProfileBackup.ps1')
function Show-ProfileResult($Result,[bool]$Interactive){
    if(!$Interactive){$Result|ConvertTo-Json;return}
    if($Result.ContainsKey('destination')){Write-Host ('已恢复到：'+$Result.destination+'（原资料未动）')}
    elseif($Result.ContainsKey('keep')){Write-Host ('已保存并校验：'+$Result.archive+' · 保留 '+$Result.keep+' 份')}
    else{Write-Host ('已验包：'+$Result.archive+' · 版本 '+$Result.version+' · '+$Result.createdUtc)}
    Write-Host ('{0} 个文件 · 资料 {1:N1} MiB · 压缩包 {2:N1} MiB' -f $Result.files,($Result.bytes/1MB),($Result.archiveBytes/1MB))
    Write-Host ('SHA256：'+$Result.sha256)
    if($Result.ContainsKey('retentionPending') -and $Result.retentionPending){
        Write-Host '新备份已保存且验过，旧副本仍被占用或只读，没有删除。'
    }
}
function Get-LocalDiagnosis($L){
    $state=Get-UpdateFiles $L
    $facts=[ordered]@{
        source=$(try{Confirm-Checkout $L (ProgramPath git)}catch{'未通过'})
        dependencies=$(try{$tools=Dependencies;$tools.NodeVersion+' / .NET 10 / WebView2'}catch{'未通过'})
        host=$(try{FixedUpstream $L (ProgramPath git);'已核对固定版本'}catch{'未通过'})
        installed=$(try{(Get-AppFingerprint $L.App) -ne 'absent'}catch{$false})
        format='未初始化';recovery='无需恢复';runningLock=$false
    }
    $fmt=Join-Path $L.Native 'native-runtime.format'
    NoLinks $fmt
    if(Test-Path -LiteralPath $L.Native){
        $facts.format='未知，保留原件'
        if((Test-Path -LiteralPath $fmt -PathType Leaf) -and [IO.File]::ReadAllText($fmt).Trim() -ceq $script:NativeFormat){$facts.format='V1'}
    }
    if(Test-Path -LiteralPath $state.pending){$facts.recovery='上次更新未提交，请选择恢复'}
    elseif(Test-Path -LiteralPath $state.done){$facts.recovery='新版本已安装，选择恢复完成清理'}
    elseif((Test-Path -LiteralPath $L.Stage) -or (Test-Path -LiteralPath $L.Previous)){$facts.recovery='发现旧版遗留目录，请先检查；未清理'}
    $facts.runningLock=Test-Path -LiteralPath (Join-Path $L.Native 'native-runtime.lock')
    return $facts
}

if(!$IsWindows){Write-Host '本工具只操作 Windows 桌面安装。'; exit 2}
if($PreviousTideCheckout -and $Action -ne 'RestorePrevious'){
    Write-Host '旧版潮汐源码参数只用于退回上一次程序。'
    exit 2
}
$guard=$null
try{
    if($Action -eq 'RestorePrevious' -and (!$Root -or !$Commit -or !$RestoreTo)){
        throw '请指定当前安装目录 -Root、上次程序的完整 SHA -Commit 和独立新目录 -RestoreTo。'
    }
    if(!$Root){
        $repo=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
        if((Split-Path $repo -Leaf) -ieq 'qx-workspace'){$Root=Split-Path $repo -Parent}
        else{$Root='D:\0QX-WhaleLife-Trial'}
    }
    $L=Layout $Root
    $interactiveMenu=$Action -eq 'Menu'
    if($Action -eq 'Menu'){
        Write-Host ("千星  |  "+$L.Root)
        Write-Host '  1  打开千星                  2  更新到已验收的提交'
        Write-Host '  3  本机诊断                  4  恢复上次中断的更新'
        Write-Host '  5  清理可重建的显示缓存      6  以托盘模式打开'
        Write-Host '  7  退出千星及后台            8  备份私人资料（先退出千星）'
        Write-Host '  9  验包并恢复到新目录        0  取消'
        $selection=Read-Host '请选择'
        if($selection -cnotmatch '^[1-9]$'){exit 0}
        $Action=@('Menu','Start','Update','Diagnose','Recover','CleanCache','Tray','Stop','Backup','InspectBackup')[[int]$selection]
    }
    if($Action -in @('Start','Tray','Stop')){
        if($Action -eq 'Stop'){& (Join-Path $PSScriptRoot 'Stop-QX.ps1') -Root $L.Root}
        else{& (Join-Path $PSScriptRoot 'Start-QX.ps1') -Root $L.Root -Tray:($Action -eq 'Tray')}
        exit $LASTEXITCODE
    }
    if($Action -eq 'Update'){
        if(!$Commit -and $interactiveMenu){
            $answer=(Read-Host '输入已验收的 40 位 SHA（留空取消）').Trim()
            if(!$answer){exit 0}
            $Commit=$answer
        }
        if($Commit -cnotmatch '^[a-f0-9]{40}$'){throw '需要已验收的完整 SHA。'}
        $params=@{Root=$L.Root;Apply=$true;NoShortcut=($NoShortcut -or $L.Root -ine 'D:\0QX-WhaleLife-Trial');
            Commit=$Commit;PromoteFrom012=$PromoteFrom012}
        if($PSBoundParameters.ContainsKey('Channel')){$params.Channel=$Channel}
        elseif($interactiveMenu -and !$PromoteFrom012){$params.Channel='Current'}
        & (Join-Path $PSScriptRoot 'Install-QX.ps1') @params
        exit $LASTEXITCODE
    }
    if($Action -eq 'Diagnose'){
        $facts=Get-LocalDiagnosis $L
        $facts|ConvertTo-Json
        if($facts.source -eq '未通过' -or $facts.dependencies -eq '未通过' -or $facts.host -eq '未通过' -or
           !$facts.installed -or $facts.recovery -ne '无需恢复' -or $facts.format.StartsWith('未知')){
            Write-Host '请检查分支、本机依赖及上次更新状态。不会导出配置、聊天、凭据或日志。'
            exit 27
        }
        Write-Host '本机文件和依赖检查通过；未发起模型请求。'
        exit 0
    }
    if(!(Test-Path -LiteralPath $L.Managed -PathType Container)){throw '未找到安装记录。'}
    $path=Join-Path $L.Managed 'install.guard'
    NoLinks $path
    $guard=[IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    if($Action -in @('Backup','RestorePrevious')){
        $state=Get-UpdateFiles $L
        if((Test-Path -LiteralPath $state.pending) -or (Test-Path -LiteralPath $state.done)){throw '请先处理未完成的程序更新，再备份资料。'}
        if($Action -eq 'RestorePrevious'){
            Restore-PreviousDesktop $L $Commit $RestoreTo $PreviousTideCheckout | ConvertTo-Json
        }else{Show-ProfileResult (Invoke-ProfileBackup $L $BackupDirectory $KeepCopies) $interactiveMenu}
    }elseif($Action -in @('InspectBackup','RestoreBackup')){
        if($interactiveMenu -and !$Archive){$Archive=(Read-Host '备份 ZIP 完整路径（留空取消）').Trim();if(!$Archive){exit 0}}
        if(!$Archive){throw '请选择一份千星备份。'}
        if($Action -eq 'RestoreBackup'){
            if(!$RestoreTo -or !$ArchiveSha256){throw '恢复需要新目录与验包后的 SHA256。'}
            Show-ProfileResult (Invoke-ProfileRecovery $L $Archive $RestoreTo $ArchiveSha256) $interactiveMenu
        }else{
            $checked=Invoke-ProfileRecovery $L $Archive
            Show-ProfileResult $checked $interactiveMenu
            if($interactiveMenu -and $checked.compatible){
                $target=(Read-Host '恢复到尚不存在的绝对目录（留空只验包，原资料不变）').Trim()
                if($target){Show-ProfileResult (Invoke-ProfileRecovery $L $Archive $target $checked.sha256) $true}
            }
        }
    }elseif($Action -eq 'Recover'){
        $status=Resolve-UpdateState $L (ProgramPath git)
        $summary=@{
            'nothing-to-recover'='没有待恢复的更新。'
            'rolled-back-incomplete-update'='已撤销中断的版本更换，保留用户数据。'
            'cleaned-committed-update'='新版本已经生效，仅完成上次中断的清理。'
        }
        Receipt $L 'recover' 0 $summary[$status] @{status=$status}
    }elseif($Action -eq 'CleanCache'){
        $count=Clear-QXBrowserCache $L
        Receipt $L 'clean-cache' 0 ("已清理 $count 个可重建显示缓存目录，未清理登录、历史、模型和记忆。") @{directories=$count}
    }
    exit 0
}catch{
    if($Action -eq 'Update' -and $Commit -cnotmatch '^[a-f0-9]{40}$'){Write-Host '操作未执行：需要已验收的 40 位 Git 提交 SHA。'}
    elseif($Action -in @('Backup','InspectBackup','RestoreBackup','RestorePrevious')){Write-Host ('操作未完成：'+$_.Exception.Message)}
    else{Write-Host '操作未能完成。请先关闭千星或等待更新结束，检查安装目录与本机诊断；保留未确认的文件。'}
    exit 28
}finally{
    if($guard){$guard.Dispose()}
}
