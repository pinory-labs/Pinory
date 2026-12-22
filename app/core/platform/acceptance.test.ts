import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ZipFile } from 'yazl';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createHash, randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const home = mkdtempSync(join(tmpdir(), 'pinory-platform-acceptance-'));
process.env.PINORY_HOME = home;
const { ControlDatabase } = await import('../control-plane/database.ts');
const { LocalIdentityService } = await import('../control-plane/identity.ts');
const { SqliteProjectRepository } = await import('../control-plane/projects.ts');
const { PlatformCredentials } = await import('./credentials.ts');
const { ServiceAccounts } = await import('./accounts.ts');
const { accountOrigin } = await import('./addresses.ts');
const { withRequestIdentity } = await import('../request-identity.ts');
const { packExtension, unpackExtension } = await import('./package-codec.ts');
const { distributionManifest, assessExecution } = await import('../../../resources/extension-runtime/package-contract.ts');
const { fallbackUiColors } = await import('../../shared/ui-theme.ts');
const { readWorkspaceThemeArchive } = await import('../../../resources/extension-runtime/workspace-theme-archive.ts');
const { pageZip,testFrontend } = await import('../../../tests/fixtures/workspace-theme.ts');
const { closeControlPlane } = await import('../control-plane/index.ts');
after(() => { closeControlPlane(); rmSync(home, { recursive: true, force: true }); });

test('download policy belongs to a host binding, survives disconnection and cannot leak across hosts', async t => {
  const { controlPlane } = await import('../control-plane/index.ts');
  const { sourceSettings, receiveHostSources, saveLocalSources, forgetHostSources } = await import('./download-sources.ts');
  const { sql } = controlPlane().database;
  const local = { packages: { npm: { mode: 'fixed', source: 'npm-origin' } } };
  const host = { packages: { pypi: { mode: 'fixed', source: 'pypi-origin' } } };
  const binding = { issuer: 'https://account.example', hostId: 'test-a', clientId: 'a' };
  const bind = (value: typeof binding) => sql.prepare("INSERT OR REPLACE INTO platform_host_connection VALUES('host',?,'test')").run(JSON.stringify(value));
  const clear = () => { sql.exec('DELETE FROM platform_host_connection'); forgetHostSources(); saveLocalSources(null); };
  t.after(clear);
  saveLocalSources(local);
  assert.throws(() => saveLocalSources({ packages: { npm: { mode:'fixed',source:'node-origin' } } }));
  assert.deepEqual(sourceSettings().configured, local);
  bind(binding);
  const { downloadPolicy } = await import('../../../resources/extension-runtime/download-sources.mjs');
  assert.equal(sourceSettings().pending, true);
  assert.deepEqual(sourceSettings().effective, downloadPolicy());
  assert.throws(() => saveLocalSources(null), /read-only/);
  receiveHostSources(binding, host);
  receiveHostSources(binding, undefined);
  assert.deepEqual(sourceSettings().configured, host);
  assert.equal(sourceSettings().effective?.packages.npm?.mode, 'auto');
  const other = { ...binding, clientId: 'b' };
  bind(other);
  receiveHostSources(binding, host);
  assert.equal(sourceSettings().pending, true);
  assert.deepEqual(sourceSettings().effective, downloadPolicy());
  receiveHostSources(other, null);
  assert.equal(sourceSettings().pending, false);
  assert.equal(sourceSettings().effective?.packages.pypi?.mode, 'auto');
  sql.exec('DELETE FROM platform_host_connection');
  forgetHostSources();
  assert.deepEqual(sourceSettings().configured, local);
});

test('external identities cannot guess another system, mutate registration, or survive recovery', async t => {
  const db = new ControlDatabase(':memory:'); t.after(() => db.close());
  const auth = new LocalIdentityService(db), projects = new SqliteProjectRepository(db);
  await auth.initialize('owner', 'test-owner-password');
  const allowed = projects.create({ id: randomUUID(), name: 'allowed', path: join(home, 'allowed'), summary: '', executionMode: 'project-isolated' });
  const hidden = projects.create({ id: randomUUID(), name: 'private', path: join(home, 'hidden'), summary: '', executionMode: 'project-isolated' });
  const login = auth.createExternalSession({ userId: 'employee', username: 'employee', issuer: 'https://enterprise.example/api/auth', subject: 'employee', projectIds: [allowed.id] }, () => 'encrypted-fixture');
  const identity = { ...login.session, ownerSessionId: login.session.sessionId };
  withRequestIdentity(identity, () => {
    assert.deepEqual(projects.list().map(p => p.id), [allowed.id]);
    assert.equal(projects.find(hidden.id), undefined); assert.equal(projects.findByPath(hidden.path), undefined);
    assert.throws(() => projects.update(allowed.id, { name: 'changed' }), /管理员/);
    auth.assertAuthority(identity);
  });
  await auth.recover('owner', 'replacement-password');
  assert.equal(auth.authenticate(login.token), undefined);
  assert.throws(() => auth.assertAuthority(identity), /已失效/);
  withRequestIdentity(identity, () => assert.deepEqual(projects.list(), []));
});

