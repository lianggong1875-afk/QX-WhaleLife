#Requires -Version 7.4
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

# The release manifest is the only current host revision source.
$script:ReleasePath = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../desktop-release.json'))
$script:Release = Get-Content -LiteralPath $script:ReleasePath -Raw | ConvertFrom-Json
if ($script:Release.whaleLifeCommit -cnotmatch '^[a-f0-9]{40}$') {
    throw 'Invalid release manifest: WhaleLife commit.'
}
$script:Pin = $script:Release.whaleLifeCommit
$script:NativeFormat = 'QX_WHALELIFE_NATIVE_HOST_V1'
$script:StableBranch = 'main'
$script:CandidateBranch = 'main'
$script:LegacyChannels = @('fix/qx-013-stability', 'feat/qx-whalelife-acceptance')
$script:LegacyStabilityBranch = $script:LegacyChannels[0]
$script:LegacyBranch = 'feat/qx-whalelife-acceptance'
$script:Legacy012 = 'fdd25b62872c9a058ccfd267ae28888378aab6f5'
$script:Origin = 'https://github.com/lianggong1875-afk/QX-WhaleLife.git'
$script:Exe = 'QX.WhaleLife.Desktop.exe'

function LocalPath([string]$Path) {
    if (!$Path -or $Path -notmatch '^[A-Za-z]:[\\/]') {
        throw 'Expected an absolute local Windows path.'
    }
    $fullPath = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    if ($fullPath.Length -le 3) {
        throw 'Do not use a drive root.'
    }
    return $fullPath
}

function NoLinks([string]$Path) {
    for ($currentPath = LocalPath $Path; $currentPath -and $currentPath.Length -gt 3; $currentPath = (Split-Path -Parent $currentPath)) {
        $entry = Get-Item -LiteralPath $currentPath -Force -ErrorAction SilentlyContinue
        if ($entry -and ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Managed paths cannot contain junctions or symlinks.'
        }
    }
}

function Layout([string]$Root) {
    $rootPath = LocalPath $Root
    if (!(Test-Path -LiteralPath $rootPath -PathType Container)) {
        throw 'Install root does not exist.'
    }
    $managedPath = Join-Path $rootPath '.qx-desktop'
    $repoPath = Join-Path $rootPath 'qx-workspace'
    $upstreamPath = Join-Path $rootPath 'whalelife-pinned'
    $nativePath = Join-Path $rootPath 'native-life'
    $layout = @{
        Root = $rootPath
        Repo = $repoPath
        Upstream = $upstreamPath
        Native = $nativePath
        Managed = $managedPath
        Report = (Join-Path $managedPath 'reports')
        Legacy = (Join-Path $rootPath 'v040\data')
        App = (Join-Path $managedPath 'app')
        Stage = (Join-Path $managedPath 'stage')
        Previous = (Join-Path $managedPath 'previous')
        Project = (Join-Path $repoPath 'QX-WhaleLife')
    }
    foreach ($path in $layout.Values) {
        NoLinks $path
    }
    return $layout
}

