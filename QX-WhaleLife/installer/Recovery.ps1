#Requires -Version 7.4
# No source revision is inferred from a directory name or a stale success receipt.
# All mutations below run with the caller's exclusive install.guard held.

function Confirm-Checkout($L, [string]$Git) {
    $origin = (Capture $Git @('-C', $L.Repo, 'remote', 'get-url', 'origin') 'Cannot verify checkout origin.').Trim().TrimEnd('/')
    if ($origin -ine $script:Origin -and $origin -ine $script:Origin.Substring(0, $script:Origin.Length - 4)) {
        throw 'Unexpected repository origin.'
    }
    $branch = (Capture $Git @('-C', $L.Repo, 'branch', '--show-current') 'Cannot read active branch.').Trim()
    $allowedBranches = @($script:StableBranch, $script:CandidateBranch) + $script:LegacyChannels
    if ($branch -cnotin $allowedBranches) {
        throw 'Unexpected repository branch.'
    }
    if (@(Capture $Git @('-C', $L.Repo, 'status', '--porcelain', '--untracked-files=all') 'Cannot verify checkout.').Count) {
        throw 'Checkout has local changes. They were not altered.'
    }
    $head = (Capture $Git @('-C', $L.Repo, 'rev-parse', 'HEAD') 'Cannot read checkout revision.').Trim()
    if ($head -cnotmatch '^[a-f0-9]{40}$') {
        throw 'Missing repository revision.'
    }
    return @{ branch = $branch; commit = $head }
}

function Get-LocalBranchHead($L, [string]$Git, [string]$Branch) {
    $reference = "refs/heads/$Branch"
    $rows = @(Capture $Git @('-C', $L.Repo, 'for-each-ref', '--format=%(refname) %(objectname)', $reference) `
        'Cannot check local update branch.')
    foreach ($row in $rows) {
        if ($row.StartsWith($reference + ' ', [StringComparison]::Ordinal)) {
            return $row.Substring($reference.Length + 1)
        }
    }
    return 'absent'
}

function Get-UpdateSource($L, [string]$Git, [string]$Branch, [switch]$NamedChannel, [switch]$PromoteFrom012) {
    $head = Confirm-Checkout $L $Git
    if ($head.branch -ceq $script:LegacyBranch) {
        if (!$Branch -or $Branch -cne $script:StableBranch -or !$PromoteFrom012 -or $head.commit -cne $script:Legacy012) {
            throw 'Switching from the old acceptance branch requires -PromoteFrom012 and the exact 0.12.0 baseline.'
        }
    } elseif ($head.branch -ceq $script:LegacyStabilityBranch) {
        if (!$Branch -or $Branch -cne $script:StableBranch) {
            throw 'Switching from the historical stability branch is only supported to main.'
        }
    } elseif ($head.branch -cne $Branch -and !$NamedChannel) {
        throw 'Select the desired channel explicitly to change branches.'
    }
    return $head
}

function Confirm-FetchedTarget($L, [string]$Git, [string]$Old, [string]$Target, [string]$Branch) {
    $remote = "refs/remotes/origin/$Branch"
    $null = Capture $Git @(
        '-C', $L.Repo, 'fetch', '--no-tags', '--no-write-fetch-head', 'origin',
        ("refs/heads/${Branch}:$remote")
    ) 'Cannot fetch the selected QX channel.'
    # A branch may advance after review. The reviewed SHA must remain in its history.
    $null = Capture $Git @('-C', $L.Repo, 'merge-base', '--is-ancestor', $Target, $remote) `
        'Requested commit is not on the fetched channel.'
    $null = Capture $Git @('-C', $L.Repo, 'merge-base', '--is-ancestor', $Old, $Target) `
        'Requested update is not a fast-forward.'
}

function Assert-BranchAvailable($L, [string]$Git, [string]$Branch) {
    $worktrees = @(Capture $Git @('-C', $L.Repo, 'worktree', 'list', '--porcelain') 'Cannot verify checkout ownership.')
    if ($worktrees -ccontains "branch refs/heads/$Branch") {
        throw 'Destination branch is checked out in another worktree.'
    }
}

function Get-TargetBefore($L, [string]$Git, $Old, [string]$Target, [string]$Branch) {
    if ($Old.branch -ceq $Branch) {
        return $Old.commit
    }
    $before = Get-LocalBranchHead $L $Git $Branch
    if ($before -cne 'absent') {
        $null = Capture $Git @('-C', $L.Repo, 'merge-base', '--is-ancestor', $before, $Target) `
            'Local destination branch cannot be fast-forwarded.'
        Assert-BranchAvailable $L $Git $Branch
    }
    return $before
}