test('service credentials are encrypted, owner indexed, and bound to their record', t => {
  const db = new ControlDatabase(':memory:'); t.after(() => db.close());
  const store = new PlatformCredentials(db, join(home, 'secrets'));
  store.save('one', 'https://one.example/api/auth', { ownerId: 'employee-one' }, { refresh: 'private-one' });
  store.save('two', 'https://two.example/api/auth', { ownerId: 'employee-two' }, { refresh: 'private-two' });
  assert.deepEqual(store.list('employee-one').map(row => row.id), ['one']); assert.deepEqual(store.list(), []);
  const record = db.sql.prepare('SELECT credentials FROM platform_accounts WHERE id=?').get('one')!;
  assert.ok(!String(record.credentials).includes('private-one'));
  assert.deepEqual(store.tokens('one'), { refresh: 'private-one' });
  assert.throws(() => store.decode(String(record.credentials), 'two'));
  assert.ok(db.sql.prepare("EXPLAIN QUERY PLAN SELECT * FROM platform_accounts WHERE coalesce(json_extract(summary,'$.ownerId'),'local')='employee-one'").all().some(row => String(row.detail).includes('platform_account_owner')));
});

test('revoking one external session clears credentials only after its owner has no other active session', t => {
  const db = new ControlDatabase(':memory:'); t.after(() => db.close());
  const store = new PlatformCredentials(db, join(home, 'expire-service-credentials')), now = Date.now();
  const issuer = 'https://account.example/api/auth';
  for (const owner of ['one', 'two', 'local']) store.save(owner, issuer, { ownerId: owner }, { access: owner });
  const session = db.sql.prepare(`INSERT INTO external_sessions(id,token_hash,identity,credentials,created_at,expires_at,checked_at,revoked_at)
    VALUES(?,?,?,'fixture',?,?,?,?)`);
  session.run('old', 'old', '{"userId":"one"}', now, now + 10_000, now, now);
  session.run('new', 'new', '{"userId":"one"}', now, now + 10_000, now, null);
  session.run('expired', 'expired', '{"userId":"two"}', now - 20_000, now - 10_000, now - 20_000, null);
  assert.deepEqual(store.removeExpiredManaged(now), ['two']);
  assert.deepEqual(store.tokens('one'), { access: 'one' });
  assert.deepEqual(store.tokens('local'), { access: 'local' });
  db.sql.prepare('UPDATE external_sessions SET revoked_at=? WHERE id=?').run(now, 'new');
  assert.deepEqual(store.removeExpiredManaged(now), ['one']);
  assert.deepEqual(store.list().map(row => row.id), ['local']);
});

test('LAN account URLs use local HTTP rules and issuer migration preserves account IDs', t => {
  assert.equal(accountOrigin('http://loyos-pc:4780').origin, 'http://loyos-pc:4780');
  assert.equal(accountOrigin('http://100.125.201.25:4780').origin, 'http://100.125.201.25:4780');
  assert.throws(() => accountOrigin('http://account.example.com:4780'), /需要 HTTPS/);

  const db = new ControlDatabase(':memory:'); t.after(() => db.close());
  const store = new PlatformCredentials(db, join(home, 'service-account-migration'));
  const accounts = new ServiceAccounts(store);
  const issuer = 'http://loyos-pc:4780/api/auth';
  store.save('preserved-account-id', issuer, {
    id: 'preserved-account-id', issuer, subject: 'employee-subject', username: '管理员',
    name: 'loyos-pc:4780', state: 'connected', connectedAt: 1, ownerId: 'employee-owner',
  }, { access: 'old-token', expiresAt: 1 });

  const id = accounts.acceptLogin(issuer, 'employee-subject', '管理员', 'employee-owner', {
    access: 'fresh-token', expiresAt: 2,
  });
  assert.equal(id, 'preserved-account-id');
  assert.deepEqual(store.tokens(id), { access: 'fresh-token', expiresAt: 2 });
});

