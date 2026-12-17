#Requires -Version 7.4
# profile-backup-windows.mjs --activated owns this disposable root. No remote fetch or shortcut.
param([Parameter(Mandatory)][string]$Root,[Parameter(Mandatory)][string]$Upstream,
    [ValidateSet('Baseline','Interrupt','Upgrade','Reinstall')][string]$Mode='Baseline',
    [string]$TidePatch)
. (Join-Path $PSScriptRoot '../installer/Common.ps1')
. (Join-Path $PSScriptRoot '../installer/Recovery.ps1')
. (Join-Path $PSScriptRoot '../installer/ProfileBackup.ps1')
$L=Layout $Root
if($L.Root -ine (Join-Path ([IO.Path]::GetTempPath()) '千星 夹具') -or
    (Split-Path (Split-Path $L.Root -Parent) -Leaf) -cnotmatch '^qx-profile-backup-[\w-]+$'){throw 'Not the temporary fixture.'}
$tools=Dependencies
$repo=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$git=$tools.Git
$old='f1185b97c49a92789333bc72e0977942b2d551c4'
$env:GIT_ALLOW_PROTOCOL='file'
function New-FixtureCheckout([string]$At){
    # Read just tracked QX files; no other workspace data and no remote fetch.
    $null=Capture $git @('init','-q',$At) 'Cannot create fixture repo.'
    $objects=Capture $git @('-C',$repo,'rev-parse','--path-format=absolute','--git-path','objects') 'Cannot find local revisions.'
    Utf8 (Join-Path $At '.git/objects/info/alternates') ($objects+[char]10)
    $null=Capture $git @('-C',$At,'remote','add','origin',$script:Origin) 'Cannot set fixture origin.'
    $null=Capture $git @('-C',$At,'sparse-checkout','set','--no-cone','/QX-WhaleLife/') 'Cannot select program.'
    $null=Capture $git @('-C',$At,'switch','-q','-c',$script:CandidateBranch,$old) 'Missing exact f1185b9 baseline.'
}
$boot=$L
if($Mode -ceq 'Baseline'){
    $null=Capture $git @('clone','--local','--no-hardlinks','--no-tags','-q',$Upstream,$L.Upstream) 'Cannot copy fixed host.'
    $modules=Join-Path $Upstream 'node_modules'
    Assert-NoTreeLinks $modules
    Copy-Item -LiteralPath $modules -Destination (Join-Path $L.Upstream 'node_modules') -Recurse
    New-FixtureCheckout $L.Repo
    if($TidePatch){
        if((Get-FileHash -LiteralPath $TidePatch).Hash -cne 'EED89B5DCA9BA7FDAF22BD83DA74E306EBC68860D60D2AF4AA35DEA4DA108D67'){
            throw 'Supply the exact original QQ-Tide.patch attachment.'
        }
        $legacyTide=Join-Path $L.Root 'tide-program-source'
        New-FixtureCheckout $legacyTide
        $null=Capture $git @('-C',$legacyTide,'apply','--',$TidePatch) 'Attachment was not applied to the fixed old tree.'
        $boot=$L.Clone()
        $boot.Project=Join-Path $legacyTide 'QX-WhaleLife'
        $check=Join-Path $PSScriptRoot '../installer/legacy-tide-source.mjs'
        $null=Capture $tools.Node @($check,$old,$boot.Project) 'Old local Tide source verification failed.'
    }
}elseif($TidePatch){throw 'The attachment is applied only to the separate old source.'}
FixedUpstream $L $git
$before=Confirm-Checkout $L $git
$head=Capture $git @('-C',$repo,'rev-parse','HEAD') 'Cannot find candidate.'
$expected=if($Mode -ceq 'Reinstall'){$head}else{$old}
if($before.commit -cne $expected){throw 'Checkout mismatch.'}
$guard=[IO.File]::Open((Join-Path $L.Managed 'install.guard'),'Open','ReadWrite','None')
try{
    if($Mode -cne 'Baseline'){
        $null=Capture $git @('-C',$L.Repo,'merge-base','--is-ancestor',$old,$head) 'Not a local fast-forward.'
        $state=Start-UpdateState $L $before $head $before.branch $before.commit
        $artifact=Join-Path $L.Stage 'artifact'
        $source=Join-Path $L.Stage 'src'
        Publish-QXDesktop $tools $L.Repo $head $L.Stage $source $artifact $env:NUGET_PACKAGES
        $candidate=Join-Path $source 'QX-WhaleLife'
        $preview=Capture $tools.Node @((Join-Path $candidate 'native-runtime/preflight-plugin.mjs'),$L.Native,$candidate) 'Candidate refused old plugin.'
        $expected=if($Mode -ceq 'Reinstall'){'already-current'}else{'recognized-baseline'}
        if(($preview|ConvertFrom-Json).status -cne $expected){throw 'Installed plugin did not match the expected baseline.'}
        if($Mode -ceq 'Interrupt'){
            # This is the first app rename of Commit-UpdateState, before the checkout moves.
            Config $artifact $L $tools.Node $L.Native (Join-Path $L.Native 'webview-profile')
            $state.candidate=Get-AppFingerprint $artifact
            Save-UpdateState $L $state
            [IO.Directory]::Move($L.App,$L.Previous)
            return
        }
        Commit-UpdateState $L $tools $state
    }else{
        Publish-QXDesktop $tools $L.Repo $old $L.Stage (Join-Path $L.Root 'baseline') $L.App $env:NUGET_PACKAGES
        CleanOwned $L.Stage $L.Managed
        Config $L.App $boot $tools.Node $L.Native (Join-Path $L.Native 'webview-profile')
        Utf8 (Join-Path $L.Managed 'native-owner-v1') 'qx-native-v1'
    }
}finally{$guard.Dispose()}
$exit=Launch (Join-Path $L.App $script:Exe) @('--smoke') 70
if($exit){throw "Desktop activation failed: $exit"}
Assert-QXIdle $L
Assert-ActivatedPlugin $boot $tools.Node
