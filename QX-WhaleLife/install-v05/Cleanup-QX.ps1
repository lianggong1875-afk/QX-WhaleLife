#Requires -Version 7.4
param([string]$Root='D:\0QX-WhaleLife-Trial',[ValidateSet('stage','previous')][string]$Target='stage',[switch]$Apply)
. (Join-Path $PSScriptRoot 'Common.ps1')
$L=$null; $g=$null
try {
    $L=Layout $Root
    $null=New-Item -ItemType Directory -Path $L.Managed -Force
    $lock=Join-Path $L.Managed 'install.guard'
    NoLinks $lock
    $g=[IO.File]::Open($lock,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    if((Test-Path -LiteralPath (Join-Path $L.Managed 'update-pending.json')) -or
       (Test-Path -LiteralPath (Join-Path $L.Managed 'update-cleanup.json'))){throw 'Use QianXing.cmd recovery for a tracked update.'}
    $path=Join-Path $L.Managed $Target
    if ($Apply -and (Test-Path -LiteralPath $path)) {
        # Refuse deleting the only recoverable app or an unexplained recovery tree.
        $verified=Join-Path $L.App $script:Exe
        NoLinks $verified
        if (!(Test-Path -LiteralPath $verified -PathType Leaf)) { throw 'The current installed app is missing; preserve recovery files.' }
        $installReceiptPath=Join-Path $L.Report 'install.json'
        NoLinks $installReceiptPath
        if (!(Test-Path -LiteralPath $installReceiptPath -PathType Leaf)) { throw 'Install receipt is missing; preserve recovery files.' }
        $r=[IO.File]::ReadAllText($installReceiptPath)|ConvertFrom-Json
        if ($r.exitCode -notin @(0,12) -or !$r.facts.PSObject.Properties['committed'] -or $r.facts.committed -ne $true) { throw 'Install not verified; preserve recovery files.' }
        if (Get-Process -Name 'QX.WhaleLife.Desktop' -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -ieq $verified }) {
            throw 'Close the installed QX window before cleaning a recovery directory.'
        }
    }
    CleanOwned $path $L.Managed -Preview:(!$Apply)
    Receipt $L 'cleanup' 0 $(if ($Apply) {'Verified temporary tree cleaned, if present.'} else {'Preview only; no temporary tree deleted.'}) @{ target=$Target; preview=(!$Apply) }
    exit 0
} catch {
    if ($L) { try { Receipt $L 'cleanup' 22 'Cleanup refused; the candidate did not meet the recovery and ownership checks.' } catch {} }
    exit 22
} finally {
    if ($g) { $g.Dispose() }
}
