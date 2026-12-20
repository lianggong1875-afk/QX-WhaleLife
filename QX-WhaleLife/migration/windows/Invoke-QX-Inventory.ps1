#Requires -Version 7.4
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Spec)
$ErrorActionPreference='Stop'
try {
    if(![IO.Path]::IsPathFullyQualified($Spec)){
        throw 'Use the absolute path of a local source list.'
    }
    $node=(Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $script=Join-Path $PSScriptRoot 'inventory.mjs'
    # No temp files, redirection, uploads, startup changes or shell's command evaluation.
    & $node $script --spec $Spec
    exit $LASTEXITCODE
} catch {
    '{"format":"qx-redacted-inventory-v1","mode":"read-only","ok":false,"blocker":"operator-entrypoint-unavailable"}'
    exit 2
}
