import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { resolve } from 'node:path';
import test from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { readAppManifest } from '../../app/core/apps/manifest.ts';
import { serveBusinessMcp } from '../../app/core/mcp-business-handler.ts';
import { searchDeferredTools } from '../../app/core/mcp-tool-catalog.ts';
import { describeMcpTool, mcpToolPrefix } from '../../app/core/mcp-tool-definition.ts';
import type { PinoryHostApi } from '../../resources/extension-runtime/pinory-host.ts';
import { handleStoreTool } from '../../resources/apps/pinory-store/runtime/tools.ts';

const manifest = readAppManifest(resolve('resources/apps/pinory-store'));
const config = manifest.mcp!.servers.main;
const sourceId = 'account:store', packageId = 'a455c39a-fba6-44d6-8b50-0591202718b3';
const releaseId = '3877de6e-3db5-4c2e-9a00-fc111a19ca60';
const requirements = { version: 1, environments: [{ modes: ['host-unrestricted'], platforms: ['win32'] }] };
const source = { extensionId: 'demo', kind: 'app', scope: 'project' };
const item = { id: packageId, kind: 'app', extension_id: 'demo', name: 'Demo', license_mode: 'free' };

test('a cold store catalog finds publishing in either language without opening the UI', () => {
  const plan = { config, pluginId: manifest.id, pluginName: manifest.name!, serverName: 'main',
    toolPrefix: mcpToolPrefix('app', manifest.id, 'main') };
  const catalog = config.tools!.map(tool => {
    const def = describeMcpTool(plan, tool);
    assert.equal(def.exposure, 'deferred');
    return { name: def.name, localName: tool.name, description: def.description, inputSchema: def.parameters as Record<string, unknown> };
  });
  for (const query of ['发布', 'publish']) {
    const results = searchDeferredTools(catalog, query);
    for (const tool of ['store_publish_preview', 'store_publish']) assert.ok(results.includes(plan.toolPrefix + tool));
  }
});