function renewalFixture(t: import('node:test').TestContext, expiresAt = 0) {
  const db = new ControlDatabase(':memory:');
  const store = new PlatformCredentials(db, join(home, 'renewal'));
  const issuer = 'https://account.example/api/auth';
  const accounts = new ServiceAccounts(store, () => issuer);
  const login = (connectedAt: number, refresh?: string) => store.save('account', issuer, {
    id: 'account', issuer, subject: 'caller', name: 'Account', username: 'Caller', state: 'connected', connectedAt,
  }, { access: 'original', refresh, expiresAt });
  login(1, 'fixture');
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; accounts.close(); db.close(); });
  const service = {
    grants: 0, reads: 0,
    grant: async () => Response.json({ access_token: 'renewed', refresh_token: 'rotated', token_type: 'Bearer', expires_in: 300 }),
    directory: async () => Response.json({ version: 1, issuer, subject: 'caller', name: 'Account', serviceId: 'account',
      revision: 'one', expiresAt: new Date(Date.now() + 300_000).toISOString(), models: null, markets: [] }),
  };
  globalThis.fetch = async input => {
    switch (String(input)) {
      case issuer + '/.well-known/openid-configuration': return Response.json({ issuer, token_endpoint: issuer + '/token' });
      case issuer + '/token': service.grants++; return service.grant();
      case 'https://account.example/api/v1/services?delegations=summary': service.reads++; return service.directory();
      default: throw new Error('Unexpected URL in renewal fixture');
    }
  };
  return { accounts, service, store, login, summary: () => accounts.list()[0]! };
}

test('temporary renewal failures preserve the login and a concurrent retry rotates credentials once', async t => {
  const { accounts, service, store, summary } = renewalFixture(t);
  const healthy = service.grant;
  for (const fail of [
    async () => { throw new DOMException('timeout', 'TimeoutError'); },
    async () => Response.json({ error: 'temporarily_unavailable' }, { status: 503 }),
    async () => Response.json({ error: 'invalid_client' }, { status: 400 }),
  ]) {
    service.grant = fail;
    await assert.rejects(accounts.refresh('account'), /稍后刷新/);
    assert.equal(summary().state, 'offline');
    assert.equal(store.tokens<{ refresh: string }>('account').refresh, 'fixture');
  }
  service.grant = healthy;
  const [token] = await Promise.all([accounts.token('account'), accounts.refresh('account'), accounts.refresh('account')]);
  assert.equal(token, 'renewed');
  assert.equal(service.grants, 4);
  assert.equal(service.reads, 1);
  assert.equal(store.tokens<{ refresh: string }>('account').refresh, 'rotated');
  assert.equal(summary().state, 'connected');
  assert.equal(summary().error, undefined);
  await accounts.discover('account');
  assert.equal(service.reads, 1);
});

test('only an invalid grant or a missing renewal credential requires reconnecting', async t => {
  const { accounts, service, summary, login } = renewalFixture(t);
  service.grant = async () => Response.json({ error: 'invalid_grant' }, { status: 400 });
  await assert.rejects(accounts.refresh('account'), /重新连接/);
  assert.equal(summary().state, 'expired');
  login(2);
  await assert.rejects(accounts.token('account'), /重新连接/);
  assert.equal(summary().state, 'expired');
  assert.equal(service.grants, 1);
});

test('a directory rejection retries only a cached access token and never loops on a fresh token', async t => {
  const { accounts, service, summary } = renewalFixture(t, Date.now() + 90_000);
  const healthy = service.directory;
  service.directory = async () => service.reads === 1 ? new Response(null, { status: 401 }) : healthy();
  await accounts.refresh('account');
  assert.equal(service.reads, 2);
  assert.equal(service.grants, 1);
  assert.equal(summary().state, 'connected');
  service.directory = async () => new Response(null, { status: 401 });
  await assert.rejects(accounts.refresh('account'), /稍后刷新/);
  assert.equal(service.reads, 4);
  assert.equal(service.grants, 2);
  assert.equal(summary().state, 'offline');
});

test('a new login does not join or inherit the failure of a previous pending renewal', async t => {
  const { accounts, service, summary, login } = renewalFixture(t);
  const healthy = service.grant;
  let release!: (response: Response) => void, began!: () => void;
  const started = new Promise<void>(resolve => { began = resolve; });
  service.grant = () => new Promise<Response>(resolve => { release = resolve; began(); });
  const previous = accounts.refresh('account');
  await Promise.race([started, previous]);
  login(2, 'other');
  service.grant = healthy;
  const current = accounts.refresh('account');
  release(Response.json({ error: 'invalid_grant' }, { status: 400 }));
  await assert.rejects(previous, /账号已切换/);
  await current;
  assert.equal(summary().connectedAt, 2);
  assert.equal(summary().state, 'connected');
  assert.equal(service.grants, 2);
});

