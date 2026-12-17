#Requires -Version 7.4
[CmdletBinding(DefaultParameterSetName='Audit')]
param(
  [Parameter(Mandatory)][string]$Repository,
  [Parameter(Mandatory,ParameterSetName='Prepare')][string]$PrepareAt,
  [Parameter(Mandatory,ParameterSetName='Archive')][string]$SourceZip,
  [Parameter(ParameterSetName='Archive')][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$RemoveHash,
  [Parameter(Mandatory,ParameterSetName='Prepare')]
  [Parameter(Mandatory,ParameterSetName='Archive')][ValidatePattern('^[0-9a-f]{40}$')][string]$Commit
)
# All output is local metadata. Never return remote URLs, commands, file names from git status, or stash messages.
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
function PlainPath([string]$name) {
  if (![IO.Path]::IsPathFullyQualified($name) -or $name -match '^(//|\\\\)') { throw 'Use an absolute local path.' }
  $path=[IO.Path]::GetFullPath($name)
  for ($p=$path; $p; $p=[IO.Path]::GetDirectoryName($p)) {
    if ([IO.File]::Exists($p) -or [IO.Directory]::Exists($p) -or (Get-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue)) {
      if ([IO.File]::GetAttributes($p) -band [IO.FileAttributes]::ReparsePoint) { throw 'A target or one of its parents is a link.' }
    }
  }
  $path
}
$repo=PlainPath $Repository
function GitAt([string]$at, [string[]]$arguments) {
  $lines=& git --no-optional-locks -c core.quotepath=false -C $at @arguments 2>$null
  if ($LASTEXITCODE -ne 0) { throw ('Git could not complete: '+$arguments[0]) }
  $lines
}
# Git for Windows emits UTF-8 even when the console uses a legacy code page.
$previousEncoding=[Console]::OutputEncoding
try {
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
if ([IO.Path]::GetFullPath((GitAt $repo @('rev-parse','--show-toplevel'))) -ne $repo) { throw 'Specify the checkout root.' }
$public='https://github.com/lianggong1875-afk/QX-WhaleLife.git'
function OriginType([string]$remote) {
  $url=GitAt $repo @('remote','get-url',$remote)
  if ($url -match '^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)lianggong1875-afk/(QX-WhaleLife|qianxing-workspace)(\.git)?/?$') {
    if ($Matches[2] -eq 'QX-WhaleLife') { return 'public-product' }
    return 'private-workspace'
  }
  return 'other'
}
if ($PSCmdlet.ParameterSetName -eq 'Audit') {
  $remotes=@(foreach ($r in (GitAt $repo @('remote'))) { @{name=$r; kind=(OriginType $r)} })
  $base=& git -C $repo symbolic-ref --quiet refs/remotes/origin/HEAD 2>$null
  if ($LASTEXITCODE -ne 0) { $base=$null }
  $branches=@(foreach ($row in (GitAt $repo @('for-each-ref','--format=%(refname)%09%(objectname)%09%(worktreepath)','refs/heads'))) {
    $ref,$sha,$tree=$row -split "`t",3
    $unique=if ($base) { [int](GitAt $repo @('rev-list','--count',($base+'..'+$ref))) }
    @{branch=$ref.Substring(11); tip=$sha; checkout=$tree; uniqueToCachedDefault=$unique}
  })
  $worktrees=@(foreach ($line in (GitAt $repo @('worktree','list','--porcelain'))) {
    if (!$line.StartsWith('worktree ')) { continue }
    $wt=$line.Substring(9)
    $dirty=if ([IO.Directory]::Exists($wt)) { @(GitAt (PlainPath $wt) @('status','--porcelain','--untracked-files=normal')).Count -gt 0 }
    @{path=$wt; dirty=$dirty}
  })
  $running=if ($IsWindows) {
    # A visible editor can use a checkout without naming it. Report PIDs, not titles or command lines.
    @(Get-Process -Name Code,codex,'DSH Tauri','QX.WhaleLife.Desktop' -ErrorAction SilentlyContinue |
        Select-Object ProcessName,Id)
  }
  [ordered]@{repo=$repo; head=(GitAt $repo @('rev-parse','HEAD')); remotes=$remotes; cachedDefault=$base
    branches=$branches; worktrees=$worktrees; stashCount=@(GitAt $repo @('stash','list','--format=%H')).Count
    trackedProductPaths=@(GitAt $repo @('ls-files','--','QX-WhaleLife')).Count
    installerPresent=(Test-Path -LiteralPath (Join-Path $repo 'QX-WhaleLife/installer/Install-QX.ps1') -PathType Leaf)
    openEditorsAndQx=$running} | ConvertTo-Json -Depth 5
  return
}
if ((OriginType 'origin') -ne 'public-product' -or (GitAt $repo @('cat-file','-t',$Commit)) -cne 'commit') { throw 'Use a pinned commit from the public product checkout.' }
$target=PlainPath $(if ($PrepareAt) { $PrepareAt } else { $SourceZip })
$repoWorktrees=@(foreach ($line in (GitAt $repo @('worktree','list','--porcelain'))) {
  if ($line.StartsWith('worktree ')) { PlainPath $line.Substring(9) }
})
$inWorktree={
  param([string]$candidate)
  $norm=$candidate.TrimEnd('\','/')
  foreach ($wt in $repoWorktrees) {
    $w=$wt.TrimEnd('\','/')
    if ($norm.Equals($w,[StringComparison]::OrdinalIgnoreCase) -or
        $norm.StartsWith($w+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  return $false
}
if (& $inWorktree $target) { throw 'Keep the destination outside worktrees and live installations.' }
for ($p=[IO.Path]::GetDirectoryName($target); $p; $p=[IO.Path]::GetDirectoryName($p)) {
  foreach ($marker in '.git','.qx-desktop','native-runtime.format') {
    if ($marker -eq '.git' -and !(Test-Path -LiteralPath (Join-Path $p $marker))) { continue }
    if ($marker -eq '.git') {
      # Allow unrelated ancestor .git outside this repository's worktrees (e.g. a temp root under a workspace repo)
      # while strictly rejecting placing destinations inside any repository worktree or live installation.
      $pNorm=$p.TrimEnd('\','/')
      $isRepoGit=$false
      foreach ($wt in $repoWorktrees) {
        if ($pNorm.Equals($wt.TrimEnd('\','/'),[StringComparison]::OrdinalIgnoreCase)) { $isRepoGit=$true; break }
      }
      if ($isRepoGit) { throw 'Keep the destination outside worktrees and live installations.' }
      continue
    }
    if (Test-Path -LiteralPath (Join-Path $p $marker)) { throw 'Keep the destination outside worktrees and live installations.' }
  }
}
if ($PrepareAt) {
  if (Test-Path -LiteralPath $target) { throw 'The independent checkout must be new.' }
  # A separate checkout from the public commit only. No original Git directory, config or runtime data is copied.
  $null=GitAt ([IO.Path]::GetDirectoryName($target)) @('init','-q','--',$target)
  $null=GitAt $target @('fetch','--no-tags','--depth=1','--',$repo,$Commit)
  $null=GitAt $target @('switch','--detach',$Commit)
  $null=GitAt $target @('remote','add','origin',$public)
  if ((GitAt $target @('rev-parse','HEAD')) -cne $Commit) { throw 'Prepared commit mismatch.' }
  @{checkout=$target; commit=$Commit; deployed=$false} | ConvertTo-Json
  return
}
if ([IO.Path]::GetFileName($target) -cne "qx-source-$Commit.zip") { throw 'Only an explicitly named public Git source export is eligible.' }
$dir=[IO.Path]::GetDirectoryName($target)
$probe=Join-Path $dir ([guid]::NewGuid().ToString('N')+'.qx-probe')
$hold=Join-Path $dir ([guid]::NewGuid().ToString('N')+'.qx-hold')
function ClosedHash([string]$path) {
  if ($IsWindows -and @(Get-Item -LiteralPath $path -Stream * | Where-Object Stream -ne ':$DATA').Count) { throw 'The archive has alternate data streams; keep it.' }
  $f=[IO.File]::Open($path,'Open','Read','None')
  try { [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($f)) } finally { $f.Dispose() }
}
try {
  $null=GitAt $repo @('archive','--format=zip',"--output=$probe",$Commit)
  $want=ClosedHash $probe
  if ((ClosedHash $target) -ne $want) { throw 'Not a byte-for-byte reproducible source export; keep it.' }
  if ($RemoveHash) {
    if ($RemoveHash -ne $want) { throw 'The approved preview no longer matches.' }
    [IO.File]::Move($target,$hold)
    try {
      if ((ClosedHash (PlainPath $hold)) -ne $want) { throw 'The export changed during cleanup.' }
      [IO.File]::Delete($hold)
    } finally { if (Test-Path -LiteralPath $hold) { [IO.File]::Move($hold,$target) } }
  }
  @{sha256=$want; commit=$Commit; removed=[bool]$RemoveHash} | ConvertTo-Json
} finally { [IO.File]::Delete($probe) }
} finally { [Console]::OutputEncoding=$previousEncoding }
