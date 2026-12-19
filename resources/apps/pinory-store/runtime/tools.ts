import { serveAppApi } from '../../../extension-runtime/app-http.ts';
import type { ExtensionServerApiRequest } from '../../../extension-runtime/pinory-host.ts';
import type { PackageListing, PackageOperation, PackageSource } from '../../../extension-runtime/service-contract.ts';
import type { Compatibility } from '../../../extension-runtime/package-contract.ts';
import type { MarketSources } from '../sources.ts';
import { handleMarket } from './index.ts';

type Listing = {
  id: string; name: string; kind: string; extension_id?: string; version?: string; publisher?: string;
  publisher_slug?: string; summary?: string; description?: string; license_mode: string; status?: string;
  latest?: string; recommended?: string; compatibility?: Compatibility;
};
type Release = {
  id: string; status?: string; version: string; license_mode?: string; review_note?: string; can_resubmit?: boolean;
  size_bytes?: number; published_at?: string; compatibility?: Compatibility;
};
type Page<T> = { items: T[]; nextOffset?: number | null; maxUploadBytes?: number };
type Installed = PackageSource & { origin?: { marketUrl: string; packageId: string } };

function listing(item: Listing) {
  return { packageId: item.id, kind: item.kind, extensionId: item.extension_id, name: item.name, publisher: item.publisher,
    publisherId: item.publisher_slug, summary: item.summary, licenseMode: item.license_mode, status: item.status,
    version: item.version, latest: item.latest, recommended: item.recommended, compatibility: item.compatibility };
}

function release(item: Release) {
  return { releaseId: item.id, version: item.version, status: item.status, licenseMode: item.license_mode, reviewNote: item.review_note?.slice(0, 500),
    canResubmit: item.can_resubmit, sizeBytes: item.size_bytes, publishedAt: item.published_at, compatibility: item.compatibility };
}

function page<T>(items: T[], offset: unknown) {
  const start = typeof offset === 'number' && Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
  const end = start + 20;
  return { items: items.slice(start, end), nextOffset: end < items.length ? end : null };
}

