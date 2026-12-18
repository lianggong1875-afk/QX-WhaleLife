#Requires -Version 7.4
param(
    [string]$Root = 'D:\0QX-WhaleLife-Trial',
    [ValidatePattern('^[a-f0-9]{40}$')][string]$Commit,
    [ValidateSet('Stable', 'Candidate', 'Current')][string]$Channel = 'Stable',
    [switch]$PromoteFrom012,
    [switch]$Apply,
    [switch]$NoShortcut,
    [string]$ExpectedVersion,
    [Alias('StagedHost', 'CandidateHost')][string]$PreparedHost
)

. (Join-Path $PSScriptRoot 'Common.ps1')
. (Join-Path $PSScriptRoot 'Recovery.ps1')

$L = $null
$guard = $null
$old = $null
$transaction = $null
$originalGitPrompt = $env:GIT_TERMINAL_PROMPT
$originalGcmInteractive = $env:GCM_INTERACTIVE
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'Never'
$branch = if ($Channel -eq 'Candidate') {
    $script:CandidateBranch
} elseif ($Channel -eq 'Stable') {
    $script:StableBranch
} else {
    $null
}
$namedChannel = $PSBoundParameters.ContainsKey('Channel')
$step = 'preflight'
$committed = $false
$legacyWasActive = $false
$legacyStopped = $false
$candidateStopped = $true
$oldRelease = $null
$oldPin = $null

