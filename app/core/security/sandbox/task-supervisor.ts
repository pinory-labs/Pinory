import { dependencyImages, imageRequest, releaseTaskViews } from "./dependency-images.ts";
import { withFilesystemLock } from "../../../../resources/extension-runtime/runtime-lock.mjs";
import { prepareSupervisorInstallerCaches, validRuntimeInstallerCacheMount } from "./supervisor-installer-cache.ts";
import { botDiskKey, botRetainedFilesTarget, validBotRetainedKeys, botRetainedTreeNames, botRetainedTrees,
  botWorkspaceStagingTarget } from "../../bots/storage-paths.ts";
import { overlayCheckpointInput, overlayWorkChanges, workspaceCheckpointMethod } from "./overlay-work-changes.ts";
import type { BotDependencyStore } from "./task-workspace.ts";

export const supervisorControlRoot = "/tmp/pinory-tasks";
export const supervisorSharedMemoryRoot = "/dev/shm/pinory-tasks";

function removeOverlayMountpoints(filesystem: typeof import("node:fs"), directory: string, trees: readonly string[]) {
  for (const name of trees) try { filesystem.rmdirSync(directory + "/" + name); } catch {}
  try { filesystem.rmdirSync(directory); } catch {}
}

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
  // Nearest ancestors are on the path itself; no need to compare a mount
  // with every sibling in a large extension package.
  type Mount = (typeof mounts)[number];
  const nearest = (table: ReadonlyMap<string, Mount>, target: string, includeSelf: boolean) => {
    for (let path = includeSelf ? target : target.slice(0, target.lastIndexOf("/")); path;
      path = path.slice(0, path.lastIndexOf("/"))) {
      const match = table.get(path);
      if (match) return match;
      if (path === "/") break;
    }
  };
  const originalMounts = new Map(mounts.map(mount => [mount.target, mount]));
  const protectedMounts = new Map(originalMounts);
  for (const protectedPath of new Set([...hiddenPaths, ...mounts.map(mount => mount.target)])) {
    const boundary = nearest(originalMounts, protectedPath, false);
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
    const boundary = nearest(protectedMounts, target, true);
    const source = boundary ? boundary.source + target.slice(boundary.target.length) : target;
    // Native Linux projects need no temporary image view. An absent
    // private root exposes nothing; creating it would write into the sealed
    // container root. Resolve through the selected mount, not the outer view.
    const exists = filesystem.existsSync(source);
    if (!exists && !mounts.some(mount => mount.target.startsWith(target + "/"))) continue;
    const stat = exists ? filesystem.lstatSync(source) : undefined;
    if (stat?.isSymbolicLink()) throw new Error("Invalid protected mount target: " + target);
    masks.set(target, stat && !stat.isDirectory() ? "file" : "directory");
  }
  const paths = [...masks.keys()];
  const dynamicRoots = ["/pinory/packages", "/pinory/data"];
  const maskedRoots = ["/tmp", ...dynamicRoots, ...paths];
  const descriptorMounts = mounts.filter(mount => {
    if (maskedRoots.some(root => mount.source === root || mount.source.startsWith(root + "/"))) return true;
    // A task can replace /workspace while sourcing an approved subdirectory
    // from the original project mounted there. Open it before the replacement.
    const sourceView = nearest(protectedMounts, mount.source, true);
    return Boolean(sourceView && sourceView !== mount && sourceView.source !== sourceView.target);
  });
  const sourcePaths = descriptorMounts.map(mount => mount.source);
  const descriptors = new Map(descriptorMounts.map((mount, index) => [mount, 4 + index]));
  const parents = new Map<string, string[]>();
  const created = new Set<string>();
  const addDirectory = (path: string) => {
    if (created.has(path)) return;
    created.add(path);
    args.push("--dir", path);
  };
  const bind = (m: typeof mounts[number], directory = filesystem.statSync(m.source).isDirectory()) => {
    // Mounts and masks are applied parent first. Siblings can reuse the
    // same synthetic parents, while each source still gets its own bind.
    const parent = m.target.slice(0, m.target.lastIndexOf("/"));
    let needed = parents.get(parent);
    if (!needed) {
      needed = supervisorMountTargetParents(m.target, maskedRoots, filesystem.existsSync);
      parents.set(parent, needed);
    }
    for (const p of needed) addDirectory(p);
    if (directory) addDirectory(m.target);
    const descriptor = descriptors.get(m);
    if (descriptor === undefined) {
      args.push(m.access === "write" ? "--bind" : "--ro-bind", m.source, m.target);
    } else {
      // bwrap consumes each bind-fd. Two authorized aliases of the same source
      // need independent descriptors, each closed before the task starts.
      args.push(m.access === "write" ? "--bind-fd" : "--ro-bind-fd", String(descriptor), m.target);
    }
  };
  const hide = (p: string) => {
    if (masks.get(p) === "file") args.push("--ro-bind", "/dev/null", p);
    else {
      if (!filesystem.existsSync(p)) addDirectory(p);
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

/** Inspect one bounded receipt; do not load, traverse, or run extension code. */
export function resolveBotNodeDependency(mount: { source: string; botNodeDependency: import("./task-workspace.ts").BotNodeDependency },
  fs: Pick<typeof import("node:fs"), "realpathSync" | "lstatSync" | "readFileSync" | "statSync">): string | undefined {
  const { locks, runtime, version, updating } = mount.botNodeDependency;
  const match = /^(.*)\/linux-[a-z0-9]+\/node\/package\/node_modules$/.exec(mount.source);
  if (!match || updating) return;
  const ready = (source: string, legacy: boolean, expected?: string) => {
    if (!fs.lstatSync(source, { throwIfNoEntry: false })?.isDirectory() || fs.realpathSync(source) !== source) return;
    const receipt = source.slice(0, -"/package/node_modules".length) + "/.ready";
    const stat = fs.lstatSync(receipt, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 4096) return;
    const record = JSON.parse(fs.readFileSync(receipt, "utf8"));
    if ((!legacy && record.schema !== 1) || (expected && record.lockHash !== expected) ||
      record.runtime?.executable !== runtime || record.runtime.version !== version) return;
    return locks.find(lock => lock.hash === record.lockHash)?.name;
  };
  try {
    if (!fs.statSync(runtime).isFile()) return;
    const directory = mount.source.slice(0, -"/package/node_modules".length);
    if (fs.lstatSync(directory, { throwIfNoEntry: false })) return ready(mount.source, false);
    for (const { hash } of locks) {
      if (!/^[a-f0-9]{24}$/.test(hash)) continue;
      const previous = `${match[1]}/node/${hash}/package/node_modules`;
      const lock = ready(previous, true, hash);
      if (lock) {
        mount.source = previous;
        return lock;
      }
    }
  } catch { /* A broken artifact is never exported. */ }
}

/** Build a filtered view of installer outputs, not the extension's data
 * directory or an entire dependencies tree. Keep the source execution paths
 * for virtual-environment shebangs and runtime symlinks. */
export function botPreparedRuntimeMounts(mount: { source: string; target: string; botDependencyStore: BotDependencyStore },
  fs: Pick<typeof import("node:fs"), "realpathSync" | "lstatSync" | "readFileSync" | "opendirSync" | "statSync">) {
  const { source, target, botDependencyStore: { platform, pythonUpdating } } = mount;
  const mounts: Array<{ source: string; target: string; access: "read" }> = [];
  const directory = (path: string) => {
    const stat = fs.lstatSync(path, { throwIfNoEntry: false });
    return stat?.isDirectory() && fs.realpathSync(path) === path;
  };
  const add = (path: string) => mounts.push({ source: path, target: target + path.slice(source.length), access: "read" });
  const readReceipt = (path: string) => {
    const stat = fs.lstatSync(path, { throwIfNoEntry: false });
    return stat?.isFile() && stat.size <= 8192 ? JSON.parse(fs.readFileSync(path, "utf8")) : undefined;
  };
  try {
    if (!/^linux-[a-z0-9]+$/.test(platform) || !directory(source)) return mounts;
    const root = `${source}/${platform}`;
    const hasPlatform = directory(root);
    if (!pythonUpdating && (hasPlatform || !fs.lstatSync(root, { throwIfNoEntry: false }))) {
      try {
        const python = root + "/python";
        const venv = python + "/venv";
        if (fs.lstatSync(python, { throwIfNoEntry: false })) {
          const ready = directory(python) && readReceipt(python + "/.ready");
          if (ready?.schema === 1 && /^[a-f0-9]{24}$/.test(ready.lockHash) && directory(venv) &&
            fs.lstatSync(venv + "/pyvenv.cfg", { throwIfNoEntry: false })?.isFile()) {
            add(python + "/.ready");
            add(venv);
          }
        } else {
          const legacy = source + "/python";
          if (directory(legacy)) {
            // Only old installer outputs. Preserve the directory rather than
            // moving the venv: Python's scripts contain absolute shebangs.
            const entries = fs.opendirSync(legacy);
            try {
              for (let count = 0; count < 128 && mounts.length < 16; count++) {
                const entry = entries.readSync();
                if (!entry) break;
                if (!entry.isDirectory() || !/^[a-f0-9]{24}$/.test(entry.name)) continue;
                const candidate = `${legacy}/${entry.name}`;
                try {
                  const ready = directory(candidate) && readReceipt(candidate + "/.ready");
                  if (ready?.lockHash === entry.name && /^\/(?:pinory|workspace)\//.test(ready.runtime?.executable ?? "") &&
                    fs.lstatSync(candidate + "/pyvenv.cfg", { throwIfNoEntry: false })?.isFile() &&
                    fs.lstatSync(candidate + "/bin", { throwIfNoEntry: false })?.isDirectory()) add(candidate);
                } catch { /* Ignore incomplete artifacts. */ }
              }
            } finally { entries.closeSync(); }
          }
        }
      } catch { /* An incomplete environment does not block other capabilities. */ }
    }
    if (!hasPlatform) return mounts;
    const entries = fs.opendirSync(root);
    try {
      for (let count = 0; count < 128 && mounts.length < 32; count++) {
        const entry = entries.readSync();
        if (!entry) break;
        const identity = /^([a-z][a-z0-9-]{0,31})@(\d+(?:\.\d+){2,3}(?:\.[A-Za-z0-9-]+)*)$/.exec(entry.name);
        if (!entry.isDirectory() || !identity) continue;
        const candidate = `${root}/${entry.name}`;
        try {
          if (!directory(candidate)) continue;
          const manifest = readReceipt(candidate + "/.pinory-runtime.json");
          if (manifest?.language !== identity[1] || manifest.version !== identity[2] ||
            manifest.platform + "-" + manifest.arch !== platform ||
            typeof manifest.executable !== "string" || manifest.executable.startsWith("/") ||
            manifest.executable.split("/").some((part: string) => !part || part === "..")) continue;
          const executable = fs.realpathSync(`${candidate}/${manifest.executable}`);
          if (executable.startsWith(candidate + "/") && fs.statSync(executable).isFile()) add(candidate);
        } catch { /* Ignore unpublished or broken runtime installs. */ }
      }
    } finally { entries.closeSync(); }
  } catch { /* The dependency folder may not exist on the source Runner yet. */ }
  return mounts;
}

// The upper mount is private to this execution and bounded like the work tmpfs.
// The lower tree is already protected by the pool's read-only host mount.
function prepareOverlayMetadata(root: string, lower: string, manifest: string, user: string) {
  const fs = require("node:fs") as typeof import("node:fs");
  const [uid, gid = uid] = user.split(":").map(Number);
  for (const entry of [{ name: "", sha: null, executable: false }, ...JSON.parse(fs.readFileSync(manifest, "utf8"))]) {
    const suffix = entry.name ? "/" + entry.name : "";
    const source = fs.lstatSync(lower + suffix), target = root + suffix;
    if (entry.sha === null ? !source.isDirectory() : !source.isFile() || source.size !== entry.size) throw new Error("Invalid Bot workspace baseline");
    const mode = entry.sha === null || entry.executable ? 0o755 : 0o644;
    if (user && uid !== undefined && gid !== undefined && (uid !== source.uid || gid !== source.gid))
      fs.chownSync(target, uid, gid);
    if ((source.mode & 0o777) !== mode) fs.chmodSync(target, mode);
  }
}

const retainedOverlayLauncher = [
  'base="$1"; at="$2"; taskUser="$3"; node="$4"; metadata="$5"; count="$6"; shift 6',
  'overlays=()',
  'for (( i=0; i<count; i++ )); do',
  '  name="$1"; lower="$2"; size="$3"; target="$4"; manifest="$5"; overlayEnv="$6"; shift 6',
  '  tree="$base/$name"',
  '  if mount -t tmpfs -o "size=$size,nodev,nosuid" tmpfs "$tree" 2>/dev/null &&',
  '     mkdir "$tree/upper" "$tree/state" "$tree/merged" &&',
  '     mount -t overlay -o "nodev,nosuid,redirect_dir=on,metacopy=on,lowerdir=$lower,upperdir=$tree/upper,workdir=$tree/state" overlay "$tree/merged" 2>/dev/null &&',
  '     "$node" -e "$metadata" "$tree/merged" "$lower" "$manifest" "$taskUser" >/dev/null 2>&1; then',
  '    exec {overlayFd}<"$tree/merged"',
  '    touch "$tree/active"',
  '    overlays+=(--bind-fd "$overlayFd" "$target" --setenv "$overlayEnv" 1)',
  '  fi',
  'done',
  // Keep the private mount namespace reachable by a trusted checkpoint probe.
  'args=("$@")',
  '/usr/bin/bwrap "${args[@]:0:at}" "${overlays[@]}" "${args[@]:at}"',
  'exit $?',
].join('\n');

export const containerTaskSupervisor = String.raw`
const fs = require('node:fs'), cp = require('node:child_process'), net = require('node:net');
const [id, checkpointPython] = process.argv.slice(1);
if (!/^[a-f0-9-]{36}$/i.test(id)) process.exit(126);
const dir = ${JSON.stringify(supervisorControlRoot)};
const file = dir + '/' + id + '.json', cancel = dir + '/' + id + '.cancel', done = dir + '/' + id + '.done';
let images, activation, child, childInput, ended = false, policy, header = Buffer.alloc(0), expected, frame;
let args = [], seccompFd, resolv, seccompFile, shmDir, sourceFds = [];
let launcher = '/usr/bin/bwrap', overlayDir;
let queuedInput = [], inputEnded = false;
const supervisorMountTargetParents=${supervisorMountTargetParents.toString()};
const supervisorMountPlan=${supervisorMountPlan.toString()};
const imageRequest=${imageRequest.toString()};
const releaseTaskViews=${releaseTaskViews.toString()};
const dependencyImages=${dependencyImages.toString()};
const unavailablePreparedArtifact=${unavailablePreparedArtifact.toString()};
const resolveBotNodeDependency=${resolveBotNodeDependency.toString()};
const botPreparedRuntimeMounts=${botPreparedRuntimeMounts.toString()};
const withFilesystemLock=${withFilesystemLock.toString()};
const validRuntimeInstallerCacheMount=${validRuntimeInstallerCacheMount.toString()};
const prepareSupervisorInstallerCaches=${prepareSupervisorInstallerCaches.toString()};
const supervisorProcessStart=${supervisorProcessStart.toString()};
const retainedOverlayLauncher=${JSON.stringify(retainedOverlayLauncher)};
const prepareOverlayMetadata=${JSON.stringify(`(${prepareOverlayMetadata.toString()})(...process.argv.slice(1));`)};
const retainedFilesRoot=${JSON.stringify(botRetainedFilesTarget)};
const retainedKey=${botDiskKey.toString()};
const retainedNames=${JSON.stringify(botRetainedTreeNames)};
const retainedTrees=${JSON.stringify(botRetainedTrees)};
const removeOverlayMountpoints=${removeOverlayMountpoints.toString()};
const validBotRetainedKeys=${validBotRetainedKeys.toString()};
const overlayCheckpointInput=${overlayCheckpointInput.toString()};
const overlayWorkChanges=${JSON.stringify(overlayWorkChanges)};
const workspaceCheckpointMethod=${JSON.stringify(workspaceCheckpointMethod)};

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
  try { if ((code === 0 || code === 75) && !fs.existsSync(cancel)) images?.commit(); }
  catch (error) { process.stderr.write(String(error.message) + '\n'); code = 127; }
  try { releaseTaskViews(fs, cp, id, file + '.images', imageRequest); }
  catch (error) { process.stderr.write(String(error.message) + '\n'); process.exit(127); }
  try { fs.writeFileSync(done, ''); } catch {}
  for (const path of [file, cancel, resolv, seccompFile]) {
    if (path) try { fs.unlinkSync(path); } catch {}
  }
  closeSourceDescriptors();
  if (shmDir) try { fs.rmSync(shmDir, { recursive: true, force: true }); } catch {}
  if (overlayDir) removeOverlayMountpoints(fs, overlayDir, retainedNames);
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
      || !Array.isArray(policy.dnsServers) || !policy.dnsServers.every(net.isIP)
      || policy.retainedKeys !== undefined && (!validBotRetainedKeys(policy.retainedKeys, retainedNames, retainedKey) ||
          policy.network !== 'deny' || !policy.hiddenPaths.includes(retainedFilesRoot) || !Array.isArray(policy.temporaryDirectories) ||
          Object.keys(policy.retainedKeys).some(name => !policy.temporaryDirectories.some(item =>
            item.path === retainedTrees[name].target && item.bytes === retainedTrees[name].bytes)))
      || policy.taskUser !== undefined && (!/^\d+(?::\d+)?$/.test(policy.taskUser) ||
          policy.network !== 'deny' || !policy.temporaryDirectories)) throw Error();
  } catch {
    process.stderr.write('Invalid Supervisor policy\n');
    process.exit(126);
  }
}

// Only placeholders enter the namespace at startup. Each host-approved grant
// publishes validated, read-only artifacts through this task's shared parent.
function prepareBotViews() {
  const stores = new Map(), nodes = new Map();
  const view = '/tmp/pinory-bot-views/' + id;
  const runtime = view + '/runtime';
  policy.mounts = policy.mounts.filter(mount => {
    if (mount.botDependencyStore) {
      stores.set(mount.botDependencyStore.packageRoot, mount);
      return false;
    }
    if (mount.botNodeDependency) {
      nodes.set(mount.target.slice(0, -'/node_modules'.length), mount);
      return false;
    }
    return true;
  });
  if (!stores.size) return;
  fs.mkdirSync(view, { mode: 0o700 });
  fs.mkdirSync(runtime);
  const targets = new Map();
  for (const [root, node] of nodes) {
    if (!stores.has(root)) throw Error('Invalid Bot dependency');
    const source = view + '/node-' + targets.size;
    fs.mkdirSync(source);
    targets.set(root, source);
    policy.mounts.push({ source, target: node.target, access: 'read' });
  }
  const publish = (source, target) => {
    const fd = fs.openSync(source, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if ((!stat.isDirectory() && !stat.isFile()) || fs.readlinkSync('/proc/self/fd/' + fd) !== source)
        throw Error('Invalid Bot dependency source');
      if (stat.isDirectory()) fs.mkdirSync(target, { recursive: true });
      else {
        fs.mkdirSync(target.slice(0, target.lastIndexOf('/')), { recursive: true });
        fs.closeSync(fs.openSync(target, 'wx'));
      }
      // Source is either a read-only project bind or a read-only SquashFS mount.
      cp.execFileSync('/bin/mount', ['--no-canonicalize', '--bind', '/proc/self/fd/3', target],
        { stdio: ['ignore', 'ignore', 'pipe', fd] });
    } finally { fs.closeSync(fd); }
  };
  return { task: policy.requestId, runtime, load({ root, nodeUpdating, pythonUpdating }) {
    const store = stores.get(root), node = nodes.get(root);
    if (!store) throw Error('Unapproved Bot dependency');
    stores.delete(root);
    store.botDependencyStore.pythonUpdating = pythonUpdating;
    if (node) node.botNodeDependency.updating = nodeUpdating;
    images.prepare(node ? [store, node] : [store]);
    const selected = botPreparedRuntimeMounts(store, fs);
    for (const mount of selected) {
      publish(mount.source, runtime + mount.target.slice('/pinory/dependencies'.length));
    }
    const lockFile = node && resolveBotNodeDependency(node, fs);
    if (lockFile) publish(node.source, targets.get(root));
    return { runtime: selected.length ? store.target : undefined,
      node: lockFile ? { executable: node.botNodeDependency.runtime, lockFile } : undefined,
      missingNode: !!node && !lockFile };
  } };
}

async function configure() {
  images = dependencyImages(fs, cp, id, policy.mounts, !!policy.temporaryDirectories, file + '.images', imageRequest);
  if (policy.temporaryDirectories) activation = prepareBotViews();
  else images.prepare();
  await prepareSupervisorInstallerCaches(policy.mounts, fs,
    (target, action) => withFilesystemLock(target, action, fs, target.slice(0, target.lastIndexOf('/'))));
  const unavailable = unavailablePreparedArtifact(policy.mounts, fs);
  if (unavailable) throw new Error('PINORY_ARTIFACT_UNAVAILABLE:' + unavailable);
  seccompFile = dir + '/' + id + '.seccomp';
  fs.writeFileSync(seccompFile, Buffer.from(policy.seccompProgram, 'base64'), { mode: 0o600 });
  seccompFd = fs.openSync(seccompFile, 'r');
  const rootSupervisor = process.getuid?.() === 0;
  const taskUser = policy.taskUser?.split(':');
  if (taskUser && !rootSupervisor) throw Error('Invalid task identity');
  args = ['--die-with-parent', '--new-session',
    ...(rootSupervisor
      ? ['--unshare-pid', '--unshare-ipc', '--unshare-uts', ...(policy.network === 'deny' ? ['--unshare-net'] : [])]
      : ['--unshare-all']),
    '--cap-drop', 'ALL', ...(rootSupervisor ? ['--cap-add', 'CAP_SETPCAP'] : []),
    ...(taskUser ? ['--cap-add', 'CAP_SETUID', '--cap-add', 'CAP_SETGID'] : []),
    '--seccomp', '3', '--ro-bind', '/', '/', '--proc', '/proc', '--dev', '/dev'];

  shmDir = ${JSON.stringify(supervisorSharedMemoryRoot)} + '/' + id;
  fs.mkdirSync(shmDir, { mode: 0o700 });
  fs.chmodSync(shmDir, 0o700);
  if (taskUser) fs.chownSync(shmDir, Number(taskUser[0]), Number(taskUser[1] ?? taskUser[0]));
  args.push('--bind', shmDir, '/dev/shm');

  if (policy.network === 'allow' && policy.dnsServers.length) {
    resolv = dir + '/' + id + '.resolv';
    fs.writeFileSync(resolv, policy.dnsServers.map(server => 'nameserver ' + server).join('\n') + '\n', { mode: 0o600 });
    args.push('--ro-bind', resolv, '/etc/resolv.conf');
  }
  if (!rootSupervisor && policy.network === 'allow') args.push('--share-net');
  if (!policy.temporaryDirectories) args.push('--tmpfs', '/tmp');
  const retained = Object.entries(policy.retainedKeys ?? {}).map(([name, key]) => {
    const tree = retainedTrees[name], lower = retainedFilesRoot + '/' + key;
    if (fs.realpathSync(lower) !== lower || !fs.lstatSync(lower).isDirectory()) throw Error('Invalid retained workspace');
    return { name, lower, ...tree };
  });
  const baseline = retained.length && policy.mounts.find(item => item.target === '/workspace' && item.access === 'read')?.source;
  if (retained.length && (typeof policy.requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(policy.requestId) ||
      baseline !== ${JSON.stringify(botWorkspaceStagingTarget + "/")} + policy.requestId))
    throw Error('Invalid retained workspace staging');
  const plan = supervisorMountPlan([...policy.mounts, ...retained.map(tree => ({ source: tree.lower,
    target: tree.baseline + '/tree', access: 'read' }))], policy.hiddenPaths, fs);
  // Bind the per-identity parent, so a backend installed after Worker startup
  // appears in this namespace when the shared mount is published.
  if (activation || images.liveParent()) {
    plan.arguments.push('--ro-bind-fd', String(4 + plan.sourcePaths.length), '/pinory/dependencies');
    plan.sourcePaths.push(activation?.runtime ?? images.liveParent());
  }
  if (policy.nativeSourceOwner !== undefined) {
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(policy.nativeSourceOwner)) throw Error('Invalid native source owner');
    const ownerPath = '/tmp/pinory-native-owners/' + policy.nativeSourceOwner;
    fs.mkdirSync(ownerPath, { mode: 0o755 });
    // The management parent is a shared mount. Its concrete children carry
    // their own access flags. /tmp is masked and bwrap consumes the descriptor.
    plan.arguments.push('--ro-bind-fd', String(4 + plan.sourcePaths.length), '/pinory/shared');
    plan.sourcePaths.push(ownerPath);
  }
  for (const source of plan.sourcePaths) {
    const detached = policy.temporaryDirectories !== undefined;
    const fd = fs.openSync(source, detached
      ? fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK : 'r');
    sourceFds.push(fd);
    if (detached) {
      // Verify the opened object, including its ancestors, before passing its
      // descriptor to bubblewrap. The host-side plan can be older than the
      // filesystem view on which the Supervisor actually opens the mount.
      const stat = fs.fstatSync(fd);
      if ((!stat.isFile() && !stat.isDirectory()) || fs.readlinkSync('/proc/self/fd/' + fd) !== source)
        throw Error('Detached workspace mount source changed');
    }
  }
  args.push(...plan.arguments);
  // These mounts must follow the read-only workspace bind. No untrusted
  // writes reach the staging mount or survive namespace teardown.
  for (const { path, bytes } of policy.temporaryDirectories ?? []) {
    if (taskUser) args.push('--perms', '1777');
    args.push('--size', String(bytes), '--tmpfs', path);
  }
  const overlayAt = args.length;
  args.push('--chdir', policy.cwd);

  let executable = policy.executable, arguments_ = policy.arguments;
  if (Number.isSafeInteger(policy.maxProcesses) && policy.maxProcesses > 0) {
    executable = '/bin/bash';
    arguments_ = ['-c', 'ulimit -u ' + Math.max(1, Math.floor(policy.maxProcesses)) + '; exec "$@"',
      'pinory-task', policy.executable, ...policy.arguments];
  }
  args.push('--');
  if (rootSupervisor) args.push('/usr/bin/setpriv',
    ...(taskUser ? ['--reuid=' + taskUser[0], '--regid=' + (taskUser[1] ?? taskUser[0]), '--clear-groups'] : []),
    '--bounding-set=-all', '--inh-caps=-all', '--ambient-caps=-all', '--');
  args.push(executable, ...arguments_);
  if (rootSupervisor && retained.length && fs.existsSync('/usr/bin/unshare')) {
    overlayDir = dir + '/' + id + '.overlay';
    fs.mkdirSync(overlayDir, { mode: 0o700 });
    for (const tree of retained) fs.mkdirSync(overlayDir + '/' + tree.name, { mode: 0o700 });
    launcher = '/usr/bin/unshare';
    args = ['--mount', '--propagation', 'slave', '/bin/bash', '-c', retainedOverlayLauncher, 'pinory-bot-overlay',
      overlayDir, String(overlayAt), policy.taskUser ?? '', process.execPath, prepareOverlayMetadata, String(retained.length),
      ...retained.flatMap(tree => [tree.name, tree.lower, String(tree.bytes), tree.target,
        baseline + tree.baseline.slice('/workspace'.length) + '/index.json', tree.overlayEnv]), ...args];
  }
}

async function launch(initial) {
  if (initial.length) queuedInput.push(initial);
  try {
    const supervisorStart = supervisorProcessStart('self', fs);
    // Publish before any App code can acquire a resource in its namespace.
    fs.writeFileSync(file, JSON.stringify({ supervisor: process.pid, supervisorStart }));
    const start = process.hrtime.bigint();
    await configure();
    if (policy.traceStartup === true) process.stderr.write('[bot-startup] ' + JSON.stringify({
      phase: 'supervisor', at: Date.now(), configureMs: Number(process.hrtime.bigint() - start) / 1e6
    }) + '\n');
    child = cp.spawn(launcher, args, { detached: true,
      stdio: ['pipe', 'inherit', 'inherit', seccompFd, ...sourceFds],
      env: { ...policy.env, PINORY_EXECUTION_NAMESPACE: require('node:os').hostname().slice(0, 12) + '-' + id } });
    if (activation || overlayDir && checkpointPython) {
      childInput = overlayCheckpointInput(id, checkpointPython, overlayWorkChanges, workspaceCheckpointMethod, overlayDir && checkpointPython ? Object.keys(policy.retainedKeys) : [], activation);
      childInput.on('error', error => { process.stderr.write(error.message + '\n'); finish(127); });
      child.stdin.on('error', () => {});
      childInput.pipe(child.stdin);
    } else childInput = child.stdin;
    closeSourceDescriptors();
    // A PID is only meaningful in its namespace and may be reused. The task
    // identity identifies this execution; start ticks verify its supervisor.
    const childStart = child.pid && supervisorProcessStart(child.pid, fs);
    fs.writeFileSync(file, JSON.stringify({ ...(childStart ? { pid: child.pid, childStart } : {}), supervisor: process.pid, supervisorStart }));
    if (fs.existsSync(cancel)) return finish(143);
    child.once('error', error => { process.stderr.write(error.message + '\n'); finish(127); });
    child.once('exit', (code, signal) => finish(code ?? (signal ? 128 : 1)));
    for (const chunk of queuedInput) childInput.write(chunk);
    queuedInput = [];
    if (inputEnded) childInput.end();
  } catch (error) {
    process.stderr.write(String(error && error.message || error) + '\n');
    finish(127);
  }
}

process.stdin.on('data', chunk => {
  try {
    if (policy) {
      if (child && !child.stdin.destroyed) childInput.write(chunk);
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
  if (child && !child.stdin.destroyed) childInput.end();
});
process.stdin.resume();
`;

export const containerTaskCleanup = [
  `const imageRequest=${imageRequest.toString()},releaseTaskViews=${releaseTaskViews.toString()};`,
  `const supervisorProcessStart=${supervisorProcessStart.toString()};`,
  `const removeOverlayMountpoints=${removeOverlayMountpoints.toString()},retainedNames=${JSON.stringify(botRetainedTreeNames)};`,
  // An unused owner has no mounts or root-owned children. Remove its empty
  // directory in this existing task cleanup, avoiding another Docker/Node start.
  "const nativeOwner=process.argv[2]==='empty-native-owner'?process.argv[1]:undefined;if(nativeOwner){if(!/^[a-f0-9-]{36}$/.test(nativeOwner))throw Error('Invalid native owner');process.on('exit',()=>{try{require('node:fs').rmdirSync('/tmp/pinory-native-owners/'+nativeOwner)}catch(e){if(e.code!=='ENOENT')throw e}})}",
  `const dir=${JSON.stringify(supervisorControlRoot)},shmRoot=${JSON.stringify(supervisorSharedMemoryRoot)};`,
  "const fs=require('node:fs'),id=process.argv[1],shm=shmRoot+'/'+id;const file=dir+'/'+id+'.json',cancel=dir+'/'+id+'.cancel',done=dir+'/'+id+'.done',overlay=dir+'/'+id+'.overlay';if(fs.existsSync(done)){for(const f of [file,cancel,done])try{fs.unlinkSync(f)}catch(e){if(e.code!=='ENOENT')throw e}try{fs.rmSync(shm,{recursive:true,force:true})}catch{}removeOverlayMountpoints(fs,overlay,retainedNames);process.exit(0)}fs.writeFileSync(cancel,'');",
  "let p;try{p=JSON.parse(fs.readFileSync(file,'utf8'))}catch(e){if(e.code==='ENOENT')process.exit(0);throw e}",
  "if(!Number.isInteger(p.supervisor)||p.supervisor<2||!/^\\d+$/.test(p.supervisorStart)||(p.pid!==undefined&&(!Number.isInteger(p.pid)||p.pid<2||!/^\\d+$/.test(p.childStart))))throw Error('Invalid task process');const matches=(pid,start)=>pid&&supervisorProcessStart(pid,fs)===start;const signal=(pid,start,kind,group=false)=>{if(matches(pid,start))try{process.kill(group?-pid:pid,kind)}catch(e){if(e.code!=='ESRCH')throw e}};signal(p.supervisor,p.supervisorStart,'SIGTERM');",
  "const wait=new Int32Array(new SharedArrayBuffer(4)),deadline=Date.now()+2000;while(!fs.existsSync(done)&&Date.now()<deadline&&(matches(p.supervisor,p.supervisorStart)||matches(p.pid,p.childStart)))Atomics.wait(wait,0,0,20);if(!fs.existsSync(done)){signal(p.pid,p.childStart,'SIGKILL',true);signal(p.supervisor,p.supervisorStart,'SIGKILL');const end=Date.now()+1500;while(matches(p.supervisor,p.supervisorStart)){if(Date.now()>end)throw Error('Task supervisor still running');Atomics.wait(wait,0,0,10)}if(fs.existsSync(file+'.images')||fs.existsSync('/tmp/pinory-bot-views/'+id))releaseTaskViews(fs,require('node:child_process'),id,file+'.images',imageRequest)} ",
  "for(const f of [file,cancel,done])try{fs.unlinkSync(f)}catch(e){if(e.code!=='ENOENT')throw e}try{fs.rmSync(shm,{recursive:true,force:true})}catch{}removeOverlayMountpoints(fs,overlay,retainedNames);"
].join("");
