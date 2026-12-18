import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assessExecution, assessHostVersions, distributionManifest, type ExecutionRequirements, type ExecutionTarget } from '../../../resources/extension-runtime/package-contract.ts';
import { readProjectSecuritySettings } from '../project-store.ts';
import { runtimeDir } from '../paths.ts';
import { coreProfile } from '../../shared/core-profile.ts';
import { resolveRuntimeInstallation, resolveSystemChromium } from '../../../resources/extension-runtime/runtime-environment.mjs';

const browserImageLabel = 'io.pinory.runtime.browser';
type ImageFacts = { architecture?: string; browser: boolean };
let image: { key: string; until: number; task?: Promise<ImageFacts | undefined> } | undefined;
export function installedVersionError(requirements?: ExecutionRequirements) {
  if (!requirements) return;
  const result = assessHostVersions(requirements, coreProfile);
  return result.status === 'compatible' ? undefined : result.reasons.join('；');
}

export function projectExecutionTarget(projectDir: string): ExecutionTarget {
  const mode = readProjectSecuritySettings(projectDir).executionMode;
  return { mode, platform: mode === 'project-isolated' ? 'linux' : process.platform,
    pinoryVersion: coreProfile.pinoryVersion, hostApiVersion: coreProfile.hostApiVersion,
    architecture: mode === 'host-unrestricted' ? process.arch : undefined,
    capabilities: mode === 'host-unrestricted' ? ['host-filesystem'] : [], runtimes: ['node',
      ...(mode === 'host-unrestricted' && resolveRuntimeInstallation(runtimeDir, 'python', process.platform, process.arch) ? ['python'] : [])], known: true };
}
/** Optional native constraints use one coalesced image inspection, never the browser or host architecture. */
export async function resolveProjectExecutionTarget(projectDir: string, requirements?: ExecutionRequirements, requireArchitecture = false): Promise<ExecutionTarget> {
  const target = projectExecutionTarget(projectDir);
  const requested = new Set(requirements?.environments.flatMap(env => env.runtimes) ?? []);
  const runtimes = new Set(target.runtimes);
  const addRuntimes = (systemBrowser = false) => {
    if (!target.architecture) return;
    if (requested.has('python') && !runtimes.has('python') && resolveRuntimeInstallation(runtimeDir, 'python', target.platform, target.architecture)) runtimes.add('python');
    if (requested.has('browser') && systemBrowser) runtimes.add('browser');
    for (const name of ['chromium', 'fingerprint-chromium']) {
      if (!requested.has(name) && (!requested.has('browser') || runtimes.has('browser'))) continue;
      if (resolveRuntimeInstallation(runtimeDir, 'browsers/' + name, target.platform, target.architecture)) {
        if (requested.has(name)) runtimes.add(name);
        if (requested.has('browser')) runtimes.add('browser');
      }
    }
    target.runtimes = [...runtimes];
  };
  if (target.mode !== 'project-isolated') {
    addRuntimes(requested.has('browser') && Boolean(resolveSystemChromium()));
    return target;
  }
  if (!requireArchitecture && !requirements?.environments.some(e => e.architectures?.length || e.runtimes.some(r => r !== 'node'))) return target;
  const facts = await containerImageFacts();
  target.architecture = facts?.architecture;
  addRuntimes(facts?.browser);
  return target;
}

export async function runnerArchitecture(container: boolean): Promise<string> {
  if (!container) return process.arch;
  const architecture = (await containerImageFacts())?.architecture;
  if (!architecture) throw new Error('Cannot identify the project runner. Check the container service and retry.');
  return architecture;
}

async function containerImageFacts() {
  const { DEFAULT_SUPERVISOR_IMAGE, effectiveRunnerConfig } = await import('../security/runner-config.ts');
  const config = effectiveRunnerConfig(), key = JSON.stringify([config.runtime, config.image, config.wslDistribution]);
  if (!image || image.key !== key || image.until < Date.now()) image = { key, until: Date.now() + 60000 };
  const entry = image;
  entry.task ??= (async () => {
    try {
      const { resolveContainerEngineAsync } = await import('../security/sandbox/container-engine.ts');
      const engine = await resolveContainerEngineAsync(config); if (!engine) return undefined;
      const { runContainerCommand } = await import('../security/sandbox/container-command.ts');
      const result = await runContainerCommand(engine, ['image', 'inspect', '--format', '{{.Os}}/{{.Architecture}} {{json .Config.Labels}}', config.image], 15000);
      if (result.code !== 0) return undefined;
      const [platform, ...labelParts] = (result.stdout ?? '').trim().split(' ');
      const [os, architecture] = platform!.split('/');
      if (os !== 'linux') return undefined;
      const labels = JSON.parse(labelParts.join(' ') || 'null');
      return { architecture: ({ amd64: 'x64', arm64: 'arm64', arm: 'arm', '386': 'ia32', riscv64: 'riscv64' } as Record<string, string>)[architecture!],
        browser: labels?.[browserImageLabel] === 'true' || (labels?.[browserImageLabel] === undefined && config.image === DEFAULT_SUPERVISOR_IMAGE && labels?.['io.pinory.supervisor'] === '5') };
    } catch { return undefined; }
  })();
  const facts = await entry.task;
  if (!facts?.architecture && image === entry) image = undefined;
  return facts;
}
export async function checkExecutionRequirements(requirements: ExecutionRequirements, projectDir: string) {
  return assessExecution(requirements, await resolveProjectExecutionTarget(projectDir, requirements));
}
export async function requireExecutionRequirements(requirements: ExecutionRequirements, projectDir: string): Promise<void> {
  const result = await checkExecutionRequirements(requirements, projectDir);
  if (result.status !== 'compatible') throw new Error('扩展不适用于当前执行环境：' + result.reasons.join('；'));
}
export function installedRequirements(root: string): ExecutionRequirements | undefined {
  const file = join(root, 'pinory-package.json');
  return existsSync(file) ? distributionManifest.parse(JSON.parse(readFileSync(file, 'utf8'))).requirements : undefined;
}