test('a slow or invalid model catalog does not block marketplace discovery or mark the account offline', { timeout: 5000 }, async t => {
  const db = new ControlDatabase(':memory:');
  const store = new PlatformCredentials(db, join(home, 'independent-catalogs'));
  const accounts = new ServiceAccounts(store, () => 'https://account.example/api/auth');
  const issuer = 'https://account.example/api/auth', models = {
    url: 'https://account.example/api/v1/models', preferences: 'https://account.example/api/v1/model-preferences',
    modelApiBase: 'https://gateway.example/api/models/v1', modelResource: 'https://account.example/models-api',
  };
  store.save('account', issuer, { id: 'account', issuer, subject: 'caller', name: 'Account',
    username: 'Caller', state: 'connected', connectedAt: 1 }, { access: 'fixture', expiresAt: Date.now() + 60_000 });
  let release!: () => void, markStarted!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const began = new Promise<void>(resolve => { markStarted = resolve; });
  const original = globalThis.fetch;
  let healthy = false, reads = 0, directoryReads = 0;
  t.after(() => { release(); globalThis.fetch = original; accounts.close(); db.close(); });
  globalThis.fetch = async input => {
    switch (String(input)) {
      case 'https://account.example/api/v1/services?delegations=summary':
        directoryReads++;
        return Response.json({ version: 1, issuer, subject: 'caller', name: 'Account', serviceId: 'account',
          revision: 'revision', expiresAt: new Date(Date.now() + 60_000).toISOString(), models,
          markets: [{ id: 'market', issuer, name: 'Marketplace', url: 'https://market.example',
            resource: 'https://market.example/api', capabilities: ['browse'] }] });
      case models.url:
        reads++;
        markStarted();
        await gate;
        return Response.json({ apiBase: models.modelApiBase, resource: healthy ? models.modelResource : 'https://wrong.example',
          items: [{ id: 'one', name: 'One', protocol: 'openai-responses' }] });
      case models.preferences: return Response.json({ selection: null, model_order: [], default_model: null });
      default: throw new Error('Unexpected request ' + input);
    }
  };
  const sources = accounts.sources();
  await began;
  assert.deepEqual((await sources).map(source => source.id), ['account:market']);
  assert.equal(directoryReads, 1);
  const refresh = accounts.refresh('account');
  release();
  await refresh;
  assert.equal(accounts.list()[0]?.state, 'connected');
  assert.ok(accounts.list()[0]?.modelError);
  assert.ok(!accounts.list()[0]?.modelCatalog);
  healthy = true;
  await accounts.refresh('account');
  assert.equal(accounts.list()[0]?.modelError, undefined);
  assert.deepEqual(accounts.list()[0]?.modelCatalog?.items.map(model => model.id), ['one']);
  assert.ok(reads >= 2);
});

test('store discovery distinguishes an unbound host from an empty directory and refreshes before expiry', async t => {
  const db = new ControlDatabase(':memory:');
  const store = new PlatformCredentials(db, join(home, 'store-directory'));
  const issuer = 'https://account.example/api/auth';
  const accounts = new ServiceAccounts(store, () => issuer);
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; accounts.close(); db.close(); });
  let reads = 0;
  globalThis.fetch = async input => {
    assert.equal(String(input), 'https://account.example/api/v1/services?delegations=summary');
    reads++;
    return Response.json({ version: 1, issuer, subject: 'caller', name: 'Account', serviceId: 'account',
      revision: String(reads), expiresAt: new Date(Date.now() + 300_000).toISOString(), models: null,
      markets: reads === 1 ? [] : [{ id: 'store', name: 'Store', issuer, url: 'https://store.example',
        resource: 'https://store.example/api', capabilities: ['browse'] }] });
  };
  assert.deepEqual(await accounts.sources({ withStatus: true }), { connected: false, items: [] });
  assert.equal(reads, 0);
  store.save('account', issuer, { id: 'account', issuer, subject: 'caller', name: 'Account',
    username: 'Caller', state: 'connected', connectedAt: 1 }, { access: 'fixture', expiresAt: Date.now() + 120_000 });
  assert.deepEqual(await accounts.sources({ withStatus: true }), { connected: true, items: [] });
  assert.deepEqual(await accounts.sources(), []);
  assert.equal(reads, 1);
  const listing = await accounts.sources({ withStatus: true, refresh: true });
  assert.equal(listing.connected, true);
  assert.equal(listing.items[0]?.id, 'account:store');
  assert.deepEqual(await accounts.sources({ awaitDelegations: true }), listing.items);
  assert.equal(reads, 2);
});

