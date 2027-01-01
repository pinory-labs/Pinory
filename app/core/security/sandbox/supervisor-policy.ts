import { dependencyBuildRoot } from "./dependency-images.ts";
import type { PrincipalContext } from "../types.ts";
import type { SandboxMount, SandboxStartContext } from "./types.ts";
import { resolve, relative } from "node:path";
import { agentDir, hostStateDir } from "../../paths.ts";
import { canonicalPath, nativeCanonicalPath, pathInside } from "../resources.ts";
import { isHostPrivatePath } from "../host-private-files.ts";
import { packageMountTarget } from "./mount-identity.ts";
import { dependencyImageSourceRoot, extensionDependencyTargetRoot } from "./extension-data-storage.ts";
import { dependencyStorage } from "./dependency-storage.ts";
import { createSupervisorSeccompProgram } from "./supervisor-seccomp.ts";
import { managedStorageRoot } from "../../project-storage-location.ts";
import { isSameOrInsideDirectory } from "../../path-utils.ts";
import { validRuntimeInstallerCacheMount } from "./supervisor-installer-cache.ts";
import { botSourceImageRoot, botTemporaryDirectories, botWorkspaceStagingTarget } from './task-workspace.ts';
import { botDiskKey, botRetainedFilesTarget, validBotRetainedKeys } from '../../bots/storage-paths.ts';
import { botRetainedTreeNames, type BotRetainedTree } from '../../bots/workspace-contract.ts';

/** Versioned host-to-worker contract. The worker never receives host paths. */
export const SUPERVISOR_POLICY_VERSION = 1;

export type SupervisorPolicyMount = {
  source: string;
  target: string;
  access: "read" | "write";
  preparedArtifact?: SandboxMount["preparedArtifact"];
  installerCache?: SandboxMount["installerCache"];
  botNodeDependency?: SandboxMount["botNodeDependency"];
  botDependencyStore?: SandboxMount["botDependencyStore"];
};

export type SupervisorPolicy = {
  version: typeof SUPERVISOR_POLICY_VERSION;
  requestId: string;
  principal: Pick<PrincipalContext, "root" | "chain" | "sessionId" | "taskId">;
  cwd: string;
  executable: string;
  arguments: string[];
  shell: boolean;
  env: Record<string, string>;
  mounts: SupervisorPolicyMount[];
  hiddenPaths: string[];
  network: "allow" | "deny";
  dnsServers: string[];
  seccompProgram: string;
  maxProcesses?: number;
  temporaryDirectories?: typeof botTemporaryDirectories;
  retainedKeys?: Readonly<Partial<Record<BotRetainedTree, string>>>;
  taskUser?: string;
  traceStartup?: true;
  /** Host-generated execution owner; never accepted as an extension mount. */
  nativeSourceOwner?: string;
};

export type SupervisorPolicyOptions = {
  /** Translate a host mount into the path visible inside the project container. */
  mountSource?: (mount: SandboxMount) => string;
  dnsServers?: string[];
};

const extensionKinds = new Set(["app", "plugin", "skill"]);
const privateBotRoots = [botWorkspaceStagingTarget, botRetainedFilesTarget, botSourceImageRoot, "/pinory/bot-source-project"];

function isPrivateBotPath(path: string): boolean {
  const normalized = path.replace(/\/+/g, "/");
  return privateBotRoots.some(root => normalized === root || normalized.startsWith(root + "/"));
}

/**
 * Build the process policy after the host broker has made its decision.
 * The policy is deliberately made from container paths only; an extension
 * cannot submit or rewrite this object through the worker RPC.
 */
