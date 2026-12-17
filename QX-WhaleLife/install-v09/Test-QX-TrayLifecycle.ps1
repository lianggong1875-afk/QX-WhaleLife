#Requires -Version 7.4
# Historical path; resolve the shared implementation without copying it.
& (Join-Path (Split-Path $PSScriptRoot -Parent) 'installer/Test-QX-TrayLifecycle.ps1') @args
exit $LASTEXITCODE
