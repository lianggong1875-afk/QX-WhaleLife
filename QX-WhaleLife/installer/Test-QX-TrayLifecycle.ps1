#Requires -Version 7.4
[CmdletBinding()]
param(
  [Parameter(Mandatory,ParameterSetName='InstalledTrial')][string]$Root,
  [Parameter(Mandatory,ParameterSetName='Source')][string]$Upstream
)
. (Join-Path $PSScriptRoot 'Common.ps1')
$L=$case=$application=$probe=$trial=$null
$exitCode=26
$facts=[ordered]@{ok=$false;isolated=$true;windowsIsolated=$false;realSleep='not-tested';realQQ=0;trayHidden=$false
  reactivatedSameHost=$false;stopped=$false;foreground=$null;background=$null;step='prepare'}
function WaitUntil([scriptblock]$Check,[int]$Ms,[string]$Failure) {
  $watch=[Diagnostics.Stopwatch]::StartNew()
  while($watch.ElapsedMilliseconds -lt $Ms){
    if(& $Check){return}
    Start-Sleep -Milliseconds 100
  }
  throw $Failure
}
function StartOwned([string[]]$Flags,[string]$LoginCommand) {
  $spec=[Diagnostics.ProcessStartInfo]::new($binary)
  $spec.WorkingDirectory=[IO.Path]::GetDirectoryName($binary)
  $spec.UseShellExecute=$false;$spec.CreateNoWindow=$true
  $spec.Environment['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']='--force-renderer-accessibility'
  $spec.Environment['USERPROFILE']=$case
  if($LoginCommand){$spec.Arguments=$LoginCommand}
  else{foreach($flag in ($Flags+@('--config',$cfg))){$spec.ArgumentList.Add($flag)}}
  $script:application=[Diagnostics.Process]::Start($spec)
  WaitUntil { !$application.HasExited -and (Test-Path -LiteralPath $endpoint -PathType Leaf) } 30000 'Trial endpoint missing.'
  return [IO.File]::ReadAllText($endpoint)|ConvertFrom-Json
}
function Sample($Desk,[int]$NodeId) {
  # Query only children of this WPF process and its own WebView2 browser.
  $Desk.Refresh()
  $node=Get-Process -Id $NodeId
  $children=Get-CimInstance Win32_Process -Filter ("ParentProcessId="+$Desk.Id+" AND Name='msedgewebview2.exe'") -Property ProcessID
  $processes=@(foreach($browser in $children){
    Get-Process -Id $browser.ProcessId
    foreach($p in (Get-CimInstance Win32_Process -Filter ("ParentProcessId="+$browser.ProcessId+" AND Name='msedgewebview2.exe'") -Property ProcessID)){
      Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
    }
  })
  $webBytes=0L;foreach($p in $processes){$webBytes+=$p.WorkingSet64}
  return @{desktopWorkingBytes=$Desk.WorkingSet64;nodeWorkingBytes=$node.WorkingSet64;webViewProcesses=$processes.Count;webViewWorkingBytes=$webBytes}
}
function GetUI($Parent,[string]$Title,[switch]$Owned) {
  $name=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,$Title)
  for($i=0;$i -lt 100;$i++){
    if($Owned){
      $pidMatch=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ProcessIdProperty,$application.Id)
      $match=[System.Windows.Automation.AndCondition]::new($pidMatch,$name)
      $control=$Parent.FindFirst('Children',$match)
    }else{$control=$Parent.FindFirst('Descendants',$name)}
    if($control -and $control.Current.IsEnabled){return $control}
    Start-Sleep -Milliseconds 120
  }
  throw ('No trial control: '+$Title)
}
function InvokeUI($Parent,[string]$Title){
  $item=GetUI $Parent $Title
  $item.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Options {
  WaitUntil {$application.Refresh();$application.MainWindowHandle -ne 0} 20000 'Window not visible.'
  $window=[System.Windows.Automation.AutomationElement]::FromHandle($application.MainWindowHandle)
  InvokeUI $window '窗口与后台'
  return GetUI $window '窗口与后台' -Owned
}
function Checkbox([string]$Name,[bool]$Expected,[switch]$Change) {
  $box=(GetUI $dialog $Name).GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
  if(($box.Current.ToggleState -eq 'On') -ne $Expected){throw 'Saved preference mismatch.'}
  if($Change){$box.Toggle();WaitUntil {($box.Current.ToggleState -eq 'On') -ne $Expected} 2000 'Preference was not saved.'}
}
function Park {
  if(!$application.CloseMainWindow()){throw 'Could not signal the window.'}
  WaitUntil {$application.Refresh();!$application.HasExited -and $application.MainWindowHandle -eq 0 -and (Test-Path -LiteralPath $parked)} 10000 'Tray did not park.'
}
function OpenAgain {
  if((Launch $binary @('--config',$cfg) 12) -ne 0){throw 'Activation failed.'}
  WaitUntil {$application.Refresh();!$application.HasExited -and $application.MainWindowHandle -ne 0 -and !(Test-Path -LiteralPath $parked)} 10000 'Window did not reactivate.'
  $after=[IO.File]::ReadAllText($endpoint)|ConvertFrom-Json
  if($identity.pid -ne $after.pid -or $identity.instance -cne $after.instance){throw 'Activation replaced the host.'}
}
function ConfirmStopped {
  if(!$application.WaitForExit(12000) -or $application.ExitCode -ne 0 -or (Test-Path -LiteralPath $lock) -or
    (Test-Path -LiteralPath $endpoint) -or (Test-Path -LiteralPath $parked)){throw 'Owned host not released.'}
  $application.Dispose();$script:application=$null
}
function Phase([string]$Expected,[string]$Command){
  if($Command){$probe.StandardInput.WriteLine($Command)}
  $read=$probe.StandardOutput.ReadLineAsync()
  if(!$read.Wait(20000) -or !$read.Result){throw 'Missing local fixture receipt.'}
  $reply=$read.Result|ConvertFrom-Json
  if($reply.step -cne $Expected){throw 'Unexpected fixture phase.'}
  return $reply
}
try {
  $tool=Dependencies
  if($Upstream){
    $trial=[IO.Directory]::CreateTempSubdirectory('qx-tray-').FullName
    $L=Layout $trial
    $L.Project=Split-Path -Parent $PSScriptRoot
    $L.Upstream=LocalPath $Upstream
    FixedUpstream $L $tool.Git
    $facts.step='offline-build'
    $packages=if($env:NUGET_PACKAGES){$env:NUGET_PACKAGES}else{Join-Path $env:USERPROFILE '.nuget\packages'}
    $null=Capture $tool.DotNet @('publish',(Join-Path $L.Project 'desktop\QX.WhaleLife.Desktop.csproj'),'-c','Release','-r','win-x64',
      '--self-contained','false','-o',$L.App,'--artifacts-path',(Join-Path $trial 'build'),'-p:NuGetAudit=false','--source',$packages) 'Offline desktop build failed.'
  }else{
    if((LocalPath $Root) -ieq 'D:\0QX-WhaleLife-Trial'){throw 'Use a disposable test root.'}
    $L=Layout $Root
    FixedUpstream $L $tool.Git
  }
  $binary=Join-Path $L.App $script:Exe
  NoLinks $binary
  if(!(Test-Path -LiteralPath $binary -PathType Leaf)){throw 'No desktop binary in trial root.'}
  $helper=Join-Path $L.Project 'acceptance\tray-life.mjs'
  $facts.step='overnight-clock'
  $facts.overnight=(Capture $tool.Node @($helper,'--clock') 'Clock test failed.') | ConvertFrom-Json
  $facts.clockSimulated=$facts.overnight.clockSimulated
  $null=New-Item -ItemType Directory -Path $L.Managed -Force
  $case=Join-Path $L.Managed ('smoke-'+[Guid]::NewGuid().ToString('N'))
  CreateOwned $case
  $data=Join-Path $case 'data'
  $endpoint=Join-Path $data 'native-runtime.json'
  $parked=Join-Path $data 'native-runtime.background'
  $lock=Join-Path $data 'native-runtime.lock'
  $cfg=Join-Path $case 'install.json'
  Config $case $L $tool.Node $data (Join-Path $case 'webview')
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
  $stay='关闭窗口时留在托盘';$login='登录 Windows 后在后台启动'
  $facts.step='tray-preferences'
  $identity=StartOwned @('--tray')
  $dialog=Options
  $facts.step='toggle-first-settings'
  Checkbox $stay $true -Change
  Checkbox $stay $false -Change
  Checkbox $login $false -Change
  $startup=Join-Path $case 'Startup'
  WaitUntil {Test-Path -LiteralPath $startup} 5000 'Sandbox shortcut directory was not created.'
  WaitUntil {Get-ChildItem -LiteralPath $startup -Filter '*.lnk'} 5000 'Sandbox shortcut missing.'
  $link=Get-ChildItem -LiteralPath $startup -Filter '*.lnk'|Select-Object -First 1
  $shortcut=(New-Object -ComObject WScript.Shell).CreateShortcut($link.FullName)
  $cmd=$shortcut.Arguments
  if($shortcut.TargetPath -ine $binary -or $cmd -cne ('--background --config "'+$cfg+'"')){throw 'Unexpected startup target.'}
  InvokeUI $dialog '完成'
  $facts.step='connect-loopback'
  $spec=[Diagnostics.ProcessStartInfo]::new($tool.Node)
  $spec.UseShellExecute=$false;$spec.CreateNoWindow=$true
  $spec.RedirectStandardInput=$true;$spec.RedirectStandardOutput=$true
  foreach($arg in @($helper,$L.Upstream,$case,[string]$identity.pid)){$spec.ArgumentList.Add($arg)}
  $probe=[Diagnostics.Process]::Start($spec)
  $null=Phase attached
  $facts.foreground=Sample $application $identity.pid
  if(!$facts.foreground.webViewProcesses){throw 'No WebView2 process sampled.'}
  $facts.step='minimize-keeps-taskbar'
  $mainWindow=[System.Windows.Automation.AutomationElement]::FromHandle($application.MainWindowHandle)
  $winPattern=$mainWindow.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
  $winPattern.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Minimized)
  Start-Sleep -Milliseconds 600
  $application.Refresh()
  if($application.HasExited -or $application.MainWindowHandle -eq 0 -or (Test-Path -LiteralPath $parked)){throw 'Minimizing should keep the taskbar icon instead of parking to tray.'}
  $winPattern.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Normal)
  Start-Sleep -Milliseconds 300
  $facts.minimizeKeepsTaskbar=$true
  $facts.step='hidden-receive-and-timer'
  Park
  $facts.trayHidden=$true
  $null=Phase timer-and-message hidden
  if((Launch $binary @('--config',$cfg,'--background') 12) -ne 0){throw 'Second hidden launch failed.'}
  $application.Refresh()
  if($application.MainWindowHandle -ne 0){throw 'Hidden launch stole focus.'}
  $facts.background=Sample $application $identity.pid
  $events=Get-Content -LiteralPath (Join-Path $data 'qx-desktop-lifecycle.jsonl') | Select-Object -Skip 1 | ConvertFrom-Json
  $facts.background.suspended=[bool]($events|Where-Object {$_.event -eq 'WebViewSuspend' -and $_.code -eq 1})
  $facts.step='reopen'
  OpenAgain
  $null=Phase restored visible
  $facts.reactivatedSameHost=$true
  if((Launch $binary @('--request-stop','--config',$cfg) 45) -ne 0){throw 'Stop failed.'}
  ConfirmStopped
  $facts.step='sandbox-login'
  foreach($run in 'restarted','cold'){
    $identity=StartOwned @() $cmd
    WaitUntil {Test-Path -LiteralPath $parked} 10000 'Background startup not ready.'
    $application.Refresh()
    if($application.MainWindowHandle -ne 0){throw 'Background startup showed a window.'}
    $facts.live=Phase $run $run
    $facts.cold=Sample $application $identity.pid
    if($facts.cold.webViewProcesses){throw 'Background startup initialized a renderer.'}
    if($run -eq 'restarted'){
      if((Launch $binary @('--request-stop','--config',$cfg) 45) -ne 0){throw 'Cold stop failed.'}
      ConfirmStopped
    }
  }
  $facts.coldStarts=2
  if(!$probe.WaitForExit(4000) -or $probe.ExitCode -ne 0){throw 'Loopback fixture failed.'}
  OpenAgain
  $dialog=Options
  Checkbox $stay $true
  Checkbox $login $true -Change
  WaitUntil {!(Test-Path -LiteralPath $link.FullName)} 5000 'Synthetic login shortcut remains.'
  InvokeUI $dialog '退出千星并停止后台'
  ConfirmStopped
  $facts.step='saved-close-choice'
  $identity=StartOwned @()
  WaitUntil {$application.Refresh();$application.MainWindowHandle -ne 0} 20000 'Saved startup missing.'
  $null=GetUI ([System.Windows.Automation.AutomationElement]::FromHandle($application.MainWindowHandle)) '窗口与后台'
  Park
  OpenAgain
  $dialog=Options
  Checkbox $stay $true -Change
  Checkbox $login $false
  InvokeUI $dialog '完成'
  WaitUntil {$application.Refresh();$application.MainWindowHandle -ne 0 -and $application.MainWindowTitle -eq '千星'} 10000 'Settings did not close.'
  if(!$application.CloseMainWindow()){throw 'Could not request normal exit.'}
  ConfirmStopped
  $facts.stopped=$true
  $facts.startup='shortcut-sandbox'
  $facts.windowsIsolated=$true
  $facts.step='clean'
  CleanOwned $case $L.Managed
  $facts.ok=$true;$facts.step='passed';$exitCode=0
} catch {
  Write-Verbose ("Line {0}: {1}" -f $_.InvocationInfo.ScriptLineNumber,$_.Exception.Message)
} finally {
  if($probe){$probe.StandardInput.Close();$probe.Dispose()}
  if($application){
    if(!$application.HasExited){$null=Launch $binary @('--request-stop','--config',$cfg) 45}
    $application.Dispose()
  }
  if($trial -and (!$case -or !(Test-Path -LiteralPath $case))){
    if((Split-Path -Parent $trial) -ieq [IO.Path]::GetTempPath().TrimEnd('\') -and (Split-Path -Leaf $trial) -match '^qx-tray-[a-zA-Z0-9.]+$'){
      NoLinks $trial
      Assert-NoTreeLinks $trial
      Remove-Item -LiteralPath $trial -Recurse -Force
    }
  }elseif(!$trial -and $L -and $case){
    Receipt $L 'test-tray-lifecycle' $exitCode 'Isolated desktop; samples include WebView2 browser and immediate children. System sleep not tested.' $facts 6>$null
  }
}
$facts|ConvertTo-Json -Depth 5 -Compress
exit $exitCode
