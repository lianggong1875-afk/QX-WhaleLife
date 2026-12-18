#requires -Version 7.4
[CmdletBinding()]
param(
 [Parameter(Mandatory)][string]$WhaleLife,
 [Parameter(Mandatory)][string]$ReportDir,
 [ValidateRange(1,3)][int]$Runs=3,
 [string]$Baseline05, [string]$Baseline06, [string]$Baseline07, [string]$Baseline08,
 [string]$Baseline091, [string]$Baseline091Post, [string]$Baseline010, [string]$Baseline011,
 [string]$Baseline012, [string]$Baseline013, [string]$Baseline0131, [string]$Baseline0133,
 [switch]$RequireFullOffline,
 [string]$Python, [string]$Chromium,
 [switch]$InstallTrial, [string]$TrialRoot, [string]$Commit,
 [ValidateSet('Stable','Candidate')][string]$Channel='Stable',
 [string]$Baseline0134,
 [string]$Baseline0135,
 [string]$Baseline0136,
 [string]$Baseline0137,
 [string]$Baseline01310,
 [switch]$ReleaseReview, [string]$DshElectron, [string]$DshCoreArchive,
 [switch]$LifecycleReview, [string]$TidePatch
)
$ErrorActionPreference='Stop'
$project=Split-Path $PSScriptRoot -Parent
$upstream=(Resolve-Path -LiteralPath $WhaleLife).ProviderPath
$release=Get-Content -LiteralPath (Join-Path $project 'desktop-release.json') -Raw|ConvertFrom-Json
$version=$release.version
$result=[ordered]@{schema=1;kind="qx-$version-acceptance";platform=[Environment]::OSVersion.Platform.ToString();ok=$false;runs=@();migration=$null;nativeMove=$null;nativePrivate=$null;nativeBudget=$null;nativeDiary8k=$null;updateRecovery=$null;install='not-requested'}
$previous=@{WHALELIFE_ROOT=$env:WHALELIFE_ROOT;QX_BASE=$env:QX_BASE;QX_AUDIT_PROJECT=$env:QX_AUDIT_PROJECT;npm_config_update_notifier=$env:npm_config_update_notifier}
$exitCode=2
if($LifecycleReview){$ReleaseReview=$true}
if($ReleaseReview){
 $RequireFullOffline=$true
 $stages=[ordered]@{}
 $names=@('sessionNotes','nativeHandoff','activatedRecovery','oemDshWrite','oemDshProgress')
 if($LifecycleReview){$names+=@('semanticMemory','semanticSchedule','semanticRecall','semanticOwnerRead','diarySources','privateDiagnostics','nativeContinuity','memoryLifecycle','purgeWire','memoryReadonly','channelEdge','tideRecovery','autonomousLife','modelAwareness','trayOffline')}
 foreach($name in $names){
   $stages[$name]=[ordered]@{status='not-run'}
 }
 if(!$DshElectron -and !$DshCoreArchive){
   foreach($name in @('oemDshWrite','oemDshProgress')){
     $stages[$name]=[ordered]@{status='skipped';reason='OEM DSH paths not supplied'}
   }
 }
 $result.releaseReview=[ordered]@{
   commit=$Commit;whaleLifeCommit=$release.whaleLifeCommit;workingDirectory=$project
   syntheticOnly=$true;stages=$stages
 }
}

function Confirm-ReviewCheckout([string]$At,[string]$Expected,[switch]$TrackedOnly){
 $head=& $git -C $At rev-parse HEAD 2>$null
 if($LASTEXITCODE -ne 0 -or $head -cne $Expected){throw "验收源码不在固定提交 $Expected：$At"}
 $untracked=if($TrackedOnly){'no'}else{'all'}
 $dirty=& $git -C $At status --porcelain "--untracked-files=$untracked"
 if($LASTEXITCODE -ne 0 -or $dirty){throw "验收源码有未提交改动：$At"}
}

