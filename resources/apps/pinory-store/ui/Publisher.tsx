import { useEffect, useRef, useState } from 'react';
import { DeliveryDetails, type Delivery } from './DeliveryDetails.tsx';
import { Requirements } from './Requirements.tsx';
import { allTargets, editRequirements, emptyGroup, releaseRequirements, type PublishDraft } from './release-targets.ts';
import type { PackageListing, PackagePreview, PackageSource } from '../../../extension-runtime/service-contract.ts';
import { ProductIcon, ProductMedia, type ProductImage } from './Media.tsx';
import { useStoreText } from './store-language.tsx';

export type MarketRequest = (body: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;
type Listing = { id: string; extension_id?: string; kind: string; name: string; summary: string; description: string; status: string; product_id: string; license_mode: NonNullable<PackageListing['licenseMode']> };
const releaseLabels = {
  draft: 'releaseDraft', validating: 'releaseValidating', review: 'releaseReview',
  approved: 'releaseApproved', published: 'releasePublished', superseded: 'releaseSuperseded', revoked: 'releaseRevoked',
} as const;
type ReleaseRecord = { id: string; version: string; status: keyof typeof releaseLabels | 'rejected'; review_note?: string };
const key = (item: PackageSource) => item.scope + ':' + item.kind + ':' + item.id + (item.workspaceThemeKey ? ':' + item.workspaceThemeKey : '');
const scopes = { project: 'currentProject', global: 'global', system: 'builtIn', workspace: 'themeLibrary' } as const;
export function Publisher({ request, close, selection, accountUrl, marketId }: { request: MarketRequest; close: () => void; selection?: Record<string, unknown>; accountUrl?: string; marketId?: string }) {
  const { locale, text } = useStoreText();
  const [ready, setReady] = useState(false), [items, setItems] = useState<Listing[]>([]), [installed, setInstalled] = useState<PackageSource[]>([]);
  const [selected, setSelected] = useState(''), [source, setSource] = useState(''), [version, setVersion] = useState(''), [notes, setNotes] = useState('');
  const [license, setLicense] = useState<NonNullable<PackageListing['licenseMode']>>('free');
  const [listingSummary, setListingSummary] = useState<string>(), [listingDescription, setListingDescription] = useState('');
  const [sourceLocale,setSourceLocale] = useState('');
  const [draft, setDraft] = useState<PublishDraft>({ version: 1, groups: [emptyGroup()] }), [preview, setPreview] = useState<PackagePreview>(), [confirmed, setConfirmed] = useState(false);
  const requirements = releaseRequirements(draft);
  const [message, setMessage] = useState(''), [busy, setBusy] = useState(true), [releases, setReleases] = useState<ReleaseRecord[]>([]);
  const alert = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (message) alert.current?.scrollIntoView({ block: 'nearest' }); }, [message]);
  const [statusRevision, refreshStatus] = useState(0);
  const [notice, setNotice] = useState<'submitted' | 'submissionCancelled'>();
  const [shots,setShots]=useState<ProductImage[]>([]);
  const [pending,setPending]=useState<string[]>([]);
  const [mediaReady,setMediaReady]=useState(false);
  const [mediaRevision,reloadMedia]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setShots([]); setMediaReady(!selected);
    if(selected) request({action:'listMedia',packageId:selected},controller.signal).then(({items})=>{
      if(controller.signal.aborted)return;
      setShots(items.filter((image:ProductImage)=>image.kind==='screenshot'));setMediaReady(true);
    }).catch(error=>{if(!controller.signal.aborted)setMessage(error.message)});
    return ()=>controller.abort();
  },[selected,mediaRevision]);
  const pickScreenshots=async(files: File[],signal:AbortSignal)=>{
    if(files.length+pending.length+shots.length>6 || files.some(file=>!['image/png','image/jpeg','image/webp'].includes(file.type)||!file.size||file.size>2*1024*1024))
      throw new Error(text('imageInvalid'));
    const urls=await Promise.all(files.map(file=>new Promise<string>((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result));
      reader.onerror=()=>reject(new Error(text('imageInvalid')));
      reader.readAsDataURL(file);
    })));
    if(!signal.aborted)setPending(current=>[...current,...urls]);
  };
  const uploadShots=async(packageId:string,signal:AbortSignal)=>{
    try {
      for(const url of pending){
        signal.throwIfAborted();
        await request({action:'saveMedia',kind:'screenshot',packageId,contentBase64:url.split(',')[1]},signal);
        setPending(current=>current.slice(1));
      }
    } finally {reloadMedia(v=>v+1);}
  };
  const [includeArchives, setIncludeArchives] = useState(false);
  const initializedSource = useRef('');
  const contents = includeArchives ? 'bundled' : 'light';
  const [submitting, setSubmitting] = useState(false);
  const [maxUploadBytes, setMaxUploadBytes] = useState<number>();
  const [receipt, setReceipt] = useState<{ source: string; version: string; archiveBytes: number; delivery?: Delivery }>();
  const [estimate, setEstimate] = useState<{ key: string; measuredBytes: number; delivery: Delivery }>();
  const estimateKey = JSON.stringify([source, version, requirements, contents]);
  const operation = useRef<AbortController | undefined>(undefined);
  const item = items.find(p => p.id === selected);
  const [override, setOverride] = useState<PackageListing['licenseMode']>();
  const targetMode = override ?? item?.license_mode ?? license;
  const resource = installed.find(i => key(i) === source);
  const sourcePreview = preview && key(preview.source) === source ? preview : undefined;
  const lockedVersion = resource?.kind === 'app' || resource?.kind === 'plugin';
  const summaryFromSource = sourcePreview?.source.summary ?? '';
  const listingFor = (candidate: PackageSource) => items.find(p => p.kind === candidate.kind && p.extension_id === candidate.id);
  const fillListing = (id: string, list = items) => {
    setReleases([]);
    setSelected(list.some(p => p.id === id) ? id : '');
  };
  const chooseSource = (value: string) => {
    setPending([]); setOverride(undefined);
    setIncludeArchives(false); setSource(value); setPreview(undefined); setConfirmed(false); setMessage(''); setNotice(undefined); setNotes(''); setListingSummary(undefined); setListingDescription(''); setSourceLocale(''); setLicense('free');
    const candidate = installed.find(i => key(i) === value);
    if (candidate && !item) {
      const existing = listingFor(candidate);
      if (existing) fillListing(existing.id);
    }
  };
  const run = async (fn: (signal: AbortSignal) => Promise<void>) => {
    if (operation.current) return; const controller = new AbortController(); operation.current = controller; setBusy(true); setMessage(''); setNotice(undefined);
    try { await fn(controller.signal); } catch (e) { if (!controller.signal.aborted) setMessage(e instanceof Error ? e.message : text('operationFailed')); }
    finally { if (operation.current === controller) { operation.current = undefined; setBusy(false); } }
  };
  const loadListings = async (signal: AbortSignal): Promise<Listing[]> => {
    const list = await request({ action: 'publishing' }, signal);
    signal.throwIfAborted();
    setItems(list.items);
    setMaxUploadBytes(list.maxUploadBytes);
    return list.items;
  };
  useEffect(() => {
    void run(async signal => {
      const [list, local] = await Promise.all([loadListings(signal), request({ action: 'installed' }, signal)]);
      if (signal.aborted) return; setInstalled(local.items); setReady(true);
      const candidate = (local.items as PackageSource[]).find(i => i.id === selection?.extensionId && i.kind === selection?.kind && (!selection.scope || i.scope === selection.scope));
      if (candidate) {
        setSource(key(candidate)); fillListing(list.find(p => p.kind === candidate.kind && p.extension_id === candidate.id)?.id ?? '', list);
      }
    });
    return () => { operation.current?.abort(); operation.current = undefined; };
  }, []);
  useEffect(() => {
    if (!selected || !/^\d+\.\d+\.\d+(?:[-+].+)?$/.test(version)) { setReleases([]); return; }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      request({ action: 'releases', packageId: selected, version }, controller.signal)
        .then(r => { if (!controller.signal.aborted) setReleases(r.items); })
        .catch(e => { if (!controller.signal.aborted) setMessage(e.message); });
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [selected,version,statusRevision]);
  useEffect(() => {
    setPreview(undefined); setConfirmed(false); setEstimate(undefined);
    if (!source) { initializedSource.current = ''; return; }
    if (!resource) return;
    const controller = new AbortController();
    if (initializedSource.current !== source) setVersion(resource.version ?? (lockedVersion ? '' : selected ? '' : '1.0.0'));
    request({ action: 'preview', contents, extensionId: resource.id, kind: resource.kind, scope: resource.scope, workspaceThemeKey: resource.workspaceThemeKey }, controller.signal).then(r => {
      if (controller.signal.aborted) return;
      setPreview(r);
      if (initializedSource.current !== source) {
        initializedSource.current = source;
        setDraft(r.requirements ? editRequirements(r.requirements) : { version: 1,
          groups: [{ ...emptyGroup(), targets: resource.kind === 'theme' ? allTargets : [] }] });
      }
    }).catch(e => { if (!controller.signal.aborted) setMessage(e.message); });
    return () => controller.abort();
  }, [contents, source, installed]);
  const choosePackage = (id: string) => {
    setPending([]); setOverride(undefined);
    setIncludeArchives(false); fillListing(id); setNotes(''); setMessage(''); setNotice(undefined); setPreview(undefined); setConfirmed(false);
    setListingSummary(undefined); setListingDescription(''); setSourceLocale(''); setLicense('free');
    const found = items.find(p => p.id === id);
    const candidate = found?.extension_id ? installed.find(i => i.id === found.extension_id && i.kind === found.kind) : undefined;
    if (candidate && key(candidate) === source && !includeArchives) setPreview(preview);
    setSource(candidate ? key(candidate) : '');
  };
  const publish = async (signal: AbortSignal) => {
    if (!resource || !sourcePreview || !requirements) throw new Error(text('pickInstalled'));
    setSubmitting(true);
    try {
      const result = await request({ action: 'publish', contents, ...(item ? { packageId: item.id, releaseLicenseMode: targetMode } : { listing: { summary: listingSummary ?? summaryFromSource, description: listingDescription, sourceLocale:sourceLocale.trim()||undefined, licenseMode: license } }),
        kind: resource.kind, extensionId: resource.id, scope: resource.scope, workspaceThemeKey: resource.workspaceThemeKey, version, notes, requirements, redistributionConfirmed: confirmed, locale }, signal);
      if (signal.aborted) return;
      setConfirmed(false); setNotice(result.status === 'review' ? 'submitted' : undefined);
      setReceipt({ source, version, archiveBytes: result.archiveBytes, delivery: result.delivery });
      if (item) {
        setReleases(current => [{ ...result, version, notes, manifest: { requirements } }, ...current.filter(r => r.id !== result.id)]);
      } else {
        await loadListings(signal).then(list => {
          if (list.some(p => p.id === result.packageId)) fillListing(result.packageId, list);
        }).catch(() => {});
      }
      if(pending.length) {
        try { await uploadShots(item?.id ?? result.packageId,signal); }
        catch { if(!signal.aborted)setMessage(text('imageFailed')); }
      }
    } catch (e) {
      if (!signal.aborted) {
        // A first upload can fail after the store has already created the listing.
        const existing = item ?? (await loadListings(signal).catch(() => [])).find(p =>
          p.kind === resource.kind && p.extension_id === resource.id);
        if (existing && !signal.aborted) {
          if (!item) setSelected(existing.id);
          const records = await request({ action: 'releases', packageId: existing.id, version }, signal).catch(() => undefined);
          if (records && !signal.aborted) {
            setReleases(records.items);
            if (records.items.some((r: ReleaseRecord) => r.version === version && r.status === 'review')) {
              setConfirmed(false);
              return;
            }
          }
        }
      }
      throw e;
    } finally { if (!signal.aborted) setSubmitting(false); }
  };
  const release = releases.find(r => r.version === version && r.status !== 'rejected');
  const submitted = !!release && release.status !== 'draft';
  const statusKey = release && release.status !== 'rejected' ? releaseLabels[release.status] : undefined;
  const rejected = releases.find(r => r.version === version && r.status === 'rejected');
  return <article className="publisher"><button onClick={close}>{text('backToStore')}</button><h1>{text('myReleases')}</h1>
    {message && <p ref={alert} role="alert" className="error">{message}</p>}
    {notice && !(notice === 'submitted' && release) && <p role="status">{text(notice)}</p>}
    {!ready ? busy && <p role="status">{text('loadingRelease')}</p> : <>
      {items.length > 0 && <label>{text('myExtensions')}<select aria-label={text('myExtensions')} disabled={busy} value={selected} onChange={e => choosePackage(e.target.value)}><option value="">{text('publishLocal')}</option>{items.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
      {(item || sourcePreview) && <fieldset className="screenshots" disabled={busy||!mediaReady}>
        <legend>{text('screenshots')} · {shots.length+pending.length}/6</legend>
        <div className="product-gallery">
          {shots.map(shot=><div className="shot" key={shot.id}>
            <ProductMedia item={shot} packageId={selected} request={request}/>
            <button type="button" className="remove-shot" title={text('removeScreenshot')} aria-label={text('removeScreenshot')}
              onClick={()=>void run(async signal=>{
                await request({action:'removeMedia',packageId:selected,mediaId:shot.id},signal);
                setShots(current=>current.filter(it=>it.id!==shot.id));
              })}>×</button>
          </div>)}
          {pending.map((url,index)=><div key={index} className="shot"><img src={url} alt={text('screenshot')}/>
            <button type="button" className="remove-shot" title={text('removeScreenshot')} aria-label={text('removeScreenshot')}
              onClick={()=>setPending(current=>current.filter((_,i)=>i!==index))}>×</button></div>)}
        </div>
        {pending.length+shots.length<6 && <input type="file" multiple aria-label={text('screenshots')} accept="image/png,image/jpeg,image/webp"
          onChange={e=>{const files=Array.from(e.currentTarget.files??[]);e.currentTarget.value='';void run(signal=>pickScreenshots(files,signal))}}/>}
        <small>{text('imageLimits')}</small>
        {selected && pending.length>0 && <button type="button" onClick={()=>void run(signal=>uploadShots(selected,signal))}>{text('saveScreenshots')}</button>}
      </fieldset>}
      <form className="publish-form" onSubmit={e => { e.preventDefault(); void run(publish); }}>
        <label>{text('installedExtensions')}<select aria-label={text('installedExtensions')} disabled={busy} required value={source} onChange={e => chooseSource(e.target.value)}><option value="">{text('pickExtension')}</option>{installed.filter(i => !item || (item.kind === i.kind && (!item.extension_id || item.extension_id === i.id))).map(i => <option key={key(i)} value={key(i)}>{i.name} · {text(scopes[i.scope])}{i.workspaceThemeKey ? ` · ${i.version ?? i.workspaceThemeKey.slice(0, 8)}` : ''}</option>)}</select></label>
        {!source && installed.length === 0 && <p className="identity">{text('installBeforePublish')}</p>}
        {resource && !submitted && resource.kind !== 'theme' && <label className="check"><input type="checkbox" disabled={busy || submitting} checked={includeArchives} onChange={e => { setConfirmed(false); setIncludeArchives(e.target.checked); }} />{text('includeDependencyArchives')}</label>}
        {source && !sourcePreview && !message && <p role="status">{text('loadingExtensionInfo')}</p>}
        {sourcePreview && <><div className="listing-heading">
          <ProductIcon name={sourcePreview.source.name} dataUrl={sourcePreview.source.iconBase64 && 'data:image/png;base64,' + sourcePreview.source.iconBase64} />
          <div><strong>{sourcePreview.source.name}</strong><small>{text(sourcePreview.source.kind)}{lockedVersion && version ? ' · ' + version : ''}</small></div>
        </div>
        {!lockedVersion && <label>{text('version')}<input required disabled={busy} placeholder="1.0.0" value={version} onChange={e => { setVersion(e.target.value); setNotice(undefined); setMessage(''); }} /></label>}
        {lockedVersion && !version && <p className="error">{text('missingVersion')}</p>}
        {release && <div className="row">
          <small role="status">{text(statusKey ?? 'releaseUnknown')} · {text('releaseId')}: {release.id}</small>
          <button type="button" disabled={busy} onClick={() => { setMessage(''); setNotice(undefined); refreshStatus(n => n + 1); }}>{text('refreshStatus')}</button>
        </div>}
        {!submitted && rejected && <p role="status">{text('resubmission')} {rejected.review_note}</p>}
        {!item && <label>{text('summary')}<input disabled={busy} maxLength={200} placeholder={text('summaryHint')} value={listingSummary ?? summaryFromSource} onChange={e => setListingSummary(e.target.value)} /></label>}
        <Requirements value={draft} onChange={setDraft} disabled={busy} theme={resource?.kind === 'theme'} />
        {item && !submitted && targetMode !== item.license_mode && <p role="status">{text(targetMode === 'licensed' ? 'changeToPaid' : 'changeToFree')}</p>}
        <details className="publish-options"><summary>{text('moreOptions')} <span>{text(item ? 'releaseOptions' : 'listingOptions')}</span></summary>
          {item && !submitted && <label>{text('releaseMode')}<select value={targetMode} disabled={busy} onChange={e => {
            setOverride(e.target.value as typeof license); setConfirmed(false);
          }}><option value="free">{text('freeToUse')}</option><option value="identity">{text('verifyOnly')}</option><option value="licensed">{text('licenseRequired')}</option></select></label>}
          {!item && <><label>{text('licenseMode')}<select value={license === 'licensed' ? 'licensed' : 'free'} disabled={busy} onChange={e => setLicense(e.target.value as typeof license)}><option value="free">{text('freeToUse')}</option><option value="licensed">{text('licenseRequired')}</option></select></label>
          {license !== 'licensed' && <label><input type="checkbox" disabled={busy} checked={license === 'identity'} onChange={e => setLicense(e.target.checked ? 'identity' : 'free')}/>{text('verifyOnly')}</label>}
          <label>{text('sourceLanguage')}<input disabled={busy} maxLength={35} value={sourceLocale} placeholder={text('autoLanguage')} onChange={e=>setSourceLocale(e.target.value)}/></label>
          <label>{text('description')}<textarea disabled={busy} maxLength={20000} value={listingDescription} onChange={e => setListingDescription(e.target.value)} /></label></>}
          <label>{text('releaseNotes')}<input disabled={busy} maxLength={10000} value={notes} onChange={e => setNotes(e.target.value)} /></label>
        </details>
        {maxUploadBytes && resource?.kind !== 'theme' && <small>{text('uploadCap', { size: (Math.min(maxUploadBytes, 256 * 1048576) / 1048576).toFixed(2) })}</small>}
        {resource && resource.kind !== 'theme' && !submitted && <>
          <button type="button" disabled={busy || !requirements || !version} onClick={() => void run(async signal => {
            const result = await request({ action: 'measure', contents, kind: resource.kind, extensionId: resource.id,
              scope: resource.scope, version, requirements }, signal);
            if (!signal.aborted) setEstimate({ ...result, key: estimateKey });
          })}>{text('measurePackage')}</button>
          {estimate?.key === estimateKey && <>
            <small>{text('estimatedZip', { size: (estimate.measuredBytes / 1048576).toFixed(2) })}</small>
            <DeliveryDetails delivery={estimate.delivery}/>
          </>}
        </>}
        {receipt?.source === source && receipt.version === version && <>
          <small>{text('archiveSize', { size: (receipt.archiveBytes / 1048576).toFixed(2) })}</small>
          {receipt.delivery && <DeliveryDetails delivery={receipt.delivery}/>}
        </>}
        {resource?.kind !== 'theme' && <small>{includeArchives && sourcePreview.dependencyBytes
          ? text('bundledGuidance', {size: (sourcePreview.dependencyBytes / 1048576).toFixed(2)})
          : text('packageGuidance')}</small>}
        <details className="package-preview"><summary>{text('packageContents')} <span>{text('fileCount', { count: sourcePreview.totalFiles })} · {(sourcePreview.totalBytes / 1024).toFixed(1)} KB</span></summary><ul>{sourcePreview.files.map(f => <li key={f.name}><code>{f.name}</code><small>{Math.ceil(f.size / 1024)} KB</small></li>)}</ul>{sourcePreview.totalFiles > sourcePreview.files.length && <small>{text('showingFiles', { count: sourcePreview.files.length })}</small>}{sourcePreview.excluded.length > 0 && <p className="identity">{text('excluded', { entries: sourcePreview.excluded.join(', ') })}</p>}</details>
        {sourcePreview.previousPublisher && <small>{text('redistributionWarning')}</small>}
        <label className="check"><input required type="checkbox" disabled={busy || submitted} checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />{text('redistributionConfirm')}</label>
        <div className="row"><button className="publish-submit" disabled={busy || submitted || !version || !requirements || !confirmed}>{text(submitting ? 'submitting' : 'submit')}</button>{submitting && <button type="button" onClick={() => { operation.current?.abort(); setSubmitting(false); setNotice('submissionCancelled'); }}>{text('cancel')}</button>}</div>
        {submitting && <progress aria-label={text('submissionProgress')} />}
        </>}
      </form>
      {accountUrl && <a href={new URL('/?' + new URLSearchParams({ page: 'market-publications',
        ...(marketId ? { market: marketId } : {}), ...(item ? { productId: item.product_id } : {}),
      }), accountUrl).href} target="_blank" rel="noreferrer">{text('manageReleases')}</a>}
    </>}
  </article>;
}
