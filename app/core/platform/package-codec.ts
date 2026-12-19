import { createWriteStream, constants } from 'node:fs';
import { lstat, readdir, mkdir, open, realpath, readFile } from 'node:fs/promises';
import { join, dirname, relative, isAbsolute } from 'node:path';
import { Transform, Writable, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32 } from 'node:zlib';
import { createHash } from 'node:crypto';
import { dependencyArchive, releaseInputs, validateReleaseDependencies, type DependencyManifest } from '../../../resources/extension-runtime/linux-release.ts';
import { packageInstallDirectory } from '../../../resources/extension-runtime/dependency-layout.mjs';
import yauzl from 'yauzl';
import { ZipFile } from 'yazl';
import { distributionManifest, executionRequirements, safeArchivePath, validateDistributionEntry, type DistributionManifest } from '../../../resources/extension-runtime/package-contract.ts';

// The extension's own runtime/ contains program entries. Host interpreters
// live outside the registered package root and are never enumerated here.
const excluded = /(^|\/)(node_modules|\.git|\.pi|\.venv|venv|data|userdata|\.cache|__pycache__|\.pinory-installed)(\/|$)|(^|\/)(\.npmrc|\.env(?:\..*)?|.*\.(pem|key|pyc)|id_rsa|id_ed25519|pinory-package\.json|\.pinory-origin\.json)$/i;

export function isPrivatePackagePath(name: string): boolean {
  return name === ".pinory-display.json" || name.split("/", 1)[0]?.toLowerCase() === packageInstallDirectory || excluded.test(name);
}

async function directorySource(root: string, names: Set<string>, signal?: AbortSignal) {
  const physical = await realpath(root);
  const read = async (name: string) => {
    signal?.throwIfAborted();
    if (!names.has(name) || !safeArchivePath(name)) throw new Error('依赖文件不在发布包中：' + name);
    const path = join(root, name), rel = relative(physical, await realpath(path));
    if (isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) throw new Error('依赖文件越界');
    return open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  };
  return { names, async text(name: string) {
    const file = await read(name);
    try { if ((await file.stat()).size > 4 * 1024 * 1024) throw new Error('扩展锁文件过大'); return await file.readFile('utf8'); }
    finally { await file.close(); }
  }, async hash(name: string, algorithm: string) {
    const file = await read(name), hash = createHash(algorithm);
    try { for await (const chunk of file.createReadStream({ autoClose: false, signal })) hash.update(chunk); return hash.digest('hex'); }
    finally { await file.close(); }
  } };
}

export async function validateReleaseDirectory(root: string, manifest: DependencyManifest, names: Set<string>, signal?: AbortSignal, onlyTarget?: string) {
  return validateReleaseDependencies(manifest, await directorySource(root, names, signal), onlyTarget);
}

export type PackageContents = 'light' | 'bundled';
export async function inspectPackageFiles(root: string, signal?: AbortSignal, contents: PackageContents = 'bundled', purpose: 'store' | 'local' = 'store') {
  let files = 0, bytes = 0, dependencyBytes = 0;
  const omitted: string[] = [];
  const entries: { path: string; name: string; mode: number; dev: number; ino: number; size: number }[] = [];
  const rootPath = await realpath(root);
  const walk = async (directory: string) => {
    for (const name of (await readdir(directory)).sort()) {
      signal?.throwIfAborted(); const path = join(directory, name), local = relative(root, path).replaceAll('\\', '/');
      if (isPrivatePackagePath(local)) { if (omitted.length < 100) omitted.push(local); continue; }
      if (!safeArchivePath(local)) throw new Error('发布目录包含不安全路径：' + local);
      const stat = await lstat(path); if (stat.isSymbolicLink() || !stat.isDirectory() && !stat.isFile()) throw new Error('发布包不能包含链接或特殊文件：' + local);
      if (stat.isDirectory()) await walk(path);
      else {
        if (dependencyArchive(local)) {
          if (contents === 'light') continue;
          dependencyBytes += stat.size;
        }
        bytes += stat.size;
        if (++files > (purpose === 'store' ? 19999 : 100000)) throw new Error('Too many files in the package directory');
        if (purpose === 'store' && (stat.size > 128 * 1024 * 1024 || bytes > 512 * 1024 * 1024)) throw new Error('发布目录过大');
        entries.push({ path, name: local, mode: stat.mode & 0o111 ? 0o100755 : 0o100644, dev: stat.dev, ino: stat.ino, size: stat.size });
      }
    }
  };
  await walk(root);
  return { entries, rootPath, files, bytes, omitted, dependencyBytes };
}

