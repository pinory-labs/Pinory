import { z } from 'zod';
import { valid, gte } from 'semver';
import { assertCustomWorkspaceThemeId, parseWorkspaceTheme, type WorkspaceTheme } from './workspace-theme.ts';
import type { ThemeLocaleFiles } from './workspace-theme-text.ts';
import { WorkspaceThemeValidationError } from './workspace-theme-validation.ts';
import { assertManifestToolInputs } from './tool-input-contract.ts';

export const packageKinds = ['app', 'plugin', 'skill', 'theme'] as const;
export type PackageKind = (typeof packageKinds)[number];
export const packageEntries: Record<PackageKind, string> = { app: 'app.json', plugin: 'plugin.json', skill: 'SKILL.md', theme: 'theme.json' };

const token = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/);
const version = z.string().max(80).refine(value => valid(value) === value, '版本需要标准 SemVer 格式');
export const executionRequirements = z.object({ version: z.literal(1),
  minPinoryVersion: version.optional(), minHostApiVersion: version.optional(),
  environments: z.array(z.object({
    modes: z.array(z.enum(['host-unrestricted', 'project-isolated'])).min(1).max(2),
    platforms: z.array(z.enum(['win32', 'darwin', 'linux'])).min(1).max(3),
    architectures: z.array(z.enum(['x64', 'arm64', 'ia32', 'arm', 'riscv64'])).min(1).optional(),
    capabilities: z.array(token).max(32).default([]), runtimes: z.array(token).max(32).default([]),
  }).strict().refine(env => !env.platforms.includes('darwin') || !env.architectures?.some(arch => arch !== 'arm64'),
    'Marketplace macOS releases require Apple Silicon (arm64). Use separate environments for other architectures.')
    .refine(env => !env.modes.includes('project-isolated') ||
    (env.platforms.includes('linux') && (env.modes.includes('host-unrestricted') || env.platforms.every(p => p === 'linux'))),
    '隔离模式的执行系统必须是 Linux；Windows 和 macOS 只能用于本机模式')).min(1).max(16),
}).strict();
export type ExecutionRequirements = z.infer<typeof executionRequirements>;
export type ExecutionTarget = { mode: 'host-unrestricted' | 'project-isolated'; platform: string;
  architecture?: string; pinoryVersion?: string; hostApiVersion?: string;
  capabilities: readonly string[]; runtimes: readonly string[]; preparableRuntimes?: readonly string[]; known: boolean };
export type Compatibility = { status: 'compatible' | 'incompatible' | 'check-required'; reasons: string[]; archivePreflight?: boolean; deviceChecks?: string[] };

export function runtimeRequirementCategory(runtime: string): string {
  return runtime === 'chromium' || runtime === 'fingerprint-chromium' ? 'browser' : runtime;
}

export function runtimeRequirementLabel(runtime: string): string {
  switch (runtimeRequirementCategory(runtime)) {
    case 'browser': return '浏览器';
    case 'node': return 'Node.js';
    case 'python': return 'Python';
    default: return runtime;
  }
}

export function assessHostVersions(requirements: Pick<ExecutionRequirements, 'minPinoryVersion' | 'minHostApiVersion'>,
  target: Pick<ExecutionTarget, 'pinoryVersion' | 'hostApiVersion'>): Compatibility {
  const versions: string[] = [], missing: string[] = [];
  for (const [label, required, actual] of [['Pinory', requirements.minPinoryVersion, target.pinoryVersion], ['扩展接口', requirements.minHostApiVersion, target.hostApiVersion]]) {
    if (!required) continue;
    if (!actual || !valid(actual)) missing.push('需要检查' + label + '版本');
    else if (!gte(actual, required)) versions.push('需要 ' + label + ' ' + required + ' 或更新版本（当前 ' + actual + '）');
  }
  if (versions.length) return { status: 'incompatible', reasons: versions };
  if (missing.length) return { status: 'check-required', reasons: missing };
  return { status: 'compatible', reasons: [] };
}

