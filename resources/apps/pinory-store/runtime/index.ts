import type { ExtensionServerApiRequest } from '../../../extension-runtime/pinory-host.ts';
import { serveAppApi } from '../../../extension-runtime/app-http.ts';
import { marketSources } from '../sources.ts';
import type { Compatibility } from '../../../extension-runtime/package-contract.ts';

type Release = { version: string; manifest: { requirements: unknown }; views?: unknown };
type Listing = { kind: string; releases?: Release[]; candidates?: Release[]; historyPending?: boolean };
type Assessment = { results: Compatibility[]; latest?: string; recommended?: string };

async function assessListings(context: ExtensionServerApiRequest['context'], items: (Listing & Partial<Release>)[]) {
  if (!items.length) return [];
  const groups = items.map(item => ({
    kind: item.kind,
    releases: (item.releases ?? item.candidates ?? [item]).map(r => ({
      version: r.version, requirements: r.manifest?.requirements, views: r.views,
    })),
  }));
  const assessments = await context.pinory.services.packages({ action: 'compatibilityBatch', groups }) as Assessment[];
  return items.map(({ candidates: _, ...item }, i) => {
    if (item.historyPending) return { ...item, compatibility: { status: 'check-required', reasons: ['打开详情检查版本兼容性'] } };
    const { latest, recommended, results } = assessments[i];
    const releases = groups[i].releases;
    const selected = releases.findIndex(r => r.version === (recommended ?? latest));
    return { ...item, latest, recommended, compatibility: results[Math.max(0, selected)],
      ...(item.releases && { releases: item.releases.map((r, j) => ({ ...r, compatibility: results[j] })) }) };
  });
}

export async function handleMarketHttp(request: ExtensionServerApiRequest): Promise<void> {
  await serveAppApi(request, body => handleMarket({ ...request, body }));
}

