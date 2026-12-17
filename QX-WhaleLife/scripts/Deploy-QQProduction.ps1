param(
  [Parameter(Mandatory=$true)][ValidateSet('Prepare','StageArchive','FinalSync','Verify','Recent')][string]$Action,
  [Parameter(Mandatory=$true)][string]$Repository,
  [Parameter(Mandatory=$true)][string]$DataRoot,
  [string]$Archive,
  [string]$Owner,
  [string]$ExpectedSha,
  [string]$ExistingMemory,
  [int]$Limit = 12,
  [switch]$OldResponderStopped
)
# QQ production rollout helper. It never closes DSH, connects OneBot, changes
# QQ mode, enables auto-reply, or calls a model. Final cutover in the UI is
# deliberately a human/Codex step documented in docs/QQ-DEPLOYMENT-SWITCH.md.
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath $Repository).Path
$module = Join-Path $repo 'native-life/migration/legacy-qq-import.mjs'
$node = (Get-Command node -ErrorAction Stop).Source
$data = (Resolve-Path -LiteralPath $DataRoot).Path

function Invoke-Node([string[]]$NodeArgs) {
  & $node @NodeArgs
  if ($LASTEXITCODE -ne 0) { throw "node exited with $LASTEXITCODE" }
}

if ($Action -eq 'Prepare') {
  if (-not $ExpectedSha) { throw 'Prepare requires -ExpectedSha (the independently reviewed full SHA).' }
  if ($ExpectedSha -notmatch '^[0-9a-f]{40}$') { throw 'ExpectedSha must be a full 40-character commit SHA.' }
  $head = (& git -C $repo rev-parse HEAD).Trim()
  if ($LASTEXITCODE -ne 0 -or $head -ne $ExpectedSha) { throw "checkout HEAD $head does not match reviewed SHA $ExpectedSha" }
  $dirty = & git -C $repo status --porcelain=v1 --untracked-files=all
  if ($LASTEXITCODE -ne 0 -or $dirty) { throw 'release checkout is not clean; commit reviewed artifacts first' }
  $major = (& $node -p "Number(process.versions.node.split('.')[0])").Trim()
  if ([int]$major -lt 24) { throw 'Node.js 24 or newer is required (node:sqlite and node:zlib zstd).' }
  Invoke-Node @('--test', (Join-Path $repo 'native-life/migration/legacy-qq-import.test.mjs'))
  $report = Join-Path $data 'legacy-qq-preflight.json'
  Write-Host 'Read-only preflight; only aggregate counts and hashes are written:'
  Invoke-Node @($module,'preflight','--data-root',$data) | Out-File -LiteralPath $report -Encoding utf8
  Write-Host "Prepared $head. Report: $report"
  Write-Host 'Next: StageArchive into an offline staged location; do not touch DSH yet.'
  exit 0
}

if (-not $Archive) { throw "$Action requires -Archive (explicit local archive path outside the repository)." }
$archiveFull = [System.IO.Path]::GetFullPath($Archive)
if ($archiveFull.StartsWith([System.IO.Path]::GetFullPath($repo),[System.StringComparison]::OrdinalIgnoreCase)) { throw 'Archive must be outside the Git checkout.' }
$common = @($module,$Action.ToLowerInvariant(),'--data-root',$data,'--out',$archiveFull)
if ($Owner) { $common += @('--owner',$Owner) }

switch ($Action) {
  'StageArchive' {
    if (Test-Path -LiteralPath $archiveFull) { throw 'Staged archive already exists; use FinalSync for that archive.' }
    Invoke-Node $common
    Write-Host 'Staged archive built. DSH and QQ were not touched.'
  }
  'FinalSync' {
    if (-not $OldResponderStopped) { throw 'FinalSync must run only after the old DSH QQ responder has been stopped while DSH itself stays open. Rerun with -OldResponderStopped after that verified cutover step.' }
    Invoke-Node $common
    Invoke-Node @($module,'verify','--out',$archiveFull)
    Write-Host 'Final incremental sync committed and verified. Start only one responder; old QQ stays stopped.'
  }
  'Verify' { Invoke-Node @($module,'verify','--out',$archiveFull) }
  'Recent' { $a = @($module,'recent','--out',$archiveFull,'--limit',"$Limit"); if($Owner){$a += @('--owner',$Owner)}; Invoke-Node $a }
}
