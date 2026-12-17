#Requires -Version 7.4
# No source revision is inferred from a directory name or a stale success receipt.
# All mutations below run with the caller's exclusive install.guard held.
function Confirm-Checkout($L,[string]$Git) {
    $origin=(Capture $Git @('-C',$L.Repo,'remote','get-url','origin') 'Cannot verify checkout origin.').Trim().TrimEnd('/')
    if ($origin -ine $script:Origin -and $origin -ine $script:Origin.Substring(0,$script:Origin.Length-4)) {throw 'Unexpected repository origin.'}
    $branch=(Capture $Git @('-C',$L.Repo,'branch','--show-current') 'Cannot read active branch.').Trim()
    if ($branch -cnotin @($script:StableBranch,$script:CandidateBranch,$script:LegacyBranch)) {throw 'Unexpected repository branch.'}
    if (@(Capture $Git @('-C',$L.Repo,'status','--porcelain','--untracked-files=all') 'Cannot verify checkout.').Count) {throw 'Checkout has local changes. They were not altered.'}
    $head=(Capture $Git @('-C',$L.Repo,'rev-parse','HEAD') 'Cannot read checkout revision.').Trim()
    if ($head -cnotmatch '^[a-f0-9]{40}$') {throw 'Missing repository revision.'}
    return @{branch=$branch;commit=$head}
}

function Get-LocalBranchHead($L,[string]$Git,[string]$Branch) {
    $ref="refs/heads/$Branch"
    $rows=@(Capture $Git @('-C',$L.Repo,'for-each-ref','--format=%(refname) %(objectname)',$ref) 'Cannot check local update branch.')
    foreach($row in $rows){if($row.StartsWith($ref+' ',[StringComparison]::Ordinal)){return $row.Substring($ref.Length+1)}}
    return 'absent'
}

function Get-UpdateSource($L,[string]$Git,[string]$Branch,[switch]$NamedChannel,[switch]$PromoteFrom012) {
    $head=Confirm-Checkout $L $Git
    if($head.branch -ceq $script:LegacyBranch){
        if(!$Branch -or !$PromoteFrom012 -or $head.commit -cne $script:Legacy012){
            throw 'Switching from the old acceptance branch requires -PromoteFrom012 and the exact 0.12.0 baseline.'
        }
    }elseif($head.branch -cne $Branch -and !$NamedChannel){
        throw 'Select the desired channel explicitly to change branches.'
    }
    return $head
}

function Confirm-FetchedTarget($L,[string]$Git,[string]$Old,[string]$Target,[string]$Branch) {
    $remote="refs/remotes/origin/$Branch"
    $null=Capture $Git @('-C',$L.Repo,'fetch','--no-tags','--no-write-fetch-head','origin',("refs/heads/${Branch}:$remote")) 'Cannot fetch the selected QX channel.'
    # A branch may advance after review. The reviewed SHA must remain in its history.
    $null=Capture $Git @('-C',$L.Repo,'merge-base','--is-ancestor',$Target,$remote) 'Requested commit is not on the fetched channel.'
    $null=Capture $Git @('-C',$L.Repo,'merge-base','--is-ancestor',$Old,$Target) 'Requested update is not a fast-forward.'
}

function Assert-BranchAvailable($L,[string]$Git,[string]$Branch) {
    if(@(Capture $Git @('-C',$L.Repo,'worktree','list','--porcelain') 'Cannot verify checkout ownership.') -ccontains "branch refs/heads/$Branch"){
        throw 'Destination branch is checked out in another worktree.'
    }
}

function Get-TargetBefore($L,[string]$Git,$Old,[string]$Target,[string]$Branch) {
    if($Old.branch -ceq $Branch){return $Old.commit}
    $before=Get-LocalBranchHead $L $Git $Branch
    if($before -cne 'absent'){
        $null=Capture $Git @('-C',$L.Repo,'merge-base','--is-ancestor',$before,$Target) 'Local destination branch cannot be fast-forwarded.'
        Assert-BranchAvailable $L $Git $Branch
    }
    return $before
}

