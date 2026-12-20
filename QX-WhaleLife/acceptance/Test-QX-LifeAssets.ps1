#Requires -Version 7.4
# Offline only: no production data, installer, providers or account access.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Baseline012,
    [string]$Baseline013,
    [string]$Baseline0131,
    [string]$Baseline0133,
    [Parameter(Mandatory)][string]$Upstream,
    [Parameter(Mandatory)][string]$Out,
    [ValidateRange(1,3)][int]$Runs=1,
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
$project=Resolve-Ordinary $script:Project
$forbidden=@($project,$base,$hostRoot)
if ($base13) {$forbidden+=$base13}
if ($base131) {$forbidden+=$base131}
if ($base133) {$forbidden+=$base133}
if ($base134) {$forbidden+=$base134}
if ($base135) {$forbidden+=$base135}
if ($base136) {$forbidden+=$base136}
$report=New-Evidence $Out $forbidden
$proof=[ordered]@{schema=1;ok=$false;stage='paths';synthetic=$true;paid=$false;desktop='not-run';browser='not-run';
    platform=[Environment]::OSVersion.Platform.ToString();powershell=$PSVersionTable.PSVersion.ToString();rounds=@()}
try {
    $proof.node=Confirm-TrialHost $hostRoot $report
    $proof.stage='module-tests'
    # Never execute arbitrary untracked files discovered by a recursive glob.
    $proof.modules=@(
        'assets/tests/vault.test.mjs','assets/tests/gallery.test.mjs',
        'assets/tests/world-import.test.mjs','assets/tests/notebook.test.mjs','assets/tests/rhythm.test.mjs',
        'assets/tests/review-regressions.test.mjs','migration/workspace-notes.test.mjs',
        'continuity/tests/arbiter.test.mjs','continuity/tests/cache-dashboard.test.mjs',
        'continuity/tests/cache.test.mjs','continuity/tests/extract.test.mjs',
        'continuity/tests/handoff.test.mjs','continuity/tests/hippocampus.test.mjs',
        'continuity/tests/lean.test.mjs','continuity/tests/quote.test.mjs',
        'continuity/tests/review-gate.test.mjs','continuity/tests/samples.test.mjs',
        'continuity/tests/settings.test.mjs','updater.test.mjs',
        'acceptance/independent.test.mjs','services/tasks/bili-public.test.mjs',
        'services/tasks/dsh-adapter.test.mjs','services/novel/novel-art.test.mjs',
        'services/novel/voice.test.mjs','runtime-tools/memewiki.test.mjs','life/public-lookup.test.mjs'
    )
    $specs=@()
    foreach ($relative in $proof.modules) {
        $path=Join-Path $project $relative
        $null=Resolve-Ordinary ([IO.Path]::GetDirectoryName($path))
        $item=Get-Item -LiteralPath $path
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Expected an ordinary test file.'}
        $specs+=$item.FullName
    }
    for ($i=1; $i -le $Runs; $i++) {
        $nodeRun=Invoke-Isolated $script:Node (@('--test','--test-concurrency=1','--test-reporter=tap')+$specs) $report @{
            WHALELIFE_ROOT=$hostRoot; QX_BASE=$project; QX012_CHECKOUT=$base
        } 600
        $row=[ordered]@{round=$i;exitCode=$nodeRun.exitCode}
        foreach ($field in @('tests','pass','fail','cancelled','skipped','todo')) {
            $m=[regex]::Match($nodeRun.output,('(?m)^# '+$field+' ([0-9]+)\s*$'))
            $row[$field]=if($m.Success){[int]$m.Groups[1].Value}else{-1}
        }
        $proof.rounds+=@($row)
        if ($nodeRun.exitCode -ne 0 -or $row.tests -lt 1 -or $row.tests -ne $row.pass -or
            $row.fail -or $row.cancelled -or $row.skipped -or $row.todo) {
            throw 'A module failed, was skipped or did not report. Run node --test for the listed modules in the isolated checkout.'
        }
    }
    $proof.stage='life-simulation'
    $sim=Invoke-Isolated $script:Node @((Join-Path $project 'assets/tests/life-simulation.mjs')) $report
    if ($sim.exitCode) {throw 'Life simulation failed.'}
    $proof.simulation=$sim.output|ConvertFrom-Json
    if (($proof.simulation.checkpoints.days -join ',') -ne '30,90,365' -or $proof.simulation.idle.sqlChanges -ne 0) {
        throw 'Missing timeline or idle interval unexpectedly wrote data.'
    }
    $proof.stage='program-upgrade'
    $upgrade=Join-Path $report 'upgrade'
    $argsUpgrade=@('-NoProfile','-NonInteractive','-File',(Join-Path $PSScriptRoot 'Upgrade-QX-LifeAssets.ps1'),
        '-Baseline012',$base,'-Upstream',$hostRoot,'-Out',$upgrade)
    if ($base13) {$argsUpgrade+=@('-Baseline013',$base13)}
    if ($base131) {$argsUpgrade+=@('-Baseline0131',$base131)}
    if ($base133) {$argsUpgrade+=@('-Baseline0133',$base133)}
    if ($base134) {$argsUpgrade+=@('-Baseline0134',$base134)}
    if ($base135) {$argsUpgrade+=@('-Baseline0135',$base135)}
    if ($base136) {$argsUpgrade+=@('-Baseline0136',$base136)}
    if ($base137) {$argsUpgrade+=@('-Baseline0137',$base137)}
    $r=Invoke-Isolated $script:Pwsh $argsUpgrade $report @{} 600
    if ($r.exitCode -ne 0) {throw 'Side-by-side upgrade failed. Inspect upgrade/upgrade.json if present.'}
    $proof.upgrade=[IO.File]::ReadAllText((Join-Path $upgrade 'upgrade.json'))|ConvertFrom-Json
    if ($proof.upgrade.ok -ne $true -or ($base13 -and $proof.upgrade.native013.ok -ne $true) -or
        ($base131 -and $proof.upgrade.native0131.ok -ne $true) -or
        ($base133 -and $proof.upgrade.native0133.ok -ne $true) -or
        ($base134 -and $proof.upgrade.native0134.ok -ne $true) -or
        ($base135 -and $proof.upgrade.native0135.ok -ne $true) -or
        ($base136 -and $proof.upgrade.native0136.ok -ne $true) -or
        ($base137 -and $proof.upgrade.native0137.ok -ne $true)) {throw 'Upgrade result not verified.'}
    $proof.stage='native-quote'
    $r=Invoke-Isolated $script:Node @((Join-Path $project 'performance-lab/test-native-quote.mjs'),$project,$hostRoot) $report
    if ($r.exitCode) {throw 'Native quote or withdrawal check failed.'}
    $proof.quote=$r.output|ConvertFrom-Json
    if ($proof.quote.ok -ne $true) {throw 'Native quote check did not report success.'}
    $proof.stage='installer-rollback'
    $r=Invoke-Isolated $script:Pwsh @('-NoProfile','-NonInteractive','-File',(Join-Path $project 'installer/Test-UpdateRecovery.ps1')) $report
    if ($r.exitCode -ne 0) {throw 'Synthetic desktop transaction recovery failed.'}
    $proof.recovery=$r.output|ConvertFrom-Json
    if ($proof.recovery.ok -ne $true -or $proof.recovery.passes.Count -lt 10) {throw 'Recovery evidence incomplete.'}
    $proof.stage='done'
    $proof.ok=$true
} finally {
    Write-Evidence (Join-Path $report 'validation.json') $proof
}
Write-Host 'QX life asset module gate passed. Native loopback only; desktop, browser and live services remain separate.'