try {
    if ($Commit) {
        $Commit = $Commit.ToLowerInvariant()
    } elseif ($Apply) {
        throw 'An exact, reviewed -Commit is required. The latest branch tip is never selected automatically.'
    }

    $L = Layout $Root
    if ($L.Root -ine 'D:\0QX-WhaleLife-Trial' -and !$NoShortcut) {
        throw 'For a non-default root, specify -NoShortcut. The installation must not replace the existing desktop shortcut.'
    }

    $tools = Dependencies
    $old = Get-UpdateSource $L $tools.Git $branch -NamedChannel:$namedChannel -PromoteFrom012:$PromoteFrom012
    if (-not $branch) { $branch = $old.branch }

    $oldRelease = Get-ReleaseManifest $L $tools.Git $old.commit 'installed'
    $recognizedChannels = @($script:StableBranch, $script:CandidateBranch) + $script:LegacyChannels
    if ($oldRelease.version -cnotmatch '^[01]\.\d{1,4}\.\d{1,4}$' -or
        $oldRelease.whaleLifeCommit -cnotmatch '^[a-f0-9]{40}$' -or
        $oldRelease.nativeDataFormat -cne $script:NativeFormat -or
        $oldRelease.updateChannel -cnotin $recognizedChannels) {
        throw 'Unsupported installed release manifest.'
    }
    $oldPin = $oldRelease.whaleLifeCommit
    FixedUpstream $L $tools.Git -ExpectedPin $oldPin

    if (!$Apply) {
        [ordered]@{
            mode = 'local-preview'
            current = $old
            branch = $branch
            target = $Commit
            fetched = $false
        } | ConvertTo-Json -Compress
        exit 0
    }

    $step = 'locking'
    $null = New-Item -ItemType Directory -Path $L.Managed -Force
    $guardPath = Join-Path $L.Managed 'install.guard'
    NoLinks $guardPath
    $guard = [IO.File]::Open($guardPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    $files = Get-UpdateFiles $L
    if ((Test-Path -LiteralPath $files.pending) -or (Test-Path -LiteralPath $files.done) -or
        (Test-Path -LiteralPath $L.Stage) -or (Test-Path -LiteralPath $L.Previous)) {
        throw 'A prior installation left recovery files; inspect them before retrying.'
    }

    $step = 'fetch fixed target'
    Write-Host $step
    Confirm-FetchedTarget $L $tools.Git $old.commit $Commit $branch
    $targetBefore = Get-TargetBefore $L $tools.Git $old $Commit $branch
    $meta = Get-ReleaseManifest $L $tools.Git $Commit 'candidate'
    # A candidate can be reviewed separately while writing the canonical release manifest.
    if (!$ExpectedVersion) {
        $ExpectedVersion = $meta.version
    }
    if ($ExpectedVersion -cnotmatch '^[01]\.\d{1,4}\.\d{1,4}$' -or
        $meta.version -cne $ExpectedVersion -or
        $meta.whaleLifeCommit -cne $script:Pin -or
        $meta.updateChannel -cne $script:StableBranch -or
        $meta.nativeDataFormat -cne $script:NativeFormat) {
        throw 'Unsupported release manifest.'
    }

    # Never import, read or overwrite v040\data beyond the stop receipt.
    # An existing v05 native-life directory belongs to one install; do not accept an arbitrary data directory.
    $ownerMarker = Join-Path $L.Managed 'native-owner-v1'
    NoLinks $ownerMarker
    if ((Test-Path -LiteralPath $L.Native) -and !(Test-Path -LiteralPath $ownerMarker -PathType Leaf)) {
        throw 'Existing native-life data does not have an install owner marker; data was not modified.'
    }
    if ((Test-Path -LiteralPath $ownerMarker) -and ([IO.File]::ReadAllText($ownerMarker)).Trim() -cne 'qx-native-v1') {
        throw 'Existing native data ownership marker does not match.'
    }
    $dataFormat = Join-Path $L.Native 'native-runtime.format'
    NoLinks $dataFormat
    if (Test-Path -LiteralPath $L.Native) {
        if (!(Test-Path -LiteralPath $dataFormat -PathType Leaf) -or
            ([IO.File]::ReadAllText($dataFormat)).Trim() -cne $script:NativeFormat) {
            throw 'Native data has an incompatible format and cannot be upgraded in place.'
        }
    }

    $step = 'build a framework-dependent x64 desktop program'
    Write-Host $step
    $transaction = Start-UpdateState $L $old $Commit $branch $targetBefore `
        -OldPin $oldPin -TargetPin $meta.whaleLifeCommit
    $artifact = Join-Path $L.Stage 'artifact'
    $source = Join-Path $L.Stage 'src'
    Publish-QXDesktop $tools $L.Repo $Commit $L.Stage $source $artifact

    $trialLayout = $L.Clone()
    $trialLayout.Project = Join-Path $source 'QX-WhaleLife'
    $candidateHost = $L.Upstream
    if ($oldPin -cne $meta.whaleLifeCommit) {
        $candidateHost = Join-Path $L.Stage 'upstream'
        if ($PreparedHost) {
            $preparedHostPath = LocalPath $PreparedHost
            NoLinks $preparedHostPath
            FixedUpstream @{ Upstream = $preparedHostPath } $tools.Git -ExpectedPin $meta.whaleLifeCommit
            Copy-HostTree $preparedHostPath $candidateHost
        } else {
            New-PreparedHost $tools $trialLayout.Project $candidateHost $meta.whaleLifeCommit $L.Upstream
        }
    }
    FixedUpstream @{ Upstream = $candidateHost } $tools.Git -ExpectedPin $meta.whaleLifeCommit
    $trialLayout.Upstream = $candidateHost

    $binary = Join-Path $artifact $script:Exe
    $step = 'smoke test with empty data and no configured providers'
    Write-Host $step
    $testCfg = Join-Path $artifact 'install.json'
    Config $artifact $trialLayout $tools.Node (Join-Path $L.Stage 'smoke-data') (Join-Path $L.Stage 'smoke-webview')
    $candidateStopped = $false
    $smokeExit = Launch $binary @('--smoke', '--config', $testCfg) 70
    $candidateStopped = ($smokeExit -ne 9) -and
        !(Test-Path -LiteralPath (Join-Path $L.Stage 'smoke-data\native-runtime.lock'))
    if ($smokeExit -ne 0 -or !$candidateStopped) {
        throw 'Windows native smoke failed or shutdown remains unverified.'
    }

    $live = Confirm-Checkout $L $tools.Git
    if ($live.branch -cne $old.branch -or $live.commit -cne $old.commit -or
        (Get-TargetBefore $L $tools.Git $live $Commit $branch) -cne $targetBefore) {
        throw 'Checkout changed during staging; no code or program files were replaced.'
    }

    if (Test-Path -LiteralPath $L.Native) {
        $step = 'check installed qx-life compatibility'
        $checkScript = Join-Path $trialLayout.Project 'native-runtime/preflight-plugin.mjs'
        if ((Test-Path -LiteralPath $checkScript -PathType Leaf) -or [version]$ExpectedVersion -ge [version]'0.10.0') {
            $check = Capture $tools.Node @($checkScript, $L.Native, $trialLayout.Project) `
                'Installed plugin differs from known programs.'
            if (($check | ConvertFrom-Json).ok -ne $true) {
                throw 'Unknown installed program or interrupted plugin upgrade.'
            }
        }
    }

    $step = 'stop the verified QX instances'
    Write-Host $step
    if ($ExpectedVersion -eq '0.5.0') {
        $legacyWasActive = Test-Path -LiteralPath (Join-Path $L.Legacy 'gateway.endpoint.json') -PathType Leaf
        StopLegacy $L
        $legacyStopped = $legacyWasActive
    }
    $existing = Join-Path $L.App $script:Exe
    if (Test-Path -LiteralPath $existing -PathType Leaf) {
        NoLinks $existing
        if ((Launch $existing @('--request-stop') 45) -ne 0) {
            throw 'Could not verify that the old desktop stopped. Close that window once it is idle, then retry. No update attempted.'
        }
    }

    $step = 'commit checkout and desktop program'
    Write-Host $step
    Commit-UpdateState $L $tools $transaction
    $committed = $true
    $step = 'clean verified temporary files'
    $null = Resolve-UpdateState $L $tools.Git

    $step = 'shortcut'
    if (!$NoShortcut) {
        $desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
        $shortcut = Join-Path $desktop '千星 WhaleLife.lnk'
        NoLinks $shortcut
        if (!(Test-Path -LiteralPath $shortcut)) {
            $shell = New-Object -ComObject WScript.Shell
            $link = $shell.CreateShortcut($shortcut)
            $link.TargetPath = Join-Path $L.App $script:Exe
            $link.Arguments = ''
            $link.WorkingDirectory = $L.App
            $link.Description = '千星'
            $link.Save()
        }
    }

    $receiptKind = if ($old.commit -ceq $Commit -and
        (Test-Path -LiteralPath (Join-Path $L.Report 'install.json'))) {
        'install-attempt'
    } else {
        'install'
    }
    Receipt $L $receiptKind 0 `
        ("Installed " + $ExpectedVersion + " and isolated Windows smoke passed. Native and legacy data were not migrated.") @{
            previous = $old.commit
            previousBranch = $old.branch
            previousUpstream = $oldPin
            commit = $Commit
            branch = $branch
            upstream = $script:Pin
            node = $tools.NodeVersion
            committed = $true
        }
    exit 0
} catch {
    $failedAt = $step
    $repair = $false
    # Recovery is limited to this transaction. If clean-up failed after verified commit, do not roll it back.
    if ($transaction -and !$committed) {
        if (!$candidateStopped) {
            $repair = $true
        } else {
            try {
                $null = Resolve-UpdateState $L $tools.Git
            } catch {
                $repair = $true
            }
        }
    }
    $code = if ($repair) {
        11
    } elseif ($committed) {
        12
    } else {
        10
    }
    $detail = if ($repair) {
        'Open QianXing.cmd and choose recovery; inspect if the conflict persists.'
    } elseif ($committed) {
        'Program was installed; check the named post-install step.'
    } else {
        'Installation did not complete. No data was migrated and no process was forcibly killed.'
    }
    if ($legacyStopped -and !$committed) {
        $detail += ' The old gateway was stopped. After inspecting recovery, reopen it using the original shortcut or the project-root Open-QX.ps1.'
    }
    if ($L) {
        try {
            Receipt $L 'install-attempt' $code $detail @{
                failedAt = $failedAt
                target = $Commit
                committed = $committed
                legacyStopped = $legacyStopped
            }
        } catch {
            # Preserve the original failure if reporting itself fails.
        }
    }
    Write-Host ("Failed at {0}. {1}" -f $failedAt, $detail)
    if ($failedAt -eq 'preflight') {
        Write-Host '更新须指定已验收的完整 SHA。请检查本机依赖、所选渠道、原分支及未提交的修改；0.12.0 跨分支时需显式选择 -PromoteFrom012。'
    }
    if ($failedAt -eq 'fetch fixed target') {
        Write-Host '请检查 Git 登录及网络、SHA 是否属于所选渠道，以及本地分支能否快进。'
    }
    if ($failedAt -eq 'commit checkout and desktop program') {
        Write-Host '请检查锁、其他工作树、未提交及被 Git 忽略的本地文件。不会强制覆盖。'
    }
    if ($failedAt -eq 'check installed qx-life compatibility') {
        Write-Host '原生活插件与已核对版本不同，请先检查定制代码。未覆盖插件。'
    }
    if ($failedAt -eq 'locking') {
        Write-Host '如果没有其他更新在运行，请先选择「恢复上次更新」。'
    }
    exit $code
} finally {
    if ($guard) {
        $guard.Dispose()
    }
    $env:GIT_TERMINAL_PROMPT = $originalGitPrompt
    $env:GCM_INTERACTIVE = $originalGcmInteractive
}
