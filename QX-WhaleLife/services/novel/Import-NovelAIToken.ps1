#Requires -Version 7.4
[CmdletBinding(SupportsShouldProcess,ConfirmImpact='High')]
param(
  [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Source,
  [switch]$Replace
)

$ErrorActionPreference='Stop'
if(!$IsWindows){throw '此工具只支持 Windows 当前用户的本机凭据。'}
. (Join-Path $PSScriptRoot 'NovelTokenVault.ps1')
if(!$PSCmdlet.ShouldProcess('当前 Windows 用户的千星 NovelAI 私人凭据','仅导入已授权 DSH 配置里的 Persistent API Token')){
    return
}
Save-QxNovelCredential -Source $Source -Replace:$Replace
Write-Host 'NovelAI 凭据已加密保存。没有发送请求、查询账户或产生扣费。'