function Set-UpdateTarget($L, [string]$Git, $State) {
    $head = Confirm-Checkout $L $Git
    if ($head.branch -cne $State.sourceBranch -or $head.commit -cne $State.old -or
        (Get-TargetBefore $L $Git $head $State.target $State.targetBranch) -cne $State.targetBefore) {
        throw 'Checkout changed before swap.'
    }
    if ($head.branch -cne $State.targetBranch) {
        $switchArguments = @('-C', $L.Repo, 'switch', '--no-guess', '--no-overwrite-ignore')
        if ($State.targetBefore -ceq 'absent') {
            $switchArguments += @('-c', $State.targetBranch, $State.target)
        } else {
            $switchArguments += $State.targetBranch
        }
        $null = Capture $Git $switchArguments 'Could not switch to the selected branch without overwriting local files.'
    }
    if ($State.targetBefore -cne 'absent' -and $State.targetBefore -cne $State.target) {
        $null = Capture $Git @(
            '-C', $L.Repo, 'merge', '--ff-only', '--no-overwrite-ignore', $State.target
        ) 'Could not advance checkout without overwriting local files.'
    }
    $head = Confirm-Checkout $L $Git
    if ($head.branch -cne $State.targetBranch -or $head.commit -cne $State.target) {
        throw 'Checkout verification failed.'
    }
}

function Get-UpdateFiles($L) {
    $paths = @{
        pending = (Join-Path $L.Managed 'update-pending.json')
        done = (Join-Path $L.Managed 'update-cleanup.json')
    }
    foreach ($path in $paths.Values) {
        NoLinks $path
    }
    $paths.committed = Join-Path $L.Managed 'update-committed.json'
    return $paths
}

function Get-AppFingerprint([string]$Directory) {
    NoLinks $Directory
    if (!(Test-Path -LiteralPath $Directory)) {
        return 'absent'
    }
    $marker = Join-Path $Directory '.qx-managed'
    NoLinks $marker
    if (!(Test-Path -LiteralPath $marker -PathType Leaf) -or
        [IO.File]::ReadAllText($marker).Trim() -cne 'qx-desktop-temp-v1') {
        throw 'Unmanaged app directory.'
    }
    foreach ($name in @($script:Exe, 'install.json')) {
        if (!(Test-Path -LiteralPath (Join-Path $Directory $name) -PathType Leaf)) {
            throw 'App is incomplete.'
        }
    }
    $entries = [Collections.Generic.List[string]]::new()
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push($Directory)
    while ($pending.Count) {
        foreach ($item in (Get-ChildItem -LiteralPath $pending.Pop() -Force)) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw 'Link in managed program.'
            }
            $relativeName = [IO.Path]::GetRelativePath($Directory, $item.FullName)
            if ($item.PSIsContainer) {
                $pending.Push($item.FullName)
                $entries.Add("d:$relativeName")
            } else {
                $entries.Add("f:$relativeName " + (Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash)
            }
        }
    }
    $entries.Sort([StringComparer]::Ordinal)
    return [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData(
        [Text.Encoding]::UTF8.GetBytes(($entries -join "`n"))
    ))
}