export function createSupervisorPolicy(context: SandboxStartContext, options: SupervisorPolicyOptions = {}): SupervisorPolicy {
  if (!context.projectDir || !context.projectTarget) throw new Error("Supervisor requires a project boundary");
  const projectRoot = nativeCanonicalPath(context.projectDir);
  const hostRoot = nativeCanonicalPath(agentDir);
  if (context.workspace?.kind !== "bot" && (canonicalPath(projectRoot) === canonicalPath(hostRoot) || pathInside(hostStateDir, projectRoot)))
    throw new Error("The host private state directory cannot be a workspace");
  if (!context.executable || context.executable.includes("\0")) throw new Error("Supervisor requires an executable");
  const projectTarget = context.projectTarget;
  const source = options.mountSource ?? ((mount: SandboxMount) => mount.source);
  const mounts = new Map<string, SupervisorPolicyMount>();
  // The broker's execution snapshot is authoritative for an extension task.
  // Some preparation paths intentionally use the runtime principal, so use
  // the allocated extension storage identity as the stable fallback instead
  // of relying on a caller supplied chain entry.
  const owner = [...(context.principal?.chain ?? [])].reverse().find(ref => extensionKinds.has(ref.kind))
    ?? (context.constraints.extensionStorage?.kind && context.constraints.extensionStorage.id
      ? { kind: context.constraints.extensionStorage.kind, id: context.constraints.extensionStorage.id } : undefined);
  const storageOwner = context.constraints.extensionStorage?.kind && context.constraints.extensionStorage.id
    ? { kind: context.constraints.extensionStorage.kind, id: context.constraints.extensionStorage.id } : owner;
  const ownPackageTarget = context.constraints.extensionStorage?.packagePath
    ? packageMountTarget(context.constraints.extensionStorage.packagePath) : undefined;
  const ownDataRoots = new Set(Object.values(context.constraints.extensionStorage?.data ?? {})
    .filter((path): path is string => typeof path === "string").map(path => resolve(path)));
  const dependency = storageOwner && dependencyStorage(context.projectDir, "container").extension(storageOwner.id, storageOwner.kind);
  if (context.workspace?.kind === 'bot') {
    if (projectTarget !== '/workspace' || context.constraints.network !== 'deny' || context.principal ||
        context.readOnlyMounts?.length !== context.workspace.sourceMounts.length || context.writableMounts?.length ||
        context.readOnlyMounts?.some(mount => !context.workspace!.sourceMounts.some(source =>
          source.target === mount.target && resolve(source.source) === resolve(mount.source))) ||
        context.persistentService || context.shell ||
        !/^[\da-f-]{36}$/i.test(context.workspace.taskId) || context.requestId !== context.workspace.taskId)
      throw new Error('Invalid detached Supervisor workspace');
    const sourceRoot = botWorkspaceStagingTarget + '/' + context.workspace.taskId;
    mounts.set(projectTarget, { source: sourceRoot, target: projectTarget, access: 'read' });
    // Dependency code supplied by the image, never the source project's node_modules.
    mounts.set('/workspace/node_modules', { source: '/pinory/node_modules', target: '/workspace/node_modules', access: 'read' });
  } else {
    mounts.set(projectTarget, { source: projectTarget, target: projectTarget, access: "write" });
  }
  for (const [entries, access] of [[context.readOnlyMounts ?? [], "read"], [context.writableMounts ?? [], "write"]] as const) {
    for (const mount of entries) {
      // Bot sources already pass the detached workspace allowlist, including
      // immutable program views stored in host state.
      if (!context.workspace && isHostPrivatePath(mount.source))
        throw new Error("Supervisor does not mount host-private state");
      if (isHostRootPath(mount.source) || isHostRootPath(mount.target))
        throw new Error("Supervisor does not accept host-root mounts; use the Core shared-file API");
      if (isSharedMountPath(mount.source) || isSharedMountPath(mount.target))
        throw new Error("Supervisor does not mount shared files; use the Core shared-file API");
      if (isPrivateBotPath(mount.target)) throw new Error("Supervisor rejected a private Bot storage mount");
      if (owner) {
        const ownPackage = ownPackageTarget && mount.target === ownPackageTarget;
        const ownData = (mount.target.startsWith("/pinory/data/") || mount.target.startsWith("/workspace/.pi/data/"))
          && [...ownDataRoots].some(root => isSameOrInsideDirectory(root, mount.source));
        const ownDependencyStorage = dependency && mount.target === dependency.mount.target && dependency.matches(mount.source);
        if ((mount.target === extensionDependencyTargetRoot || mount.target.startsWith(extensionDependencyTargetRoot + "/")) && !ownDependencyStorage)
          throw new Error("Supervisor rejected an extension dependency storage identity mismatch");
        const ownDependencyModules = Boolean(ownPackageTarget && mount.target === `${ownPackageTarget}/node_modules`
          && dependency?.owns(mount.source));
        if ((mount.source.startsWith(dependencyImageSourceRoot + "/") || isSameOrInsideDirectory(resolve(context.projectDir, ".pi", "dependencies"), mount.source))
          && !ownDependencyStorage && !ownDependencyModules && !(ownPackage && mount.preparedArtifact && dependency?.owns(mount.source)))
          throw new Error("Supervisor rejected an extension dependency mount outside the allocated view");
        const hiddenByExtension = hiddenForExtension(mount.target);
        if (hiddenByExtension && !ownPackage && !ownData && !ownDependencyModules && !ownDependencyStorage) continue;
        if (mount.target.startsWith("/pinory/packages/") && !ownPackage && !ownDependencyModules) continue;
        if (mount.target.startsWith("/pinory/data/") && !ownData && !ownDependencyStorage) continue;
      } else if ((!context.constraints.globalAccess || context.constraints.globalAccess === "deny")
        && (mount.target === "/pinory/global-agent" || mount.target.startsWith("/pinory/global-agent/"))) {
        // A caller without project-outside access must not smuggle the global
        // writable tree back in as an explicit task mount.
        continue;
      }
      if (mount.preparedArtifact && access !== "read") throw new Error("Prepared artifacts must be mounted read-only");
      const mountSource = source(mount);
      if (!context.workspace && isPrivateBotPath(mountSource)) throw new Error("Supervisor rejected a private Bot storage mount");
      const planned = { source: mountSource, target: mount.target, access,
        ...(mount.preparedArtifact ? { preparedArtifact: mount.preparedArtifact } : {}),
        ...(context.workspace && mount.botNodeDependency ? { botNodeDependency: mount.botNodeDependency } : {}),
        ...(context.workspace && mount.botDependencyStore ? { botDependencyStore: mount.botDependencyStore } : {}),
        ...(mount.installerCache ? { installerCache: mount.installerCache } : {}) };
      if (!validRuntimeInstallerCacheMount(planned) || planned.installerCache && planned.source !== planned.target)
        throw new Error("Supervisor rejected an invalid runtime installer cache mount");
      mounts.set(mount.target, planned);
    }
  }
  // The managed runtime is part of the fixed project image contract. It must
  // remain visible and read-only so the task can execute the selected Node or
  // Python binary; hiding it would make every isolated task fail at execve.
  // Host userdata stays hidden. Shared roots cannot enter task-supplied mounts;
  // the trusted system service supplies an execution-owned late native view.
  // These backing roots are for the trusted Supervisor, including when the
  // outer Docker happens to serve author tasks as well as Bot tasks.
  const hiddenPaths = ["/pinory/userdata", "/pinory/global-agent", ...privateBotRoots];
  hiddenPaths.push(`${projectTarget}/.pi/auth.json`);
  if (context.workspace?.kind === 'bot') hiddenPaths.push(
    '/pinory/global-skills', '/pinory/docs', '/pinory/resources',
    '/pinory/worker', '/pinory/sdk', '/pinory/extension-runtime', '/pinory/shared',
  );
  if (pathInside(projectRoot, hostRoot)) {
    const alias = relative(projectRoot, hostRoot).replaceAll("\\", "/");
    if (alias) hiddenPaths.push(`${projectTarget}/${alias}`);
  }
  if (isSameOrInsideDirectory(context.projectDir, managedStorageRoot)) {
    const alias = relative(context.projectDir, managedStorageRoot).replaceAll("\\", "/");
    if (alias) hiddenPaths.push(`${projectTarget}/${alias}`);
  }
  if (owner && context.constraints.projectConfig !== true) hiddenPaths.push(`${projectTarget.replace(/\/$/, "")}/.pi`);
  if (owner) hiddenPaths.push(
    "/pinory/global-agent", "/pinory/system", "/pinory/resources", "/pinory/docs",
    "/pinory/global-skills", "/pinory/data", "/pinory/packages",
  );
  else if (!context.constraints.globalAccess || context.constraints.globalAccess === "deny") hiddenPaths.push("/pinory/global-agent");
  hiddenPaths.push(dependencyBuildRoot, dependencyImageSourceRoot, extensionDependencyTargetRoot, `${projectTarget}/.pi/dependencies`);
  return {
    version: SUPERVISOR_POLICY_VERSION,
    requestId: context.requestId,
    principal: {
      root: context.principal?.root ?? { kind: "runtime", id: "pinory-runtime" },
      chain: context.principal?.chain ?? [], sessionId: context.principal?.sessionId,
      taskId: context.principal?.taskId
    },
    cwd: context.cwd ?? projectTarget,
    executable: context.executable,
    arguments: context.arguments ?? [], shell: context.shell === true,
    env: Object.fromEntries(Object.entries(context.env).filter(([, value]) => value !== undefined)) as Record<string, string>,
    mounts: [...mounts.values()], hiddenPaths: [...new Set(hiddenPaths)],
    network: context.constraints.network === "allow" ? "allow" : "deny",
    dnsServers: options.dnsServers ?? [],
    seccompProgram: createSupervisorSeccompProgram(process.arch).toString("base64"),
    maxProcesses: context.constraints.maxProcesses,
    ...(context.workspace?.kind === 'bot' ? { temporaryDirectories: botTemporaryDirectories,
      retainedKeys: context.workspace.retainedStorage?.keys } : {}),
  };
}

