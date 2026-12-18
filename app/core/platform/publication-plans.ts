import { randomUUID } from 'node:crypto';
import { currentRequestIdentity } from '../request-identity.ts';
import { currentSecurityContext } from '../security/context.ts';
import { currentProjectExecutionGeneration } from '../project-execution-gate.ts';
import type { PackageOperation } from '../../../resources/extension-runtime/service-contract.ts';

type Publication = Extract<PackageOperation, { action: 'publish' }>;
export type PublicationPlan = {
  publication: Omit<Publication, 'signal' | 'redistributionConfirmed'>;
  binding: string; digest: string; review?: { id: string; status: string };
};

// The host survives App worker recycling. Never retain an archive, a permission grant or a request signal.
const plans = new Map<string, { owner: string; plan: PublicationPlan; until: number; timer: NodeJS.Timeout }>();
function ownerKey(project: string, caller: string) {
  const user = currentRequestIdentity(), context = currentSecurityContext();
  return JSON.stringify([project, currentProjectExecutionGeneration(project), caller, user?.provider,
    user?.userId, user?.ownerSessionId, context?.agentId, context?.sessionId]);
}
export function rememberPublication(project: string, caller: string, plan: PublicationPlan) {
  if (plans.size >= 64) throw new Error('Too many active publication plans. Wait for an existing plan to expire.');
  const planId = randomUUID(), lifetime = 10 * 60_000, until = Date.now() + lifetime;
  const timer = setTimeout(() => plans.delete(planId), lifetime).unref();
  plans.set(planId, { owner: ownerKey(project, caller), plan: structuredClone(plan), until, timer });
  return { planId, expiresAt: new Date(until).toISOString() };
}
export function takePublication(project: string, caller: string, planId: string) {
  const record = plans.get(planId);
  if (!record || record.owner !== ownerKey(project, caller) || Date.now() >= record.until)
    throw new Error('Publication plan expired, already used or unavailable. Check the release status before preparing a new plan.');
  plans.delete(planId);
  clearTimeout(record.timer);
  return record.plan;
}
