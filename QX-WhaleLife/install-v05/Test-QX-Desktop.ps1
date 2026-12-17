#Requires -Version 7.4
param([string]$Root='D:\0QX-WhaleLife-Trial',[ValidateRange(1,5)][int]$Rounds=3)
. (Join-Path $PSScriptRoot 'Common.ps1')
$L=$null; $test=$null; $executed=@(); $code=23
try {
    $L=Layout $Root
    $tools=Dependencies
    FixedUpstream $L $tools.Git
    $binary=Join-Path $L.App $script:Exe
    NoLinks $binary
    if (!(Test-Path -LiteralPath $binary -PathType Leaf)) { throw 'Install the desktop binary first.' }
    $null=New-Item -ItemType Directory -Path $L.Managed -Force
    $test=Join-Path $L.Managed ('smoke-' + [Guid]::NewGuid().ToString('N'))
    CreateOwned $test
    $cfg=Join-Path $test 'install.json'
    Config $test $L $tools.Node (Join-Path $test 'data') (Join-Path $test 'webview')
    foreach ($i in 1..$Rounds) {
        Write-Host "Windows native smoke $i/$Rounds"
        $timer=[Diagnostics.Stopwatch]::StartNew()
        $exitCode=Launch $binary @('--smoke','--config',$cfg) 70
        $executed+=@{ round=$i; exitCode=$exitCode; ms=$timer.ElapsedMilliseconds }
    }
    if (@($executed | Where-Object { $_.exitCode -ne 0 }).Count) { throw 'One or more native smoke rounds failed.' }
    CleanOwned $test $L.Managed
    $code=0
    Receipt $L 'test-desktop' 0 'Native window and upstream page resources loaded in all rounds. Manual UX is separate.' @{ rounds=$executed }
} catch {
    if ($L) { try { Receipt $L 'test-desktop' $code 'Desktop smoke failed or cleanup could not be verified. Trial directory may remain for inspection.' @{ rounds=$executed } } catch {} }
}
exit $code
