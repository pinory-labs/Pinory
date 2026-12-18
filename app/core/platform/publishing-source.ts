import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { AppDeclaration } from '../../shared/apps.ts';
import { isAppIconName } from '../../shared/app-icons.ts';
import type { PackageSource } from '../../../resources/extension-runtime/service-contract.ts';
import { validateAppIcons, renderAppLaunchIcon } from '../apps/launch-icon.ts';
import { isPrivatePackagePath } from './package-codec.ts';

export type PublishableSource = PackageSource & {
  path: string;
  description?: string;
  icon?: string;
  iconViews?: Pick<AppDeclaration, 'entry' | 'iconAsset'>[];
};

export function skillPublicationMetadata(path: string): { name?: string; description?: string } {
  try {
    const file = join(path, 'SKILL.md'), stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return {};
    const header = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!header || header[1]!.length > 32_768) return {};
    const value: unknown = parse(header[1]!, { maxAliasCount: 0 });
    if (!value || typeof value !== 'object') return {};
    const { name, description } = value as Record<string, unknown>;
    return { name: typeof name === 'string' ? name.trim() || undefined : undefined, description: typeof description === 'string' ? description : undefined };
  } catch { return {}; }
}

export function publicationName(source: PublishableSource): string {
  return (source.name.trim() || source.id).slice(0, 100);
}

export function publicationSummary(value: string | undefined): string {
  return (value ?? '').trim().replace(/\s+/g, ' ').slice(0, 200);
}

export async function publicationIcon(source: PublishableSource): Promise<string | undefined> {
  const icon = isAppIconName(source.icon) ? source.icon : undefined;
  if (source.kind === 'app') {
    if (!source.iconViews?.length) throw new Error('请为应用声明 iconAsset');
    return (await validateAppIcons(source.path, source.iconViews, isPrivatePackagePath))!.toString('base64');
  }
  return icon ? (await renderAppLaunchIcon(icon, undefined, 128).catch(() => undefined))?.toString('base64') : undefined;
}
