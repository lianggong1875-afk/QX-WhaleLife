#Requires -Version 7.4
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Root,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Commit,
  [ValidateSet("0.5.0","0.8.0","0.9.1")][string]$BaselineVersion="0.5.0",
  [switch]$Apply,
  [switch]$VerifySleep,
  [switch]$Prepare
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
# Located under host-trials/windows-acceptance. All installed data must be in the one explicitly named trial.
$project=Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
. (Join-Path $project 'installer/Common.ps1')
$base=if($BaselineVersion -eq '0.9.1'){'c831c3149fe4acb624fe98e79a9650c8de7f4f5d'}elseif($BaselineVersion -eq '0.8.0'){'69bc078e7c83c38af11619278dfb0dc15a2ec202'}else{'054c9fa306cd930a5cc05b3e30b246ab31063a44'}
$manifest=Join-Path $project 'desktop-release.json'
$receipt=[ordered]@{
  mode='preview';platform=[Runtime.InteropServices.RuntimeInformation]::OSDescription;ok=$false;blocked=$null;
  baselineVersion=$BaselineVersion;baselineSmoke='not-run';candidateBuild='not-run';upgrade='not-run';windowsDesktop='not-run';windowsTray='not-run';
  crashLockRecovery='not-run';actualSleep='not-run';shortcutUnchanged='not-run';sameDataRoot='not-run'
  operator='not-run';privateChat='not-run';interruptedUpdate='not-run';sourcePreparation='not-requested'
}
$L=$null;$baselineDirectory=$null;$baselineKnownStopped=$true;$sleepConfig=$null;$sleepProcess=$null;
$stage='platform';$exitCode=2;$previousBuildEnv=@{};$checkStarted=$false
function CheckTrial([string]$Location) {
  $full=LocalPath $Location
  if((Split-Path -Leaf $full) -cnotmatch '^QX-Windows-Acceptance-[A-Za-z0-9][A-Za-z0-9-]{0,39}$'){
    throw 'Use a disposable root named QX-Windows-Acceptance-<name>.'
  }
  if($full -imatch '(?:^|\\)(?:0QX-WhaleLife-Trial|0DSH-Official|qx-workspace|native-life|horon)(?:\\|$)'){
    throw 'Production or nested installation root refused.'
  }
  NoLinks $full
  return $full
}
function ReadHash([string]$File) {
  NoLinks $File
  if(Test-Path -LiteralPath $File -PathType Leaf){return (Get-FileHash -Algorithm SHA256 -LiteralPath $File).Hash}
  return $null
}
function CandidateRelease(){
  $info=Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
  if($info.version -cnotmatch '^[01]\.\d{1,4}\.\d{1,4}$' -or $info.nativeDataFormat -cne 'QX_WHALELIFE_NATIVE_HOST_V1'){
    throw 'Missing or unsupported candidate release manifest.'
  }
  return $info.version
}
function StartFixture([string]$Binary,[string[]]$Flags) {
  $psi=[Diagnostics.ProcessStartInfo]::new($Binary)
  $psi.WorkingDirectory=[IO.Path]::GetDirectoryName($Binary)
  $psi.UseShellExecute=$false;$psi.CreateNoWindow=$true
  foreach($argument in $Flags){$psi.ArgumentList.Add($argument)}
  return [Diagnostics.Process]::Start($psi)
}
function ConfirmSleep([hashtable]$Layout,[hashtable]$Dependencies,[string]$Binary,[string]$BaseDirectory){
  $dir=Join-Path $BaseDirectory 'sleep-app';[void][IO.Directory]::CreateDirectory($dir)
  $data=Join-Path $dir 'data'
  Config $dir $Layout $Dependencies.Node $data (Join-Path $dir 'webprofile')
  $cfg=Join-Path $dir 'install.json';$endpoint=Join-Path $data 'native-runtime.json'
  $script:sleepConfig=$cfg
  $script:sleepProcess=StartFixture $Binary @('--tray','--config',$cfg)
  if(!$script:sleepProcess){throw 'Windows sleep fixture did not start.'}
  $watch=[Diagnostics.Stopwatch]::StartNew()
  while(!(Test-Path -LiteralPath $endpoint -PathType Leaf) -and !$script:sleepProcess.HasExited -and $watch.ElapsedMilliseconds -lt 35000){Start-Sleep -Milliseconds 250}
  if(!(Test-Path -LiteralPath $endpoint -PathType Leaf)){throw 'Windows sleep fixture has no endpoint.'}
  $before=Get-Content -LiteralPath $endpoint -Raw | ConvertFrom-Json
  $begin=Get-Date
  Write-Host '仅现在：用 Windows 系统菜单手工睡眠一次，唤醒后按 Enter。脚本不会命令系统睡眠。'
  [void](Read-Host)
  $after=Get-Content -LiteralPath $endpoint -Raw | ConvertFrom-Json
  if($script:sleepProcess.HasExited -or $before.pid -ne $after.pid -or $before.instance -cne $after.instance){throw 'Process identity changed during manual sleep check.'}
  if($after.url -cnotmatch '^http://127\.0\.0\.1:[0-9]{1,5}$'){throw 'Fixture endpoint not loopback.'}
  $opts=@{Uri=($after.url+'/__qx_native_ready');TimeoutSec=3;MaximumRedirection=0;NoProxy=$true}
  $heartbeat=Invoke-RestMethod @opts
  if($heartbeat.pid -ne $before.pid -or $heartbeat.instance -cne $before.instance){throw 'Post-wake fixture heartbeat did not match.'}
  $slept=@(Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Kernel-Power';Id=42;StartTime=$begin} -MaxEvents 1 -ErrorAction SilentlyContinue).Count
  $woke=@(Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Power-Troubleshooter';Id=1;StartTime=$begin} -MaxEvents 1 -ErrorAction SilentlyContinue).Count
  if((Launch $Binary @('--request-stop','--config',$cfg) 45) -ne 0 -or !$script:sleepProcess.WaitForExit(5000)){throw 'Sleep fixture did not stop safely.'}
  $script:sleepConfig=$null
  if(!$slept -or !$woke){return 'manual-heartbeat-ok-system-sleep-unverified'}
  return 'passed-windows-event-and-same-host'
}
try {
  if(!$IsWindows){throw 'Windows only. Cloud PowerShell parsing is not genuine Windows acceptance.'}
  if($VerifySleep -and !$Apply){throw 'VerifySleep needs explicit Apply and an interactive operator.'}
  $stage='trial-path'
  $trial=CheckTrial $Root
  $tools=Dependencies
  if($Prepare){
    # Provisioned fixtures require an unused, direct drive child. No parent profile may be reused.
    if(!$Apply -or (Test-Path -LiteralPath $trial) -or
       [IO.Path]::GetDirectoryName($trial) -ine [IO.Path]::GetPathRoot($trial)){throw 'Prepare needs -Apply and a new direct drive child.'}
    $stage='verify-fixture-source'
    if((Capture $tools.Git @('-C',$project,'rev-parse','HEAD') 'Not a Git checkout.').Trim() -cne $Commit -or
       @(Capture $tools.Git @('-C',$project,'status','--porcelain','--untracked-files=all') 'Cannot check source.').Count){
        throw 'Candidate must be clean and exact.'
    }
    $stage='prepare-trial'
    [void](New-Item -ItemType Directory -Path $trial -ErrorAction Stop)
    $trialSource=Join-Path $trial 'qx-workspace'
    $trialHost=Join-Path $trial 'whalelife-pinned'
    # Clone only public/vendor sources and the selected development branch, not any personal installation.
    $null=Capture $tools.Git @('clone','--single-branch','--no-tags','--branch',$script:StableBranch,'--no-checkout',$script:Origin,$trialSource) 'Cannot fetch QX.'
    $null=Capture $tools.Git @('-C',$trialSource,'checkout','-B',$script:StableBranch,$base) 'Cannot select baseline.'
    $null=Capture $tools.Git @('init','-q',$trialHost) 'Cannot initialize host checkout.'
    $null=Capture $tools.Git @('-C',$trialHost,'fetch','--depth','1','--no-tags','https://github.com/iinukami/whalelife.git',$script:Pin) 'Cannot fetch pinned host.'
    $null=Capture $tools.Git @('-C',$trialHost,'checkout','--detach',$script:Pin) 'Cannot select pinned host.'
    $null=Capture (ProgramPath npm.cmd) @('--prefix',$trialHost,'ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund') 'Host dependency installation failed.'
    $receipt.sourcePreparation='isolated-source-only'
  }
  $L=Layout $trial
  foreach($name in @('.qx-desktop','native-life','v040','app','previous','stage')){
    if(Test-Path -LiteralPath (Join-Path $L.Root $name)){throw 'Use a fresh trial root with no existing app or data.'}
  }
  $stage='candidate-checkout'
  FixedUpstream $L $tools.Git
  $which=CandidateRelease
  $candidateHead=(Capture $tools.Git @('-C',$project,'rev-parse','HEAD') 'Candidate source must be a Git checkout.').Trim()
  if($candidateHead -cne $Commit){throw 'Running scripts must come from the exact candidate SHA.'}
  if(@(Capture $tools.Git @('-C',$project,'status','--porcelain','--untracked-files=all') 'Cannot verify candidate cleanliness.').Count){
    throw 'Candidate checkout has local modifications.'
  }
  $stage='baseline-checkout'
  if((Capture $tools.Git @('-C',$L.Repo,'rev-parse','HEAD') 'Local baseline is not a Git checkout.').Trim() -cne $base){
    throw 'Trial source must be at the selected verified baseline SHA, on the acceptance branch.'
  }
  if((Capture $tools.Git @('-C',$L.Repo,'branch','--show-current') 'Cannot check trial branch.').Trim() -cne $script:StableBranch -or
     @(Capture $tools.Git @('-C',$L.Repo,'status','--porcelain','--untracked-files=all') 'Cannot check baseline cleanliness.').Count){
    throw 'Trial source must be a clean baseline on the acceptance branch.'
  }
  $origin=(Capture $tools.Git @('-C',$L.Repo,'remote','get-url','origin') 'Cannot verify trial origin.').Trim().TrimEnd('/')
  if($origin -ine $script:Origin -and $origin -ine $script:Origin.Substring(0,$script:Origin.Length-4)){throw 'Unexpected trial origin.'}
  if(!$Apply){$receipt.ok=$true;$exitCode=0}else{
  $receipt.mode='isolated-apply';$exitCode=1
  $desktop=[Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
  $shortcut=if($desktop){Join-Path $desktop '千星 WhaleLife.lnk'}else{$null}
  $shortcutHash=if($shortcut){ReadHash $shortcut}else{$null}
  $stage='build-baseline'
  [void][IO.Directory]::CreateDirectory($L.Managed)
  $baselineDirectory=Join-Path $L.Managed ('test-'+[Guid]::NewGuid().ToString('N'))
  CreateOwned $baselineDirectory
  $buildEnv=@{
    DOTNET_CLI_HOME=(Join-Path $baselineDirectory 'dotnet-home');
    NUGET_PACKAGES=(Join-Path $baselineDirectory 'nuget');
    NUGET_HTTP_CACHE_PATH=(Join-Path $baselineDirectory 'nuget-http');
    NUGET_SCRATCH=(Join-Path $baselineDirectory 'nuget-tmp');
    DOTNET_GENERATE_ASPNET_CERTIFICATE='false'; DOTNET_CLI_TELEMETRY_OPTOUT='1'
  }
  foreach($key in $buildEnv.Keys){
    $previousBuildEnv[$key]=[Environment]::GetEnvironmentVariable($key)
    [Environment]::SetEnvironmentVariable($key,$buildEnv[$key])
  }
  CreateOwned $L.App
  Utf8 (Join-Path $L.Managed 'install.guard') ''
  $build=Join-Path $L.Project 'desktop/QX.WhaleLife.Desktop.csproj'
  $intermediate=(Join-Path $baselineDirectory 'obj')+'\'
  $output=(Join-Path $baselineDirectory 'bin')+'\'
  [void](Capture $tools.DotNet @('publish',$build,'-c','Release','-r','win-x64','--self-contained','false','-o',$L.App,
    "-p:BaseIntermediateOutputPath=$intermediate","-p:BaseOutputPath=$output", '--source','https://api.nuget.org/v3/index.json') 'Baseline desktop build failed.')
  $binary=Join-Path $L.App $script:Exe
  $baselineCfg=Join-Path $L.App 'install.json'
  $stage='smoke-baseline'
  Config $L.App $L $tools.Node $L.Native (Join-Path $L.Native 'webview-profile')
  $baselineKnownStopped=$false
  if((Launch $binary @('--smoke','--config',$baselineCfg) 70) -ne 0){throw 'Baseline smoke did not complete.'}
  if(Test-Path -LiteralPath (Join-Path $L.Native 'native-runtime.lock')){throw 'Baseline smoke did not release its owned lock.'}
  $baselineKnownStopped=$true
  Utf8 (Join-Path $L.Managed 'native-owner-v1') 'qx-native-v1'
  $configPath=Join-Path $L.Native 'host/config/config.json'
  $formatPath=Join-Path $L.Native 'native-runtime.format'
  $configHash=ReadHash $configPath
  if(!$configHash -or ((Get-Content -LiteralPath $formatPath -TotalCount 1).Trim() -cne $script:NativeFormat)){
    throw 'Baseline fixture did not create a compatible V1 state.'
  }
  $receipt.baselineSmoke='passed-win-x64-smoke'
  $stage='candidate-upgrade'
  $pwsh=ProgramPath pwsh
  $operator=Join-Path $project 'installer/QianXing.ps1'
  & $pwsh -NoProfile -NonInteractive -File $operator -Action Update -Root $L.Root -Commit $Commit -NoShortcut | Out-Host
  if($LASTEXITCODE -ne 0){throw 'Candidate isolated install failed; preserve installer recovery state.'}
  $receipt.candidateBuild='passed-installer-isolated-smoke'
  if((Capture $tools.Git @('-C',$L.Repo,'rev-parse','HEAD') 'Cannot verify upgraded checkout.').Trim() -cne $Commit){
    throw 'Unexpected upgrade SHA.'
  }
  $stage='candidate-boot-from-prior-synthetic-v1'
  if((Launch $binary @('--smoke','--config',$baselineCfg) 70) -ne 0 -or
     (Test-Path -LiteralPath (Join-Path $L.Native 'native-runtime.lock')) -or
     (ReadHash $configPath) -cne $configHash){throw 'Candidate failed on prior synthetic V1 or modified its model/persona config.'}
  $installedManifest=Join-Path $L.Native 'host/plugins/qx-life/plugin.yaml'
  NoLinks $installedManifest
  if(!(Select-String -LiteralPath $installedManifest -Pattern ('^version:\s*'+[regex]::Escape($which)+'\s*$') -Quiet)){
    throw 'Candidate did not update the isolated managed qx-life plugin.'
  }
  $receipt.sameDataRoot='booted-with-v1-synthetic-config-unchanged'
  $receipt.upgrade='passed-selected-baseline-to-fixed-candidate-no-shortcut'
  $stage='operator-with-isolated-data'
  & $pwsh -NoProfile -NonInteractive -File $operator -Action Diagnose -Root $L.Root | Out-Host
  if($LASTEXITCODE -ne 0){throw 'Operator diagnostics failed.'}
  $live=Join-Path $L.Native 'native-runtime.json'
  & $pwsh -NoProfile -NonInteractive -File $operator -Action Start -Root $L.Root | Out-Host
  if($LASTEXITCODE -ne 0){throw 'Normal app launch request failed.'}
  $checkStarted=$true
  $watch=[Diagnostics.Stopwatch]::StartNew()
  while(!(Test-Path -LiteralPath $live -PathType Leaf) -and $watch.ElapsedMilliseconds -lt 35000){Start-Sleep -Milliseconds 250}
  $ep=Get-Content -LiteralPath $live -Raw|ConvertFrom-Json
  if($ep.url -cnotmatch '^http://127\.0\.0\.1:[1-9][0-9]{0,4}$'){throw 'Not a private endpoint.'}
  $beat=Invoke-RestMethod -Uri ($ep.url+'/__qx_native_ready') -TimeoutSec 5 -MaximumRedirection 0 -NoProxy
  if($ep.pid -ne $beat.pid -or $ep.instance -cne $beat.instance){throw 'Runtime identity mismatch.'}
  & $pwsh -NoProfile -NonInteractive -File $operator -Action Stop -Root $L.Root | Out-Host
  if($LASTEXITCODE -ne 0 -or (Test-Path -LiteralPath $live) -or (Test-Path -LiteralPath (Join-Path $L.Native 'native-runtime.lock'))){throw 'Normal app did not stop.'}
  $checkStarted=$false
  foreach($action in @('Recover','CleanCache')){
    & $pwsh -NoProfile -NonInteractive -File $operator -Action $action -Root $L.Root | Out-Host
    if($LASTEXITCODE -ne 0){throw 'Maintenance action failed.'}
  }
  if((ReadHash $configPath) -cne $configHash){throw 'Synthetic config changed after maintenance.'}
  $receipt.operator='passed-normal-start-readiness-stop-diagnostics-cleanup'
  $stage='recovery-fixture'
  $check=& $pwsh -NoProfile -NonInteractive -File (Join-Path $L.Project 'installer/Test-UpdateRecovery.ps1')
  if($LASTEXITCODE -ne 0 -or !($check|ConvertFrom-Json).ok){throw 'Git and app recovery simulation failed.'}
  $receipt.interruptedUpdate='passed-synthetic'
  $stage='private-chat-fixture'
  $check=& $tools.Node (Join-Path $L.Project 'host-trials/test-native-private.mjs') $L.Project $L.Upstream
  if($LASTEXITCODE -ne 0 -or !($check|ConvertFrom-Json).ok){throw 'Private native provider-boundary test failed.'}
  $receipt.privateChat='passed-native-host-synthetic-models'
  $stage='native-windows-desktop'
  & $pwsh -NoProfile -NonInteractive -File (Join-Path $L.Project 'install-v05/Test-QX-Desktop.ps1') -Root $L.Root -Rounds 3 | Out-Host
  if($LASTEXITCODE -ne 0){throw 'Native WebView2 driver did not pass all three isolated rounds.'}
  $receipt.windowsDesktop='passed-3-isolated-rounds'
  $stage='native-windows-tray'
  & $pwsh -NoProfile -NonInteractive -File (Join-Path $L.Project 'installer/Test-QX-TrayLifecycle.ps1') -Root $L.Root | Out-Host
  if($LASTEXITCODE -ne 0){throw 'Native tray lifecycle test did not pass.'}
  $receipt.windowsTray='passed-isolated'
  $stage='stale-lock'
  & $tools.Node (Join-Path $PSScriptRoot 'test-owned-stale-lock.mjs') --project $L.Project --upstream $L.Upstream --fixture-parent $baselineDirectory | Out-Host
  if($LASTEXITCODE -ne 0){throw 'Native stale-lock fixture did not pass.'}
  $receipt.crashLockRecovery='passed-confirmed-dead-synthetic-owner'
  if($VerifySleep){
    $stage='manual-system-sleep'
    $receipt.actualSleep=ConfirmSleep $L $tools $binary $baselineDirectory
    if($receipt.actualSleep -cne 'passed-windows-event-and-same-host'){
      throw 'A real system sleep and wake event pair was not verified.'
    }
  }
  if($shortcut){if((ReadHash $shortcut) -cne $shortcutHash){throw 'Desktop shortcut changed unexpectedly.'};$receipt.shortcutUnchanged='verified-before-after'}
  $receipt.ok=$true;$exitCode=0
  }
} catch {
  $receipt.blocked=$stage
  Write-Host ('Stopped at '+$stage+'. No production action was intended; failed trial may remain for inspection.')
} finally {
  if($checkStarted){try{[void](Launch $binary @('--request-stop') 45)}catch{}}
  if($sleepConfig){try{[void](Launch $binary @('--request-stop','--config',$sleepConfig) 45)}catch{}}
  if($sleepProcess){$sleepProcess.Dispose()}
  if($baselineDirectory -and $baselineKnownStopped -and $receipt.ok){
    try{CleanOwned $baselineDirectory $L.Managed}catch{Write-Host 'Could not clean managed test files. Inspect the disposable directory.'}
  }
  foreach($key in $previousBuildEnv.Keys){[Environment]::SetEnvironmentVariable($key,$previousBuildEnv[$key])}
  $receipt|ConvertTo-Json -Depth 5
}
exit $exitCode
