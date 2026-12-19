# Offline profile export and recovery. Program update recovery remains separate.
$script:ProfileFormat = 'QX_PRIVATE_PROFILE_V1'
$script:ProfileHistoryScopes = @('persona', 'session')
$script:ProfileFiles = @(
    'native-runtime.format', 'qx-memory.sqlite', 'qx-assets.sqlite', 'qx-qq-receipts.sqlite',
    'host/memory/index.json', 'host/memory/facts.md', 'host/memory/shared/spaces.json',
    'host/qx-life.sqlite', 'host/qx-reviewed-memory.sqlite', 'host/qx-world-v06.sqlite',
    'host/qx-evidence-v06.sqlite', 'host/qx-specialties-v06.sqlite', 'host/qx-home-v10.sqlite',
    'host/qx-registry-v10.sqlite', 'host/qx-planner-models-v07.sqlite', 'host/qx-planner-v07.sqlite',
    'host/qx-task-exchange-v07.sqlite', 'host/qx-semantic-preferences-v07.sqlite'
)
$script:RequiredProfileFiles = @(
    'native-runtime.format', 'qx-memory.sqlite', 'qx-assets.sqlite', 'host/memory/index.json', 'host/memory/facts.md'
)
$script:ProfileTrees = @(
    'host/memory/sessions', 'host/memory/summaries', 'host/memory/personas',
    'host/memory/uploads', 'qx-novel-library-v1', 'skills'
)
$script:ProfileMaxItems = 40000
$script:ProfileMaxBytes = 64GB

