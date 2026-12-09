import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { projectRoot } from '../paths.ts';
import { accountOrigin } from './addresses.ts';

const schema = z.strictObject({
  commercial: z.boolean().default(false),
  accountUrl: z.string().default('https://account.pinory.org').transform(value => accountOrigin(value).origin),
});
export function readInstallation(file: string): z.infer<typeof schema> {
  let source: string;
  try { source = readFileSync(file, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return schema.parse({}); throw error; }
  try { return schema.parse(JSON.parse(source.replace(/^\uFEFF/, ''))); }
  catch (cause) { throw new Error(`Invalid installation configuration: ${file}`, { cause }); }
}
export const installation = readInstallation(process.env.PINORY_SYSTEM_CONFIG || join(projectRoot, 'pinory.system.json'));
export const officialIssuer = installation.accountUrl + '/api/auth';

export function activePersonalIssuer(binding?: { issuer: string; customAddress?: boolean }) {
  if (binding && (binding.issuer === officialIssuer || (installation.commercial && binding.customAddress)))
    return binding.issuer;
}

export function accountFeatures(managed: boolean) {
  return { personalBinding: !managed, systemSettings: installation.commercial };
}
