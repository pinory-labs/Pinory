// Shared by the publisher, the store and the isolated runtime. No package code runs here.
type Dict = Record<string, any>;
const arches = ['x64', 'arm64', 'ia32', 'arm', 'riscv64'];
const packageName = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9][a-z0-9_.-]*$/i;
const fits = (values: string[] | undefined, target: string) => !values || (!values.includes('!' + target)
  && (!values.some(v => !v.startsWith('!')) || values.includes(target) || values.includes('any')));

export function registryNodeInputs(manifest: Dict, lock: Dict, arch: string, platform: string) {
  const packages = lock.packages, root = packages?.[''];
  if (![2, 3].includes(lock.lockfileVersion) || !root) throw new Error('需要 npm v2/v3 锁文件');
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    const a = manifest[field] ?? {}, b = root[field] ?? {};
    if (Object.keys(a).length !== Object.keys(b).length || Object.keys(a).some(k => a[k] !== b[k]))
      throw new Error('package.json 与锁文件不一致：' + field);
  }
  const inputs = new Map<string, { path: string; url: string; digest: string }>();
  const queue = [''], seen = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    const parent = queue[i]!, record = packages[parent];
    for (const [name, spec] of Object.entries({ ...record.peerDependencies, ...record.dependencies, ...record.optionalDependencies })) {
      if (!packageName.test(name) || typeof spec !== 'string' || /(?:^[./~][/\\]|[/\\:]|^git[+@])/.test(spec.replace(/^npm:(?:@[\w.-]+\/)?[\w.-]+@/, '')))
        throw new Error('离线锁不支持该依赖引用：' + name);
      const optional = Object.hasOwn(record.optionalDependencies ?? {}, name) || record.peerDependenciesMeta?.[name]?.optional;
      let scope = parent, child = '';
      for (;;) {
        const candidate = (scope ? scope + '/' : '') + 'node_modules/' + name;
        if (Object.hasOwn(packages, candidate)) { child = candidate; break; }
        if (!scope) break;
        const at = scope.lastIndexOf('/node_modules/');
        scope = at < 0 ? '' : scope.slice(0, at);
      }
      if (!child) { if (optional) continue; throw new Error('锁文件缺少传递依赖：' + name); }
      const item = packages[child];
      if (!fits(item.os, platform) || !fits(item.cpu, arch)) {
        if (optional) continue;
        throw new Error('依赖不支持 ' + platform + '-' + arch + '：' + name);
      }
      if (seen.has(child)) continue;
      seen.add(child); queue.push(child);
      if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity ?? '') || !/^https:\/\//.test(item.resolved ?? '') || item.link || !item.version)
        throw new Error('需要有 SHA-512 的注册表发行包：' + child);
      const url = new URL(item.resolved);
      if (url.username || url.password || url.search || url.hash) throw new Error('依赖地址不能包含凭据或查询参数：' + child);
      const digest = Buffer.from(item.integrity.slice(7), 'base64').toString('hex');
      inputs.set(child, { path: `vendor/npm/${digest}.tgz`, digest, url: item.resolved });
    }
  }
  return inputs;
}

export function linuxNodeInputs(manifest: Dict, lock: Dict, arch: string) {
  return registryNodeInputs(manifest, lock, arch, 'linux');
}

export function linuxPythonRequirements(text: string) {
  const seen = new Set<string>();
  return text.replace(/\\\r?\n/g, ' ').split(/\r?\n/).map(s => s.replace(/(?:^|\s)#.*$/, '').trim()).filter(Boolean).map(line => {
    const match = /^([\w.-]+)==([\w.+!-]+)((?:\s+--hash=sha256:[a-f0-9]{64})+)$/i.exec(line);
    if (!match) throw new Error('Python 锁必须逐项固定版本和 SHA-256，不能包含 URL、索引或嵌套引用');
    const name = match[1]!.replace(/[-_.]+/g, '_').toLowerCase();
    if (!/^[a-z0-9](?:\w*[a-z0-9])?$/.test(name) || seen.has(name)) throw new Error('Invalid or duplicate locked Python package: ' + name);
    seen.add(name);
    return { name, version: match[2]!.toLowerCase(),
      hashes: [...match[3]!.matchAll(/sha256:([a-f0-9]{64})/gi)].map(m => m[1]!.toLowerCase()) };
  });
}

export function dependencyArchive(name: string) {
  return /^vendor\/(?:npm\/[a-f0-9]{128}\.tgz|(?:linux|win32|darwin)-(?:x64|arm64|arm|ia32|riscv64)\/[^/]+\.whl)$/.test(name);
}

