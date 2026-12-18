import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createAppClient, type AppHostContext } from '../../../extension-runtime/app-client.ts';
import { marketSources, type MarketSources } from '../sources.ts';
import type { Compatibility, DistributionManifest } from '../../../extension-runtime/package-contract.ts';
import { Publisher } from './Publisher.tsx';
import { requirementsLabel } from './Requirements.tsx';
import { ProductIcon, ProductMedia, type ProductImage } from './Media.tsx';
import { Offers } from './Offers.tsx';
import { Series } from './Series.tsx';
import {Discovery,Community,type Query} from './Discovery.tsx';
import { BotCatalog } from './BotCatalog.tsx';
import { StoreLanguage, storeLanguage, useStoreText } from './store-language.tsx';
import './style.css';

let host: AppHostContext | undefined;
const subscribers = new Set<() => void>();
const updateHost = (context: AppHostContext) => { host = context; for (const fn of subscribers) fn(); };
const client = createAppClient({ name: 'pinory-store', init: updateHost, changed: updateHost });
// App documents have opaque origins. Keep view preferences within this live
// document instead of relying on browser storage that the sandbox forbids.
const viewPreferences = new Map<string, { query?: string; kind?: string; source?: string }>();
import { DeliveryDetails, type Delivery } from './DeliveryDetails.tsx';
type Release = { id: string; version: string; notes: string; size_bytes: number; manifest: DistributionManifest; delivery?: Delivery; compatibility?: Compatibility; compatibleCoreVersions?: string[] };
type Item = { id: string; name: string; summary: string; description?: string; kind: string; publisher: string; version: string; license_mode: string; account_issuer?: string; logo_id?: string; manifest: DistributionManifest; compatibility?: Compatibility; releases?: Release[]; media?: ProductImage[] };
type Installed = { id: string; kind: string; scope: string; version?: string; origin?: { marketUrl: string; packageId: string } };
const kinds = ['app', 'plugin', 'skill', 'theme', 'bot'] as const;
function LoadingStore() {
  const { text } = useStoreText();
  return <div className="empty" role="status">{text('connecting')}</div>;
}
function Store() {
  const context = useSyncExternalStore(fn => { subscribers.add(fn); return () => { subscribers.delete(fn); }; }, () => host);
  const locale = storeLanguage(context?.locale);
  return <StoreLanguage.Provider value={locale}>
    <StoreDocument />
    {context ? <Catalog key={context.project.id + ':' + context.instanceId} context={context} /> : <LoadingStore />}
  </StoreLanguage.Provider>;
}
function StoreDocument() {
  const { locale, text } = useStoreText();
  useEffect(() => { document.documentElement.lang = locale; document.title = text('store'); }, [locale, text]);
  return null;
}
function Catalog({ context }: { context: AppHostContext }) {
  const { locale, text } = useStoreText();
  const reasonSeparator = locale === 'zh-CN' ? '；' : '; ';
  const storageKey = 'market:' + context.project.id + ':' + context.instanceId;
  const [saved] = useState(() => viewPreferences.get(storageKey) ?? {});
  const [discovery, setDiscovery] = useState<MarketSources & { revision: number; updating?: boolean; error?: string }>({ revision: -1, items: [] }), [source, setSource] = useState('');
  const [query, setQuery] = useState(String(saved.query ?? '')), [search, setSearch] = useState(String(saved.query ?? '')), [preferredKind, setKind] = useState(String(saved.kind ?? 'app'));
  const [offset, setOffset] = useState(0), [compatibleOnly, setCompatibleOnly] = useState(false);
  const [filters,setFilters]=useState<Query>({});
  const [items, setItems] = useState<MarketItem[]>([]), [detail, setDetail] = useState<MarketItem & {offset?:number; nextOffset?:number|null}>(), [installed, setInstalled] = useState<Installed[]>();
  const [loading, setLoading] = useState(false), [detailLoading, setDetailLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null), [catalogAttempt, retryCatalog] = useState(0);
  const [error, setError] = useState(''), [publishing, setPublishing] = useState(false), [busy, setBusy] = useState(false), [revision, setRevision] = useState(0);
  const [result, setResult] = useState<'themeUpdated' | 'themeInstalled' | 'extensionUpdated' | 'extensionInstalled'>();
  const [update, setUpdate] = useState<string>();
  const sources = discovery.items, sourcesRefreshing = discovery.revision !== revision;
  const sourcesLoading = sourcesRefreshing && !sources.length;
  const preferredSource = useRef(saved.source);
  const selectedSource = sources.find(s => s.id === source);
  const kind = preferredKind === 'bot' && !selectedSource?.botCatalog ? 'app' : preferredKind;
  const detailRequest = useRef<AbortController | undefined>(undefined), operation = useRef<AbortController | undefined>(undefined);
  useEffect(() => { if (context.navigation?.action === 'publish') setPublishing(true); }, [context.navigation?.revision]);
  useEffect(() => { viewPreferences.set(storageKey, { query: search, kind, source }); }, [storageKey, search, kind, source]);
  const listChanged = useRef(false);
  const request = async (body: any, signal?: AbortSignal) => {
    const result = await client.request<any>('market', { sourceId: source, ...body }, { signal });
    if (body.action === 'favorite' || body.action === 'rating') listChanged.current = true;
    return result;
  };
  const backToCatalog = () => {
    setDetail(undefined); setUpdate(undefined);
    if (listChanged.current) { listChanged.current = false; retryCatalog(n => n + 1); }
  };
  useEffect(() => {
    const controller = new AbortController(); setError('');
    const read = (awaitDelegations = false) => client.request<unknown>('market',
      { action: 'sources', awaitDelegations, refresh: revision > 0 && !awaitDelegations, retryDelegations: revision > 0 }, { signal: controller.signal }).then(marketSources);
    const show = (listing: MarketSources, updating: boolean) => {
      if (controller.signal.aborted) return;
      const { items } = listing;
      setDiscovery({ revision, ...listing, updating });
      setSource(current => items.find(item => item.id === preferredSource.current)?.id
        ?? items.find(item => item.id === current)?.id ?? items[0]?.id ?? '');
    };
    void read().then(async listing => {
      show(listing, listing.connected !== false);
      if (controller.signal.aborted || listing.connected === false) return;
      try { show(await read(true), false); }
      catch (error) {
        if (!listing.items.length) throw error;
        show(listing, false);
      }
    }).catch(e => { if (!controller.signal.aborted) { setDiscovery({ revision, items: [], connected: false, error: e.message }); setSource(''); } });
    return () => controller.abort();
  }, [revision]);
  // Installed extensions depend on the project, not on the marketplace, query or page.
  useEffect(() => {
    const controller = new AbortController();
    client.request<{ items: Installed[] }>('market', { action: 'installed' }, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setInstalled(result.items); })
      .catch(() => { /* Browsing remains available if local inventory cannot be read. */ });
    return () => controller.abort();
  }, [revision]);
  useEffect(() => {
    detailRequest.current?.abort();
    setCatalogError(null);
    if (sourcesLoading) return;
    if (!source || kind === 'bot') { setItems([]); setDetail(undefined); setUpdate(undefined); setLoading(false); return; }
    const controller = new AbortController(); setLoading(true); setError(''); setDetail(undefined); setUpdate(undefined);
    client.request<{ items: Item[] }>('market', { action: 'catalog', sourceId: source, q: search, kind, offset,locale,...filters }, { signal: controller.signal })
      .then(catalog => { if (!controller.signal.aborted) setItems(catalog.items); })
      .catch(e => { if (!controller.signal.aborted) { setItems([]); setCatalogError(e instanceof Error ? e.message : ''); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [source, search, kind, offset, sourcesLoading, catalogAttempt, revision,filters,locale]);
  const show = async (item: Pick<Item,'id'>, offset=0) => {
    detailRequest.current?.abort(); const controller = new AbortController(); detailRequest.current = controller;
    setDetailLoading(true); setError(''); setResult(undefined);
    try {
      const r = await request({ action: 'detail', packageId: item.id,offset,locale }, controller.signal) as MarketItem;
      if (!controller.signal.aborted) setDetail(r);
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : text('extensionUnavailable')); }
    finally { if (!controller.signal.aborted) setDetailLoading(false); }
  };
  useEffect(() => () => { detailRequest.current?.abort(); operation.current?.abort(); }, []);
  const install = async (release: Release, overwrite: boolean) => {
    if (operation.current || !detail) return;
    const controller = new AbortController(); operation.current = controller; setBusy(true); setError(''); setResult(undefined);
    try {
      const result = await request({ action: 'install', packageId: detail.id, releaseId: release.id, overwrite, locale }, controller.signal);
      setResult(result.workspaceTheme ? (overwrite ? 'themeUpdated' : 'themeInstalled')
        : (overwrite ? 'extensionUpdated' : 'extensionInstalled')); setUpdate(undefined);
    } catch (e) { setError(controller.signal.aborted ? text('installCancelled') : e instanceof Error ? e.message : text('installFailed')); }
    finally {
      operation.current = undefined; setBusy(false);
      try { setInstalled((await request({ action: 'installed' })).items); } catch { /* Keep the installation result visible when the host disconnects. */ }
    }
  };
  const visible = compatibleOnly ? items.filter(item => item.compatibility?.status === 'compatible') : items;
  const categories = kinds.filter(id => id !== 'bot' || selectedSource?.botCatalog).map(id => <button key={id} className={kind === id ? 'active' : ''} onClick={() => { setOffset(0); setKind(id); }}>{text(id)}</button>);
  return <main><header><strong>{text('store')}</strong>{sources.length > 1 && <select aria-label={text('selectStore')} disabled={busy} value={source} onChange={e => { setOffset(0); preferredSource.current = e.target.value; setSource(e.target.value); }}>{sources.map(s => <option key={s.id} value={s.id}>{sources.some(other => other.id !== s.id && other.name === s.name) ? `${s.name} · ${s.accountName} (${new URL(s.issuer).host})` : s.name}</option>)}</select>}
    <form onSubmit={e => { e.preventDefault(); if (!busy) { setOffset(0); setSearch(query); setPublishing(false); } }}><input aria-label={text('searchExtensions')} placeholder={text('searchExtensions')} value={query} disabled={busy} onChange={e => setQuery(e.target.value)} /><button disabled={busy}>{text('search')}</button></form>
    {source && <button disabled={busy} onClick={() => setPublishing(!publishing)}>{text(publishing ? 'browse' : 'myReleases')}</button>}<button aria-label={text('refreshSources')} disabled={busy || sourcesRefreshing} onClick={() => setRevision(r => r + 1)}>{text('refresh')}</button></header>
    {selectedSource && <p className="identity">{selectedSource.name}</p>}
    {error && <p role="alert" className="error">{error}</p>}{result && <p role="status">{text(result)}</p>}
    {busy && <div className="installation" role="status"><span>{text('installing')}</span><button onClick={() => operation.current?.abort()}>{text('cancel')}</button><progress aria-label={text('installProgress')} /></div>}
    {sourcesLoading || discovery.updating && !sources.length ? <div className="empty" role="status">{text('readingSources')}</div>
      : discovery.error ? <div className="empty" role="alert"><h2>{text('sourcesFailed')}</h2><p>{discovery.error}</p><button onClick={() => setRevision(r => r + 1)}>{text('retry')}</button></div>
      : !sources.length ? <div className="empty"><h2>{text('noSources')}</h2>{discovery.connected === undefined ? null : discovery.connected
        ? <p>{text('connectedNoSources')}</p>
        : <><p>{text('noSourcesHint')}</p><p>{text('connectHint')}</p></>}</div>
      : publishing ? <Publisher key={source + ':' + (context.navigation?.revision ?? 0)} request={request} accountUrl={selectedSource?.issuer} marketId={selectedSource?.id.split(':').at(-1)} close={() => setPublishing(false)} selection={context.navigation?.action === 'publish' ? context.navigation : undefined} />
      : kind === 'bot' && selectedSource?.botCatalog ? <><nav>{categories}</nav>
          <BotCatalog key={source + '|' + search} search={search} issuer={selectedSource.issuer} request={request} /></>
      : loading || detailLoading ? <div className="empty" role="status">{text('loadingExtensions')}</div>
      : catalogError !== null ? <div className="empty" role="alert"><h2>{text('catalogFailed')}</h2>
        <p>{!catalogError || /^(?:fetch failed|failed to fetch|networkerror when attempting to fetch resource\.?)$/i.test(catalogError)
          ? text('catalogConnectionHint') : catalogError}</p><button onClick={() => retryCatalog(n => n + 1)}>{text('retry')}</button></div>
      : detail ? <article><button disabled={busy} onClick={backToCatalog}>{text('back')}</button><div className="listing-heading detail-heading"><ProductIcon name={detail.name} packageId={detail.id} mediaId={detail.media?.find(item => item.kind === 'logo')?.id} request={request} /><div><h1>{detail.name}</h1><p className="identity">{detail.publisher} · {text(detail.license_mode === 'licensed' ? 'licenseRequired' : 'free')}</p></div></div>{detail.summary !== detail.name && <p>{detail.summary}</p>}{detail.description && <p className="description">{detail.description}</p>}
        {detail.original && <details><summary>{detail.translation==='machine' && text('machineTranslation')+' · '}{text('originalListing')}</summary>
          <strong>{detail.original.name}</strong><p>{detail.original.summary}</p><p className="description">{detail.original.description}</p></details>}
        {detail.media?.some(item => item.kind === 'screenshot') && <div className="product-gallery">{detail.media.filter(item => item.kind === 'screenshot').map(item => <ProductMedia key={item.id} item={item} packageId={detail.id} request={request} />)}</div>}
        {detail.license_mode === 'licensed' && <Offers key={source + ':' + detail.id} packageId={detail.id} issuer={detail.account_issuer} request={request} />}
        <Series key={source+':'+detail.id} id={detail.id} disabled={busy} request={request} open={show}/>
        <Community key={'community:'+source+detail.id} id={detail.id} request={request}/>
        {!installed && <p className="identity">{text('readingInstalled')}</p>}
        {detail.latest && <p className="identity">{text('newestVersion', { version: detail.latest })}{detail.recommended && ' · ' + text('recommendedVersion', { version: detail.recommended })}</p>}
        {detail.releases?.slice().sort((a, b) => Number(b.version === detail.recommended) - Number(a.version === detail.recommended)).map(release => {
          const theme = detail.kind === 'theme';
          const scoped = detail.kind === 'app' || detail.kind === 'plugin';
          const local = installed?.find(i => i.scope === (theme ? 'workspace' : 'project') && i.kind === detail.kind
            && (scoped ? i.origin?.marketUrl === selectedSource?.url && i.origin?.packageId === detail.id : i.id === release.manifest.extensionId));
          const conflict = local && (!local.origin || local.origin.marketUrl !== selectedSource?.url || local.origin.packageId !== detail.id);
          const same = local && !conflict && local.version === release.version;
          const preflight = release.compatibility?.archivePreflight === true;
          return <section key={release.id}><div className="row"><h3>{release.version}</h3><span className="identity">{Math.ceil(release.size_bytes / 1024)} KB{local && ' · ' + text('installedVersion', { version: local.version ?? text('localVersion') })}</span></div><p>{release.notes}</p>
            <p className="identity">{requirementsLabel(release.manifest.requirements, text)}</p>
            {!theme && (release.delivery ? <DeliveryDetails delivery={release.delivery}/> : <small>{text('unverifiedDelivery')}</small>)}
            {release.compatibleCoreVersions?.length ? <p className="identity">{text('compatibleHosts', { versions: release.compatibleCoreVersions.join(', ') })}</p> : null}
            {release.compatibility?.deviceChecks && <p className="identity">{text('deviceChecks', { capabilities: release.compatibility.deviceChecks.join(reasonSeparator) })}</p>}
            {release.compatibility?.status !== 'compatible' && <p className="error">{release.compatibility?.reasons?.join(reasonSeparator)}</p>}
            {conflict && <p className="error">{text(theme ? 'themeConflict' : 'extensionConflict')}</p>}
            <button disabled={busy || !installed || same || Boolean(conflict) || (!preflight && release.compatibility?.status !== 'compatible')} onClick={() => local ? setUpdate(release.id) : void install(release, false)}>{text(conflict ? 'sourceConflict' : same ? 'installed' : preflight ? local ? 'preflightReplace' : 'preflightInstall' : local ? 'replace' : theme ? 'installTheme' : 'installExtension')}</button>
            {update === release.id && <div className="update-confirm" role="group" aria-label={text('confirmUpdate')}><p>{text(theme ? 'replaceThemeNote' : 'replaceExtensionNote', { version: release.version })}</p><button disabled={busy} onClick={() => void install(release, true)}>{text('confirmReplace')}</button><button disabled={busy} onClick={() => setUpdate(undefined)}>{text('cancel')}</button></div>}
          </section>;
        })}
        <div className="row">
          {!!detail.offset && <button disabled={busy} onClick={()=>void show(detail,Math.max(0,detail.offset!-12))}>{text('previousVersions')}</button>}
          {detail.nextOffset!=null && <button disabled={busy} onClick={()=>void show(detail,detail.nextOffset!)}>{text('olderVersions')}</button>}
        </div></article>
      : <><nav>{categories}<label className="filter"><input type="checkbox" checked={compatibleOnly} onChange={e => setCompatibleOnly(e.target.checked)} />{text('compatibleOnly')}</label></nav>
        <Discovery key={source} query={filters} change={v=>{setOffset(0);setFilters(v);}} request={request}/>
        <div className="catalog">{visible.map(item => <button className="item" key={source + ':' + item.id} onClick={() => void show(item)}><ProductIcon name={item.name} packageId={item.id} mediaId={item.logo_id} request={request} /><div><strong>{item.name}</strong>{item.summary !== item.name && <p>{item.summary}</p>}<small>{item.translation==='machine' && text('machineTranslation')+' · '}{item.publisher} · {item.recommended ? text('recommendedVersion', { version: item.recommended }) : item.latest ?? item.version}{item.latest && item.recommended && item.latest !== item.recommended && ' · ' + text('newestVersion', { version: item.latest })}{item.compatibility?.status !== 'compatible' && ' · ' + (item.compatibility?.reasons?.join(reasonSeparator) ?? text('checkNeeded'))}</small></div><span>{text(item.license_mode === 'licensed' ? 'licenseRequired' : 'free')}</span></button>)}</div>
        {!visible.length && <p className="empty">{text(compatibleOnly && items.length ? 'incompatiblePage' : 'noExtensions')}</p>}
        {(offset > 0 || items.length === 30) && <div className="pagination"><button disabled={!offset} onClick={() => setOffset(n => n - 30)}>{text('previous')}</button><span>{text('page', { number: offset / 30 + 1 })}</span><button disabled={items.length < 30} onClick={() => setOffset(n => n + 30)}>{text('next')}</button></div>}
      </>}
  </main>;
}
type MarketItem = Item & { recommended?: string; latest?: string;translation?:string;original?:{name:string;summary:string;description:string} };
createRoot(document.getElementById('app')!).render(<Store />);
