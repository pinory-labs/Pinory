import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, readdirSync, lstatSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { distributionManifest, executionRequirements, packageEntries, type PackageKind } from '../../../resources/extension-runtime/package-contract.ts';
import type { PackageOperation, PackagePreview } from '../../../resources/extension-runtime/service-contract.ts';
import { agentDir, resourceSkillsDir } from '../paths.ts';
import { workspaceThemeName, workspaceThemeZipLimit } from '../../../resources/extension-runtime/workspace-theme.ts';
import { readWorkspaceThemeArchive } from '../../../resources/extension-runtime/workspace-theme-archive.ts';
import { workspacePresentationFor } from '../control-plane/workspace-presentation.ts';
import { extensionInstallations } from '../extension-installations.ts';
import { readAppManifest } from '../apps/manifest.ts';
import { compileDisplayCatalog } from '../extension-display-catalog.ts';
import { readPluginManifest } from '../plugin-manifest.ts';
import { previewResourceImport, readResourceOrigin } from '../resource-import.ts';
import { declaredIdentity } from '../installation-identity.ts';
import { importManagedResource } from '../extension-lifecycle-coordinator.ts';
import { serviceAccounts } from './index.ts';
import { projectExecutionTarget, checkExecutionRequirements, requireExecutionRequirements } from './execution.ts';
import { assessReleaseGroups } from './release-compatibility.ts';
import { packExtension, unpackExtension, inspectPackageFiles } from './package-codec.ts';
import { writeWorkspaceThemeZip } from './workspace-theme-zip.ts';
import { readMarketRange, readServiceJson } from './http.ts';
import { installStorageError } from './package-space.ts';
import { currentRequestIdentity } from '../request-identity.ts';
import type { InstalledWorkspaceTheme } from '../../shared/workspace-presentation.ts';
import { publicationIcon, publicationName, publicationSummary, skillPublicationMetadata, type PublishableSource } from './publishing-source.ts';
import { uploadRelease } from './release-upload.ts';
import { deliverySummary } from '../../../resources/extension-runtime/linux-release.ts';

