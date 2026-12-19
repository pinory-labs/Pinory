import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as oauth from 'openid-client';
import { z } from 'zod';
import { decodeJwt } from 'jose';
import type { AccountConnection, AccountModelCatalog, ServiceAccount, ServiceDirectory } from '../../shared/platform-services.ts';
import { externalAccountDisplayName } from '../../shared/identity.ts';
import { accountOrigin, trustedEndpoint, serviceOrigin } from './addresses.ts';
import { PlatformCredentials } from './credentials.ts';
import type { ServiceListOptions, ServiceListResult, ServiceRequest } from '../../../resources/extension-runtime/service-contract.ts';
import type { AccountModelCatalogEntry } from './models.ts';
import { loadModelCatalog, modelIdentity } from './model-catalog.ts';
import { readServiceJson } from './http.ts';
import { currentRequestIdentity } from '../request-identity.ts';
import { controlPlane } from '../control-plane/index.ts';
import { activePersonalIssuer, installation, officialIssuer } from './installation.ts';

type Tokens = { access: string; refresh?: string; expiresAt: number; clientId?: string };
type Pending = { config: oauth.Configuration; grant: oauth.DeviceAuthorizationResponse; controller: AbortController; state: 'pending' | 'connected' | 'failed'; error?: string; accountId?: string; expiresAt: number };
const scopes = 'openid profile email offline_access services:read models:read models:use preferences:write licensing:read licensing:use systems:read bots:use market:read market:download market:community market:publish';
const baseDirectorySchema = z.object({ version: z.literal(1), issuer: z.url(), subject: z.string(), serviceId: z.string(), name: z.string(),
  revision: z.string(), expiresAt: z.iso.datetime(), markets: z.array(z.object({ id: z.string(), name: z.string(), url: z.url(), issuer: z.url(), resource: z.url(), capabilities: z.array(z.string()) })).max(100),
  models: z.object({ url: z.url(), preferences: z.url(), modelApiBase: z.url().nullable(), modelResource: z.url() }).nullable() });
const delegationsSchema = z.array(z.object({ id: z.uuid(), name: z.string(), issuer: z.url(), purposes: z.array(z.string()),
  status: z.literal("loading").optional(), error: z.string().optional(),
  directory: baseDirectorySchema.extend({ modelCatalog: z.any().optional() }).optional() })).max(32);
const directorySchema = baseDirectorySchema.extend({ delegationDirectory: z.url().optional(), delegations: delegationsSchema.optional() });
const modelRefreshKey = (account: ServiceAccount, models: ServiceDirectory['models']) =>
  JSON.stringify([account.id, account.connectedAt, modelIdentity(models)]);
const loginKey = (account: ServiceAccount) => JSON.stringify([account.id, account.subject, account.connectedAt]);
export class AccountRenewalError extends Error {
  readonly state: 'expired' | 'offline';
  constructor(expired: boolean, cause?: unknown) {
    super(expired ? '服务账号登录已过期，请重新连接' : '暂时无法续期，请稍后刷新账号连接', { cause });
    this.state = expired ? 'expired' : 'offline';
  }
}
const delegatedModels = (directory?: ServiceDirectory) =>
  JSON.stringify(directory?.delegations?.filter(binding => !binding.error && binding.directory?.modelCatalog).map(binding =>
    [binding.id, binding.directory!.modelCatalog]) ?? []);

