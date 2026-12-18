#Requires -Version 7.4
[CmdletBinding()]
param(
    [string]$ArtDirectory,
    [string]$DraftFile,
    [string]$ReferenceFile,
    [string]$DraftPipe,
    [string]$NodePath,
    [switch]$PreviewOnly,
    [string]$ImportTo,
    [switch]$UseSavedToken,
    [switch]$UseLocalHttpsProxy
)
$ErrorActionPreference='Stop'
$cli=Join-Path $PSScriptRoot 'novel-operator.mjs'
$node=if($NodePath){
    if(![IO.Path]::IsPathFullyQualified($NodePath) -or ![IO.File]::Exists($NodePath)){
        throw '安装配置指定的 Node 不可用。没有发送；请检查千星部署。'
    }
    $NodePath
}else{(Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source}
$approvedProxy=$null
# Match MAX_NOVEL_JOB_BYTES; this is the JSON envelope, not a prompt character limit.
$maxJobBytes=64KB
function Run-NovelOperator([string]$Action,[hashtable]$InputData,[string]$Ledger) {
    $utf8=[Text.UTF8Encoding]::new($false)
    $args=[Diagnostics.ProcessStartInfo]::new($node)
    $args.UseShellExecute=$false
    # The child receives neither inherited Node hooks nor ambient proxy policy.
    foreach($name in @('NODE_OPTIONS','NODE_PATH','NODE_DEBUG','NODE_DEBUG_NATIVE','NODE_USE_ENV_PROXY',
        'NODE_TLS_REJECT_UNAUTHORIZED','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY',
        'http_proxy','https_proxy','all_proxy','no_proxy')){
        [void]$args.Environment.Remove($name)
    }
    if($Action -eq 'submit' -and $approvedProxy){
        [void]$args.ArgumentList.Add('--use-env-proxy')
        $args.Environment['HTTPS_PROXY']=$approvedProxy
    }
    $args.RedirectStandardInput=$args.RedirectStandardOutput=$args.RedirectStandardError=$true
    $args.StandardInputEncoding=$args.StandardOutputEncoding=$args.StandardErrorEncoding=$utf8
    foreach ($argument in @($cli,$Action)) {[void]$args.ArgumentList.Add($argument)}
    if ($Ledger) {[void]$args.ArgumentList.Add($Ledger)}
    $process=[Diagnostics.Process]::Start($args)
    try {
        $getOutput=$process.StandardOutput.ReadToEndAsync()
        $getErrors=$process.StandardError.ReadToEndAsync()
        $process.StandardInput.WriteLine(($InputData|ConvertTo-Json -Depth 10 -Compress))
        $process.StandardInput.Close()
        $process.WaitForExit()
        $output=$getOutput.GetAwaiter().GetResult()
        $null=$getErrors.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0) {
            throw "操作未完成（$Action）。如果已提交，请保留原草案，核对回执和 NovelAI 账单；不要重新发起相同请求。"
        }
        return $output|ConvertFrom-Json
    } finally {$process.Dispose()}
}
function Select-LocalProxy {
    $proxy=[regex]::Match([string]$env:HTTPS_PROXY,'\Ahttp://(127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})/?\z')
    if(!$proxy.Success -or [int]$proxy.Groups[2].Value -gt 65535){
        throw '需要现有 HTTPS_PROXY 指向无账号、无路径的本机 HTTP 代理（127.0.0.1 或 [::1]，含端口）。未发送，也不会改用直连。'
    }
    Write-Host '本张图将经已配置的本机 HTTPS 代理连接 NovelAI；仍校验官方 HTTPS 证书。'
    return 'http://'+$proxy.Groups[1].Value+':'+$proxy.Groups[2].Value
}
function Read-Units([string]$Label,[int]$Min) {
    $value=Read-Host $Label
    $units=0
    if(![int]::TryParse($value,[ref]$units) -or $units -lt $Min -or $units -gt 100000000) {
        throw "请填写不少于 $Min 的整数。本次未出图。"
    }
    return $units
}

