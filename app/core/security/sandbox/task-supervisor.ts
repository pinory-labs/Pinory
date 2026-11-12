import { withFilesystemLock } from "../../../../resources/extension-runtime/runtime-lock.mjs";
import { prepareSupervisorInstallerCaches, validRuntimeInstallerCacheMount } from "./installer-cache.ts";

/** Linux process identity survives PID reuse; absence is safe, unreadable is not. */
export function supervisorProcessStart(pid: number | "self", filesystem: { readFileSync(path: string, encoding: "utf8"): string }): string | undefined {
  try {
    const stat = filesystem.readFileSync(`/proc/${pid}/stat`, "utf8");
    const boundary = stat.lastIndexOf(") ");
    const fields = stat.slice(boundary + 2).trim().split(/\s+/);
    if (boundary < 0 || !/^\d+$/.test(fields[19] ?? "")) throw new Error("Invalid process identity");
    return fields[0] === "Z" ? undefined : fields[19];
  } catch (error) {
    if (["ENOENT", "ESRCH"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
}

/** Executed by the managed Linux Node. Each task gets a kernel-enforced view
 * through bubblewrap; descendants inherit the same mount/network namespace. */
export function supervisorMountTargetParents(target: string, maskedRoots: string[], exists: (path: string) => boolean): string[] {
  const parents: string[] = [];
  for (let parent = target.slice(0, target.lastIndexOf("/")) || "/"; parent !== "/";
    parent = parent.slice(0, parent.lastIndexOf("/")) || "/") {
    const maskedRoot = maskedRoots.find(root => parent === root || parent.startsWith(root + "/"));
    if (maskedRoot !== undefined) {
      if (parent !== maskedRoot) parents.push(parent);
      else break;
    } else if (!exists(parent)) parents.push(parent);
    else break;
  }
  return parents.reverse();
}

/** Build mount operations before entering the task namespace. */
export function supervisorMountPlan(
  mounts: Array<{ source: string; target: string; access: "read" | "write" }>,
  hiddenPaths: string[],
  filesystem: {
    existsSync(path: string): boolean;
    statSync(path: string): { isDirectory(): boolean };
    lstatSync(path: string): { isDirectory(): boolean; isSymbolicLink(): boolean };
  }
): { arguments: string[]; sourcePaths: string[] } {
  if (mounts.some(mount => ["/pinory/shared", "/pinory/host-roots"].some(root =>
    mount.source === root || mount.source.startsWith(root + "/") || mount.target === root || mount.target.startsWith(root + "/"))))
    throw new Error("Shared files must use the Core file service; host-root mounts are forbidden");
  const protectedMounts = new Map(mounts.map(mount => [mount.target, mount]));
  for (const protectedPath of new Set([...hiddenPaths, ...mounts.map(mount => mount.target)])) {
    const boundary = mounts.filter(mount => protectedPath.startsWith(mount.target + "/"))
      .sort((a, b) => b.target.length - a.target.length)[0];
    if (!boundary || boundary.access !== "write") continue;
    // A bind or mask protects its own mountpoint, but Linux permits renaming
    // ordinary ancestors. Pin those ancestors even when project.configure
    // exposes .pi: replacing it must not redirect an allocated data path.
    for (let target = protectedPath.slice(0, protectedPath.lastIndexOf("/")); target.length > boundary.target.length;
      target = target.slice(0, target.lastIndexOf("/"))) {
      // Descendants of a mask are synthetic directories. Binding their real
      // sources back would reveal siblings that the mask deliberately hides.
      if (hiddenPaths.some(hidden => target === hidden || target.startsWith(hidden + "/"))) continue;
      if (protectedMounts.has(target)) continue;
      const source = boundary.source + target.slice(boundary.target.length);
      if (!filesystem.existsSync(source)) continue;
      const stat = filesystem.lstatSync(source);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid protected directory ancestor: " + target);
      protectedMounts.set(target, { source, target, access: boundary.access });
    }
  }
  mounts = [...protectedMounts.values()];
  const args: string[] = [];
  const masks = new Map<string, "directory" | "file">();
  for (const target of hiddenPaths) {
    const boundary = mounts.filter(mount => target === mount.target || target.startsWith(mount.target + "/"))
      .sort((a, b) => b.target.length - a.target.length)[0];
    const source = boundary ? boundary.source + target.slice(boundary.target.length) : target;
    // Native Linux projects need no dependency backing volume. An absent
    // private root exposes nothing; creating it would write into the sealed
    // container root. Resolve through the selected mount, not the outer view.
    if (!filesystem.existsSync(source) && !mounts.some(mount => mount.target.startsWith(target + "/"))) continue;
    masks.set(target, "directory");
  }
  const paths = [...masks.keys()];
  const dynamicRoots = ["/pinory/packages", "/pinory/data"];
  const maskedRoots = ["/tmp", ...dynamicRoots, ...paths];
  const descriptorMounts = mounts.filter(mount => maskedRoots.some(root =>
    mount.source === root || mount.source.startsWith(root + "/")));
  const sourcePaths = descriptorMounts.map(mount => mount.source);
  const bind = (m: typeof mounts[number], directory = filesystem.statSync(m.source).isDirectory()) => {
    for (const p of supervisorMountTargetParents(m.target, maskedRoots, filesystem.existsSync)) args.push("--dir", p);
    if (directory) args.push("--dir", m.target);
    const sourceIndex = descriptorMounts.indexOf(m);
    if (sourceIndex < 0) {
      args.push(m.access === "write" ? "--bind" : "--ro-bind", m.source, m.target);
    } else {
      // bwrap consumes each bind-fd. Two authorized aliases of the same source
      // need independent descriptors, each closed before the task starts.
      args.push(m.access === "write" ? "--bind-fd" : "--ro-bind-fd", String(4 + sourceIndex), m.target);
    }
  };
  const hide = (p: string) => {
    if (masks.get(p) === "file") args.push("--ro-bind", "/dev/null", p);
    else {
      if (!filesystem.existsSync(p)) args.push("--dir", p);
      args.push("--tmpfs", p);
    }
  };
  for (const root of dynamicRoots) args.push("--tmpfs", root);
  // Exact sources are retained through bwrap's consumed bind-fd descriptors.
  // Unlike raw /proc/self/fd paths, these are closed before the App starts.
  // Target operations follow one parent-before-child order: hide .pi, then
  // restore only data explicitly owned by this extension.
  // Rebinding sources after masking would undo a child's security boundary.
  const operations = [
    ...mounts.map(mount => ({ target: mount.target, mount, kind: "bind" as const })),
    ...paths.map(target => ({ target, mount: undefined, kind: "hide" as const }))
  ].sort((a, b) => a.target.length - b.target.length || (a.kind === b.kind ? 0 : a.kind === "bind" ? -1 : 1));
  for (const operation of operations) {
    if (operation.kind === "hide") hide(operation.target);
    else {
      const m = operation.mount;
      bind(m);
    }
  }
  return { arguments: args, sourcePaths };
}

/** A stale receipt is detected before launching bwrap or executing App code.
 * The per-launch token is never put in the child's environment or arguments. */
export function unavailablePreparedArtifact(mounts: Array<{ source: string; preparedArtifact?: { token: string; fingerprint?: string } }>,
  filesystem: { statSync(path: string): { isDirectory(): boolean }; readFileSync(path: string, encoding: "utf8"): string }): string | undefined {
  for (const mount of mounts) {
    const receipt = mount.preparedArtifact;
    if (!receipt) continue;
    if (!/^[a-f0-9-]{36}$/i.test(receipt.token) || receipt.fingerprint !== undefined && !/^[a-f0-9]{64}$/.test(receipt.fingerprint))
      throw new Error("Invalid prepared artifact receipt");
    try {
      if (!filesystem.statSync(mount.source).isDirectory() || receipt.fingerprint !== undefined
        && filesystem.readFileSync(mount.source + "/.pinory-package-ready", "utf8") !== receipt.fingerprint) return receipt.token;
    } catch { return receipt.token; }
  }
}

export const containerTaskSupervisor = String.raw`
const fs = require('node:fs'), cp = require('node:child_process'), net = require('node:net');
const [id] = process.argv.slice(1);
if (!/^[a-f0-9-]{36}$/i.test(id)) process.exit(126);
const dir = '/tmp/pinory-tasks';
fs.mkdirSync(dir, { recursive: true });
const file = dir + '/' + id + '.json', cancel = dir + '/' + id + '.cancel', done = dir + '/' + id + '.done';
let child, ended = false, policy, header = Buffer.alloc(0), expected, frame;
let args = [], seccompFd, resolv, seccompFile, shmDir, sourceFds = [];
let queuedInput = [], inputEnded = false;
const supervisorMountTargetParents=${supervisorMountTargetParents.toString()};
const supervisorMountPlan=${supervisorMountPlan.toString()};
const unavailablePreparedArtifact=${unavailablePreparedArtifact.toString()};
const withFilesystemLock=${withFilesystemLock.toString()};
const validRuntimeInstallerCacheMount=${validRuntimeInstallerCacheMount.toString()};
const prepareSupervisorInstallerCaches=${prepareSupervisorInstallerCaches.toString()};
const supervisorProcessStart=${supervisorProcessStart.toString()};

function closeSourceDescriptors() {
  for (const fd of [seccompFd, ...sourceFds]) {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
  seccompFd = undefined;
  sourceFds = [];
}

function finish(code) {
  if (ended) return;
  ended = true;
  if (child?.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  try { fs.writeFileSync(done, ''); } catch {}
  for (const path of [file, cancel, resolv, seccompFile]) {
    if (path) try { fs.unlinkSync(path); } catch {}
  }
  closeSourceDescriptors();
  if (shmDir) try { fs.rmSync(shmDir, { recursive: true, force: true }); } catch {}
  process.exit(code);
}
process.on('SIGTERM', () => finish(143));
process.on('SIGINT', () => finish(130));

const safe = path => typeof path === 'string' && path.startsWith('/') && !path.includes('\0')
  && !path.split('/').some(part => part === '..' || part === '.');
const validEnv = env => env && typeof env === 'object' && !Array.isArray(env)
  && Object.entries(env).every(([key, value]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)
    && typeof value === 'string' && !value.includes('\0'));

function acceptPolicy() {
  try {
    policy = JSON.parse(frame.toString('utf8'));
    if (!policy || policy.version !== 1 || typeof policy.executable !== 'string'
      || !Array.isArray(policy.arguments) || !Array.isArray(policy.mounts)
      || !Array.isArray(policy.hiddenPaths) || !validEnv(policy.env)
      || typeof policy.seccompProgram !== 'string'
      || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(policy.seccompProgram)
      || !safe(policy.cwd) || !policy.mounts.every(mount => mount && safe(mount.target)
        && safe(mount.source) && (mount.access === 'read' || mount.access === 'write')
        && validRuntimeInstallerCacheMount(mount) && (!mount.installerCache || mount.source === mount.target))
      || !policy.hiddenPaths.every(safe) || !['allow', 'deny'].includes(policy.network)
      || !Array.isArray(policy.dnsServers) || !policy.dnsServers.every(net.isIP)) throw Error();
  } catch {
    process.stderr.write('Invalid Supervisor policy\n');
    process.exit(126);
  }
}

async function configure() {
  await prepareSupervisorInstallerCaches(policy.mounts, fs,
    (target, action) => withFilesystemLock(target, action, fs, target.slice(0, target.lastIndexOf('/'))));
  const unavailable = unavailablePreparedArtifact(policy.mounts, fs);
  if (unavailable) throw new Error('PINORY_ARTIFACT_UNAVAILABLE:' + unavailable);
  for (const mount of policy.mounts) {
    if (mount.source.startsWith('/pinory/extension-data/') && !fs.existsSync(mount.source))
      fs.mkdirSync(mount.source, { recursive: true, mode: 0o700 });
  }
  seccompFile = dir + '/' + id + '.seccomp';
  fs.writeFileSync(seccompFile, Buffer.from(policy.seccompProgram, 'base64'), { mode: 0o600 });
  seccompFd = fs.openSync(seccompFile, 'r');
  const rootSupervisor = process.getuid?.() === 0;
  args = ['--die-with-parent', '--new-session',
    ...(rootSupervisor
      ? ['--unshare-pid', '--unshare-ipc', '--unshare-uts', ...(policy.network === 'deny' ? ['--unshare-net'] : [])]
      : ['--unshare-all']),
    '--cap-drop', 'ALL', ...(rootSupervisor ? ['--cap-add', 'CAP_SETPCAP'] : []),
    '--seccomp', '3', '--ro-bind', '/', '/', '--proc', '/proc', '--dev', '/dev'];

  const shmRoot = '/dev/shm/pinory-tasks';
  fs.mkdirSync(shmRoot, { recursive: true, mode: 0o1777 });
  fs.chmodSync(shmRoot, 0o1777);
  shmDir = shmRoot + '/' + id;
  fs.mkdirSync(shmDir, { mode: 0o700 });
  fs.chmodSync(shmDir, 0o700);
  args.push('--bind', shmDir, '/dev/shm');

  if (policy.network === 'allow' && policy.dnsServers.length) {
    resolv = dir + '/' + id + '.resolv';
    fs.writeFileSync(resolv, policy.dnsServers.map(server => 'nameserver ' + server).join('\n') + '\n', { mode: 0o600 });
    args.push('--ro-bind', resolv, '/etc/resolv.conf');
  }
  if (!rootSupervisor && policy.network === 'allow') args.push('--share-net');
  args.push('--tmpfs', '/tmp');
  const plan = supervisorMountPlan(policy.mounts, policy.hiddenPaths, fs);
  if (policy.nativeSourceOwner !== undefined) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(policy.nativeSourceOwner)) throw Error('Invalid native source owner');
    const ownerPath = '/tmp/pinory-native-owners/' + policy.nativeSourceOwner;
    fs.mkdirSync(ownerPath, { mode: 0o755 });
    // The management parent is a shared mount. Its concrete children carry
    // their own access flags. /tmp is masked and bwrap consumes the descriptor.
    plan.arguments.push('--ro-bind-fd', String(4 + plan.sourcePaths.length), '/pinory/shared');
    plan.sourcePaths.push(ownerPath);
  }
  for (const source of plan.sourcePaths) sourceFds.push(fs.openSync(source, 'r'));
  args.push(...plan.arguments);
  args.push('--chdir', policy.cwd);

  let executable = policy.executable, arguments_ = policy.arguments;
  if (Number.isSafeInteger(policy.maxProcesses) && policy.maxProcesses > 0) {
    executable = '/bin/bash';
    arguments_ = ['-c', 'ulimit -u ' + Math.max(1, Math.floor(policy.maxProcesses)) + '; exec "$@"',
      'pinory-task', policy.executable, ...policy.arguments];
  }
  args.push('--');
  if (rootSupervisor) args.push('/usr/bin/setpriv', '--bounding-set=-all', '--inh-caps=-all', '--ambient-caps=-all', '--');
  args.push(executable, ...arguments_);
}

async function launch(initial) {
  if (initial.length) queuedInput.push(initial);
  try {
    const supervisorStart = supervisorProcessStart('self', fs);
    // Publish before any App code can acquire a resource in its namespace.
    fs.writeFileSync(file, JSON.stringify({ supervisor: process.pid, supervisorStart }));
    await configure();
    child = cp.spawn('/usr/bin/bwrap', args, { detached: true,
      stdio: ['pipe', 'inherit', 'inherit', seccompFd, ...sourceFds],
      env: { ...policy.env, PINORY_EXECUTION_NAMESPACE: require('node:os').hostname().slice(0, 12) + '-' + id } });
    closeSourceDescriptors();
    // A PID is only meaningful in its namespace and may be reused. The task
    // identity identifies this execution; start ticks verify its supervisor.
    const childStart = child.pid && supervisorProcessStart(child.pid, fs);
    fs.writeFileSync(file, JSON.stringify({ ...(childStart ? { pid: child.pid, childStart } : {}), supervisor: process.pid, supervisorStart }));
    if (fs.existsSync(cancel)) return finish(143);
    child.once('error', error => { process.stderr.write(error.message + '\n'); finish(127); });
    child.once('exit', (code, signal) => finish(code ?? (signal ? 128 : 1)));
    for (const chunk of queuedInput) child.stdin.write(chunk);
    queuedInput = [];
    if (inputEnded) child.stdin.end();
  } catch (error) {
    process.stderr.write(String(error && error.message || error) + '\n');
    finish(127);
  }
}

process.stdin.on('data', chunk => {
  try {
    if (policy) {
      if (child && !child.stdin.destroyed) child.stdin.write(chunk);
      else if (!child) queuedInput.push(chunk);
      return;
    }
    header = Buffer.concat([header, chunk]);
    if (expected === undefined) {
      const split = header.indexOf(10);
      if (split < 1) {
        if (header.length > 20) throw Error('Invalid Supervisor frame header');
        return;
      }
      const length = header.subarray(0, split).toString('ascii');
      if (!/^[0-9]{1,8}$/.test(length)) throw Error('Invalid Supervisor frame header');
      expected = Number(length);
      if (expected < 2 || expected > 16777216) throw Error('Invalid Supervisor frame size');
      header = header.subarray(split + 1);
    }
    if (header.length < expected) return;
    frame = header.subarray(0, expected);
    const rest = header.subarray(expected);
    header = Buffer.alloc(0);
    acceptPolicy();
    void launch(rest);
  } catch (error) {
    process.stderr.write(String(error && error.message || error) + '\n');
    finish(126);
  }
});
process.stdin.on('end', () => {
  inputEnded = true;
  if (!policy) {
    process.stderr.write('Incomplete Supervisor request frame\n');
    return finish(126);
  }
  if (child && !child.stdin.destroyed) child.stdin.end();
});
process.stdin.resume();
`;

export const containerTaskCleanup = [
  `const supervisorProcessStart=${supervisorProcessStart.toString()};`,
  // An unused owner has no mounts or root-owned children. Remove its empty
  // directory in this existing task cleanup, avoiding another Docker/Node start.
  "const nativeOwner=process.argv[2]==='empty-native-owner'?process.argv[1]:undefined;if(nativeOwner){if(!/^[a-f0-9-]{36}$/.test(nativeOwner))throw Error('Invalid native owner');process.on('exit',()=>{try{require('node:fs').rmdirSync('/tmp/pinory-native-owners/'+nativeOwner)}catch(e){if(e.code!=='ENOENT')throw e}})}",
  "const fs=require('node:fs'),id=process.argv[1],dir='/tmp/pinory-tasks',shm='/dev/shm/pinory-tasks/'+id;fs.mkdirSync(dir,{recursive:true});const file=dir+'/'+id+'.json',cancel=dir+'/'+id+'.cancel',done=dir+'/'+id+'.done';if(fs.existsSync(done)){for(const f of [file,cancel,done])try{fs.unlinkSync(f)}catch(e){if(e.code!=='ENOENT')throw e}try{fs.rmSync(shm,{recursive:true,force:true})}catch{}process.exit(0)}fs.writeFileSync(cancel,'');",
  "let p;try{p=JSON.parse(fs.readFileSync(file,'utf8'))}catch(e){if(e.code==='ENOENT')process.exit(0);throw e}",
  "if(!Number.isInteger(p.supervisor)||p.supervisor<2||!/^\\d+$/.test(p.supervisorStart)||(p.pid!==undefined&&(!Number.isInteger(p.pid)||p.pid<2||!/^\\d+$/.test(p.childStart))))throw Error('Invalid task process');const matches=(pid,start)=>pid&&supervisorProcessStart(pid,fs)===start;const signal=(pid,start,kind,group=false)=>{if(matches(pid,start))try{process.kill(group?-pid:pid,kind)}catch(e){if(e.code!=='ESRCH')throw e}};signal(p.supervisor,p.supervisorStart,'SIGTERM');",
  "const wait=new Int32Array(new SharedArrayBuffer(4)),deadline=Date.now()+2000;while(!fs.existsSync(done)&&Date.now()<deadline&&(matches(p.supervisor,p.supervisorStart)||matches(p.pid,p.childStart)))Atomics.wait(wait,0,0,20);if(!fs.existsSync(done)){signal(p.pid,p.childStart,'SIGKILL',true);signal(p.supervisor,p.supervisorStart,'SIGKILL')}",
  "for(const f of [file,cancel,done])try{fs.unlinkSync(f)}catch(e){if(e.code!=='ENOENT')throw e}try{fs.rmSync(shm,{recursive:true,force:true})}catch{}"
].join("");
