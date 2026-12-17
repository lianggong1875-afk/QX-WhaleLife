#Requires -Version 7.4
param([string]$Root='D:\0QX-WhaleLife-Trial',[switch]$AlsoStopLegacy)
. (Join-Path $PSScriptRoot 'Common.ps1')
$L=$null
try {
    $L=Layout $Root
    $binary=Join-Path $L.App $script:Exe
    NoLinks $binary
    if (Test-Path -LiteralPath $binary -PathType Leaf) {
        if ((Launch $binary @('--request-stop') 45) -ne 0) { throw 'Desktop did not confirm shutdown.' }
    }
    if ($AlsoStopLegacy) { StopLegacy $L }
    if(Test-Path -LiteralPath (Join-Path $L.Native 'native-runtime.lock')){
        throw 'The runtime lock is still present. Stop was not verified.'
    }
    Receipt $L 'stop' 0 'Desktop stop was confirmed or no managed desktop held the requested instance lock.'
    exit 0
} catch {
    if ($L) { try { Receipt $L 'stop' 21 'Could not confirm a safe stop; no process was forcibly stopped.' } catch { Write-Host 'Stop was not verified and its report could not be written.' } }
    exit 21
}
