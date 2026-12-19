import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assessExecution, executionRequirements } from '../../../resources/extension-runtime/package-contract.ts';
import { editRequirements, releaseRequirements } from '../../../resources/apps/pinory-store/ui/release-targets.ts';
import { languageRuntimeAvailability } from './execution.ts';
import { inspectPackageFiles, releaseEnvironment, validateReleaseDirectory } from './package-codec.ts';
import { assessReleaseGroups } from './release-compatibility.ts';
import { coreProfile } from '../../shared/core-profile.ts';
import { assessViews } from '../../shared/extension-compatibility.ts';

test('marketplace requires Apple Silicon on macOS even for platform-neutral extensions', () => {
  const env = { modes: ['host-unrestricted'], platforms: ['darwin', 'win32'] };
  const universal = executionRequirements.parse({ version: 1, environments: [env] });
  const target = { mode: 'host-unrestricted' as const, known: true, platform: 'darwin', capabilities: [], runtimes: [] };
  assert.equal(assessExecution(universal, target).status, 'check-required');
  assert.equal(assessExecution(universal, { ...target, architecture: 'x64' }).status, 'incompatible');
  assert.equal(assessExecution(universal, { ...target, architecture: 'arm64' }).status, 'compatible');
  assert.equal(assessExecution(universal, { ...target, platform: 'win32', architecture: 'x64' }).status, 'compatible');
  assert.equal(executionRequirements.safeParse({ version: 1, environments: [{ ...env, architectures: ['x64', 'arm64'] }] }).success, false);
});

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

test('publish preview and the store editor keep OS/CPU pairs and use one Linux lock for both modes', async t => {
  const root = mkdtempSync(join(tmpdir(), 'pinory-lock-targets-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const python = { language: 'python', version: '3.12', dependencies: { lockFiles: {
    'linux-x64': './linux.lock', 'win32-x64': 'windows.lock', 'linux-arm64': 'other.lock', 'darwin-arm64': 'missing.lock',
  } } };
  const node = { language: 'node', dependencies: { lockFiles: {
    'linux-x64': 'npm.lock', 'win32-x64': 'npm.lock', 'darwin-arm64': 'npm.lock',
  } } };
  const entry = { kind: 'app', entry: 'app.json' };
  writeFileSync(join(root, 'app.json'), JSON.stringify({ serverApis: {
    main: { process: { environment: python } }, worker: { process: { environment: node } },
  } }));
  for (const name of ['other.lock', 'linux.lock', 'windows.lock']) writeFileSync(join(root, name), '');
  writeFileSync(join(root, 'npm.lock'), JSON.stringify({ lockfileVersion: 3, packages: { '': {} } }));
  const files = await inspectPackageFiles(root, undefined, 'light');
  const inferred = await releaseEnvironment(root, files, entry, async () => assert.fail('platform locks do not need a publisher probe'));
  assert.ok(inferred);
  const requirements = releaseRequirements(editRequirements(inferred));
  assert.deepEqual(requirements, inferred);
  const coverage = await validateReleaseDirectory(root, { ...entry, requirements: inferred }, new Set(files.entries.map(f => f.name)));
  assert.deepEqual(coverage.map(item => [item.target, item.locks[0]?.lock]), [['linux-x64', 'linux.lock'], ['win32-x64', 'windows.lock']]);
  const restricted = editRequirements(inferred);
  restricted.groups[0]!.targets = ['isolated-linux'];
  const native = { known: true, platform: 'linux', architecture: 'x64', mode: 'host-unrestricted' as const,
    capabilities: [], ...languageRuntimeAvailability('linux', 'x64', ['python'], root) };
  assert.equal(assessExecution(releaseRequirements(restricted)!, native).status, 'incompatible');
  assert.equal(assessExecution(inferred, { ...native, architecture: 'arm64' }).status, 'incompatible');
});

test('a missing managed Python can be prepared without making browser or unsupported targets compatible', async t => {
  const empty = mkdtempSync(join(tmpdir(), 'pinory-no-python-'));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  const requirements = executionRequirements.parse({ version: 1, environments: [{ platforms: ['linux', 'win32'],
    modes: ['host-unrestricted', 'project-isolated'], runtimes: ['python'] }] });
  for (const [platform, mode] of [['linux', 'project-isolated'], ['linux', 'host-unrestricted'], ['win32', 'host-unrestricted']] as const) {
    const target = { platform, mode, architecture: 'x64', known: true, capabilities: [],
      ...languageRuntimeAvailability(platform, 'x64', ['python', 'browser', 'chromium', 'unknown'], empty) };
    assert.ok(!target.runtimes.includes('python'));
    assert.deepEqual(target.preparableRuntimes, ['python']);
    assert.equal(assessExecution(requirements, target).status, 'compatible');
    const [group] = await assessReleaseGroups([{ kind: 'app', releases: [
      { version: '1.0.0', requirements, views: [{ id: 'editor', runtime: { contractVersion: '1.0' } }] },
    ] }], '.', async () => target);
    assert.equal(group!.recommended, '1.0.0');
    assert.equal(assessExecution(requirements, { ...target, architecture: 'ia32',
      ...languageRuntimeAvailability(platform, 'ia32', ['python'], empty) }).status, 'incompatible');
  }
  assert.equal(assessExecution(requirements, { mode: 'project-isolated', platform: 'linux', known: true,
    capabilities: [], runtimes: ['node'] }).status, 'check-required');
});