test('local storefront is usable while the enterprise directory loads and refreshes are combined', { timeout: 5000 }, async t => {
  const db = new ControlDatabase(':memory:');
  const store = new PlatformCredentials(db, join(home, 'deferred-delegations'));
  const accounts = new ServiceAccounts(store, () => 'https://enterprise.example/api/auth');
  const origin = 'https://enterprise.example', issuer = origin + '/api/auth', external = 'https://partner.example';
  const id = 'enterprise', binding = { id: randomUUID(), name: 'Partner', issuer: external + '/api/auth', purposes: ['market:read'] };
  store.save(id, issuer, { id, issuer, subject: 'caller', name: 'Enterprise', username: 'Caller', state: 'connected',
    connectedAt: 1 }, { access: 'fixture', expiresAt: Date.now() + 120_000 });
  const expiresAt = new Date(Date.now() + 60_000).toISOString();
  const directory = (issuer: string, subject: string, site: string) => ({
    version: 1, issuer, subject, name: site, serviceId: site, revision: 'fixture', expiresAt, models: null,
    markets: [{ id: 'market', issuer, name: 'Marketplace', url: site, resource: site + '/api', capabilities: ['browse'] }],
  });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = globalThis.fetch;
  let remoteReads = 0;
  t.after(() => { release(); globalThis.fetch = original; accounts.close(); db.close(); });
  globalThis.fetch = async input => {
    if (String(input) === origin + '/api/v1/services?delegations=summary')
      return Response.json({ ...directory(issuer, 'caller', origin), delegationDirectory: origin + '/api/v1/services/delegations',
        delegations: [{ ...binding, status: 'loading' }] });
    assert.equal(String(input), origin + '/api/v1/services/delegations');
    remoteReads++;
    await gate;
    return Response.json({ items: [{ ...binding, directory: directory(binding.issuer, 'partner-account', external) }] });
  };
  assert.deepEqual((await accounts.sources()).map(service => service.url), [origin]);
  const pending = accounts.sources({ awaitDelegations: true });
  assert.deepEqual((await accounts.sources()).map(service => service.url), [origin]);
  release();
  assert.deepEqual((await pending).map(service => service.url), [origin, external]);
  assert.deepEqual((await accounts.sources({ awaitDelegations: true })).map(service => service.url), [origin, external]);
  assert.equal(remoteReads, 1);
});

const manifest = distributionManifest.parse({ schemaVersion: 2, id: 'author/test-app', extensionId: 'test-app', kind: 'app', version: '1.0.0', entry: 'app.json', name: 'Test',
  requirements: { version: 1, environments: [{ modes: ['host-unrestricted'], platforms: ['win32'], capabilities: ['host-filesystem'], runtimes: [] },
    { modes: ['project-isolated'], platforms: ['linux'], architectures: ['arm64'], capabilities: [], runtimes: [] }] } });

test('publishing preflight and packing reject inconsistent tool inputs before writing a ZIP', async () => {
  const dir = join(home, 'invalid-input'), archive = join(home, 'invalid-input.zip');
  mkdirSync(dir);
  const tools = [{ name: 'report_issue', inputSchema: { type: 'object', required: ['title'], additionalProperties: false } }];
  writeFileSync(join(dir, 'app.json'), JSON.stringify({ id: manifest.extensionId, version: manifest.version,
    mcp: { servers: { main: { adapter: { tools } } } } }));
  for (const file of [undefined, archive]) await assert.rejects(packExtension(dir, file, manifest), /report_issue.*title/);
  assert.equal(existsSync(archive), false);
});

test('deterministic package excludes private data; streaming unpack validates signed declaration', async () => {
  const source = join(home, 'source'); mkdirSync(join(source, 'data'), { recursive: true }); mkdirSync(join(source, '.pi'), { recursive: true });
  writeFileSync(join(source, 'app.json'), JSON.stringify({ id: 'test-app', version: '1.0.0' }));
  writeFileSync(join(source, 'main.js'), 'export const value = 1;');
  writeFileSync(join(source, '.env'), 'SECRET=do-not-publish'); writeFileSync(join(source, 'data/private.txt'), 'private'); writeFileSync(join(source, '.pi/private.txt'), 'private');
  const first = join(home, 'first.zip'), second = join(home, 'second.zip');
  await packExtension(source, first, manifest); await packExtension(source, second, manifest);
  const estimate = await packExtension(source, undefined, manifest);
  assert.equal(estimate.measuredBytes, readFileSync(first).length);
  assert.deepEqual(readFileSync(first), readFileSync(second));
  const output = join(home, 'unpacked'); await unpackExtension(first, output, manifest);
  assert.equal(readFileSync(join(output, 'main.js'), 'utf8'), 'export const value = 1;');
  assert.equal(existsSync(join(output, '.env')), false); assert.equal(existsSync(join(output, 'data')), false);
  await assert.rejects(unpackExtension(first, join(home, 'tampered'), { ...manifest, version: '2.0.0' }), /签名不一致/);
});