if($DraftFile -and $DraftPipe){throw '只可使用一份固定草案。'}
$raw=if ($DraftPipe) {
    if($DraftPipe -cnotmatch '\A[a-f0-9]{32}\z'){throw '草案通道无效。'}
    $timeout=[Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(15))
    $pipe=[IO.Pipes.NamedPipeClientStream]::new('.',('QX.NovelDraft.'+$DraftPipe),[IO.Pipes.PipeDirection]::In,[IO.Pipes.PipeOptions]::CurrentUserOnly)
    $contents=[IO.MemoryStream]::new()
    try{
        $null=$pipe.ConnectAsync($timeout.Token).GetAwaiter().GetResult()
        $chunk=[byte[]]::new(8192)
        while(($n=$pipe.ReadAsync($chunk,0,$chunk.Length,$timeout.Token).GetAwaiter().GetResult()) -gt 0){
            if($contents.Length+$n -gt $maxJobBytes){throw '固定草案超过大小限制。'}
            $contents.Write($chunk,0,$n)
        }
        [Text.UTF8Encoding]::new($false,$true).GetString($contents.ToArray())
    } finally {$contents.Dispose();$pipe.Dispose();$timeout.Dispose()}
} elseif ($DraftFile) {
    $file=Get-Item -LiteralPath $DraftFile
    if($file.PSIsContainer -or $file.Length -gt $maxJobBytes){throw '请选择导出的单份草案文本。'}
    [IO.File]::ReadAllText($file.FullName)
} else {
    Read-Host '粘贴千星「NovelAI 出图工作台」复制的固定草案'
}
if(!$raw -or [Text.Encoding]::UTF8.GetByteCount($raw) -gt $maxJobBytes){throw '没有可核对的固定草案。'}
$job=$raw|ConvertFrom-Json -AsHashtable
if($job -isnot [System.Collections.IDictionary] -or !$job.draft -or
    $job.requestId -cnotmatch '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$') {
    throw '草案格式不符，请重新从出图工作台复制。'
}
$reviewed=Run-NovelOperator preview $job.draft
if($job.requestHash -cne $reviewed.requestHash){throw '草案和已预览内容不一致，不会出图。'}
if($ReferenceFile){
    try {
        $selected=Get-Item -LiteralPath $ReferenceFile
        if($selected.PSProvider.Name -ne 'FileSystem'){throw 'Use a local reference PNG.'}
        $ReferenceFile=$selected.FullName
        $reference=Run-NovelOperator reference @{path=$ReferenceFile}
    } catch {
        Write-Error '未发送。请选不超过 8 MiB 的本机 PNG，尺寸为 1024x1536、1536x1024 或 1472x1472。' -ErrorAction Continue
        exit 41
    }
    $job.draft.referenceSha256=$reference.sha256
    $reviewed=Run-NovelOperator preview $job.draft
    Write-Host ("Reference: {0} / SHA-256 {1} / +{2} ImageAnlas per image" -f $selected.Name,$reference.sha256,$reference.extraAnlas)
}
if($PreviewOnly){$reviewed; return}

if($DraftPipe){
    . (Join-Path $PSScriptRoot 'NovelTokenVault.ps1')
    if(![IO.File]::Exists((Get-QxNovelVaultFile))){
        Write-Host "还未配置 NovelAI 本机凭据。请先运行 Import-NovelAIToken.ps1 -Source '<已授权的旧配置文件>' 配置，再从对话打开；没有发送。"
        $null=Read-Host '按回车关闭出图窗口'
        return
    }
}
if(!$ArtDirectory){$ArtDirectory=Read-Host '输入一个已存在的本机私人作品目录（不是 Git 项目目录）'}
$folder=Get-Item -LiteralPath $ArtDirectory
if (!$folder.PSIsContainer -or $folder.PSProvider.Name -ne 'FileSystem' -or $folder.FullName.StartsWith('\\')) {
    throw '请使用现有的本机私人目录。'
}
for($part=$folder;$part;$part=$part.Parent){
    if($part.Attributes -band [IO.FileAttributes]::ReparsePoint){throw '请勿使用符号链接和接合点。'}
}
if($ImportTo){
    $target=Get-Item -LiteralPath $ImportTo
    if(!$target.PSIsContainer -or $target.PSProvider.Name -ne 'FileSystem' -or
        !(Test-Path -LiteralPath (Join-Path $target.FullName 'native-runtime.format') -PathType Leaf) -or
        (Test-Path -LiteralPath (Join-Path $target.FullName 'native-runtime.lock'))){
        throw '直接入库需要已经初始化且正常退出的千星数据根，不是 host 或程序目录；本次未出图。'
    }
}
$db=Join-Path $folder.FullName 'qx-novel-operator-v08.sqlite'
$identity=@{scope='desktop-owner';requestId=$job.requestId}
$old=if(Test-Path -LiteralPath $db){(Run-NovelOperator status $identity $db).row}
if($old -and $old.requestHash -cne $reviewed.requestHash){throw '此请求编号已经用于另一张图。'}
if($old -and $old.state -notin @('approved','provider-image')){
    throw "原请求已有回执：$($old.state)。没有重新提交。请自行查对 NovelAI 账单。"
}
if($old -and $old.state -eq 'approved' -and $old.expiresAt -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()){
    throw '原请求已过期且未再次提交。可返回工作台换一个种子并重新审核。'
}
if($old.state -ne 'provider-image'){
    if($UseLocalHttpsProxy){$approvedProxy=Select-LocalProxy}
    Write-Host ("向 {0} 仅发送一张图：{1} / {2}×{3} / {4} 步 / 种子 {5}" -f $reviewed.endpoint,$reviewed.model,$reviewed.width,$reviewed.height,$reviewed.steps,$reviewed.seed)
    Write-Host ("正面：" + $reviewed.input + [Environment]::NewLine + "负面：" + $reviewed.negative)
    foreach($character in $reviewed.characters){Write-Host ("独立角色：" + $character)}
    Write-Host "完成后将作品和说明保存到：$($folder.FullName)"
    Write-Host '请先自行查对 NovelAI 的当前额度和费用。下面的数值只控制本机预留，不是服务商报价或扣费上限。'
    $estimate=if($old){[int]$old.quoteUnits}else{Read-Units '这张图预留多少 Anlas（正整数）' (1+[int]$reviewed.referenceExtraAnlas)}
    $day=Read-Units '今日累计允许预留多少 Anlas' $estimate
    $month=Read-Units '本月累计允许预留多少 Anlas' $day
    $label='如同意发送以上内容并接受 NovelAI 可能计费，请输入「出图一张」'
    if($DraftPipe -and !$UseLocalHttpsProxy){$label+='；若明确要走已配置的本机代理，输入「代理出图一张」'}
    $decision=Read-Host $label
    if($DraftPipe -and !$UseLocalHttpsProxy -and $decision -ceq '代理出图一张'){
        $approvedProxy=Select-LocalProxy
    }elseif($decision -cne '出图一张'){
        Write-Host '已取消，未向 NovelAI 发送。'
        return
    }
    $secure=if($UseSavedToken -or $DraftPipe){
        if(!$IsWindows){throw '本机加密凭据只支持 Windows。'}
        if(!$DraftPipe){. (Join-Path $PSScriptRoot 'NovelTokenVault.ps1')}
        Read-QxNovelCredential
    }else{Read-Host '输入你的 NovelAI Persistent API Token（不会回显或写盘）' -AsSecureString}
    $inputData=$null
    try {
        $inputData=$identity+@{draft=$job.draft;requestHash=$reviewed.requestHash;estimateUnits=$estimate;
            limits=@{perRequest=$estimate;perDay=$day;perMonth=$month};
            token=(ConvertFrom-SecureString $secure -AsPlainText);confirmation='PAY_ONE_REVIEWED_NOVELAI_REQUEST'}
        if($ReferenceFile){$inputData.referenceFile=$ReferenceFile}
        $result=(Run-NovelOperator submit $inputData $db).row
    } finally {
        if($inputData){$inputData.Remove('token')}
        $secure.Dispose()
    }
    if($result.state -ne 'provider-image'){
        throw "未拿到可用图像：$($result.state)。编号 $($job.requestId)，已保留回执；不要自动重试。"
    }
}
$art=Run-NovelOperator export ($identity+@{directory=$folder.FullName;confirmation='EXPORT_ONE_REVIEWED_IMAGE'}) $db
$import=Join-Path $folder.FullName ('qx-art-'+$art.sha256)
Write-Host '图片与说明已保存在以下目录。请在千星「生活资产 → 资料管理 → 选择资料目录」选择它，核对两项后确认：'
Write-Host $import
if(!$ImportTo){
    if($DraftPipe){$null=Read-Host '记录作品位置后，按回车关闭出图窗口'}
    return
}

