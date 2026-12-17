#Requires -Version 7.4
[CmdletBinding()]
param(
  [string]$ToolsRoot='D:\QX-Tools',
  [string]$InstalledRoot='D:\0DSH-Official\data\profiles\desktop\node_modules',
  [Parameter(Mandatory)][string]$OutputZip,
  [switch]$Apply
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
# No shell commands, package evaluation, network, archive uploads or repository writes.
$types=@('.js','.mjs','.cjs','.ts','.tsx','.jsx','.css','.html','.md')
$topNames=@('package.json','LICENSE','LICENSE.md','LICENSE.txt','NOTICE','NOTICE.md','README.md',
 'index.ts','index.js','index.mjs','main.js','main.ts','tsconfig.json','plugin.yaml','plugin.yml')
$extras=@('src','lib','dist','core','public','ui','web','views','life','cottage','ecosystem','console','plugin','scripts')
$localNames=@('dsh-qx-memory-search','dsh-qx-autorecall','dsh-qx-cadence','dsh-qx-chat-preset','dsh-qx-chat-scope',
'dsh-qx-dispatch','dsh-qx-effort','dsh-qx-mood','dsh-qx-presence','dsh-thinking-idle-loop','memewiki-local')
$installedNames=@('dsh-world','dsh-world-room','dsh-bili-subagent','dsh-memewiki','dsh-novelai')
$ignore='(?i)^(?:\.|node_modules$|data$|runtime$|memory$|memories$|cache$|logs?$|sessions?$|credentials?$|private$|secrets?$|assets?$|images?$|photos?$|models?$|db$|store$|backup|fixtures?$|examples?$|testdata$|horon|personal|history$|config$|profiles?$|cookies?$)'
# Deny names that are likely run-time documents, not source. *.json allowed only as known top-level manifests.
$ignoreFile='(?i)(?:^\.|(?:^|[-_.])(?:cookie|secret|credentials?|keys?|tokens?|account|profile|private|dump|backup|cache|history|session-data|user-data|production|config-local|config-live|logs?|conversation-export|chat-export)(?:[-_.]|$))'
$secret='(?im)(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:proj-)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{16,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b|\b(?:authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|cookie|password|secret|sessdata|bili_jct|dedeuserid)\b\s*["'']?\s*[:=]\s*["''\x60](?:bearer\s+)?[^"''\x60\s\r\n]{6,}["''\x60]|\bhttps?://[^/\s:@]+:[^/\s@]+@)'
function AssertPath([string]$Path){
  if(![IO.Path]::IsPathFullyQualified($Path) -or $Path -match '^(?:\\\\|//)'){throw 'Use a local absolute path.'}
  $full=[IO.Path]::GetFullPath($Path)
  $cursor=$full
  while($cursor){
    $item=Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
    if($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Links are not permitted.'}
    $higher=[IO.Path]::GetDirectoryName($cursor)
    if($cursor -eq $higher){break}
    $cursor=$higher
  }
  return $full
}
function Within([string]$Directory,[string]$Child){
  $ref=[IO.Path]::GetRelativePath($Directory,$Child)
  return $ref -eq '.' -or (!([IO.Path]::IsPathFullyQualified($ref)) -and $ref -ne '..' -and !$ref.StartsWith('..'+[IO.Path]::DirectorySeparatorChar))
}
$records=[Collections.Generic.List[hashtable]]::new()
$sources=[Collections.Generic.List[hashtable]]::new()
$files=[Collections.Generic.List[hashtable]]::new()
$stats=[ordered]@{missing=0;skippedSensitive=0;skippedLink=0;skippedOversize=0;skippedInvalid=0}
$utf=[Text.UTF8Encoding]::new($false,$true)
$total=0
$ownsOutput=$false
try{
  $roots=@(AssertPath $ToolsRoot;AssertPath $InstalledRoot)
  $destination=AssertPath $OutputZip
  if([IO.Path]::GetExtension($destination) -ine '.zip' -or (Test-Path -LiteralPath $destination) -or
     (Within $roots[0] $destination) -or (Within $roots[1] $destination)){
    throw 'Choose a new, separate archive path.'
  }
  foreach($origin in @('tools','installed')){
    $originRoot=if($origin -eq 'tools'){$roots[0]}else{$roots[1]}
    $names=if($origin -eq 'tools'){$localNames}else{$installedNames}
    foreach($name in $names){
      $root=Join-Path $originRoot $name
      if(!(Test-Path -LiteralPath $root -PathType Container)){
        $stats.missing++; $sources.Add(@{group=$origin;package=$name;state='source-not-present'});continue
      }
      try{$root=AssertPath $root}catch{$stats.skippedLink++;continue}
      $version=$null
      $queue=[Collections.Generic.Queue[hashtable]]::new()
      $queue.Enqueue(@{path=$root;depth=0})
      while($queue.Count){
        $entry=$queue.Dequeue()
        foreach($item in (Get-ChildItem -LiteralPath $entry.path -Force | Sort-Object -Property Name)){
          if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){$stats.skippedLink++;continue}
          if($item.PSIsContainer){
            if($entry.depth -ge 7 -or ($entry.depth -eq 0 -and $item.Name -notin $extras) -or $item.Name -match $ignore){continue}
            $queue.Enqueue(@{path=$item.FullName;depth=$entry.depth+1})
            continue
          }
          $relative=[IO.Path]::GetRelativePath($root,$item.FullName).Replace('\','/')
          if(($entry.depth -eq 0 -and $item.Name -notin $topNames) -or
             ($entry.depth -gt 0 -and ($item.Extension -notin $types -or $item.Name -match $ignoreFile)) -or
             $relative -notmatch '^[\p{L}\p{N} _./()@+\-]+$') {continue}
          if($item.Length -gt 2MB){$stats.skippedOversize++;continue}
          $path=AssertPath $item.FullName
          $bytes=[IO.File]::ReadAllBytes($path)
          if($bytes.Length -gt 2MB){$stats.skippedOversize++;continue}
          try{$payload=$utf.GetString($bytes)}catch{$stats.skippedInvalid++;continue}
          if($payload.Contains([char]0)){$stats.skippedInvalid++;continue}
          if($payload -match $secret -or $payload -match '(?i)(?:[A-Z]:[\\/](?:Users|Documents and Settings)[\\/]|/(?:Users|home)/)[^\\/\s]+[\\/]'){ $stats.skippedSensitive++;continue}
          if($relative -ceq 'package.json'){
            try{
              $pkg=$payload|ConvertFrom-Json -AsHashtable
              if($pkg.version -cmatch '^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]{1,70})?$'){$version=$pkg.version}
            }catch{$stats.skippedInvalid++;continue}
          }
          $total+=$bytes.Length
          if($total -gt 30MB -or $records.Count -ge 3000){throw 'Source batch exceeds the export budget.'}
          $archivePath=$origin+'/'+$name+'/'+$relative
          $records.Add(@{path=$archivePath;bytes=$bytes.Length;sha256=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()})
          if($Apply){$files.Add(@{path=$archivePath;data=$bytes})}
        }
      }
      $sources.Add(@{group=$origin;package=$name;version=$version;state='scanned'})
    }
  }
  $manifest=[ordered]@{format='qx-plugin-source-review-v1';mode=$(if($Apply){'created'}else{'preview'});fileCount=$records.Count;bytes=$total;stats=$stats;packages=@($sources);files=@($records)}
  if($Apply){
    if($records.Count -eq 0){throw 'No allowlisted files passed review.'}
    $parent=AssertPath ([IO.Path]::GetDirectoryName($destination))
    if(!(Test-Path -LiteralPath $parent -PathType Container)){throw 'Create the export destination directory first.'}
    $stream=[IO.File]::Open($destination,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    $ownsOutput=$true
    try{
      $zip=[IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create,$true)
      try {
        foreach($part in $files){
          $entry=$zip.CreateEntry($part.path)
          $sink=$entry.Open();try{$sink.Write($part.data,0,$part.data.Length)}finally{$sink.Dispose()}
        }
        $entry=$zip.CreateEntry('manifest.json')
        $body=$utf.GetBytes(($manifest|ConvertTo-Json -Depth 8))
        $sink=$entry.Open();try{$sink.Write($body,0,$body.Length)}finally{$sink.Dispose()}
      }finally{$zip.Dispose()}
    }finally{$stream.Dispose()}
    # From this point the archive is complete; never remove an older or caller-owned object.
    $ownsOutput=$false
  }
  [ordered]@{ok=$true;mode=$manifest.mode;fileCount=$manifest.fileCount;bytes=$total;stats=$stats;packages=@($sources)}|ConvertTo-Json -Depth 5
  exit 0
}catch{
  if($ownsOutput -and $destination){[IO.File]::Delete($destination)}
  # Raw error details or matching snippets could themselves contain private material.
  '{"ok":false,"reason":"export-refused-or-failed","detail":"Check local paths, ACLs, archive destination, file count and size. No upload."}'
  exit 2
}