function Invoke-ReviewProbe([string]$Name,[string]$File,[string[]]$ProbeArgs,[scriptblock]$Check,
    [string]$Scenario,[switch]$PowerShell){
 Write-Host "Windows release review: $Name"
 $step=$stages[$Name]
 $entry=Join-Path $project $File
 $command=$node
 if($PowerShell){$command=$pwsh;$ProbeArgs=@('-NoProfile','-NonInteractive','-File',$entry)+$ProbeArgs}
 elseif($Scenario){$ProbeArgs=@('--test','--test-reporter=spec')+$ProbeArgs+@($entry)}
 else{$ProbeArgs=@($entry)+$ProbeArgs}
 $output=@(& $command @ProbeArgs 2>&1)
 $step.exitCode=$LASTEXITCODE
 $receipt=$null
 if($step.exitCode -eq 0){
   $stdout=@($output | Where-Object {$_ -is [string]})
   if($Scenario){
     # Node's spec reporter surrounds this one structured proof with ordinary test output.
     $matches=@(foreach($line in $stdout){
       if($line.TrimStart().StartsWith('{')){
         try{$proof=$line | ConvertFrom-Json -ErrorAction Stop}catch{continue}
         if($proof.scenario -ceq $Scenario){$proof}
       }
     })
     if($matches.Count -eq 1){$receipt=$matches[0]}
   }else{
     try{$receipt=$stdout -join [char]10 | ConvertFrom-Json -ErrorAction Stop}catch{}
   }
 }
 if($step.exitCode -ne 0 -or $receipt.ok -ne $true -or ($Check -and !(& $Check $receipt))){
   $step.status='failed'
   $step.log="release-$Name.log"
   $output | Set-Content -LiteralPath (Join-Path $report $step.log) -Encoding UTF8
   $script:exitCode=if($step.exitCode -ne 0){$step.exitCode}else{1}
   throw "Windows release review failed: $Name (see $($step.log))."
 }
 $step.status='passed'
 $step.result=$receipt
}

