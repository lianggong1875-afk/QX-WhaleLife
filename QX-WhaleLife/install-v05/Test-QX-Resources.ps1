#Requires -Version 7.4
param([string]$Root='D:\0QX-WhaleLife-Trial')
. (Join-Path $PSScriptRoot 'Common.ps1')
$L=$null; $trial=$null; $process=$null; $safeToDelete=$false
try {
    $L=Layout $Root
    $node=ProgramPath node
    $binary=Join-Path $L.App $script:Exe
    NoLinks $binary
    if (!(Test-Path -LiteralPath $binary -PathType Leaf)) { throw 'Install the desktop before measuring resources.' }
    $null=New-Item -ItemType Directory -Path $L.Managed -Force
    $trial=Join-Path $L.Managed ('test-' + [Guid]::NewGuid().ToString('N'))
    CreateOwned $trial
    $trialData=Join-Path $trial 'data'
    $cfg=Join-Path $trial 'install.json'
    Config $trial $L $node $trialData (Join-Path $trial 'webview')
    $psi=[Diagnostics.ProcessStartInfo]::new($binary)
    $psi.UseShellExecute=$false
    $psi.CreateNoWindow=$true
    $psi.ArgumentList.Add('--config')
    $psi.ArgumentList.Add($cfg)
    $timer=[Diagnostics.Stopwatch]::StartNew()
    $process=[Diagnostics.Process]::Start($psi)
    if (!$process) { throw 'Desktop failed to start.' }
    $endpoint=Join-Path $trialData 'native-runtime.json'
    while (!(Test-Path -LiteralPath $endpoint) -and !$process.HasExited -and $timer.Elapsed.TotalSeconds -lt 35) { Start-Sleep -Milliseconds 150 }
    NoLinks $endpoint
    $entry=Get-Content -LiteralPath $endpoint -Raw | ConvertFrom-Json
    if ($entry.url -notmatch '^http://127\.0\.0\.1:([1-9]\d{0,4})/?$' -or [int]$Matches[1] -gt 65535 -or $entry.instance -cnotmatch '^[a-f0-9]{32}$') { throw 'Invalid endpoint receipt.' }
    $health=Invoke-RestMethod -Uri ($entry.url.TrimEnd('/') + '/__qx_native_ready') -NoProxy -MaximumRedirection 0 -TimeoutSec 3
    if ($health.pid -ne $entry.pid -or $health.instance -cne $entry.instance) { throw 'Endpoint not verified.' }
    $ms=$timer.ElapsedMilliseconds
    Start-Sleep -Seconds 2
    $appRow=Get-Process -Id $process.Id -ErrorAction Stop
    $hostRow=Get-Process -Id ([int]$entry.pid) -ErrorAction Stop
    if ($appRow.Path -ine $binary -or $hostRow.Path -ine $node) { throw 'Process path no longer matches this trial.' }
    $facts=@{ coldStartToHealthMs=$ms; desktopWorkingSetBytes=$appRow.WorkingSet64; nodeWorkingSetBytes=$hostRow.WorkingSet64; measuredProcesses=2 }
    $facts.programBytes=([long]((Get-ChildItem -LiteralPath $L.App -File -Recurse | Measure-Object -Property Length -Sum).Sum))
    if ((Launch $binary @('--request-stop','--config',$cfg) 45) -ne 0 -or !$process.WaitForExit(5000)) { throw 'Could not stop isolated measurement desktop.' }
    $facts.desktopExited=$true
    # Test only the opened process handle, not arbitrary reused process IDs.
    $facts.nodeExited=$hostRow.WaitForExit(5000)
    $appRow.Dispose()
    $hostRow.Dispose()
    if (!$facts.nodeExited) { throw 'Node trial still running.' }
    $safeToDelete=$true
    CleanOwned $trial $L.Managed
    $facts.trialCleaned=$true
    Receipt $L 'test-resources' 0 'Measured the isolated desktop and its Node host. WebView2 subprocesses and long-run growth were not measured.' $facts
    exit 0
} catch {
    if ($process -and !$process.HasExited) { try { $null=Launch $binary @('--request-stop','--config',$cfg) 45 } catch {} }
    if ($safeToDelete -and $trial) { try { CleanOwned $trial $L.Managed } catch {} }
    if ($L) { try { Receipt $L 'test-resources' 24 'Resources test or safe shutdown could not be verified; inspect the isolated trial.' } catch {} }
    exit 24
} finally {
    if ($process) { $process.Dispose() }
}
