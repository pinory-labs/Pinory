import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, readdirSync, lstatSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import { distributionManifest, executionRequirements, packageEntries, type PackageKind } from '../../../resources/extension-runtime/package-contract.ts';
import type { PackageOperation, PackagePreview } from '../../../resources/extension-runtime/service-contract.ts';
import { agentDir, resourceSkillsDir } from '../paths.ts';
import { workspaceThemeName, workspaceThemeZipLimit } from '../../../resources/extension-runtime/workspace-theme.ts';
import { readWorkspaceThemeArchive } from '../../../resources/extension-runtime/workspace-theme-archive.ts';
import { resolveWorkspaceThemeAccess, workspacePresentationForProject } from '../control-plane/workspace-presentation.ts';
import { controlPlane } from '../control-plane/index.ts';
import { readProjectSecuritySettings } from '../project-store.ts';
import { extensionInstallations } from '../extension-installations.ts';
import { readAppManifest } from '../apps/manifest.ts';
import { compileDisplayCatalog } from '../extension-display-catalog.ts';
import { readPluginManifest } from '../plugin-manifest.ts';
import { previewResourceImport, readResourceOrigin } from '../resource-import.ts';
import { declaredIdentity } from '../installation-identity.ts';
import { importManagedResource } from '../extension-lifecycle-coordinator.ts';
import { serviceAccounts } from './index.ts';
import { projectExecutionTarget, resolveProjectExecutionTarget, checkExecutionRequirements, requireExecutionRequirements } from './execution.ts';
import { assessReleaseGroups } from './release-compatibility.ts';
import { packExtension, unpackExtension, inspectPackageFiles, releaseEnvironment, sourceDigest } from './package-codec.ts';
import { writeWorkspaceThemeZip, themeDigest } from './workspace-theme-zip.ts';
import { rememberPublication, takePublication, type PublicationPlan } from './publication-plans.ts';
import { readMarketRange, readServiceJson } from './http.ts';
import { installStorageError } from './package-space.ts';
import { currentRequestIdentity } from '../request-identity.ts';
import type { InstalledWorkspaceTheme } from '../../shared/workspace-presentation.ts';
import { publicationIcon, publicationName, publicationSummary, skillPublicationMetadata, type PublishableSource } from './publishing-source.ts';
import { uploadRelease } from './release-upload.ts';
import { deliverySummary } from '../../../resources/extension-runtime/linux-release.ts';

