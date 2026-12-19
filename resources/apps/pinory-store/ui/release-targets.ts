import type { ExecutionRequirements } from '../../../extension-runtime/package-contract.ts';

type Environment = ExecutionRequirements['environments'][number];
export type LocalPlatform = Environment['platforms'][number];
export type PublishTarget = LocalPlatform | 'isolated-linux';
export type TargetGroup = Omit<Environment, 'modes' | 'platforms'> & { targets: PublishTarget[] };
export type PublishDraft = Omit<ExecutionRequirements, 'environments'> & { groups: TargetGroup[] };
export const allTargets: PublishTarget[] = ['win32', 'darwin', 'linux', 'isolated-linux'];
export const emptyGroup = (): TargetGroup => ({ targets: [], capabilities: [], runtimes: [] });

export function targetsFor(env: Environment): PublishTarget[] {
  return [...(env.modes.includes('host-unrestricted') ? env.platforms : []),
    ...(env.modes.includes('project-isolated') && env.platforms.includes('linux') ? ['isolated-linux' as const] : [])];
}

export function editRequirements({ environments, ...versions }: ExecutionRequirements): PublishDraft {
  return { ...versions, groups: environments.map(({ modes, platforms, ...constraints }) =>
    ({ ...constraints, targets: targetsFor({ modes, platforms, ...constraints }) })) };
}

/** Both Linux modes can share one target. Isolation alone must never add native Linux. */
export function environmentCount(targets: PublishTarget[]) {
  if (!targets.length) return 0;
  return targets.includes('isolated-linux') && !targets.includes('linux') && targets.length > 1 ? 2 : 1;
}

export function releaseRequirements({ groups, ...versions }: PublishDraft): ExecutionRequirements | undefined {
  const environments: Environment[] = [];
  for (const { targets, ...constraints } of groups) {
    if (!targets.length) return;
    const platforms = targets.filter((p): p is LocalPlatform => p !== 'isolated-linux');
    const isolated = targets.includes('isolated-linux');
    if (platforms.length) environments.push({ ...constraints, modes: isolated && platforms.includes('linux')
      ? ['host-unrestricted', 'project-isolated'] : ['host-unrestricted'], platforms });
    if (isolated && !platforms.includes('linux')) environments.push({ ...constraints, modes: ['project-isolated'], platforms: ['linux'] });
  }
  if (environments.length && environments.length <= 16) return { ...versions, environments };
}