type SourceRef = Pick<PublishableSource, 'kind' | 'scope' | 'workspaceThemeKey'> & { extensionId: string };
function workspaceLibrary() {
  const userId = currentRequestIdentity()?.userId;
  return userId ? workspacePresentationFor({ userId, deviceId: '' }) : undefined;
}
function installed(projectDir: string, ref?: SourceRef): PublishableSource[] {
  if (ref?.kind === 'theme') {
    if (ref.scope !== 'workspace' || !/^[a-f0-9]{64}$/.test(ref.workspaceThemeKey ?? '')) return [];
    const entry = workspaceLibrary()?.readTheme(ref.workspaceThemeKey!);
    return entry?.theme.id === ref.extensionId ? [workspaceSource(entry)] : [];
  }
  const items: PublishableSource[] = [];
  const include = (kind: PackageKind, scope: PublishableSource['scope']) => (!ref || (ref.kind === kind && ref.scope === scope))
    && (scope === 'project' || currentRequestIdentity()?.provider !== 'oidc');
  for (const kind of ['app', 'plugin'] as const) for (const item of extensionInstallations(projectDir, agentDir, kind)) {
    if (!include(kind, item.scope)) continue;
    try {
      if (!lstatSync(item.path).isDirectory()) continue;
      const manifest = kind === 'app' ? readAppManifest(item.path) : readPluginManifest(item.path);
      if (ref && ref.extensionId !== manifest.id) continue;
      const views = manifest.format === 'app' && 'apps' in manifest ? (manifest as ReturnType<typeof readAppManifest>).apps : [];
      const iconView = views.find(view => view.id === manifest.id && view.iconAsset) ?? views.find(view => view.iconAsset);
      items.push({ ...item, kind, id: ref ? declaredIdentity(item.path, kind, manifest.id) : manifest.id, name: manifest.name?.trim() || views[0]?.label || manifest.id, version: manifest.version,
        description: manifest.description, iconView, icon: iconView?.icon ?? views[0]?.icon ?? manifest.uiPanels[0]?.icon });
    } catch {
      // A previous release can be unreadable to this host. Keep its origin
      // visible to the installer, but never offer it as a publishing source.
      if (ref || item.scope !== 'project') continue;
      const origin = readResourceOrigin(item.path);
      if (!origin) continue;
      try {
        const file = join(item.path, 'pinory-package.json');
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
        const pkg = distributionManifest.parse(JSON.parse(readFileSync(file, 'utf8')));
        if (pkg.kind === kind && pkg.version === origin.version)
          items.push({ ...item, kind, id: pkg.extensionId, name: pkg.name, version: pkg.version });
      } catch { /* An invalid distribution record cannot establish identity. */ }
    }
  }
  for (const [root, scope] of [[resourceSkillsDir, 'system'], [join(agentDir, 'skills'), 'global'], [join(projectDir, '.pi/skills'), 'project']] as const) {
    if (!include('skill', scope) || !existsSync(root) || lstatSync(root).isSymbolicLink()) continue;
    for (const item of readdirSync(root, { withFileTypes: true })) if (item.isDirectory() && (!ref || item.name === ref.extensionId) && existsSync(join(root, item.name, 'SKILL.md'))) {
      const path = join(root, item.name), metadata = ref ? skillPublicationMetadata(path) : {};
      items.push({ kind: 'skill', id: item.name, name: metadata.name ?? item.name, scope, path, description: metadata.description });
    }
  }
  return ref ? items : [...items, ...workspaceSources()];
}
function workspaceSource({ theme, key, version }: InstalledWorkspaceTheme): PublishableSource {
  return {
    id: theme.id, name: workspaceThemeName(theme), kind: 'theme', scope: 'workspace', path: '',
    workspaceThemeKey: key, version,
  };
}
function workspaceSources(): PublishableSource[] {
  return (workspaceLibrary()?.listThemes() ?? []).flatMap(entry => entry.theme ? [workspaceSource(entry)] : []);
}
function previousPublication(path: string) {
  const file = join(path, 'pinory-package.json');
  if (!existsSync(file)) return undefined;
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 65536) throw new Error('扩展的发布清单无效');
  return distributionManifest.parse(JSON.parse(readFileSync(file, 'utf8')));
}
function publicationDisplay(source: PublishableSource) {
  if (source.kind !== "plugin" && source.kind !== "app") return source;
  const file = join(source.path, `${source.kind}.json`), stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error("Invalid extension manifest");
  const manifest = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  const display = compileDisplayCatalog(source.path, manifest);
  return { ...source, name: manifest.name.trim(), description: display.package.en?.description };
}
const listingInput = z.object({ summary: z.string().max(200).optional(), description: z.string().max(20000).optional(),
  sourceLocale: z.string().trim().min(2).max(35).optional(),
  licenseMode: z.enum(['free', 'identity', 'licensed']).default('free') });
