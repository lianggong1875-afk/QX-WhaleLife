// Inventory only. Git supplies blob identities and sizes; never open an artifact to classify it.
const sourceFile = /\.(?:[cm]?[jt]sx?|ps1|py|cs)$/i;
const archives = /\.(?:zip|7z|tgz|tar(?:\.(?:gz|xz|bz2))?|bundle)$/i;
const images = /\.(?:png|jpe?g|gif|webp|bmp)$/i;

export function privateArtifactKind(path) {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (/^(?:\.env(?:\..*)?|\.envrc|\.npmrc|\.netrc|_netrc|credentials?\.json|secrets?\.json|id_(?:rsa|ed25519|ecdsa))$/i.test(name)
      && !/\.env\.(?:example|sample|template|dist)$/i.test(name)) return 'local-settings';
  if (/\.(?:key|pem|p12|pfx)$/i.test(name)) return 'key-material';
  if (/\.(?:db|sqlite3?)(?:-(?:shm|wal|journal))?$/i.test(name)) return 'database';
  if (/(?:^|\/)(?:\.ssh|\.gnupg|native-data|private-data|user-data|runtime-data|AppData|\.dsh)(?:\/|$)/i.test(path)
      || /(?:^|\/)(?:sessions|conversations|diaries|letters|episodes|chat-history|memories)\/.*\.(?:md|txt|jsonl?|log)$/i.test(path)) return 'personal-data';
  return null;
}

function duplicateFamily(path) {
  if (archives.test(path)) return 'archive';
  if (images.test(path)) return 'image';
  if (/\.(?:md|rst|pdf)$/i.test(path) && !/(?:^|\/)(?:license|licence|notice|copyright)(?:[.-]|$)/i.test(path)) return 'document';
  if (/(?:^|\/)(?:audit|reports?)\/.*\.json$/i.test(path)) return 'report';
  return null;
}

function buildArtifact(path) {
  if (/(?:^|\/)(?:\.cache|coverage|__pycache__|node_modules)\//i.test(path) || /\.(?:pyc|tsbuildinfo)$/i.test(path)) return 'cache-or-generated';
  if (/\.(?:log|tmp|bak)$/i.test(path)) return 'log-or-temporary';
  if (/\.(?:msi|exe|dmg|msix)$/i.test(path)) return 'installer-or-binary';
  if (/(?:^|\/)(?:dist|build|bin|obj)\/.*\.(?:map|dll|pdb|class|o)$/i.test(path)) return 'build-output';
  return null;
}

function versionDirectory(path) {
  if (!sourceFile.test(path) || /(?:^|\/)(?:docs?|tests?|fixtures?|archives?|vendor|node_modules|third[_-]party|protocols?|schemas?)(?:\/|$)/i.test(path)) return null;
  const hit = /(?:^|\/)([\w-]+-v\d+(?:\.\d+)*)(?=\/)/i.exec(path);
  if (!hit || /^(?:verify|test|install|migrat(?:e|ion)|schema|api|protocol)-/i.test(hit[1])) return null;
  return path.slice(0, hit.index + hit[0].length);
}

// Only report the location, not the matching text (which may contain a real username).
const userHome = /(?:\b[a-z]:[\\/]+users[\\/]+|(?:^|[\s"'=(])\/(?:Users|home)\/)(?![<$%{]|(?:public|default|example|runner)[\\/])[\w.\-\p{L} ]+[\\/]/iu;
export function auditHygiene(files) {
  const results = [], versionDirs = new Set(), blobs = new Map();
  for (const [path, entry] of files) {
    const sensitive = privateArtifactKind(path);
    if (sensitive) {
      results.push({kind: sensitive, path, reason: '路径或后缀提示可能是本机资料；未读取正文。'});
      continue;
    }
    if (entry.type && entry.type !== 'file') continue; // Matching link text need not resolve to the same file.
    const artifact = buildArtifact(path);
    if (artifact) results.push({kind: artifact, path, reason: '已在快照中列出；核实是否有意发货或用作夹具。'});
    const family = duplicateFamily(path);
    if (entry.size > 0 && entry.oid && family) {
      const key = family + ':' + entry.oid;
      if (!blobs.has(key)) blobs.set(key, []);
      blobs.get(key).push(path);
    }
    if (entry.size >= 5 * 1024 * 1024 && (family && family !== 'document' && family !== 'report'
        || /\.(?:pdf|exe|msi|msix|dmg|dll|mp[34]|woff2?|wasm|glb)$/i.test(path))) {
      results.push({kind: 'large-binary', path, size: entry.size, reason: '二进制类文件至少 5 MiB；大小不是删除依据。'});
    }
    const version = versionDirectory(path);
    if (version) versionDirs.add(version);
    if (!artifact && sourceFile.test(path) && typeof entry.text === 'string') {
      const line = entry.text.split(/\r?\n/).findIndex(s => userHome.test(s));
      if (line >= 0) results.push({kind: 'personal-absolute-path', path, line: line + 1, reason: '源码中出现用户主目录形式；未输出匹配值。'});
    }
  }
  for (const path of versionDirs) results.push({kind: 'versioned-source-dir', path, reason: '含版本后缀的代码目录；请核对归属，不代表已废弃。'});
  for (const group of blobs.values()) if (group.length > 1) {
    const [path, ...related] = group.sort();
    results.push({kind: 'identical-artifacts', path, related, reason: '同类文件 Git 对象相同；不同打包位置可能都有必要。'});
  }
  return results.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.kind.localeCompare(b.kind, 'en'));
}
