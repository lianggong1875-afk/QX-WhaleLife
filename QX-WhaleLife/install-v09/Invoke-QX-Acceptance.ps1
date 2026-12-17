#Requires -Version 7.4
# The shared entry validates the current source (not a pinned historical release).
& (Join-Path (Split-Path $PSScriptRoot -Parent) 'installer/Invoke-QX-Acceptance.ps1') @args
exit $LASTEXITCODE