export class ServiceAccounts {
  private readonly modelOwner = new AsyncLocalStorage<string>();
  private readonly listeners = new Set<() => void>();
  onChanged(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private changed(): void { for (const listener of this.listeners) listener(); }
  private readonly store: PlatformCredentials;
  private readonly pending = new Map<string, Pending>();
  private readonly configurations = new Map<string, Promise<oauth.Configuration>>();
  private readonly refreshing = new Map<string, Promise<Tokens>>();
  private readonly discovering = new Map<string, Promise<ServiceDirectory>>();
  private readonly modelRefreshes = new Map<string, Promise<void>>();
  private readonly delegationRefreshes = new Map<string, Promise<void>>();
  private readonly operations = new AbortController();
  private readonly destinations = new Map<string, { token: string; expiresAt: number; subject: string }>();
  private readonly exchanging = new Map<string, Promise<string>>();
  private readonly getPersonalIssuer: () => string | undefined;
  constructor(store: PlatformCredentials, getPersonalIssuer = () => activePersonalIssuer(controlPlane().identity.binding())) {
    this.store = store;
    this.getPersonalIssuer = getPersonalIssuer;
  }
  modelCatalogs(ownerId?: string): AccountModelCatalogEntry[] {
    const accounts = ownerId === undefined ? this.list() : this.accountsForOwner(ownerId);
    return accounts.map(summary => ({ id: summary.id, name: summary.name, catalog: summary.modelCatalog ?? undefined }));
  }
  async modelToken(id: string, destination?: string, projectDir?: string, ownerId?: string): Promise<string> {
    // A verified background job may use its source author's model connection
    // without impersonating that author for project or account operations.
    if (ownerId !== undefined)
      return this.modelOwner.run(ownerId, () => this.modelToken(id, destination, projectDir));
    const directory = await this.discover(id);
    if (!directory.models?.modelApiBase) throw new Error('此账号尚未提供模型网关');
    if (destination && destination.replace(/\/+$/, '') !== directory.models.modelApiBase.replace(/\/+$/, '')) throw new Error('账号模型的请求地址已改变，拒绝向未经授权的地址发送凭据');
    return this.destinationToken(id, directory.models.modelResource, 'models:use', projectDir);
  }

  list(): ServiceAccount[] {
    const identity = currentRequestIdentity();
    return this.accountsForOwner(identity?.provider === 'oidc' ? identity.userId : 'local', identity);
  }
  private serviceScope(): ServiceAccount[] {
    const owner = this.modelOwner.getStore();
    return owner === undefined ? this.list() : this.accountsForOwner(owner);
  }
  accountForOwner(owner: string, issuer: string) {
    return this.accountsForOwner(owner).find(account => !account.delegated && account.issuer === issuer);
  }

  private accountsForOwner(owner: string, identity?: ReturnType<typeof currentRequestIdentity>): ServiceAccount[] {
    const personalIssuer = owner === 'local' ? this.getPersonalIssuer() : undefined;
    if (owner === 'local' && !personalIssuer) return [];
    const accounts = this.store.list(owner).map((row): ServiceAccount => {
      const account = JSON.parse(row.summary) as ServiceAccount;
      const signedInName = identity?.provider === 'oidc' && identity.issuer === account.issuer && identity.subject === account.subject
        ? externalAccountDisplayName(identity.username, identity.subject) : '';
      return { ...account, username: signedInName || externalAccountDisplayName(account.username, account.subject),
        ...(row.directory ? { directory: JSON.parse(row.directory) } : {}) };
    });
    return accounts.filter(account=>owner!=='local'||account.issuer===personalIssuer).flatMap(account => [account, ...(account.directory?.delegations ?? []).filter(d => d.directory).map(d => ({ id: account.id + '.' + d.id, issuer: d.issuer, subject: d.directory!.subject,
      name: d.name, username: '企业统一服务账号', state: d.error ? 'offline' as const : 'connected' as const, error: d.error,
      connectedAt: account.connectedAt, directory: d.directory, modelCatalog: d.error ? null : d.directory!.modelCatalog,
      delegated: { parentId: account.id, bindingId: d.id, purposes: d.purposes } }))]); }
  acceptLogin(issuer: string, subject: string, name: string, ownerId: string, tokens: Tokens): string {
    const existing = this.store.list(ownerId).find(row => {
      const account = JSON.parse(row.summary) as ServiceAccount;
      return account.issuer === issuer && account.subject === subject;
    });
    const id = existing?.id ?? createHash('sha256').update(issuer + ':' + ownerId).digest('hex').slice(0, 24);
    this.store.save(id, issuer, { id, issuer, subject, username: name, name: new URL(issuer).host, state: 'connected', connectedAt: Date.now(), ownerId }, tokens);
    this.store.directory(id, null); for (const key of this.destinations.keys()) if (JSON.parse(key)[0] === id) this.destinations.delete(key);
    if (existing) this.changed();
    return id;
  }

  async sources<T extends ServiceListOptions = {}>(options?: T): Promise<ServiceListResult<T>> {
    const roots = this.list().filter(account => !account.delegated);
    const loaded = new Map(roots.map(account => [account.id, this.discover(account.id, options?.refresh === true)] as const));
    await Promise.allSettled(loaded.values());
    if (options?.awaitDelegations)
      await Promise.allSettled(roots.map(account => this.refreshDelegations(account.id, false, options.retryDelegations)));
    const accounts = this.list();
    const results = await Promise.allSettled(accounts.map(account => account.delegated
      ? Promise.resolve(account.directory!) : loaded.get(account.id) ?? this.discover(account.id)));
    if (accounts.length && results.every(result => result.status === 'rejected')) throw new Error('暂时无法连接已关联的账号服务，请在设置 → 账户查看连接状态');
    const items = results.flatMap((result, i) => result.status === 'fulfilled' ? result.value.markets.map(m => ({
      id: accounts[i]!.id + ':' + m.id, name: m.name, kind: 'market' as const, issuer: m.issuer,
      accountName: accounts[i]!.username, url: m.url, canPublish: m.capabilities.includes('publish'),
      botCatalog: !accounts[i]!.delegated && m.issuer === accounts[i]!.issuer,
    })) : []);
    return (options?.withStatus === true ? { items, connected: accounts.length > 0 } : items) as ServiceListResult<T>;
  }
  async request(input: ServiceRequest, projectDir?: string): Promise<unknown> {
    const { accountId, market } = await this.source(input.sourceId);
    if (!input.path.startsWith('/') || input.path.startsWith('//') || /[\\\x00-\x1f]/.test(input.path)) throw new Error('服务请求路径无效');
    const url = new URL(market.resource + input.path);
    if (url.origin !== new URL(market.url).origin || !url.pathname.startsWith('/api/')) throw new Error('服务请求超出授权接口');
    const botCatalog = /^\/api\/bots(?:\/|$)/.test(url.pathname);
    if (botCatalog && (this.require(accountId).delegated || market.issuer !== this.require(accountId).issuer))
      throw new Error('企业采购账号不能访问其他账号系统的 Bot');
    const token = await this.destinationToken(accountId, market.resource, input.scope + ' licensing:read' + (botCatalog ? ' bots:use' : ''), projectDir);
    const response = await fetch(url, { method: input.method ?? 'GET', redirect: 'error',
      headers: { authorization: 'Bearer ' + token, ...(input.body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: input.body === undefined ? undefined : JSON.stringify(input.body),
      signal: AbortSignal.any([this.operations.signal, input.signal ?? AbortSignal.timeout(30000)]) });
    const result = await readServiceJson(response);
    if (!response.ok) throw new Error(result.error?.message ?? '服务请求失败');
    this.require(accountId); return result;
  }
  private sourceParts(id: string) {
    const match = typeof id === 'string' && /^([\w.-]+):([\w.-]+)$/.exec(id);
    if (!match) throw new Error('商城来源无效，请从商城列表选择 sourceId，不能使用文件路径或扩展 ID。');
    return { accountId: match[1], marketId: match[2] };
  }
  publicationBinding(id: string) {
    const { accountId, marketId } = this.sourceParts(id);
    const account = this.require(accountId);
    const market = account.directory?.markets.find(m => m.id === marketId);
    if (!market?.capabilities.includes('publish')) throw new Error('此商城来源不可发布，请刷新商城列表。');
    return JSON.stringify([id, account.issuer, account.subject, market.issuer, market.resource]);
  }
  async source(id: string) {
    const { accountId, marketId } = this.sourceParts(id);
    const directory = await this.discover(accountId), market = directory.markets.find(m => m.id === marketId);
    if (!market) throw new Error('此商城已不在账号提供的列表中，请刷新商城来源。若仍未出现，请联系管理员检查商城连接。');
    return { accountId, market };
  }

  async begin(address: string, checkAccess?: () => void): Promise<AccountConnection> {
    const origin = accountOrigin(address);
    const issuer = origin.origin + '/api/auth';
    if (issuer !== officialIssuer && !installation.commercial) throw new Error('This installation does not use that personal account system');
    if(controlPlane().identity.managed)throw new Error('服务账号由所属账号系统管理');
    const binding=controlPlane().identity.binding();
    if(binding && binding.issuer!==issuer)throw new Error('请先解除原账号系统绑定');
    this.prune();
    if ([...this.pending.values()].some(item=>item.state==='pending')) throw new Error('已有连接正在等待确认，请先完成或取消');
    const config = await this.configuration(issuer);
    const grant = await oauth.initiateDeviceAuthorization(config, { scope: scopes, resource: origin.origin + '/api/v1' });
    const verification = trustedEndpoint(grant.verification_uri_complete ?? grant.verification_uri, origin.origin);
    const id = randomUUID(), expiresAt = Date.now() + Math.min(grant.expires_in, 600) * 1000;
    const pending: Pending = { config, grant, controller: new AbortController(), state: 'pending', expiresAt };
    this.pending.set(id, pending);
    void this.poll(pending, checkAccess).catch(() => {});
    return { id, userCode: grant.user_code, verificationUrl: verification.href, expiresAt, interval: grant.interval ?? 5 };
  }
  connection(id: string): { state: string; error?: string; accountId?: string } {
    this.prune(); const item = this.pending.get(id);
    return item ? { state: item.state, error: item.error, accountId: item.accountId } : { state: 'failed', error: '连接已取消或过期，请重新连接' };
  }
  cancel(id: string): void { this.pending.get(id)?.controller.abort(); this.pending.delete(id); }

  private async poll(item: Pending, checkAccess?: () => void): Promise<void> {
    try {
      const token = await oauth.pollDeviceAuthorizationGrant(item.config, item.grant, undefined, { signal: item.controller.signal });
      item.controller.signal.throwIfAborted(); this.operations.signal.throwIfAborted();
      if(controlPlane().identity.managed)throw new Error('宿主已切换为账号系统管理');
      const caller=currentRequestIdentity();if(caller)controlPlane().identity.assertAuthority(caller);
      const claims = token.claims();
      if (!claims?.sub) throw new Error('账号服务未返回有效身份');
      const issuer = item.config.serverMetadata().issuer!;
      const existing = this.store.list().find(row => {
        const account = JSON.parse(row.summary) as ServiceAccount;
        return account.issuer === issuer && account.subject === claims.sub;
      });
      const id = existing?.id ?? createHash('sha256').update(issuer).digest('hex').slice(0, 24);
      const summary: ServiceAccount = { id, issuer, subject: claims.sub, name: new URL(issuer).host,
        username: externalAccountDisplayName(claims.name, claims.sub),
        state: 'connected', connectedAt: Date.now() };
      checkAccess?.();
      controlPlane().identity.bindOnlineIdentity({issuer,subject:claims.sub,name:summary.username,...(issuer !== officialIssuer && {customAddress:true})});
      this.store.save(id, issuer, summary, { access: token.access_token, refresh: token.refresh_token,
        expiresAt: Date.now() + (token.expires_in ?? 300) * 1000 } satisfies Tokens);
      this.store.directory(id, null);
      for (const key of this.destinations.keys()) if (JSON.parse(key)[0] === id) this.destinations.delete(key);
      item.accountId = id;
      await this.discover(id, true);
      item.state = 'connected';
    } catch (e) {
      if (item.controller.signal.aborted || this.operations.signal.aborted) return;
      if (item.accountId) { item.state = 'connected'; this.changed(); }
      else { item.state = 'failed'; item.error = '连接未完成，请重新发起连接'; }
    }
  }

  async discover(id: string, force = false): Promise<ServiceDirectory> {
    const account = this.require(id), cached = account.directory;
    const delegated = account.delegated;
    if (delegated) {
      if (!force && cached && Date.parse(cached.expiresAt) > Date.now()) return cached;
      await this.discover(delegated.parentId, force || (cached !== undefined && Date.parse(cached.expiresAt) <= Date.now()));
      const updated = this.require(id).directory;
      if (!updated) throw new Error('企业外部服务已断开');
      return updated;
    }
    if (!force && account.state === 'connected' && cached && Date.parse(cached.expiresAt) > Date.now()) return cached;
    const key = loginKey(account);
    const running = this.discovering.get(key); if (running) return running;
    const task = (async () => {
      const origin = new URL(account.issuer).origin;
      const readDirectory = (access: string) => fetch(origin + '/api/v1/services?delegations=summary', {
        redirect: 'error', signal: AbortSignal.any([this.operations.signal, AbortSignal.timeout(10000)]),
        headers: { authorization: 'Bearer ' + access, ...(cached && !cached.delegationDirectory
          ? { 'if-none-match': '"' + cached.revision + '"' } : {}) },
      }).catch(cause => { throw new Error('暂时无法读取账号服务，请稍后刷新账号连接', { cause }); });
      let credential = await this.accessToken(account);
      let response = await readDirectory(credential.access);
      // Only the read-only directory lookup may retry a rejected, locally cached access token.
      if (response.status === 401 && credential.cached) {
        await response.body?.cancel();
        credential = await this.accessToken(account, credential.access);
        response = await readDirectory(credential.access);
      }
      if (!response.ok && response.status !== 304) {
        await response.body?.cancel();
        throw new Error('暂时无法读取账号服务，请稍后刷新账号连接');
      }
      const result = response.status === 304 && cached ? { ...cached, expiresAt: new Date(Date.now() + 300000).toISOString() } : directorySchema.parse(await readServiceJson(response));
      result.expiresAt = new Date(Math.min(Date.parse(result.expiresAt), Date.now() + 300000)).toISOString();
      if (result.issuer !== account.issuer || result.subject !== account.subject) throw new Error('账号服务返回了不匹配的身份');
      for (const market of result.markets) {
        const source = serviceOrigin(market.url);
        if (market.issuer !== account.issuer || market.resource !== source.origin + '/api') throw new Error('商城来源身份不匹配');
      }
      this.validateDelegations(result.delegations);
      if (result.delegationDirectory) trustedEndpoint(result.delegationDirectory, origin);
      if (result.models) {
        trustedEndpoint(result.models.url, origin); trustedEndpoint(result.models.preferences, origin);
        if (result.models.modelApiBase) serviceOrigin(new URL(result.models.modelApiBase).origin);
      }
      this.operations.signal.throwIfAborted();
      const current = this.require(id);
      if (current.subject !== account.subject || current.connectedAt !== account.connectedAt) throw new Error('账号已切换，请重新读取');
      this.store.directory(id, result);
      const sameModels = modelIdentity(current.directory?.models) === modelIdentity(result.models);
      const clearModels = (!sameModels || !result.models) && (current.modelCatalog || current.modelError);
      if (current.state !== 'connected' || current.error || clearModels)
        this.update(id, { state: 'connected', error: undefined,
          ...(clearModels ? { modelCatalog: null, modelError: undefined } : {}) });
      // Catalog failure or latency must never change account/market availability.
      if (result.models) void this.refreshModelCatalog(account, result.models, credential.access).catch(() => {});
      if (result.delegationDirectory && result.delegations?.some(binding => binding.status === 'loading'))
        void this.refreshDelegations(id, false).catch(() => {});
      if ((clearModels && current.modelCatalog) || delegatedModels(current.directory) !== delegatedModels(result)) this.changed();
      return result;
    })().catch(e => {
      if (this.operations.signal.aborted || e instanceof AccountRenewalError) throw e;
      const live = this.serviceScope().find(a => a.id === id);
      const error = e instanceof Error ? e.message : '服务不可用';
      if (live && this.sameLogin(account, live) && live.state !== 'expired' && (live.state !== 'offline' || live.error !== error))
        this.update(id, { state: 'offline', error });
      throw e;
    }).finally(() => { this.discovering.delete(key); });
    this.discovering.set(key, task); return task;
  }

  async refresh(id: string): Promise<ServiceDirectory> {
    const result = await this.discover(id, true);
    if (result.models) await this.modelRefreshes.get(modelRefreshKey(this.require(id), result.models));
    return result;
  }

  async refreshDelegations(id: string, loadSummary = true, retry = false): Promise<void> {
    const original = this.require(id);
    if (original.delegated) return this.refreshDelegations(original.delegated.parentId, loadSummary, retry);
    const directory = loadSummary ? await this.discover(id) : original.directory;
    if (!directory?.delegationDirectory || !directory.delegations?.length) return;
    const endpoint = directory.delegationDirectory;
    const key = JSON.stringify([id, original.subject, original.connectedAt, endpoint, directory.revision]);
    const running = this.delegationRefreshes.get(key);
    if (running) return running;
    if (!directory.delegations.some(item => item.status === 'loading' ||
      Date.parse(item.directory?.expiresAt ?? '') <= Date.now() || retry && item.error)) return;
    const refresh = async () => {
      let bindings: ServiceDirectory["delegations"];
      try {
        const token = await this.token(id);
        const response = await fetch(endpoint, { headers: { authorization: 'Bearer ' + token }, redirect: 'error',
          signal: AbortSignal.any([this.operations.signal, AbortSignal.timeout(25_000)]) });
        if (!response.ok) { await response.body?.cancel(); throw new Error('外部服务暂不可用'); }
        bindings = delegationsSchema.parse((await readServiceJson(response)).items);
        this.validateDelegations(bindings);
      } catch {
        bindings = directory.delegations?.map(item => ({ ...item, status: undefined, error: '外部服务暂不可用' }));
      }
      if (this.operations.signal.aborted) return;
      const live = this.serviceScope().find(account => account.id === id);
      if (!live?.directory || !this.sameLogin(original, live) || live.directory.delegationDirectory !== endpoint ||
          live.directory.revision !== directory.revision) return;
      const next = { ...live.directory, delegations: bindings };
      this.store.directory(id, next);
      if (delegatedModels(live.directory) !== delegatedModels(next)) this.changed();
    };
    const task = refresh().finally(() => this.delegationRefreshes.delete(key));
    this.delegationRefreshes.set(key, task);
    return task;
  }

  private validateDelegations(bindings: ServiceDirectory['delegations']) {
    for (const binding of bindings ?? []) if (binding.directory) {
      if (binding.directory.issuer !== binding.issuer) throw new Error('企业外部账号来源身份不匹配');
      for (const market of binding.directory.markets) {
        const source = serviceOrigin(market.url);
        if (market.issuer !== binding.issuer || market.resource !== source.origin + '/api') throw new Error('企业商城来源无效');
      }
      if (binding.directory.models?.modelApiBase) serviceOrigin(new URL(binding.directory.models.modelApiBase).origin);
    }
  }

  private sameLogin(previous: ServiceAccount, current: ServiceAccount) {
    return current.subject === previous.subject && current.connectedAt === previous.connectedAt;
  }

  private refreshModelCatalog(account: ServiceAccount, models: NonNullable<ServiceDirectory['models']>, token: string) {
    const { id } = account;
    const key = modelRefreshKey(account, models);
    const running = this.modelRefreshes.get(key);
    if (running) return running;
    const refresh = async () => {
      const signal = AbortSignal.any([this.operations.signal, AbortSignal.timeout(10000)]);
      let modelCatalog: AccountModelCatalog | undefined;
      let modelError: string | undefined;
      try {
        modelCatalog = await loadModelCatalog(models, token, signal);
      } catch {
        modelError = '暂时无法刷新账号提供的模型，请稍后重试';
      }
      if (this.operations.signal.aborted) return;
      const live = this.serviceScope().find(a => a.id === id);
      if (!live || !this.sameLogin(account, live) || modelIdentity(live.directory?.models) !== modelIdentity(models)) return;
      const catalogChanged = !!modelCatalog && JSON.stringify(modelCatalog) !== JSON.stringify(live.modelCatalog);
      if (catalogChanged || modelError !== live.modelError)
        this.update(id, { ...(catalogChanged ? { modelCatalog } : {}), modelError });
      if (catalogChanged) this.changed();
    };
    const task = refresh().finally(() => this.modelRefreshes.delete(key));
    this.modelRefreshes.set(key, task);
    return task;
  }

  async token(id: string): Promise<string> {
    return (await this.accessToken(this.require(id))).access;
  }

  private async accessToken(account: ServiceAccount, rejected?: string) {
    const { id } = account;
    this.operations.signal.throwIfAborted();
    if (rejected !== undefined && !this.sameLogin(account, this.require(id))) throw new Error('账号已切换');
    const key = loginKey(account);
    let task = this.refreshing.get(key);
    if (!task) {
      const credentials = this.store.tokens<Tokens>(id);
      if (credentials.access !== rejected && credentials.expiresAt > Date.now() + 30000)
        return { access: credentials.access, cached: true };
      task = (async () => {
        if (!credentials.refresh) throw new AccountRenewalError(true);
        const config = await this.accountConfiguration(id);
        this.operations.signal.throwIfAborted();
        if (!this.sameLogin(account, this.require(id))) throw new Error('账号已切换');
        const token = await oauth.refreshTokenGrant(config, credentials.refresh, { resource: new URL(account.issuer).origin + '/api/v1' })
          .catch(cause => {
            const invalidGrant = cause instanceof oauth.ResponseBodyError && cause.status === 400 && cause.error === 'invalid_grant';
            throw new AccountRenewalError(invalidGrant, cause);
          });
        this.operations.signal.throwIfAborted();
        const current = this.require(id);
        if (!this.sameLogin(account, current)) throw new Error('账号已切换');
        const result = { ...credentials, access: token.access_token, refresh: token.refresh_token ?? credentials.refresh, expiresAt: Date.now() + (token.expires_in ?? 300) * 1000 };
        this.store.updateTokens(id, result);
        if (current.state !== 'connected' && !this.discovering.has(key))
          this.update(id, { state: 'connected', error: undefined });
        return result;
      })().catch(cause => {
        if (this.operations.signal.aborted) throw cause;
        const live = this.serviceScope().find(a => a.id === id);
        if (!live || !this.sameLogin(account, live)) throw new Error('账号已切换');
        const error = cause instanceof AccountRenewalError ? cause : new AccountRenewalError(false, cause);
        if (live.state !== error.state || live.error !== error.message)
          this.update(id, { state: error.state, error: error.message });
        throw error;
      })
        .finally(() => this.refreshing.delete(key));
      this.refreshing.set(key, task);
    }
    return { access: (await task).access, cached: false };
  }

  async destinationToken(id: string, resource: string, scope: string, projectDir?: string): Promise<string> {
    const account = this.require(id), projectRef = projectDir ? controlPlane().projects.findByPath(projectDir)?.id : undefined;
    if ((account as any).delegated && !projectRef) throw new Error('企业共享服务必须绑定获准的系统');
    const key = JSON.stringify([id, resource, scope, projectRef]);
    const cached = account.delegated ? undefined : this.destinations.get(key);
    if (cached && cached.expiresAt > Date.now() + 15000 && cached.subject === account.subject) return cached.token;
    let task = this.exchanging.get(key);
    if (!task) {
      task = this.exchange(id, resource, scope, projectRef).then(token => { const current = this.require(id);
        if (current.subject !== account.subject || current.connectedAt !== account.connectedAt) throw new Error('账号已切换');
        const expiry = Number(decodeJwt(token).exp) * 1000;
        if (!Number.isFinite(expiry) || expiry <= Date.now()) throw new Error('服务返回了已过期的授权');
        if (!account.delegated) {
          if (this.destinations.size >= 2048 && !this.destinations.has(key)) this.destinations.delete(this.destinations.keys().next().value!);
          this.destinations.set(key, { token, expiresAt: Math.min(expiry, Date.now() + 240000), subject: account.subject });
        }
        return token;
      }).finally(() => this.exchanging.delete(key));
      this.exchanging.set(key, task);
    }
    return task;
  }
  private async exchange(id: string, resource: string, scope: string, projectRef?: string): Promise<string> {
    const directory = await this.discover(id);
    const licensing = resource === new URL(directory.issuer).origin + '/api/v1' && scope.split(' ').every(s => ['licensing:read', 'licensing:use'].includes(s));
    const market = directory.markets.find(m => m.resource === resource);
    if (!licensing && resource !== directory.models?.modelResource && !market) throw new Error('此账号没有授权这个服务');
    const delegated = (this.require(id) as any).delegated;
    if (delegated) {
      const parent = this.require(delegated.parentId), origin = new URL(parent.issuer).origin;
      const response = await fetch(origin + '/api/v1/services/delegations/' + delegated.bindingId + '/token', { method: 'POST', redirect: 'error', signal: AbortSignal.any([this.operations.signal, AbortSignal.timeout(15000)]),
        headers: { authorization: 'Bearer ' + await this.token(delegated.parentId), 'content-type': 'application/json' }, body: JSON.stringify({ resource, scopes: scope.split(' '), projectRef }) });
      const result = await readServiceJson(response); if (!response.ok) throw new Error(result.error?.message ?? '企业服务暂不可用');
      if (typeof result.access_token !== 'string') throw new Error('企业服务未返回有效授权'); return result.access_token;
    }
    const config = await this.accountConfiguration(id), subjectToken = await this.token(id);
    let response: oauth.TokenEndpointResponse;
    try {
      response = await oauth.genericGrantRequest(config, 'urn:ietf:params:oauth:grant-type:token-exchange', {
        subject_token: subjectToken, subject_token_type: 'urn:ietf:params:oauth:token-type:access_token', resource, scope,
      });
    } catch (cause) {
      const reason = cause instanceof oauth.ResponseBodyError ? cause.error : undefined;
      if (reason === 'invalid_grant')
        throw new Error('账号授权已失效，请在「设置 → 账户」刷新或重新连接。', { cause });
      if (reason === 'invalid_scope')
        throw new Error('当前账号没有此操作的授权，请检查账号权限。', { cause });
      if (reason === 'invalid_target' && market)
        throw new Error('此商城的接入授权不可用，请让管理员在商城后台检查账号系统连接。', { cause });
      throw new Error('账号系统暂时无法签发' + (market ? '商城' : '服务') + '授权，请稍后重试。', { cause });
    }
    this.require(id); return response.access_token;
  }

  async disconnect(id: string): Promise<void> {
    const account = this.require(id), tokens = this.store.tokens<Tokens>(id);
    this.store.remove(id); // Local revocation takes effect even if the issuer is offline.
    if(!(account as any).ownerId)controlPlane().identity.unbindOnlineIdentity();
    this.changed();
    for (const key of this.destinations.keys()) if (JSON.parse(key)[0] === id || String(JSON.parse(key)[0]).startsWith(id + '.')) this.destinations.delete(key);
    for (const [key, item] of this.pending) if (item.accountId === id) this.cancel(key);
    try { await oauth.tokenRevocation(tokens.clientId ? await (await import('./hosts.ts')).hostConnection().configuration() : await this.configuration(account.issuer), tokens.refresh ?? tokens.access); } catch { /* offline issuer cannot retain local authority */ }
  }
  forgetPreviousIssuer(issuer: string): void {
    const identity=controlPlane().identity, binding=identity.binding();
    if(identity.managed || !binding || activePersonalIssuer(binding) || binding.issuer!==issuer) throw new Error('Account connection changed');
    for(const row of this.store.list('local')) if((JSON.parse(row.summary) as ServiceAccount).issuer===issuer)this.store.remove(row.id);
    identity.unbindOnlineIdentity();this.destinations.clear();this.changed();
  }
  clearManagedAccounts(): void {
    this.store.removeManaged();
    this.destinations.clear();
    this.changed();
  }
  clearLocalAccounts():void {for(const item of this.pending.values())item.controller.abort();this.pending.clear();for(const row of this.store.list())this.store.remove(row.id);controlPlane().identity.unbindOnlineIdentity();this.destinations.clear();this.changed();}
  async ownerLoginFlow() {
    const binding=controlPlane().identity.binding();if(!binding||!activePersonalIssuer(binding)||controlPlane().identity.managed)throw new Error('尚未绑定在线账号');
    const config=await this.configuration(binding.issuer),grant=await oauth.initiateDeviceAuthorization(config,{
      scope:scopes, resource:new URL(binding.issuer).origin+'/api/v1', user_id:binding.subject,
    });
    return {config,grant};
  }
  async completeOwnerLogin(config:oauth.Configuration,grant:oauth.DeviceAuthorizationResponse,signal:AbortSignal,client?:import('../../shared/identity.ts').SessionClient) {
    // The browser returns after approval, so the host can redeem once without polling.
    const tokens=await oauth.genericGrantRequest(config,'urn:ietf:params:oauth:grant-type:device_code',{device_code:grant.device_code}),
      claims=tokens.claims();signal.throwIfAborted();
    if(!claims?.sub)throw new Error('账号系统未返回有效身份');
    const issuer=config.serverMetadata().issuer!;
    if(issuer!==activePersonalIssuer(controlPlane().identity.binding()))throw new Error('Online account system changed');
    const session=controlPlane().identity.onlineLogin(issuer,claims.sub,client);
    const existing=this.store.list().find(row=>{const account=JSON.parse(row.summary) as ServiceAccount;return account.issuer===issuer&&account.subject===claims.sub;});
    const id=existing?.id??createHash('sha256').update(issuer).digest('hex').slice(0,24),binding=controlPlane().identity.binding()!;
    this.store.save(id,issuer,{id,issuer,subject:claims.sub,name:new URL(issuer).host,username:externalAccountDisplayName(binding.name,claims.sub),state:'connected',connectedAt:Date.now()},
      {access:tokens.access_token,refresh:tokens.refresh_token,expiresAt:Date.now()+(tokens.expires_in??300)*1000});
    this.store.directory(id,null);
    for (const key of this.destinations.keys()) if (JSON.parse(key)[0] === id || String(JSON.parse(key)[0]).startsWith(id + '.')) this.destinations.delete(key);
    this.changed();return session;
  }
  clearExpiredOwners(): void {
    const removed = new Set(this.store.removeExpiredManaged(Date.now()));
    if (!removed.size) return;
    for (const key of this.destinations.keys()) {
      const id = (JSON.parse(key) as string[])[0]!;
      if (removed.has(id.split('.')[0]!)) this.destinations.delete(key);
    }
    this.changed();
  }
  close(): void { this.operations.abort(); for (const item of this.pending.values()) item.controller.abort(); this.pending.clear(); this.configurations.clear(); this.destinations.clear(); this.listeners.clear(); }
  private require(id: string): ServiceAccount { const result = this.serviceScope().find(a => a.id === id); if (!result) throw new Error('服务账号已断开'); return result; }
  private update(id: string, patch: Partial<ServiceAccount>): void {
    const account = this.require(id);
    this.store.updateSummary(id, { ...account, directory: undefined, ...patch });
    if (patch.state && patch.state !== account.state) this.changed();
  }
  private prune(): void { for (const [id, item] of this.pending) if (item.expiresAt <= Date.now()) this.cancel(id); }
  private configuration(issuer: string): Promise<oauth.Configuration> {
    let result = this.configurations.get(issuer); if (result) return result;
    const origin = accountOrigin(new URL(issuer).origin);
    result = oauth.discovery(new URL(issuer), 'pinory-native', undefined, oauth.None(), {
      timeout: 10, ...(origin.protocol === 'http:' ? { execute: [oauth.allowInsecureRequests] } : {}),
    }).then(config => {
      if (config.serverMetadata().issuer !== issuer) throw new Error('账号发行方不匹配');
      for (const key of ['token_endpoint', 'device_authorization_endpoint', 'jwks_uri', 'revocation_endpoint'] as const) {
        const endpoint = config.serverMetadata()[key]; if (typeof endpoint === 'string') trustedEndpoint(endpoint, origin.origin);
      }
      return config;
    }).catch(e => { this.configurations.delete(issuer); throw e; });
    if (this.configurations.size >= 32) this.configurations.delete(this.configurations.keys().next().value!);
    this.configurations.set(issuer, result); return result;
  }
  private async accountConfiguration(id: string) {
    return this.store.tokens<Tokens>(id).clientId ? (await import('./hosts.ts')).hostConnection().configuration() : this.configuration(this.require(id).issuer);
  }
}