test('store tools use scoped services through the MCP HTTP adapter, including review recovery', async t => {
  const writes: Record<string, unknown>[] = [], checks: Record<string, unknown>[] = [];
  const requests: string[] = [];
  const local = { id: 'demo', kind: 'app', name: 'Demo', scope: 'project', version: '1.0.0' };
  const compatibility = { status: 'compatible', reasons: [] };
  let interrupted = false, owned = true, multiple = false, pending = false, unique = false;
  const store = { id: sourceId, name: 'Store', accountName: 'Author', canPublish: true };
  const services = {
    list: async () => ({ connected: true, items: [store, { ...store, id: 'other:store', canPublish: multiple }] }),
    packages: async input => {
      switch (input.action) {
        case 'installed': return { items: unique ? [local] : [local, { ...local, scope: 'global' }], target: { platform: 'win32' } };
        case 'preparePublish':
          checks.push(input);
          return { planId: releaseId, measurement: { measuredBytes: 56 } };
        case 'compatibilityBatch': return [{ latest: '1.0.0', recommended: '1.0.0', results: [compatibility] }];
        case 'submit':
          writes.push(input);
          if (interrupted) throw new Error('Upload interrupted');
          return { packageId, id: releaseId, status: 'review', archiveBytes: 56 };
        case 'install': writes.push(input); return { installed: true, version: '1.0.0', id: 'demo', transaction: 'private-path' };
        default: throw new Error('Unexpected package operation');
      }
    },
    request: async ({ sourceId: id, path, method }) => {
      assert.equal(id, sourceId);
      assert.equal(method ?? 'GET', 'GET');
      requests.push(path);
      if (path === '/publisher/packages') return { items: owned ? [item] : [], maxUploadBytes: 1000 };
      if (path.startsWith(`/publisher/packages/${packageId}/releases`))
        return { items: [{ id: releaseId, status: pending ? 'review' : 'rejected', review_note: 'Fix entry', version: '1.0.0', object_key: 'private-key' }] };
      const remote = { id: releaseId, version: '1.0.0', manifest: { requirements }, signature: 'private-signature' };
      if (path.startsWith('/catalog?')) return { items: [{ ...item, version: remote.version, candidates: [remote] }] };
      if (path.startsWith(`/packages/${packageId}?`)) return { ...item, releases: [remote] };
      throw new Error(`Unexpected store read: ${path}`);
    },
  } as PinoryHostApi['services'];
  const adapter = config.adapter!;
  const server = createServer((request, response) => {
    void handleStoreTool({ body: {}, context: { request, response, url: new URL(request.url!, 'http://localhost'),
      projectDir: '.', agentDir: '.', extensionKind: 'app', extensionId: manifest.id, apiId: adapter.api,
      pinory: { services } as PinoryHostApi } });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const handler = await serveBusinessMcp({ name: manifest.id, version: manifest.version!, tools: adapter.tools,
    dispatch: (tool, request) => fetch(`http://127.0.0.1:${address.port}${tool.path}`, request) });
  const client = new Client({ name: 'store-test', version: '1' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL('http://store.test/mcp'),
    { fetch: (input, init) => handler.fetch(new Request(input, init)) }));
  const invoke = (name: string, args: Record<string, unknown>) => client.callTool({ name: 'store.' + name, arguments: args });
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await invoke(name, args);
    assert.ok(!result.isError, JSON.stringify(result.content));
    assert.doesNotMatch(JSON.stringify(result), /private-(icon|path|key|signature)/);
    return (result.structuredContent as { result: Record<string, any> }).result;
  };
  assert.equal((await call('sources', {})).items[0].sourceId, sourceId);
  assert.deepEqual((await call('installed', { q: 'Demo' })).items.map((i: typeof local) => i.scope), ['project', 'global']);
  assert.equal((await call('search', { sourceId, q: 'Demo' })).items[0].recommended, '1.0.0');
  const detail = await call('detail', { sourceId, packageId });
  assert.equal(detail.releases[0].releaseId, releaseId);
  assert.deepEqual(detail.releases[0].compatibility, compatibility);
  assert.equal((await call('listings', { sourceId, extensionId: 'demo' })).items[0].packageId, packageId);
  assert.equal((await call('publish_preview', { extensionId: 'demo' })).reason, 'choose_installation');
  assert.equal((await call('update_preview', { extensionId: 'demo' })).reason, 'choose_installation');
  assert.equal((await invoke('update_preview', { extensionId: 'demo', listing: { licenseMode: 'free' } })).isError, true);
  assert.equal((await call('publish_preview', { extensionId: 'demo', workspaceThemeKey: '0'.repeat(64) })).reason, 'choose_installation');
  for (const bad of ['pedit', '.pi/apps/pedit', 'F:/Pinory/userdata/pedit'])
    assert.equal((await call('publish_preview', { ...source, sourceId: bad })).reason, 'invalid_source');
  multiple = true;
  assert.equal((await call('publish_preview', source)).reason, 'choose_store');
  multiple = false;
  pending = true;
  assert.equal((await call('publish_preview', source)).reason, 'version_reserved');
  assert.equal(checks.length, 0);
  pending = false;
  const preview = await call('publish_preview', source);
  assert.equal(preview.packageId, packageId);
  assert.equal(preview.review.reviewNote, 'Fix entry');
  assert.equal(preview.review.canResubmit, true);
  assert.equal(preview.measurement.measuredBytes, 56);
  assert.equal(checks[0].contents, 'light');
  assert.equal(checks[0].sourceId, sourceId);
  owned = false;
  assert.equal((await call('publish_preview', source)).reason, 'provide_new_listing');
  const listing = { licenseMode: 'free', sourceLocale: 'en', summary: 'Demo' };
  const offline = await call('publish_preview', { ...source, contents: 'bundled', requirements, listing });
  assert.equal(offline.contents, 'bundled');
  assert.deepEqual(checks[1].listing, listing);
  unique = true;
  assert.equal((await call('update_preview', { extensionId: 'demo' })).reason, 'no_existing_listing');
  owned = true;
  const automatic = await call('update_preview', { extensionId: 'demo' });
  assert.equal(automatic.ready, true);
  assert.equal(checks[2].packageId, packageId);
  assert.equal(checks[2].contents, 'light');
  assert.equal(checks[2].requirements, undefined);
  assert.equal(checks[2].listing, undefined);
  const update = await call('publish_preview', { ...source, packageId, workspaceThemeKey: '0'.repeat(64),
    listing: { licenseMode: 'licensed' }, requirements: { ...requirements, minHostApiVersion: '', minPinoryVersion: '' } });
  assert.equal(update.ready, true);
  assert.equal(update.licenseMode, 'free');
  assert.deepEqual(update.ignoredFields, ['listing']);
  assert.equal(checks[3].packageId, packageId);
  assert.equal(checks[3].releaseLicenseMode, 'free');
  assert.equal(checks[3].listing, undefined);
  assert.deepEqual(checks[3].requirements, requirements);
  const publish = { planId: preview.planId, redistributionConfirmed: true };
  for (const args of [{ ...source, sourceId, requirements, listing }, { ...publish, packageId }, { ...publish, redistributionConfirmed: false },
    { ...publish, path: '/other' }]) assert.equal((await invoke('publish', args)).isError, true);
  assert.equal(writes.length, 0);
  const receipt = await call('publish', publish);
  assert.equal(receipt.status, 'review');
  assert.equal(receipt.releaseId, releaseId);
  assert.equal(writes[0].planId, preview.planId);
  assert.equal(writes[0].sourceId, undefined);
  interrupted = true;
  assert.equal((await invoke('publish', { ...publish, planId: offline.planId })).isError, true);
  const status = await call('releases', { sourceId, packageId, version: '1.0.0' });
  assert.equal(status.items[0].reviewNote, 'Fix entry');
  assert.equal(requests.at(-1), `/publisher/packages/${packageId}/releases?version=1.0.0`);
  await call('releases', { sourceId, packageId, offset: 20 });
  assert.equal(requests.at(-1), `/publisher/packages/${packageId}/releases?offset=20`);
  assert.equal(writes.length, 2);
  assert.equal(writes[1].planId, offline.planId);
  assert.equal((await call('install', { sourceId, packageId, releaseId })).installed, true);
  assert.equal(writes[2].overwrite, false);
});
