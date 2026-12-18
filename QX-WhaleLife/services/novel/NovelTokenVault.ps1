# Windows-only credential storage for the standalone art operator, not the desktop host.
$script:QxNovelVaultEntropy=[Text.Encoding]::ASCII.GetBytes('QianXing.NovelAI.Operator.v1')

function Get-QxNovelVaultFile {
    $profile=[Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
    if(!$profile -or ![IO.Path]::IsPathFullyQualified($profile) -or $profile.StartsWith('\\')){
        throw '没有本机 Windows 私人配置目录。'
    }
    return Join-Path $profile 'QianXing.NovelAI-Operator\credential.dpapi'
}

function Assert-QxNovelNoLinks([string]$Path) {
    for($part=$Path; $part; $part=[IO.Path]::GetDirectoryName($part)){
        $item=Get-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
        if($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){
            throw '凭据目录或来源不是普通本机路径。'
        }
    }
}

function Save-QxNovelCredential([string]$Source,[switch]$Replace) {
    $vault=Get-QxNovelVaultFile
    Assert-QxNovelNoLinks $Source
    Assert-QxNovelNoLinks $vault
    if(!$Replace -and [IO.File]::Exists($vault)){
        throw '本机已有 NovelAI 凭据，未覆盖。确需更换请显式使用 -Replace。'
    }
    $sourceFile=Get-Item -LiteralPath $Source -ErrorAction Stop
    if($sourceFile.PSIsContainer -or $sourceFile.Length -gt 65536){
        throw '已知来源不是需要的 NovelAI 配置文件。'
    }

    $doc=$null
    $plain=$null
    try {
        $doc=[Text.Json.JsonDocument]::Parse([IO.File]::ReadAllText($Source,[Text.UTF8Encoding]::new($false,$true)))
        $url=$doc.RootElement.GetProperty('baseUrl').GetString()
        $token=$doc.RootElement.GetProperty('token').GetString()
        if($url -cnotin @('https://image.novelai.net','https://image.novelai.net/') -or
            $token -cnotmatch '^pst-[A-Za-z0-9._-]{26,196}$'){
            throw 'Unexpected provider or credential type'
        }
        $plain=[Text.Encoding]::ASCII.GetBytes($token)
        $token=$null
    } catch {
        throw '未导入：旧配置未提供官方图像地址的 Persistent API Token。'
    } finally {
        if($doc){$doc.Dispose()}
    }

    try {
        $encrypted=[Security.Cryptography.ProtectedData]::Protect(
            $plain,$script:QxNovelVaultEntropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    } finally {
        [Array]::Clear($plain,0,$plain.Length)
    }

    $dir=[IO.DirectoryInfo]::new([IO.Path]::GetDirectoryName($vault))
    $identity=[Security.Principal.WindowsIdentity]::GetCurrent()
    try {
        $acl=[Security.AccessControl.DirectorySecurity]::new()
        $acl.SetOwner($identity.User)
        $acl.SetAccessRuleProtection($true,$false)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity.User,'FullControl',
            'ContainerInherit, ObjectInherit','None','Allow'))
        if($dir.Exists){[IO.FileSystemAclExtensions]::SetAccessControl($dir,$acl)}
        else{[IO.FileSystemAclExtensions]::Create($dir,$acl)}
    } finally {
        $identity.Dispose()
    }
    $temp=Join-Path $dir.FullName ('new-'+[guid]::NewGuid().ToString('N')+'.dpapi')
    try {
        $stream=[IO.File]::Open($temp,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        try{$stream.Write($encrypted,0,$encrypted.Length);$stream.Flush($true)}finally{$stream.Dispose()}
        [IO.File]::Move($temp,$vault,[bool]$Replace)
    } finally {
        [IO.File]::Delete($temp)
    }
}

function Read-QxNovelCredential {
    $plain=$null
    try {
        $vault=Get-QxNovelVaultFile
        Assert-QxNovelNoLinks $vault
        $file=[IO.FileInfo]::new($vault)
        if(!$file.Exists -or $file.Length -gt 4096){throw 'Missing or invalid encrypted file'}
        $plain=[Security.Cryptography.ProtectedData]::Unprotect(
            [IO.File]::ReadAllBytes($vault),$script:QxNovelVaultEntropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
        $secure=[Security.SecureString]::new()
        foreach($byte in $plain){$secure.AppendChar([char]$byte)}
        $secure.MakeReadOnly()
        return $secure
    } catch {
        throw '未能读取本 Windows 用户的 NovelAI 凭据。请重新导入，或不加 -UseSavedToken 手动输入。'
    } finally {
        if($plain){[Array]::Clear($plain,0,$plain.Length)}
    }
}
