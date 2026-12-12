import { valid } from 'semver';
import { z } from 'zod';
import { validateRuntime, type ViewContracts } from '../../resources/extension-runtime/app-runtime-contract.ts';
import type { Compatibility } from '../../resources/extension-runtime/package-contract.ts';

const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9._-]{0,95}$/);
const names = z.array(name).max(64);
const version = z.string().max(80).refine(v => valid(v) === v);
export const profileSchema = z.object({
  schemaVersion: z.literal(1), pinoryVersion: version, hostApiVersion: version,
  platformCapabilities: names,
  viewContracts: z.record(z.string().regex(/^\d{1,6}\.\d{1,6}$/), z.object({ capabilities: names, optional: z.boolean() }).strict()),
}).strict();
export const viewRequirements = z.array(z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/),
  runtime: z.unknown().optional(),
  hostCapabilities: z.object({ required: names.optional(), optional: names.optional() }).strict().optional(),
})).min(1).max(32).refine(views => new Set(views.map(v => v.id)).size === views.length);

export function assessViews(views: z.infer<typeof viewRequirements> | null | undefined,
  profile: { viewContracts: ViewContracts; platformCapabilities: readonly string[] }): Compatibility {
  if (!views) return { status: 'check-required', archivePreflight: true, reasons: ['旧版应用缺少视图信息，需下载后预检'] };
  const reasons: string[] = [], deviceChecks: string[] = [];
  for (const item of views) {
    if (item.runtime !== undefined) {
      try {
        const runtime = validateRuntime(item.runtime, item.id, profile.viewContracts);
        const probes = runtime.requiredCapabilities.filter(n => n !== 'viewport' && n !== 'pauseResume');
        if (probes.length) deviceChecks.push(`${item.id}: ${probes.join(', ')}`);
      } catch (error) { reasons.push(error instanceof Error ? error.message : 'Invalid App runtime'); }
    }
    for (const capability of [...item.hostCapabilities?.required ?? [], ...item.hostCapabilities?.optional ?? []]) {
      if (!profile.platformCapabilities.includes(capability)) reasons.push(`${item.id}: 不支持宿主能力 ${capability}`);
    }
  }
  if (reasons.length) return { status: 'incompatible', reasons };
  return { status: 'compatible', reasons, ...(deviceChecks.length && { deviceChecks }) };
}
