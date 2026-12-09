import { constants, lstatSync, readFileSync } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { parse } from 'yaml';
import type { AppDeclaration } from '../../shared/apps.ts';
import { isAppIconName } from '../../shared/app-icons.ts';
import type { PackageSource } from '../../../resources/extension-runtime/service-contract.ts';
import { resolveExtensionPanelAsset } from '../extension-assets.ts';
import { renderAppLaunchIcon } from '../apps/launch-icon.ts';
import { isPrivatePackagePath } from './package-codec.ts';

export type PublishableSource = PackageSource & {
  path: string;
  description?: string;
  icon?: string;
  iconView?: Pick<AppDeclaration, 'entry' | 'iconAsset'>;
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
  if (source.iconView?.iconAsset) {
    try {
      const asset = resolveExtensionPanelAsset(source.path, source.iconView.entry, source.iconView.iconAsset);
      const limit = 2 * 1024 * 1024;
      if (lstatSync(asset.filePath).size > limit) return undefined;
      const handle = await open(asset.filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const stat = await handle.stat(), current = lstatSync(asset.filePath);
        const inside = relative(await realpath(source.path), await realpath(asset.filePath));
        if (!stat.isFile() || current.isSymbolicLink() || current.dev !== stat.dev || current.ino !== stat.ino
          || isAbsolute(inside) || inside.startsWith('..') || isPrivatePackagePath(inside.replaceAll('\\', '/')) || stat.size > limit) return undefined;
        const data = Buffer.alloc(stat.size + 1);
        const { bytesRead } = await handle.read(data, { position: 0 });
        if (bytesRead === stat.size) return (await renderAppLaunchIcon(icon, { data: data.subarray(0, bytesRead), contentType: asset.contentType }, 128)).toString('base64');
      } finally { await handle.close(); }
    } catch { /* Optional artwork does not block publishing. */ }
  }
  return icon ? (await renderAppLaunchIcon(icon, undefined, 128).catch(() => undefined))?.toString('base64') : undefined;
}