export function wheelForTarget(file: string, platform: string, arch: string, version?: string) {
  const cpu = ({ x64: 'x86_64', arm64: 'aarch64', arm: 'armv7l', ia32: 'i686', riscv64: 'riscv64' } as Record<string,string>)[arch];
  const [python, abi, os] = file.toLowerCase().replace(/\.whl$/, '').split('-').slice(-3);
  if (!python || !abi || !os || !cpu) return false;
  const target = /^[~^=]?(\d+)\.(\d+)/.exec(version ?? '');
  if (!abi.split('.').some(tag => tag === 'none' || tag === 'abi3' && python.split('.').some(p => /^cp3\d+$/.test(p))
    || /^cp\d+$/.test(tag) && python.split('.').includes(tag) && (!target || tag === `cp${target[1]}${target[2]}`))) return false;
  if (target && !python.split('.').some(tag => {
    const match = /^(?:py|cp)(\d)(\d+)?$/.exec(tag);
    return match && match[1] === target[1] && (!match[2] || (abi === 'abi3' ? +match[2] <= Number(target[2]) : match[2] === target[2]));
  })) return false;
  return os.split('.').some(tag => tag === 'any' ||
    (platform === 'linux' && /^(?:linux|manylinux\w*)_/.test(tag) && tag.endsWith('_' + cpu)) ||
    (platform === 'win32' && tag === ({x64:'win_amd64',arm64:'win_arm64',ia32:'win32'} as Record<string,string>)[arch]) ||
    (platform === 'darwin' && /^macosx_/.test(tag) && (tag.endsWith('_' + (arch === 'arm64' ? 'arm64' : cpu)) || tag.endsWith('_universal2'))));
}

export type DependencyLock = { language: 'node' | 'python'; lock: string; version?: string };
export type DependencyCoverage = { target: string; missing: string[]; bundled: string[]; runtimes: string[]; locks: DependencyLock[] };
type Source = { names: Set<string>; text(path: string): Promise<string>; hash(path: string, algorithm: string): Promise<string> };
export type DependencyManifest = { kind: string; entry: string; requirements: { environments: {
  modes: string[]; platforms: string[]; architectures?: string[] }[] } };
export async function validateReleaseDependencies(manifest: DependencyManifest, source: Source, onlyTarget?: string) {
  if (manifest.kind === 'theme') return [];
  for (const name of source.names) {
    if (/(?:^|\/)(?:node_modules|\.pinory-installed|\.venv|venv|\.cache|__pycache__|\.pi)(?:\/|$)/i.test(name))
      throw new Error('请移除已安装环境和缓存：' + name);
  }
  const targets = new Map<string, DependencyCoverage>();
  for (const env of manifest.requirements.environments) for (const os of env.platforms) for (const arch of env.architectures ?? (os === 'darwin' ? ['arm64'] : arches)) {
    const target = os + '-' + arch;
    if (!onlyTarget || onlyTarget === target) targets.set(target, { target, missing: [], bundled: [], runtimes: [], locks: [] });
  }
  const { envs, pkg } = await releaseInputs(manifest, source);
  return verifyTargets(source, targets, envs, pkg, onlyTarget);
}

