#Requires -Version 7.4
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# The release manifest is the only current host revision source.
$script:ReleasePath = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../desktop-release.json'))
$script:Release = Get-Content -LiteralPath $script:ReleasePath -Raw | ConvertFrom-Json
if ($script:Release.whaleLifeCommit -cnotmatch '^[a-f0-9]{40}$') { throw 'Invalid release manifest: WhaleLife commit.' }
$script:Pin = $script:Release.whaleLifeCommit
$script:NativeFormat = 'QX_WHALELIFE_NATIVE_HOST_V1'
$script:StableBranch = 'fix/qx-013-stability'
$script:CandidateBranch = 'fix/qx-long-stability'
$script:LegacyBranch = 'feat/qx-whalelife-acceptance'
$script:Legacy012 = 'fdd25b62872c9a058ccfd267ae28888378aab6f5'
$script:Origin = 'https://github.com/lianggong1875-afk/QX-WhaleLife.git'
$script:Exe = 'QX.WhaleLife.Desktop.exe'
function LocalPath([string]$Path) {
    if (!$Path -or $Path -notmatch '^[A-Za-z]:[\\/]') { throw 'Expected an absolute local Windows path.' }
    $p = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    if ($p.Length -le 3) { throw 'Do not use a drive root.' }
    return $p
}
function NoLinks([string]$Path) {
    for ($p=(LocalPath $Path); $p -and $p.Length -gt 3; $p=(Split-Path -Parent $p)) {
        $entry=Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue
        if ($entry -and ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Managed paths cannot contain junctions or symlinks.'
        }
    }
}
function Layout([string]$Root) {
    $r = LocalPath $Root
    if (!(Test-Path -LiteralPath $r -PathType Container)) { throw 'Install root does not exist.' }
    $m = Join-Path $r '.qx-desktop'
    $repo = Join-Path $r 'qx-workspace'
    $up = Join-Path $r 'whalelife-pinned'
    $native = Join-Path $r 'native-life'
    $layout = @{
        Root=$r; Repo=$repo; Upstream=$up; Native=$native; Managed=$m
        Report=(Join-Path $m 'reports'); Legacy=(Join-Path $r 'v040\data')
        App=(Join-Path $m 'app'); Stage=(Join-Path $m 'stage'); Previous=(Join-Path $m 'previous')
        Project=(Join-Path $repo 'QX-WhaleLife')
    }
    foreach ($p in $layout.Values) { NoLinks $p }
    return $layout
}
function ProgramPath([string]$Name) {
    return (Get-Command -Name $Name -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
}
function Capture([string]$Program, [string[]]$Arguments, [string]$Failure) {
    $lines = @(& $Program @Arguments 2>&1)
    if ($LASTEXITCODE -ne 0) { throw $Failure }
    return ($lines | ForEach-Object { [string]$_ })
}
function Launch([string]$Binary, [string[]]$Arguments, [int]$Timeout=120) {
    $psi = [Diagnostics.ProcessStartInfo]::new($Binary)
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    foreach ($arg in $Arguments) { $psi.ArgumentList.Add($arg) }
    $p = [Diagnostics.Process]::Start($psi)
    if (!$p) { throw 'Could not launch the desktop binary.' }
    try {
        if (!$p.WaitForExit($Timeout*1000)) { throw 'Desktop operation timed out. No process was forcibly stopped.' }
        return $p.ExitCode
    } finally { $p.Dispose() }
}
function Dependencies {
    $node = ProgramPath node
    $dotnet = ProgramPath dotnet
    $ver = (Capture $node @('--version') 'Cannot query Node.js.').Trim()
    if ($ver -notmatch '^v24\.\d+\.\d+$' -or ([version]$ver.Substring(1)).Minor -lt 20 -or
        (Capture $node @('-p','process.arch') 'Cannot query Node architecture.').Trim() -ne 'x64') {
        throw 'Use Windows x64 Node.js 24.20.0 or newer in the 24.x line.'
    }
    if (-not ((Capture $dotnet @('--list-sdks') '.NET SDK missing.') -match '^10\.')) { throw '.NET 10 SDK is required.' }
    if (-not ((Capture $dotnet @('--list-runtimes') '.NET Desktop Runtime missing.') -match '^Microsoft.WindowsDesktop.App 10\.')) { throw '.NET 10 Desktop Runtime is required.' }
    $found = $false
    foreach ($root in @('HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients','HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients','HKCU:\Software\Microsoft\EdgeUpdate\Clients')) {
        foreach ($item in @(Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue)) {
            $prop = Get-ItemProperty -LiteralPath $item.PSPath -ErrorAction SilentlyContinue
            if ($prop -and $prop.PSObject.Properties['name'] -and $prop.PSObject.Properties['pv'] -and
                $prop.name -like '*WebView2*' -and $prop.pv -match '^[1-9][0-9]*\.[0-9]+\.') { $found=$true }
        }
    }
    if (!$found) { throw 'Microsoft Edge WebView2 Evergreen Runtime was not found.' }
    return @{ Node=$node; DotNet=$dotnet; Git=(ProgramPath git); NodeVersion=$ver }
}
function FixedUpstream($L, [string]$Git) {
    $sha = (Capture $Git @('-C',$L.Upstream,'rev-parse','HEAD') 'Incorrect WhaleLife checkout.').Trim()
    if ($sha -cne $script:Pin) { throw 'WhaleLife is not pinned to the required commit.' }
    if (@(Capture $Git @('-C',$L.Upstream,'status','--short','--untracked-files=no') 'Cannot check WhaleLife tree.').Count) { throw 'WhaleLife tracked files have local changes.' }
    foreach ($module in @('ws','yaml','undici','@cordisjs\core')) {
        if (!(Test-Path -LiteralPath (Join-Path $L.Upstream ("node_modules\" + $module + "\package.json")) -PathType Leaf)) {
            throw 'Pinned host dependencies are missing; run npm ci in that checkout.'
        }
    }
}
function Utf8([string]$Path, [string]$Text) {
    [IO.File]::WriteAllText($Path, $Text, [Text.UTF8Encoding]::new($false))
}
function Receipt($L, [string]$Operation, [int]$Code, [string]$Detail, [hashtable]$Facts=@{}) {
    NoLinks $L.Report
    $null = New-Item -ItemType Directory -Path $L.Report -Force
    foreach ($suffix in @('json','md')) { NoLinks (Join-Path $L.Report "$Operation.$suffix") }
    $r = @{ operation=$Operation; exitCode=$Code; detail=$Detail; utc=[DateTime]::UtcNow.ToString('o'); facts=$Facts }
    Utf8 (Join-Path $L.Report "$Operation.json") ($r | ConvertTo-Json -Depth 6)
    $nl = [Environment]::NewLine
    Utf8 (Join-Path $L.Report "$Operation.md") ("# QX " + $Operation + $nl + $nl + "Exit: " + $Code + $nl + $Detail + $nl)
    Write-Host ("{0}: {1}" -f $Operation,$Detail)
}
function Config([string]$Dir, $L, [string]$Node, [string]$Data, [string]$Profile) {
    $c = @{ node=$Node; runner=(Join-Path $L.Project 'native-runtime\start.mjs'); upstream=$L.Upstream; data=$Data; webView=$Profile }
    foreach ($p in @($Dir,$Data,$Profile,(Join-Path $Dir 'install.json'))) { NoLinks $p }
    Utf8 (Join-Path $Dir 'install.json') ($c | ConvertTo-Json)
}
function CleanOwned([string]$Path, [string]$Managed, [switch]$Preview) {
    $p = LocalPath $Path
    if ((Split-Path -Parent $p) -ine (LocalPath $Managed) -or (Split-Path -Leaf $p) -notmatch '^(stage|previous|smoke-[a-f0-9]{32}|test-[a-f0-9]{32})$') {
        throw 'Not a recognized managed temporary directory.'
    }
    if (!(Test-Path -LiteralPath $p)) { return }
    $tag = Join-Path $p '.qx-managed'
    NoLinks $tag
    if (!(Test-Path -LiteralPath $tag -PathType Leaf) -or ([IO.File]::ReadAllText($tag)).Trim() -cne 'qx-desktop-temp-v1') { throw 'Refusing to clean an unmarked directory.' }
    Assert-NoTreeLinks $p
    if ($Preview) { Write-Host ('Preview: ' + (Split-Path -Leaf $p)); return }
    Remove-Item -LiteralPath $p -Recurse -Force
}
function CreateOwned([string]$Path) {
    NoLinks $Path
    if (Test-Path -LiteralPath $Path) { throw 'Temporary directory already exists; inspect or clean it first.' }
    $null = New-Item -ItemType Directory -Path $Path
    Utf8 (Join-Path $Path '.qx-managed') 'qx-desktop-temp-v1'
}
function StopLegacy($L) {
    $endpoint = Join-Path $L.Legacy 'gateway.endpoint.json'
    $lock = Join-Path $L.Legacy 'gateway.lock'
    foreach ($p in @($endpoint,$lock)) { NoLinks $p }
    if (!(Test-Path -LiteralPath $endpoint)) {
        if (Test-Path -LiteralPath $lock) { throw 'Legacy gateway lock has no verified endpoint. No recovery attempted.' }
        return
    }
    if ((Get-Item -LiteralPath $endpoint).Length -gt 4096) { throw 'Invalid legacy gateway receipt.' }
    try {
        $entry = [IO.File]::ReadAllText($endpoint) | ConvertFrom-Json
        if ($entry.identity -cne 'qx' -or $entry.url -notmatch '^http://127\.0\.0\.1:([1-9]\d{0,4})$' -or
            [int]$Matches[1] -gt 65535 -or [long]$entry.pid -le 0 -or $entry.instance -notmatch '^[a-fA-F0-9-]{16,64}$') { throw 'Receipt identity mismatch.' }
        $opts = @{ TimeoutSec=3; MaximumRedirection=0; NoProxy=$true }
        $status = Invoke-RestMethod @opts -Uri ($entry.url + '/api/status')
        if ($status.identity.id -cne 'qx' -or $status.version -cne '0.4.0' -or
            $status.pid -ne $entry.pid -or $status.instance -cne $entry.instance -or !$status.token) { throw 'Live gateway identity mismatch.' }
        $result = Invoke-RestMethod @opts -Uri ($entry.url + '/api/admin/stop') -Method Post -Headers @{ 'x-qx-token'=$status.token } -ContentType 'application/json' -Body '{"confirm":true}'
        if ($result.status -cne 'stopping') { throw 'Legacy gateway did not acknowledge stop.' }
        $wait = [Diagnostics.Stopwatch]::StartNew()
        while (((Test-Path -LiteralPath $endpoint) -or (Test-Path -LiteralPath $lock)) -and $wait.Elapsed.TotalSeconds -lt 20) { Start-Sleep -Milliseconds 200 }
        if ((Test-Path -LiteralPath $endpoint) -or (Test-Path -LiteralPath $lock)) { throw 'Legacy gateway did not release its files.' }
    } catch { throw 'The 0.4 instance is busy, stale, or unverified. It has not been forcibly stopped.' }
}

function Assert-NoTreeLinks([string]$p){
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push($p)
    while ($pending.Count) {
        $parent = $pending.Pop()
        foreach ($item in (Get-ChildItem -LiteralPath $parent -Force)) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Refusing to clean a tree containing links.' }
            if ($item.PSIsContainer) { $pending.Push($item.FullName) }
        }
    }
}
function Publish-QXDesktop($Tools,[string]$Repo,[string]$Commit,[string]$Stage,[string]$Source,[string]$Artifact,
                           [string]$PackageSource='https://api.nuget.org/v3/index.json') {
    CreateOwned $Stage
    CreateOwned $artifact
    $snapshot=Join-Path $Stage 'candidate.zip'
    $null=Capture $tools.Git @('-C',$Repo,'archive','--format=zip',("--output=" + $snapshot),$Commit,'QX-WhaleLife') 'Could not archive the fixed candidate.'
    [IO.Compression.ZipFile]::ExtractToDirectory($snapshot,$source)
    $tree=Join-Path $source 'QX-WhaleLife'
    $project=Join-Path $tree 'desktop\QX.WhaleLife.Desktop.csproj'
    $buildObj=(Join-Path $Stage 'obj') + '\'
    $buildBin=(Join-Path $Stage 'bin') + '\'
    $buildEnv=@{
        DOTNET_CLI_HOME=(Join-Path $Stage 'dotnet-home'); NUGET_PACKAGES=(Join-Path $Stage 'nuget');
        NUGET_HTTP_CACHE_PATH=(Join-Path $Stage 'nuget-http'); NUGET_SCRATCH=(Join-Path $Stage 'nuget-tmp');
        DOTNET_GENERATE_ASPNET_CERTIFICATE='false'; DOTNET_CLI_TELEMETRY_OPTOUT='1'; DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE='true'
    }
    $savedBuildEnv=@{}
    foreach ($key in $buildEnv.Keys) {
        $savedBuildEnv[$key]=[Environment]::GetEnvironmentVariable($key)
        [Environment]::SetEnvironmentVariable($key,$buildEnv[$key])
    }
    try {
        $null=Capture $tools.DotNet @('publish',$project,'-c','Release','-r','win-x64','--self-contained','false','-o',$artifact,'--source',$PackageSource,"-p:BaseIntermediateOutputPath=$buildObj","-p:BaseOutputPath=$buildBin") 'Desktop build failed; rerun dotnet publish in a clean trial to inspect compiler diagnostics.'
    } finally {
        foreach ($key in $savedBuildEnv.Keys) {
            [Environment]::SetEnvironmentVariable($key,$savedBuildEnv[$key])
        }
    }
}
