import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { serviceAccounts, closeServiceAccounts } from './index.ts';
import { manageServicePackage } from './packages.ts';
import { withSecurityContext } from '../security/context.ts';
import { writeProjectSecuritySettings } from '../project-store.ts';

const sourceId = 'author.delegation:market', packageId = randomUUID();
const access = { caller: 'app:store', authorizePublish: async (id: string) => { assert.equal(id, sourceId); } };
const source = { kind: 'app', scope: 'project', extensionId: 'demo', version: '1.0.5', notes: '', sourceId } as const;

test('one approved plan submits only the inspected content, account and review revision', async t => {
  const project = mkdtempSync(join(tmpdir(), 'pinory-publication-'));
  t.after(() => { closeServiceAccounts(); rmSync(project, { recursive: true, force: true }); });
  writeProjectSecuritySettings(project, { executionMode: 'host-unrestricted' });
  const root = join(project, '.pi/apps/demo');
  mkdirSync(root, { recursive: true });
  const entry = join(root, 'page.html');
  writeFileSync(entry, 'one');
  writeFileSync(join(root, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64"/></svg>');
  writeFileSync(join(root, 'app.json'), JSON.stringify({ id: 'demo', version: source.version, name: 'Demo',
    apps: [{ id: 'main', label: 'Demo', connection: 'page', entry: 'page.html', iconAsset: 'logo.svg', instanceScope: 'project' }] }));
  const accounts = serviceAccounts();
  for (const invalid of ['F:/Pinory/pedit', 'F:\\Pinory\\pedit', 'demo', 'a:b:c'])
    await assert.rejects(accounts.source(invalid), /sourceId/);
  const market = { id: 'market', name: 'Market', issuer: 'https://example.test', url: 'https://example.test',
    resource: 'https://example.test/api', capabilities: ['publish'] };
  const review = { id: randomUUID(), status: 'rejected', version: source.version };
  let binding = 'publisher', current = review, created = false;
  const writes: string[] = [];
  t.mock.method(accounts, 'publicationBinding', () => binding);
  t.mock.method(accounts, 'source', async () => ({ market, accountId: 'author.delegation' }));
  t.mock.method(accounts, 'destinationToken', async () => 'test');
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    const path = url.pathname;
    assert.equal(url.origin, market.url);
    if (init.method === 'POST') writes.push(path);
    if (path.endsWith('/archive')) {
      const body = await new Response(init.body).arrayBuffer();
      assert.ok(Buffer.from(body).includes(Buffer.from('page.html')));
      return Response.json({ id: randomUUID(), status: 'review' });
    }
    if (path.endsWith('/releases')) return Response.json(init.method === 'POST' ? { id: randomUUID() }
      : { items: created ? [] : [current], hasManifest: !created });
    if (path.endsWith('/publisher/packages')) created = true;
    return Response.json({ id: packageId, kind: 'app', extension_id: 'demo', slug: 'demo', publisher_slug: 'author', license_mode: 'free' });
  });
  const preview = async (first = false) => await manageServicePackage(project, { action: 'preparePublish', ...source,
    ...(first ? { listing: { licenseMode: 'free' as const } } : { packageId, review }) }, access) as { planId: string; measurement: { measuredBytes: number } };
  const submit = (planId: string, caller = access.caller, confirmed = true) => manageServicePackage(project,
    { action: 'submit', planId, redistributionConfirmed: confirmed }, { ...access, caller });
  const changed = await preview();
  assert.ok(changed.measurement.measuredBytes > 0);
  writeFileSync(entry, 'two');
  await assert.rejects(submit(changed.planId), /contents changed/);
  await assert.rejects(submit(changed.planId), /already used/);
  const different = await preview();
  binding = 'different';
  await assert.rejects(submit(different.planId), /publisher or store/);
  binding = 'publisher';
  const stale = await preview();
  current = { ...review, id: randomUUID() };
  await assert.rejects(submit(stale.planId), /status changed/);
  current = review;
  const first = await preview(true);
  writeFileSync(entry, 'one');
  await assert.rejects(submit(first.planId), /contents changed/);
  const { planId } = await preview();
  await assert.rejects(submit(planId, 'plugin:other'), /unavailable/);
  await assert.rejects(withSecurityContext({ projectDir: project, agentId: 'other' }, () => submit(planId)), /unavailable/);
  await assert.rejects(submit(planId, access.caller, false), /Confirm distribution/);
  assert.equal(writes.length, 0);
  const results = await Promise.allSettled([submit(planId), submit(planId)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(writes.filter(path => path.endsWith('/archive')).length, 1);
  await submit((await preview(true)).planId);
  assert.equal(writes.filter(path => path.endsWith('/archive')).length, 2);
});
