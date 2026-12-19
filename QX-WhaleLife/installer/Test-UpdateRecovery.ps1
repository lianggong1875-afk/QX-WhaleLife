#Requires -Version 7.4
# Real Git commands and file swaps, with disposable repositories and data only.
[CmdletBinding()]
param()
. (Join-Path $PSScriptRoot 'Common.ps1')
. (Join-Path $PSScriptRoot 'Recovery.ps1')
. (Join-Path $PSScriptRoot 'ProfileBackup.ps1')
$git=ProgramPath git
$sandbox=[IO.Directory]::CreateTempSubdirectory('qx-recovery-').FullName
$testRoot=Join-Path $sandbox '中文 检验'
[void][IO.Directory]::CreateDirectory($testRoot)
if(!$IsWindows){
    # POSIX fixtures replace only the Windows drive syntax check.
    function LocalPath([string]$Path){
        $normalized=[IO.Path]::GetFullPath($Path)
        if($normalized -cne $testRoot -and !$normalized.StartsWith($testRoot+'/',[StringComparison]::Ordinal)){throw 'Outside disposable root.'}
        return $normalized
    }
}
function Check([bool]$Condition,[string]$Why){if(!$Condition){throw $Why}}
function MustRefuse([scriptblock]$Action,[string]$Why){
    try { & $Action | Out-Null } catch { return }
    throw ("Did not refuse: "+$Why)
}
function Repository([string[]]$Words){
    return (Capture $git (@('-C',$L.Repo)+$Words) ('Git '+$Words[0]+' failed.'))
}
function FakeApp([string]$Location,[string]$Version){
    CreateOwned $Location
    Utf8 (Join-Path $Location $script:Exe) $Version
    Utf8 (Join-Path $Location 'install.json') (@{data=$L.Native;webView=(Join-Path $L.Native 'webview-profile')}|ConvertTo-Json -Compress)
}
$passes=@()
$previousEncoding=[Console]::OutputEncoding
try {
    # Git emits the synthetic Chinese remote path in UTF-8 even without a console.
    [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
    $L=Layout $testRoot
    $pwsh=ProgramPath pwsh
    $missing=@(& $pwsh -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'Install-QX.ps1') -Root $L.Root -Channel Candidate -NoShortcut -Apply 2>&1)
    Check ($LASTEXITCODE -eq 10 -and ($missing -join ' ') -like '*preflight*' -and !(Test-Path -LiteralPath $L.Managed)) 'Unpinned installer did not refuse before writes.'
    $passes+='unpinned-entry-refused'
    foreach($path in @($L.Managed,$L.Repo,$L.Native)){[void][IO.Directory]::CreateDirectory($path)}
    $marker=Join-Path $L.Native 'history.sqlite'
    Utf8 $marker 'synthetic-user-history'
    Utf8 (Join-Path $L.Managed 'native-owner-v1') 'qx-native-v1'
    $null=Repository @('init','-q','-b',$script:StableBranch)
    $null=Repository @('remote','add','origin',$script:Origin)
    $null=Repository @('config','user.name','Test Fixture')
    $null=Repository @('config','user.email','synthetic@example.invalid')
    $null=Repository @('config','commit.gpgsign','false')
    $null=Repository @('config','core.autocrlf','false')
    $source=Join-Path $L.Repo '版本.txt'
    $ignoredApply=Join-Path $L.Repo '候选 资料.cache'
    $ignoredRestore=Join-Path $L.Repo '历史 资料.cache'
    [void][IO.Directory]::CreateDirectory($L.Project)
    Utf8 (Join-Path $L.Project 'desktop-release.json') (@{updateChannel=$script:StableBranch}|ConvertTo-Json -Compress)
    $null=Repository @('add','--','QX-WhaleLife/desktop-release.json')
    foreach($rev in @('old','new')){
        Utf8 $source $rev
        if($rev -ceq 'old'){
            Utf8 $ignoredRestore 'tracked-by-old'
            $null=Repository @('add','--',(Split-Path -Leaf $ignoredRestore))
        }else{
            $null=Repository @('rm','-q','--',(Split-Path -Leaf $ignoredRestore))
            Utf8 $ignoredApply 'tracked-by-candidate'
            $null=Repository @('add','--',(Split-Path -Leaf $ignoredApply))
        }
        $null=Repository @('add','--','版本.txt')
        $null=Repository @('commit','-q','-m',$rev)
        if($rev -ceq 'old'){$old=(Confirm-Checkout $L $git).commit}else{$target=(Confirm-Checkout $L $git).commit}
    }
    Utf8 (Join-Path $L.Repo '.git/info/exclude') ((Split-Path -Leaf $ignoredApply)+"`n"+(Split-Path -Leaf $ignoredRestore)+"`n")
    $null=Repository @('reset','--keep',$old)
    $sourceOld=Confirm-Checkout $L $git
    if($IsWindows -and $env:WHALELIFE_ROOT){
        # Exercise menu 2 through Git's fetch arguments, with transport deliberately disabled.
        $null=Capture $git @('clone','-q','--local','--no-hardlinks','--no-tags',$env:WHALELIFE_ROOT,$L.Upstream) 'Cannot copy pinned host.'
        $modules=Join-Path $env:WHALELIFE_ROOT 'node_modules'
        Assert-NoTreeLinks $modules
        Copy-Item -LiteralPath $modules -Destination (Join-Path $L.Upstream 'node_modules') -Recurse
        $trace=$env:GIT_TRACE2_EVENT; $protocols=$env:GIT_ALLOW_PROTOCOL
        try {
            $env:GIT_ALLOW_PROTOCOL='none'
            $menu=Join-Path $PSScriptRoot 'QianXing.ps1'
            $env:GIT_TRACE2_EVENT=Join-Path $sandbox 'menu-invalid-sha.jsonl'
            foreach($inputSha in @('','  ','not-a-sha')){
                $expected=if($inputSha.Trim()){28}else{0}
                @('2',$inputSha) | & $pwsh -NoProfile -File $menu -Root $L.Root 2>&1 | Out-Null
                Check ($LASTEXITCODE -eq $expected -and !(Test-Path -LiteralPath $env:GIT_TRACE2_EVENT)) 'Blank/invalid menu SHA unexpectedly entered the update.'
            }
            & $pwsh -NoProfile -NonInteractive -File $menu -Root $L.Root -Action Update -Commit 'not-a-sha' 2>&1 | Out-Null
            Check ($LASTEXITCODE -eq 1 -and !(Test-Path -LiteralPath $env:GIT_TRACE2_EVENT)) 'Invalid command-line SHA was not rejected at argument binding.'
            $passes+='menu-cancel-and-invalid-sha'
            foreach($channel in 'Stable','Candidate'){
                if($channel -eq 'Candidate'){$null=Repository @('switch','-c',$script:CandidateBranch)}
                $here=Confirm-Checkout $L $git
                $env:GIT_TRACE2_EVENT=Join-Path $sandbox "menu-$channel.jsonl"
                $out=@('2',$target) | & $pwsh -NoProfile -File $menu -Root $L.Root 2>&1
                Check ($LASTEXITCODE -eq 10 -and ($out -join ' ') -like '*Failed at fetch fixed target*') "Menu update failed before fetch: $channel"
                $fetch=@(Get-Content -LiteralPath $env:GIT_TRACE2_EVENT | ConvertFrom-Json -AsHashtable |
                    Where-Object {$_.event -eq 'start' -and $_.argv -ccontains 'fetch'})
                $env:GIT_TRACE2_EVENT=$trace
                Check ($fetch.Count -eq 1 -and $fetch[0].argv[-1] -ceq "refs/heads/$($here.branch):refs/remotes/origin/$($here.branch)") "Menu selected a different channel: $channel"
                $after=Confirm-Checkout $L $git
                Check ($after.branch -ceq $here.branch -and $after.commit -ceq $here.commit) 'Offline menu attempt moved the checkout.'
                $passes+="menu-stays-$channel"
            }
        } finally {$env:GIT_TRACE2_EVENT=$trace; $env:GIT_ALLOW_PROTOCOL=$protocols}
        $null=Repository @('switch',$script:StableBranch)
        $null=Repository @('branch','-d',$script:CandidateBranch)
    }
    # A new install has no previous program. Interrupt just after the swap.
    $tx=Start-UpdateState $L $sourceOld $target $script:StableBranch $old
    CreateOwned $L.Stage
    $artifact=Join-Path $L.Stage 'artifact'
    FakeApp $artifact 'new'
    $tx.candidate=Get-AppFingerprint $artifact
    Save-UpdateState $L $tx
    Set-UpdateTarget $L $git $tx
    [IO.Directory]::Move($artifact,$L.App)
    Check ((Resolve-UpdateState $L $git) -ceq 'rolled-back-incomplete-update') 'First install rollback not reported.'
    Check (!(Test-Path -LiteralPath $L.App) -and (Confirm-Checkout $L $git).commit -ceq $old) 'First install left uncommitted files.'
    Check ([IO.File]::ReadAllText($marker) -ceq 'synthetic-user-history') 'First install modified owner data.'
    $passes+='first-install'
    FakeApp $L.App 'old'
    $oldHash=Get-AppFingerprint $L.App
    $files=Get-UpdateFiles $L
    foreach($phase in @('before-build','built','moved-old','advanced','candidate-live','dirty','ignored-on-rollback','schema1','modified-backup','busy','completed')){
        $tx=Start-UpdateState $L $sourceOld $target $script:StableBranch $old
        CreateOwned $L.Stage
        $artifact=Join-Path $L.Stage 'artifact'
        FakeApp $artifact 'new'
        if($phase -ne 'before-build'){
            $tx.candidate=Get-AppFingerprint $artifact
            Save-UpdateState $L $tx
            if($phase -ne 'built'){
                [IO.Directory]::Move($L.App,$L.Previous)
                if($phase -ne 'moved-old'){
                    Set-UpdateTarget $L $git $tx
                    if($phase -ne 'advanced'){
                        [IO.Directory]::Move($artifact,$L.App)
                        if($phase -eq 'completed'){[IO.File]::Move($files.pending,$files.done)}
                    }
                }
            }
        }
        if($phase -eq 'dirty'){
            Utf8 $source 'private-work'
            MustRefuse { Resolve-UpdateState $L $git } 'local Git changes'
            Check ([IO.File]::ReadAllText($source) -ceq 'private-work') 'Source overwritten.'
            Utf8 $source 'new'
            # Identical bytes, different timestamp. Do not depend on the filesystem clock tick.
            [IO.File]::SetLastWriteTimeUtc($source,[datetime]'2024-01-01T00:00:00Z')
        }
        if($phase -eq 'ignored-on-rollback'){
            Utf8 $ignoredRestore 'private-ignored-output'
            Check (@(Repository @('status','--porcelain','--untracked-files=all')).Count -eq 0) 'Fixture file is not ignored.'
            MustRefuse { Resolve-UpdateState $L $git } 'local ignored data would be overwritten by source recovery'
            Check ((Confirm-Checkout $L $git).commit -ceq $target -and [IO.File]::ReadAllText($ignoredRestore) -ceq 'private-ignored-output' -and
                (Get-AppFingerprint $L.App) -ceq $tx.candidate -and (Get-AppFingerprint $L.Previous) -ceq $oldHash) 'Rollback overwrote an ignored local file or moved program files.'
            [IO.File]::Delete($ignoredRestore)
        }
        if($phase -eq 'schema1'){
            $tx.schema=1; $tx.Remove('sourceBranch'); $tx.Remove('targetBranch'); $tx.Remove('targetBefore')
            Save-UpdateState $L $tx
            $null=Repository @('switch','-c',$script:CandidateBranch,$target)
            MustRefuse { Resolve-UpdateState $L $git } 'schema-1 receipt must not rewind another branch at the same SHA'
            Check ((Confirm-Checkout $L $git).commit -ceq $target -and (Get-AppFingerprint $L.App) -ceq $tx.candidate) 'Legacy recovery moved checkouts or programs on the wrong branch.'
            $null=Repository @('switch',$script:StableBranch)
            $null=Repository @('branch','-D',$script:CandidateBranch)
            $passes+='schema1-wrong-branch-refused'
        }
        if($phase -eq 'modified-backup'){
            $unexpected=Join-Path $L.Previous 'owner-note.txt'
            Utf8 $unexpected 'keep'
            MustRefuse { Resolve-UpdateState $L $git } 'unexpected previous contents'
            Check ((Test-Path -LiteralPath $unexpected) -and (Test-Path -LiteralPath $L.App)) 'Conflicting app or previous files removed.'
            [IO.File]::Delete($unexpected)
        }
        if($phase -eq 'busy'){
            $lock=Join-Path $L.Native 'native-runtime.lock'
            Utf8 $lock 'busy'
            MustRefuse {Resolve-UpdateState $L $git} 'running runtime'
            Check (Test-Path -LiteralPath $lock) 'Live ownership lock cleared.'
            [IO.File]::Delete($lock)
        }
        $result=Resolve-UpdateState $L $git
        if($phase -eq 'completed'){
            Check ($result -ceq 'cleaned-committed-update' -and (Confirm-Checkout $L $git).commit -ceq $target -and (Get-AppFingerprint $L.App) -ceq $tx.candidate) 'Committed version did not survive.'
            $current=Confirm-Checkout $L $git
            $fixturePin = 'a' * 40
            MustRefuse { Confirm-PreviousUpdate $L $current $old $fixturePin $fixturePin } 'unpinned recovery journal'
            $tx.schema=1; $tx.Remove('sourceBranch'); $tx.Remove('targetBranch'); $tx.Remove('targetBefore')
            Utf8 $files.done ($tx|ConvertTo-Json -Compress)
            Check ((Resolve-UpdateState $L $git) -ceq 'cleaned-committed-update') 'A completed schema 1 journal could not be finalized.'
            MustRefuse { Confirm-PreviousUpdate $L $current $old $fixturePin $fixturePin } 'unpinned schema 1 journal'
            $passes+='schema1-recovery-only'

            $withoutJournal=Join-Path $L.Managed 'fixture-saved-proof.json'
            [IO.File]::Move($files.committed,$withoutJournal)
            $success=Join-Path $L.Report 'install.json'
            [void][IO.Directory]::CreateDirectory($L.Report)
            $report=@{operation='install';exitCode=0;facts=@{previous=$old;commit=$target;committed=$true;upstream=$fixturePin}}
            Utf8 $success ($report|ConvertTo-Json -Compress)
            MustRefuse { Confirm-PreviousUpdate $L $current $old $fixturePin $fixturePin } 'legacy success report only'
            [IO.File]::Move($withoutJournal,$files.committed)
            $record=Read-UpdateRecord $L $files.committed
            $record.oldPin=$fixturePin
            $record.targetPin=$fixturePin
            Write-UpdateRecord $files.committed $record
            Confirm-PreviousUpdate $L $current $old $fixturePin $fixturePin
            MustRefuse { Confirm-PreviousUpdate $L $current $old $fixturePin ('b' * 40) } 'wrong previous host pin'
            $passes+='one-pinned-previous-proof'
        }else{
            Check ($result -ceq 'rolled-back-incomplete-update' -and (Confirm-Checkout $L $git).commit -ceq $old -and (Get-AppFingerprint $L.App) -ceq $oldHash) ("Incorrect rollback: "+$phase)
        }
        Check ((Resolve-UpdateState $L $git) -ceq 'nothing-to-recover') 'Not idempotent.'
        Check ([IO.File]::ReadAllText($marker) -ceq 'synthetic-user-history') 'User data changed.'
        $passes+=$phase
    }
    $remote=Join-Path $testRoot '本地 远程.git'
    $null=Capture $git @('init','-q','--bare',$remote) 'Could not create disposable remote.'
    $script:Origin=$remote
    $null=Repository @('remote','set-url','origin',$remote)
    $null=Repository @('commit','--allow-empty','-q','-m','exists after the independently reviewed target')
    $tip=(Confirm-Checkout $L $git).commit
    $branch=$script:CandidateBranch
    $null=Repository @('push','-q','origin',("${tip}:refs/heads/$branch"))
    $tree=(Repository @('show','-s','--format=%T',$old)).Trim()
    $divergent=(Repository @('commit-tree',$tree,'-p',$old,'-m','keep local branch history')).Trim()
    MustRefuse { Get-UpdateSource $L $git $branch } 'switch without explicit channel selection'
    $script:Legacy012=$old
    $null=Repository @('switch','-c',$script:LegacyBranch,$old)
    MustRefuse { Get-UpdateSource $L $git $branch -NamedChannel } '0.12 switch without explicit promotion'
    MustRefuse { Get-UpdateSource $L $git $null -NamedChannel -PromoteFrom012 } 'legacy branch is not its own release channel'
    $sourceOld=Get-UpdateSource $L $git $branch -NamedChannel -PromoteFrom012
    Check ($sourceOld.branch -ceq $script:LegacyBranch -and $sourceOld.commit -ceq $old) 'Synthetic 0.12 source not found.'
    Confirm-FetchedTarget $L $git $old $target $branch
    Check ((Repository @('rev-parse',"refs/remotes/origin/$branch")).Trim() -ceq $tip) 'Fixture remote did not advance past the requested commit.'
    MustRefuse { Confirm-FetchedTarget $L $git $old $divergent $branch } 'SHA is not in the selected channel'
    MustRefuse { Confirm-FetchedTarget $L $git $tip $target $branch } 'reviewed SHA would downgrade the checkout'
    $passes+='pinned-commit-behind-tip'
    $null=Repository @('branch',$branch,$divergent)
    MustRefuse { Get-TargetBefore $L $git $sourceOld $target $branch } 'divergent local destination'
    Check ((Get-LocalBranchHead $L $git $branch) -ceq $divergent) 'Divergent local branch was changed.'
    $null=Repository @('branch','-D',$branch)
    $elsewhere=Join-Path $testRoot '另一 检出'
    $null=Repository @('worktree','add','-q','-b',$branch,$elsewhere,$old)
    MustRefuse { Get-TargetBefore $L $git $sourceOld $target $branch } 'destination checked out in another worktree'
    $null=Repository @('worktree','remove',$elsewhere)
    $null=Repository @('branch','-D',$branch)
    $passes+='diverged-and-other-worktree-refused'
    Utf8 $source 'uncommitted-owner-edit'
    MustRefuse { Get-UpdateSource $L $git $branch -NamedChannel -PromoteFrom012 } 'dirty tracked checkout'
    Check ([IO.File]::ReadAllText($source) -ceq 'uncommitted-owner-edit') 'Update preflight touched local edit.'
    Utf8 $source 'old'
    $untracked=Join-Path $L.Repo '仅本地记录.txt'
    Utf8 $untracked 'untracked-owner-record'
    MustRefuse { Get-UpdateSource $L $git $branch -NamedChannel -PromoteFrom012 } 'untracked owner records'
    Check ([IO.File]::ReadAllText($untracked) -ceq 'untracked-owner-record') 'Update preflight touched untracked content.'
    [IO.File]::Delete($untracked)
    $passes+='local-edits-preserved'
    Utf8 (Join-Path $L.App $script:Exe) 'old'
    Check ((Get-AppFingerprint $L.App) -ceq $oldHash) 'Cross-branch baseline program differs.'
    foreach($phase in @('new-branch-rollback','existing-branch-switch-interrupted','existing-branch-rollback',
        'ignored-collision-new-branch','ignored-collision-existing-branch','branch-moved-refused','completed-candidate')){
        $existing=$phase -cin @('existing-branch-switch-interrupted','existing-branch-rollback','ignored-collision-existing-branch')
        if($existing){$null=Repository @('branch',$branch,$old)}
        $before=Get-TargetBefore $L $git $sourceOld $target $branch
        $tx=Start-UpdateState $L $sourceOld $target $branch $before
        CreateOwned $L.Stage
        $artifact=Join-Path $L.Stage 'artifact'
        FakeApp $artifact 'reviewed-candidate'
        $tx.candidate=Get-AppFingerprint $artifact
        Save-UpdateState $L $tx
        [IO.Directory]::Move($L.App,$L.Previous)
        if($phase.StartsWith('ignored-')){
            Utf8 $ignoredApply 'private-file'
            MustRefuse { Set-UpdateTarget $L $git $tx } 'apply would overwrite an ignored local file'
            Check ([IO.File]::ReadAllText($ignoredApply) -ceq 'private-file') 'Update overwrote ignored local file.'
        }elseif($phase -ceq 'existing-branch-switch-interrupted'){
            $null=Repository @('switch','--no-overwrite-ignore',$branch)
        }else{
            Set-UpdateTarget $L $git $tx
            [IO.Directory]::Move($artifact,$L.App)
        }
        if($phase -ceq 'branch-moved-refused'){
            $null=Repository @('update-ref',"refs/heads/$script:LegacyBranch",$divergent,$old)
            MustRefuse { Resolve-UpdateState $L $git } 'legacy branch moved after cutover'
            Check ((Get-AppFingerprint $L.App) -ceq $tx.candidate -and (Get-AppFingerprint $L.Previous) -ceq $oldHash) 'Recovery moved program despite branch conflict.'
            $null=Repository @('update-ref',"refs/heads/$script:LegacyBranch",$old,$divergent)
        }
        if($phase -ceq 'completed-candidate'){[IO.File]::Move($files.pending,$files.done)}
        $result=Resolve-UpdateState $L $git
        $head=Confirm-Checkout $L $git
        Check ((Get-LocalBranchHead $L $git $script:LegacyBranch) -ceq $old) 'Old acceptance branch was advanced.'
        if($phase -ceq 'completed-candidate'){
            Check ($result -ceq 'cleaned-committed-update' -and $head.branch -ceq $branch -and $head.commit -ceq $target -and
                (Get-AppFingerprint $L.App) -ceq $tx.candidate) 'Requested candidate did not survive cleanup.'
        }else{
            Check ($result -ceq 'rolled-back-incomplete-update' -and $head.branch -ceq $sourceOld.branch -and $head.commit -ceq $old -and
                (Get-AppFingerprint $L.App) -ceq $oldHash -and (Get-LocalBranchHead $L $git $branch) -ceq $before) ('Failed to restore both branch refs and old app: '+$phase)
            if($existing){$null=Repository @('branch','-D',$branch)}
        }
        if($phase.StartsWith('ignored-')){
            Check ([IO.File]::ReadAllText($ignoredApply) -ceq 'private-file') 'Recovery touched ignored local file.'
            [IO.File]::Delete($ignoredApply)
        }
        Check ((Resolve-UpdateState $L $git) -ceq 'nothing-to-recover' -and [IO.File]::ReadAllText($marker) -ceq 'synthetic-user-history') 'Repeating recovery changed owner data.'
        $passes+='012-'+$phase
    }
    $null=Repository @('update-ref',"refs/heads/$script:StableBranch",$target,$tip)
    foreach($destinationBranch in @($script:CandidateBranch,$script:StableBranch)){
        $active=Confirm-Checkout $L $git
        $before=Get-TargetBefore $L $git $active $target $destinationBranch
        $tx=Start-UpdateState $L $active $target $destinationBranch $before
        CreateOwned $L.Stage
        FakeApp (Join-Path $L.Stage 'artifact') "rebuilt-$destinationBranch"
        Commit-UpdateState $L @{Git=$git;Node='fixture-node.exe'} $tx
        Check ($tx.prior -cne $tx.candidate) 'Fixture did not change the program fingerprint.'
        Check ((Resolve-UpdateState $L $git) -ceq 'cleaned-committed-update') 'Reinstall could not finalize.'
        Confirm-PreviousUpdate $L (Confirm-Checkout $L $git) $old $fixturePin $fixturePin
        $passes+=if($active.branch -ceq $destinationBranch){'same-sha-reinstall-keeps-proof'}else{'same-sha-channel-switch-keeps-proof'}
    }
    $confirmed=[IO.File]::ReadAllText($files.committed)
    $current=Confirm-Checkout $L $git
    Utf8 (Join-Path $L.App 'changed-locally.txt') 'different local program'
    $tx=Start-UpdateState $L $current $target $current.branch $target
    CreateOwned $L.Stage
    FakeApp (Join-Path $L.Stage 'artifact') 'rebuilt-from-unrecognized-app'
    Commit-UpdateState $L @{Git=$git;Node='fixture-node.exe'} $tx
    Check ((Resolve-UpdateState $L $git) -ceq 'cleaned-committed-update') 'Reinstall of altered app did not finalize.'
    Check ([IO.File]::ReadAllText($files.committed) -ceq $confirmed) 'An altered app was adopted as the previous verified install.'
    MustRefuse {Confirm-PreviousUpdate $L $current $old $fixturePin $fixturePin} 'fingerprint mismatch must not be waived by subsequent rebuilding'
    $passes+='same-sha-unverified-app-keeps-old-proof'
    $cacheRoot=Join-Path $L.Native 'webview-profile/EBWebView/Default'
    $cache=Join-Path $cacheRoot 'Cache'
    [void][IO.Directory]::CreateDirectory($cache)
    Utf8 (Join-Path $cache 'index') 'cache-only'
    Utf8 (Join-Path $cacheRoot 'Cookies') 'stay-signed-in'
    if(!$IsWindows){
        $link=Join-Path $cache 'bad-link'
        [void][IO.File]::CreateSymbolicLink($link,$marker)
        MustRefuse {Clear-QXBrowserCache $L} 'link to real data'
        [IO.File]::Delete($link)
        $passes+='cache-symlink-refused'
    }
    Check ((Clear-QXBrowserCache $L) -eq 1 -and !(Test-Path -LiteralPath $cache)) 'Cache not removed.'
    Check ([IO.File]::ReadAllText((Join-Path $cacheRoot 'Cookies')) -ceq 'stay-signed-in') 'Login state touched.'
    Check ([IO.File]::ReadAllText($marker) -ceq 'synthetic-user-history') 'History changed.'
    $passes+='owned-cache-only'
    [ordered]@{ok=$true;platform=[Environment]::OSVersion.Platform.ToString();synthetic=$true;git='local-only';passes=$passes}|ConvertTo-Json -Compress
} finally {
    [Console]::OutputEncoding=$previousEncoding
    if($sandbox -and [IO.Path]::GetFileName($sandbox).StartsWith('qx-recovery-')){
        Remove-Item -LiteralPath $sandbox -Recurse -Force
    }
}