test('publisher targets survive pack and unpack without expanding local permissions', async () => {
  const { editRequirements, emptyGroup, releaseRequirements } = await import('../../../resources/apps/pinory-store/ui/release-targets.ts');
  const group = emptyGroup();
  group.targets = ['win32', 'darwin'];
  const draft = { version: 1 as const, groups: [group] };
  const local = { ...manifest, requirements: releaseRequirements(draft)! };
  const dir = join(home, 'local-only'), zip = join(home, 'local-only.zip');
  mkdirSync(dir);
  writeFileSync(join(dir, 'app.json'), JSON.stringify({ id: manifest.extensionId, version: manifest.version }));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dependencies: { example: '1.0.0' } }));
  await assert.rejects(packExtension(dir, zip, local), /锁文件/);
  writeFileSync(join(dir, 'package.json'), '{}');
  await packExtension(dir, zip, local);
  const installed = await unpackExtension(zip, join(home, 'local-only-install'), local);
  const matches = (record: typeof local, platform: string, mode: 'host-unrestricted' | 'project-isolated') =>
    assessExecution(record.requirements, { platform, architecture: platform === 'darwin' ? 'arm64' : 'x64', mode, known: true, capabilities: [], runtimes: [] }).status;
  for (const platform of ['win32', 'darwin']) assert.equal(matches(installed, platform, 'host-unrestricted'), 'compatible');
  assert.equal(matches(installed, 'linux', 'project-isolated'), 'incompatible');
  group.targets.push('isolated-linux');
  const mixed = { ...manifest, requirements: releaseRequirements(draft)! };
  assert.deepEqual(releaseRequirements(editRequirements(mixed.requirements)), mixed.requirements);
  assert.equal(matches(mixed, 'linux', 'project-isolated'), 'compatible');
  assert.equal(matches(mixed, 'linux', 'host-unrestricted'), 'incompatible');
  await packExtension(dir, join(home, 'mixed.zip'), mixed);
});

test('the marketplace uses the same theme format as local installs and checks the signed identity', async () => {
  const theme = { format: 'pinory-workspace-theme', schemaVersion: 4, id: 'custom', name: 'Custom', frontend:testFrontend };
  const published = distributionManifest.parse({ ...manifest, kind: 'theme', extensionId: 'custom', entry: 'theme.json' });
  const open = async (definition: unknown, record = published) =>
    readWorkspaceThemeArchive(await pageZip(definition, [], record), published);
  assert.deepEqual((await open(theme)).theme, theme);
  await assert.rejects(open({ ...theme, id: 'another' }), /扩展标识不一致/);
  await assert.rejects(open({ schemaVersion: 1, id: theme.id, name: theme.name, colors: fallbackUiColors }), /theme\.json/);
  await assert.rejects(open(theme, { ...published, version: '2.0.0' }), /版本不一致/);
});