function CountLine([string]$text,[string]$key){
 $m=[regex]::Match($text,("(?m)(?:^# |^ℹ )"+$key+" ([0-9]+)\s*$"))
 if($m.Success){return [int]$m.Groups[1].Value}
 return $null
}
Push-Location -LiteralPath $project
try{
 $env:WHALELIFE_ROOT=$upstream
 $env:npm_config_update_notifier='false'
 $env:QX_BASE=$project
 $env:QX_AUDIT_PROJECT=$project
 if(!$ReleaseReview -and ($DshElectron -or $DshCoreArchive)){throw 'OEM DSH 路径只用于 -ReleaseReview。'}
 if($TidePatch -and !$LifecycleReview){throw '-TidePatch 只用于 -LifecycleReview。'}
 if($LifecycleReview){
   if(!$TidePatch -or !(Test-Path -LiteralPath $TidePatch -PathType Leaf)){
     throw '完整生命周期验收需要 -TidePatch，指向本机原始 QQ-Tide.patch 附件，不要把它加入仓库。'
   }
   $tidePatchPath=(Resolve-Path -LiteralPath $TidePatch).ProviderPath
 }
 if($ReleaseReview){
   if(!$IsWindows -or $InstallTrial -or $Commit -cnotmatch '^[a-f0-9]{40}$' -or !$Chromium){
     throw '发布离线验收需要 Windows、-Commit 完整 SHA、-Chromium 本机浏览器；不能与 -InstallTrial 同用。'
   }
   if([bool]$DshElectron -ne [bool]$DshCoreArchive){throw 'OEM DSH 专项需要同时指定 -DshElectron 和 -DshCoreArchive。'}
   $git=(Get-Command git -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
   Confirm-ReviewCheckout $project $Commit
   Confirm-ReviewCheckout $upstream $release.whaleLifeCommit -TrackedOnly
   $chromiumPath=(Resolve-Path -LiteralPath $Chromium).ProviderPath
   if($DshElectron){
     $dsh=(Resolve-Path -LiteralPath $DshElectron).ProviderPath
     $core=(Resolve-Path -LiteralPath $DshCoreArchive).ProviderPath
   }
   $cache=if($env:NUGET_PACKAGES){$env:NUGET_PACKAGES}else{Join-Path $env:USERPROFILE '.nuget/packages'}
   if($cache -notmatch '^[A-Za-z]:[\\/]' -or !(Test-Path -LiteralPath $cache -PathType Container)){
     throw '本机 NuGet 缓存不存在；离线验收不会下载包。请把 NUGET_PACKAGES 指向已有的本地包目录。'
   }
   foreach($key in @('QX_EDGE','NUGET_PACKAGES','GIT_ALLOW_PROTOCOL')){
     $previous[$key]=[Environment]::GetEnvironmentVariable($key)
   }
   $env:QX_EDGE=$chromiumPath
   $env:NUGET_PACKAGES=(Resolve-Path -LiteralPath $cache).ProviderPath
   $env:GIT_ALLOW_PROTOCOL='file'
 }
 foreach($tag in @('05','06','07','08','091','091POST','010','011','012','013','0131','0133','0134','0135','0136','0137','01310')){
   $key="QX${tag}_CHECKOUT"
   $previous[$key]=[Environment]::GetEnvironmentVariable($key)
   $src=Get-Variable -Name ("Baseline"+$tag) -ValueOnly
   if (!$src){$src=$previous[$key]}
   if ($src){[Environment]::SetEnvironmentVariable($key,(Resolve-Path -LiteralPath $src).ProviderPath,'Process')}
   elseif ($RequireFullOffline){throw "Full offline acceptance requires -Baseline$tag or $key."}
 }
 if($RequireFullOffline -and !$Python){throw 'Full offline acceptance requires browser testing.'}
 $node=(Get-Command node -ErrorAction Stop).Source
 if($LifecycleReview){$result.releaseReview.nodeVersion=(& $node --version)}
 $report=[IO.Path]::GetFullPath($ReportDir)
 if([IO.File]::Exists($report)){throw 'Report destination must be a directory.'}
 if($ReleaseReview){
   $root=[IO.Path]::GetFullPath((& $git -C $project rev-parse --show-toplevel))
   foreach($base in @($root,$upstream,'D:\0QX-WhaleLife-Trial')){
     $base=[IO.Path]::TrimEndingDirectorySeparator($base)
     if($report -ieq $base -or $report.StartsWith($base+'\',[StringComparison]::OrdinalIgnoreCase)){
       throw '发布验收报告须放在源代码、固定宿主和日用根以外的新目录。'
     }
   }
   if(Test-Path -LiteralPath $report){throw '发布验收请指定还不存在的报告目录。'}
 }
 [void][IO.Directory]::CreateDirectory($report)
 $reportFiles=@("qx-$version-acceptance.json","qx-$version-acceptance.md")|ForEach-Object {Join-Path $report $_}
 foreach($file in $reportFiles){ if(Test-Path -LiteralPath $file){throw 'Use a new report directory; existing reports are not overwritten.'}}
 $write=$true
 $npm=if($IsWindows){(Get-Command npm.cmd -ErrorAction Stop).Source}else{(Get-Command npm -ErrorAction Stop).Source}
 $py=if($Python){(Get-Command $Python -ErrorAction Stop).Source}else{$null}
 if($InstallTrial){
   if(-not $IsWindows -or !$TrialRoot -or $Commit -cnotmatch '^[a-f0-9]{40}$'){throw 'InstallTrial requires Windows, a disposable -TrialRoot and exact commit.'}
   $trial=[IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($TrialRoot))
   $known='D:\0QX-WhaleLife-Trial'
   if($trial -ieq $known -or $trial.StartsWith($known+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'The active installation and its subdirectories are not isolated trial roots.'}
   foreach($existing in @('.qx-desktop','native-life','v040')){
     if(Test-Path -LiteralPath (Join-Path $trial $existing)){throw 'InstallTrial accepts a fresh trial root only; an existing QX installation was not modified.'}
   }
 }
 for($i=1;$i -le $Runs;$i++){
   Write-Host ("Node offline round {0}/{1}" -f $i,$Runs)
   $previousNodeOptions=$env:NODE_OPTIONS
   try {
     # TAP summary lines are ASCII and remain parseable under Windows code pages.
     $env:NODE_OPTIONS=("$previousNodeOptions --test-reporter=tap").Trim()
     $out=@(& $npm test 2>&1)
     $rc=$LASTEXITCODE
   } finally { $env:NODE_OPTIONS=$previousNodeOptions }
   $lines=$out -join [char]10
   $row=[ordered]@{round=$i;nodeExit=$rc;tests=(CountLine $lines 'tests');passed=(CountLine $lines 'pass');failed=(CountLine $lines 'fail');skipped=(CountLine $lines 'skipped');cancelled=(CountLine $lines 'cancelled');todo=(CountLine $lines 'todo');browser='not-requested'}
   $result.runs+=@($row)
   if($rc -ne 0 -or $row.tests -lt 1 -or $row.failed -ne 0 -or $row.cancelled -ne 0 -or $row.todo -ne 0 -or ($row.passed+$row.skipped) -ne $row.tests){
     $row.failedFiles=@([regex]::Matches($lines,'(?m)^test at ([a-zA-Z0-9_.\\/-]+\.mjs:\d+:\d+)\s*$')|ForEach-Object {$_.Groups[1].Value})
     $trace=Join-Path $report ('node-failed-round-'+$i+'.tap')
     Set-Content -LiteralPath $trace -Encoding UTF8 -Value $lines
     $exitCode=1;throw 'Node suite did not pass. Read node-failed-round-*.tap in the isolated report.'
   }
   if($RequireFullOffline -and $row.skipped -ne 0){throw 'Full offline acceptance cannot include skipped Node tests.'}
   if($py){
     Write-Host ("Chromium round {0}/{1}" -f $i,$Runs)
     $arguments=@((Join-Path $project 'native-runtime/test-native.py'),'--upstream',$upstream,'--node',$node)
     if($Chromium){$arguments+=@('--chromium',(Resolve-Path -LiteralPath $Chromium).ProviderPath)}
     $browserLog=@(& $py @arguments 2>&1); $brc=$LASTEXITCODE
     $row.browser=if($brc -eq 0){'passed'}else{'failed'}
     if($brc -ne 0){
       $exitCode=1
       if($ReportDir){$browserLog | Set-Content -LiteralPath (Join-Path $ReportDir "browser-failed-round-$i.log") -Encoding UTF8}
       throw 'Native browser suite did not pass. See the report directory or run native-runtime/test-native.py directly.'
     }
   }
 }
 $previousNodeOptions=$env:NODE_OPTIONS
 try {
   $env:NODE_OPTIONS=("$previousNodeOptions --test-reporter=tap").Trim()
   $hostFlow=@(& $npm run test:host 2>&1)
   $hostFlowExit=$LASTEXITCODE
 } finally { $env:NODE_OPTIONS=$previousNodeOptions }
 $hostLines=$hostFlow -join [char]10
 $result.hostFlows=[ordered]@{exitCode=$hostFlowExit;passed=(CountLine $hostLines 'pass');skipped=(CountLine $hostLines 'skipped')}
 if($hostFlowExit -ne 0 -or $result.hostFlows.passed -ne 3 -or $result.hostFlows.skipped -ne 0){
   Set-Content -LiteralPath (Join-Path $report 'host-flow-failed.tap') -Encoding UTF8 -Value $hostLines
   $exitCode=1;throw 'Hosted chat flows did not pass. See host-flow-failed.tap.'
 }
 $fixture=Join-Path $project 'migration-v07/fixtures/minimal'
 $summary=& $node (Join-Path $project 'migration-v07/dry-run.mjs') --snapshot $fixture --as-of '2026-12-15T20:01:00+08:00' --confirm-offline-copy --count-wakes
 if($LASTEXITCODE -ne 0){$exitCode=1;throw 'Synthetic migration dry run failed.'}
 $shape=$summary|ConvertFrom-Json
 $result.migration=[ordered]@{readOnly=($shape.readOnly -eq $true);candidates=[int]$shape.stagedCounts.appointmentCandidates;imported=[int]$shape.stagedCounts.runnableImported}
 $move=& $node (Join-Path $project 'verify-v10/test-native-move.mjs') $project $upstream
 if($LASTEXITCODE -ne 0){$exitCode=1;throw 'Native move test failed.'}
 $result.nativeMove=$move | ConvertFrom-Json
 if(!$result.nativeMove.ok){$exitCode=1;throw 'Native move test result was not a pass.'}
 $privateProbe=& $node (Join-Path $project 'verify-v10/test-native-private.mjs') $project $upstream
 $privateExit=$LASTEXITCODE
 $result.nativePrivate=$privateProbe | ConvertFrom-Json
 if($privateExit -ne 0 -or !$result.nativePrivate.ok){$exitCode=1;throw 'Native private integration did not pass.'}
 foreach($probe in @(
   @{field='nativeBudget';file='verify-v10/test-native-private.mjs';mode='--budget-probe'},
   @{field='nativeDiary8k';file='verify-v11/test-native-continuity.mjs';mode='--diary-8k'}
 )){
   $probeJson=& $node (Join-Path $project $probe.file) $project $upstream $probe.mode
   if($LASTEXITCODE -ne 0){$exitCode=1;throw ('Native 8192 acceptance failed: '+$probe.field)}
   $result[$probe.field]=$probeJson | ConvertFrom-Json
   if(!$result[$probe.field].ok){$exitCode=1;throw ('Native 8192 acceptance did not pass: '+$probe.field)}
 }
 $pwsh=(Get-Command pwsh -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
 $restore=& $pwsh -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'Test-UpdateRecovery.ps1')
 if($LASTEXITCODE -ne 0){$exitCode=1;throw 'Local synthetic recovery test did not pass.'}
 $result.updateRecovery=$restore|ConvertFrom-Json
 if(!$result.updateRecovery.ok){$exitCode=1;throw 'Local synthetic recovery test did not pass.'}
 if($ReleaseReview){
   Invoke-ReviewProbe 'sessionNotes' 'verify-v10/test-native-private.mjs' @($project,$upstream,'--session-notes')
   Invoke-ReviewProbe 'nativeHandoff' 'continuity/tests/handoff-native.probe.mjs' @($upstream)
   Invoke-ReviewProbe 'activatedRecovery' 'verify-v13/profile-backup-windows.mjs' @($upstream,$pwsh,'--activated') {
     param($r) $r.activatedRecovery.candidate -ceq $Commit -and $r.restoredEdge -eq $true
   }
   if($DshElectron){
     $oem=@($project,$upstream,$dsh,$core,$chromiumPath,$Commit)
     Invoke-ReviewProbe 'oemDshWrite' 'verify-v13/dsh-oem-write-edge.mjs' ($oem+@('write'))
     Invoke-ReviewProbe 'oemDshProgress' 'verify-v13/dsh-oem-write-edge.mjs' ($oem+@('progress'))
   }
   if($LifecycleReview){
     Invoke-ReviewProbe 'semanticMemory' 'verify-v10/test-native-private.mjs' @($project,$upstream,'--semantic-memory') {
       param($r) $r.ok -is [bool] -and $r.step -ceq 'semantic-memory' -and $r.semanticMemory -eq $true -and
         $r.syntheticOnly -eq $true -and $r.external -eq 0 -and $r.paid -eq 0 -and $r.nativeArchive -eq $true -and
         $r.modelProposal -eq $true -and $r.canceledPlan -eq $true -and $r.revisedPreference -eq $true -and
         $r.exactEvidence -eq $true -and $r.unknownPending -eq $true -and $r.dreamRealitySeparated -eq $true -and
         $r.thirdPartyTagged -eq $true -and $r.assistantNotEvidence -eq $true -and $r.rewindSourceWithdrawn -eq $true -and
         $r.restartAndModelSwitch -eq $true -and $r.reaffirmationEvidenceUnion -eq $true -and
         $r.renewedIdenticalPlan -eq $true -and $r.ambiguousReferenceDeferred -eq $true -and
         $r.priorContextDisambiguated -eq $true -and $r.wireCalls -gt 0 -and $r.batchCalls -gt 0 -and
         $r.opportunisticContinuations -gt 0 -and $r.busyQueuePrioritized -eq $true -and
         $r.busyQueueDeferred -gt 0 -and $r.emptyAndDailyLimitDistinguished -eq $true
     }
     Invoke-ReviewProbe 'semanticSchedule' 'verify-v10/test-native-private.mjs' @($project,$upstream,'--semantic-schedule') {
       param($r) $r.ok -is [bool] -and $r.step -ceq 'daily-limit-after-second-host-restart' -and
         $r.semanticSchedule -eq $true -and $r.syntheticOnly -eq $true -and $r.paidRequests -eq 0 -and
         $r.requests -eq 2 -and $r.semanticScheduleCalls -eq 1 -and $r.emptyNextTimer -eq $true -and
         $r.automaticDiaryAfterRestart -eq $true -and $r.automaticDiaryStarmap -eq $true -and
         $r.journalEdge -eq $true -and $r.repeatedTimerSuppressed -eq $true
     }
     Invoke-ReviewProbe 'semanticRecall' 'verify-v10/test-native-private.mjs' @($project,$upstream,'--semantic-recall') {
       param($r) $r.ok -is [bool] -and $r.step -ceq 'semantic-recall' -and $r.syntheticOnly -eq $true -and
         $r.paidCalls -eq 0 -and $r.pinnedHost -ceq $release.whaleLifeCommit -and $r.network.providerLoopback -eq $true -and
         $r.modelSwitch -eq $true -and $r.packets -gt 0 -and $r.topics -gt 0 -and $r.actions -gt 0 -and
         $r.typedQuote -eq $true -and $r.fullClaimAndOriginal -eq $true -and $r.scopeIsNew -eq $true -and
         $r.recalledAfterRestart -eq $true -and $r.retiredProofFiltered -eq $true -and $r.vectorLoopback -eq $true -and
         $r.vectorModes.stale -eq $true -and $r.vectorModes.rebuild -eq $true -and
         $r.vectorModes.offline503 -eq $true -and $r.vectorModes.disabled -eq $true
     }
     Invoke-ReviewProbe 'semanticOwnerRead' 'verify-v13/qq-semantic-wire.mjs' @($upstream,'--owner-read') {
       param($r) $r.ok -is [bool] -and $r.scenario -ceq 'qx-semantic-qq-world' -and $r.baseline -eq $false -and
         $r.platform -ceq 'win32' -and $r.pinnedHost -ceq $release.whaleLifeCommit -and $r.syntheticOnly -eq $true -and
         $r.actualVendorCalls -eq 0 -and $r.realQQ -eq $false -and $r.network.providerLoopback -eq $true -and
         $r.loopbackProviderCalls -gt 0 -and $r.oneBotFrames -gt 0 -and $r.positiveGroundedQuote -eq $true -and
         $r.qqProof.withdrawnInObserve -eq $true -and $r.qqProof.unretainedNotStaged -eq $true -and
         $r.qqProof.tideInToneOnly -eq $true -and $r.qqProof.noteOutbound -eq 0 -and
         $r.qqProof.proactiveAssistantOnly -eq $true -and $r.ownerReadProof.restarted -eq $true -and
         $r.ownerReadProof.queries -gt 0 -and $r.ownerReadProof.inFlightRevocation -eq $true -and
         $r.ownerReadProof.retractedHistoryHidden -eq $true -and $r.ownerReadProof.thirdPartyAndDreamLabelled -eq $true -and
         $r.ownerReadProof.groupDraftUnshared -eq $true -and $r.ownerReadProof.disabledSharingNoOffer -eq $true -and
         $r.ownerReadProof.retention.realRowsAdded -ge 100 -and $r.ownerReadProof.retention.firstEvictionPreservesPending -eq $true -and
         $r.ownerReadProof.retention.prunedPendingNoRetry -eq $true -and $r.ownerReadProof.retention.verifiedFactStillReadable -eq $true -and
         $r.ownerReadProof.retention.removedOriginalLabelled -eq $true -and $r.ownerReadProof.retention.explicitWithdrawalStillApplies -eq $true
     }
     Invoke-ReviewProbe 'diarySources' 'verify-v11/test-native-continuity.mjs' @($project,$upstream,'--diary-sources') {
       param($r) $r.ok -is [bool] -and $r.scenario -ceq 'diary-sources' -and $r.syntheticOnly -eq $true -and
         $r.paidRequests -eq 0 -and $r.providerRequestsOutsideLoopback -eq 0 -and
         ($r.writerRequests -join ',') -ceq '0,1,1,0' -and $r.boundSources -ge 3 -and
         @($r.templateDigests).Count -eq 2 -and @($r.templateDigests | Select-Object -Unique).Count -eq 2 -and
         $r.stableSourceRevision -eq $true -and $r.unspokenReasoningExcluded -eq $true -and
         $r.rawArchiveUnchanged -eq $true -and $r.verbatimQuoteRecovered -eq $true -and $r.previewNonConsuming -eq $true -and
         $r.revocationRemovedProjection -eq $true -and $r.originalRevocation -eq $true -and $r.pairedModelControl -eq $true -and
         $r.failedNoCoverage -eq $true -and $r.interruptedNoCoverage -eq $true -and $r.explicitRetry -eq $true
     }
     Invoke-ReviewProbe 'privateDiagnostics' 'verify-v13/native-private-memory-diagnostics.mjs' @($upstream) {
       param($r) $r.ok -is [bool] -and $r.syntheticOnly -eq $true -and $r.nativeDiagnostics -eq $true -and
         $r.pinnedHost -ceq $release.whaleLifeCommit -and $r.providerLoopback -eq $true -and $r.posts -eq 5 -and
         $r.privatePayloadLeaks -eq 0 -and $r.privateOrdinaryLogLeaks -eq 0 -and $r.ordinaryLogControls -eq 2 -and
         $r.ordinaryRawCapture -eq $true -and ($r.terminalStatus -join ',') -ceq '200,200,422' -and
         $r.failedWithoutRetry -eq 2 -and $r.diagnosticUsage -eq $true -and $r.ordinaryLogUsage -eq $true
     }
     Invoke-ReviewProbe 'nativeContinuity' 'verify-v11/test-native-continuity.mjs' @($project,$upstream) {
       param($r) $r.localOnly -eq $true -and $r.sameNativeTools -eq $true -and $r.rawOriginalsRetained -eq $true -and
         $r.compactProjectionCount -gt 0 -and $r.crossSessionOnCue -eq $true -and $r.reversible -eq $true
     }
     Invoke-ReviewProbe 'memoryLifecycle' 'verify-v10/test-native-private.mjs' @($project,$upstream,'--lifecycle') {
       param($r) $r.syntheticOnly -eq $true -and $r.originalRead -eq $true -and $r.fabricatedQuoteRejected -eq $true -and
         $r.stoppedAfterFailure -eq $true -and $r.unabridgedDiary -eq $true -and $r.unknownWindow -eq $true -and $r.oversizeHeld -eq $true -and
         @($r.plans).Count -eq 2 -and $r.rows -ge 1000 -and $r.noise -ge 900 -and $r.leaked -eq 0 -and $r.falseDrops -eq 0
     }
     Invoke-ReviewProbe 'purgeWire' 'verify-v13/purge-native.mjs' @($upstream,(Join-Path $report 'purge-ui')) {
       param($r) $r.requests -gt 0 -and $r.toolContinuation -eq $true -and $r.optionalLayers -eq $true -and
         $r.restored -eq $true -and $r.screenshots -eq $true -and $r.paidRequests -eq 0 -and $r.realQQ -eq $false -and
         $r.qqOwner -ceq 'loopback' -and $r.qqGroup -ceq 'draft' -and $r.world -eq $true -and $r.diary -eq $true -and
         $r.hipReview -eq $true -and $r.dsh -ceq 'status'
     }
     Invoke-ReviewProbe 'memoryReadonly' 'verify-v13/probe-memory-readonly.mjs' @($upstream) {
       param($r) $r.readonly -eq $true -and $r.externalRequests -eq 0 -and $r.networkSockets -eq 0 -and
         $r.wire.stops -gt 0 -and $r.wire.providerCalls -eq 0 -and $r.wire.skipped -eq 0 -and
         $r.legacy.readonly -eq $true -and $r.legacy.notesScope -ceq 'active-session-only' -and
         $r.legacy.checkedSource -ceq 'verified-desktop-jsonl' -and $r.legacy.withoutLocator -ge 1 -and
         $r.legacy.groups.ownerConfirmed.total -ge 1 -and $r.legacy.groups.manualImport.total -ge 1 -and
         $r.legacy.groups.sessionNotes.total -ge 1 -and $r.legacy.groups.automatic.total -eq 2 -and
         $r.legacy.groups.automatic.locatable -eq 1 -and $r.legacy.groups.automatic.verifiedWeb -eq 1 -and
         $r.legacy.automaticNotVerifiedInDesktop -eq 1 -and $r.legacy.groups.automatic.locatableRatio -eq 0.5 -and
         @($r.legacy.projections | Where-Object {$_.decision -ceq 'old-rule-awaits-review'}).Count -eq 2 -and
         @($r.legacy.projections | Where-Object {$_.tag -cnotmatch '^[a-f0-9]{12}$'}).Count -eq 0 -and
         $r.legacy.incrementalRepair -eq 1 -and $r.legacy.repeatEffects -eq 0
     }
     $channelShots=Join-Path $report 'channels-ui'
     Invoke-ReviewProbe 'channelEdge' 'verify-v13/channel-ui-edge.mjs' @($upstream,$channelShots) {
       param($r) $r.synthetic -eq $true -and $r.realQQ -eq $false -and $r.realDSH -eq $false -and
         $r.actualVendorCalls -eq 0 -and $r.qqOutbound -eq 0 -and $r.desktopMockModelCalls -gt 0 -and
         $r.qqLoopbackModelCalls -gt 0 -and $r.qqSyntheticDeliveries -gt 0 -and $r.ownerLiveSwitch -eq $true -and
         $r.modelGroupIsolation -eq $true -and $r.desktopAndOwnerConcurrent -eq $true -and $r.changedReceiverDenied -eq $true -and
         (Test-Path -LiteralPath (Join-Path $channelShots 'qq-tide-1220.png') -PathType Leaf) -and
         (Test-Path -LiteralPath (Join-Path $channelShots 'qq-tide-320.png') -PathType Leaf) -and
         (Test-Path -LiteralPath (Join-Path $channelShots 'thoughts-320.png') -PathType Leaf) -and
         (Test-Path -LiteralPath (Join-Path $channelShots 'contact-1220.png') -PathType Leaf)
     }
     Invoke-ReviewProbe 'tideRecovery' 'verify-v13/profile-backup-windows.mjs' @($upstream,$pwsh,'--activated','--tide-patch',$tidePatchPath) {
       param($r) $r.activatedRecovery.candidate -ceq $Commit -and $r.restoredEdge -eq $true -and
         $r.tideLifecycle.verifiedBaseline -eq $true -and $r.tideLifecycle.exactOlderProgramRestored -eq $true -and
         $r.tideLifecycle.restoredProfileManagedReupgrade -eq $true
     }
     Invoke-ReviewProbe 'autonomousLife' 'native-runtime.test.mjs' @('--test-name-pattern=QQ native console') {
       param($r) $r.syntheticOnly -eq $true -and $r.realQQ -eq $false -and $r.paidRequests -eq 0 -and
         $r.platform -ceq 'win32' -and $r.pinnedHost -ceq $release.whaleLifeCommit -and
         $r.backgroundRequests -ge 8 -and $r.qqProactiveAttempts -eq 3 -and $r.qqAcknowledged -eq 2 -and $r.qqUncertain -eq 1 -and
         $r.desktopAssistantSaved -eq 1 -and $r.sourceRetractions -ccontains 'observe-recall' -and
         $r.sourceRetractions -ccontains 'desktop-rewind' -and $r.verified -ccontains 'observe-cooldown' -and
         $r.verified -ccontains 'unknown-reserves-cap' -and $r.verified -ccontains 'recovery-no-late-contact' -and
         $r.verified -ccontains 'fresh-after-recovery' -and $r.recovery.preserved -eq $true -and
         $r.recovery.staleRequests -eq 0 -and $r.recovery.staleFrames -eq 0 -and
         $r.recovery.freshRequests -eq 2 -and $r.recovery.freshFrames -eq 1
     } -Scenario 'qx-autonomous-life'
     Invoke-ReviewProbe 'modelAwareness' 'verify-v10/test-native-private.mjs' @($project,$upstream,'--model-awareness') {
       param($r) $r.modelAwareness -eq $true -and $r.syntheticOnly -eq $true -and $r.external -eq 0 -and $r.paid -eq 0 -and
         $r.firstSwitchEvidence -eq $true -and $r.unknownReport -eq $true -and $r.restartAfterCompression -eq $true -and
         $r.lateReply -eq $true -and $r.priorQuote -eq $true
     }
     Invoke-ReviewProbe 'trayOffline' 'installer/Test-QX-TrayLifecycle.ps1' @('-Upstream',$upstream) {
       param($r) $r.windowsIsolated -eq $true -and $r.clockSimulated -eq $true -and $r.trayHidden -eq $true -and
         $r.reactivatedSameHost -eq $true -and $r.stopped -eq $true -and $r.realQQ -eq 0 -and $r.realSleep -ceq 'not-tested' -and
         $r.startup -ceq 'shortcut-sandbox' -and $r.coldStarts -ge 2 -and $r.live.keptSession -eq $true -and
         $r.live.timerPreserved -eq $true -and $r.live.scheduledBeforeTimer -eq $true -and
         $r.live.loopbackOneBot -eq $true -and $r.live.connections -eq 1 -and $r.live.coldQQ -ceq 'off' -and $r.live.sendRequests -eq 0 -and
         $r.overnight.cropHours -eq 10 -and $r.overnight.repeated -eq 0 -and $r.overnight.clockRollback -eq $true -and
         $r.overnight.networkAttempts -eq 0 -and $r.overnight.offlineOvernight.cropHours -eq 34 -and
         $r.overnight.offlineOvernight.due -eq 1 -and $r.overnight.offlineOvernight.thoughts -ge 2 -and
         $r.overnight.offlineOvernight.replayed -eq 0 -and $r.overnight.offlineOvernight.freshOpportunity -eq $true -and
         $r.foreground.webViewProcesses -gt 0 -and $r.cold.webViewProcesses -eq 0
     } -PowerShell
   }
   Confirm-ReviewCheckout $project $Commit
   Confirm-ReviewCheckout $upstream $release.whaleLifeCommit -TrackedOnly
 }
 if($InstallTrial){
   Write-Host 'Installing only in the provided isolated trial root, without modifying a shortcut.'
   & $pwsh -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'Install-QX.ps1') -Root $trial -Commit $Commit -Channel $Channel -NoShortcut -Apply | Out-Host
   $trialExit=$LASTEXITCODE
   $result.install=if($trialExit -eq 0){'isolated-install-passed'}else{'isolated-install-failed'}
   if($trialExit -ne 0){$exitCode=1;throw 'Isolated Windows install did not complete.'}
 }
 $result.ok=$true
 $exitCode=0
}catch{
 Write-Error -ErrorAction Continue $_.Exception.Message
}finally{
 if($write){
   $compact=$result|ConvertTo-Json -Depth 8
   Set-Content -LiteralPath $reportFiles[0] -Encoding UTF8 -Value $compact
   $md=@("# 千星 $version 隔离验收",'',('完成：'+$result.ok),('安装：'+$result.install),'')
   foreach($row in $result.runs){$md+="- 第 $($row.round) 轮：Node $($row.passed)/$($row.tests)，跳过 $($row.skipped)，Chromium $($row.browser)。"}
   if($ReleaseReview){
     $md+=@('',('候选 SHA：'+$Commit),('固定宿主 SHA：'+$release.whaleLifeCommit),('执行目录：'+$project),'')
     foreach($name in $stages.Keys){
       $step=$stages[$name]
       $detail=if($step.log){'，日志 '+$step.log}elseif($step.reason){'，'+$step.reason}else{''}
       $md+="- $($name)：$($step.status)$detail"
     }
     $md+='本轮是隔离合成资料和离线服务；不是日用安装或付费模型验收。'
   }
   $md+='不收集个人数据、账号、日志正文或密钥。跳过不算通过；未运行 Windows 托盘测试不可写成实测。'
   Set-Content -LiteralPath $reportFiles[1] -Encoding UTF8 -Value $md
   $compact
 }
 foreach($name in $previous.Keys){[Environment]::SetEnvironmentVariable($name,$previous[$name],'Process')}
 Pop-Location
}
exit $exitCode