function Set-UpdateTarget($L,[string]$Git,$State) {
    $head=Confirm-Checkout $L $Git
    if($head.branch -cne $State.sourceBranch -or $head.commit -cne $State.old -or
        (Get-TargetBefore $L $Git $head $State.target $State.targetBranch) -cne $State.targetBefore){throw 'Checkout changed before swap.'}
    if($head.branch -cne $State.targetBranch){
        $switchArgs=@('-C',$L.Repo,'switch','--no-guess','--no-overwrite-ignore')
        if($State.targetBefore -ceq 'absent'){$switchArgs+=@('-c',$State.targetBranch,$State.target)}
        else{$switchArgs+=$State.targetBranch}
        $null=Capture $Git $switchArgs 'Could not switch to the selected branch without overwriting local files.'
    }
    if($State.targetBefore -cne 'absent' -and $State.targetBefore -cne $State.target){
        $null=Capture $Git @('-C',$L.Repo,'merge','--ff-only','--no-overwrite-ignore',$State.target) 'Could not advance checkout without overwriting local files.'
    }
    $head=Confirm-Checkout $L $Git
    if($head.branch -cne $State.targetBranch -or $head.commit -cne $State.target){throw 'Checkout verification failed.'}
}

function Get-UpdateFiles($L) {
    $paths=@{pending=(Join-Path $L.Managed 'update-pending.json');done=(Join-Path $L.Managed 'update-cleanup.json')}
    foreach($p in $paths.Values){NoLinks $p}
    $paths.committed=Join-Path $L.Managed 'update-committed.json'
    return $paths
}

function Get-AppFingerprint([string]$Directory) {
    NoLinks $Directory
    if (!(Test-Path -LiteralPath $Directory)) {return 'absent'}
    $tag=Join-Path $Directory '.qx-managed'
    NoLinks $tag
    if (!(Test-Path -LiteralPath $tag -PathType Leaf) -or [IO.File]::ReadAllText($tag).Trim() -cne 'qx-desktop-temp-v1') {throw 'Unmanaged app directory.'}
    foreach($name in @($script:Exe,'install.json')){
        if (!(Test-Path -LiteralPath (Join-Path $Directory $name) -PathType Leaf)) {throw 'App is incomplete.'}
    }
    $entries=[Collections.Generic.List[string]]::new()
    $pending=[Collections.Generic.Stack[string]]::new()
    $pending.Push($Directory)
    while($pending.Count){
        foreach($item in (Get-ChildItem -LiteralPath $pending.Pop() -Force)){
            if($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Link in managed program.'}
            $name=[IO.Path]::GetRelativePath($Directory,$item.FullName)
            if($item.PSIsContainer){$pending.Push($item.FullName); $entries.Add("d:$name")}
            else{$entries.Add("f:$name " + (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash)}
        }
    }
    $entries.Sort([StringComparer]::Ordinal)
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes(($entries -join "`n"))))
}