export async function handleStoreTool(request: ExtensionServerApiRequest) {
  const path = request.context.url?.pathname;
  await serveAppApi(request, async input => {
    // The adapter selects the operation. A read tool cannot forward a caller-supplied action.
    const call = <T>(action: string, args: Record<string, unknown> = {}) =>
      handleMarket({ ...request, body: { ...args, action } }) as Promise<T>;
    const { sourceId, packageId, kind, scope, extensionId, workspaceThemeKey, version, requirements } = input;
    const contents = input.contents === 'bundled' ? 'bundled' : 'light';
    switch (path) {
      case '/sources': {
        const result = await call<MarketSources>('sources', { awaitDelegations: true, refresh: input.refresh });
        return { connected: result.connected, items: result.items.map(({ id, name, accountName, url, canPublish }) =>
          ({ sourceId: id, name, accountName, url, canPublish })) };
      }
      case '/installed': {
        const { items, target } = await call<Page<Installed> & { target: unknown }>('installed');
        const q = String(input.q ?? '').trim().toLowerCase();
        const matches = items.filter(i => (!kind || i.kind === kind) && (!q || `${i.id} ${i.name}`.toLowerCase().includes(q)));
        const result = page(matches, input.offset);
        return { ...result, target, items: result.items.map(({ id, ...item }) => ({ ...item, extensionId: id })) };
      }
      case '/search': {
        const result = await call<Page<Listing>>('catalog', input);
        return { items: result.items.map(listing), nextOffset: result.nextOffset };
      }
      case '/detail': {
        const item = await call<Listing & { releases: Release[]; nextOffset: number | null }>('detail', input);
        return { ...listing(item), description: item.description?.slice(0, 2000),
          releases: item.releases.map(release), nextOffset: item.nextOffset };
      }
      case '/listings': {
        const result = await call<Page<Listing>>('publishing', { sourceId });
        const matches = result.items.filter(i => (!kind || i.kind === kind) && (!extensionId || i.extension_id === extensionId));
        const selected = page(matches, input.offset);
        return { ...selected, items: selected.items.map(listing), maxUploadBytes: result.maxUploadBytes };
      }
      case '/releases': {
        const result = await call<Page<Release>>('releases', input);
        return { packageId, items: result.items.map(release), nextOffset: result.nextOffset };
      }
      case '/update-preview':
      case '/publish-preview': {
        const updateOnly = path === '/update-preview';
        if (updateOnly && Object.keys(input).some(key => key !== 'extensionId')) throw new Error('Only extensionId is accepted for automatic updates.');
        const directory = await call<MarketSources>('sources', { awaitDelegations: true });
        const stores = directory.items.filter(item => item.canPublish);
        const store = sourceId ? stores.find(item => item.id === sourceId) : stores.length === 1 ? stores[0] : undefined;
        if (!store) return { ready: false, reason: !directory.connected ? 'connect_account' : !stores.length ? 'no_publish_access'
          : sourceId ? 'invalid_source' : 'choose_store', choices: stores.map(({ id, name, accountName, url }) => ({ sourceId: id, name, accountName, url })) };
        const installed = await call<Page<Installed>>('installed');
        const candidates = installed.items.filter(i => i.id === extensionId && (!kind || i.kind === kind) && (!scope || i.scope === scope));
        // A theme key identifies a workspace theme, never an app, plugin or skill.
        const byKey = workspaceThemeKey && candidates.some(i => i.kind === 'theme');
        const local = byKey ? candidates.find(i => i.kind === 'theme' && i.workspaceThemeKey === workspaceThemeKey)
          : candidates.length === 1 ? candidates[0] : undefined;
        if (!local) return { ready: false, reason: candidates.length ? 'choose_installation' : 'not_installed',
          choices: candidates.map(({ kind, scope, workspaceThemeKey, origin }) => ({ kind, scope, workspaceThemeKey, origin })) };
        const selected = { sourceId: store.id, extensionId: local.id, kind: local.kind, scope: local.scope,
          workspaceThemeKey: local.workspaceThemeKey, contents, version: version ?? local.version };
        const summary = { ...selected, store: store.name, account: store.accountName, origin: local.origin, name: local.name };
        if (!selected.version) return { ...summary, ready: false, reason: 'provide_version' };
        if (['app', 'plugin'].includes(local.kind) && selected.version !== local.version)
          return { ...summary, ready: false, reason: 'manifest_version_mismatch', manifestVersion: local.version };
        const own = await call<Page<Listing>>('publishing', { sourceId: store.id });
        const matches = own.items.filter(i => i.kind === local.kind && i.extension_id === local.id);
        const item = packageId ? matches.find(i => i.id === packageId) : matches.length === 1 ? matches[0] : undefined;
        if (!item && (packageId || matches.length)) return { ...summary, ready: false, reason: 'choose_own_listing', choices: matches.map(listing) };
        // Updates use the existing product's identity and license. Never forward creation fields.
        if (!item && updateOnly) return { ...summary, ready: false, reason: 'no_existing_listing',
          hint: 'No matching product in this publisher account. Check the account before creating a new listing.' };
        if (!item && !input.listing) return { ...summary, ready: false, reason: 'provide_new_listing', required: ['listing.licenseMode'] };
        const history = item && await call<Page<Release>>('releases', { sourceId: store.id, packageId: item.id, version: selected.version });
        const current = history?.items.find(r => r.version === selected.version);
        const review = current && release(current);
        if (review && review.status === 'rejected') review.canResubmit ??= true;
        const destination = item ? { packageId: item.id, releaseLicenseMode: item.license_mode } : { listing: input.listing as PackageListing };
        const details = { ...summary, ...destination, review, notes: input.notes ?? '', licenseMode: item?.license_mode ?? destination.listing?.licenseMode };
        if (review && review.status !== 'draft' && !(review.status === 'rejected' && review.canResubmit))
          return { ...details, ready: false, reason: 'version_reserved' };
        const maxUploadBytes = history?.maxUploadBytes ?? own.maxUploadBytes;
        const targets = requirements && typeof requirements === 'object' && !Array.isArray(requirements)
          ? Object.fromEntries(Object.entries(requirements).filter(([k, v]) => !((k === 'minPinoryVersion' || k === 'minHostApiVersion') && v === '')))
          : requirements;
        const plan = await request.context.pinory.services.packages({ action: 'preparePublish', ...selected, ...destination,
          requirements: targets, notes: input.notes ?? '', review: current && { id: current.id, status: current.status }, maxUploadBytes,
          signal: request.signal } as PackageOperation) as Record<string, unknown>;
        return { ...details, ...plan, maxUploadBytes, ready: true,
          ...(item && Boolean(input.listing) && { ignoredFields: ['listing'] }),
          ...(item && Boolean(requirements) && { targetSelection: 'Explicit requirements override automatic detection. Use store.update_preview with extensionId only for automatic targets.' }) };
      }
      case '/publish': {
        if (input.redistributionConfirmed !== true) throw new Error('Confirm distribution rights and submission with the user first.');
        const receipt = await request.context.pinory.services.packages({ action: 'submit', planId: String(input.planId),
          redistributionConfirmed: true, signal: request.signal }) as Release & { sourceId: string; packageId: string; contents: string; archiveBytes: number; sha256: string };
        return { sourceId: receipt.sourceId, packageId: receipt.packageId, releaseId: receipt.id, version: receipt.version,
          contents: receipt.contents, status: receipt.status, archiveBytes: receipt.archiveBytes, sha256: receipt.sha256 };
      }
      case '/install': {
        const result = await call<{ installed: boolean; id: string; version: string; workspaceTheme?: boolean }>('install',
          { sourceId, packageId, releaseId: input.releaseId, overwrite: input.overwrite === true });
        return { sourceId, packageId, releaseId: input.releaseId, installed: result.installed,
          extensionId: result.id, version: result.version, workspaceTheme: result.workspaceTheme };
      }
      default: throw new Error('Unknown extension store tool.');
    }
  });
}
