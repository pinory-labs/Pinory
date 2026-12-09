import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { distributionManifest } from '../../../resources/extension-runtime/package-contract.ts';
import type { ProductAuthorization } from '../../../resources/extension-runtime/service-contract.ts';
import { controlPlane } from '../control-plane/index.ts';
import { currentRequestIdentity } from '../request-identity.ts';
import { serviceAccounts } from './index.ts';
import { readServiceJson } from './http.ts';
import { LocalProductLicenses } from './offline-license.ts';
import { readResourceOrigin } from '../resource-import.ts';
import { OnlineProductLeases } from './online-product-leases.ts';
import { decodeJwt } from 'jose';

const leases = new OnlineProductLeases();
const onlineLease = z.object({ leaseId: z.uuid(), expiresAt: z.iso.datetime(), token: z.string() });
/** The installed product, acting account and execution endpoint are host-derived for every caller. */
export async function authorizeProduct(projectDir: string, extensionPath: string, input: ProductAuthorization): Promise<unknown> {
  z.enum(['inspect', 'acquire', 'release', 'context', 'activate', 'deactivate']).parse(input.action);
  const delivery = z.enum(['online','offline']).optional().parse(input.delivery);
  if (delivery && input.action !== 'inspect' && input.action !== 'acquire') throw new Error('仅查询和使用许可可指定交付方式');
  const manifest = distributionManifest.parse(JSON.parse(readFileSync(join(extensionPath, 'pinory-package.json'), 'utf8')));
  const accounts = serviceAccounts();
  const [cachedAccount, cachedMarket] = z.tuple([z.string().min(1),z.string().min(1)]).parse(input.sourceId.split(':'));
  const account = accounts.list().find((entry) => entry.id === cachedAccount);
  if (!account?.subject) throw new Error('此账号已断开或不可用');
  const origin = readResourceOrigin(extensionPath);
  if (!origin && existsSync(join(extensionPath,'.pinory-origin.json'))) throw new Error('安装来源记录损坏，请从原商城重新安装');
  if (origin && (origin.marketId !== cachedMarket || origin.publisherId !== manifest.id.split('/')[0] || origin.version !== manifest.version))
    throw new Error('请使用安装此版本的商城来源');
  const project = controlPlane().projects.findByPath(projectDir);
  if (!project) throw new Error('软件授权需要有效的当前系统');
  const local = new LocalProductLicenses();
  const scope = {
    accountId: account.id, subject: account.subject, issuer: new URL(account.issuer).origin,
    productId: cachedMarket + ':' + manifest.id.replace('/', ':'), version: manifest.version, marketUrl: origin?.marketUrl,
  };
  const cachedSource = account.directory?.markets.find(item => item.id === cachedMarket);
  if (origin && cachedSource && origin.marketUrl !== cachedSource.url) throw new Error('请使用安装此版本的商城来源');
  if (!account.delegated && delivery !== 'online' && (input.action === 'inspect' || input.action === 'acquire')) {
    const offline = await local.read(scope);
    if (offline) return offline;
  }
  const { accountId, market } = await accounts.source(input.sourceId);
  if (origin && origin.marketUrl !== market.url) throw new Error('请使用安装此版本的商城来源');
  const productId = market.id + ':' + manifest.id.replace('/', ':'), directory = await accounts.discover(accountId);
  // OAuth discovery is rooted at /api/auth; software grants use the service origin.
  const issuer = new URL(directory.issuer).origin;
  const resource = issuer + '/api/v1';
  const systemId = currentRequestIdentity()?.provider === 'oidc' ? project.id : '';
  const key = JSON.stringify([issuer, account.subject, productId, systemId]);
  const holder = JSON.stringify([accountId, currentRequestIdentity()?.userId ?? 'local', project.id]);
  const boundToDelegation = <T extends {expiresAt: string | null}>(certificate: T, token: string) => {
    const expiry = Number(decodeJwt(token).exp) * 1000;
    if (!Number.isFinite(expiry) || expiry <= Date.now()) throw new Error('企业服务授权已过期，请重试');
    return { ...certificate, expiresAt: new Date(Math.min(certificate.expiresAt ? Date.parse(certificate.expiresAt) : Infinity,
      expiry, Date.now() + 120000)).toISOString() };
  };
  const projectToken = () => accounts.destinationToken(accountId, resource, input.action === 'inspect' ? 'licensing:read' : 'licensing:use', projectDir);
  const request = async (path: string, body?: unknown, method = body ? 'POST' : 'GET', accessToken?: string) => {
    const token = accessToken ?? await projectToken();
    const response = await fetch(resource + path, { method, redirect: 'error', signal: AbortSignal.any([AbortSignal.timeout(10000), ...(input.signal ? [input.signal] : [])]),
      headers: { authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const result = await readServiceJson(response);
    if (!response.ok) throw Object.assign(new Error(result.error?.message ?? '暂时无法确认软件授权'), {
      code: result.error?.code ?? result.code,
      offlineAvailable: result.error?.details?.offlineAvailable,
    });
    return result;
  };
  const activate = async () => {
    if (scope.productId !== productId || scope.issuer !== issuer) throw new Error('此账号无法激活本地许可');
    const token = await projectToken();
    const certificate = await local.activate(scope, (body) => request('/licenses/devices', body, 'POST', token), input.signal);
    return account.delegated ? boundToDelegation(certificate, token) : certificate;
  };
  if (input.action === 'activate') return activate();
  if (input.action === 'deactivate') {
    const certificate = await local.read(scope);
    if (certificate) await request('/licenses/devices/' + certificate.deviceId, undefined, 'DELETE');
    local.remove(scope);
    return { released: true };
  }
  if (input.action === 'inspect') return request('/licenses/decision?' + new URLSearchParams({
    productId, version: manifest.version, ...(delivery ? {delivery} : {}),
  }));
  if (input.action === 'context') return { ...await request('/licensing/open-contexts', { productId }), productId, issuer };
  if (input.action === 'release') {
    await leases.release(key, holder, id => request('/licenses/leases/' + encodeURIComponent(id), undefined, 'DELETE'));
    return { released: true };
  }
  if (account.delegated && delivery !== 'online') {
    const offline = await local.read(scope);
    if (offline) return boundToDelegation(offline, await projectToken());
  }
  if (delivery === 'offline') return activate();
  try {
    const lease = await leases.acquire(key, holder, async () => onlineLease.parse(await request('/licenses/leases', {
      productId, version: manifest.version, instanceId: controlPlane().identity.instanceId, systemId, label: systemId ? project.name : 'Pinory',
    })));
    return { ...lease, productId, issuer };
  } catch (error) {
    const rejection = error as {code?:string; offlineAvailable?:boolean};
    if (delivery === 'online' || rejection.code !== 'NO_ENTITLEMENT' || rejection.offlineAvailable === false) throw error;
    try { return await activate(); }
    catch (activationError) {
      if ((activationError as { code?: string }).code === 'NO_OFFLINE_ENTITLEMENT') throw error;
      throw activationError;
    }
  }
}
