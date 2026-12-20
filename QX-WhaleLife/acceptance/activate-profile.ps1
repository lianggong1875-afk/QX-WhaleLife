#Requires -Version 7.4
# profile-backup-windows.mjs --activated owns this disposable root. No remote fetch or shortcut.
param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][string]$Upstream,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$PreviousCommit,
    [Parameter(Mandatory)][string]$PreviousHost,
    [ValidateSet('Baseline','Interrupt','Upgrade','Reinstall')][string]$Mode = 'Baseline',
    [switch]$SamePlugin
)
. (Join-Path $PSScriptRoot '../installer/Common.ps1')
. (Join-Path $PSScriptRoot '../installer/Recovery.ps1')
. (Join-Path $PSScriptRoot '../installer/ProfileBackup.ps1')
$L = Layout $Root
if ($L.Root -ine (Join-Path ([IO.Path]::GetTempPath()) '千星 夹具') -or
    (Split-Path (Split-Path $L.Root -Parent) -Leaf) -cnotmatch '^qx-profile-backup-[\w-]+$') {
    throw 'Not the temporary fixture.'
}
$tools = Dependencies
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$git = $tools.Git
$env:GIT_ALLOW_PROTOCOL = 'file'
$head = Capture $git @('-C', $repo, 'rev-parse', 'HEAD') 'Cannot find candidate.'
if ($head -ceq $PreviousCommit) { throw 'The previous release must be a different commit.' }

if ($Mode -ceq 'Baseline') {
    # Read only tracked QX files from the two reviewed commits.
    $null = Capture $git @('init', '-q', $L.Repo) 'Cannot create fixture repo.'
    $objects = Capture $git @('-C', $repo, 'rev-parse', '--path-format=absolute', '--git-path', 'objects') 'Cannot find local revisions.'
    Utf8 (Join-Path $L.Repo '.git/objects/info/alternates') ($objects + [char]10)
    $null = Capture $git @('-C', $L.Repo, 'remote', 'add', 'origin', $script:Origin) 'Cannot set fixture origin.'
    $null = Capture $git @('-C', $L.Repo, 'sparse-checkout', 'set', '--no-cone', '/QX-WhaleLife/') 'Cannot select program.'
    $null = Capture $git @('-C', $L.Repo, 'switch', '-q', '-c', $script:CandidateBranch, $PreviousCommit) 'Missing previous release commit.'
}
$null = Capture $git @('-C', $L.Repo, 'merge-base', '--is-ancestor', $PreviousCommit, $head) 'Not a local fast-forward.'
$previous = Get-ReleaseManifest $L $git $PreviousCommit 'previous acceptance release'
$candidate = Get-ReleaseManifest $L $git $head 'acceptance candidate'
$before = Confirm-Checkout $L $git
$old = if ($Mode -ceq 'Reinstall') { $candidate } else { $previous }
$expected = if ($Mode -ceq 'Reinstall') { $head } else { $PreviousCommit }
if ($before.commit -cne $expected) { throw 'Checkout mismatch.' }
if ($Mode -ceq 'Baseline') {
    FixedUpstream @{ Upstream = $PreviousHost } $git -ExpectedPin $previous.whaleLifeCommit
    Copy-HostTree $PreviousHost $L.Upstream
}
FixedUpstream $L $git -ExpectedPin $old.whaleLifeCommit
$guard = [IO.File]::Open((Join-Path $L.Managed 'install.guard'), 'Open', 'ReadWrite', 'None')
try {
    if ($Mode -ceq 'Baseline') {
        Publish-QXDesktop $tools $L.Repo $PreviousCommit $L.Stage (Join-Path $L.Root 'baseline') $L.App $env:NUGET_PACKAGES
        CleanOwned $L.Stage $L.Managed
        Config $L.App $L $tools.Node $L.Native (Join-Path $L.Native 'webview-profile')
        Utf8 (Join-Path $L.Managed 'native-owner-v1') 'qx-native-v1'
    } else {
        $state = Start-UpdateState $L $before $head $before.branch $before.commit `
            -OldPin $old.whaleLifeCommit -TargetPin $candidate.whaleLifeCommit
        $artifact = Join-Path $L.Stage 'artifact'
        $source = Join-Path $L.Stage 'src'
        Publish-QXDesktop $tools $L.Repo $head $L.Stage $source $artifact $env:NUGET_PACKAGES
        if ($old.whaleLifeCommit -cne $candidate.whaleLifeCommit) {
            FixedUpstream @{ Upstream = $Upstream } $git -ExpectedPin $candidate.whaleLifeCommit
            Copy-HostTree $Upstream (Join-Path $L.Stage 'upstream')
        }
        $staged = Join-Path $source 'QX-WhaleLife'
        $check = Join-Path $staged 'native-runtime/preflight-plugin.mjs'
        $preview = Capture $tools.Node @($check, $L.Native, $staged) 'Candidate refused the installed plugin.'
        $status = if ($Mode -ceq 'Reinstall' -or $SamePlugin) { 'already-current' } else { 'recognized-baseline' }
        $actualStatus = ($preview | ConvertFrom-Json).status
        if ($actualStatus -cne $status) { throw "Expected plugin status $status, got $actualStatus." }
        if ($Mode -ceq 'Interrupt') {
            Config $artifact $L $tools.Node $L.Native (Join-Path $L.Native 'webview-profile')
            $state.candidate = Get-AppFingerprint $artifact
            Save-UpdateState $L $state
            [IO.Directory]::Move($L.App, $L.Previous)
            return
        }
        Commit-UpdateState $L $tools $state
        # The acceptance driver finishes cleanup before this release first starts.
        return
    }
} finally {
    $guard.Dispose()
}
$exit = Launch (Join-Path $L.App $script:Exe) @('--smoke') 70
if ($exit) { throw "Desktop activation failed: $exit" }
Assert-QXIdle $L
Assert-ActivatedPlugin $L $tools.Node
