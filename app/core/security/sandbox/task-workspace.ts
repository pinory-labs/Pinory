import { createHash } from 'node:crypto';
import { isAbsolute, resolve, join, relative, sep } from 'node:path';
import { z } from 'zod';
import { agentDir, hostStateDir, resourcesDir } from '../../paths.ts';
import { pathKey } from '../../path-utils.ts';
import type { SandboxStartContext } from './types.ts';
import type { BotRetainedTree } from '../../bots/workspace-contract.ts';
import { botDiskKey, validBotRetainedKeys, botOutputRoot, botOutputMountBytes, botRetainedTreeNames, botRetainedTrees,
  botWorkspaceStagingTarget } from '../../bots/storage-paths.ts';
import { ExecutionPathMapper } from '../../../../resources/extension-runtime/execution-paths.mjs';
import { extensionDataVolumeRoot, extensionDependencyTargetRoot } from './extension-data-storage.ts';
import { ExtensionProgramViews, programViewRevision } from '../../extension-program-views.ts';
import { managedStorageId, managedStorageLocation, managedStorageRoot } from '../../project-storage-location.ts';

/** Stable outer pool. Only trusted host code constructs a detached workspace. */
export const botWorkspaceRoot = resolve(hostStateDir, 'bot-execution');
export { botWorkspaceStagingTarget };
const programViewsFolder = 'extension-programs';
export const botProgramViews = new ExtensionProgramViews(join(botWorkspaceRoot, programViewsFolder));
export const botSourceDependencyVolumeRoot = '/pinory/bot-source-dependencies';
export const botWorkspaceWorker = '/workspace/.pinory-worker/worker.mjs';
export const botContainerCpuCores = 2;
const botReadOnlyTargets = ['/workspace/package/', '/workspace/source/', '/workspace/extension-data/'];
export type BotNodeDependency = Readonly<{ locks: readonly { name: string; hash: string }[]; runtime: string; version: string; updating?: boolean }>;
/** A source for a filtered, read-only view of prepared language environments. */
export type BotDependencyStore = Readonly<{ packageRoot: string; platform: string; pythonUpdating?: boolean }>;
export type BotWorkspaceSourceMount = {
  readonly source: string; readonly target: string;
  readonly botNodeDependency?: BotNodeDependency;
  readonly botDependencyStore?: BotDependencyStore;
};
export type BotRetainedStorage = Readonly<{ root: string; keys: Readonly<Partial<Record<BotRetainedTree, string>>> }>;
export function isBotVolumeDependencySource(source: string): boolean {
  return source.startsWith(extensionDataVolumeRoot + '/') &&
    /^[a-f0-9]{32}\/dependencies(?:\/linux-[a-z0-9]+\/node\/package\/node_modules)?$/.test(source.slice(extensionDataVolumeRoot.length + 1));
}
const botPackageTarget = /^\/workspace\/package\/(?:extensions\/extension-\d+|skill-\d+)$/;
const dependencyIdentity = /^[a-f0-9]{32}$/;
function botDependencySourceIdentity(source: string, sourceProject: string, node: boolean): string | undefined {
  const normalized = source.replaceAll("\\", "/");
  const suffix = `/linux-${process.arch}/node/package/node_modules`;
  if (node && !normalized.endsWith(suffix)) return;
  const root = node ? normalized.slice(0, -suffix.length) : normalized;
  if (isBotVolumeDependencySource(root)) return root.split("/").at(-2);
  const identity = root.split("/").at(-1)!;
  const base = resolve(sourceProject, ".pi", "dependencies", identity);
  if (dependencyIdentity.test(identity) && pathKey(root) === pathKey(base)) return identity;
}
export type TaskWorkspace = {
  readonly kind: 'bot';
  readonly taskId: string;
  /** Dedicated stable outer container identity, separate from the Agent container. */
  readonly poolRoot: string;
  /** Source Agent's project. It is mounted read-only in the outer pool and hidden from task code. */
  readonly sourceProject: string;
  /** Exact read-only directories exposed inside this task after the outer roots are hidden. */
  readonly sourceMounts: readonly BotWorkspaceSourceMount[];
  /** Internal storage receipt, created by the control database checkout. */
  readonly retainedStorage?: BotRetainedStorage;
};
export const botContainerRoot = (sourceProject: string, stateDirectory = hostStateDir) => {
  const identity = createHash('sha256').update(pathKey(resolve(sourceProject))).digest('hex').slice(0, 32);
  return resolve(join(stateDirectory, 'bot-containers', identity));
};
function programViewSource(source: string) {
  const entry = relative(botProgramViews.root, source).split(sep).join('/');
  const revision = programViewRevision(entry);
  return revision ? { entry, revision } : undefined;
}
export function retainBotProgramViews(mounts: readonly BotWorkspaceSourceMount[]) {
  return botProgramViews.retain(mounts.flatMap(mount => programViewSource(mount.source)?.revision ?? []));
}
export function botContainerSourcePath(source: string, sourceProject: string): string {
  if (isBotVolumeDependencySource(source)) return botSourceDependencyVolumeRoot + source.slice(extensionDataVolumeRoot.length);
  const prepared = programViewSource(source);
  if (prepared) return `${botWorkspaceStagingTarget}/${programViewsFolder}/${prepared.entry}`;
  const mapper = new ExecutionPathMapper('mapped', [
    { source: resolve(sourceProject), target: '/pinory/bot-source-project' },
    { source: resolve(agentDir), target: '/pinory/global-agent' },
    { source: resolve(resourcesDir), target: '/pinory/resources' },
  ]);
  const mapped = mapper.mapPath(source, 'host', 'execution');
  if (!mapped) throw new Error('Bot 只允许装配来源项目、扩展数据或系统资源中的只读目录');
  return mapped;
}
export const taskWorkspaceFolders = ['package', 'reference', 'input', 'output', 'scratch', '.pinory-worker', '.baseline',
  ...botRetainedTreeNames.map(tree => botRetainedTrees[tree].target.slice("/workspace/".length))];