type SourceRef = Pick<PublishableSource, 'kind' | 'scope' | 'workspaceThemeKey'> & { extensionId: string };
function workspaceLibrary(projectDir: string) {
  const identity = currentRequestIdentity();
  if (!identity?.userId) return;
  const access = resolveWorkspaceThemeAccess(controlPlane().identity.managed, identity, readProjectSecuritySettings(projectDir).executionMode);
  return workspacePresentationForProject({ userId: identity.userId, deviceId: `publish:${projectDir}` }, projectDir, access);
}
function installed(projectDir: string, ref?: SourceRef): PublishableSource[] {
  if (ref?.kind === 'theme') {
    if (ref.scope !== 'workspace' || !/^(?:global|project)\/[a-z][a-z0-9-]{0,47}$/.test(ref.workspaceThemeKey ?? '')) return [];
    const entry = workspaceLibrary(projectDir)?.readTheme(ref.workspaceThemeKey!);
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
      const iconViews = views.sort((a, b) => Number(b.id === manifest.id) - Number(a.id === manifest.id));
      items.push({ ...item, kind, id: ref ? declaredIdentity(item.path, kind, manifest.id) : manifest.id, name: manifest.name?.trim() || views[0]?.label || manifest.id, version: manifest.version,
        description: manifest.description, iconViews, icon: kind === 'plugin' ? manifest.uiPanels[0]?.icon : undefined });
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
  return ref ? items : [...items, ...workspaceSources(projectDir)];
}
function workspaceSource({ theme, key, version }: InstalledWorkspaceTheme): PublishableSource {
  return {
    id: theme.id, name: workspaceThemeName(theme), kind: 'theme', scope: 'workspace', path: '',
    workspaceThemeKey: key, version,
  };
}
function workspaceSources(projectDir: string): PublishableSource[] {
  return (workspaceLibrary(projectDir)?.listThemes() ?? []).flatMap(entry => entry.theme ? [workspaceSource(entry)] : []);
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
type PublicationAccess = { caller: string; authorizePublish(sourceId: string): Promise<void> };

function publicationSource(project: string, ref: SourceRef) {
  const candidates = installed(project, ref);
  if (candidates.length !== 1) throw new Error(candidates.length ? '存在多个同名扩展，请确认发布来源' : '扩展已移除，请重新选择');
  return candidates[0];
}

async function preparePublication(project: string, input: Extract<PackageOperation, { action: 'preparePublish' }>, caller: string) {
  const { signal, sourceId, packageId, kind, scope, extensionId, workspaceThemeKey, version } = input;
  const binding = serviceAccounts().publicationBinding(sourceId);
  const source = publicationSource(project, input);
  const contents: 'light' | 'bundled' = input.contents === 'bundled' ? 'bundled' : 'light';
  const name = publicationName(publicationDisplay(source));
  if (kind === 'app') await publicationIcon(source);
  if (Boolean(packageId) === Boolean(input.listing)) throw new Error('Choose an existing package or supply a new listing.');
  if (!packageId && !input.listing?.licenseMode) throw new Error('Choose a license mode for the new listing.');
  const destination = packageId ? { packageId: z.uuid().parse(packageId),
    releaseLicenseMode: z.enum(['free','identity','licensed']).optional().parse(input.releaseLicenseMode) } : { listing: listingInput.parse(input.listing) };
  const notes = z.string().max(10000).parse(input.notes);
  const review = z.object({ id: z.uuid(), status: z.enum(['draft', 'rejected']) }).optional().parse(input.review);
  const entry = packageEntries[kind];
  const inventory = kind !== 'theme' ? await inspectPackageFiles(source.path, signal, contents) : undefined;
  const prior = inventory && previousPublication(source.path);
  const inferred = input.requirements === undefined && !prior;
  const requirements = executionRequirements.parse(input.requirements ?? prior?.requirements ?? (inventory
    ? await releaseEnvironment(source.path, inventory, { kind, entry }, () => resolveProjectExecutionTarget(project, undefined, true), signal)
    : { version: 1, environments: [{ modes: ['host-unrestricted', 'project-isolated'], platforms: ['win32', 'darwin', 'linux'] }] }));
  const manifest = distributionManifest.parse({ schemaVersion: 2, id: 'publisher/package', extensionId: source.id, kind, version, entry, name, requirements });
  let digest: string, measuredBytes = 0, delivery, files: number;
  if (inventory) {
    const packed = await packExtension(source.path, undefined, manifest, signal, contents, inventory);
    digest = packed.digest!;
    measuredBytes = packed.measuredBytes!;
    delivery = deliverySummary(packed.coverage, packed.expandedBytes, packed.dependencyBytes);
    files = packed.files;
  } else {
    const theme = workspaceThemeKey && workspaceLibrary(project)?.exportTheme(workspaceThemeKey);
    if (!theme) throw new Error('主题已移除或资源已损坏，请重新安装');
    const zip = writeWorkspaceThemeZip(theme, manifest);
    digest = themeDigest(theme);
    files = zip.files;
    await pipeline(zip.stream, new Writable({ write(bytes, _, done) { measuredBytes += bytes.length; done(); } }), { signal });
  }
  if (measuredBytes > Math.min(kind === 'theme' ? workspaceThemeZipLimit : 256 * 1024 * 1024,
    z.number().int().positive().optional().parse(input.maxUploadBytes) ?? Infinity)) throw new Error('ZIP exceeds the package size limit.');
  const publication = { action: 'publish' as const, sourceId, kind, scope, extensionId, workspaceThemeKey, version, requirements, notes, contents, ...destination };
  const plan = rememberPublication(project, caller, { publication, binding, digest, review });
  return { ...plan, name, requirements, inferred, measurement: { measuredBytes, delivery }, totalFiles: files,
    files: inventory?.entries.slice(0, 30).map(({ name, size }) => ({ name, size })), excluded: inventory?.omitted.slice(0, 30) };
}

/** Signed packages only. Staging is private, bounded, and always removed; the existing installer owns rollback. */
export async function manageServicePackage(projectDir: string, operation: PackageOperation, access?: PublicationAccess): Promise<unknown> {
  if (operation.action === 'preparePublish') {
    if (!access) throw new Error('Missing publication context');
    return preparePublication(projectDir, operation, access.caller);
  }
  let plan: PublicationPlan | undefined;
  let input: Exclude<PackageOperation, { action: 'preparePublish' | 'submit' }>;
  if (operation.action === 'submit') {
    if (!access || operation.redistributionConfirmed !== true) throw new Error('Confirm distribution rights and submission first.');
    plan = takePublication(projectDir, access.caller, operation.planId);
    await access.authorizePublish(plan.publication.sourceId);
    input = { ...plan.publication, redistributionConfirmed: true, signal: operation.signal } as Extract<PackageOperation, { action: 'publish' }>;
  } else if (operation.action === 'preview' || operation.action === 'measure' || operation.action === 'publish') {
    // Keep direct storefront calls and Agent plans on the same default. Local exports have their own policy.
    input = { ...operation, contents: operation.contents ?? 'light' };
  } else input = operation;
  if (input.action === 'installed') return { items: installed(projectDir).map(({ id, name, kind, scope, version, workspaceThemeKey, path }) => {
    const origin = workspaceThemeKey ? workspaceLibrary(projectDir)?.themeOrigin(workspaceThemeKey)
      : scope === 'project' ? readResourceOrigin(path) : undefined;
    return { id, name, kind, scope, version, workspaceThemeKey,
      origin: origin && { marketUrl: origin.marketUrl, packageId: origin.packageId } };
  }), target: projectExecutionTarget(projectDir) };
  if (input.action === 'compatibility') return checkExecutionRequirements(executionRequirements.parse(input.requirements), projectDir);
  if (input.action === 'compatibilityBatch') return assessReleaseGroups(input.groups, projectDir);
  if (input.action === 'measure') {
    const source = publicationSource(projectDir, input);
    if (source.kind === 'theme') throw new Error('请选择已安装的应用、插件或技能');
    if (source.kind === 'app') await publicationIcon(source);
    const manifest = distributionManifest.parse({ schemaVersion: 2, id: 'publisher/package', extensionId: source.id,
      kind: source.kind, version: input.version, entry: packageEntries[source.kind], name: publicationName(publicationDisplay(source)),
      requirements: executionRequirements.parse(input.requirements) });
    // The store assigns the final publisher/package identity on submission.
    const result = await packExtension(source.path, undefined, manifest, input.signal, input.contents);
    return { measuredBytes: result.measuredBytes, delivery: deliverySummary(result.coverage, result.expandedBytes, result.dependencyBytes) };
  }
  if (input.action === 'preview') {
    const source = publicationSource(projectDir, input);
    const themeFiles = source.workspaceThemeKey ? workspaceLibrary(projectDir)?.themeFiles(source.workspaceThemeKey) : undefined;
    if (source.workspaceThemeKey && !themeFiles) throw new Error('主题已移除，请重新选择');
    const inventory = themeFiles ? undefined : await inspectPackageFiles(source.path, input.signal, input.contents);
    const preview = themeFiles ? { entries: themeFiles, files: themeFiles.length,
      bytes: themeFiles.reduce((total, file) => total + file.size, 0), omitted: [] }
      : inventory!;
    const previous = source.workspaceThemeKey ? undefined : previousPublication(source.path);
    const target = projectExecutionTarget(projectDir);
    const metadata = publicationDisplay(source), iconBase64 = await publicationIcon(source);
    return { source: { id: source.id, name: publicationName(metadata), kind: source.kind, scope: source.scope, version: source.version, workspaceThemeKey: source.workspaceThemeKey,
      summary: publicationSummary(metadata.description) || undefined, iconBase64 },
      files: preview.entries.slice(0, 200).map(item => ({ name: item.name, size: item.size })), totalFiles: preview.files,
      totalBytes: preview.bytes, dependencyBytes: 'dependencyBytes' in preview ? preview.dependencyBytes : 0,
      excluded: preview.omitted, requirements: previous?.requirements ?? (inventory && await releaseEnvironment(source.path, inventory,
        { kind: source.kind, entry: packageEntries[source.kind] }, undefined, input.signal)),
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
    const assertBinding = () => {
      if (plan && accounts.publicationBinding(plan.publication.sourceId) !== plan.binding)
        throw new Error('The publisher or store changed. Prepare a new publication plan.');
    };
    assertBinding();
    const signal = AbortSignal.any([AbortSignal.timeout(5 * 60_000), ...(input.signal ? [input.signal] : [])]);
    const open = async (path: string, scope: string, init: RequestInit = {}) => {
      const token = await accounts.destinationToken(accountId, market.resource, scope + ' licensing:read', projectDir);
      assertBinding();
      return fetch(new URL(market.resource + path), {
        ...init, redirect: 'error', signal: init.signal ?? signal,
        headers: { ...init.headers, authorization: 'Bearer ' + token },
      });
    };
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
        const library = workspaceLibrary(projectDir);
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
    const source = publicationSource(projectDir, input);
    const metadata = publicationDisplay(source), name = publicationName(metadata), requirements = executionRequirements.parse(input.requirements);
    const notes = z.string().max(10000).parse(input.notes);
    distributionManifest.parse({ schemaVersion: 2, id: 'publisher/package', extensionId: source.id, kind: source.kind,
      version: input.version, entry: packageEntries[source.kind], name, requirements });
    if ((source.kind === 'app' || source.kind === 'plugin') && source.version !== input.version) throw new Error('发布版本必须与扩展清单版本一致，请先更新成品版本');
    const icon = await publicationIcon(source);
    const inventory = plan && !source.workspaceThemeKey ? await inspectPackageFiles(source.path, signal, input.contents) : undefined;
    const theme = source.workspaceThemeKey ? workspaceLibrary(projectDir)?.exportTheme(source.workspaceThemeKey) : undefined;
    if (source.workspaceThemeKey && !theme) throw new Error('主题已移除或资源已损坏，请重新安装');
    const checkDigest = (actual: string | undefined) => {
      if (plan && plan.digest !== actual) throw new Error('Package contents changed. Run store.publish_preview again.');
    };
    if (plan && theme) checkDigest(themeDigest(theme));
    let item;
    if (input.packageId) {
      item = await json('/publisher/packages/' + input.packageId, 'market:publish');
      if (!item || item.kind !== input.kind || (item.extension_id && item.extension_id !== source.id)) throw new Error('请选择自己发布且与所选扩展相符的商品');
    } else {
      const listing = listingInput.parse(input.listing);
      if (inventory) checkDigest(await sourceDigest(inventory, signal));
      item = await json('/publisher/packages', 'market:publish', { extensionId: source.id, name, kind: source.kind,
        summary: publicationSummary(listing.summary) || publicationSummary(metadata.description) || name,
        description: listing.description?.trim() || '', sourceLocale: listing.sourceLocale, licenseMode: listing.licenseMode });
    }
    const manifest = distributionManifest.parse({ schemaVersion: 2, id: item.publisher_slug + '/' + item.slug, extensionId: source.id,
      kind: source.kind, version: input.version, entry: packageEntries[source.kind],
      name, description: item.summary, requirements });
    const previous = await json('/publisher/packages/' + item.id + '/releases?version=' + encodeURIComponent(manifest.version), 'market:publish');
    const current = previous.items.find((row: { version: string }) => row.version === manifest.version);
    if (plan && (current?.id !== plan.review?.id || current?.status !== plan.review?.status))
      throw new Error('The release status changed. Check the release before preparing a new plan.');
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
      if (!theme) {
        const packed = await packExtension(source.path, archive, manifest, signal, input.contents, inventory);
        checkDigest(packed.digest);
        return packed;
      }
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
    // App icons belong to the reviewed archive, not the editable listing.
    if (source.kind !== 'app' && icon && !previous.hasManifest) {
      await json('/publisher/packages/' + item.id + '/media', 'market:publish', { kind: 'logo', contentBase64: icon, ifMissing: true });
    }
    const mode = z.enum(['free','identity','licensed']).parse(input.packageId ? input.releaseLicenseMode ?? item.license_mode : item.license_mode);
    if (!release) {
      const path = '/publisher/packages/' + item.id + '/releases';
      release = await json(path, 'market:publish', { version: manifest.version, notes, licenseMode: mode });
    }
    const boundary = 'pinory-' + createHash('sha256').update(temporary).digest('hex');
    const submitted = await uploadRelease(archive, size, boundary, input.locale, signal, init =>
      open('/publisher/releases/' + release.id + '/archive', 'market:publish', { ...init, headers: { ...init.headers, 'x-pinory-license-mode': mode } }));
    return { ...submitted, sourceId: input.sourceId, version: input.version, contents: input.contents, packageId: item.id, archiveBytes: size, maxUploadBytes: limit,
      files: packaged.files, expandedBytes: packaged.expandedBytes };
  } catch (error) {
    if (input.action === 'install') throw installStorageError(error, input.locale) ?? error;
    throw error;
  } finally { operations.delete(key); if (temporary) await rm(temporary, { recursive: true, force: true, maxRetries: 2 }); }
}
