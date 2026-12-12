import test from 'node:test';
import assert from 'node:assert/strict';
import { assessReleaseGroups } from './release-compatibility.ts';
import { coreProfile } from '../../shared/core-profile.ts';
import { assessViews } from '../../shared/extension-compatibility.ts';

test('target profiles are authoritative for every view; optional devices never block installation', () => {
  const views = [{ id: 'old', runtime: { contractVersion: '1.0' } },
    { id: 'new', runtime: { contractVersion: '1.1', requiredCapabilities: ['webgpu'], optionalCapabilities: ['webgl2'] } }];
  const legacy = { ...coreProfile, viewContracts: { '1.0': coreProfile.viewContracts['1.0'] } };
  assert.equal(assessViews(views, legacy).status, 'incompatible');
  assert.deepEqual(assessViews(views, coreProfile).deviceChecks, ['new: webgpu']);
  assert.equal(assessViews([{ id: 'new', hostCapabilities: { required: ['future'] } }], coreProfile).status, 'incompatible');
});

test('one target per page, highest stable compatible version, no assumptions for unsigned view facts', async () => {
  const requirements = { version: 1, environments: [{ modes: ['host-unrestricted'], platforms: ['linux'] }] };
  const candidate = (version: string, contractVersion: string) => ({ version, requirements, views: [{ id: 'main', runtime: { contractVersion } }] });
  const pending = { version: '1.9.0', requirements };
  let calls = 0;
  const [app, plugin] = await assessReleaseGroups([
    { kind: 'app', releases: [candidate('2.0.0', '2.0'), candidate('1.2.0', '1.0'), candidate('1.10.0', '1.1'),
      candidate('3.0.0-beta.1', '1.1'), pending, { ...candidate('1.11.0', '1.1'), requirements: { ...requirements, minHostApiVersion: '9.0.0' } }] },
    { kind: 'plugin', releases: [pending] },
  ], '.', async () => {
    calls++;
    return { ...coreProfile, known: true, platform: 'linux', mode: 'host-unrestricted', capabilities: [], runtimes: [] };
  });
  assert.equal(calls, 1);
  assert.equal(app.recommended, '1.10.0');
  assert.equal(app.latest, '2.0.0');
  assert.equal(app.results[0].status, 'incompatible');
  assert.equal(app.results[4].status, 'check-required');
  assert.equal(app.results[4].archivePreflight, true);
  assert.equal(plugin.recommended, '1.9.0');
});
