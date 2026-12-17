param(
  [string]$Url,
  [string]$DataDir,
  [string]$WhaleLife,
  [string]$Exe
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
if (-not $Exe) { $Exe = Join-Path (Join-Path (Join-Path $PSScriptRoot 'desktop') 'publish') 'QX.WhaleLife.Desktop.exe' }
if (!(Test-Path -LiteralPath $Exe -PathType Leaf)) { throw 'Desktop binary not built; see desktop README.' }
$Exe = (Resolve-Path -LiteralPath $Exe).Path
function Test-QXLoopback([string]$Candidate) {
  if ($Candidate -notmatch '^http://127[.]0[.]0[.]1:([1-9][0-9]{0,4})/?$') { return $false }
  return ([int]$Matches[1] -le 65535)
}
if (-not $Url) {
  if (-not $DataDir) { $DataDir = Join-Path $env:LOCALAPPDATA 'QX-WhaleLife-Trial-v04' }
  $DataDir = [IO.Path]::GetFullPath($DataDir)
  $marker = Join-Path $DataDir 'gateway.endpoint.json'
  if (Test-Path -LiteralPath $marker) {
    try {
      $entry = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
      if ($entry.identity -eq 'qx' -and (Test-QXLoopback $entry.url)) {
        $health = Invoke-RestMethod -Uri ($entry.url+'/api/status') -TimeoutSec 2
        if ($health.identity.id -eq 'qx' -and $entry.instance -and $health.instance -eq $entry.instance -and $health.pid -eq $entry.pid) { $Url = [string]$entry.url }
      }
    } catch {}
  }
  if (-not $Url) {
    if (-not $WhaleLife) { throw 'Set -WhaleLife to the pinned host checkout to start a gateway.' }
    if (Test-Path -LiteralPath (Join-Path $DataDir 'gateway.lock')) { throw 'Gateway data is locked; verify the running process before any recovery.' }
    $src = Join-Path $PSScriptRoot 'gateway.mjs'
    $hostRoot = (Resolve-Path -LiteralPath $WhaleLife).Path
    $node = (Get-Command node -ErrorAction Stop).Source
    if ($DataDir.Contains('"') -or $hostRoot.Contains('"') -or $src.Contains('"')) { throw 'Invalid path.' }
    $argsForNode = '"{0}" "{1}" "{2}"' -f $src,$hostRoot,$DataDir
    $gateway = Start-Process -FilePath $node -ArgumentList $argsForNode -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -PassThru
    $deadline = (Get-Date).AddSeconds(20)
    do {
      if ($gateway.HasExited) { throw 'QX gateway exited during launch.' }
      if (Test-Path -LiteralPath $marker) {
        try {
          $entry = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
          if ($entry.pid -eq $gateway.Id -and $entry.identity -eq 'qx' -and (Test-QXLoopback $entry.url)) {
            $health = Invoke-RestMethod -Uri ($entry.url+'/api/status') -TimeoutSec 2
            if ($health.identity.id -eq 'qx' -and $entry.instance -and $health.instance -eq $entry.instance -and $health.pid -eq $entry.pid) { $Url = [string]$entry.url; break }
          }
        } catch {}
      }
      Start-Sleep -Milliseconds 200
    } while ((Get-Date) -lt $deadline)
    if (-not $Url) {
      # Only the specific child this launcher started. A stopped child may leave
      # its lock for explicit crash recovery; never remove a potentially live lock.
      if (!$gateway.HasExited) { Stop-Process -InputObject $gateway -ErrorAction SilentlyContinue }
      throw 'New gateway did not reach a verified state. An interrupted data lock requires inspection.'
    }
  }
}
if (!(Test-QXLoopback $Url)) { throw 'Only a numeric-port loopback URL is allowed.' }
Start-Process -FilePath $Exe -ArgumentList ('--url "{0}"' -f $Url) -WorkingDirectory (Split-Path -Parent $Exe)