/** Frame the trusted policy ahead of the task's optional stdin payload. */
export function encodeSupervisorInput(policy: SupervisorPolicy, stdin?: string): string {
  const serialized = JSON.stringify(policy);
  return `${Buffer.byteLength(serialized, "utf8")}\n${serialized}${stdin ?? ""}`;
}

function hiddenForExtension(target: string): boolean {
  // These are the fixed project-pool roots that an App/Plugin/Skill never
  // receives as a general mount. Its package and allocated data are handled
  // separately above; runtime and SDK remain available as read-only inputs.
  const hidden = ["/workspace/.pi", "/pinory/userdata", "/pinory/system", "/pinory/resources", "/pinory/docs", "/pinory/global-skills", "/pinory/global-agent", dependencyImageSourceRoot];
  if (hidden.some(root => target === root || target.startsWith(root + "/"))) return true;
  if (target === "/pinory/data" || target === "/pinory/packages") return true;
  return false;
}

function safePath(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("/") && !value.includes("\0")
    && !value.split("/").some(part => part === ".." || part === ".");
}

function isHostRootPath(value: string): boolean {
  return value === "/pinory/host-roots" || value.startsWith("/pinory/host-roots/");
}

function isSharedMountPath(value: string): boolean {
  return value === "/pinory/shared" || value.startsWith("/pinory/shared/");
}

