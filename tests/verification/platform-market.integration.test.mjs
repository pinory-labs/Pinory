import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { cp, mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire, registerHooks, stripTypeScriptTypes } from 'node:module';
import { readWorkspaceThemeArchive } from '../../resources/extension-runtime/workspace-theme-archive.ts';
import { themeZip, wallpaperPng } from '../fixtures/workspace-theme.ts';

import { exportWorkspaceThemeContract } from '../../scripts/export-workspace-theme-contract.mjs';

const loginOnly = process.env.PINORY_ACCOUNT_LOGIN_UI_ACCEPTANCE === 'true';
const browseOnly = process.env.PINORY_MARKET_BROWSE_ACCEPTANCE === 'true';
const verifyBots = process.env.PINORY_BOT_ACCEPTANCE === 'true';
const verifyManagement = process.env.PINORY_MARKET_MANAGEMENT_ACCEPTANCE === 'true';
const verifyCommunityUi = process.env.PINORY_COMMUNITY_UI === 'true';
const verifyPaidPeers = process.env.PINORY_PAID_PEER_ACCEPTANCE === 'true';
test(verifyPaidPeers ? 'paid archive: marketplace purchase, authenticated peer delivery and refund' : verifyCommunityUi ? 'cross-storefront discovery, filtering and saved items' : browseOnly ? 'embedded marketplace: authenticated catalog, outage and recovery' : verifyManagement ? 'one account system serves two marketplaces; a second authority cannot join either store' : loginOnly ? 'real account service: bound Pinory login in a browser' :
  'real independent account and marketplace: native publish, review, other account install and transactional update',
{ skip: process.env.PINORY_PLATFORM_ACCEPTANCE !== 'true', timeout: verifyBots ? 600000 : 360000 }, async t => {
  const original = process.cwd();
  const userRoot = resolve(process.env.PINORY_USER_SOURCE ?? '../pinory-user'), storeRoot = resolve(process.env.PINORY_STORE_SOURCE ?? '../pinory-store');
  if (verifyBots) {
    const modelRoot = resolve(process.env.TEST_MODEL_PROJECT ?? join(userRoot, '../pinory-model'));
    assert.ok(existsSync(join(modelRoot, 'dist/main.js')), `Build the test model gateway or set TEST_MODEL_PROJECT: ${modelRoot}`);
    process.env.TEST_MODEL_PROJECT = modelRoot;
  }
  await exportWorkspaceThemeContract(storeRoot);
  const home = await mkdtemp(join(tmpdir(), 'pinory-market-live-'));
  process.env.PINORY_HOME = join(home, 'host');
  process.env.PINORY_SYSTEM_CONFIG = join(home,'pinory.system.json');
  await writeFile(process.env.PINORY_SYSTEM_CONFIG,JSON.stringify({commercial:true,accountUrl:'http://127.0.0.1:4892'}));
  const fixtureWeb = process.env.PINORY_ACCEPTANCE_USER_WEB;
  const userWeb = fixtureWeb ? join(home, 'account-web') : userRoot;
  if (fixtureWeb) await cp(fixtureWeb, join(userWeb, 'dist/web'), { recursive: true });
  const storeWeb = process.env.PINORY_ACCEPTANCE_STORE_WEB ? join(home,'store-web') : storeRoot;
  if (storeWeb!==storeRoot) await cp(resolve(process.env.PINORY_ACCEPTANCE_STORE_WEB),join(storeWeb,'dist/web'),{recursive:true});
  // TSC source imports use output .js names. Transform only the services'
  // sources in this test process. Preloading tsx via NODE_OPTIONS also affects
  // the child Pinory and rewrites its serialized Linux supervisor script.
  const sourceRoots = [[userRoot, 'src'], [storeRoot, 'src'], [userRoot, 'tests']]
    .map(([root, dir]) => pathToFileURL(join(root, dir) + '/').href);
  const externalSource = url => sourceRoots.some(root => url?.startsWith(root));
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (externalSource(context.parentURL) && specifier.startsWith('.') && specifier.endsWith('.js')) {
        const source = new URL(specifier.slice(0, -3) + '.ts', context.parentURL);
        if (externalSource(source.href) && existsSync(fileURLToPath(source))) return nextResolve(source.href, context);
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (externalSource(url) && url.endsWith('.ts'))
        return { format: 'module', source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'), { mode: 'transform' }), shortCircuit: true };
      return nextLoad(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const module = (root, file) => import(pathToFileURL(join(root, file)).href);
  const userDb = await module(userRoot, 'src/infra/db.ts'), storeDb = await module(storeRoot, 'src/infra/db.ts');
  const userBuilder = await module(userRoot, 'src/server.ts'), userConfig = await module(userRoot, 'src/config.ts');
  const storeBuilder = await module(storeRoot, 'src/server.ts'), storeConfig = await module(storeRoot, 'src/config.ts');
  const { createAuth } = await module(userRoot, 'src/identity/auth.ts');
  const userRequire = createRequire(join(userRoot, 'package.json'));
  const { getMigrations } = await import(pathToFileURL(userRequire.resolve('better-auth/db/migration')).href);
  const opened = [], databases = [], admins = [];
  let plane, accounts, host;
  t.after(async () => {
    try {
      console.log('[platform] closing host control');
      await host?.close();
      console.log('[platform] closing marketplace delivery');
      await (await import('../../app/core/platform/market-delivery.ts')).closeMarketSharing();
      (await import('../../app/core/platform/index.ts')).closeServiceAccounts(); plane?.closeControlPlane();
      for (const server of opened.reverse()) {
        console.log('[platform] closing', server.cfg.PUBLIC_URL);
        server.app.server.closeAllConnections();
        await server.app.close();
      }
      console.log('[platform] removing test databases');
      for (const [pool, name] of databases.reverse()) await pool.query('DROP DATABASE "' + name + '" WITH (FORCE)');
      for (const pool of admins) await pool.end();
    } finally {
      process.chdir(original);
      // Stop the on-demand compiler before removing test-owned files on Windows.
      (await import('esbuild')).stop();
      if (existsSync(join(home, 'project'))) {
        const { removeProjectExecutionEnvironments } = await import('../../app/core/execution-lifecycle.ts');
        await removeProjectExecutionEnvironments(join(home, 'project'), join(home, 'host', '.pi', 'pinory'));
      }
      assert.equal(dirname(home), resolve(tmpdir())); await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
  try {
  const database = async (db, base, name) => {
    assert.ok(new URL(base).pathname.endsWith('_test'), 'dedicated test database required');
    const pool = db.createPool(base); admins.push(pool); const id = 'pinory_' + name + '_' + randomUUID().replaceAll('-', '') + '_test';
    await pool.query('CREATE DATABASE "' + id + '"'); databases.push([pool, id]); const url = new URL(base); url.pathname = '/' + id; return url.href;
  };
  const startUser = async (port, name) => {
    const cfg = userConfig.readConfig({ NODE_ENV: 'test', PUBLIC_URL: 'http://127.0.0.1:' + port, PORT: String(port), SERVICE_NAME: name,
      DATABASE_URL: await database(userDb, process.env.TEST_USER_DATABASE_URL ?? 'postgres://pinory:pinory-development-only@127.0.0.1:15482/pinory_user_test', 'chain_user'),
      AUTH_SECRET: randomBytes(32).toString('hex'), ENCRYPTION_KEY: randomBytes(32).toString('hex'),
      MODEL_SERVICE_ENABLED: verifyBots ? 'true' : 'false', ALLOW_PRIVATE_MODEL_PEERS: verifyBots ? 'true' : 'false',
      ALLOW_PRIVATE_UPSTREAM: verifyBots ? 'true' : 'false' });
    process.chdir(userRoot); const initial = userDb.createPool(cfg.DATABASE_URL);
    await (await getMigrations(createAuth(initial, cfg).options)).runMigrations(); await userDb.migrateSql(initial);
    // The browser, both hosts and the admin API share one loopback address in this fixture.
    await initial.query("UPDATE p_service_settings SET settings=settings || '{\"httpRateLimitMax\":10000}'::jsonb WHERE singleton");
    await initial.end();
    process.chdir(userWeb);
    const user = await userBuilder.createServer(cfg); opened.push(user); await user.app.listen({ port, host: '127.0.0.1' });
    process.chdir(original);
    return user;
  };
  const user = await startUser(4892, 'Acceptance accounts'), cfg = user.cfg;
  const { ensureNativeClient, nativeClientId } = await module(userRoot,'src/identity/native.ts');
  await user.pool.query(`UPDATE "oauthClient" SET scopes=scopes-'market:community' WHERE "clientId"=$1`,[nativeClientId]);
  await ensureNativeClient(user.pool,user.auth,cfg);
  assert.ok((await user.pool.query('SELECT scopes FROM "oauthClient" WHERE "clientId"=$1',[nativeClientId])).rows[0].scopes.includes('market:community'));
  console.log('[platform] account service ready');
  const req = async (server, path, body, cookie = '', method = body ? 'POST' : 'GET') => {
    const response = await server.app.inject({ method, url: path, headers: { origin: server.cfg.PUBLIC_URL, cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, payload: body });
    assert.ok(response.statusCode >= 200 && response.statusCode < 300, response.statusCode + ' ' + path + ' ' + response.body); return response;
  };
  const signup = async (name, admin = false, server = user, displayName = name) => {
    const r = await server.app.inject({method:'POST',url:'/api/auth/sign-up/email',remoteAddress:'127.0.0.'+(name.length+name.charCodeAt(0)),headers:{origin:server.cfg.PUBLIC_URL},payload:{email:name+'@acceptance.test',name:displayName,password:'Strong-Test-Password-121!'}});
    assert.equal(r.statusCode,200,r.body);
    const result = r.json(); if (admin) await server.pool.query("INSERT INTO p_roles(user_id,role) VALUES($1,'admin')", [result.user.id]);
    return { ...result.user, cookie: r.headers['set-cookie'].map(value => value.split(';')[0]).join('; ') };
  };
  const admin = await signup('admin', true, user, '管理员'), author = await signup('author'), buyer = await signup('buyer');
  const startMarket = async (identity, admin, port, name) => {
    const publicUrl = 'http://127.0.0.1:' + port;
    const connection = (await req(identity, '/api/v1/admin/market-connections', { name, publicUrl }, admin.cookie)).json().connection;
    const marketCfg = storeConfig.readConfig({ NODE_ENV: 'test', PUBLIC_URL: publicUrl, PORT: String(port),
      DATABASE_URL: await database(storeDb, process.env.TEST_STORE_DATABASE_URL ?? 'postgres://pinory:pinory-development-only@127.0.0.1:15483/pinory_store_test', 'chain_store'),
      ENCRYPTION_KEY: randomBytes(32).toString('hex'), MARKET_ID: connection.marketId, IDENTITY_ISSUER: identity.cfg.issuer, IDENTITY_RESOURCE: identity.cfg.resource,
      IDENTITY_CLIENT_ID: connection.clientId, IDENTITY_CLIENT_SECRET: connection.clientSecret, IDENTITY_SERVICE_KEY: connection.serviceKey,
      ADMIN_SUBJECTS: admin.id, STORAGE_DRIVER: 'local', STORAGE_PATH: join(home, 'artifacts-' + port), UPLOAD_TEMP_PATH: join(home, 'uploads-' + port), ACCOUNT_CONNECTION_FILE: join(home, 'no-connection-' + port + '.json') });
    process.chdir(storeRoot); const initial = storeDb.createPool(marketCfg.DATABASE_URL); await storeDb.migrateSql(initial); await initial.end();
    // Resolve the independently built storefront from the store checkout.
    process.chdir(storeWeb);
    const store = await storeBuilder.createServer(marketCfg); opened.push(store); await store.app.listen({ port, host: '127.0.0.1' });
    process.chdir(original);
    const verifyMarket = () => identity.app.inject({ method: 'POST', url: '/api/v1/integrations/market/verify', headers: { authorization: 'Bearer ' + connection.serviceKey }, payload: { clientId: connection.clientId, publicUrl } });
    const verified = await verifyMarket(); assert.equal(verified.statusCode, 200, verified.body);
    return { store, marketCfg, connection, verifyMarket };
  };
  const { store, marketCfg, connection, verifyMarket } = await startMarket(user, admin, 4893, 'Acceptance store');
  console.log('[platform] store ready');
  if (verifyManagement) {
    const alternate = await startUser(4894, 'Second account system');
    const alternateAdmin = await signup('alt-admin', true, alternate);
    const alternateAuthor = await signup('alt-author', false, alternate);
    const linked = (await req(alternate, '/api/v1/admin/market-connections', {
      name: marketCfg.MARKET_NAME, publicUrl: marketCfg.PUBLIC_URL, marketId: marketCfg.MARKET_ID,
    }, alternateAdmin.cookie)).json().connection;
    const shopAdmin = 'pns_session=' + randomBytes(32).toString('hex');
    const storeCrypto = await module(storeRoot, 'src/infra/crypto.ts');
    const marketUser = randomUUID();
    await store.pool.query('INSERT INTO s_users (id,issuer,subject,name) VALUES ($1,$2,$3,$4)',
      [marketUser, cfg.issuer, admin.id, admin.name]);
    await store.pool.query(`INSERT INTO s_sessions(id_hash,user_id,access_cipher,token_expires_at,expires_at)
      VALUES($1,$2,$3,now()+interval '1 hour',now()+interval '1 day')`,
    [storeCrypto.hash(shopAdmin.slice('pns_session='.length)), marketUser, storeCrypto.encrypt('fixture', marketCfg.ENCRYPTION_KEY)]);
    const imported = await store.app.inject({method:'POST',url:'/api/admin/account-connection',headers:{cookie:shopAdmin,origin:marketCfg.PUBLIC_URL},payload:linked});
    assert.equal(imported.statusCode,409); assert.equal(imported.json().error.code,'ACCOUNT_ALREADY_BOUND');
    assert.equal(existsSync(marketCfg.connectionFile),false);
    assert.deepEqual((await req(alternate,'/api/v1/account/marketplaces',undefined,alternateAuthor.cookie)).json().items,[]);
    await assert.rejects(storeBuilder.createServer({...marketCfg, IDENTITY_ISSUER:alternate.cfg.issuer, IDENTITY_RESOURCE:alternate.cfg.resource}), /different marketplace or account system/);
    assert.equal((await req(store,'/api/admin/account-connection',connection,shopAdmin)).json().restartRequired,true);
    const login = await store.app.inject('/api/login?' + new URLSearchParams({ issuer: alternate.cfg.issuer }));
    assert.equal(login.statusCode,401,login.body);
    assert.equal((await store.pool.query('SELECT account_issuer FROM s_login_flows')).rowCount,0);
    const ownLogin = await store.app.inject('/api/login');
    assert.equal(new URL(ownLogin.headers.location).origin,cfg.PUBLIC_URL);
    const secondMarket = await startMarket(user, admin, 4897, 'Second marketplace');
    const authorMarkets = (await req(user, '/api/v1/account/marketplaces', undefined, author.cookie)).json().items;
    assert.deepEqual(new Set(authorMarkets.map(row => row.marketId)), new Set([marketCfg.MARKET_ID, secondMarket.marketCfg.MARKET_ID]));
    const path = '/api/v1/account/marketplaces/' + marketCfg.MARKET_ID;
    const publication = { extensionId: 'notes', name: 'Notes', kind: 'app', summary: 'Account console', licenseMode: 'licensed' };
    const ownPackage = (await req(user, path + '/publisher/packages', publication, author.cookie)).json();
    const secondPath = '/api/v1/account/marketplaces/' + secondMarket.marketCfg.MARKET_ID;
    const secondPackage = (await req(user, secondPath + '/publisher/packages', publication, author.cookie)).json();
    assert.notEqual(secondPackage.productId,ownPackage.productId);
    for (const [consolePath,published] of [[path,ownPackage],[secondPath,secondPackage]]) {
      const system=user, owner=author;
      const owned = (await req(system, consolePath + '/publisher/packages', undefined, owner.cookie)).json().items;
      assert.deepEqual(owned.map(r => r.id), [published.id]);
      for (let i = 0; i < 50; i++) {
        if ((await system.pool.query('SELECT 1 FROM p_products WHERE id=$1 AND owner_id=$2', [published.productId, owner.id])).rowCount) break;
        await delay(30);
      }
      assert.equal((await system.pool.query('SELECT 1 FROM p_products WHERE id=$1 AND owner_id=$2', [published.productId, owner.id])).rowCount, 1);
    }
    assert.equal((await alternate.pool.query('SELECT 1 FROM p_products WHERE id=$1', [ownPackage.productId])).rowCount, 0);
    const cross = await alternate.app.inject({ url: path + '/publisher/packages/' + ownPackage.id, headers: { cookie: alternateAuthor.cookie } });
    assert.equal(cross.statusCode, 404, cross.body);
    const foreignReview = await alternate.app.inject({ url: path + '/admin/review', headers: { cookie: alternateAdmin.cookie } });
    assert.equal(foreignReview.statusCode, 404, foreignReview.body);
    const signing = await module(userRoot, 'src/infra/crypto.ts');
    const secondarySigner = await signing.createSigner(alternate.pool, alternate.cfg);
    const target = '/api/admin/review';
    const spoof = await secondarySigner.sign(marketCfg.PUBLIC_URL + '/api',
      { sub: admin.id, name: admin.name, market: marketCfg.MARKET_ID, method: 'GET', target, role: 'review' }, 30, 'pinory-market-operation+jwt');
    assert.equal((await store.app.inject({ url: target, headers: { authorization: 'Bearer ' + spoof } })).statusCode, 403);
    const sameSubject = await secondarySigner.sign(marketCfg.PUBLIC_URL + '/api',
      { sub: author.id, name: author.name, market: marketCfg.MARKET_ID, method: 'GET', target: '/api/publisher/packages', role: 'author' }, 30, 'pinory-market-operation+jwt');
    const separated = await store.app.inject({ url: '/api/publisher/packages', headers: { authorization: 'Bearer ' + sameSubject } });
    assert.equal(separated.statusCode, 403, separated.body);
    const draft = (await req(user, path + '/publisher/packages/' + ownPackage.id + '/releases',
      { version: '1.0.0', notes: 'Review' }, author.cookie)).json();
    const manifest = { schemaVersion: 2, extensionId: 'notes', id: ownPackage.publisher_slug + '/' + ownPackage.slug,
      kind: 'app', version: '1.0.0', name: 'Notes', entry: 'app.json', requirements: {
        version: 1, environments: [{ modes: ['host-unrestricted', 'project-isolated'], platforms: ['win32', 'linux', 'darwin'], capabilities: [], runtimes: [] }],
      } };
    const { ZipFile } = createRequire(join(storeRoot, 'package.json'))('yazl');
    const archive = new ZipFile();
    archive.addBuffer(Buffer.from(JSON.stringify(manifest)), 'pinory-package.json');
    archive.addBuffer(Buffer.from(JSON.stringify({ id: 'notes', version: '1.0.0' })), 'app.json');
    archive.end();
    const bytes = [];
    for await (const chunk of archive.outputStream) bytes.push(chunk);
    const zip = Buffer.concat(bytes), attachment = new FormData();
    attachment.set('archive', new Blob([zip], { type: 'application/zip' }), 'notes.zip');
    const uploaded = await fetch(cfg.PUBLIC_URL + path + '/publisher/releases/' + draft.id + '/archive', {
      method: 'POST', headers: { origin: cfg.PUBLIC_URL, cookie: author.cookie }, body: attachment,
    });
    assert.equal(uploaded.status, 201, await uploaded.text());
    const reviewItems = (await req(user, path + '/admin/review?status=review', undefined, admin.cookie)).json().items;
    assert.ok(reviewItems.some(row => row.id === draft.id));
    const readArchive = await req(user, path + '/admin/releases/' + draft.id + '/archive', undefined, admin.cookie);
    assert.deepEqual(readArchive.rawPayload, zip);
    const reviews = (await req(user, path + '/admin/bot-listings', undefined, admin.cookie)).json();
    assert.deepEqual(reviews.items, []);
    for (let i = 0; i < 50; i++) {
      if ((await store.pool.query('SELECT commercial_registered FROM s_releases WHERE id=$1', [draft.id])).rows[0].commercial_registered) break;
      await delay(30);
    }
    await req(user, path + '/admin/releases/' + draft.id + '/review', { action: 'publish', note: '跨账号商城审核通过' }, admin.cookie);
    assert.equal((await store.pool.query('SELECT status FROM s_releases WHERE id=$1', [draft.id])).rows[0].status, 'published');
    // An old browser session from a foreign issuer cannot inherit a matching subject.
    const shoppingSession = async (market, shopper, issuer) => {
      const uid = randomUUID(), secret = randomBytes(32).toString('hex');
      const {rows} = await market.pool.query(`INSERT INTO s_users(id,issuer,subject,name) VALUES($1,$2,$3,$4)
        ON CONFLICT(issuer,subject) DO UPDATE SET name=excluded.name RETURNING id`,[uid,issuer,shopper.id,shopper.name]);
      await market.pool.query(`INSERT INTO s_sessions(id_hash,user_id,access_cipher,token_expires_at,expires_at)
        VALUES($1,$2,$3,now()+interval '1 hour',now()+interval '1 day')`,
        [storeCrypto.hash(secret),rows[0].id,storeCrypto.encrypt('test-session',market.cfg.ENCRYPTION_KEY)]);
      return 'pns_session='+secret;
    };
    const customer = await shoppingSession(store,buyer,cfg.issuer);
    const stale = await shoppingSession(store,buyer,alternate.cfg.issuer);
    assert.equal((await store.app.inject({url:'/api/session',headers:{cookie:stale}})).statusCode,401);
    const independent = await shoppingSession(secondMarket.store,buyer,cfg.issuer);
    const listing = '/api/packages/'+ownPackage.id, ticket = {releaseId:draft.id};
    const shop = async (url,body,method) => (await req(store,url,body,customer,method)).json();
    assert.ok((await shop('/api/catalog?license=licensed&q=Notes')).items.some(x=>x.id===ownPackage.id));
    assert.equal((await shop(listing)).releases[0].id,draft.id);
    assert.ok(Array.isArray((await shop(listing+'/offers')).items));
    assert.ok((await shop(listing+'/series')).items.some(x=>x.id===ownPackage.id));
    assert.equal((await shop(listing+'/favorite',{value:true},'PUT')).value,true);
    assert.equal((await shop(listing+'/community')).favorite,true);
    // The paid-peer acceptance uses an authenticated buyer to check entitlement and refunds.
    assert.equal((await store.app.inject(listing)).statusCode,401);
    assert.equal((await secondMarket.store.app.inject({url:listing,headers:{cookie:independent}})).statusCode,404);
    // Reuse the verified ZIP to exercise the two free publication modes without
    // another upload. Restore the licensed fixture before the remaining scenarios.
    try {
      for (const mode of ['identity','free']) {
        await store.pool.query('UPDATE s_packages SET license_mode=$2 WHERE id=$1',[ownPackage.id,mode]);
        assert.ok((await shop('/api/catalog?license=free')).items.some(x=>x.id===ownPackage.id));
        assert.ok(!(await shop('/api/catalog?license=licensed')).items.some(x=>x.id===ownPackage.id));
        const receipt = await shop(listing+'/download-ticket',ticket);
        assert.deepEqual((await req(store,new URL(receipt.url).pathname,undefined,customer)).rawPayload,zip);
        assert.equal((await shop(listing+'/rating',{stars:4},'PUT')).stars,4);
      }
    } finally {
      await store.pool.query('UPDATE s_packages SET license_mode=$2 WHERE id=$1',[ownPackage.id,'licensed']);
      await shop(listing+'/rating',{stars:null},'PUT');
    }
    t.diagnostic('One account system published to two independent stores; the second issuer was rejected before verification, during login and on management requests.');
    if (fixtureWeb) {
      const { chromium } = await import('playwright');
      const { verificationBrowserLaunchOptions } = await import('./context.mjs');
      const browser = await chromium.launch(verificationBrowserLaunchOptions({ width: 1360, height: 920 }));
      try {
        const authorPage = await browser.newPage();
        const reviewerPage = await browser.newPage();
        const errors = [];
        for (const [page, system, email] of [[authorPage, user, author.email], [reviewerPage, user, admin.email]]) {
          page.on('pageerror', error => errors.push(error.message));
          const login = await page.request.post(system.cfg.PUBLIC_URL + '/api/auth/sign-in/email', {
            headers: { origin: system.cfg.PUBLIC_URL }, data: { email, password: 'Strong-Test-Password-121!' },
          });
          assert.equal(login.status(), 200, await login.text());
        }
        await authorPage.goto(cfg.PUBLIC_URL + '/?' + new URLSearchParams({
          page: 'market-publications', market: marketCfg.MARKET_ID, productId: ownPackage.productId,
        }));
        await authorPage.getByRole('heading', { name: 'Notes', exact: true }).waitFor();
        const media = authorPage.locator('details').filter({ has: authorPage.locator('summary', { hasText: '图标与截图' }) });
        await media.locator('summary').click();
        await media.getByLabel('图片用途').selectOption('screenshot');
        await media.getByLabel('图片', { exact: true }).setInputFiles({ name: 'fixture.png', mimeType: 'image/png',
          buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6nDIAAAAASUVORK5CYII=', 'base64') });
        await media.getByRole('button', { name: '上传图片' }).click();
        const image = media.getByAltText('商品截图');
        await image.waitFor();
        await authorPage.waitForFunction(() => [...document.images].some(img => img.alt === '商品截图' && img.naturalWidth > 0));
        await reviewerPage.goto(user.cfg.PUBLIC_URL + '/?page=market-reviews&kind=bot');
        await reviewerPage.getByLabel('商城', { exact: true }).selectOption(marketCfg.MARKET_ID);
        assert.equal(await reviewerPage.getByLabel('账号来源').count(),0);
        await reviewerPage.getByText('这个商城暂无来自该账号系统的 Bot 申请。').waitFor();
        await reviewerPage.getByRole('tab', { name: '扩展审核' }).click();
        await reviewerPage.getByText('发行审核', { exact: true }).waitFor();
        await reviewerPage.context().addCookies([{ name: 'pns_session',
          value: shopAdmin.slice('pns_session='.length), url: marketCfg.PUBLIC_URL, httpOnly: true }]);
        const last = randomUUID();
        const cards = Array.from({ length: 31 }, (_, index) => ({
          id: index === 30 ? last : randomUUID(), name: `验收应用 ${index + 1}`,
          kind: 'app', publisher: '验收发布者', license_mode: 'free', version: '1.0.0',
        }));
        await reviewerPage.route(url => url.pathname === '/api/catalog', route => {
          const query = new URL(route.request().url()).searchParams;
          const offset = Number(query.get('offset'));
          const matches = cards.filter(card => (!query.get('kind') || card.kind === query.get('kind')) &&
            card.name.includes(query.get('q') ?? ''));
          const hasMore = offset + 30 < matches.length;
          return route.fulfill({ json: { items: matches.slice(offset, offset + 30), hasMore, nextOffset: hasMore ? offset + 30 : null } });
        });
        await reviewerPage.route(url => url.pathname === `/api/packages/${last}`, route =>
          route.fulfill({ json: { ...cards[30], releases: [], media: [] } }));
        await reviewerPage.goto(marketCfg.PUBLIC_URL);
        await reviewerPage.getByRole('button', { name: '应用', exact: true }).click();
        await reviewerPage.getByRole('textbox', { name: '搜索扩展' }).fill('验收应用');
        await reviewerPage.waitForURL(url => url.searchParams.get('q') === '验收应用');
        await reviewerPage.getByRole('button', { name: '下一页' }).click();
        await reviewerPage.waitForURL(url => url.searchParams.get('offset') === '30');
        const lastCard = reviewerPage.getByRole('button', { name: /验收应用 31/ });
        await lastCard.click();
        await reviewerPage.waitForURL(url => url.searchParams.get('package') === last);
        await reviewerPage.reload();
        await reviewerPage.getByRole('heading', { name: '验收应用 31', exact: true }).waitFor();
        await reviewerPage.goBack();
        await lastCard.waitFor();
        assert.equal(await reviewerPage.getByRole('textbox', { name: '搜索扩展' }).inputValue(), '验收应用');
        await reviewerPage.goForward();
        await reviewerPage.getByRole('heading', { name: '验收应用 31', exact: true }).waitFor();
        assert.deepEqual(errors, []);
      } finally { await browser.close(); }
    }
    return;
  }
  plane = await import('../../app/core/control-plane/index.ts');
  const platform = await import('../../app/core/platform/index.ts'); accounts = platform.serviceAccounts();
  const core = plane.controlPlane(); await core.identity.initialize('owner', 'test-owner-password');
  const project = join(home, 'project'); await mkdir(project, { recursive: true });
  core.projects.create({ id: 'project-' + 'a'.repeat(64), name: 'Marketplace test', path: project, summary: '', executionMode: 'host-unrestricted' });
  const link = async person => {
    const flow = await accounts.begin(cfg.PUBLIC_URL);
    await req(user, '/api/auth/device?user_code=' + flow.userCode, undefined, person.cookie);
    await req(user, '/api/auth/device/approve', { userCode: flow.userCode }, person.cookie);
    for (let i = 0; i < 70; i++) { const result = accounts.connection(flow.id); if (result.state === 'connected') return; if (result.state === 'failed') throw new Error(result.error); await delay(200); }
    throw new Error('device authorization timeout');
  };
  await link(author); const sourceId = (await accounts.sources())[0].id;
  console.log('[platform] personal account linked');
  if (browseOnly) {
    const { verifyPlatformUi } = await import('./platform-ui.mjs');
    await verifyPlatformUi({ home: process.env.PINORY_HOME, projectId: core.projects.findByPath(project).id,
      report: join(home, 'browse'), browseOnly: true });
    return;
  }
  const {verifyPersonalOnlineLogin}=await import('./account-login.mjs');
  await verifyPersonalOnlineLogin({core,user,bound:author,other:buyer,
    report:loginOnly?resolve(userRoot,'.test-output/device-authorization'):undefined,
    approve:async(server,code,cookie)=>{
    await req(server,'/api/auth/device?user_code='+code,undefined,cookie);
    await req(server,'/api/auth/device/approve',{userCode:code},cookie);
  }});
  console.log('[platform] personal browser login verified');
  if (loginOnly) return;
  const [accountId] = sourceId.split(':');
  const catalog = () => accounts.request({ sourceId, scope: 'market:read', path: '/catalog' }, project);
  const resource = connection.publicUrl + '/api';
  await accounts.discover(accountId, true);
  // Simulate a verified connection with a missing authorization resource, as in the live failure.
  await user.pool.query('DELETE FROM "oauthResource" WHERE identifier=$1', [resource]);
  await assert.rejects(catalog(), /商城的接入授权不可用/);
  assert.deepEqual((await accounts.discover(accountId, true)).markets, []);
  const repaired = await verifyMarket(); assert.equal(repaired.statusCode, 200, repaired.body);
  assert.equal((await accounts.discover(accountId, true)).markets[0].id, connection.marketId);
  assert.deepEqual((await catalog()).items, []);
  await user.pool.query('UPDATE "oauthResource" SET disabled=true WHERE identifier=$1', [resource]);
  const disabled = await verifyMarket();
  assert.equal(disabled.statusCode, 409, disabled.body);
  assert.equal(disabled.json().error.code, 'MARKET_RESOURCE_DISABLED');
  assert.deepEqual((await accounts.discover(accountId, true)).markets, []);
  await user.pool.query('UPDATE "oauthResource" SET disabled=false WHERE identifier=$1', [resource]);
  await accounts.discover(accountId, true);
  const market = (path, body) => accounts.request({ sourceId, scope: 'market:publish', path, method: body ? 'POST' : 'GET', body }, project);
  assert.deepEqual((await market('/publisher/packages')).items, []);
  const { manageServicePackage } = await import('../../app/core/platform/packages.ts');
  const { withRequestIdentity } = await import('../../app/core/request-identity.ts');
  const { workspacePresentationFor } = await import('../../app/core/control-plane/workspace-presentation.ts');
  const { setExtensionLifecycleCoordinator } = await import('../../app/core/extension-lifecycle-coordinator.ts');
  const { indexedExtensionResources } = await import('../../app/core/extension-index.ts');
  const { agentDir } = await import('../../app/core/paths.ts');
  let failRefresh = false;
  setExtensionLifecycleCoordinator({ async stop() {}, async refresh(change) {
    if (failRefresh) { failRefresh = false; throw new Error('injected refresh failure'); }
    indexedExtensionResources(project, agentDir, change.extensionKind);
  }, async restore(change) { indexedExtensionResources(project, agentDir, change.extensionKind); }, async refreshResourceCatalog() {} });
  const crypto = await module(storeRoot, 'src/infra/crypto.ts');
  // Browser-session-only review uses a genuine, server-stored administrator session.
  const reviewerId = randomUUID(), cookie = crypto.secret('session');
  await store.pool.query('INSERT INTO s_users(id,issuer,subject,name) VALUES($1,$2,$3,$4)', [reviewerId, cfg.issuer, admin.id, 'Reviewer']);
  await store.pool.query("INSERT INTO s_sessions(id_hash,user_id,access_cipher,token_expires_at,expires_at) VALUES($1,$2,$3,now()+interval '1 hour',now()+interval '1 day')", [crypto.hash(cookie), reviewerId, crypto.encrypt('review-session', marketCfg.ENCRYPTION_KEY)]);
  const requirements = { version: 1, environments: [{ modes: ['host-unrestricted', 'project-isolated'], platforms: ['win32', 'darwin', 'linux'], capabilities: [], runtimes: [] }] };
  const { wide: { layout: canvasLayout, ui: canvasUi }, localization } = JSON.parse(
    await readFile(new URL('../../resources/workspace-themes/desktop/theme.json', import.meta.url), 'utf8'));
  canvasLayout.canvas = { columns: [{ weight: 1 }, { weight: 1 }], rows: [{ pixels: 120 }, { weight: 1 }],
    cells: [{ row: 1, column: 1, title: '项目一览', content: [{ block: 'projects', display: 'list' }] }] };
  const workspaceDefinition = {
    format: 'pinory-workspace-theme', schemaVersion: 3, id: 'chain-workspace', name: { $text: 'market-title' },
    localization: { ...localization, catalogs: {
      'zh-CN': { ...localization.catalogs['zh-CN'], 'market-title': '工作区商城主题' },
      en: { ...localization.catalogs.en, 'market-title': 'Marketplace workspace' },
    } },
    wide: { layout: canvasLayout, ui: canvasUi, density: 'compact', wallpaper: 'assets/wide.png', stylesheet: 'styles/wide.css', regions: {
      top: [{ container: 'row', children: [{ block: 'sessions', display: 'inline' }, { block: 'project' }] }],
      bottom: [{ block: 'apps', display: 'menu' }] } },
  };
  const localIdentity = core.identity.ownerIdentity();
  const authorWorkspace = workspacePresentationFor({ userId: localIdentity.userId, deviceId: 'test-author' });
  const workspaceReleases = [];
  const approveTheme = async release => req(store, '/api/admin/releases/' + release.id + '/review', { action: 'publish', note: 'Workspace theme verified' }, 'pns_session=' + cookie);
  // The same native package path used by the Marketplace App publishes a pinned
  // library version. Neither a project directory nor project data is packaged.
  for (const version of ['1.0.0', '1.1.0']) {
    console.log('[platform] publish workspace theme ' + version);
    const definition = structuredClone(workspaceDefinition);
    if (version === '1.1.0') {
      const layout = definition.wide.layout;
      layout.chrome.find(item => item.view === 'agents').panel = 'inline';
      layout.interactions = layout.interactions.filter(rule => rule.event !== 'task.activate' || !rule.when);
      layout.canvas.cells[0].column = 2;
      definition.wide.ui.panels.tasks.children.reverse();
    }
    const asset = wallpaperPng(version === '1.0.0' ? [64, 56, 162] : [36, 99, 128]);
    const styles = Buffer.from(`window { background-color: ${version === '1.0.0' ? '#163722' : '#173473'}; }`);
    const { key } = authorWorkspace.installTheme(await readWorkspaceThemeArchive(await themeZip(definition,
      [[definition.wide.wallpaper, asset], [definition.wide.stylesheet, styles]])), undefined, undefined, workspaceReleases[0]?.key);
    const input = { kind: 'theme', scope: 'workspace', extensionId: definition.id, workspaceThemeKey: key };
    const release = await withRequestIdentity(localIdentity, async () => {
      const preview = await manageServicePackage(project, { action: 'preview', ...input });
      assert.deepEqual(preview.files.map(file => file.name), ['theme.json', 'assets/wide.png', 'styles/wide.css']);
      return manageServicePackage(project, { action: 'publish', ...input, sourceId, version,
        ...(workspaceReleases.length ? { packageId: workspaceReleases[0].release.packageId } : { listing: { licenseMode: 'free' } }),
        notes: 'Workspace theme', requirements, redistributionConfirmed: true });
    }).catch(error => { console.error('[platform] workspace publication failed:', error.message); throw error; });
    assert.equal(release.status, 'review');
    if (!workspaceReleases.length) await approveTheme(release);
    workspaceReleases.push({ release, key, version, asset, styles, definition });
  }
  assert.deepEqual(authorWorkspace.boot(), { kind: 'default', revision: null });
  const published = [];
  for (const kind of ['app', 'plugin', 'skill']) {
    console.log('[platform] publish ' + kind);
    const id = 'chain-' + kind, source = join(project, '.pi', { app: 'apps', plugin: 'extensions', skill: 'skills' }[kind], id);
    await mkdir(source, { recursive: true });
    if (kind === 'skill') await writeFile(join(source, 'SKILL.md'), '---\nname: ' + id + '\ndescription: Acceptance fixture\n---\nUse the fixture.');
    else { await mkdir(join(source, 'pinory-locales'), {recursive:true});
      await writeFile(join(source,'pinory-locales/en.json'),JSON.stringify({language:'en', sourceVersion:'1', display:{description:'Acceptance fixture'}, messages:{}}));
      await writeFile(join(source, kind + '.json'), JSON.stringify({ id, name: id, version: '1.0.0', lifecycle: 'lazy', runtimeEntries: [], ...(kind === 'app' ? { apps: [{ id: 'main', label: 'Fixture', entry: './index.html', iconAsset: 'icon.svg', connection: 'page', uiSource: 'entry', instanceScope: 'project', runtime: { contractVersion: '1.1', preferred: ['web'], minimum: 'web', requiredCapabilities: ['viewport'], optionalCapabilities: [] } }] } : {}) }));
      if (kind === 'app') {
        if (verifyPaidPeers) await writeFile(join(source, 'art.dat'), randomBytes(9 * 1024 * 1024));
        await writeFile(join(source, 'index.html'), '<!doctype html><title>Fixture</title><p>Acceptance fixture</p>');
        await writeFile(join(source, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="24" rx="4" fill="#2463ed"/></svg>');
      } }
    await writeFile(join(source, 'main.js'), 'export const version = 1;'); await writeFile(join(source, '.env'), 'PRIVATE=excluded');
    const preview = await manageServicePackage(project, { action: 'preview', kind, extensionId: id, scope: 'project' }); assert.ok(preview.excluded.includes('.env'));
    assert.equal(preview.source.name, id);
    if (kind === 'app') {
      assert.equal(preview.source.summary, 'Acceptance fixture');
      const icon = Buffer.from(preview.source.iconBase64, 'base64');
      assert.equal(icon.readUInt32BE(16), 128); assert.equal(icon.readUInt32BE(20), 128);
    }
    const submission = { action: 'publish', sourceId, listing: { licenseMode: kind === 'app' ? 'licensed' : kind === 'plugin' ? 'identity' : 'free' }, kind, extensionId: id, scope: 'project', version: '1.0.0', notes: 'First release', requirements, redistributionConfirmed: true };
    if (kind === 'plugin') {
      // Registration happens on the marketplace outbox. First-time publication can be retried safely.
      await assert.rejects(manageServicePackage(project, { ...submission, redistributionConfirmed: false }), /确认/);
      assert.ok(!(await market('/publisher/packages')).items.some(item => item.extension_id === id));
    }
    let released;
    for (let attempt = 0; ; attempt++) {
      try { released = await manageServicePackage(project, submission); break; }
      catch (error) { if (attempt >= 12 || !String(error).includes('授权商品登记尚未完成')) throw error; await delay(250); }
    }
    assert.equal(released.status, 'review');
    await assert.rejects(manageServicePackage(project, submission), /此版本号已被使用/);
    assert.equal((await market('/publisher/packages')).items.filter(item => item.extension_id === id).length, 1);
    const item = await market('/publisher/packages/' + released.packageId);
    if (verifyPaidPeers && kind === 'app') {
      await accounts.request({sourceId, scope:'market:publish', method:'PATCH', path:'/publisher/packages/'+item.id,
        body:{name:item.name, summary:item.summary, description:item.description, status:'active', peerDistribution:true}},project);
    }
    assert.equal(item.name, id);
    if (kind === 'app') {
      assert.equal(item.summary, 'Acceptance fixture');
      assert.deepEqual((await market('/publisher/packages/' + item.id + '/media')).items, []);
    }
    await req(store, '/api/admin/releases/' + released.id + '/review', { action: 'publish', note: 'Acceptance reviewed' }, 'pns_session=' + cookie);
    // Commercial registration only begins after approval. Wait for publication, not a timer before review.
    for (let attempt = 0; ; attempt++) {
      const { rows: [result] } = await store.pool.query('SELECT status FROM s_releases WHERE id=$1', [released.id]);
      if (result.status === 'published') break;
      assert.equal(result.status, 'approved');
      assert.ok(attempt < 100, `Registration did not publish ${kind}`);
      await delay(100);
    }
    if (kind === 'app') {
      const { items } = await market('/publisher/packages/' + item.id + '/media');
      assert.equal(items[0].kind, 'logo');
      const logo = await accounts.request({ sourceId, scope: 'market:read', path: '/packages/' + item.id + '/media/' + items[0].id }, project);
      assert.equal(logo.dataUrl, 'data:image/png;base64,' + preview.source.iconBase64);
    }
    published.push({ ...item, kind, extensionId: id, releaseId: released.id });
    await rm(source, { recursive: true });
  }
  // Publish the same Python HTTP example exercised by verify-process-backend.
  // Publish only the packaged files, then remove the author's working copy.
  const processExample = resolve(original, 'docs/public/examples/http-process-app');
  const processSource = join(home, 'process-example-source');
  const processId = 'http-process-example';
  const processInstall = join(project, '.pi/apps', processId);
  await cp(processExample, processSource, { recursive: true });
  await (await import('esbuild')).build({ entryPoints: [join(processExample, 'client.ts')],
    outfile: join(processSource, 'client.mjs'), bundle: true, format: 'esm', platform: 'browser', minify: true, logLevel: 'silent' });
  await (await import('../../scripts/package-app.mjs')).packageApp(processSource, processInstall, { skipUiBuild: true });
  const processBody = await readFile(join(processInstall, 'backend.py'));
  const processUi = await readFile(join(processInstall, 'client.mjs'));
  const processRelease = await manageServicePackage(project, { action: 'publish', sourceId, kind: 'app', extensionId: processId,
    scope: 'project', version: '1.0.0', notes: 'Python HTTP example', listing: { licenseMode: 'free' }, redistributionConfirmed: true,
    requirements: { version: 1, environments: requirements.environments.map(environment => ({ ...environment, runtimes: ['python'] })) } });
  await req(store, '/api/admin/releases/' + processRelease.id + '/review', { action: 'publish', note: 'Python package verified' }, 'pns_session=' + cookie);
  await rm(processSource, { recursive: true });
  await rm(processInstall, { recursive: true });
  const update = published.find(item => item.kind === 'plugin'), updateSource = join(project, '.pi/extensions', update.extensionId);
  const picture = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6nDIAAAAASUVORK5CYII=';
  const image = await market('/publisher/packages/' + update.id + '/media', { kind: 'logo', contentBase64: picture });
  assert.ok(image.id);
  assert.equal((await accounts.request({ sourceId, scope: 'market:read', path: '/packages/' + update.id + '/media/' + image.id }, project)).dataUrl, 'data:image/png;base64,' + picture);
  await assert.rejects(market('/publisher/packages/' + update.id + '/media', { kind: 'logo', contentBase64: Buffer.from('<svg onload="alert(1)"/>').toString('base64') }), /PNG/);
  await mkdir(updateSource, { recursive: true });
  await writeFile(join(updateSource, 'plugin.json'), JSON.stringify({ id: update.extensionId, name: 'Updated fixture', version: '1.1.0', lifecycle: 'lazy', runtimeEntries: [] }));
  await writeFile(join(updateSource, 'main.js'), 'export const version = 2;');
  const nextRelease = await manageServicePackage(project, { action: 'publish', sourceId, packageId: update.id, kind: 'plugin', extensionId: update.extensionId, scope: 'project', version: '1.1.0', notes: 'Updated release', requirements, redistributionConfirmed: true });
  if (process.env.PINORY_PLATFORM_UI_ACCEPTANCE === 'true') {
    const appSource = join(project, '.pi/apps/ui-native-publication');
    await mkdir(appSource, { recursive: true });
    await mkdir(join(appSource, 'pinory-locales'), {recursive:true});
    await writeFile(join(appSource, 'pinory-locales/en.json'),JSON.stringify({language:'en',sourceVersion:'1',display:{description:'Publisher summary'},messages:{}}));
    await writeFile(join(appSource, 'app.json'), JSON.stringify({ id: 'ui-native-publication', name: 'Publisher Example', version: '1.0.0',
      lifecycle: 'lazy', apps: [{ id: 'main', label: 'Fixture', entry: './index.html', connection: 'page', instanceScope: 'project', iconAsset: 'icon.svg' }] }));
    await writeFile(join(appSource, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="teal" d="M0 0h16v16H0z"/></svg>');
    await writeFile(join(appSource, 'index.html'), '<!doctype html><title>Native publisher fixture</title>');
    const { verifyPlatformUi } = await import('./platform-ui.mjs');
    await verifyPlatformUi({ home: join(home, 'host'), projectId: core.projects.findByPath(project).id, packageId: update.id, extensionId: update.extensionId,
      report: resolve(process.env.PINORY_PLATFORM_UI_REPORT ?? join(home, 'report')) });
    // The browser test deliberately disconnects the Pinory account. Confirm
    // publication and ownership on the marketplace after that disconnect.
    const draft = (await store.pool.query(
      `SELECT p.name,u.subject,r.status FROM s_packages p JOIN s_publishers s ON s.id=p.publisher_id
       JOIN s_users u ON u.id=s.user_id JOIN s_releases r ON r.package_id=p.id WHERE p.extension_id=$1`,
      ['ui-native-publication'],
    )).rows[0];
    assert.equal(draft?.name, 'Publisher Example');
    assert.equal(draft.subject, author.id);
    assert.equal(draft.status, 'review');
  }
  await rm(updateSource, { recursive: true });
  const tagged=published.find(item=>item.kind==='skill');
  await req(store,'/api/admin/tags/discovery-test',{en:'Discovery Test',zh:'发现测试'},'pns_session='+cookie,'PUT');
  await accounts.request({sourceId,scope:'market:publish',method:'PUT',path:`/publisher/packages/${tagged.id}/tags`,body:{tags:['discovery-test']}},project);
  if(accounts.list().length) await accounts.disconnect(accounts.list()[0].id);
  await link(buyer);
  const installedProcess = await manageServicePackage(project, { action: 'install', sourceId,
    packageId: processRelease.packageId, releaseId: processRelease.id });
  assert.match(installedProcess.id, /^pny-market-[a-f0-9]{32}$/);
  const installedProcessRoot = join(project, '.pi/apps', installedProcess.id);
  assert.equal(existsSync(processInstall), false, 'the publisher directory must not be recreated');
  assert.deepEqual(await readFile(join(installedProcessRoot, 'backend.py')), processBody);
  assert.deepEqual(await readFile(join(installedProcessRoot, 'client.mjs')), processUi);
  assert.equal(existsSync(join(installedProcessRoot, 'node_modules')), false);
  t.diagnostic('The Python HTTP example published and installed under different accounts with intact backend and UI bytes.');
  const buyerMedia = await accounts.request({ sourceId, scope: 'market:read', path: '/packages/' + update.id + '/media/' + image.id }, project);
  assert.equal(buyerMedia.dataUrl, 'data:image/png;base64,' + picture);
  const catalogAsBuyer = await accounts.request({ sourceId, scope: 'market:read', path: '/catalog?kind=plugin' }, project);
  assert.equal(catalogAsBuyer.items.find(item => item.id === update.id).publisher, author.name);
  assert.equal(catalogAsBuyer.items.find(item => item.id === update.id).logo_id, image.id);
  await assert.rejects(accounts.request({ sourceId, scope: 'market:publish', path: '/publisher/packages/' + update.id + '/media', method: 'POST', body: { kind: 'logo', contentBase64: picture } }, project), /无权|不存在|自己|归属/);
  const software = published.find(item => item.kind === 'app');
  const productId = software.product_id;
  const community = (id, suffix, method, body, scope = method === 'GET' ? 'market:read' : 'market:community') =>
    accounts.request({sourceId, scope, path: `/packages/${id}/${suffix}`, method, body}, project);
  const skill = published.find(item => item.kind === 'skill');
  const reviewCookie='pns_session='+cookie;
  const setComments=value=>req(store,'/api/admin/community',{comments:value},reviewCookie,'PUT');
  await setComments(true);
  const comment=await community(skill.id,'comments','POST',{body:'Useful acceptance fixture'});
  assert.ok((await community(skill.id,'comments','GET')).items.some(c=>c.id===comment.id));
  await setComments(false);
  await assert.rejects(community(skill.id,'comments','GET'),/closed/i);
  await assert.rejects(community(skill.id,'comments','POST',{body:'Closed'}),/closed/i);
  await setComments(true);
  await community(skill.id,`comments/${comment.id}/report`,'POST',{reason:'Acceptance moderation'});
  await assert.rejects(accounts.request({sourceId,scope:'market:community',method:'POST',
    path:'/admin/comment-reports/'+comment.id,body:{hide:true}},project));
  assert.ok((await req(store,'/api/admin/comment-reports',undefined,reviewCookie)).json().items.some(c=>c.id===comment.id));
  await req(store,'/api/admin/comment-reports/'+comment.id,{hide:true},reviewCookie);
  assert.ok(!(await community(skill.id,'comments','GET')).items.some(c=>c.id===comment.id));
  await assert.rejects(community(skill.id, 'rating', 'PUT', {stars: 4}, 'market:read'), /授权|scope/i);
  assert.equal((await community(skill.id, 'rating', 'PUT', {stars: 4})).stars, 4);
  assert.equal((await community(skill.id, 'community', 'GET')).votes, 1);
  if(verifyCommunityUi){
    const browserSession=crypto.secret('session');
    await store.pool.query(`INSERT INTO s_sessions(id_hash,user_id,access_cipher,token_expires_at,expires_at)
      SELECT $1,id,$2,now()+interval '1 hour',now()+interval '1 day' FROM s_users WHERE subject=$3 AND issuer=$4`,
      [crypto.hash(browserSession),crypto.encrypt('browser-fixture',marketCfg.ENCRYPTION_KEY),buyer.id,cfg.issuer]);
    const {verifyPlatformUi}=await import('./platform-ui.mjs');
    await verifyPlatformUi({home:join(home,'host'),projectId:core.projects.findByPath(project).id,
      report:resolve(process.env.PINORY_PLATFORM_UI_REPORT??join(home,'report')),community:{market:marketCfg.PUBLIC_URL,cookie:browserSession,id:skill.id}});
    assert.equal((await community(skill.id,'community','GET')).favorite,false);
    t.diagnostic('Browser: saved in the independent storefront, found via combined filters and unsaved in the embedded marketplace.');
    return;
  }
  await assert.rejects(community(software.id, 'rating', 'PUT', {stars: 5}), /license|许可/i);
  const plan = (await req(user, '/api/v1/plans', { productId, key: 'acceptance', name: 'Acceptance license',
    period: { kind: 'days', days: 30 }, sale: { points: 25, accountLimit: 1 },
    benefits: { credits: [], license: { capabilities: ['base'], terminalLimit: 1, versionRange: '^1.0.0' } } }, author.cookie)).json();
  await req(user, '/api/v1/plans/' + plan.id + '/publish', { revision: plan.revision }, author.cookie);
  const offers = await accounts.request({ sourceId, scope: 'market:read', path: '/packages/' + software.id + '/offers' }, project);
  assert.deepEqual(offers.items.map(offer => [offer.id, offer.sale.points]), [[plan.id, 25]]);
  assert.deepEqual(offers.items[0].license, {capabilities:['base'],terminalLimit:1,versionRange:'^1.0.0'});
  assert.equal(new URL(offers.items[0].url).origin, cfg.PUBLIC_URL);
  await assert.rejects(manageServicePackage(project, { action: 'install', sourceId, packageId: software.id, releaseId: software.releaseId }), /许可/);
  await req(user, '/api/v1/admin/contribution-points', { issuanceBudget: 50, reviewDays: 7 }, admin.cookie, 'PUT');
  await req(user, '/api/v1/admin/contribution-points/award', { email: buyer.email, points: 50, requestId: randomUUID(), reason: 'Acceptance contribution' }, admin.cookie);
  const purchase = (await req(user, '/api/v1/account/offers/' + plan.id + '/purchase', { requestId: randomUUID() }, buyer.cookie)).json();
  if (verifyPaidPeers) {
    const {verifyPaidDelivery} = await import('./paid-peer-delivery.mjs');
    await verifyPaidDelivery({accounts, sourceId, project, home, software, t});
    await req(user, '/api/v1/admin/points-orders/'+purchase.id+'/refund', {reason:'End of paid transfer test'}, admin.cookie);
    await assert.rejects(manageServicePackage(project, {action:'install', sourceId, packageId:software.id, releaseId:software.releaseId}), /许可/);
    assert.equal((await req(user,'/api/v1/licenses/decision?'+new URLSearchParams({productId,version:'1.0.0'}),undefined,buyer.cookie)).json().allowed,false);
    return;
  }
  // The buyer owns 1.x only. A later major release must not remove their right to rate it.
  await user.pool.query('INSERT INTO p_product_releases(product_id,version,published_at,sha256) VALUES($1,$2,now(),$3)',[productId,'2.0.0','2'.repeat(64)]);
  assert.equal((await req(user,'/api/v1/licenses/decision?'+new URLSearchParams({productId,version:'2.0.0'}),undefined,buyer.cookie)).json().allowed,false);
  assert.equal((await community(software.id, 'rating', 'PUT', {stars: 5})).stars, 5);
  assert.equal((await community(software.id, 'community', 'GET')).average, 5);
  const licenseQuery = new URLSearchParams({ productId, version: '1.0.0' });
  const issuedLicense = (await req(user, `/api/v1/licenses/decision?${licenseQuery}`, undefined, buyer.cookie)).json();
  assert.equal(issuedLicense.allowed, true, JSON.stringify((await user.pool.query(
    `SELECT version_range, starts_at, expires_at, revoked_at, clock_timestamp() AS checked_at
       FROM p_license_grants WHERE benefit_grant_id=$1 AND user_id=$2`, [purchase.grantId, buyer.id],
  )).rows));
  const installedCopies = new Map();
  for (const item of published) {
    const installed = await manageServicePackage(project, { action: 'install', sourceId, packageId: item.id, releaseId: item.releaseId });
    assert.equal(installed.installed, true);
    if (item.kind === 'skill') assert.equal(installed.id, item.extensionId);
    else assert.match(installed.id, /^pny-market-[a-f0-9]{32}$/);
    const folder = join(project, '.pi', { app: 'apps', plugin: 'extensions', skill: 'skills' }[item.kind], installed.id);
    installedCopies.set(item.id, { id: installed.id, folder });
    const manifest = JSON.parse(await readFile(join(folder, 'pinory-package.json'), 'utf8'));
    assert.equal(manifest.extensionId, item.extensionId);
    assert.equal(await readFile(join(folder, 'main.js'), 'utf8'), 'export const version = 1;');
    await assert.rejects(readFile(join(folder, '.env')), /ENOENT/);
    const cancelled = new AbortController(); cancelled.abort();
    await assert.rejects(manageServicePackage(project, { action: 'install', sourceId, packageId: item.id, releaseId: item.releaseId, overwrite: true, signal: cancelled.signal }));
    assert.equal(await readFile(join(folder, 'main.js'), 'utf8'), 'export const version = 1;');
  }
  const { id: softwareId, folder: softwareRoot } = installedCopies.get(software.id);
  const installedUpdate = installedCopies.get(update.id).folder;
  // Start with an installed copy: the previous release must no longer be downloadable after review.
  await req(store, '/api/admin/releases/' + nextRelease.id + '/review', { action: 'publish', note: 'Acceptance reviewed' }, 'pns_session=' + cookie);
  const oldTicket = await store.app.inject({ method: 'POST', url: '/api/packages/' + update.id + '/download-ticket',
    headers: { origin: store.cfg.PUBLIC_URL, cookie: 'pns_session=' + cookie }, payload: { releaseId: update.releaseId } });
  assert.equal(oldTicket.statusCode, 404, oldTicket.body);
  failRefresh = true;
  await assert.rejects(manageServicePackage(project, { action: 'install', sourceId, packageId: update.id, releaseId: nextRelease.id, overwrite: true }), /refresh failure/);
  assert.equal(await readFile(join(installedUpdate, 'main.js'), 'utf8'), 'export const version = 1;');
  await manageServicePackage(project, { action: 'install', sourceId, packageId: update.id, releaseId: nextRelease.id, overwrite: true });
  assert.equal(await readFile(join(installedUpdate, 'main.js'), 'utf8'), 'export const version = 2;');
  const { authorizeProduct } = await import('../../app/core/platform/authorization.ts');
  assert.equal((await authorizeProduct(project, softwareRoot, { action: 'inspect', sourceId })).allowed, true);
  const lease = await authorizeProduct(project, softwareRoot, { action: 'acquire', sourceId });
  assert.equal(lease.productId, productId); assert.ok(lease.token); assert.equal(lease.issuer, cfg.PUBLIC_URL);
  const { decodeJwt } = await import('jose'); assert.equal(decodeJwt(lease.token).iss, lease.issuer);
  assert.equal((await authorizeProduct(project, softwareRoot, { action: 'acquire', sourceId })).leaseId, lease.leaseId, 'same account execution endpoint does not consume another seat');
  const secondPath = join(home, 'second-personal-project'); await mkdir(secondPath);
  core.projects.create({ id: randomUUID(), name: 'Second personal system', path: secondPath, summary: '', executionMode: 'project-isolated' });
  assert.equal((await authorizeProduct(secondPath, softwareRoot, { action: 'acquire', sourceId })).leaseId, lease.leaseId, 'local personal projects share the host execution endpoint');
  assert.equal((await user.pool.query('SELECT e.system_id FROM p_terminal_leases l JOIN p_execution_endpoints e ON e.id=l.endpoint_id WHERE l.id=$1', [lease.leaseId])).rows[0].system_id, '');
  assert.ok((await authorizeProduct(project, softwareRoot, { action: 'context', sourceId })).code);
  await authorizeProduct(project, softwareRoot, { action: 'release', sourceId });
  assert.equal((await user.pool.query('SELECT released_at FROM p_terminal_leases WHERE id=$1', [lease.leaseId])).rows[0].released_at, null);
  await authorizeProduct(secondPath, softwareRoot, { action: 'release', sourceId });
  assert.ok((await user.pool.query('SELECT released_at FROM p_terminal_leases WHERE id=$1', [lease.leaseId])).rows[0].released_at);
  const local = (await req(user, '/api/v1/plans', { productId, key: 'buyout', name: 'Offline license',
    period: { kind: 'perpetual' }, sale: { points: 25 },
    benefits: { credits: [], license: { capabilities: ['base'], delivery: 'offline', terminalLimit: 1, versionRange: '^1.0.0' } } }, author.cookie)).json();
  await req(user, '/api/v1/plans/' + local.id + '/publish', { revision: local.revision }, author.cookie);
  const offlinePurchase=(await req(user, '/api/v1/account/offers/' + local.id + '/purchase', { requestId: randomUUID() }, buyer.cookie)).json();
  const certificate = await authorizeProduct(project, softwareRoot, { action: 'activate', sourceId });
  assert.equal(certificate.delivery, 'offline');
  assert.deepEqual((await authorizeProduct(project,softwareRoot,{action:'inspect',delivery:'online',sourceId})).delivery,['online']);
  assert.ok((await authorizeProduct(project,softwareRoot,{action:'acquire',delivery:'online',sourceId})).leaseId);
  await authorizeProduct(project,softwareRoot,{action:'release',sourceId});
  const request = globalThis.fetch;
  try {
    globalThis.fetch = () => { throw new Error('Offline verification must not call the network'); };
    assert.equal((await authorizeProduct(project, softwareRoot, { action: 'acquire', sourceId })).deviceId, certificate.deviceId);
    await assert.rejects(authorizeProduct(project,softwareRoot,{action:'acquire',delivery:'online',sourceId}));
  } finally { globalThis.fetch = request; }
  const { appUiCatalog } = await import('../../app/core/apps/ui-navigation.ts');
  assert.ok(appUiCatalog(project).some(item => item.packageId === softwareId));
  await accounts.disconnect(accounts.list()[0].id);
  assert.deepEqual(await accounts.sources(), []);
  assert.ok(appUiCatalog(project).some(item => item.packageId === softwareId), 'installed App stays visible after account disconnect');
  assert.equal(await readFile(join(softwareRoot, 'main.js'), 'utf8'), 'export const version = 1;');
  await assert.rejects(authorizeProduct(project, softwareRoot, { action: 'acquire', sourceId }), /断开|不存在/);
  // Use the production host client for enrollment, private-key authentication,
  // PKCE login, access revocation and signed directory synchronization.
  // Start this separate scenario with a fresh token-rate window: every client
  // in this test uses the same loopback IP and the preceding marketplace
  // scenario exercised several independent account and service exchanges.
  await user.pool.query(`DELETE FROM "rateLimit" WHERE "key"=$1`, ['127.0.0.1|/oauth2/token']);
  host = (await import('../../app/core/platform/hosts.ts')).hostConnection();
  console.log('[platform] managed host enrollment');
  const hiddenPath = join(home, 'private-project'); await mkdir(hiddenPath);
  const hidden = core.projects.create({ id: 'default', name: 'Private system', path: hiddenPath, summary: '', executionMode: 'project-isolated' });
  const projectId = core.projects.findByPath(project).id;
  const previousLocal=await core.identity.login('owner','test-owner-password');
  const verifyManagedUi = process.env.PINORY_PLATFORM_MANAGED_LOGIN_ACCEPTANCE === 'true';
  const hostUrl = verifyManagedUi ? 'http://localhost:4896' : 'http://127.0.0.1:4895';
  const enrollment = await host.beginEnrollment(cfg.PUBLIC_URL, hostUrl, 'Acceptance host');
  await req(user, '/api/auth/device?user_code=' + enrollment.userCode, undefined, admin.cookie);
  await req(user, '/api/auth/device/approve', { userCode: enrollment.userCode }, admin.cookie);
  for (let i = 0; i < 70 && host.enrollment(enrollment.id).state === 'pending'; i++) await delay(200);
  assert.equal(host.enrollment(enrollment.id).state, 'connected', host.enrollment(enrollment.id).error);
  assert.equal(core.identity.managed,true);
  assert.equal((await import('../../app/core/workspace-policy.ts')).workspaceShellPolicy().projectNavigation,'managed','account-system takeover removes local project switching');
  assert.equal(core.identity.authenticate(previousLocal.token),undefined,'takeover revokes previously issued local sessions');
  assert.equal(await core.identity.login('owner','test-owner-password'),undefined);
  const connectionSummary = host.summary();
  const legacyHost=(await user.pool.query(`UPDATE "oauthClient" c SET scopes=c.scopes-'market:community' FROM p_hosts h WHERE h.id=$1 AND h.client_id=c."clientId" RETURNING c."clientId" AS id`,[connectionSummary.hostId])).rows[0];
  assert.ok(legacyHost);
  await ensureNativeClient(user.pool,user.auth,cfg);
  assert.ok((await user.pool.query('SELECT scopes FROM "oauthClient" WHERE "clientId"=$1',[legacyHost.id])).rows[0].scopes.includes('market:community'));
  const systems = (await req(user, '/api/v1/admin/hosts/' + connectionSummary.hostId + '/systems', undefined, admin.cookie)).json().items;
  const assigned = systems.find(item => item.project_ref === projectId);
  assert.ok(assigned && systems.some(item => item.project_ref === hidden.id), 'existing host IDs are preserved on enrollment');
  const executionPath = '/api/v1/admin/systems/' + assigned.id + '/execution-mode';
  const changeMode = (person, payload) => user.app.inject({ method: 'PUT', url: executionPath,
    headers: { origin: cfg.PUBLIC_URL, cookie: person.cookie, 'content-type': 'application/json' }, payload });
  const isolatePublishingProject = async () => {
    const changed = await changeMode(admin, { mode: 'project-isolated' });
    assert.equal(changed.statusCode, 200, changed.body);
    let appliedMode;
    for (let i = 0; i < 110; i++) {
      appliedMode = (await user.pool.query('SELECT execution_mode, requested_execution_mode, execution_error FROM p_systems WHERE id=$1', [assigned.id])).rows[0];
      if (!appliedMode.requested_execution_mode || appliedMode.execution_error) break;
      await delay(200);
    }
    assert.deepEqual(appliedMode, { execution_mode: 'project-isolated', requested_execution_mode: null, execution_error: null });
    assert.equal(core.projects.find(projectId).executionMode, 'project-isolated', 'account administrator change was applied by the Pinory host');
  };
  assert.equal((await changeMode(buyer, { mode: 'project-isolated' })).statusCode, 403);
  assert.equal((await changeMode(admin, { mode: 'host-unrestricted' })).statusCode, 400);
  if (verifyManagedUi) {
    const { verifyManagedLogin } = await import('./account-login.mjs');
    await verifyManagedLogin({ user, admin, baseUrl: hostUrl, projectId, assign: role =>
      req(user, '/api/v1/admin/systems/' + assigned.id + '/access', { userId: admin.id, role }, admin.cookie, 'PUT'),
    });
    t.diagnostic('Managed browser login: signed-out user reached account login and consent, unassigned admin got a stable error, and retry after explicit assignment created a session.');
  }
  await req(user, '/api/v1/admin/systems/' + assigned.id + '/access', { userId: buyer.id, role: 'owner' }, admin.cookie, 'PUT');
  await req(user, '/api/v1/admin/systems/' + assigned.id + '/access', { userId: author.id, role: 'member' }, admin.cookie, 'PUT');
  const sharedMembers = (await req(user, '/api/v1/admin/systems/' + assigned.id + '/access', undefined, admin.cookie)).json().items
    .map(item => item.user_id);
  assert.ok(sharedMembers.includes(buyer.id) && sharedMembers.includes(author.id), 'a second assignment preserves existing access');
  assert.equal((await changeMode(buyer, { mode: 'project-isolated' })).statusCode, 403, 'project owners cannot change the execution boundary');
  if(process.env.PINORY_PLATFORM_UI_ACCEPTANCE==='true'){
    const {verifyOpeningAdministration}=await import('./account-login.mjs');
    await verifyOpeningAdministration({origin:cfg.PUBLIC_URL,report:resolve(process.env.PINORY_PLATFORM_UI_REPORT ?? join(home, 'report'))});
  }
  const policy=(await req(user,'/api/v1/admin/opening-policy',undefined,admin.cookie)).json();
  await req(user,'/api/v1/admin/opening-policy',{
    mode:'automatic',hostIds:[connectionSummary.hostId],template:policy.template,revision:policy.revision,
  },admin.cookie,'PUT');
  const newUser=await signup('new-system-owner');
  const newOpening=(await req(user,'/api/v1/systems/opening',undefined,newUser.cookie)).json().opening;
  assert.equal(newOpening, null, 'sign-up and login do not initiate system opening');
  assert.equal((await req(user,'/api/v1/systems/opening',{},newUser.cookie)).json().state, 'queued',
    'the user explicitly requests automatic opening');
  let ready;
  const openingDeadline = Date.now() + 60_000;
  while (Date.now() < openingDeadline) {
    ready=(await req(user,'/api/v1/systems/opening',undefined,newUser.cookie)).json().opening;
    if(ready?.state==='ready'||ready?.state==='failed')break;
    await delay(750);
  }
  assert.equal(ready.state,'ready',JSON.stringify(ready));
  const newSystems=(await req(user,'/api/v1/systems',undefined,newUser.cookie)).json().items;
  assert.equal(newSystems.length,1);
  const newProject=core.projects.find(newSystems[0].project_ref);
  assert.equal(newProject.executionMode,'project-isolated');
  assert.equal(core.agents.list(newProject.id).length,1);
  assert.equal(core.projects.list().filter(p=>p.id===newProject.id).length,1);
  const entry=(await req(user,'/api/v1/systems/'+newSystems[0].id+'/entry',undefined,newUser.cookie)).json();
  assert.equal(new URL(entry.url).searchParams.get('system'),newProject.id);
  const login = async (target, person = buyer) => {
    const flow = await host.beginLogin(target), authorizationUrl = new URL(flow.url);
    const authorization = await user.app.inject({ method: 'GET', url: authorizationUrl.pathname + authorizationUrl.search, headers: { cookie: person.cookie } });
    assert.equal(authorization.statusCode, 302, authorization.body);
    const destination = new URL(authorization.headers.location, cfg.PUBLIC_URL);
    const callback = destination.pathname === '/platform/callback' ? destination : new URL(
      (await req(user, '/api/auth/oauth2/consent', { accept: true, oauth_query: destination.search.slice(1) }, person.cookie)).json().url);
    return host.completeLogin(callback, flow.id);
  };
  const hosted = await login(projectId);
  assert.equal(hosted.projectId, projectId); assert.equal(hosted.session.subject, buyer.id);
  assert.equal(hosted.session.username, buyer.name, 'display name comes from the account profile');
  assert.deepEqual(hosted.session.projectIds, [projectId]);
  const updateSessionName = (sessionId, name) => core.database.sql.prepare(
    "UPDATE external_sessions SET identity=json_set(identity,'$.username',?),checked_at=0 WHERE id=?",
  ).run(name, sessionId);
  updateSessionName(hosted.session.sessionId, buyer.id);
  await host.validate(core.identity.authenticate(hosted.token));
  assert.equal(core.identity.authenticate(hosted.token).username, buyer.name, 'existing session recovers its profile without signing out');
  await user.pool.query('UPDATE "user" SET name=$1 WHERE id=$2', ['', buyer.id]);
  const withoutName = await login(projectId);
  assert.equal(withoutName.session.username, buyer.email, 'missing display name falls back to email');
  core.identity.revoke(withoutName.session.sessionId);
  await user.pool.query('UPDATE "user" SET name=$1 WHERE id=$2', [buyer.name, buyer.id]);
  const identity = { ...hosted.session, ownerSessionId: hosted.session.sessionId };
  await withRequestIdentity(identity, async () => {
    assert.deepEqual(core.projects.list().map(item => item.id), [projectId]);
    assert.equal(core.projects.find(hidden.id), undefined);
    assert.equal(core.projects.findByPath(hiddenPath), undefined);
    const sources = await accounts.sources();
    assert.equal(sources.length, 1, 'hosted login discovers this user system marketplace');
    assert.equal(sources[0].accountName, buyer.name, 'the internal store identifies the signed-in employee');
    const library = workspacePresentationFor({ userId: identity.userId, deviceId: 'test-buyer' });
    assert.deepEqual(library.listThemes(), []);
    await assert.rejects(manageServicePackage(project, {
      action: 'preview', kind: 'theme', scope: 'workspace', extensionId: workspaceDefinition.id,
      workspaceThemeKey: workspaceReleases[0].key,
    }), /重新选择/);
    const [first, next] = workspaceReleases;
    const installTheme = async ({ release, version }, overwrite = false) => assert.deepEqual(await manageServicePackage(project, {
      action: 'install', sourceId: sources[0].id, packageId: release.packageId, releaseId: release.id, overwrite,
    }), { installed: true, id: workspaceDefinition.id, version, workspaceTheme: true });
    await installTheme(first);
    const firstKey = library.listThemes().find(item => item.version === first.version).key;
    assert.notEqual(firstKey, first.key, 'an unsigned local ZIP cannot claim the marketplace installation identity');
    assert.equal(library.exportTheme(firstKey).theme.narrow, undefined, 'a desktop-only release does not synthesize a phone variant');
    assert.deepEqual(Buffer.from(library.readThemeAsset(firstKey, workspaceDefinition.wide.wallpaper)), first.asset);
    assert.deepEqual(Buffer.from(library.readThemeAsset(firstKey, workspaceDefinition.wide.stylesheet)), first.styles);
    assert.deepEqual(library.boot(), { kind: 'default', revision: null });
    const active = library.activate(null, 'standard', firstKey);
    const firstData = library.activeThemeData(firstKey);
    const data = firstData.store.save(project, firstData.id, null, { 'shortcut-positions': { 'chain-app:main': [130, 70] } });
    await approveTheme(next.release);
    await assert.rejects(installTheme(next), /确认覆盖/);
    assert.equal(library.boot().installed?.key, firstKey);
    await installTheme(next, true);
    const nextKey = library.listThemes().find(item => item.version === next.version).key;
    assert.deepEqual(Buffer.from(library.exportTheme(nextKey).assets.get(workspaceDefinition.wide.wallpaper)), next.asset);
    assert.deepEqual(Buffer.from(library.exportTheme(nextKey).assets.get(workspaceDefinition.wide.stylesheet)), next.styles);
    assert.equal(library.exportTheme(firstKey), undefined);
    assert.deepEqual(library.exportTheme(nextKey).theme, next.definition);
    const updated = library.boot();
    assert.equal(updated.installed?.key, nextKey);
    assert.equal(library.finish(active.revision, active.token, false), undefined);
    const nextData = library.activeThemeData(nextKey);
    assert.deepEqual(nextData.store.load(project, nextData.id), data, 'a signed update retains shared project layout');
    assert.equal(library.reject(updated.revision).kind, 'default');
    assert.equal(library.boot().kind, 'default');
    assert.deepEqual(library.listThemes().map(item => item.version), ['1.1.0']);
    console.log('[platform] verified signed workspace installation, confirmed update, shared layout and recovery');
    const hostedLease = await authorizeProduct(project, softwareRoot, { action: 'acquire', sourceId: sources[0].id });
    assert.equal((await user.pool.query('SELECT e.system_id FROM p_terminal_leases l JOIN p_execution_endpoints e ON e.id=l.endpoint_id WHERE l.id=$1', [hostedLease.leaseId])).rows[0].system_id, projectId, 'hosted user consumes a project execution endpoint');
    await authorizeProduct(project, softwareRoot, { action: 'release', sourceId: sources[0].id });
    const rating=(write=false)=>accounts.request({sourceId:sources[0].id,scope:write?'market:community':'market:read',method:write?'PUT':'GET',path:`/packages/${software.id}/${write?'rating':'community'}`,...(write&&{body:{stars:3}})},project);
    const refund=id=>req(user,'/api/v1/admin/points-orders/'+id+'/refund',{reason:'Full refund acceptance'},admin.cookie);
    await refund(offlinePurchase.id);
    assert.equal((await rating(true)).stars,3,'the unrefunded online license still qualifies');
    await refund(purchase.id);
    await assert.rejects(rating(true),/license|许可/i);
    const {refreshRatings}=await module(storeRoot,'src/catalog/community.ts');
    const {UserService}=await module(storeRoot,'src/catalog/user-service.ts');
    const {AccountDirectory}=await module(storeRoot,'src/connections/directory.ts');
    await store.pool.query('UPDATE s_ratings SET recheck_at=now() WHERE package_id=$1',[software.id]);
    await refreshRatings({pool:store.pool,users:new UserService(new AccountDirectory(marketCfg))});
    const afterRefund=await rating();
    assert.equal(afterRefund.votes,0);assert.equal(afterRefund.average,null);assert.equal(afterRefund.mine,null);
    t.diagnostic('Older release license counted; refunding the last eligible purchase blocked new ratings and removed the earlier vote on recheck.');
  });
  if (verifyBots) {
    console.log('[platform] hosted Bot verification');
    const { verifyHostedBots } = await import('./platform-bot.mjs');
    const { realAccount } = await import('../../app/core/bots/account-platform.ts');
    const primary = withRequestIdentity(identity, () => realAccount(cfg.issuer, buyer.id));
    assert.ok(primary, 'author has a real managed account on the publishing host');
    await verifyHostedBots({ home, user, admin, publisher: buyer, subscriber: author, session: hosted.token, projectId, projectPath: project,
      hostOrigin: hostUrl, hostId: connectionSummary.hostId, market: connection.marketId, marketOrigin: marketCfg.PUBLIC_URL,
      marketSession: cookie, accountId: primary.id, userRoot, module, req,
      isolateSource: isolatePublishingProject,
      async withLegacySource(check) {
        // Simulate a publication created before isolation was enforced. The
        // real administration API will not change a managed project back.
        try {
          core.projects.update(projectId, { executionMode: 'host-unrestricted' });
          await user.pool.query("UPDATE p_systems SET execution_mode='host-unrestricted' WHERE id=$1", [assigned.id]);
          await check();
        } finally {
          core.projects.update(projectId, { executionMode: 'project-isolated' });
          await user.pool.query("UPDATE p_systems SET execution_mode='project-isolated' WHERE id=$1", [assigned.id]);
        }
      },
    });
    t.diagnostic('A browser on a second Pinory used a listed Bot; the external quota and the publisher’s model balance were settled separately.');
  }
  const official = await startUser(4894, 'Official acceptance accounts');
  const officialAdmin = await signup('official-admin', true, official);
  const purchaser = await signup('purchaser', false, official);
  const { store: externalStore } = await startMarket(official, officialAdmin, 4897, 'Official acceptance store');
  const publicGrant = (await req(official, '/api/auth/device/code', { client_id: nativeClientId,
    scope: 'openid bots:use licensing:read licensing:use', resource: official.cfg.resource })).json();
  await req(official, '/api/auth/device?user_code=' + encodeURIComponent(publicGrant.user_code), undefined, purchaser.cookie);
  await req(official, '/api/auth/device/approve', { userCode: publicGrant.user_code }, purchaser.cookie);
  const publicLogin = await official.app.inject({ method: 'POST', url: '/api/auth/oauth2/token',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams({
      client_id: nativeClientId, grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: publicGrant.device_code }).toString() });
  assert.equal(publicLogin.statusCode, 200);
  const publicHeaders = { authorization: 'Bearer ' + publicLogin.json().access_token };
  const publicBotDirectory = service => service.app.inject({ url: '/api/v1/account/bots', headers: publicHeaders });
  assert.equal((await publicBotDirectory(official)).statusCode, 200, 'public login has working Bot access at its own authority');
  assert.equal((await publicBotDirectory(user)).statusCode, 401, 'public login cannot read enterprise Bots');
  assert.equal((await user.app.inject({ method: 'POST', url: '/api/v1/account/bots/sample/invocation', headers: publicHeaders,
    payload: { operation: 'read', binding: '1'.repeat(64) } })).statusCode, 401, 'public login cannot obtain an enterprise invocation ticket');
  const externalPath = '/api/v1/admin/external-service-accounts';
  const shared = (await req(user, externalPath + '/connect', {
    name: 'Company shared account', address: official.cfg.PUBLIC_URL, purposes: ['market:read','licensing:use'],
    hostIds: [connectionSummary.hostId], systemIds: [newSystems[0].id],
  }, admin.cookie)).json();
  await req(official, '/api/auth/device?user_code=' + shared.userCode, undefined, purchaser.cookie);
  await req(official, '/api/auth/device/approve', { userCode: shared.userCode }, purchaser.cookie);
  let sharedState;
  for (let i = 0; i < 70; i++) {
    sharedState = (await req(user, externalPath + '/connections/' + shared.id, undefined, admin.cookie)).json();
    if (sharedState.state !== 'pending') break;
    await delay(200);
  }
  assert.equal(sharedState.state, 'connected', sharedState.error);
  const employee = await login(newProject.id, newUser);
  await withRequestIdentity({ ...employee.session, ownerSessionId: employee.session.sessionId }, async () => {
    const sources = await accounts.sources({ awaitDelegations: true });
    assert.equal(sources.length, 2, 'the same employee sees the internal and delegated stores');
    const internal = sources.find(source => source.issuer === cfg.issuer);
    const external = sources.find(source => source.issuer === official.cfg.issuer);
    assert.ok(internal && external);
    assert.equal(internal.accountName, newUser.name);
    const browse = source => accounts.request({ sourceId: source.id, scope: 'market:read', path: '/catalog' }, newProject.path);
    assert.deepEqual((await store.pool.query('SELECT subject FROM s_users WHERE subject=$1', [newUser.id])).rows, []);
    assert.deepEqual((await externalStore.pool.query('SELECT subject FROM s_users')).rows, []);
    await browse(internal);
    await browse(external);
    assert.equal(internal.botCatalog,true); assert.equal(external.botCatalog,false);
    const bots = source => accounts.request({sourceId:source.id,scope:'market:read',path:'/bots'},newProject.path);
    assert.ok(Array.isArray((await bots(internal)).items));
    await assert.rejects(bots(external), /Bot/);
    const delegatedId=external.id.split(':')[0];
    await assert.rejects(authorizeProduct(newProject.path,softwareRoot,{action:'inspect',sourceId:external.id}), /商城来源/);
    const externalRoot=join(home,'shared-product-fixture');
    await mkdir(externalRoot);
    await cp(join(softwareRoot,'pinory-package.json'),join(externalRoot,'pinory-package.json'));
    const manifest=JSON.parse(await readFile(join(externalRoot,'pinory-package.json'),'utf8'));
    const sharedProduct=external.id.split(':')[1]+':'+manifest.id.replace('/',':');
    await req(official,'/api/v1/products',{id:sharedProduct,kind:'app',name:'Shared offline plan'},officialAdmin.cookie);
    const sharedPlan=(await req(official,'/api/v1/plans',{productId:sharedProduct,key:'device',name:'Offline',
      period:{kind:'perpetual'},benefits:{license:{capabilities:['base'],terminalLimit:1,delivery:'offline'}}},officialAdmin.cookie)).json();
    await req(official,'/api/v1/plans/'+sharedPlan.id+'/publish',{revision:sharedPlan.revision},officialAdmin.cookie);
    await req(official,'/api/v1/grants',{planId:sharedPlan.id,recipientEmail:purchaser.email,source:'shared-offline'},officialAdmin.cookie);
    const sharedAccess=()=>authorizeProduct(newProject.path,externalRoot,{action:'acquire',sourceId:external.id});
    const sharedCertificate=await sharedAccess();
    assert.equal(sharedCertificate.delivery,'offline');
    assert.ok(Date.parse(sharedCertificate.expiresAt)>Date.now() && Date.parse(sharedCertificate.expiresAt)<=Date.now()+120000);
    assert.equal((await sharedAccess()).deviceId,sharedCertificate.deviceId);
    const cloudToken=await accounts.destinationToken(delegatedId,external.url+'/api','market:read licensing:read',newProject.path);
    const cloudBots=await externalStore.app.inject({url:'/api/bots',headers:{authorization:'Bearer '+cloudToken}});
    assert.equal(cloudBots.statusCode,403); assert.equal(cloudBots.json().error.code,'INSUFFICIENT_SCOPE');
    await assert.rejects(accounts.destinationToken(delegatedId,external.url+'/api','bots:use',newProject.path));
    const cloudLicense=await accounts.destinationToken(delegatedId,official.cfg.resource,'licensing:use',newProject.path);
    const invoke = (service,token) => service.app.inject({method:'POST',url:'/api/v1/account/bots/sample/invocation',headers:{authorization:'Bearer '+token},payload:{operation:'read',binding:'1'.repeat(64)}});
    const cloudInvocation=await invoke(official,cloudLicense);
    assert.equal(cloudInvocation.statusCode,403); assert.equal(cloudInvocation.json().error.code,'INSUFFICIENT_SCOPE');
    assert.equal((await invoke(user,cloudLicense)).statusCode,401);
    assert.equal((await store.app.inject({url:'/api/bots',headers:{authorization:'Bearer '+cloudToken}})).statusCode,401);
    assert.deepEqual((await store.pool.query('SELECT subject FROM s_users WHERE subject=$1', [newUser.id])).rows, [{ subject: newUser.id }]);
    assert.deepEqual((await externalStore.pool.query('SELECT subject FROM s_users')).rows, [{ subject: purchaser.id }]);
    await req(user, externalPath + '/' + sharedState.accountId, undefined, admin.cookie, 'DELETE');
    await assert.rejects(sharedAccess, 'removing project delegation must take effect before the cached directory expires');
    await accounts.discover(internal.id.split(':')[0], true);
    await assert.rejects(browse(external), /已断开/);
    await browse(internal);
  });
  t.diagnostic('The internal store received the signed-in employee identity; the external store received the shared purchaser identity. Removing the shared account did not affect the internal store.');
  await assert.rejects(login(hidden.id), /尚未分配/);
  await host.syncProjects();
  const synced = (await req(user, '/api/v1/admin/hosts/' + connectionSummary.hostId + '/systems', undefined, admin.cookie)).json().items;
  assert.equal(synced.find(item => item.project_ref === projectId).id, assigned.id);
  const syncedMembers = (await req(user, '/api/v1/admin/systems/' + assigned.id + '/access', undefined, admin.cookie)).json().items;
  assert.ok(syncedMembers.some(item => item.user_id === buyer.id && item.role === 'owner'));
  if (!verifyBots) await isolatePublishingProject();
  const releasePath = '/api/v1/admin/hosts/' + connectionSummary.hostId + '/release';
  for (const person of [buyer, author]) {
    const denied = await user.app.inject({ method: 'POST', url: releasePath,
      headers: { origin: cfg.PUBLIC_URL, cookie: person.cookie }, payload: {mode:'force'} });
    assert.equal(denied.statusCode, 403, 'project access does not permit releasing the host: ' + denied.body);
    assert.equal(denied.json().error.code, 'ADMIN_REQUIRED');
  }
  assert.equal((await user.pool.query('SELECT release_requested FROM p_hosts WHERE id=$1', [connectionSummary.hostId])).rows[0].release_requested, false);
  if (verifyBots) {
    const blocked = await user.app.inject({ method: 'POST', url: releasePath,
      headers: { origin: cfg.PUBLIC_URL, cookie: admin.cookie }, payload: {} });
    assert.equal(blocked.statusCode, 400, blocked.body);
    assert.equal(blocked.json().error.code, 'INVALID_INPUT');
    const { rows } = await user.pool.query(`SELECT product_id FROM p_bot_services
      WHERE host_id=$1 AND service_state<>'retired'`, [connectionSummary.hostId]);
    for (const { product_id } of rows) await req(user, `/api/v1/admin/bots/${encodeURIComponent(product_id)}/service`,
      { action: 'retire', confirmRetirement: true, reason: 'End of isolated test' }, admin.cookie);
  }
  const secondSystem = systems.find(item => item.project_ref === hidden.id);
  await req(user, '/api/v1/admin/systems/' + secondSystem.id + '/access', { userId: buyer.id, role: 'member' }, admin.cookie, 'PUT');
  core.database.sql.prepare('UPDATE external_sessions SET checked_at=0 WHERE id=?').run(hosted.session.sessionId);
  await host.validate(core.identity.authenticate(hosted.token));
  assert.deepEqual(new Set(core.identity.authenticate(hosted.token).projectIds), new Set([projectId, hidden.id]));
  const updates = [];
  const stopWatching = core.identity.onProjectsRemoved((id, projects) => updates.push([id, [...projects]]));
  try {
    await req(user, '/api/v1/admin/systems/' + secondSystem.id + '/access', { userId: buyer.id, role: null }, admin.cookie, 'PUT');
    core.database.sql.prepare('UPDATE external_sessions SET checked_at=0 WHERE id=?').run(hosted.session.sessionId);
    await host.validate(core.identity.authenticate(hosted.token));
    assert.deepEqual(updates, [[hosted.session.sessionId, [hidden.id]]]);
    assert.deepEqual(core.identity.authenticate(hosted.token).projectIds, [projectId]);
  } finally { stopWatching(); }

  await req(user, '/api/v1/admin/systems/' + assigned.id + '/access', { userId: buyer.id, role: null }, admin.cookie, 'PUT');
  core.database.sql.prepare('UPDATE external_sessions SET checked_at=0 WHERE id=?').run(hosted.session.sessionId);
  // Removing the last assignment may also invalidate the access token at the issuer.
  // Both explicit revocation and an invalid token must terminate this local session.
  await assert.rejects(host.validate(hosted.session), /系统访问权已撤销|无法确认系统访问权，请重新登录/);
  assert.equal(core.identity.authenticate(hosted.token), undefined);
  const originalFetch = globalThis.fetch;
  let lostReleaseAcknowledgement = false;
  globalThis.fetch = async (input, init) => {
    const response = await originalFetch(input, init);
    if (String(input).endsWith('/integrations/hosts/' + connectionSummary.hostId + '/disconnect') && !lostReleaseAcknowledgement) {
      lostReleaseAcknowledgement = true;
      throw new Error('injected loss after remote disconnect committed');
    }
    return response;
  };
  try {
    await req(user, releasePath, {mode:'wait'}, admin.cookie);
    // A wait-mode release needs a drain report on the next control poll.
    // Losing its acknowledgement then starts the control agent's retry backoff.
    const deadline = Date.now() + 100_000;
    while (host.summary() && Date.now() < deadline) await delay(200);
  } finally { globalThis.fetch = originalFetch; }
  assert.ok(lostReleaseAcknowledgement, 'release retries when the remote acknowledgement is lost');
  assert.equal(host.summary(), undefined);
  assert.equal((await user.pool.query('SELECT status FROM p_hosts WHERE id=$1', [connectionSummary.hostId])).rows[0].status, 'disabled');
  assert.ok(await core.identity.login('owner','test-owner-password'),'explicit release restores local owner login');
  assert.equal(core.identity.authenticate(employee.token), undefined, 'release ends managed account sessions');
  assert.equal(core.projects.find(projectId).path, project, 'release preserves the existing project');
  t.diagnostic('Published, reviewed and installed App, plugin, Skill and theme with separate author/buyer identities; cancellation and failed refresh preserved installed bytes, then v1.1 updated successfully. Lifecycle callbacks had no live Workers.');
  t.diagnostic('Production HostConnection enrolled with administrator confirmation, logged in via private_key_jwt + PKCE, enforced assigned projects, synchronized without losing assignments, revoked access and disconnected remotely.');
  t.diagnostic('Cookie-correlated online login resumed the existing local owner and rejected another account; managed takeover revoked local sessions; automatic signup opened exactly one isolated project/default Agent through the real host control loop.');
  } catch (error) {
    console.error('[platform] scenario failed before cleanup:', error);
    throw error;
  }
});