function Write-UpdateRecord([string]$Path,[System.Collections.IDictionary]$State,[switch]$First){
    $tmp=Join-Path (Split-Path -Parent $Path) ('update-'+[Guid]::NewGuid().ToString('N')+'.tmp')
    $s=[IO.File]::Open($tmp,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try{$b=[Text.Encoding]::UTF8.GetBytes(($State|ConvertTo-Json -Compress)); $s.Write($b); $s.Flush($true)}
    finally{$s.Dispose()}
    [IO.File]::Move($tmp,$Path,!$First)
}
function Save-UpdateState($L,[System.Collections.IDictionary]$State,[switch]$First) {
    $files=Get-UpdateFiles $L
    if((Test-Path -LiteralPath $files.done) -or ($First -and (Test-Path -LiteralPath $files.pending))){throw 'A previous update needs attention.'}
    Write-UpdateRecord $files.pending $State -First:$First
}
function Start-UpdateState($L,$Old,[string]$Target,[string]$Branch,[string]$TargetBefore){
    if((Test-Path -LiteralPath $L.Stage) -or (Test-Path -LiteralPath $L.Previous)){throw 'Unexpected recovery files.'}
    $state=@{schema=2;old=$Old.commit;target=$Target;sourceBranch=$Old.branch;targetBranch=$Branch;targetBefore=$TargetBefore;
        prior=(Get-AppFingerprint $L.App);candidate='pending';root=$L.Root}
    Save-UpdateState $L $state -First
    return $state
}

function Assert-QXIdle($L) {
    if((Test-Path -LiteralPath (Join-Path $L.Native 'native-runtime.lock')) -or (Test-Path -LiteralPath (Join-Path $L.Project 'gateway.source.lock'))){
        throw 'Close the running instance first. No lock was removed.'
    }
    $app=Join-Path $L.App $script:Exe
    if(Get-Process -Name 'QX.WhaleLife.Desktop' -ErrorAction SilentlyContinue | Where-Object { !$_.Path -or $_.Path -ieq $app }) {throw 'Desktop is still running.'}
}

function Commit-UpdateState($L,$Tools,$Transaction) {
    $files=Get-UpdateFiles $L
    $ownerMarker=Join-Path $L.Managed 'native-owner-v1'
    NoLinks $ownerMarker
    $artifact=Join-Path $L.Stage 'artifact'
    Assert-QXIdle $L
    Config $artifact $L $tools.Node $L.Native (Join-Path $L.Native 'webview-profile')
    $transaction.candidate=Get-AppFingerprint $artifact
    if((Get-AppFingerprint $L.App) -cne $transaction.prior){throw 'Installed files changed during staging.'}
    Save-UpdateState $L $transaction
    # No old shell may start with the wrong runner if power is lost.
    if ($transaction.prior -ne 'absent') { [IO.Directory]::Move($L.App,$L.Previous) }
    Set-UpdateTarget $L $tools.Git $transaction
    [IO.Directory]::Move($artifact,$L.App)
    if ((Get-AppFingerprint $L.App) -cne $transaction.candidate){throw 'Installed program hash mismatch.'}
    if (!(Test-Path -LiteralPath $ownerMarker)) { Utf8 $ownerMarker 'qx-native-v1' }
    [IO.File]::Move($files.pending,$files.done)
}

function Read-UpdateRecord($L,[string]$Record){
    $entry=Get-Item -LiteralPath $Record -Force
    if($entry.PSIsContainer -or $entry.LinkType -or $entry.Length -gt 8192){throw 'Invalid recovery record.'}
    $t=[IO.File]::ReadAllText($record)|ConvertFrom-Json -AsHashtable
    if($t.schema -notin @(1,2) -or $t.root -ine $L.Root -or $t.old -cnotmatch '^[a-f0-9]{40}$' -or $t.target -cnotmatch '^[a-f0-9]{40}$' -or
       $t.prior -cnotmatch '^(absent|[A-F0-9]{64})$' -or $t.candidate -cnotmatch '^(pending|[A-F0-9]{64})$'){throw 'Invalid recovery record.'}
    return $t
}

function Test-CommittedUpdateMatch($Proof,[string]$Commit,[string]$Branch,[string]$App){
    $Proof.old -cne $Proof.target -and $Proof.target -ceq $Commit -and
    ($Proof.schema -eq 1 -or $Proof.targetBranch -ceq $Branch) -and $Proof.prior -cne 'absent' -and
    $Proof.candidate -cne 'pending' -and $Proof.candidate -ceq $App
}

function Finish-CommittedUpdate($L,$Files,$State){
    if($State.old -cne $State.target){
        [IO.File]::Move($Files.done,$Files.committed,$true)
        return
    }
    # A rebuild of the same SHA may change binaries or the explicitly selected channel, but not the previous release.
    if(Test-Path -LiteralPath $Files.committed){
        $proof=Read-UpdateRecord $L $Files.committed
        if((Test-CommittedUpdateMatch $proof $State.old $State.sourceBranch $State.prior) -and
            ($proof.candidate -cne $State.candidate -or $State.sourceBranch -cne $State.targetBranch)){
            if($proof.schema -eq 1){$proof.schema=2;$proof.sourceBranch=$State.sourceBranch}
            $proof.candidate=$State.candidate
            $proof.targetBranch=$State.targetBranch
            $proof.targetBefore=if($proof.sourceBranch -ceq $State.targetBranch){$proof.old}else{$State.targetBefore}
            Write-UpdateRecord $Files.committed $proof
        }
    }
    [IO.File]::Delete($Files.done)
}

function Resolve-UpdateState($L,[string]$Git) {
    $files=Get-UpdateFiles $L
    $done=Test-Path -LiteralPath $files.done
    $pending=Test-Path -LiteralPath $files.pending
    if($done -and $pending){throw 'Conflicting recovery records.'}
    if(!$done -and !$pending){
        if((Test-Path -LiteralPath $L.Stage) -or (Test-Path -LiteralPath $L.Previous)){throw 'Recovery files predate transaction metadata. Inspect without deleting.'}
        return 'nothing-to-recover'
    }
    $record=if($done){$files.done}else{$files.pending}
    $t=Read-UpdateRecord $L $record
    $head=Confirm-Checkout $L $Git
    if($t.schema -eq 1) {
        # Older installers only advanced the branch declared by the target manifest.
        $release=(Capture $Git @('-C',$L.Repo,'show',("$($t.target):QX-WhaleLife/desktop-release.json")) 'Cannot verify the legacy update channel.') -join "`n"
        $legacyBranch=($release|ConvertFrom-Json -AsHashtable).updateChannel
        if($legacyBranch -cnotin @($script:StableBranch,$script:LegacyBranch) -or $head.branch -cne $legacyBranch){
            throw 'Return to the original update channel before recovering this legacy receipt.'
        }
        $t.sourceBranch=$legacyBranch; $t.targetBranch=$legacyBranch; $t.targetBefore=$t.old
    }
    $channels=@($script:StableBranch,$script:CandidateBranch)
    if($t.schema -eq 2 -and ($t.sourceBranch -cnotin ($channels+@($script:LegacyBranch)) -or $t.targetBranch -cnotin $channels -or
       $t.targetBefore -cnotmatch '^(absent|[0-9a-f]{40})$' -or
       ($t.sourceBranch -ceq $t.targetBranch -and $t.targetBefore -cne $t.old) -or
       ($t.sourceBranch -ceq $script:LegacyBranch -and $t.old -cne $script:Legacy012))){throw 'Invalid recovery branches.'}
    $atSource=($head.branch -ceq $t.sourceBranch -and $head.commit -ceq $t.old)
    $atTarget=($head.branch -ceq $t.targetBranch -and $head.commit -ceq $t.target)
    $between=($t.sourceBranch -cne $t.targetBranch -and $head.branch -ceq $t.targetBranch -and $head.commit -ceq $t.targetBefore)
    if(!$atSource -and !$atTarget -and !$between){throw 'Checkout moved outside this update.'}
    [void](Capture $Git @('-C',$L.Repo,'merge-base','--is-ancestor',$t.old,$t.target) 'Unrelated revisions.')
    $app=Get-AppFingerprint $L.App
    $prev=Get-AppFingerprint $L.Previous
    if((Test-Path -LiteralPath (Join-Path $L.Stage 'smoke-data/native-runtime.lock')) -or
        (Get-Process -Name 'QX.WhaleLife.Desktop' -ErrorAction SilentlyContinue | Where-Object { !$_.Path -or $_.Path -ieq (Join-Path $L.Stage "artifact/$script:Exe") })){
        throw 'A staged instance may still be running.'
    }
    if($done) {
        if(!$atTarget -or $app -cne $t.candidate -or $prev -cnotin @('absent',$t.prior)){throw 'Committed install changed; keep recovery files.'}
        NoLinks $files.committed
        CleanOwned $L.Previous $L.Managed
        $result='cleaned-committed-update'
    } else {
        if($prev -ne 'absent' -or $app -cne $t.prior -or !$atSource){
            Assert-QXIdle $L
            if($t.candidate -ceq 'pending' -or $prev -cne $t.prior -or $app -cnotin @('absent',$t.candidate)){throw 'Conflicting or incomplete app recovery state.'}
            if($app -ne 'absent'){
                $discard=Join-Path $L.Stage 'artifact'
                NoLinks $discard
                if(!(Test-Path -LiteralPath $L.Stage -PathType Container) -or (Test-Path -LiteralPath $discard)){throw 'Staging area changed.'}
            }
            if($t.sourceBranch -cne $t.targetBranch){
                $targetHead=Get-LocalBranchHead $L $Git $t.targetBranch
                if((Get-LocalBranchHead $L $Git $t.sourceBranch) -cne $t.old -or $targetHead -cnotin @($t.targetBefore,$t.target)){
                    throw 'An update branch changed; keep both program copies and the recovery record.'
                }
                if(!$atSource){
                    $null=Capture $Git @('-C',$L.Repo,'switch','--no-guess','--no-overwrite-ignore',$t.sourceBranch) 'Could not safely return to the original branch.'
                }
                if($targetHead -cne $t.targetBefore){
                    # Do not change a local branch if it was moved after this check.
                    Assert-BranchAvailable $L $Git $t.targetBranch
                    $ref="refs/heads/$($t.targetBranch)"
                    $args=if($t.targetBefore -ceq 'absent'){@('update-ref','-d',$ref,$targetHead)}else{@('update-ref',$ref,$t.targetBefore,$targetHead)}
                    $null=Capture $Git (@('-C',$L.Repo)+$args) 'Could not restore the destination branch ref.'
                }
            }elseif(!$atSource){
                # reset --keep can overwrite an ignored file that used to be tracked.
                $null=Capture $Git @('-C',$L.Repo,'switch','--no-guess','--no-overwrite-ignore','-C',$t.sourceBranch,$t.old) 'Could not safely restore the Git checkout.'
            }
            $restored=Confirm-Checkout $L $Git
            if($restored.branch -cne $t.sourceBranch -or $restored.commit -cne $t.old){throw 'Source rollback not verified.'}
            if($app -ne 'absent'){[IO.Directory]::Move($L.App,$discard)}
            if($prev -ne 'absent'){[IO.Directory]::Move($L.Previous,$L.App)}
        }
        if((Get-AppFingerprint $L.App) -cne $t.prior){throw 'Previous program hash not restored.'}
        $result='rolled-back-incomplete-update'
    }
    CleanOwned $L.Stage $L.Managed
    # Keep the validated transaction after successful cleanup; an interrupted or failed attempt never replaces it.
    if($done){Finish-CommittedUpdate $L $files $t}
    else{[IO.File]::Delete($record)}
    return $result
}

function Clear-QXBrowserCache($L) {
    Assert-QXIdle $L
    $f=Get-UpdateFiles $L
    if((Test-Path -LiteralPath $f.pending) -or (Test-Path -LiteralPath $f.done)){throw 'Resolve update before clearing caches.'}
    $owner=Join-Path $L.Managed 'native-owner-v1'
    $config=Join-Path $L.App 'install.json'
    $profile=Join-Path $L.Native 'webview-profile'
    foreach($p in @($owner,$config,$profile)){NoLinks $p}
    if([IO.File]::ReadAllText($owner).Trim() -cne 'qx-native-v1'){throw 'Unknown profile owner.'}
    $cfg=[IO.File]::ReadAllText($config)|ConvertFrom-Json
    if($cfg.data -ine $L.Native -or $cfg.webView -ine $profile){throw 'Not the installed cache root.'}
    $count=0
    foreach($relative in @('Default/Cache','Default/Code Cache','Default/GPUCache','ShaderCache','GrShaderCache','GraphiteDawnCache')){
        $path=Join-Path $profile "EBWebView/$relative"
        NoLinks $path
        if(!(Test-Path -LiteralPath $path -PathType Container)){continue}
        Assert-NoTreeLinks $path
        Remove-Item -LiteralPath $path -Recurse -Force
        $count++
    }
    return $count
}