// Planning and validation must interpret runtime declarations and implicit npm locks identically.
export async function releaseInputs(manifest: Pick<DependencyManifest, 'kind' | 'entry'>, source: Pick<Source, 'names' | 'text'>) {
  const envs: Dict[] = [];
  const collect = (obj: unknown, depth = 0) => {
    if (!obj || typeof obj !== 'object') return;
    if (depth > 64) throw new Error('扩展清单嵌套过深');
    const value = obj as Dict;
    if (typeof value.language === 'string' && (value.dependencies?.lockFiles ||
        (['node','python','go','rust','dotnet','dotnet-sdk'].includes(value.language) && !value.executable && !value.distribution))) envs.push(value);
    for (const child of Object.values(value)) collect(child, depth + 1);
  };
  if (manifest.kind !== 'skill') {
    const program = JSON.parse(await source.text(manifest.entry));
    for (const view of Array.isArray(program.apps) ? program.apps : []) {
      if (typeof view?.entry === 'string' && !source.names.has(view.entry.replace(/^\.\//, '')))
        throw new Error('发布包缺少应用视图入口：' + view.entry);
    }
    for (const route of Object.values(program.serverApis ?? {}) as Dict[]) {
      if (typeof route?.entry === 'string' && !source.names.has(route.entry.replace(/^\.\//, '')))
        throw new Error('发布包缺少扩展服务入口：' + route.entry);
    }
    collect(program);
  }
  if (source.names.has('pinory.runtime.json')) collect(JSON.parse(await source.text('pinory.runtime.json')));
  const pkg = source.names.has('package.json') ? JSON.parse(await source.text('package.json')) : {};
  if (!envs.some(e => e.language === 'node' && e.dependencies?.lockFiles) && ['dependencies', 'optionalDependencies', 'peerDependencies'].some(field => Object.keys(pkg[field] ?? {}).length))
    envs.push({ language: 'node', dependencies: { lockFiles: { default: 'package-lock.json' } } });
  return { envs, pkg };
}

async function verifyTargets(source: Source, targets: Map<string, DependencyCoverage>, envs: Dict[], pkg: Dict, onlyTarget?: string) {
  const verified = new Map<string, string>();
  const hash = async (path: string, alg: string) => {
    if (!source.names.has(path)) throw new Error('缺少依赖：' + path);
    if (!verified.has(path)) verified.set(path, await source.hash(path, alg));
    return verified.get(path);
  };
  const checked = new Set<string>(); let lockBytes = 0;
  const contents = new Map<string, string>();
  for (const coverage of targets.values()) for (const env of envs) {
    const platform = coverage.target, locks = env.dependencies?.lockFiles;
    if (onlyTarget && onlyTarget !== platform) continue;
    const [os, arch] = platform.split('-') as [string, string];
    const runtime = [env.language, env.version].filter(Boolean).join('@');
    if (!coverage.runtimes.includes(runtime)) coverage.runtimes.push(runtime);
    if (!locks) continue;
    const lock = String(locks[platform] ?? locks.default ?? '').replace(/^\.\//, '');
    if (!source.names.has(lock)) throw new Error(`${platform} 缺少扩展依赖锁文件：${lock || '未声明'}。已声明：${Object.keys(locks).join(', ')}。请核实 platforms 和 architectures。`);
    const key = JSON.stringify([platform, runtime, lock]);
    if (checked.has(key)) continue;
    checked.add(key);
    if (checked.size > 160) throw new Error('依赖环境声明过多');
    const prior = coverage.locks.find(item => item.language === env.language);
    if (prior && (prior.lock !== lock || prior.version && env.version && prior.version !== env.version))
      throw new Error(`${platform}: ${env.language} services must share a compatible runtime and production lock`);
    if (!prior) coverage.locks.push({ language: env.language, lock, version: env.version });
    else prior.version ??= env.version;
    let content = contents.get(lock);
    if (content === undefined) {
      content = await source.text(lock);
      if ((lockBytes += Buffer.byteLength(content)) > 16 * 1024 * 1024) throw new Error('依赖锁文件总量过大');
      contents.set(lock, content);
    }
    if (env.language === 'node') {
      for (const [name, asset] of registryNodeInputs(pkg, JSON.parse(content), arch, os)) {
        if (!source.names.has(asset.path)) { coverage.missing.push(name); continue; }
        if (await hash(asset.path, 'sha512') !== asset.digest) throw new Error('依赖 SHA-512 不匹配：' + asset.path);
        coverage.bundled.push(asset.path);
      }
    } else if (env.language === 'python') {
      const prefix = `vendor/${platform}/`;
      const wheels = [...source.names].filter(name => name.startsWith(prefix) && !name.slice(prefix.length).includes('/') && name.endsWith('.whl'));
      for (const req of linuxPythonRequirements(content)) {
        const candidates = wheels.filter(w => w.slice(prefix.length).toLowerCase().startsWith(req.name + '-' + req.version + '-'));
        if (!candidates.length) coverage.missing.push(`${req.name}==${req.version}`);
        for (const name of candidates) {
          if (!wheelForTarget(name, os, arch, env.version)) throw new Error('wheel 目标平台不符：' + name);
          if (!req.hashes.includes((await hash(name, 'sha256'))!)) throw new Error('wheel SHA-256 不匹配：' + name);
          coverage.bundled.push(name);
        }
      }
    } else throw new Error('此语言请随扩展发布已构建的成品：' + env.language);
  }
  if (!onlyTarget) for (const name of source.names) if (dependencyArchive(name) && !verified.has(name))
    throw new Error('依赖安装材料没有匹配的目标或锁文件：' + name);
  for (const coverage of targets.values()) {
    coverage.bundled = [...new Set(coverage.bundled)];
    coverage.missing = [...new Set(coverage.missing)];
  }
  return [...targets.values()];
}

// The catalogue needs counts, never a potentially large lock graph or private paths.
export function deliverySummary(coverage: DependencyCoverage[], expandedBytes: number, dependencyBytes: number) {
  return { expandedBytes, dependencyBytes, targets: coverage.map(({ target, missing, bundled, runtimes }) => ({
    target, missing: missing.length, bundled: bundled.length,
    additionalBytes: missing.length ? null : 0, runtimes
  })) };
}
