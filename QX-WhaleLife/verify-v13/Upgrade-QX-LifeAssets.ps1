#Requires -Version 7.4
# Native program upgrade, always side by side. No path to an existing profile is accepted.
[CmdletBinding(DefaultParameterSetName='Native')]
param(
    [Parameter(Mandatory)][string]$Baseline012,
    [string]$Baseline013,
    [string]$Baseline0131,
    [string]$Baseline0133,
    [Parameter(Mandatory)][string]$Upstream,
    [Parameter(Mandatory)][string]$Out,
    [Parameter(Mandatory,ParameterSetName='Desktop')][switch]$InstallDesktop,
    [Parameter(Mandatory,ParameterSetName='Desktop')][string]$TrialRoot,
    [Parameter(Mandatory,ParameterSetName='Desktop')][ValidatePattern('^[a-f0-9]{40}$')][string]$Commit,
    [Parameter(ParameterSetName='Desktop')][ValidateSet('Stable','Candidate')][string]$Channel='Stable',
    [string]$Baseline0134,
    [string]$Baseline0135,
    [string]$Baseline0136,
    [string]$Baseline0137
)
. (Join-Path $PSScriptRoot 'TrialCommon.ps1')
$base=Resolve-Ordinary $Baseline012
$base13=if ($Baseline013) {Resolve-Ordinary $Baseline013}
$base131=if ($Baseline0131) {Resolve-Ordinary $Baseline0131}
$base133=if ($Baseline0133) {Resolve-Ordinary $Baseline0133}
$base134=if ($Baseline0134) {Resolve-Ordinary $Baseline0134}
$base135=if ($Baseline0135) {Resolve-Ordinary $Baseline0135}
$base136=if ($Baseline0136) {Resolve-Ordinary $Baseline0136}
$base137=if ($Baseline0137) {Resolve-Ordinary $Baseline0137}
$hostRoot=Resolve-Ordinary $Upstream
$candidate=Resolve-Ordinary $script:Project
$forbidden=@($candidate,$base,$hostRoot)
if ($base13) {$forbidden+=$base13}
if ($base131) {$forbidden+=$base131}
if ($base133) {$forbidden+=$base133}
if ($base134) {$forbidden+=$base134}
if ($base135) {$forbidden+=$base135}
if ($base136) {$forbidden+=$base136}
if ($InstallDesktop) {
    if (!$IsWindows) {throw 'The optional desktop install requires Windows.'}
    $trial=Resolve-Ordinary $TrialRoot -Isolated
    $forbidden+=$trial
    if ($candidate -ine (Join-Path $trial 'qx-workspace/QX-WhaleLife') -or $hostRoot -ine (Join-Path $trial 'whalelife-pinned')) {
        throw 'Run the candidate from a separate, fresh trial with its own pinned source checkouts.'
    }
    $entries=@(Get-ChildItem -LiteralPath $trial -Force)
    if ($entries.Count -ne 2 -or @($entries|Where-Object {$_.Name -notin @('whalelife-pinned','qx-workspace')}).Count) {
        throw 'TrialRoot must contain only two prepared program checkouts; no previous install or profile.'
    }
}
$report=New-Evidence $Out $forbidden
$data=if ($InstallDesktop){Join-Path $trial 'native-life'}else{Join-Path $report 'native-life'}
$proof=[ordered]@{schema=1;ok=$false;stage='preflight';synthetic=$true;existingProfile=$false;desktop='not-requested';shortcut=$false;platform=[Environment]::OSVersion.Platform.ToString()}
try {
    $proof.node=Confirm-TrialHost $hostRoot $report
    if ($InstallDesktop) {
        $git=(Get-Command git -CommandType Application|Select-Object -First 1).Source
        $repo=Join-Path $trial 'qx-workspace'
        $head=Invoke-Isolated $git @('-C',$repo,'rev-parse','HEAD') $report
        $branch=Invoke-Isolated $git @('-C',$repo,'branch','--show-current') $report
        $origin=Invoke-Isolated $git @('-C',$repo,'remote','get-url','origin') $report
        $clean=Invoke-Isolated $git @('-C',$repo,'status','--porcelain','--untracked-files=all') $report
        $targetBranch=if($Channel -ceq 'Candidate'){'fix/qx-long-stability'}else{'fix/qx-013-stability'}
        $ancestor=Invoke-Isolated $git @('-C',$repo,'merge-base','--is-ancestor','c33cd221f9f2699d456c760c78ce4f627bbf5811',$Commit) $report
        if ($head.exitCode -or $branch.exitCode -or $origin.exitCode -or $clean.exitCode -or $ancestor.exitCode -or
            $head.output.Trim() -cne $Commit -or $branch.output.Trim() -cne $targetBranch -or
            $origin.output.Trim() -cnotmatch '^https://github\.com/lianggong1875-afk/QX-WhaleLife(\.git)?$' -or $clean.output.Trim()) {
            throw 'Candidate must be a clean checkout of the exact reviewed descendant and channel.'
        }
        $proof.commit=$Commit
    }
    $proof.stage='upgrade-native'
    $proof.native013='not-requested'
    $proof.native0131='not-requested'
    $proof.native0133='not-requested'
    $proof.native0134='not-requested'
    $proof.native0135='not-requested'
    $proof.native0136='not-requested'
    $proof.native0137='not-requested'
    $cases=@(@{id='012';src=$base;dst=$data;key='native'})
    if ($base13) {$cases+=@{id='013';src=$base13;dst=(Join-Path $report 'native-013');key='native013'}}
    if ($base131) {$cases+=@{id='0131';src=$base131;dst=(Join-Path $report 'native-0131');key='native0131'}}
    if ($base133) {$cases+=@{id='0133';src=$base133;dst=(Join-Path $report 'native-0133');key='native0133'}}
    if ($base134) {$cases+=@{id='0134';src=$base134;dst=(Join-Path $report 'native-0134');key='native0134'}}
    if ($base135) {$cases+=@{id='0135';src=$base135;dst=(Join-Path $report 'native-0135');key='native0135'}}
    if ($base136) {$cases+=@{id='0136';src=$base136;dst=(Join-Path $report 'native-0136');key='native0136'}}
    if ($base137) {$cases+=@{id='0137';src=$base137;dst=(Join-Path $report 'native-0137');key='native0137'}}
    foreach($case in $cases){
        $stage=Join-Path $report ('stage-'+$case.id)
        $attempt=Invoke-Isolated $script:Node @((Join-Path $PSScriptRoot 'upgrade-isolated.mjs'),$case.src,$hostRoot,$stage,$case.dst,$case.id) $report
        $proof[$case.key]=$attempt.output|ConvertFrom-Json
        if ($attempt.exitCode -ne 0 -or $proof[$case.key].ok -ne $true) {throw 'Native upgrade failed. Keep this isolated trial for inspection.'}
    }
    if ($InstallDesktop) {
        # Explicit, separate opt-in. Existing installer fetches only the candidate channel and builds via NuGet.
        $proof.stage='install-disposable-desktop'
        $proof.desktop='failed'
        $managed=Join-Path $trial '.qx-desktop'
        New-Item -ItemType Directory -Path $managed -ErrorAction Stop|Out-Null
        $owned=[IO.File]::Open((Join-Path $managed 'native-owner-v1'),[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        try {$owned.Write([Text.Encoding]::UTF8.GetBytes('qx-native-v1'));$owned.Flush($true)} finally {$owned.Dispose()}
        & $script:Pwsh -NoProfile -NonInteractive -File (Join-Path $candidate 'installer/Install-QX.ps1') -Root $trial -Commit $Commit -Channel $Channel -ExpectedVersion $proof.native.candidate -Apply -NoShortcut
        if ($LASTEXITCODE -ne 0) { throw 'Trial install failed. Inspect only the new trial; never retry against the active root.' }
        $receipt=[IO.File]::ReadAllText((Join-Path $managed 'reports/install.json'))|ConvertFrom-Json
        if ($receipt.exitCode -ne 0 -or $receipt.facts.commit -cne $Commit -or $receipt.facts.committed -ne $true) {throw 'Trial installer receipt did not match the pinned target.'}
        $proof.desktop='isolated-install-and-smoke'
    }
    $proof.stage='done'
    $proof.ok=$true
} finally {
    Write-Evidence (Join-Path $report 'upgrade.json') $proof
}
Write-Host 'Verified the side-by-side synthetic upgrade; original installation and data were not migrated.'