function ProgramPath([string]$Name) {
    return (Get-Command -Name $Name -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
}

function Capture([string]$Program, [string[]]$Arguments, [string]$Failure) {
    $lines = @(& $Program @Arguments 2>&1)
    if ($LASTEXITCODE -ne 0) {
        throw $Failure
    }
    return ($lines | ForEach-Object { [string]$_ })
}

function Launch([string]$Binary, [string[]]$Arguments, [int]$Timeout = 120) {
    $startInfo = [Diagnostics.ProcessStartInfo]::new($Binary)
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    foreach ($argument in $Arguments) {
        $startInfo.ArgumentList.Add($argument)
    }
    $process = [Diagnostics.Process]::Start($startInfo)
    if (!$process) {
        throw 'Could not launch the desktop binary.'
    }
    try {
        if (!$process.WaitForExit($Timeout * 1000)) {
            throw 'Desktop operation timed out. No process was forcibly stopped.'
        }
        return $process.ExitCode
    } finally {
        $process.Dispose()
    }
}

function Dependencies {
    $node = ProgramPath node
    $dotnet = ProgramPath dotnet
    $nodeVersion = (Capture $node @('--version') 'Cannot query Node.js.').Trim()
    if ($nodeVersion -notmatch '^v24\.\d+\.\d+$' -or ([version]$nodeVersion.Substring(1)).Minor -lt 20 -or
        (Capture $node @('-p', 'process.arch') 'Cannot query Node architecture.').Trim() -ne 'x64') {
        throw 'Use Windows x64 Node.js 24.20.0 or newer in the 24.x line.'
    }
    if (-not ((Capture $dotnet @('--list-sdks') '.NET SDK missing.') -match '^10\.')) {
        throw '.NET 10 SDK is required.'
    }
    if (-not ((Capture $dotnet @('--list-runtimes') '.NET Desktop Runtime missing.') -match '^Microsoft.WindowsDesktop.App 10\.')) {
        throw '.NET 10 Desktop Runtime is required.'
    }
    $foundWebView = $false
    $registryRoots = @(
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients',
        'HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients',
        'HKCU:\Software\Microsoft\EdgeUpdate\Clients'
    )
    foreach ($registryRoot in $registryRoots) {
        foreach ($item in @(Get-ChildItem -LiteralPath $registryRoot -ErrorAction SilentlyContinue)) {
            $properties = Get-ItemProperty -LiteralPath $item.PSPath -ErrorAction SilentlyContinue
            if ($properties -and $properties.PSObject.Properties['name'] -and $properties.PSObject.Properties['pv'] -and
                $properties.name -like '*WebView2*' -and $properties.pv -match '^[1-9][0-9]*\.[0-9]+\.') {
                $foundWebView = $true
            }
        }
    }
    if (!$foundWebView) {
        throw 'Microsoft Edge WebView2 Evergreen Runtime was not found.'
    }
    return @{
        Node = $node
        DotNet = $dotnet
        Git = (ProgramPath git)
        NodeVersion = $nodeVersion
    }
}

function FixedUpstream($L, [string]$Git, [string]$ExpectedPin = $script:Pin) {
    if ($ExpectedPin -cnotmatch '^[a-f0-9]{40}$') {
        throw 'Invalid expected WhaleLife commit.'
    }
    $sha = (Capture $Git @('-C', $L.Upstream, 'rev-parse', 'HEAD') 'Incorrect WhaleLife checkout.').Trim()
    if ($sha -cne $ExpectedPin) {
        throw 'WhaleLife is not pinned to the required commit.'
    }
    if (@(Capture $Git @('-C', $L.Upstream, 'status', '--short', '--untracked-files=no') 'Cannot check WhaleLife tree.').Count) {
        throw 'WhaleLife tracked files have local changes.'
    }
    foreach ($module in @('ws', 'yaml', 'undici', '@cordisjs\core')) {
        $dependencyMarker = Join-Path $L.Upstream ("node_modules\" + $module + "\package.json")
        if (!(Test-Path -LiteralPath $dependencyMarker -PathType Leaf)) {
            throw 'Pinned host dependencies are missing; run npm ci in that checkout.'
        }
    }
}

function Get-ReleaseManifest($L, [string]$Git, [string]$Commit, [string]$Label) {
    $releaseJson = (Capture $Git @(
        '-C', $L.Repo, 'show', ("${Commit}:QX-WhaleLife/desktop-release.json")
    ) ("Cannot read $Label release manifest.")) -join [Environment]::NewLine
    return $releaseJson | ConvertFrom-Json
}

function New-PreparedHost($Tools, [string]$Repo, [string]$Commit, [string]$Destination, [string]$ExpectedPin, [string]$SourceRepo = '') {
    if ($Commit -cnotmatch '^[a-f0-9]{40}$' -or $ExpectedPin -cnotmatch '^[a-f0-9]{40}$') {
        throw 'Invalid expected host commit.'
    }
    $repoPath = LocalPath $Repo
    $destinationPath = LocalPath $Destination
    NoLinks $repoPath
    NoLinks $destinationPath
    if (!(Test-Path -LiteralPath $repoPath -PathType Container)) {
        throw 'Host preparation repository does not exist.'
    }
    if (Test-Path -LiteralPath $destinationPath) {
        throw 'Host staging directory already exists.'
    }
    $parentPath = Split-Path -Parent $destinationPath
    if (!(Test-Path -LiteralPath $parentPath -PathType Container)) {
        throw 'Host staging parent directory is missing.'
    }
    $manifest = Get-ReleaseManifest @{ Repo = $repoPath } $Tools.Git $Commit 'host preparation'
    if ($manifest.whaleLifeCommit -cne $ExpectedPin -or
        $manifest.whaleLifeBase -cnotmatch '^[a-f0-9]{40}$' -or
        $manifest.whaleLifeTree -cnotmatch '^[a-f0-9]{40}$') {
        throw 'Host release manifest does not match the expected pin.'
    }
    $sourceRepoPath = ''
    if ($SourceRepo) {
        $sourceRepoPath = LocalPath $SourceRepo
        NoLinks $sourceRepoPath
    }
    $tempDir = Join-Path $parentPath ('.qx-host-prep-' + [Guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $tempDir
    $hostEnv = @{
        GIT_AUTHOR_NAME = 'QX-WhaleLife'
        GIT_AUTHOR_EMAIL = 'host@qx.invalid'
        GIT_COMMITTER_NAME = 'QX-WhaleLife'
        GIT_COMMITTER_EMAIL = 'host@qx.invalid'
        GIT_AUTHOR_DATE = '2026-12-17T18:00:00Z'
        GIT_COMMITTER_DATE = '2026-12-17T18:00:00Z'
    }
    $savedEnv = @{}
    foreach ($key in $hostEnv.Keys) {
        $savedEnv[$key] = [Environment]::GetEnvironmentVariable($key)
        [Environment]::SetEnvironmentVariable($key, $hostEnv[$key])
    }
    try {
        $patchZip = Join-Path $tempDir 'patch.zip'
        $null = Capture $Tools.Git @(
            '-C', $repoPath, 'archive', '--format=zip', ("--output=" + $patchZip), $Commit, 'host/whalelife.patch'
        ) 'Could not archive host patch for the selected revision.'
        $patchTree = Join-Path $tempDir 'extracted'
        [IO.Compression.ZipFile]::ExtractToDirectory($patchZip, $patchTree)
        $patchFile = Join-Path $patchTree 'host\whalelife.patch'
        if (!(Test-Path -LiteralPath $patchFile -PathType Leaf)) {
            throw 'host/whalelife.patch was not found for the selected revision.'
        }
        $null = New-Item -ItemType Directory -Path $destinationPath
        $null = Capture $Tools.Git @('-C', $destinationPath, 'init', '--quiet') 'Could not initialize staged host.'
        $null = Capture $Tools.Git @('-C', $destinationPath, 'config', '--local', 'core.autocrlf', 'false') 'Could not configure staged host.'
        $fetchedFromSource = $false
        if ($sourceRepoPath) {
            try {
                $objType = (Capture $Tools.Git @('-C', $sourceRepoPath, 'cat-file', '-t', $manifest.whaleLifeBase) 'Missing base.').Trim()
                if ($objType -ceq 'commit') {
                    $null = Capture $Tools.Git @(
                        '-C', $destinationPath, '-c', 'protocol.file.allow=always',
                        'fetch', '--no-tags', $sourceRepoPath, $manifest.whaleLifeBase
                    ) 'Could not fetch base from local host.'
                    $fetchedFromSource = $true
                }
            } catch {
                $fetchedFromSource = $false
            }
        }
        if (!$fetchedFromSource) {
            $null = Capture $Tools.Git @(
                '-C', $destinationPath, 'fetch', '--no-tags', 'https://github.com/iinukami/whalelife.git', $manifest.whaleLifeBase
            ) 'Could not fetch upstream host base.'
        }
        $fetched = (Capture $Tools.Git @('-C', $destinationPath, 'rev-parse', 'FETCH_HEAD') 'Missing FETCH_HEAD.').Trim()
        if ($fetched -cne $manifest.whaleLifeBase) {
            throw 'Unexpected upstream host base.'
        }
        $null = Capture $Tools.Git @('-C', $destinationPath, 'switch', '--quiet', '--detach', $manifest.whaleLifeBase) 'Could not checkout host base.'
        if ((Get-Item -LiteralPath $patchFile).Length -gt 0) {
            $null = Capture $Tools.Git @('-C', $destinationPath, 'apply', '--index', '--binary', $patchFile) 'Could not apply host patch.'
        }
        $tree = (Capture $Tools.Git @('-C', $destinationPath, 'write-tree') 'Could not write host tree.').Trim()
        if ($tree -cne $manifest.whaleLifeTree) {
            throw 'Host source patch does not match the reviewed tree.'
        }
        $builtCommit = (Capture $Tools.Git @(
            '-C', $destinationPath, '-c', 'commit.gpgsign=false', 'commit-tree', $tree,
            '-p', $manifest.whaleLifeBase, '-m', 'Assemble the QX-owned WhaleLife host'
        ) 'Could not commit staged host.').Trim()
        if ($builtCommit -cne $ExpectedPin) {
            throw 'Prepared host commit does not match the expected pin.'
        }
        $null = Capture $Tools.Git @('-C', $destinationPath, 'switch', '--quiet', '--detach', $builtCommit) 'Could not switch to staged host.'
        $copiedModules = $false
        if ($sourceRepoPath) {
            $sourceModules = Join-Path $sourceRepoPath 'node_modules'
            $sourceLock = Join-Path $sourceRepoPath 'package-lock.json'
            $destLock = Join-Path $destinationPath 'package-lock.json'
            if ((Test-Path -LiteralPath $sourceModules -PathType Container) -and
                (Test-Path -LiteralPath $sourceLock -PathType Leaf) -and
                (Test-Path -LiteralPath $destLock -PathType Leaf) -and
                (Get-FileHash -LiteralPath $sourceLock -Algorithm SHA256).Hash -ceq (Get-FileHash -LiteralPath $destLock -Algorithm SHA256).Hash) {
                Assert-NoTreeLinks $sourceModules
                Copy-Item -LiteralPath $sourceModules -Destination (Join-Path $destinationPath 'node_modules') -Recurse -Force
                $copiedModules = $true
            }
        }
        if (!$copiedModules) {
            $npm = ProgramPath npm
            Push-Location -LiteralPath $destinationPath
            try {
                $null = Capture $npm @('ci', '--ignore-scripts', '--no-audit', '--no-fund') 'Could not install host dependencies.'
            } finally {
                Pop-Location
            }
        }
    } catch {
        if (Test-Path -LiteralPath $destinationPath) {
            Remove-Item -LiteralPath $destinationPath -Recurse -Force -ErrorAction SilentlyContinue
        }
        throw
    } finally {
        foreach ($key in $savedEnv.Keys) {
            [Environment]::SetEnvironmentVariable($key, $savedEnv[$key])
        }
        if (Test-Path -LiteralPath $tempDir) {
            Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

function Copy-HostTree([string]$Source, [string]$Destination) {
    $sourcePath = LocalPath $Source
    $destinationPath = LocalPath $Destination
    NoLinks $sourcePath
    NoLinks $destinationPath
    if (!(Test-Path -LiteralPath $sourcePath -PathType Container)) {
        throw 'Prepared host directory does not exist.'
    }
    if (Test-Path -LiteralPath $destinationPath) {
        throw 'Host destination already exists.'
    }
    Assert-NoTreeLinks $sourcePath
    Copy-Item -LiteralPath $sourcePath -Destination $destinationPath -Recurse -Force
}

function Utf8([string]$Path, [string]$Text) {
    [IO.File]::WriteAllText($Path, $Text, [Text.UTF8Encoding]::new($false))
}

function Receipt($L, [string]$Operation, [int]$Code, [string]$Detail, [hashtable]$Facts = @{}) {
    NoLinks $L.Report
    $null = New-Item -ItemType Directory -Path $L.Report -Force
    foreach ($suffix in @('json', 'md')) {
        NoLinks (Join-Path $L.Report "$Operation.$suffix")
    }
    $record = @{
        operation = $Operation
        exitCode = $Code
        detail = $Detail
        utc = [DateTime]::UtcNow.ToString('o')
        facts = $Facts
    }
    Utf8 (Join-Path $L.Report "$Operation.json") ($record | ConvertTo-Json -Depth 6)
    $newline = [Environment]::NewLine
    $markdown = "# QX " + $Operation + $newline + $newline + "Exit: " + $Code + $newline + $Detail + $newline
    Utf8 (Join-Path $L.Report "$Operation.md") $markdown
    Write-Host ("{0}: {1}" -f $Operation, $Detail)
}

function Config([string]$Dir, $L, [string]$Node, [string]$Data, [string]$Profile) {
    $configuration = @{
        node = $Node
        runner = (Join-Path $L.Project 'native-runtime\start.mjs')
        upstream = $L.Upstream
        data = $Data
        webView = $Profile
    }
    foreach ($path in @($Dir, $Data, $Profile, (Join-Path $Dir 'install.json'))) {
        NoLinks $path
    }
    Utf8 (Join-Path $Dir 'install.json') ($configuration | ConvertTo-Json)
}

function CleanOwned([string]$Path, [string]$Managed, [switch]$Preview) {
    $ownedPath = LocalPath $Path
    if ((Split-Path -Parent $ownedPath) -ine (LocalPath $Managed) -or
        (Split-Path -Leaf $ownedPath) -notmatch '^(stage|previous|smoke-[a-f0-9]{32}|test-[a-f0-9]{32})$') {
        throw 'Not a recognized managed temporary directory.'
    }
    if (!(Test-Path -LiteralPath $ownedPath)) {
        return
    }
    $marker = Join-Path $ownedPath '.qx-managed'
    NoLinks $marker
    if (!(Test-Path -LiteralPath $marker -PathType Leaf) -or
        ([IO.File]::ReadAllText($marker)).Trim() -cne 'qx-desktop-temp-v1') {
        throw 'Refusing to clean an unmarked directory.'
    }
    Assert-NoTreeLinks $ownedPath
    if ($Preview) {
        Write-Host ('Preview: ' + (Split-Path -Leaf $ownedPath))
        return
    }
    Remove-Item -LiteralPath $ownedPath -Recurse -Force
}

function CreateOwned([string]$Path) {
    NoLinks $Path
    if (Test-Path -LiteralPath $Path) {
        throw 'Temporary directory already exists; inspect or clean it first.'
    }
    $null = New-Item -ItemType Directory -Path $Path
    Utf8 (Join-Path $Path '.qx-managed') 'qx-desktop-temp-v1'
}

function StopLegacy($L) {
    $endpoint = Join-Path $L.Legacy 'gateway.endpoint.json'
    $lock = Join-Path $L.Legacy 'gateway.lock'
    foreach ($path in @($endpoint, $lock)) {
        NoLinks $path
    }
    if (!(Test-Path -LiteralPath $endpoint)) {
        if (Test-Path -LiteralPath $lock) {
            throw 'Legacy gateway lock has no verified endpoint. No recovery attempted.'
        }
        return
    }
    if ((Get-Item -LiteralPath $endpoint).Length -gt 4096) {
        throw 'Invalid legacy gateway receipt.'
    }
    try {
        $entry = [IO.File]::ReadAllText($endpoint) | ConvertFrom-Json
        if ($entry.identity -cne 'qx' -or $entry.url -notmatch '^http://127\.0\.0\.1:([1-9]\d{0,4})$') {
            throw 'Receipt identity mismatch.'
        }
        $port = [int]$Matches[1]
        if ($port -gt 65535 -or [long]$entry.pid -le 0 -or $entry.instance -notmatch '^[a-fA-F0-9-]{16,64}$') {
            throw 'Receipt identity mismatch.'
        }
        $requestOptions = @{
            TimeoutSec = 3
            MaximumRedirection = 0
            NoProxy = $true
        }
        $status = Invoke-RestMethod @requestOptions -Uri ($entry.url + '/api/status')
        if ($status.identity.id -cne 'qx' -or $status.version -cne '0.4.0' -or
            $status.pid -ne $entry.pid -or $status.instance -cne $entry.instance -or !$status.token) {
            throw 'Live gateway identity mismatch.'
        }
        $result = Invoke-RestMethod @requestOptions -Uri ($entry.url + '/api/admin/stop') -Method Post `
            -Headers @{ 'x-qx-token' = $status.token } -ContentType 'application/json' -Body '{"confirm":true}'
        if ($result.status -cne 'stopping') {
            throw 'Legacy gateway did not acknowledge stop.'
        }
        $wait = [Diagnostics.Stopwatch]::StartNew()
        while (((Test-Path -LiteralPath $endpoint) -or (Test-Path -LiteralPath $lock)) -and
            $wait.Elapsed.TotalSeconds -lt 20) {
            Start-Sleep -Milliseconds 200
        }
        if ((Test-Path -LiteralPath $endpoint) -or (Test-Path -LiteralPath $lock)) {
            throw 'Legacy gateway did not release its files.'
        }
    } catch {
        throw 'The 0.4 instance is busy, stale, or unverified. It has not been forcibly stopped.'
    }
}

function Assert-NoTreeLinks([string]$p) {
    $pending = [Collections.Generic.Stack[string]]::new()
    $pending.Push($p)
    while ($pending.Count) {
        $parent = $pending.Pop()
        foreach ($item in (Get-ChildItem -LiteralPath $parent -Force)) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw 'Refusing to clean a tree containing links.'
            }
            if ($item.PSIsContainer) {
                $pending.Push($item.FullName)
            }
        }
    }
}

function Publish-QXDesktop($Tools, [string]$Repo, [string]$Commit, [string]$Stage, [string]$Source, [string]$Artifact,
                           [string]$PackageSource = 'https://api.nuget.org/v3/index.json') {
    CreateOwned $Stage
    CreateOwned $Artifact
    $snapshot = Join-Path $Stage 'candidate.zip'
    $null = Capture $Tools.Git @(
        '-C', $Repo, 'archive', '--format=zip', ("--output=" + $snapshot), $Commit, 'QX-WhaleLife'
    ) 'Could not archive the fixed candidate.'
    [IO.Compression.ZipFile]::ExtractToDirectory($snapshot, $Source)
    $tree = Join-Path $Source 'QX-WhaleLife'
    $project = Join-Path $tree 'desktop\QX.WhaleLife.Desktop.csproj'
    $buildObj = (Join-Path $Stage 'obj') + '\'
    $buildBin = (Join-Path $Stage 'bin') + '\'
    $buildEnv = @{
        DOTNET_CLI_HOME = (Join-Path $Stage 'dotnet-home')
        NUGET_PACKAGES = (Join-Path $Stage 'nuget')
        NUGET_HTTP_CACHE_PATH = (Join-Path $Stage 'nuget-http')
        NUGET_SCRATCH = (Join-Path $Stage 'nuget-tmp')
        DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'
        DOTNET_CLI_TELEMETRY_OPTOUT = '1'
        DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE = 'true'
    }
    $savedBuildEnv = @{}
    foreach ($key in $buildEnv.Keys) {
        $savedBuildEnv[$key] = [Environment]::GetEnvironmentVariable($key)
        [Environment]::SetEnvironmentVariable($key, $buildEnv[$key])
    }
    try {
        $null = Capture $Tools.DotNet @(
            'publish', $project, '-c', 'Release', '-r', 'win-x64', '--self-contained', 'false',
            '-o', $Artifact, '--source', $PackageSource,
            "-p:BaseIntermediateOutputPath=$buildObj", "-p:BaseOutputPath=$buildBin"
        ) 'Desktop build failed; rerun dotnet publish in a clean trial to inspect compiler diagnostics.'
    } finally {
        foreach ($key in $savedBuildEnv.Keys) {
            [Environment]::SetEnvironmentVariable($key, $savedBuildEnv[$key])
        }
    }
}