test('the signed marketplace installer requires confirmation and preserves shared project layout on update', async t => {
  const { controlPlane } = await import('../control-plane/index.ts');
  const { resolveWorkspaceThemeAccess, workspacePresentationForProject, closeWorkspacePresentation } = await import('../control-plane/workspace-presentation.ts');
  const { serviceAccounts, closeServiceAccounts } = await import('./index.ts');
  const { manageServicePackage } = await import('./packages.ts');
  const { closeMarketSharing } = await import('./market-delivery.ts');
  t.after(async () => { await closeMarketSharing(); closeServiceAccounts(); closeWorkspacePresentation(); });
  const project = join(home, 'market-theme-project');
  mkdirSync(project);
  const core = controlPlane();
  core.projects.create({ id: 'theme-market', name: '主题项目', path: project, summary: '', executionMode: 'host-unrestricted' });
  const owner = await core.identity.initialize('owner', 'theme-market-test-password');
  const library = workspacePresentationForProject({ userId: owner.session.userId, deviceId: 'test' }, project,
    resolveWorkspaceThemeAccess(false, core.identity.ownerIdentity()!, 'host-unrestricted'));
  const marketUrl = 'https://theme-market.example', resource = marketUrl + '/api', marketId = 'theme-market';
  const packageId = randomUUID(), competingId = randomUUID();
  const accounts = serviceAccounts();
  t.mock.method(accounts, 'source', async () => ({
    accountId: 'buyer', market: { id: marketId, name: 'Theme market', url: marketUrl,
      issuer: marketUrl + '/api/auth', resource, capabilities: ['browse'] },
  }));
  t.mock.method(accounts, 'destinationToken', async () => 'fixture-token');
  const keys = await generateKeyPair('EdDSA');
  const publicJwk = { ...await exportJWK(keys.publicKey), alg: 'EdDSA', kid: 'fixture' };
  const definition = { format: 'pinory-workspace-theme', schemaVersion: 4, id: 'signed-workspace',
    name: 'Signed theme', frontend:{...testFrontend,state:['layout']} };
  const fixture = async (version: string, item: string, slug: string) => {
    const record = distributionManifest.parse({ ...manifest, id: 'author/' + slug, extensionId: definition.id,
      kind: 'theme', entry: 'theme.json', version, requirements: {
        version: 1, environments: [{ modes: ['host-unrestricted'], platforms: [process.platform], capabilities: [], runtimes: [] }],
      } });
    const archive = Buffer.from(await pageZip({ ...definition, name: definition.name + ' ' + version }, [], record));
    const sha256 = createHash('sha256').update(archive).digest('hex');
    const signature = await new SignJWT({ package_id: item, market_id: marketId, size_bytes: archive.byteLength,
      sha256, version, manifest: record }).setProtectedHeader({ alg: 'EdDSA', typ: 'pinory-artifact+jwt', kid: 'fixture' })
      .setIssuer(marketUrl).setAudience('pinory-package').setExpirationTime('1m').sign(keys.privateKey);
    const release = { id: randomUUID(), version };
    return { item, slug, archive, ticket: { sha256, signature, transfer: 'download_' + release.id, url: resource + '/downloads/' + release.id }, release };
  };
  const first = await fixture('1.0.0', packageId, 'theme');
  const next = await fixture('1.1.0', packageId, 'theme');
  const unrelated = await fixture('1.2.0', competingId, 'other');
  const releases = [first, next, unrelated];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.origin, marketUrl);
    if (url.pathname === '/.well-known/pinory-market-jwks.json') return Response.json({ keys: [publicJwk] });
    if (url.pathname.startsWith('/api/transfers/')) {
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-token');
      const [, , , transfer, operation] = url.pathname.split('/');
      const item = releases.find(entry => transfer === entry.ticket.transfer); assert.ok(item);
      if (operation === 'receipt') { assert.equal(JSON.parse(String(init?.body)).sha256, item.ticket.sha256); return Response.json({}); }
      assert.equal(operation, 'content');
      const start = Number(url.searchParams.get('start')), end = Number(url.searchParams.get('end'));
      assert.ok(start >= 0 && end >= start && end < item.archive.length);
      return new Response(new Uint8Array(item.archive.subarray(start, end + 1)), {status: 206});
    }
    const [, , , id, action] = url.pathname.split('/');
    const matches = releases.filter(entry => entry.item === id);
    assert.ok(matches.length);
    if (action === 'download-ticket') {
      const selected = matches.find(entry => entry.release.id === JSON.parse(String(init?.body)).releaseId);
      assert.ok(selected);
      return Response.json(selected.ticket);
    }
    return Response.json({ publisher_slug: 'author', slug: matches[0]!.slug, kind: 'theme', releases: matches.map(entry => entry.release) });
  });
  const install = (entry: typeof first, overwrite?: boolean) => withRequestIdentity(owner.session, () =>
    manageServicePackage(project, { action: 'install', sourceId: 'fixture', packageId: entry.item, releaseId: entry.release.id, overwrite }));
  await install(first);
  const initial = library.listThemes()[0]!;
  library.activate(null, 'standard', initial.key, undefined, 'project');
  const state = library.activeThemeData(initial.key)!;
  const saved = state.store.save(project, state.id, null, { layout: [12, 36] });
  await assert.rejects(install(next), /确认覆盖/);
  await assert.rejects(install(unrelated, true), /其他来源/);
  assert.equal(library.listThemes()[0]?.key, initial.key);
  await install(next, true);
  const updated = library.listThemes();
  assert.deepEqual(updated.map(entry => entry.version), ['1.1.0']);
  const newState = library.activeThemeData(updated[0]!.key)!;
  assert.deepEqual(newState.store.load(project, newState.id), saved);
  const index = await withRequestIdentity(owner.session, () => manageServicePackage(project, { action: 'installed' }));
  assert.deepEqual((index as { items: { kind: string; origin?: unknown }[] }).items.find(item => item.kind === 'theme')?.origin,
    { marketUrl, packageId });
});