/** Each candidate must match in full; never combine OS/architecture from different candidates. */
export function assessExecution(requirements: ExecutionRequirements, target: ExecutionTarget): Compatibility {
  if (!target.known) return { status: 'check-required', reasons: ['尚未取得实际执行环境信息'] };
  if (target.mode === 'project-isolated' && target.platform !== 'linux') return { status: 'incompatible', reasons: ['隔离模式的执行系统必须是 Linux'] };
  // An architecture-neutral archive still runs only on supported marketplace hosts.
  if (target.platform === 'darwin' && target.architecture !== 'arm64') return target.architecture
    ? { status: 'incompatible', reasons: ['macOS 仅支持 Apple Silicon (arm64)'] }
    : { status: 'check-required', reasons: ['需要检查实际 CPU 架构'] };
  const host = assessHostVersions(requirements, target);
  if (host.status !== 'compatible') return host;
  const candidates = requirements.environments.map(env => {
    const reasons: string[] = [];
    if (!env.modes.includes(target.mode)) reasons.push('执行方式不适用');
    if (!(env.platforms as string[]).includes(target.platform)) reasons.push('执行系统不适用：' + target.platform);
    if (env.architectures && !target.architecture) reasons.push('需要检查实际 CPU 架构');
    else if (env.architectures && !env.architectures.includes(target.architecture as never)) reasons.push('CPU 架构不适用');
    for (const capability of env.capabilities) if (!target.capabilities.includes(capability)) reasons.push('缺少系统能力：' + capability);
    for (const runtime of env.runtimes) {
      if (target.runtimes.includes(runtime) || (runtime === 'browser' && target.runtimes.some(name => runtimeRequirementCategory(name) === 'browser'))) continue;
      // An available installer is a capability, not an installed interpreter.
      if (target.preparableRuntimes?.includes(runtime)) continue;
      const label = runtimeRequirementLabel(runtime);
      const reason = target.mode === 'project-isolated' && !target.architecture && (runtimeRequirementCategory(runtime) === 'browser' || runtime === 'python')
        ? '需要检查隔离环境是否提供' + label
        : '需要准备运行环境：' + label;
      if (!reasons.includes(reason)) reasons.push(reason);
    }
    return reasons;
  });
  if (candidates.some(r => !r.length)) return { status: 'compatible', reasons: [] };
  const pending = candidates.find(reasons => reasons.every(reason => reason.startsWith('需要检查')));
  return pending ? { status: 'check-required', reasons: pending } : { status: 'incompatible', reasons: candidates.sort((a, b) => a.length - b.length)[0]! };
}

export const distributionManifest = z.object({ schemaVersion: z.literal(2), id: z.string().regex(/^[a-z0-9-]+\/[a-z0-9-]+$/),
  extensionId: token, kind: z.enum(packageKinds), version: z.string().max(80).refine(value => valid(value) === value, '版本需要标准 SemVer 格式'),
  entry: z.string().min(1).max(300), name: z.string().min(1).max(100), description: z.string().max(4000).optional(),
  requirements: executionRequirements,
}).strict().refine(value => value.entry === packageEntries[value.kind], '发布入口必须是该类扩展的运行清单');
export type DistributionManifest = z.infer<typeof distributionManifest>;

export function validateThemeDistributionEntry(manifest: DistributionManifest, content: string, locales?: ThemeLocaleFiles): WorkspaceTheme {
  const theme = parseWorkspaceTheme(content, locales);
  assertCustomWorkspaceThemeId(theme.id);
  if (theme.id !== manifest.extensionId) throw new WorkspaceThemeValidationError('theme.json.id 与发布清单的扩展标识不一致');
  return theme;
}

/** The signed marketplace facts must identify the code the host will actually register. */
export function validateDistributionEntry(manifest: DistributionManifest, content: string): 'workspace-theme' | void {
  if (manifest.kind === 'theme') {
    validateThemeDistributionEntry(manifest, content);
    return 'workspace-theme';
  }
  if (new TextEncoder().encode(content).length > 1024 * 1024) throw new Error('扩展运行清单过大');
  if (manifest.kind === 'skill') {
    const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content.replace(/^\uFEFF/, ''));
    const name = header?.[1]?.split(/\r?\n/).map(line => /^name\s*:\s*(.+)\s*$/.exec(line)?.[1]).find(Boolean)?.trim().replace(/^["']|["']$/g, '');
    if (name && name !== manifest.extensionId) throw new Error('Skill 名称与发布身份不一致');
    return;
  }
  const runtime = z.object({ id: z.string(), version: z.string() }).passthrough().parse(JSON.parse(content));
  if (runtime.id !== manifest.extensionId || runtime.version !== manifest.version) throw new Error('扩展运行身份或版本与发布声明不一致');
  assertManifestToolInputs(runtime);
}

export function safeArchivePath(name: string): boolean {
  if (!name || name.startsWith('/') || /[\\:\x00-\x1f\x7f]/.test(name)) return false;
  return name.replace(/\/$/, '').split('/').every(p => p && p !== '.' && p !== '..' && !/[ .]$/.test(p)
    && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p));
}