# Reuse the existing stopped-owner vault CLI, including its format and lock checks.
$vaultCli=Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'assets/import-cli.mjs'
$preview=& $node $vaultCli preview --source $import --target $target.FullName
if($LASTEXITCODE){throw '作品已经生成并保存，但入库预览失败。没有确认导入。'}
$plan=$preview|ConvertFrom-Json
$png=@($plan.items | Where-Object { $_.kind -eq 'image' -and $_.name -ceq $art.name -and $_.hash -ceq $art.sha256 })
$info=@($plan.items | Where-Object { $_.kind -eq 'json' -and $_.name -ceq ($art.name+'.qx-art.json') })
if($plan.items.Count -ne 2 -or $png.Count -ne 1 -or $info.Count -ne 1 -or $plan.skipped.Count){
    & $node $vaultCli cancel --target $target.FullName --batch $plan.batchId | Out-Null
    throw '作品文件和说明未通过匹配。没有导入，原件保留。'
}
Write-Host ("本机相册预览：1 张图与 1 份说明，共 {0} 字节；目标 {1}" -f $plan.summary.bytes,$target.FullName)
if((Read-Host '如确认纳入相册，请输入「导入此图」') -cne '导入此图'){
    & $node $vaultCli cancel --target $target.FullName --batch $plan.batchId | Out-Null
    if($LASTEXITCODE){throw '没有导入，但暂存无法取消。可在桌面的资料记录中处理。'}
    Write-Host '没有导入，原件保留。'
    return
}
$receipt=& $node $vaultCli confirm --target $target.FullName --batch $plan.batchId --digest $plan.digest --ids "$($png[0].id),$($info[0].id)"
if($LASTEXITCODE){throw '未能确认入库，作品仍在原目录。'}
$r=$receipt|ConvertFrom-Json
if(!$r.verified -or $r.count -ne 2){throw '入库结果未核验，请查看原有相册与资料记录。'}
Write-Host '已纳入千星作品库。重新打开千星，把下一行粘贴到「生活资产 → 首页 → 打开作品回执」：'
Write-Host ('art={0}.{1}' -f $art.sha256,$png[0].id)