const keys = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
const operations = new Set<string>();
/** Signed packages only. Staging is private, bounded, and always removed; the existing installer owns rollback. */
export async function manageServicePackage(projectDir: string, input: PackageOperation): Promise<unknown> {
  if (input.action === 'installed') return { items: installed(projectDir).map(({ id, name, kind, scope, version, workspaceThemeKey, path }) => {
    const origin = workspaceThemeKey ? workspaceLibrary()?.themeOrigin(workspaceThemeKey)
      : scope === 'project' ? readResourceOrigin(path) : undefined;
    return { id, name, kind, scope, version, workspaceThemeKey,
      origin: origin && { marketUrl: origin.marketUrl, packageId: origin.packageId } };
  }), target: projectExecutionTarget(projectDir) };
  if (input.action === 'compatibility') return checkExecutionRequirements(executionRequirements.parse(input.requirements), projectDir);
  if (input.action === 'compatibilityBatch') return assessReleaseGroups(input.groups, projectDir);
  if (input.action === 'measure') {
    const source = installed(projectDir, input)[0];
    if (!source || source.kind === 'theme') throw new Error('请选择已安装的应用、插件或技能');
    const manifest = distributionManifest.parse({ schemaVersion: 2, id: 'publisher/package', extensionId: source.id,
      kind: source.kind, version: input.version, entry: packageEntries[source.kind], name: publicationName(publicationDisplay(source)),
      requirements: executionRequirements.parse(input.requirements) });
    // The store assigns the final publisher/package identity on submission.
    const result = await packExtension(source.path, undefined, manifest, input.signal);
    return { measuredBytes: result.measuredBytes, delivery: deliverySummary(result.coverage, result.expandedBytes, result.dependencyBytes) };
  }
  if (input.action === 'preview') {
    const source = installed(projectDir, input)[0];
    if (!source) throw new Error('扩展已移除，请重新选择');
    const themeFiles = source.workspaceThemeKey ? workspaceLibrary()?.themeFiles(source.workspaceThemeKey) : undefined;
    if (source.workspaceThemeKey && !themeFiles) throw new Error('主题已移除，请重新选择');
    const preview = themeFiles ? { entries: themeFiles, files: themeFiles.length,
      bytes: themeFiles.reduce((total, file) => total + file.size, 0), omitted: [] }
      : await inspectPackageFiles(source.path, input.signal, input.contents);
    const previous = source.workspaceThemeKey ? undefined : previousPublication(source.path);
    const target = projectExecutionTarget(projectDir);
    const metadata = publicationDisplay(source), iconBase64 = await publicationIcon(source);
    return { source: { id: source.id, name: publicationName(metadata), kind: source.kind, scope: source.scope, version: source.version, workspaceThemeKey: source.workspaceThemeKey,
      summary: publicationSummary(metadata.description) || undefined, iconBase64 },
      files: preview.entries.slice(0, 200).map(item => ({ name: item.name, size: item.size })), totalFiles: preview.files,
      totalBytes: preview.bytes, dependencyBytes: 'dependencyBytes' in preview ? preview.dependencyBytes : 0,
      excluded: preview.omitted, requirements: previous?.requirements,
      versions: { pinory: target.pinoryVersion, hostApi: target.hostApiVersion }, previousPublisher: previous?.id.split('/')[0] } satisfies PackagePreview;
  }
  if (input.action !== 'publish' && input.action !== 'install') throw new Error('不支持的扩展操作');
  if (input.action === 'install' || input.packageId !== undefined) z.uuid().parse(input.packageId);
  const key = JSON.stringify([projectDir, input.sourceId, input.action === 'publish' ? [input.kind, input.extensionId] : input.packageId]);
  if (operations.has(key) || operations.size >= 8) throw new Error('正在处理扩展，请稍后再试');
  operations.add(key);
  let temporary: string | undefined;
  try {
    temporary = await mkdtemp(join(tmpdir(), 'pinory-package-'));
    const accounts = serviceAccounts(), { accountId, market } = await accounts.source(input.sourceId);
    const signal = AbortSignal.any([AbortSignal.timeout(5 * 60_000), ...(input.signal ? [input.signal] : [])]);
    const open = async (path: string, scope: string, init: RequestInit = {}) => fetch(new URL(market.resource + path), {
      ...init, redirect: 'error', signal:init.signal??signal,
      headers: { ...init.headers, authorization: 'Bearer ' + await accounts.destinationToken(accountId, market.resource, scope + ' licensing:read', projectDir) },
    });
    const json = async (path: string, scope: 'market:read' | 'market:download' | 'market:publish', body?: unknown, requestSignal=signal) => {
      const response = await open(path, scope, body === undefined ? {signal:requestSignal} : { signal:requestSignal, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const result = await readServiceJson(response); if (!response.ok) throw new Error(result.error?.message ?? '商城操作失败'); return result;
    };
    if (input.action === 'install') {
      z.uuid().parse(input.releaseId);
      const detail = await json('/packages/' + input.packageId + '?releaseId=' + encodeURIComponent(input.releaseId), 'market:read');
      const release = detail.releases.find((r: any) => r.id === input.releaseId); if (!release) throw new Error('版本已停止分发');
      const {cache,peers}= (await import('./market-delivery.ts')).marketHost();
      const policyScope=cache.policy().scope;
      const getTicket=(requestSignal=signal)=>json('/packages/' + input.packageId + '/download-ticket', 'market:download', { releaseId: input.releaseId,receiver:peers.receiver },requestSignal);
      let ticket=await getTicket(),issued=Date.now(),renewing:Promise<void>|undefined;
      const current=async(requestSignal=signal)=>{if(Date.now()-issued>95000){renewing??=getTicket(requestSignal).then(t=>{if(t.sha256!==ticket.sha256)throw Error('Release changed');ticket=t;issued=Date.now();}).finally(()=>{renewing=undefined;});await renewing;}return '/transfers/'+encodeURIComponent(z.string().regex(/^download_[\w-]+$/).parse(ticket.transfer));};
      const download = new URL(ticket.url);
      if (download.origin !== new URL(market.url).origin || !/^\/api\/downloads\/[A-Za-z0-9_-]+$/.test(download.pathname) || download.search || download.hash) throw new Error('商城返回了不可信下载地址');
      let resolver = keys.get(market.url);
      if (!resolver) { resolver = createRemoteJWKSet(new URL('/.well-known/pinory-market-jwks.json', market.url), { timeoutDuration: 8000, cacheMaxAge: 300000 });
        if (keys.size >= 32) keys.delete(keys.keys().next().value!); keys.set(market.url, resolver); }
      const { payload } = await jwtVerify(ticket.signature, resolver, { issuer: market.url, audience: 'pinory-package', algorithms: ['EdDSA'], typ: 'pinory-artifact+jwt' });
      const manifest = distributionManifest.parse(payload.manifest);
      if (payload.package_id !== input.packageId || payload.market_id !== market.id || payload.sha256 !== ticket.sha256 || payload.version !== release.version
        || manifest.id !== detail.publisher_slug + '/' + detail.slug || manifest.kind !== detail.kind || manifest.version !== release.version) throw new Error('商城签名与所选版本不匹配');
      const size = Number(payload.size_bytes);
      if (!Number.isSafeInteger(size) || size < 1 || size > (manifest.kind === 'theme' ? workspaceThemeZipLimit : 256 * 1024 * 1024)) throw new Error('下载大小超限');
      await requireExecutionRequirements(manifest.requirements, projectDir);
      const digest=z.string().regex(/^[a-f0-9]{64}$/).parse(payload.sha256),chunks=z.array(z.string()).max(256).optional().parse(payload.chunks);
      const nodes: string[]=[],bad=new Set<string>();let cursor=0;
      let discovered=false;
      if(ticket.peerGrant)void current().then(path=>json(path+'/peers','market:download')).then(r=>{nodes.push(...z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(6).parse(r.nodes));}).catch(()=>{}).finally(()=>{discovered=true;});
      const receipt=async(installed:boolean)=>{const path=await current(),policy=cache.policy();const seed=!installed && !!ticket.peerGrant && !!policyScope && policy.scope===policyScope && !policy.optOut && size<=policy.capacity;const r=await json(path+'/receipt','market:download',{sha256:digest,installed,seed});if(seed && r.lease)peers.remember({market:market.url,release:input.releaseId,digest,lease:r.lease},policyScope);};
      return await cache.use({digest,size,chunks},signal,async(start,end,jobSignal)=>{
        const rangeSignal=AbortSignal.any([jobSignal,AbortSignal.timeout(300000)]);
        const body=await readMarketRange(async()=>open(`${await current(rangeSignal)}/content?start=${start}&end=${end}`,'market:download',{signal:rangeSignal}),rangeSignal);
        return Readable.fromWeb(body as any);
      },async archive=>{
      await receipt(false).catch(()=>{});
      if (manifest.kind === 'theme') {
        const theme = await readWorkspaceThemeArchive(archive, manifest, signal);
        if (JSON.stringify(theme.manifest) !== JSON.stringify(manifest)) throw new Error('安装包清单与商城签名不一致');
        const library = workspaceLibrary();
        if (!library) throw new Error('请登录 Pinory 后安装工作区主题');
        const installed = library.installTheme(theme, manifest.version, {
          marketId: market.id, marketUrl: market.url, packageId: input.packageId, publisherId: detail.publisher_slug,
        }, input.overwrite === true);
        await receipt(true).catch(()=>{});return { installed: true, id: installed.theme.id, version: manifest.version, workspaceTheme: true };
      }
      const source = join(temporary!, manifest.extensionId); await unpackExtension(archive, source, manifest, signal);
      const managedOrigin = {
        marketId: market.id,
        marketUrl: market.url,
        packageId: input.packageId,
        publisherId: detail.publisher_slug,
        version: manifest.version,
        sha256: digest,
      };
      const preview = previewResourceImport({ projectDir, sourcePath: source, kind: manifest.kind, scope: 'project', managedOrigin });
      if ((preview.declaredId ?? preview.id) !== manifest.extensionId) throw new Error('运行清单与安装身份不一致');
      const result = await importManagedResource({ projectDir, sourcePath: source, kind: manifest.kind, scope: 'project', overwrite: input.overwrite === true,
        managedOrigin, expectedTargetPath: preview.targetPath,
        validateSource: async () => { signal.throwIfAborted(); await requireExecutionRequirements(manifest.requirements, projectDir); } });
      await receipt(true).catch(()=>{});return { installed: true, id: result.preview.id, version: manifest.version, transaction: result.transaction };
      },ticket.peerGrant?{available:()=>discovered?nodes.some(n=>!bad.has(n)):undefined,read:async(i,s)=>{const live=nodes.filter(n=>!bad.has(n));if(!live.length)return null;const n=live[cursor++%live.length]!;try{await current(s);if(!ticket.peerGrant)return null;const b=await peers.chunk(n,i,ticket.peerGrant,s);if(createHash('sha256').update(b).digest('hex')!==chunks?.[i])throw Error('Incorrect peer chunk');return b;}catch{bad.add(n);return null;}}}:undefined);
    }
    if (input.redistributionConfirmed !== true) throw new Error('发布前请确认你有权分发所选扩展');
    const source = installed(projectDir, input)[0];
    if (!source) throw new Error('扩展已移除，请重新选择');
    const metadata = publicationDisplay(source), name = publicationName(metadata), requirements = executionRequirements.parse(input.requirements);
    const notes = z.string().max(10000).parse(input.notes);
    distributionManifest.parse({ schemaVersion: 2, id: 'publisher/package', extensionId: source.id, kind: source.kind,
      version: input.version, entry: packageEntries[source.kind], name, requirements });
    if ((source.kind === 'app' || source.kind === 'plugin') && source.version !== input.version) throw new Error('发布版本必须与扩展清单版本一致，请先更新成品版本');
    let item;
    if (input.packageId) {
      item = await json('/publisher/packages/' + input.packageId, 'market:publish');
      if (!item || item.kind !== input.kind || (item.extension_id && item.extension_id !== source.id)) throw new Error('请选择自己发布且与所选扩展相符的商品');
    } else {
      const listing = listingInput.parse(input.listing);
      item = await json('/publisher/packages', 'market:publish', { extensionId: source.id, name, kind: source.kind,
        summary: publicationSummary(listing.summary) || publicationSummary(metadata.description) || name,
        description: listing.description?.trim() || '', sourceLocale: listing.sourceLocale, licenseMode: listing.licenseMode });
    }
    const manifest = distributionManifest.parse({ schemaVersion: 2, id: item.publisher_slug + '/' + item.slug, extensionId: source.id,
      kind: source.kind, version: input.version, entry: packageEntries[source.kind],
      name, description: item.summary, requirements });
    const previous = await json('/publisher/packages/' + item.id + '/releases?version=' + encodeURIComponent(manifest.version), 'market:publish');
    if (previous.items.some((release: any) => release.manifest?.extensionId && release.manifest.extensionId !== source.id)) throw new Error('所选扩展与已发布版本的标识不一致');
    let release = previous.items.find((release: any) => release.version === manifest.version && release.status !== 'rejected');
    if (release?.status === 'validating') throw new Error(input.locale === 'en'
      ? 'The store is still receiving or validating this version. Refresh its status before retrying.'
      : '商城仍在接收或校验这个版本，请刷新状态后再试。');
    if (release && release.status !== 'draft') throw new Error(input.locale === 'en'
      ? 'This version is already reserved. Refresh the status to see the result.'
      : '此版本号已被使用，请刷新状态查看结果。');
    const archive = join(temporary, 'archive.zip');
    const packaged = await (async () => {
      if (!source.workspaceThemeKey) return packExtension(source.path, archive, manifest, signal, input.contents);
      const theme = workspaceLibrary()?.exportTheme(source.workspaceThemeKey);
      if (!theme) throw new Error('主题已移除或资源已损坏，请重新安装');
      const { stream, ...stats } = writeWorkspaceThemeZip(theme, manifest);
      await pipeline(stream, createWriteStream(archive, { flags: 'wx', mode: 0o600 }), { signal });
      return stats;
    })();
    const size = (await stat(archive)).size;
    const downloadLimit = source.kind === 'theme' ? workspaceThemeZipLimit : 256 * 1024 * 1024;
    const limit = Number.isSafeInteger(previous.maxUploadBytes) && previous.maxUploadBytes > 0
      ? Math.min(downloadLimit, previous.maxUploadBytes) : downloadLimit;
    if (size > limit) {
      const mib = (bytes: number) => (bytes / 1048576).toFixed(2);
      throw new Error(input.locale === 'en'
        ? `The ZIP is ${mib(size)} MiB. The limit is ${mib(limit)} MiB. Try a light package or reduce other assets.`
        : `压缩包为 ${mib(size)} MiB，超过 ${mib(limit)} MiB 的上限。可改选轻量包或精简其他资源后重试。`);
    }
    if (!(previous.hasManifest ?? previous.items.some((release: any) => release.manifest))) {
      const icon = await publicationIcon(source);
      if (icon) await json('/publisher/packages/' + item.id + '/media', 'market:publish', { kind: 'logo', contentBase64: icon, ifMissing: true });
    }
    if (!release) {
      const path = '/publisher/packages/' + item.id + '/releases';
      // Paid/identity packages register asynchronously. Wait briefly without repeatedly attempting a write.
      for (let attempt = 0; item.license_mode !== 'free' && !item.product_registered && attempt < 4; attempt++) {
        await delay(400 * (attempt + 1), undefined, { signal });
        item = await json('/publisher/packages/' + item.id, 'market:publish');
      }
      release = await json(path, 'market:publish', { version: manifest.version, notes });
    }
    const boundary = 'pinory-' + createHash('sha256').update(temporary).digest('hex');
    const submitted = await uploadRelease(archive, size, boundary, input.locale, signal, init =>
      open('/publisher/releases/' + release.id + '/archive', 'market:publish', init));
    return { ...submitted, packageId: item.id, archiveBytes: size, maxUploadBytes: limit,
      files: packaged.files, expandedBytes: packaged.expandedBytes };
  } catch (error) {
    if (input.action === 'install') throw installStorageError(error, input.locale) ?? error;
    throw error;
  } finally { operations.delete(key); if (temporary) await rm(temporary, { recursive: true, force: true, maxRetries: 2 }); }
}
