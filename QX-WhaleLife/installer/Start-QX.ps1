#Requires -Version 7.4
[CmdletBinding()]
param([string]$Root='D:\0QX-WhaleLife-Trial',[switch]$Tray)
. (Join-Path $PSScriptRoot 'Common.ps1')
try {
    $L=Layout $Root
    if(Test-Path -LiteralPath (Join-Path $L.Managed 'update-pending.json')){throw 'Pending update requires recovery.'}
    $binary=Join-Path $L.App $script:Exe
    NoLinks $binary
    if (!(Test-Path -LiteralPath $binary -PathType Leaf)) { throw 'QX desktop has not been installed.' }
    $launch=@{FilePath=$binary;WorkingDirectory=$L.App;PassThru=$true}
    if($Tray){ $launch.ArgumentList=@('--tray') }
    $process=Start-Process @launch
    $process.Dispose()
    Receipt $L 'start' 0 'Launch requested. A prior running instance retains its original mode.' @{requestedMode=$(if($Tray){'tray-opt-in'}else{'saved-window-choice'})}
    exit 0
} catch {
    Write-Host 'Could not launch QX; check installation and update lock.'
    exit 20
}