export const botTemporaryDirectories = [
  { path: '/tmp', bytes: 64 * 1024 * 1024 },
  { path: '/workspace/scratch', bytes: 128 * 1024 * 1024 },
  { path: botOutputRoot, bytes: botOutputMountBytes },
  ...botRetainedTreeNames.map(tree => ({ path: botRetainedTrees[tree].target, bytes: botRetainedTrees[tree].bytes })),
];
export const botTaskPath = (taskId: string) => resolve(botWorkspaceRoot, z.uuid().parse(taskId));

export function assertDetachedWorkspace(context: SandboxStartContext) {
  if (!context.workspace) return;
  const id = z.uuid().parse(context.workspace.taskId);
  const sourceProject = resolve(context.workspace.sourceProject);
  const sources = new Map(context.workspace.sourceMounts.map(mount => [mount.target, resolve(mount.source)]));
  const stores = new Map(context.workspace.sourceMounts.flatMap(mount => mount.botDependencyStore
    ? [[mount.botDependencyStore.packageRoot, botDependencySourceIdentity(mount.source, sourceProject, false)] as const] : []));
  const storage = context.workspace.retainedStorage;
  const managedId = managedStorageId(sourceProject);
  const storageMatchesProject = !storage || (managedId
    ? pathKey(storage.root) === pathKey(managedStorageLocation(managedStorageRoot, managedId).privateFiles)
    : /\.bot-files$/.test(storage.root) && !storage.root.endsWith("private.bot-files"));
  if (context.workspace.kind !== 'bot' || context.requestId !== id ||
      pathKey(resolve(context.projectDir ?? '')) !== pathKey(context.workspace.poolRoot) ||
      pathKey(context.workspace.poolRoot) !== pathKey(botContainerRoot(sourceProject)) ||
      (storage && (!isAbsolute(storage.root) || /[,\r\n\0]/.test(storage.root)
        || !storageMatchesProject || !validBotRetainedKeys(storage.keys, botRetainedTreeNames, botDiskKey))) ||
      sources.size !== context.workspace.sourceMounts.length ||
      context.workspace.sourceMounts.some(mount => !(mount.botDependencyStore
        ? mount.target === `${extensionDependencyTargetRoot}/${botDependencySourceIdentity(mount.source, sourceProject, false)}`
          && dependencyIdentity.test(mount.target.split("/").at(-1)!)
          && botPackageTarget.test(mount.botDependencyStore.packageRoot)
          && mount.botDependencyStore.platform === `linux-${process.arch}` && !mount.botNodeDependency
        : botReadOnlyTargets.some(root => mount.target.startsWith(root)))
        || mount.target.split('/').some(part => part === '.' || part === '..' || part.includes('\0'))
        || mount.target.endsWith('/')
        || /[\r\n\0]/.test(mount.target)
        || isBotVolumeDependencySource(mount.source) && !mount.botNodeDependency && !mount.botDependencyStore
        || mount.botNodeDependency && (!botDependencySourceIdentity(mount.source, sourceProject, true) ||
          !mount.target.endsWith("/node_modules") || !botPackageTarget.test(mount.target.slice(0, -"/node_modules".length))
          || stores.get(mount.target.slice(0, -"/node_modules".length)) !== botDependencySourceIdentity(mount.source, sourceProject, true)
          || !mount.botNodeDependency.locks.length || mount.botNodeDependency.locks.length > 16
          || mount.botNodeDependency.locks.some(lock => !/^[a-f0-9]{24}$/.test(lock.hash)
            || !lock.name || lock.name.length > 512 || lock.name.split("/").some(part => !part || part === "." || part === ".." || /[\\\0\r\n]/.test(part)))
          || !/^\/pinory\/runtime\/node\/[\d.]+\/linux-[a-z0-9]+\/bin\/node$/.test(mount.botNodeDependency.runtime)
          || !/^\d+\.\d+\.\d+$/.test(mount.botNodeDependency.version))
        || mount.target.includes(',') || mount.source.includes(',') || /[\r\n\0]/.test(mount.source)
        || !botContainerSourcePath(mount.source, sourceProject)) ||
      context.readOnlyMounts?.length !== sources.size ||
      context.readOnlyMounts?.some(mount => sources.get(mount.target) !== resolve(mount.source)) ||
      pathKey(resolve(context.cwd ?? '')) !== pathKey(botTaskPath(id)) ||
      context.constraints.network !== 'deny' || context.shell || context.persistentService ||
      context.arguments?.length !== 1 || context.arguments[0] !== botWorkspaceWorker ||
      context.writableMounts?.length ||
      context.principal || Object.keys(context.env).length)
    throw new Error('Bot 任务必须使用独立文件空间与断网执行');
}
