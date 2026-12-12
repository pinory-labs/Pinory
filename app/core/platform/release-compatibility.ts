import { prerelease, rcompare, valid } from 'semver';
import { z } from 'zod';
import { assessViews, viewRequirements } from '../../shared/extension-compatibility.ts';
import { assessExecution, executionRequirements, packageKinds, type Compatibility, type ExecutionTarget } from '../../../resources/extension-runtime/package-contract.ts';
import { coreProfile } from '../../shared/core-profile.ts';
import { resolveProjectExecutionTarget } from './execution.ts';

const candidate = z.object({
  version: z.string().max(80).refine(v => valid(v) === v),
  requirements: executionRequirements,
  views: viewRequirements.nullish(),
});
const batch = z.array(z.object({ kind: z.enum(packageKinds), releases: z.array(z.unknown()).max(100) })).max(30);

/** One project snapshot per catalog page. No package downloads or per-release container probes. */
export async function assessReleaseGroups(input: unknown, projectDir: string,
  resolveTarget: (typeof resolveProjectExecutionTarget) = resolveProjectExecutionTarget) {
  const groups = batch.parse(input).map(group => ({ kind: group.kind,
    releases: group.releases.map(raw => candidate.safeParse(raw).data) }));
  const environments = groups.flatMap(group => group.releases.flatMap(r => r?.requirements.environments ?? []));
  const target: ExecutionTarget = await resolveTarget(projectDir, { version: 1, environments });
  return groups.map(({ kind, releases }) => {
    const results: Compatibility[] = releases.map(release => {
      if (!release) return { status: 'incompatible', reasons: ['无效的版本要求'] };
      const host = assessExecution(release.requirements, target);
      if (kind !== 'app' || host.status === 'incompatible') return host;
      const views = assessViews(release.views, coreProfile);
      if (views.status === 'incompatible') return views;
      if (host.status !== 'compatible') return host;
      return views;
    });
    const stable = releases.flatMap((release, index) => release && !prerelease(release.version) ? [{ version: release.version, index }] : [])
      .sort((a, b) => rcompare(a.version, b.version));
    const recommended = stable.find(r => results[r.index].status === 'compatible');
    return { results, latest: stable[0]?.version, recommended: recommended?.version };
  });
}
