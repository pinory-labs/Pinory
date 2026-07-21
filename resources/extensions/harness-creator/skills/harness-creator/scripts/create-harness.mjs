#!/usr/bin/env node
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  copyTemplate,
  detectPackageManager,
  detectProject,
  exists,
  verifyScriptFromCommands,
  parseArgs,
  verificationCommands,
  writeText
} from './lib/harness-utils.mjs';

const args = parseArgs(process.argv.slice(2));

if (args.help) {
  console.log(`Usage: node scripts/create-harness.mjs [--target DIR] [--instruction-file PATH] [--state-dir PATH] [--package-manager npm|pnpm|yarn|bun] [--force]

Creates a minimal production harness:
  agents.md
  feature_list.json
  progress.md
  session-handoff.md
  verify.mjs

Existing files are skipped unless --force is set.`);
  process.exit(0);
}

const target = path.resolve(args.target || args._[0] || process.cwd());
const isPiAgentUIProject = await exists(path.join(target, '.pi', 'settings.json'))
  || await exists(path.join(target, '.pi', 'AGENTS.md'));
const stateDir = args.stateDir || (isPiAgentUIProject ? path.join('.pi', 'data', 'harness') : '.');
const instructionFile = args.instructionFile || args.agentFile
  || path.join(stateDir, isPiAgentUIProject ? 'agents.md' : 'AGENTS.md');
const force = Boolean(args.force);
const project = await detectProject(target);
project.packageManager = detectPackageManager(target, args.packageManager);
const commands = args.commands
  ? String(args.commands).split(',').map((command) => command.trim()).filter(Boolean)
  : verificationCommands(project, args.packageManager);

await mkdir(target, { recursive: true });

const replacements = {
  AGENT_FILE_NAME: path.relative(target, path.join(target, instructionFile)).replaceAll(path.sep, '/'),
  PROJECT_PURPOSE: project.stack === 'generic'
    ? 'Project harness for reliable agent-assisted development.'
    : `Project harness for reliable agent-assisted development in a ${project.stack} codebase.`,
  VERIFICATION_COMMANDS: commands.map((command) => `- \`${command}\``).join('\n'),
  PRIMARY_VERIFICATION_COMMAND: `node ${path.relative(target, path.join(target, stateDir, 'verify.mjs')).replaceAll(path.sep, '/')}`,
  FEATURE_LIST_PATH: path.relative(target, path.join(target, stateDir, 'feature_list.json')).replaceAll(path.sep, '/'),
  PROGRESS_PATH: path.relative(target, path.join(target, stateDir, 'progress.md')).replaceAll(path.sep, '/'),
  HANDOFF_PATH: path.relative(target, path.join(target, stateDir, 'session-handoff.md')).replaceAll(path.sep, '/')
};

const results = [];
results.push(await copyTemplate('agents.md', path.join(target, instructionFile), replacements, { force }));
results.push(await copyTemplate('feature-list.json', path.join(target, stateDir, 'feature_list.json'), {}, { force }));
results.push(await copyTemplate('progress.md', path.join(target, stateDir, 'progress.md'), {}, { force }));
results.push(await copyTemplate('session-handoff.md', path.join(target, stateDir, 'session-handoff.md'), replacements, { force }));

const verifyPath = path.join(target, stateDir, 'verify.mjs');
if (force || !await exists(verifyPath)) {
  await writeText(verifyPath, verifyScriptFromCommands(commands));
  results.push({ path: verifyPath, status: 'written' });
} else {
  results.push({ path: verifyPath, status: 'skipped', reason: 'exists' });
}

console.log(`Created harness for ${target}`);
console.log(`Detected stack: ${project.stack}`);
console.log(`Verification commands:`);
for (const command of commands) {
  console.log(`  - ${command}`);
}
console.log('');
for (const result of results) {
  console.log(`${result.status.toUpperCase()} ${path.relative(target, result.path)}${result.reason ? ` (${result.reason})` : ''}`);
}