function Write-UpdateRecord([string]$Path, [System.Collections.IDictionary]$State, [switch]$First) {
    $temporary = Join-Path (Split-Path -Parent $Path) ('update-' + [Guid]::NewGuid().ToString('N') + '.tmp')
    $stream = [IO.File]::Open($temporary, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try {
        $bytes = [Text.Encoding]::UTF8.GetBytes(($State | ConvertTo-Json -Compress))
        $stream.Write($bytes)
        $stream.Flush($true)
    } finally {
        $stream.Dispose()
    }
    [IO.File]::Move($temporary, $Path, !$First)
}

function Save-UpdateState($L, [System.Collections.IDictionary]$State, [switch]$First) {
    $files = Get-UpdateFiles $L
    if ((Test-Path -LiteralPath $files.done) -or
        ($First -and (Test-Path -LiteralPath $files.pending))) {
        throw 'A previous update needs attention.'
    }
    Write-UpdateRecord $files.pending $State -First:$First
}

function Get-RetainedPrevious($L, $Head, [string]$CurrentApp = '') {
    $previous = Get-AppFingerprint $L.Previous
    if ($previous -eq 'absent') { return $previous }
    $record = (Get-UpdateFiles $L).committed
    NoLinks $record
    $proof = Read-UpdateRecord $L $record
    $expectedApp = if ($CurrentApp) { $CurrentApp } else { $proof.candidate }
    if (!(Test-CommittedUpdateMatch $proof $Head.commit $Head.branch $expectedApp) -or
        $previous -cne $proof.prior) {
        throw 'Previous program does not match the last committed update.'
    }
    return $previous
}

function Update-PriorApp($L, $State) {
    if ($State.schema -eq 3) { return (Join-Path $L.Stage 'prior-app') }
    return $L.Previous
}

function Start-UpdateState($L, $Old, [string]$Target, [string]$Branch, [string]$TargetBefore,
                          [string]$OldPin = '', [string]$TargetPin = '') {
    if (Test-Path -LiteralPath $L.Stage) {
        throw 'Unexpected recovery files.'
    }
    foreach ($pin in @($OldPin, $TargetPin)) {
        if ($pin -and $pin -cnotmatch '^[a-f0-9]{40}$') {
            throw 'Invalid update host pin.'
        }
    }
    $state = @{
        schema = 2
        old = $Old.commit
        target = $Target
        sourceBranch = $Old.branch
        targetBranch = $Branch
        targetBefore = $TargetBefore
        prior = (Get-AppFingerprint $L.App)
        candidate = 'pending'
        root = $L.Root
    }
    if ($OldPin) {
        $state.oldPin = $OldPin
    }
    if ($TargetPin) {
        $state.targetPin = $TargetPin
    }
    $previous = Get-RetainedPrevious $L $Old $(if ($Old.commit -cne $Target) { $state.prior } else { '' })
    if ($previous -ne 'absent' -or $Old.commit -ceq $Target) {
        # An older recovery tool must refuse rather than clear a stage holding the current app.
        $state.schema = 3
        $state.retainedPrevious = $previous
    }
    Save-UpdateState $L $state -First
    return $state
}

function Assert-QXIdle($L) {
    if ((Test-Path -LiteralPath (Join-Path $L.Native 'native-runtime.lock')) -or
        (Test-Path -LiteralPath (Join-Path $L.Project 'gateway.source.lock'))) {
        throw 'Close the running instance first. No lock was removed.'
    }
    $app = Join-Path $L.App $script:Exe
    if (Get-Process -Name 'QX.WhaleLife.Desktop' -ErrorAction SilentlyContinue |
        Where-Object { !$_.Path -or $_.Path -ieq $app }) {
        throw 'Desktop is still running.'
    }
}

function Switch-UpdateHost($L, $Tools, $State) {
    if (!$State.Contains('oldPin') -or !$State.Contains('targetPin') -or
        $State.oldPin -ceq $State.targetPin) {
        return
    }
    $stagedHost = Join-Path $L.Stage 'upstream'
    $previousHost = Join-Path $L.Stage 'upstream-previous'
    NoLinks $stagedHost
    NoLinks $previousHost
    NoLinks $L.Upstream
    if (!(Test-Path -LiteralPath $stagedHost -PathType Container)) {
        throw 'Candidate host staging is missing.'
    }
    if (!(Test-Path -LiteralPath $L.Upstream -PathType Container)) {
        throw 'Installed host directory is missing.'
    }
    if (Test-Path -LiteralPath $previousHost) {
        throw 'Previous host backup already exists.'
    }
    FixedUpstream @{ Upstream = $stagedHost } $Tools.Git -ExpectedPin $State.targetPin
    [IO.Directory]::Move($L.Upstream, $previousHost)
    try {
        [IO.Directory]::Move($stagedHost, $L.Upstream)
    } catch {
        [IO.Directory]::Move($previousHost, $L.Upstream)
        throw
    }
    FixedUpstream $L $Tools.Git -ExpectedPin $State.targetPin
}

function Restore-UpdateHost($L, [string]$Git, $State) {
    if (!$State.Contains('oldPin') -or !$State.Contains('targetPin') -or
        $State.oldPin -ceq $State.targetPin) {
        return
    }
    $previousHost = Join-Path $L.Stage 'upstream-previous'
    if (!(Test-Path -LiteralPath $previousHost -PathType Container)) {
        return
    }
    NoLinks $previousHost
    $discardHost = Join-Path $L.Stage 'upstream-candidate-rollback'
    NoLinks $discardHost
    if (Test-Path -LiteralPath $discardHost) {
        throw 'Host rollback staging conflict.'
    }
    if (Test-Path -LiteralPath $L.Upstream) {
        NoLinks $L.Upstream
        [IO.Directory]::Move($L.Upstream, $discardHost)
    }
    try {
        [IO.Directory]::Move($previousHost, $L.Upstream)
    } catch {
        if (Test-Path -LiteralPath $discardHost) {
            [IO.Directory]::Move($discardHost, $L.Upstream)
        }
        throw
    }
    FixedUpstream $L $Git -ExpectedPin $State.oldPin
}

function Commit-UpdateState($L, $Tools, $Transaction) {
    $files = Get-UpdateFiles $L
    $ownerMarker = Join-Path $L.Managed 'native-owner-v1'
    NoLinks $ownerMarker
    $artifact = Join-Path $L.Stage 'artifact'
    Assert-QXIdle $L
    Config $artifact $L $Tools.Node $L.Native (Join-Path $L.Native 'webview-profile')
    $Transaction.candidate = Get-AppFingerprint $artifact
    if ((Get-AppFingerprint $L.App) -cne $Transaction.prior) {
        throw 'Installed files changed during staging.'
    }
    Save-UpdateState $L $Transaction
    # No old shell may start with the wrong runner if power is lost.
    if ($Transaction.schema -eq 3 -and
        (Get-AppFingerprint $L.Previous) -cne $Transaction.retainedPrevious) {
        throw 'Previous program changed during staging.'
    }
    if ($Transaction.prior -ne 'absent') {
        [IO.Directory]::Move($L.App, (Update-PriorApp $L $Transaction))
    }
    Set-UpdateTarget $L $Tools.Git $Transaction
    Switch-UpdateHost $L $Tools $Transaction
    [IO.Directory]::Move($artifact, $L.App)
    if ((Get-AppFingerprint $L.App) -cne $Transaction.candidate) {
        throw 'Installed program hash mismatch.'
    }
    if (!(Test-Path -LiteralPath $ownerMarker)) {
        Utf8 $ownerMarker 'qx-native-v1'
    }
    [IO.File]::Move($files.pending, $files.done)
}

function Read-UpdateRecord($L, [string]$Record) {
    $entry = Get-Item -LiteralPath $Record -Force
    if ($entry.PSIsContainer -or $entry.LinkType -or $entry.Length -gt 8192) {
        throw 'Invalid recovery record.'
    }
    $transaction = [IO.File]::ReadAllText($Record) | ConvertFrom-Json -AsHashtable
    if ($transaction.schema -notin @(1, 2, 3) -or $transaction.root -ine $L.Root -or
        $transaction.old -cnotmatch '^[a-f0-9]{40}$' -or
        $transaction.target -cnotmatch '^[a-f0-9]{40}$' -or
        $transaction.prior -cnotmatch '^(absent|[A-F0-9]{64})$' -or
        $transaction.candidate -cnotmatch '^(pending|[A-F0-9]{64})$') {
        throw 'Invalid recovery record.'
    }
    if ($transaction.schema -eq 3 -and
        $transaction['retainedPrevious'] -cnotmatch '^(absent|[A-F0-9]{64})$') {
        throw 'Invalid previous program record.'
    }
    if ($transaction.Contains('oldPin') -and $transaction.oldPin -cnotmatch '^[a-f0-9]{40}$') {
        throw 'Invalid recovery record.'
    }
    if ($transaction.Contains('targetPin') -and $transaction.targetPin -cnotmatch '^[a-f0-9]{40}$') {
        throw 'Invalid recovery record.'
    }
    return $transaction
}

function Test-CommittedUpdateMatch($Proof, [string]$Commit, [string]$Branch, [string]$App) {
    return $Proof.old -cne $Proof.target -and $Proof.target -ceq $Commit -and
        ($Proof.schema -eq 1 -or $Proof.targetBranch -ceq $Branch) -and
        $Proof.prior -cne 'absent' -and $Proof.candidate -cne 'pending' -and
        $Proof.candidate -ceq $App
}

function Finish-PreviousSlot($L, $State, [string]$PriorApp, [string]$PriorHash) {
    if ($State.schema -ne 3) { return }
    $previous = Get-AppFingerprint $L.Previous
    if ($State.old -ceq $State.target -or $State.prior -eq 'absent') {
        if ($previous -cne $State.retainedPrevious) { throw 'Previous program no longer matches.' }
        return
    }

    $retired = Join-Path $L.Stage 'retired-app'
    $retiredHash = Get-AppFingerprint $retired
    if ($PriorHash -eq 'absent') {
        # The program may already have been promoted before cleanup was interrupted.
        if ($previous -cne $State.prior -or $retiredHash -cnotin @('absent', $State.retainedPrevious)) {
            throw 'Previous program rotation no longer matches.'
        }
        return
    }
    if ($retiredHash -eq 'absent' -and $previous -ceq $State.retainedPrevious) {
        if ($previous -ne 'absent') { [IO.Directory]::Move($L.Previous, $retired) }
    } elseif ($retiredHash -cne $State.retainedPrevious -or $previous -ne 'absent') {
        throw 'Previous program rotation no longer matches.'
    }
    [IO.Directory]::Move($PriorApp, $L.Previous)
}

function Finish-CommittedUpdate($L, $Files, $State) {
    if ($State.old -cne $State.target) {
        if ($State.schema -eq 3) {
            $State.schema = 2
            $State.Remove('retainedPrevious')
            Write-UpdateRecord $Files.done $State
        }
        [IO.File]::Move($Files.done, $Files.committed, $true)
        return
    }
    # A rebuild of the same SHA may change binaries or the explicitly selected channel, but not the previous release.
    if (Test-Path -LiteralPath $Files.committed) {
        $proof = Read-UpdateRecord $L $Files.committed
        if ((Test-CommittedUpdateMatch $proof $State.old $State.sourceBranch $State.prior) -and
            ($proof.candidate -cne $State.candidate -or $State.sourceBranch -cne $State.targetBranch)) {
            if ($proof.schema -eq 1) {
                $proof.schema = 2
                $proof.sourceBranch = $State.sourceBranch
            }
            $proof.candidate = $State.candidate
            $proof.targetBranch = $State.targetBranch
            $proof.targetBefore = if ($proof.sourceBranch -ceq $State.targetBranch) {
                $proof.old
            } else {
                $State.targetBefore
            }
            Write-UpdateRecord $Files.committed $proof
        }
    }
    [IO.File]::Delete($Files.done)
}

function Resolve-UpdateState($L, [string]$Git) {
    $files = Get-UpdateFiles $L
    $done = Test-Path -LiteralPath $files.done
    $pending = Test-Path -LiteralPath $files.pending
    if ($done -and $pending) {
        throw 'Conflicting recovery records.'
    }
    if (!$done -and !$pending) {
        if (Test-Path -LiteralPath $L.Stage) {
            throw 'Recovery files predate transaction metadata. Inspect without deleting.'
        }
        if (Test-Path -LiteralPath $L.Previous) {
            [void](Get-RetainedPrevious $L (Confirm-Checkout $L $Git) (Get-AppFingerprint $L.App))
        }
        return 'nothing-to-recover'
    }
    $record = if ($done) { $files.done } else { $files.pending }
    $transaction = Read-UpdateRecord $L $record
    $head = Confirm-Checkout $L $Git

    if ($transaction.schema -eq 1) {
        # Older installers only advanced the branch declared by the target manifest.
        $release = Get-ReleaseManifest $L $Git $transaction.target 'legacy update'
        $legacyBranch = [string]$release.updateChannel
        $allowedLegacyChannels = @($script:StableBranch, $script:CandidateBranch) + $script:LegacyChannels
        if ($legacyBranch -cnotin $allowedLegacyChannels -or $head.branch -cne $legacyBranch) {
            throw 'Return to the original update channel before recovering this legacy receipt.'
        }
        $transaction.sourceBranch = $legacyBranch
        $transaction.targetBranch = $legacyBranch
        $transaction.targetBefore = $transaction.old
    }

    $channels = @($script:StableBranch, $script:CandidateBranch)
    $sourceChannels = @($channels + $script:LegacyChannels)
    if ($transaction.schema -ge 2 -and (
        $transaction.sourceBranch -cnotin $sourceChannels -or
        $transaction.targetBranch -cnotin $channels -or
        $transaction.targetBefore -cnotmatch '^(absent|[0-9a-f]{40})$' -or
        ($transaction.sourceBranch -ceq $transaction.targetBranch -and
            $transaction.targetBefore -cne $transaction.old) -or
        ($transaction.sourceBranch -ceq $script:LegacyBranch -and
            $transaction.old -cne $script:Legacy012))) {
        throw 'Invalid recovery branches.'
    }

    $atSource = ($head.branch -ceq $transaction.sourceBranch -and $head.commit -ceq $transaction.old)
    $atTarget = ($head.branch -ceq $transaction.targetBranch -and $head.commit -ceq $transaction.target)
    $between = ($transaction.sourceBranch -cne $transaction.targetBranch -and
        $head.branch -ceq $transaction.targetBranch -and $head.commit -ceq $transaction.targetBefore)
    if (!$atSource -and !$atTarget -and !$between) {
        throw 'Checkout moved outside this update.'
    }
    [void](Capture $Git @('-C', $L.Repo, 'merge-base', '--is-ancestor', $transaction.old, $transaction.target) `
        'Unrelated revisions.')
    $app = Get-AppFingerprint $L.App
    $priorApp = Update-PriorApp $L $transaction
    $previous = Get-AppFingerprint $priorApp
    $stagedDesktop = Join-Path $L.Stage "artifact/$script:Exe"
    if ((Test-Path -LiteralPath (Join-Path $L.Stage 'smoke-data/native-runtime.lock')) -or
        (Get-Process -Name 'QX.WhaleLife.Desktop' -ErrorAction SilentlyContinue |
            Where-Object { !$_.Path -or $_.Path -ieq $stagedDesktop })) {
        throw 'A staged instance may still be running.'
    }

    if ($done) {
        if (!$atTarget -or $app -cne $transaction.candidate -or $previous -cnotin @('absent', $transaction.prior)) {
            throw 'Committed install changed; keep recovery files.'
        }
        if ($transaction.Contains('targetPin')) {
            FixedUpstream $L $Git -ExpectedPin $transaction.targetPin
        }
        NoLinks $files.committed
        Finish-PreviousSlot $L $transaction $priorApp $previous
        $result = 'cleaned-committed-update'
    } else {
        if ($transaction.schema -eq 3 -and
            (Get-AppFingerprint $L.Previous) -cne $transaction.retainedPrevious) {
            throw 'Previous program no longer matches.'
        }
        if ($previous -ne 'absent' -or $app -cne $transaction.prior -or !$atSource) {
            Assert-QXIdle $L
            if ($transaction.candidate -ceq 'pending' -or $previous -cne $transaction.prior -or
                $app -cnotin @('absent', $transaction.candidate)) {
                throw 'Conflicting or incomplete app recovery state.'
            }
            if ($app -ne 'absent') {
                $discard = Join-Path $L.Stage 'artifact'
                NoLinks $discard
                if (!(Test-Path -LiteralPath $L.Stage -PathType Container) -or (Test-Path -LiteralPath $discard)) {
                    throw 'Staging area changed.'
                }
            }
            if ($transaction.sourceBranch -cne $transaction.targetBranch) {
                $targetHead = Get-LocalBranchHead $L $Git $transaction.targetBranch
                if ((Get-LocalBranchHead $L $Git $transaction.sourceBranch) -cne $transaction.old -or
                    $targetHead -cnotin @($transaction.targetBefore, $transaction.target)) {
                    throw 'An update branch changed; keep both program copies and the recovery record.'
                }
                if (!$atSource) {
                    $null = Capture $Git @(
                        '-C', $L.Repo, 'switch', '--no-guess', '--no-overwrite-ignore', $transaction.sourceBranch
                    ) 'Could not safely return to the original branch.'
                }
                if ($targetHead -cne $transaction.targetBefore) {
                    # Do not change a local branch if it was moved after this check.
                    Assert-BranchAvailable $L $Git $transaction.targetBranch
                    $reference = "refs/heads/$($transaction.targetBranch)"
                    $refArguments = if ($transaction.targetBefore -ceq 'absent') {
                        @('update-ref', '-d', $reference, $targetHead)
                    } else {
                        @('update-ref', $reference, $transaction.targetBefore, $targetHead)
                    }
                    $null = Capture $Git (@('-C', $L.Repo) + $refArguments) 'Could not restore the destination branch ref.'
                }
            } elseif (!$atSource) {
                # reset --keep can overwrite an ignored file that used to be tracked.
                $null = Capture $Git @(
                    '-C', $L.Repo, 'switch', '--no-guess', '--no-overwrite-ignore',
                    '-C', $transaction.sourceBranch, $transaction.old
                ) 'Could not safely restore the Git checkout.'
            }
            $restored = Confirm-Checkout $L $Git
            if ($restored.branch -cne $transaction.sourceBranch -or $restored.commit -cne $transaction.old) {
                throw 'Source rollback not verified.'
            }
            if ($app -ne 'absent') {
                [IO.Directory]::Move($L.App, $discard)
            }
            if ($previous -ne 'absent') {
                [IO.Directory]::Move($priorApp, $L.App)
            }
        }
        if ((Get-AppFingerprint $L.App) -cne $transaction.prior) {
            throw 'Previous program hash not restored.'
        }
        Restore-UpdateHost $L $Git $transaction
        if ($transaction.Contains('oldPin')) {
            FixedUpstream $L $Git -ExpectedPin $transaction.oldPin
        }
        $result = 'rolled-back-incomplete-update'
    }

    if ($done) {
        $previousModules = Join-Path $L.Stage 'upstream-previous\node_modules'
        $previousModulesEntry = Get-Item -LiteralPath $previousModules -Force -ErrorAction SilentlyContinue
        if ($previousModulesEntry -and $previousModulesEntry.PSIsContainer -and
            ($previousModulesEntry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            [IO.Directory]::Delete($previousModules, $false)
        }
    }

    CleanOwned $L.Stage $L.Managed
    # Keep the validated transaction after successful cleanup; an interrupted or failed attempt never replaces it.
    if ($done) {
        Finish-CommittedUpdate $L $files $transaction
    } else {
        [IO.File]::Delete($record)
    }
    return $result
}

function Clear-QXBrowserCache($L) {
    Assert-QXIdle $L
    $files = Get-UpdateFiles $L
    if ((Test-Path -LiteralPath $files.pending) -or (Test-Path -LiteralPath $files.done)) {
        throw 'Resolve update before clearing caches.'
    }
    $owner = Join-Path $L.Managed 'native-owner-v1'
    $configPath = Join-Path $L.App 'install.json'
    $profilePath = Join-Path $L.Native 'webview-profile'
    foreach ($path in @($owner, $configPath, $profilePath)) {
        NoLinks $path
    }
    if ([IO.File]::ReadAllText($owner).Trim() -cne 'qx-native-v1') {
        throw 'Unknown profile owner.'
    }
    $configuration = [IO.File]::ReadAllText($configPath) | ConvertFrom-Json
    if ($configuration.data -ine $L.Native -or $configuration.webView -ine $profilePath) {
        throw 'Not the installed cache root.'
    }
    $count = 0
    foreach ($relative in @(
        'Default/Cache', 'Default/Code Cache', 'Default/GPUCache', 'ShaderCache',
        'GrShaderCache', 'GraphiteDawnCache'
    )) {
        $cachePath = Join-Path $profilePath "EBWebView/$relative"
        NoLinks $cachePath
        if (!(Test-Path -LiteralPath $cachePath -PathType Container)) {
            continue
        }
        Assert-NoTreeLinks $cachePath
        Remove-Item -LiteralPath $cachePath -Recurse -Force
        $count++
    }
    return $count
}
