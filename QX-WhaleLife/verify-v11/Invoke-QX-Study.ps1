#requires -Version 5.1
[CmdletBinding(DefaultParameterSetName='Study')]
param(
    [Parameter(Mandatory=$true,ParameterSetName='Study')][string]$Upstream,
    [Parameter(Mandatory=$true,ParameterSetName='Study')][string]$Out,
    [Parameter(ParameterSetName='Study')][ValidateSet('A','B','C','D','all')][string]$Suite='all',
    [Parameter(ParameterSetName='Study')][switch]$Paid,
    [Parameter(ParameterSetName='Study')][ValidateRange(0,2)][decimal]$BudgetCny=0,
    [Parameter(Mandatory=$true,ParameterSetName='Reveal')][string]$Reveal,
    [Parameter(Mandatory=$true,ParameterSetName='Reveal')][string]$Grades
)
$ErrorActionPreference='Stop'
$node=(Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$lab=Join-Path $PSScriptRoot 'lab.mjs'
function Full-LocalPath([string]$Name) {
    if (-not [IO.Path]::IsPathRooted($Name) -or $Name -match '^([/\\]{2}|[A-Za-z]:[^/\\])') { throw 'Pass an absolute local path.' }
    return [IO.Path]::GetFullPath($Name)
}
if ($PSCmdlet.ParameterSetName -eq 'Reveal') {
    & $node $lab --reveal (Full-LocalPath $Reveal) --grades (Full-LocalPath $Grades)
    if ($LASTEXITCODE -ne 0) { throw 'No scores accepted.' }
    return
}
if ($Suite -ieq 'all') {$Suite='all'} else {$Suite=$Suite.ToUpperInvariant()}
$arguments=@($lab,'--upstream',(Full-LocalPath $Upstream),'--out',(Full-LocalPath $Out),'--suite',$Suite)
if (-not $Paid) {
    if ($BudgetCny -ne 0) { throw 'No charge allowed in the offline mode.' }
    & $node @arguments
    if ($LASTEXITCODE -ne 0) { throw 'Dry run incomplete. Check host pin, dependencies and new output path.' }
    return
}
if (-not $PSBoundParameters.ContainsKey('Suite') -or $BudgetCny -le 0) { throw 'Explicit suite and positive budget required.' }
if ($env:NODE_OPTIONS -or $env:NODE_TLS_REJECT_UNAUTHORIZED -eq '0') { throw 'Use a clean Node environment with TLS checks.' }
$attempts=@{A=7; B=5; C=16; D=6; all=34}[$Suite]
Write-Host "Paid synthetic DeepSeek test: up to $attempts calls; 16 KiB per body and 192 completion tokens (512 for diary)."
Write-Host 'Flash only except D or all: one Pro call. No tools run. Provider may still bill a failed request.'
Write-Host 'The CNY tariff check is not a provider-side spending cap. Review https://api-docs.deepseek.com/zh-cn/quick_start/pricing/'
$confirmation=Read-Host "To spend on this run type PAY $Suite"
if ($confirmation -cne "PAY $Suite") { throw 'Cancelled without any request.' }
$secret=Read-Host 'DeepSeek API key (ephemeral, not a command-line argument)' -AsSecureString
$pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
$old=[Environment]::GetEnvironmentVariable('DEEPSEEK_API_KEY','Process')
try {
    $env:DEEPSEEK_API_KEY=[Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    $amount=$BudgetCny.ToString([Globalization.CultureInfo]::InvariantCulture)
    & $node @arguments --paid I_ACCEPT_DEEPSEEK_CHARGES --budget-cny $amount
    if ($LASTEXITCODE -ne 0) { throw 'Incomplete. Review local progress and provider billing. No automatic retry.' }
} finally {
    [Environment]::SetEnvironmentVariable('DEEPSEEK_API_KEY',$old,'Process')
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    $secret.Dispose()
}
