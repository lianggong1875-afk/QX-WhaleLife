#Requires -Version 7.4
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$script:Project=[IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$script:Node=(Get-Command node -CommandType Application | Select-Object -First 1).Source
$script:Pwsh=(Get-Command pwsh -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
# Read the same release manifest as the installer; no second current pin.
$script:Release=Get-Content -LiteralPath (Join-Path $script:Project 'desktop-release.json') -Raw | ConvertFrom-Json
if ($script:Release.whaleLifeCommit -cnotmatch '^[a-f0-9]{40}$') {throw 'Invalid release manifest: WhaleLife commit.'}
$script:Pin=$script:Release.whaleLifeCommit
function Test-LocalPath([string]$Path) {
    if (![IO.Path]::IsPathFullyQualified($Path) -or $Path -match '(^|[\\/])\.\.?([\\/]|$)' -or
        ($IsWindows -and ($Path -notmatch '^[A-Za-z]:[\\/]' -or $Path.Substring(2).Contains(':') -or
          $Path -match '[. ]([\\/]|$)' -or $Path -match '[\\/](CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:[.\\/]|$)'))) {
        throw 'Expected an absolute local filesystem path, without traversal or aliases.'
    }
    $name=[IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Path))
    if ($name -ieq [IO.Path]::GetPathRoot($name)) {throw 'Do not use a drive root.'}
    if ($IsWindows -and [IO.DriveInfo]::new([IO.Path]::GetPathRoot($name)).DriveType -ne 'Fixed') {
        throw 'Use a fixed local drive.'
    }
    return $name
}
function Resolve-Ordinary([string]$Path,[switch]$Isolated) {
    $dir=Test-LocalPath $Path
    for ($p=$dir; $p -and $p -ine [IO.Path]::GetPathRoot($dir); $p=[IO.Path]::GetDirectoryName($p)) {
        $item=Get-Item -LiteralPath $p -Force
        if (!$item.PSIsContainer -or $item.PSProvider.Name -ne 'FileSystem' -or
            ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Refusing linked or missing directories.'}
        if ($Isolated) {
            if ($p -ieq 'D:\0QX-WhaleLife-Trial' -or [IO.Path]::GetFileName($p) -in @('native-life','.qx-desktop','v040','.git','.dsh')) {
                throw 'Do not use an application, private or installation directory.'
            }
            foreach ($marker in @('.qx-desktop','native-life','native-runtime.format','gateway.source.lock')) {
                if ([IO.Path]::Exists([IO.Path]::Combine($p,$marker))) { throw 'Existing application or data root is not a disposable trial.' }
            }
        }
    }
    return $dir
}
function New-Evidence([string]$Path,[string[]]$Inputs) {
    $dir=Test-LocalPath $Path
    if ($dir -ieq 'D:\0QX-WhaleLife-Trial' -or [IO.Path]::GetFileName($dir) -in @('native-life','.qx-desktop','v040','.git','.dsh')) {
        throw 'Do not create a report directory with a managed application name.'
    }
    $null=Resolve-Ordinary ([IO.Path]::GetDirectoryName($dir)) -Isolated
    foreach ($p in $Inputs) {
        $src=[IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($p))
        if ($dir -ieq $src -or $dir.StartsWith($src+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) {
            throw 'Use a fresh output outside the supplied checkouts.'
        }
    }
    # Check without wildcard expansion. New-Item without -Force refuses a raced creation.
    if ([IO.Path]::Exists($dir)) {throw 'Use a new report path; existing reports and profiles are never overwritten.'}
    New-Item -ItemType Directory -Path $dir -ErrorAction Stop | Out-Null
    return Resolve-Ordinary $dir -Isolated
}
function Write-Evidence([string]$Path,$Result) {
    $stream=[IO.File]::Open($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try {
        $bytes=[Text.Encoding]::UTF8.GetBytes(($Result|ConvertTo-Json -Depth 12)+"`n")
        $stream.Write($bytes)
        $stream.Flush($true)
    }finally{$stream.Dispose()}
}
function Invoke-Isolated([string]$Exe,[string[]]$Argv,[string]$Sandbox,[hashtable]$Bindings=@{},[int]$Seconds=240) {
    $info=[Diagnostics.ProcessStartInfo]::new($Exe)
    $info.UseShellExecute=$false
    $info.CreateNoWindow=$true
    $info.WorkingDirectory=$script:Project
    $info.RedirectStandardError=$true
    $info.RedirectStandardOutput=$true
    $info.RedirectStandardInput=$true
    $info.Environment.Clear()
    foreach($k in @('PATH','SystemRoot','WINDIR','COMSPEC','PATHEXT','LANG','TZ')){
        $v=[Environment]::GetEnvironmentVariable($k)
        if ($v) {$info.Environment[$k]=$v}
    }
    foreach ($k in @('HOME','USERPROFILE','TMP','TEMP','TMPDIR','APPDATA','LOCALAPPDATA','XDG_CONFIG_HOME','XDG_CACHE_HOME')){
        $info.Environment[$k]=$Sandbox
    }
    $info.Environment['POWERSHELL_TELEMETRY_OPTOUT']='1'
    $info.Environment['GIT_CONFIG_NOSYSTEM']='1'
    $info.Environment['GIT_OPTIONAL_LOCKS']='0'
    $info.Environment['GIT_TERMINAL_PROMPT']='0'
    foreach ($k in $Bindings.Keys){$info.Environment[$k]=$Bindings[$k]}
    foreach ($v in $Argv) {$info.ArgumentList.Add($v)}
    $proc=[Diagnostics.Process]::Start($info)
    try {
        $proc.StandardInput.Close()
        $stdout=$proc.StandardOutput.ReadToEndAsync()
        $stderr=$proc.StandardError.ReadToEndAsync()
        if (!$proc.WaitForExit($Seconds*1000)) {
            # Only this synthetic child tree. No process found by name, port, or existing receipt.
            $proc.Kill($true)
            throw 'Isolated check timed out. Inspect the fresh trial; no production process was targeted.'
        }
        $text=$stdout.GetAwaiter().GetResult()
        $null=$stderr.GetAwaiter().GetResult()
        # Do not export raw stderr, paths, model output, environment or secret-bearing messages.
        return @{exitCode=$proc.ExitCode;output=$text}
    }finally{$proc.Dispose()}
}
function Confirm-TrialHost([string]$Upstream,[string]$Sandbox) {
    $git=(Get-Command git -CommandType Application|Select-Object -First 1).Source
    $r=Invoke-Isolated $git @('--no-optional-locks','-C',$Upstream,'rev-parse','HEAD') $Sandbox
    if ($r.exitCode -ne 0 -or $r.output.Trim() -cne $script:Pin) {throw 'Provide the verified pinned WhaleLife checkout.'}
    $nodeInfo=Invoke-Isolated $script:Node @('-p','process.version+"-"+process.arch') $Sandbox
    if ($nodeInfo.exitCode -ne 0 -or $nodeInfo.output.Trim() -cnotmatch '^v24\.[0-9]+\.[0-9]+-x64$') {throw 'Node 24 x64 required.'}
    return $nodeInfo.output.Trim()
}