function In-ProfilePath([string]$Child, [string]$Parent) {
    return $Child.Equals($Parent, [StringComparison]::OrdinalIgnoreCase) -or
        $Child.StartsWith($Parent + '\', [StringComparison]::OrdinalIgnoreCase)
}

function Assert-ProfileDestination($L, [string]$Destination) {
    NoLinks $Destination
    foreach ($protectedDir in @($L.Native, $L.Repo, $L.Upstream, $L.App, $L.Stage, $L.Previous)) {
        if ((In-ProfilePath $Destination $protectedDir) -or (In-ProfilePath $protectedDir $Destination)) {
            throw '不能把备份或恢复目录放进现有数据、工作区或程序目录。'
        }
    }
}

function Test-ProfileName([string]$Name) {
    if ($Name.Length -gt 400 -or $Name -match '[\p{C}<>:"\\|?*]') {
        return $false
    }
    $reservedParts = @($Name.Split('/') | Where-Object {
        $_ -eq '' -or $_ -match '[. ]$|^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:[.]|$)'
    })
    if ($reservedParts.Count) {
        return $false
    }
    if ($Name -cin $script:ProfileFiles) {
        return $true
    }
    return $Name -cmatch '^host/memory/(?:sessions|summaries)/.+\.(?:md|json|jsonl)$|^host/memory/personas/.+\.md$|^host/memory/uploads/[A-Za-z0-9_-]+/[0-9]+-[a-f0-9]+-[0-9]+\.(?:png|jpg|webp)$|^qx-novel-library-v1/.+\.(?:json|md|txt)$|^qx-qq-tide-[0-9a-f]{24}\.json$|^skills/(?:\.retired/)?[^/]+\.md$'
}

function Get-ProfileFile([string]$Path) {
    NoLinks $Path
    $file = Get-Item -LiteralPath $Path -Force
    if ($file.PSIsContainer -or $file.LinkType) {
        throw '备份范围内包含链接或非普通文件，未继续。'
    }
    return $file
}

function Get-ProfileSources([string]$Data) {
    $paths = [Collections.Generic.List[string]]::new()
    foreach ($relativePath in $script:ProfileFiles) {
        $fullPath = Join-Path $Data $relativePath
        if (Test-Path -LiteralPath $fullPath) {
            $paths.Add($fullPath)
        } elseif ($relativePath -cin $script:RequiredProfileFiles) {
            throw ('缺少必要资料：' + $relativePath)
        }
    }
    foreach ($file in (Get-ChildItem -LiteralPath $Data -File -Filter 'qx-qq-tide-*.json' -Force)) {
        if (Test-ProfileName $file.Name) {
            $paths.Add($file.FullName)
        }
    }
    foreach ($relative in $script:ProfileTrees) {
        $top = Join-Path $Data $relative
        if (!(Test-Path -LiteralPath $top)) {
            continue
        }
        NoLinks $top
        $folders = [Collections.Generic.Stack[string]]::new()
        $folders.Push($top)
        while ($folders.Count) {
            $current = $folders.Pop()
            foreach ($item in (Get-ChildItem -LiteralPath $current -Force)) {
                if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                    throw '备份范围内有链接，请核对。'
                }
                if ($item.PSIsContainer) {
                    $folders.Push($item.FullName)
                } elseif (Test-ProfileName ([IO.Path]::GetRelativePath($Data, $item.FullName).Replace('\', '/'))) {
                    $paths.Add($item.FullName)
                }
                if ($paths.Count -gt $script:ProfileMaxItems) {
                    throw '资料文件太多，本次未备份。'
                }
            }
        }
    }
    foreach ($path in ($paths | Sort-Object -CaseSensitive)) {
        $item = Get-ProfileFile $path
        [pscustomobject]@{
            path = $path
            name = [IO.Path]::GetRelativePath($Data, $path).Replace('\', '/')
            bytes = $item.Length
            stamp = $item.LastWriteTimeUtc.Ticks
        }
    }
}

function Test-ProfileDatabase([string]$Path, [string]$Node) {
    foreach ($sidecar in @('-wal', '-shm', '-journal')) {
        if (Test-Path -LiteralPath ($Path + $sidecar)) {
            throw '有 SQLite 写入日志尚未收尾，请完全退出千星和独立资料工具。'
        }
    }
    $code = "const {DatabaseSync}=require('node:sqlite');const {pathToFileURL}=require('node:url');const db=new DatabaseSync(pathToFileURL(process.argv[1]).href+'?mode=ro&immutable=1',{readOnly:true,allowExtension:false});try{db.exec('PRAGMA trusted_schema=OFF;PRAGMA query_only=ON;');if(db.prepare('PRAGMA quick_check(1)').get()?.quick_check!=='ok')process.exitCode=1;}finally{db.close();}"
    $null = Capture $Node @('--disable-warning=ExperimentalWarning', '-e', $code, $Path) `
        'SQLite 完整性核对失败，未继续。'
}

function Profile-Version {
    return (Get-Content -LiteralPath (Join-Path $PSScriptRoot '../desktop-release.json') -Raw | ConvertFrom-Json).version
}

function Open-ProfileZip([IO.Stream]$Stream, [IO.Compression.ZipArchiveMode]$Mode) {
    return [IO.Compression.ZipArchive]::new($Stream, $Mode, $true, [Text.Encoding]::UTF8)
}

function Read-ProfileManifest($Zip) {
    $entry = $Zip.GetEntry('qx-profile.json')
    if (!$entry -or $entry.Length -gt 8MB) {
        throw '不是受支持的千星备份。'
    }
    $reader = [IO.StreamReader]::new($entry.Open(), [Text.UTF8Encoding]::new($false, $true), $false)
    try {
        $manifest = $reader.ReadToEnd() | ConvertFrom-Json -AsHashtable -Depth 10
    } finally {
        $reader.Dispose()
    }
    if ($manifest.format -cne $script:ProfileFormat -or
        $manifest.pin -cnotmatch '^[a-f0-9]{40}$' -or
        $manifest.rootId -cnotmatch '^[A-F0-9]{64}$' -or $manifest.files -isnot [array] -or
        $manifest.files.Count -gt $script:ProfileMaxItems) {
        throw '备份格式与此千星版本不符。'
    }
    if ($manifest.Contains('historyEnabled') -and $manifest.historyEnabled -isnot [bool]) {
        throw '备份的历史使用设置无效。'
    }
    if ($manifest.Contains('historyScope') -and
        ($manifest.historyScope -isnot [string] -or $manifest.historyScope -cnotin $script:ProfileHistoryScopes)) {
        throw '备份的历史范围设置无效。'
    }
    return $manifest
}

function Get-ProfilePersonas($Config, [Collections.Generic.HashSet[string]]$Names) {
    $profiles = [ordered]@{}
    foreach ($id in $Config.Keys) {
        $row = $Config[$id]
        if ($id -cnotmatch '^[a-zA-Z0-9_-]{1,80}$' -or $row.name -isnot [string] -or
            ($row.name.Length -lt 1 -or $row.name.Length -gt 160) -or
            $row.file -isnot [string] -or $row.file -cnotmatch '^memory/personas/.+\.md$' -or
            !$Names.Contains('host/' + $row.file)) {
            throw '人格配置指向此备份范围以外的资料，请先核对。'
        }
        $profiles[$id] = @{
            name = $row.name
            file = $row.file
            permission = 'ask'
            model = $null
        }
    }
    if (!$profiles.Contains('qx')) {
        throw '未找到可恢复的千星人格。'
    }
    return $profiles
}

function Copy-ProfileStream($InputStream, $OutputStream, [long]$ExpectedBytes) {
    $hash = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA256)
    try {
        $buffer = [byte[]]::new(1MB)
        [long]$total = 0
        while (($amount = $InputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $total += $amount
            if ($total -gt $ExpectedBytes) {
                throw '资料条目长度不符。'
            }
            $hash.AppendData($buffer, 0, $amount)
            if ($OutputStream) {
                $OutputStream.Write($buffer, 0, $amount)
            }
        }
        if ($total -ne $ExpectedBytes) {
            throw '资料条目长度不符。'
        }
        return [Convert]::ToHexString($hash.GetHashAndReset())
    } finally {
        $hash.Dispose()
    }
}

function Hash-ProfileEntry($Entry, [string]$Target) {
    $source = $Entry.Open()
    $sink = $null
    try {
        if ($Target) {
            $null = [IO.Directory]::CreateDirectory((Split-Path -Parent $Target))
            $sink = [IO.File]::Open($Target, 'CreateNew', 'Write', 'None')
        }
        $digest = Copy-ProfileStream $source $sink $Entry.Length
        if ($sink) {
            $sink.Flush($true)
        }
        return $digest
    } finally {
        if ($sink) {
            $sink.Dispose()
        }
        $source.Dispose()
    }
}

function Confirm-ProfileArchive($Zip, [string]$Target = '', [switch]$ManifestOnly) {
    $manifest = Read-ProfileManifest $Zip
    if ($Zip.Entries.Count -ne $manifest.files.Count + 1) {
        throw '备份文件清单不完整。'
    }
    $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    [long]$bytes = 0
    foreach ($file in $manifest.files) {
        $name = [string]$file.path
        if (!(Test-ProfileName $name) -or !$names.Add($name) -or
            $file.sha256 -cnotmatch '^[A-F0-9]{64}$' -or
            ($file.bytes -isnot [long] -and $file.bytes -isnot [int]) -or $file.bytes -lt 0) {
            throw '备份清单有不允许或重复的路径。'
        }
        $entry = $Zip.GetEntry($name)
        if (!$entry -or $entry.Length -ne [long]$file.bytes) {
            throw '备份条目长度不符。'
        }
        $bytes += $entry.Length
        if ($bytes -gt $script:ProfileMaxBytes) {
            throw '备份超出本工具的大小上限。'
        }
        if (!$ManifestOnly) {
            $outputPath = if ($Target) { Join-Path $Target $name } else { '' }
            if ((Hash-ProfileEntry $entry $outputPath) -cne $file.sha256) {
                throw '备份原件的校验值不符。'
            }
        }
    }
    foreach ($path in $script:RequiredProfileFiles) {
        if (!$names.Contains($path)) {
            throw '备份缺少千星必要资料。'
        }
    }
    $personas = Get-ProfilePersonas $manifest.personas $names
    return @{ manifest = $manifest; bytes = $bytes; personas = $personas }
}

function Confirm-ProfileSpace([string]$Directory, [long]$Bytes) {
    if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($Directory)).AvailableFreeSpace -lt ($Bytes + 32MB)) {
        throw '磁盘空间不足，旧备份与原资料均保留。'
    }
}

function Invoke-ProfileBackup($L, [string]$Directory, [int]$Keep) {
    $native = $L.Native
    $marker = Get-ProfileFile (Join-Path $native 'native-runtime.format')
    if ($marker.Length -gt 128 -or
        [IO.File]::ReadAllText($marker.FullName).Trim() -cne $script:NativeFormat -or
        (Test-Path -LiteralPath (Join-Path $native 'qx-move-isolated.format'))) {
        throw '只支持已初始化的日用格式，不处理试迁资料。'
    }
    $destination = if ($Directory) { LocalPath $Directory } else { Join-Path $L.Managed 'profile-backups' }
    Assert-ProfileDestination $L $destination
    $id = [guid]::NewGuid().ToString('N')
    $temporary = Join-Path $destination ('pending-' + $id + '.zip')
    $leasePath = Join-Path $native 'native-runtime.lock'
    $claimPath = Join-Path $native ('.native-lock-' + $id)
    $owner = @{ pid = $PID; instance = $id } | ConvertTo-Json -Compress
    $leased = $false
    try {
        if (Test-Path -LiteralPath $leasePath) {
            throw '请完全退出千星和托盘后台，再创建备份。'
        }
        Utf8 $claimPath $owner
        try {
            $null = New-Item -ItemType HardLink -Path $leasePath -Target $claimPath
            $leased = $true
        } catch {
            throw '数据正在使用中，或此卷不能取得千星数据锁。未进行备份。'
        } finally {
            if (Test-Path -LiteralPath $claimPath) {
                Remove-Item -LiteralPath $claimPath
            }
        }
        if (Test-Path -LiteralPath (Join-Path $native 'native-runtime.json')) {
            throw '存在未核对的运行记录，请正常启动并退出后再备份。'
        }
        $rows = @(Get-ProfileSources $native)
        $bytes = ($rows | Measure-Object -Property bytes -Sum).Sum
        if ($bytes -gt $script:ProfileMaxBytes) {
            throw '此次资料超出本工具的大小上限。'
        }
        Confirm-ProfileSpace $destination $bytes
        $node = ProgramPath node
        foreach ($row in $rows) {
            if ($row.name.EndsWith('.sqlite')) {
                Test-ProfileDatabase $row.path $node
            }
        }
        $publisher = Get-ProfileFile (Join-Path $native 'host/config/config.json')
        if ($publisher.Length -gt 2MB) {
            throw '宿主配置过大，无法提取人格清单。'
        }
        $configuration = [IO.File]::ReadAllText($publisher.FullName) | ConvertFrom-Json -AsHashtable -Depth 20
        $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($row in $rows) {
            if (!$names.Add($row.name)) {
                throw '资料路径重名，未备份。'
            }
        }
        $profiles = Get-ProfilePersonas $configuration.personas $names
        $null = [IO.Directory]::CreateDirectory($destination)
        $rootId = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData(
            [Text.Encoding]::UTF8.GetBytes($native.ToUpperInvariant())
        ))
        $manifest = [ordered]@{
            format = $script:ProfileFormat
            rootId = $rootId
            version = (Profile-Version)
            pin = $script:Pin
            createdUtc = [DateTime]::UtcNow.ToString('o')
            personas = $profiles
            files = @()
        }
        $memory = $configuration['memory']
        if ($memory -is [System.Collections.IDictionary]) {
            if ($memory['history_enabled'] -is [bool]) {
                $manifest.historyEnabled = $memory['history_enabled']
            }
            $scope = $memory['history_scope']
            if ($null -ne $scope) {
                if ($scope -isnot [string] -or $scope -cnotin $script:ProfileHistoryScopes) {
                    throw '本机历史范围无效，请核对原配置。'
                }
                $manifest.historyScope = $scope
            }
        }
        $stream = [IO.File]::Open($temporary, 'CreateNew', 'ReadWrite', 'None')
        try {
            $zip = Open-ProfileZip $stream 'Create'
            try {
                $manifest.files = @(foreach ($row in $rows) {
                    $sourceStream = [IO.File]::Open($row.path, 'Open', 'Read', 'Read')
                    try {
                        if ($sourceStream.Length -ne $row.bytes) {
                            throw '资料正在变化，未生成备份。'
                        }
                        $entryStream = $zip.CreateEntry(
                            $row.name, [IO.Compression.CompressionLevel]::Fastest
                        ).Open()
                        try {
                            $hash = Copy-ProfileStream $sourceStream $entryStream $row.bytes
                        } finally {
                            $entryStream.Dispose()
                        }
                        @{ path = $row.name; bytes = $row.bytes; sha256 = $hash }
                    } finally {
                        $sourceStream.Dispose()
                    }
                })
                $writer = [IO.StreamWriter]::new(
                    $zip.CreateEntry('qx-profile.json').Open(), [Text.UTF8Encoding]::new($false)
                )
                try {
                    $writer.Write(($manifest | ConvertTo-Json -Compress -Depth 8))
                } finally {
                    $writer.Dispose()
                }
            } finally {
                $zip.Dispose()
            }
            $stream.Flush($true)
            $stream.Position = 0
            $zip = Open-ProfileZip $stream 'Read'
            try {
                $null = Confirm-ProfileArchive $zip
            } finally {
                $zip.Dispose()
            }
            $stream.Position = 0
            $digest = (Get-FileHash -InputStream $stream).Hash
        } finally {
            $stream.Dispose()
        }
        $after = @(Get-ProfileSources $native)
        if (($after | ConvertTo-Json -Compress) -cne ($rows | ConvertTo-Json -Compress)) {
            throw '资料在备份时发生变化，旧备份保留。'
        }
        if ((Get-ProfileFile $publisher.FullName).LastWriteTimeUtc -ne $publisher.LastWriteTimeUtc) {
            throw '人格配置在备份时发生变化。'
        }
        foreach ($row in $after) {
            if ($row.name.EndsWith('.sqlite')) {
                foreach ($tail in @('-wal', '-shm', '-journal')) {
                    if (Test-Path -LiteralPath ($row.path + $tail)) {
                        throw '资料刚有新写入，旧备份保留。'
                    }
                }
            }
        }
        $current = Join-Path $destination 'QX-Profile-current.zip'
        $previous = Join-Path $destination 'QX-Profile-previous.zip'
        foreach ($path in @($current, $previous)) {
            if (Test-Path -LiteralPath $path) {
                $null = Get-ProfileFile $path
                $oldZip = [IO.Compression.ZipFile]::OpenRead($path)
                try {
                    if ((Read-ProfileManifest $oldZip).rootId -cne $rootId) {
                        throw '此目录有其他资料根的备份，不会替换。'
                    }
                } finally {
                    $oldZip.Dispose()
                }
            }
        }
        if (Test-Path -LiteralPath $current) {
            if ($Keep -eq 2) {
                [IO.File]::Replace($temporary, $current, $previous)
            } else {
                [IO.File]::Replace($temporary, $current, [NullString]::Value)
            }
        } else {
            [IO.File]::Move($temporary, $current)
        }
        $retentionPending = $false
        if ($Keep -eq 1 -and (Test-Path -LiteralPath $previous)) {
            try {
                Remove-Item -LiteralPath $previous
            } catch {
                $retentionPending = $true
            }
        }
        return @{
            archive = $current
            sha256 = $digest
            files = $rows.Count
            bytes = [long]$bytes
            archiveBytes = (Get-Item -LiteralPath $current).Length
            keep = $Keep
            retentionPending = $retentionPending
        }
    } finally {
        if (Test-Path -LiteralPath $temporary) {
            Remove-Item -LiteralPath $temporary
        }
        if ($leased -and (Test-Path -LiteralPath $leasePath) -and
            [IO.File]::ReadAllText($leasePath) -ceq $owner) {
            Remove-Item -LiteralPath $leasePath
        }
    }
}

function Invoke-ProfileRecovery($L, [string]$Path, [string]$Destination, [string]$Expected) {
    $zipPath = (Get-ProfileFile (LocalPath $Path)).FullName
    $stream = [IO.File]::Open($zipPath, 'Open', 'Read', 'Read')
    try {
        $digest = (Get-FileHash -InputStream $stream).Hash
        $stream.Position = 0
        if ($Destination -and $digest -ine $Expected) {
            throw '请先验包，再提供那份备份的 SHA256。未写入任何资料。'
        }
        $zip = Open-ProfileZip $stream 'Read'
        try {
            $summary = Confirm-ProfileArchive $zip -ManifestOnly:([bool]$Destination)
            $metadata = $summary.manifest
            $result = @{
                archive = $zipPath
                sha256 = $digest
                files = $metadata.files.Count
                bytes = $summary.bytes
                archiveBytes = $stream.Length
                createdUtc = $metadata.createdUtc
                version = $metadata.version
                compatible = ($metadata.version -ceq (Profile-Version))
                restored = $false
            }
            if (!$Destination) {
                return $result
            }
            if (!$result.compatible) {
                throw '请先准备与此备份同版本的千星，不会跨版本写资料。'
            }
            $target = LocalPath $Destination
            Assert-ProfileDestination $L $target
            if (Test-Path -LiteralPath $target) {
                throw '恢复只写入尚不存在的新目录。现有资料未动。'
            }
            $parent = Split-Path -Parent $target
            if (!(Test-Path -LiteralPath $parent -PathType Container)) {
                throw '请选现有父目录下一个新的目录。'
            }
            $stage = Join-Path $parent ('.qx-restore-' + [guid]::NewGuid().ToString('N'))
            Confirm-ProfileSpace $parent $summary.bytes
            $node = ProgramPath node
            $null = New-Item -ItemType Directory -Path $stage
            try {
                $null = Confirm-ProfileArchive $zip $stage
                $marker = Join-Path $stage 'native-runtime.format'
                if ((Get-Item -LiteralPath $marker).Length -gt 128 -or
                    [IO.File]::ReadAllText($marker).Trim() -cne $script:NativeFormat) {
                    throw '备份里的运行格式不符。'
                }
                foreach ($file in $metadata.files) {
                    if ($file.path.EndsWith('.sqlite')) {
                        Test-ProfileDatabase (Join-Path $stage $file.path) $node
                    }
                }
                $historyScope = if ($metadata['historyScope']) { $metadata['historyScope'] } else { 'session' }
                $configuration = @{
                    web = @{
                        host = '127.0.0.1'
                        port = 0
                        open_browser_on_start = $false
                        lan_enabled = $false
                        password = ''
                    }
                    memory = @{
                        root = 'memory'
                        history_enabled = ($metadata['historyEnabled'] -ne $false)
                        history_scope = $historyScope
                        diary_enabled = $false
                    }
                    providers = @()
                    models = @()
                    model_bindings = @{}
                    personas = $summary.personas
                    channels = @{ web = @{ persona = 'qx'; permission = 'ask' } }
                }
                $configDir = Join-Path $stage 'host/config'
                $null = [IO.Directory]::CreateDirectory($configDir)
                Utf8 (Join-Path $configDir 'config.json') ($configuration | ConvertTo-Json -Depth 15)
                [IO.Directory]::Move($stage, $target)
            } finally {
                if ((Split-Path -Parent $stage) -ceq $parent -and
                    (Split-Path -Leaf $stage) -cmatch '^\.qx-restore-[a-f0-9]{32}$' -and
                    (Test-Path -LiteralPath $stage)) {
                    NoLinks $stage
                    Assert-NoTreeLinks $stage
                    Remove-Item -LiteralPath $stage -Recurse -Force
                }
            }
            $result.restored = $true
            $result.destination = $target
            return $result
        } finally {
            $zip.Dispose()
        }
    } finally {
        $stream.Dispose()
    }
}

function Assert-ActivatedPlugin($L, [string]$Node) {
    $check = Join-Path $L.Project 'native-runtime/preflight-plugin.mjs'
    $status = Capture $Node @($check, $L.Native, $L.Project) '无法识别现有生活插件，保留原件。'
    if (($status | ConvertFrom-Json).status -cne 'already-current') {
        throw '生活插件尚未完成激活，请先核对当前安装。'
    }
}

function Confirm-PreviousUpdate($L, $Current, [string]$Commit, [string]$CurrentPin = '', [string]$PreviousPin = '') {
    $path = (Get-UpdateFiles $L).committed
    NoLinks $path
    if (Test-Path -LiteralPath $path) {
        $record = Read-UpdateRecord $L $path
        $app = Get-AppFingerprint $L.App
        if ($record.old -cne $Commit -or
            !(Test-CommittedUpdateMatch $record $Current.commit $Current.branch $app)) {
            throw '成功更新记录与当前程序或指定的上版 SHA 不符。'
        }
        if ($CurrentPin -and $record.Contains('targetPin') -and $record.targetPin -cne $CurrentPin) {
            throw '成功更新记录与当前宿主不一致。'
        }
        if ($PreviousPin -and $record.Contains('oldPin') -and $record.oldPin -cne $PreviousPin) {
            throw '成功更新记录与上版宿主不一致。'
        }
        return
    }

    # Installers predating durable update records only wrote this successful report.
    $receipt = Get-ProfileFile (Join-Path $L.Report 'install.json')
    $installed = [IO.File]::ReadAllText($receipt.FullName) | ConvertFrom-Json
    $facts = $installed.facts
    $upstreamPin = [string]$facts.upstream
    if (!$Commit -or $Commit -ceq $Current.commit -or $installed.operation -cne 'install' -or
        $installed.exitCode -ne 0 -or $facts.committed -ne $true -or
        $facts.commit -cne $Current.commit -or $facts.previous -cne $Commit -or
        $upstreamPin -cnotmatch '^[a-f0-9]{40}$') {
        throw '上次成功安装回执与当前程序或指定的上版 SHA 不符。'
    }
    if ($CurrentPin -and $upstreamPin -cne $CurrentPin) {
        throw '上次成功安装的宿主与当前安装不一致。'
    }
    $previousProperty = $facts.PSObject.Properties['previousUpstream']
    if ($previousProperty) {
        $recordedPrevious = [string]$previousProperty.Value
        if ($recordedPrevious -cnotmatch '^[a-f0-9]{40}$' -or
            ($PreviousPin -and $recordedPrevious -cne $PreviousPin)) {
            throw '上次成功安装记录的上版宿主与指定上版不一致。'
        }
    }
}

# A committed upgrade cannot be undone by swapping Git or by starting an old plugin on newer live data.
function Restore-PreviousDesktop($L, [string]$Commit, [string]$Destination, [string]$PreviousTideCheckout) {
    $target = LocalPath $Destination
    NoLinks $target
    if ((In-ProfilePath $target $L.Root) -or (Test-Path -LiteralPath $target) -or
        !(Test-Path -LiteralPath (Split-Path -Parent $target) -PathType Container)) {
        throw '请在原安装之外的现有父目录下指定尚不存在的新目录。'
    }
    Assert-QXIdle $L
    $tools = Dependencies
    $current = Confirm-Checkout $L $tools.Git
    $currentRelease = Get-ReleaseManifest $L $tools.Git $current.commit 'current installation'
    $allowedChannels = @($script:StableBranch, $script:CandidateBranch) + $script:LegacyChannels
    if ($currentRelease.whaleLifeCommit -cnotmatch '^[a-f0-9]{40}$' -or
        $currentRelease.nativeDataFormat -cne $script:NativeFormat -or
        $currentRelease.updateChannel -cnotin $allowedChannels) {
        throw '当前安装的版本记录无效。'
    }
    FixedUpstream $L $tools.Git -ExpectedPin $currentRelease.whaleLifeCommit
    $null = Capture $tools.Git @('-C', $L.Repo, 'merge-base', '--is-ancestor', $Commit, $current.commit) `
        '上版提交不是当前程序的祖先。'
    $old = Get-ReleaseManifest $L $tools.Git $Commit 'previous installation'
    if ($old.version -cne (Profile-Version) -or
        $old.nativeDataFormat -cne $script:NativeFormat -or
        $old.whaleLifeCommit -cnotmatch '^[a-f0-9]{40}$' -or
        $old.updateChannel -cnotin $allowedChannels) {
        throw '只支持相同版本、资料格式和已确认渠道的上一份程序。'
    }
    Confirm-PreviousUpdate $L $current $Commit $currentRelease.whaleLifeCommit $old.whaleLifeCommit
    Assert-ActivatedPlugin $L $tools.Node

    $tideSource = $null
    if ($PreviousTideCheckout) {
        $PreviousTideCheckout = LocalPath $PreviousTideCheckout
        NoLinks $PreviousTideCheckout
        if (In-ProfilePath $target (Split-Path -Parent $PreviousTideCheckout)) {
            throw '恢复目录不能位于作为来源的旧版潮汐工作树内。'
        }
        $tideSource = Join-Path $PSScriptRoot 'legacy-tide-source.mjs'
        $null = Capture $tools.Node @($tideSource, $Commit, $PreviousTideCheckout) `
            '没有找到固定 f1185b9 的已核对潮汐源码；请保留原安装或用固定原版恢复。'
    }

    $packages = if ($env:NUGET_PACKAGES) {
        $env:NUGET_PACKAGES
    } else {
        Join-Path $env:USERPROFILE '.nuget\packages'
    }
    $packages = LocalPath $packages
    if (!(Test-Path -LiteralPath $packages -PathType Container)) {
        throw '请先准备离线 NuGet 缓存（WebView2）。'
    }

    $null = New-Item -ItemType Directory -Path $target
    $copy = Layout $target
    $backup = Invoke-ProfileBackup $L (Join-Path $target 'snapshot') 1
    $null = [IO.Directory]::CreateDirectory($copy.Managed)
    Utf8 (Join-Path $copy.Managed 'install.guard') ''
    Publish-QXDesktop $tools $L.Repo $Commit $copy.Stage $copy.Repo $copy.App $packages
    CleanOwned $copy.Stage $copy.Managed
    if ($PreviousTideCheckout) {
        $null = Capture $tools.Node @($tideSource, $Commit, $PreviousTideCheckout, $copy.Project) `
            '旧版潮汐源码已变化，未启动恢复副本；新版与冷备份已保留。'
    }
    New-PreparedHost $tools $L.Repo $Commit $copy.Upstream $old.whaleLifeCommit $L.Upstream
    FixedUpstream $copy $tools.Git -ExpectedPin $old.whaleLifeCommit
    $restored = Invoke-ProfileRecovery $L $backup.archive $copy.Native $backup.sha256
    $withdrawals = Capture $tools.Node @(
        '--disable-warning=ExperimentalWarning',
        (Join-Path $PSScriptRoot 'restore-reviewed-notes.mjs'),
        $copy.Native, $copy.Project, $copy.Upstream
    ) '旧版会话补记或关联历史无法核对。新版与冷备份已保留；请用当前版恢复该备份，不启动旧版。'
    $projected = $withdrawals | ConvertFrom-Json
    Config $copy.App $copy $tools.Node $copy.Native (Join-Path $copy.Native 'webview-profile')
    $exe = Join-Path $copy.App $script:Exe
    if ((Launch $exe @('--smoke') 70) -ne 0) {
        throw '旧版启动未通过，新版和冷备份已保留。'
    }
    Assert-QXIdle $copy
    Assert-ActivatedPlugin $copy $tools.Node
    return @{
        commit = $Commit
        source = $current.commit
        archive = $backup.archive
        sha256 = $backup.sha256
        destination = $restored.destination
        desktop = $exe
        previousProgramVariant = $(if ($PreviousTideCheckout) { 'f1185b9-tide' } else { 'fixed-git' })
        withdrawnSessionNotes = $projected.notes
        hiddenSessionReplies = $projected.replies
        workspace = '重新关联原笔记目录'
        models = '按需重新连接'
    }
}