type Inventory = Awaited<ReturnType<typeof inspectPackageFiles>>;
export async function releaseEnvironment(root: string, inventory: Inventory, manifest: Pick<DependencyManifest, 'kind' | 'entry'>,
  fallback?: () => Promise<{ mode: string; platform: string; architecture?: string }>, signal?: AbortSignal) {
  const source = await directorySource(root, new Set(inventory.entries.map(e => e.name)), signal);
  const { envs } = await releaseInputs(manifest, source);
  const runtimes = [...new Set(envs.map(env => env.language))];
  const locks = envs.flatMap(env => env.dependencies?.lockFiles ? [env.dependencies.lockFiles as Record<string, string>] : []);
  // A default lock can satisfy another service's target, but cannot invent a platform.
  const keys = new Set(locks.flatMap(table => Object.keys(table).filter(key => /^(win32|linux|darwin)-(x64|arm64|ia32|arm|riscv64)$/.test(key))));
  if (keys.size && envs.every(env => !env.executable && !env.distribution && !env.probeArgs)) {
    const byPlatform = new Map<string, string[]>();
    for (const key of keys) {
      if (!locks.every(table => {
        const lock = table[key] ?? table.default;
        return typeof lock === 'string' && source.names.has(lock.replace(/^\.\//, ''));
      })) continue;
      const [platform, architecture] = key.split('-') as [string, string];
      if (platform === 'darwin' && architecture !== 'arm64') continue;
      byPlatform.set(platform, [...(byPlatform.get(platform) ?? []), architecture]);
    }
    const environments = Array.from(byPlatform, ([platform, architectures]) => ({
      modes: platform === 'linux' ? ['host-unrestricted', 'project-isolated'] : ['host-unrestricted'],
      platforms: [platform], architectures, runtimes,
    }));
    if (!environments.length) throw new Error('No target has all required dependency lock files. Check the package and its lockFiles declarations.');
    return executionRequirements.parse({ version: 1, environments });
  }
  if (!fallback) return;
  const target = await fallback();
  if (!target.architecture) throw new Error('Cannot determine target architecture. Specify verified requirements including architectures.');
  return executionRequirements.parse({ version: 1, environments: [{ modes: [target.mode], platforms: [target.platform], architectures: [target.architecture], runtimes }] });
}

function inventoryDigest(inventory: Inventory) {
  const hash = createHash('sha256');
  // Lengths frame the bytes. The server-assigned pinory-package.json is not an installed file.
  for (const { name, size, mode } of inventory.entries) hash.update(JSON.stringify([name, size, mode]));
  return hash.update('\0');
}

async function entryStream(entry: Inventory['entries'][number], rootPath: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const handle = await open(entry.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const current = await handle.stat(), local = relative(rootPath, await realpath(entry.path));
    if (isAbsolute(local) || local === '..' || local.startsWith('..\\') || local.startsWith('../')
      || !current.isFile() || current.dev !== entry.dev || current.ino !== entry.ino || current.size !== entry.size) throw new Error('发布文件发生变化，请重新打包');
    return handle.createReadStream({ autoClose: true, signal });
  } catch (error) { await handle.close(); throw error; }
}

/** Before creating a first listing there is no assigned manifest ID for the final ZIP yet. */
export async function sourceDigest(inventory: Inventory, signal?: AbortSignal) {
  const hash = inventoryDigest(inventory);
  for (const entry of inventory.entries) for await (const chunk of await entryStream(entry, inventory.rootPath, signal)) hash.update(chunk);
  return hash.digest('hex');
}

/** The caller resolves a registered installation; never accept an arbitrary folder from App code. */
export async function packExtension(root: string, destination: string | undefined, manifest: DistributionManifest, signal?: AbortSignal, contents: PackageContents = 'bundled', inventory?: Inventory) {
  manifest = distributionManifest.parse(manifest);
  const { entries, rootPath, files, bytes, dependencyBytes } = inventory ?? await inspectPackageFiles(root, signal, contents);
  const digest = inventory && inventoryDigest(inventory);
  const zip = new ZipFile();
  zip.on('error', error => (zip.outputStream as Readable).destroy(error));
  if (!entries.some(e => e.name === manifest.entry)) throw new Error('发布入口不在成品目录，请先完成构建');
  if (entries.find(e => e.name === manifest.entry)!.size > 1024 * 1024) throw new Error('扩展运行清单过大');
  const contract = validateDistributionEntry(manifest, await readFile(join(root, manifest.entry), 'utf8'));
  if (contract === 'workspace-theme') throw new Error('请从工作区主题库发布此主题');
  const coverage = await validateReleaseDirectory(root, manifest, new Set(entries.map(entry => entry.name)), signal);
  zip.addBuffer(Buffer.from(JSON.stringify(manifest)), 'pinory-package.json', { mtime: new Date('2000-01-01'), mode: 0o100644 });
  for (const entry of entries) zip.addReadStreamLazy(entry.name, { mtime: new Date('2000-01-01'), mode: entry.mode, size: entry.size }, callback => {
    void entryStream(entry, rootPath, signal).then(stream => {
      if (digest) stream.on('data', chunk => digest.update(chunk));
      callback(null, stream);
    }, error => callback(error, undefined!));
  });
  zip.end();
  let measured = 0;
  const output = destination === undefined
    ? new Writable({ write(chunk, _encoding, done) { measured += chunk.length; done(); } })
    : createWriteStream(destination, { flags: 'wx', mode: 0o600 });
  await pipeline(zip.outputStream, output, { signal });
  return { files: files + 1, expandedBytes: bytes, dependencyBytes: contents === 'light' ? 0 : dependencyBytes, coverage, digest: digest?.digest('hex'),
    ...(destination === undefined ? { measuredBytes: measured } : {}) };
}

/** No links, special files, case collisions, CRC errors, zip bombs or writes outside fresh staging. */
export async function unpackExtension(archive: string, destination: string, expected: DistributionManifest, signal?: AbortSignal) {
  const zip = await new Promise<yauzl.ZipFile>((ok, bad) => yauzl.open(archive, { lazyEntries: true, validateEntrySizes: true }, (e, z) => e ? bad(e) : ok(z!)));
  const names = new Set<string>(), files = new Set<string>(); let count = 0, total = 0; let manifest: unknown;
  try {
    await new Promise<void>((ok, bad) => {
      zip.on('error', bad); zip.on('end', ok);
      zip.on('entry', async (entry: yauzl.Entry) => {
        try {
          signal?.throwIfAborted(); const name = entry.fileName, key = name.normalize('NFC').toLowerCase();
          const mode = entry.externalFileAttributes >>> 16, type = mode & 0xf000;
          if (!safeArchivePath(name) || names.has(key) || (type && type !== 0x8000 && type !== 0x4000) || entry.generalPurposeBitFlag & 1) throw new Error('安装包包含不安全路径或文件');
          names.add(key);
          if (++count > 20000 || (total += entry.uncompressedSize) > 512 * 1024 * 1024 || entry.uncompressedSize > 128 * 1024 * 1024) throw new Error('安装包展开体积超限');
          const target = join(destination, name);
          if (name.endsWith('/')) await mkdir(target, { recursive: true });
          else {
            files.add(name);
            await mkdir(dirname(target), { recursive: true });
            const stream = await new Promise<import('node:stream').Readable>((resolve, reject) => zip.openReadStream(entry, (e, s) => e ? reject(e) : resolve(s!)));
            let bytes = 0, crc = 0; const chunks: Buffer[] = [];
            const verify = new Transform({ transform(chunk: Buffer, _encoding, done) {
              bytes += chunk.length;
              if (bytes > entry.uncompressedSize || name === 'pinory-package.json' && bytes > 65536) return done(new Error('安装包展开异常或清单过大'));
              crc = crc32(chunk, crc); if (name === 'pinory-package.json') chunks.push(chunk); done(null, chunk);
            } });
            await pipeline(stream, verify, createWriteStream(target, { flags: 'wx', mode: mode & 0o111 ? 0o755 : 0o644 }), { signal });
            if (bytes !== entry.uncompressedSize || crc !== entry.crc32) throw new Error('安装包文件校验失败');
            if (name === 'pinory-package.json') manifest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          }
          zip.readEntry();
        } catch (e) { zip.close(); bad(e); }
      }); zip.readEntry();
    });
    const parsed = distributionManifest.parse(manifest);
    if (JSON.stringify(parsed) !== JSON.stringify(distributionManifest.parse(expected))) throw new Error('安装包清单与商城签名不一致');
    if (!names.has(parsed.entry.toLowerCase())) throw new Error('安装包缺少入口');
    const entry = join(destination, parsed.entry);
    if ((await lstat(entry)).size > 1024 * 1024) throw new Error('扩展运行清单过大');
    const contract = validateDistributionEntry(parsed, await readFile(entry, 'utf8'));
    if (contract === 'workspace-theme') throw new Error('工作区主题必须安装到主题库');
    await validateReleaseDirectory(destination, parsed, files, signal);
    return parsed;
  } finally { zip.close(); }
}