test('case collision and interrupted extraction fail, and environment candidates cannot cross-match', async () => {
  const archive = join(home, 'collision.zip'), zip = new ZipFile();
  zip.addBuffer(Buffer.from('one'), 'File.txt'); zip.addBuffer(Buffer.from('two'), 'file.txt'); zip.end();
  await pipeline(zip.outputStream, createWriteStream(archive));
  await assert.rejects(unpackExtension(archive, join(home, 'collision'), manifest), /不安全/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(unpackExtension(join(home, 'first.zip'), join(home, 'cancelled'), manifest, controller.signal));
  assert.equal(assessExecution(manifest.requirements, { mode: 'project-isolated', platform: 'linux', architecture: 'x64', capabilities: [], runtimes: [], known: true }).status, 'incompatible');
  assert.equal(distributionManifest.safeParse({ ...manifest, version: '01.0.0' }).success, false);
});

test('unconnected marketplace discovery is local and does not contact any service', async () => {
  const { serviceAccounts, closeServiceAccounts } = await import('./index.ts');
  const original = globalThis.fetch; let requests = 0;
  globalThis.fetch = async () => { requests++; throw new Error('unexpected network'); };
  try { assert.deepEqual(await serviceAccounts().sources(), []); assert.equal(requests, 0); }
  finally { globalThis.fetch = original; closeServiceAccounts(); }
});

test('package versions fail closed when host facts are missing and reject older hosts before installation', () => {
  const requirements = { ...manifest.requirements, minPinoryVersion: '2.0.0', minHostApiVersion: '1.0.0' };
  const target = { mode: 'host-unrestricted' as const, platform: 'win32', capabilities: ['host-filesystem'], runtimes: [], known: true };
  assert.equal(assessExecution(requirements, target).status, 'check-required');
  assert.equal(assessExecution(requirements, { ...target, pinoryVersion: '1.9.9', hostApiVersion: '1.0.0' }).status, 'incompatible');
  assert.equal(assessExecution(requirements, { ...target, pinoryVersion: '2.0.0', hostApiVersion: '1.0.0' }).status, 'compatible');
});

test('generic browser requirements accept either provider and missing-runtime messages use the generic name', () => {
  const requirements = { ...manifest.requirements, environments: manifest.requirements.environments.map(env => ({ ...env, runtimes: ['browser'] })) };
  const target = { mode: 'host-unrestricted' as const, platform: 'win32', architecture: 'x64', capabilities: ['host-filesystem'], runtimes: [], known: true };
  for (const browser of ['browser', 'chromium', 'fingerprint-chromium']) {
    assert.equal(assessExecution(requirements, { ...target, runtimes: [browser] }).status, 'compatible');
  }
  assert.deepEqual(assessExecution(requirements, target), { status: 'incompatible', reasons: ['需要准备运行环境：浏览器'] });
  const specific = { ...requirements, environments: requirements.environments.map(env => ({ ...env, runtimes: ['fingerprint-chromium'] })) };
  assert.deepEqual(assessExecution(specific, { ...target, runtimes: ['chromium'] }), { status: 'incompatible', reasons: ['需要准备运行环境：浏览器'] });
});

test('publication renders declared artwork but never copies icons from excluded data directories', async () => {
  const { publicationIcon } = await import('./publishing-source.ts');
  const path = join(home, 'icon-source');
  mkdirSync(join(path, 'data'), { recursive: true });
  writeFileSync(join(path, 'index.html'), '<title>Icon fixture</title>');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" fill="#2463ed"/></svg>';
  writeFileSync(join(path, 'icon.svg'), svg); writeFileSync(join(path, 'data/icon.svg'), svg);
  const source = { id: 'icon-source', name: 'Icon source', kind: 'app' as const, scope: 'project' as const, path };
  const view = { entry: 'index.html', iconAsset: 'icon.svg' };
  await assert.rejects(publicationIcon({ ...source, icon: 'folder', iconViews: [{ entry: 'index.html' }] }), /缺少应用图标/);
  await assert.rejects(publicationIcon({ ...source, iconViews: [view, { entry: 'index.html', iconAsset: 'missing.svg' }] }), /missing.svg/);
  const png = await publicationIcon({ ...source, iconViews: [view] });
  assert.equal(Buffer.from(png!, 'base64').readUInt32BE(20), 128);
  await assert.rejects(publicationIcon({ ...source, iconViews: [view, { ...view, iconAsset: 'data/icon.svg' }] }), /可分发/);
  writeFileSync(join(path, 'icon.svg'), svg.replace('0 0 24 24', '0 0 16 24'));
  await assert.rejects(publicationIcon({ ...source, icon: 'folder', iconViews: [view] }), /正方形/);
});
