#Requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Commit,
    [Parameter(Mandatory)][string]$WhaleLife,
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][string]$PackageSource
)
. (Join-Path $PSScriptRoot 'Common.ps1')

if (!$IsWindows) { throw 'The candidate desktop requires Windows.' }
$repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$tools = Dependencies
$head = (Capture $tools.Git @('-C',$repo,'rev-parse','HEAD') 'Cannot read product SHA.').Trim()
if ($head -cne $Commit -or
    @(Capture $tools.Git @('-C',$repo,'status','--short','--untracked-files=no') 'Cannot check product tree.').Count) {
    throw 'Use a clean product checkout at the reviewed SHA.'
}

$root = LocalPath $Destination
$upstream = LocalPath $WhaleLife
$cache = LocalPath $PackageSource
foreach ($path in @($root,$upstream,$cache)) { NoLinks $path }
foreach ($base in @($repo,$upstream,$cache,'D:\0QX-WhaleLife-Trial')) {
    if ($root -ieq $base -or $root.StartsWith($base+'\',[StringComparison]::OrdinalIgnoreCase)) {
        throw 'Choose a new directory outside the source, host, package cache and daily installation.'
    }
}
if (!(Test-Path -LiteralPath $cache -PathType Container)) { throw 'Specify an existing local NuGet package source.' }
$layout = @{ Upstream=$upstream }
FixedUpstream $layout $tools.Git

# The isolated desktop keeps this fixed source archive. It never uses the live updater.
CreateOwned $root
$stage = Join-Path $root 'stage'
$source = Join-Path $root 'source'
$artifact = Join-Path $root 'app'
Publish-QXDesktop $tools $repo $Commit $stage $source $artifact $cache
$layout.Project = Join-Path $source 'QX-WhaleLife'
$binary = Join-Path $artifact $script:Exe
$smoke = Join-Path $stage 'smoke'
$smokeData = Join-Path $smoke 'data'
CreateOwned $smoke
Config $smoke $layout $tools.Node $smokeData (Join-Path $smoke 'webview')
$exit = Launch $binary @('--smoke','--config',(Join-Path $smoke 'install.json')) 70
if ($exit -ne 0 -or (Test-Path -LiteralPath (Join-Path $smokeData 'native-runtime.lock'))) {
    throw 'Candidate smoke or shutdown failed. The isolated build directory was retained.'
}

Config $artifact $layout $tools.Node (Join-Path $root 'data') (Join-Path $root 'webview')
CleanOwned $stage $root
[ordered]@{ok=$true; commit=$Commit; host=$script:Pin; desktop=$binary; smokeExit=$exit; dailyModified=$false} |
    ConvertTo-Json -Compress