export async function handleMarket({ body, signal, context }: ExtensionServerApiRequest) {
  if (body.action === 'sources') return marketSources(await context.pinory.services.list({
    withStatus: true, refresh: body.refresh === true, awaitDelegations: body.awaitDelegations === true,
    retryDelegations: body.retryDelegations === true,
  }));
  if (['installed', 'compatibility', 'preview', 'measure', 'install', 'publish'].includes(String(body.action)))
    return context.pinory.services.packages({ ...body, signal } as any);
  if (typeof body.sourceId !== 'string') throw new Error('请选择商城');
  const sourceId = body.sourceId;
  if(body.action==='tags')return context.pinory.services.request({sourceId,path:'/tags',scope:'market:read',signal});
  if(typeof body.packageId==='string'&&['community','favorite','rating','comments','comment','withdraw','report'].includes(String(body.action))){
    const id=encodeURIComponent(body.packageId),a=String(body.action),read=a==='community'||a==='comments';
    const suffix=a==='comment'?'comments':['withdraw','report'].includes(a)?'comments/'+encodeURIComponent(String(body.commentId))+'/'+a:a;
    return context.pinory.services.request({sourceId,path:`/packages/${id}/${suffix}`+(a==='comments'?`?offset=${Number(body.offset)||0}`:''),scope:read?'market:read':'market:community',method:read?'GET':a==='rating'||a==='favorite'?'PUT':'POST',...(!read&&{body:body.value}),signal});
  }
  if (body.action === 'bots') {
    const query = new URLSearchParams({ q: typeof body.q === 'string' ? body.q.slice(0, 100) : '',
      offset: String(Number.isSafeInteger(body.offset) ? Math.max(0, Math.min(100000, body.offset as number)) : 0) });
    return context.pinory.services.request({ sourceId, scope: 'market:read', path: '/bots?' + query, signal });
  }
  if (body.action === 'botDetail' && typeof body.product === 'string')
    return context.pinory.services.request({ sourceId, scope: 'market:read', path: '/bots/' + encodeURIComponent(body.product), signal });
  if (body.action === 'media' && typeof body.packageId === 'string' && typeof body.mediaId === 'string')
    return context.pinory.services.request({ sourceId, scope: 'market:read', path: '/packages/' + encodeURIComponent(body.packageId) + '/media/' + encodeURIComponent(body.mediaId), signal });
  if (['listMedia', 'saveMedia', 'removeMedia', 'updatePackage'].includes(String(body.action)) && typeof body.packageId === 'string') {
    const path = '/publisher/packages/' + encodeURIComponent(body.packageId);
    return context.pinory.services.request({ sourceId, scope: 'market:publish',
      path: path + (body.action === 'updatePackage' ? '' : '/media' + (body.action === 'removeMedia' ? '/' + encodeURIComponent(String(body.mediaId)) : '')),
      method: body.action === 'updatePackage' ? 'PATCH' : body.action === 'saveMedia' ? 'POST' : body.action === 'removeMedia' ? 'DELETE' : 'GET',
      ...(body.action === 'updatePackage' ? { body: body.package } : body.action === 'saveMedia' ? { body: { kind: body.kind, contentBase64: body.contentBase64 } } : {}), signal });
  }
  if (body.action === 'catalog') {
    const query = new URLSearchParams({ q: typeof body.q === 'string' ? body.q.slice(0, 100) : '',
      offset: String(Number.isSafeInteger(body.offset) ? Math.max(0, Math.min(100000, body.offset as number)) : 0),
      ...(typeof body.kind === 'string' && ['app', 'plugin', 'skill', 'theme'].includes(body.kind) ? { kind: body.kind } : {}) });
    for(const key of ['tag','platform','sort','favorite','license'])if(typeof body[key]==='string'&&body[key])query.set(key,body[key] as string);
    query.set('compatibility', '1');
    if(typeof body.locale==='string') query.set('locale',body.locale);
    const result = await context.pinory.services.request({ sourceId, scope: 'market:read', path: '/catalog?' + query, signal }) as { items: (Listing & Release)[] };
    return { ...result, items: await assessListings(context, result.items) };
  }
  if (body.action === 'detail' && typeof body.packageId === 'string') {
    const offset = typeof body.offset==='number' && Number.isSafeInteger(body.offset) && body.offset>0 ? body.offset : 0;
    const query=new URLSearchParams({offset:String(offset),locale:typeof body.locale==='string'?body.locale:'en'});
    const detail = await context.pinory.services.request({ sourceId, scope: 'market:read', path: '/packages/' + encodeURIComponent(body.packageId)+'?'+query, signal }) as Listing & {nextOffset?:number|null};
    const [result] = await assessListings(context, [detail]);
    return offset || detail.nextOffset!=null ? {...result,latest:undefined,recommended:undefined} : result;
  }
  if (body.action === 'offers' && typeof body.packageId === 'string')
    return context.pinory.services.request({ sourceId, scope: 'market:read', path: '/packages/' + encodeURIComponent(body.packageId) + (body.action === 'offers' ? '/offers' : ''), signal });
  if (body.action === 'series' && typeof body.packageId === 'string') {
    const offset = Number(body.offset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) throw new Error('Invalid series page');
    return context.pinory.services.request({sourceId,scope:'market:read',path:`/packages/${encodeURIComponent(body.packageId)}/series?offset=${offset}`,signal});
  }
  if (body.action === 'publishing') return context.pinory.services.request({ sourceId, scope: 'market:publish', path: '/publisher/packages', signal });
  if (body.action === 'releases' && typeof body.packageId === 'string') {
    const query = body.version ? '?version=' + encodeURIComponent(String(body.version))
      : Number.isSafeInteger(body.offset) && Number(body.offset) > 0 ? '?offset=' + body.offset : '';
    return context.pinory.services.request({ sourceId, scope: 'market:publish',
      path: '/publisher/packages/' + encodeURIComponent(body.packageId) + '/releases' + query, signal });
  }
  throw new Error('不支持的商城操作');
}