export function validateSupervisorPolicy(value: unknown): SupervisorPolicy {
  if (!value || typeof value !== "object") throw new Error("Invalid Supervisor policy");
  const policy = value as Partial<SupervisorPolicy>;
  if (policy.version !== SUPERVISOR_POLICY_VERSION || typeof policy.requestId !== "string" || !policy.principal)
    throw new Error("Unsupported Supervisor policy");
  if (!safePath(policy.cwd) || typeof policy.executable !== "string" || policy.executable.includes("\0")
    || !Array.isArray(policy.arguments) || policy.arguments.some(item => typeof item !== "string" || item.includes("\0"))
    || !policy.env || typeof policy.env !== "object" || Array.isArray(policy.env)
    || !Array.isArray(policy.mounts) || !Array.isArray(policy.hiddenPaths) || !Array.isArray(policy.dnsServers)
    || typeof policy.seccompProgram !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(policy.seccompProgram)
    || policy.dnsServers.some(server => typeof server !== "string" || !/^[0-9a-fA-F:.]+$/.test(server))) throw new Error("Malformed Supervisor policy");
  if (Object.values(policy.env).some(item => typeof item !== "string" || item.includes("\0"))) throw new Error("Malformed Supervisor environment");
  if (policy.mounts.some(mount => !mount || !safePath(mount.source) || !safePath(mount.target)
    || isHostRootPath(mount.source) || isHostRootPath(mount.target)
    || isSharedMountPath(mount.source) || isSharedMountPath(mount.target)
    || (mount.access !== "read" && mount.access !== "write") || !validRuntimeInstallerCacheMount(mount)
    || mount.installerCache && mount.source !== mount.target)) throw new Error("Malformed Supervisor mount");
  if (policy.hiddenPaths.some(path => !safePath(path))) throw new Error("Malformed Supervisor hidden path");
  if (policy.network !== "allow" && policy.network !== "deny") throw new Error("Malformed Supervisor network policy");
  if (policy.maxProcesses !== undefined && (!Number.isSafeInteger(policy.maxProcesses) || policy.maxProcesses < 1))
    throw new Error("Malformed Supervisor resource limit");
  if (policy.temporaryDirectories !== undefined && (policy.network !== 'deny' ||
      JSON.stringify(policy.temporaryDirectories) !== JSON.stringify(botTemporaryDirectories)))
    throw new Error('Malformed Supervisor temporary storage');
  if (policy.retainedKeys !== undefined && (!policy.temporaryDirectories || !policy.hiddenPaths.includes(botRetainedFilesTarget) ||
      !validBotRetainedKeys(policy.retainedKeys, botRetainedTreeNames, botDiskKey)) ||
      policy.taskUser !== undefined && (!policy.temporaryDirectories || !/^\d+(?::\d+)?$/.test(policy.taskUser)))
    throw new Error('Malformed Supervisor workspace identity');
  if (policy.nativeSourceOwner !== undefined && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(policy.nativeSourceOwner))
    throw new Error('Malformed native source owner');
  return policy as SupervisorPolicy;
}
