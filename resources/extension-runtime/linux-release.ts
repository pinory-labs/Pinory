// Shared by the publisher, the store and the isolated runtime. No package code runs here.
type Dict = Record<string, any>;
const arches = ['x64', 'arm64', 'ia32', 'arm', 'riscv64'];
const packageName = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9][a-z0-9_.-]*$/i;
const fits = (values: string[] | undefined, target: string) => !values || (!values.includes('!' + target)
  && (!values.some(v => !v.startsWith('!')) || values.includes(target) || values.includes('any')));

export function registryNodeInputs(manifest: Dict, lock: Dict, arch: string, platform: string) {
  const packages = lock.packages, root = packages?.[''];
  if (![2, 3].includes(lock.lockfileVersion) || !root) throw new Error('Linux 离线发布需要 npm v2/v3 锁文件');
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
      if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(item.integrity ?? '') || !/^https:\/\//.test(item.resolved ?? '') || item.link)
        throw new Error('需要有 SHA-512 的注册表发行包：' + child);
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
  return text.replace(/\\\r?\n/g, ' ').split(/\r?\n/).map(s => s.replace(/(?:^|\s)#.*$/, '').trim()).filter(Boolean).map(line => {
    const match = /^([\w.-]+)==([\w.+!-]+)((?:\s+--hash=sha256:[a-f0-9]{64})+)$/i.exec(line);
    if (!match) throw new Error('Linux 离线 Python 锁必须逐项固定版本和 SHA-256，不能包含 URL、索引或嵌套引用');
    return { name: match[1]!.replace(/[-_.]+/g, '_').toLowerCase(), version: match[2]!.toLowerCase(),
      hashes: [...match[3]!.matchAll(/sha256:([a-f0-9]{64})/gi)].map(m => m[1]!.toLowerCase()) };
  });
}

type Source = { names: Set<string>; text(path: string): Promise<string>; hash(path: string, algorithm: string): Promise<string> };
export async function validateLinuxRelease(manifest: { kind: string; entry: string; requirements: { environments: {
  modes: string[]; platforms: string[]; architectures?: string[] }[] } }, source: Source) {
  if (manifest.kind === 'theme') return;
  const targets = manifest.requirements.environments.filter(e => e.modes.includes('project-isolated'));
  const archs = new Set(targets.flatMap(t => t.architectures ?? arches));
  const envs: Dict[] = [];
  const collect = (obj: unknown, depth = 0) => {
    if (!obj || typeof obj !== 'object') return;
    if (depth > 64) throw new Error('扩展清单嵌套过深');
    const value = obj as Dict;
    if (typeof value.language === 'string' && value.dependencies?.lockFiles) envs.push(value);
    for (const child of Object.values(value)) collect(child, depth + 1);
  };
  if (manifest.kind !== 'skill') {
    const program = JSON.parse(await source.text(manifest.entry));
    for (const route of Object.values(program.serverApis ?? {}) as Dict[]) {
      if (typeof route?.entry === 'string' && !source.names.has(route.entry.replace(/^\.\//, '')))
        throw new Error('发布包缺少扩展服务入口：' + route.entry);
    }
    if (targets.length) collect(program);
  }
  if (!targets.length) return;
  if (source.names.has('pinory.runtime.json')) collect(JSON.parse(await source.text('pinory.runtime.json')));
  const pkg = source.names.has('package.json') ? JSON.parse(await source.text('package.json')) : {};
  if (['dependencies', 'optionalDependencies', 'peerDependencies'].some(field => Object.keys(pkg[field] ?? {}).length))
    envs.push({ language: 'node', dependencies: { lockFiles: { default: 'package-lock.json' } } });
  const verified = new Map<string, string>();
  const hash = async (path: string, alg: string) => {
    if (!source.names.has(path)) throw new Error('缺少 Linux 离线依赖：' + path);
    if (!verified.has(path)) verified.set(path, await source.hash(path, alg));
    return verified.get(path);
  };
  const checked = new Set<string>(); let lockBytes = 0;
  const contents = new Map<string, string>();
  for (const arch of archs) for (const env of envs) {
    const platform = 'linux-' + arch, locks = env.dependencies.lockFiles;
    const lock = String(locks[platform] ?? locks.default ?? '').replace(/^\.\//, '');
    if (!source.names.has(lock)) throw new Error(platform + ' 缺少扩展依赖锁文件：' + lock);
    const key = JSON.stringify([arch, env.language, lock]);
    if (checked.has(key)) continue;
    checked.add(key);
    if (checked.size > 160) throw new Error('依赖环境声明过多');
    let content = contents.get(lock);
    if (content === undefined) {
      content = await source.text(lock);
      if ((lockBytes += Buffer.byteLength(content)) > 16 * 1024 * 1024) throw new Error('依赖锁文件总量过大');
      contents.set(lock, content);
    }
    if (env.language === 'node') {
      for (const asset of linuxNodeInputs(pkg, JSON.parse(content), arch).values())
        if (await hash(asset.path, 'sha512') !== asset.digest) throw new Error('Linux 离线依赖 SHA-512 不匹配：' + asset.path);
    } else if (env.language === 'python') {
      const prefix = `vendor/${platform}/`;
      const wheels = [...source.names].filter(name => name.startsWith(prefix) && !name.slice(prefix.length).includes('/') && name.endsWith('.whl'));
      for (const req of linuxPythonRequirements(content)) {
        const cpu = ({ x64: 'x86_64', arm64: 'aarch64', arm: 'armv7l', ia32: 'i686', riscv64: 'riscv64' } as Record<string, string>)[arch];
        const candidates = wheels.filter(w => {
          const file = w.slice(prefix.length).toLowerCase();
          return file.startsWith(req.name + '-' + req.version + '-') && file.slice(0, -4).split('-').at(-1)!.split('.')
            .some(tag => tag === 'any' || /^(?:linux|manylinux[\w]*|musllinux[\w]*)_/.test(tag) && tag.endsWith('_' + cpu));
        });
        let found = false;
        for (const name of candidates) if (req.hashes.includes((await hash(name, 'sha256'))!)) { found = true; break; }
        if (!found) throw new Error(`${platform} 缺少与锁文件匹配的 wheel：${req.name}==${req.version}`);
      }
    } else throw new Error('此语言请随扩展发布已构建的 Linux 成品：' + env.language);
  }
}
