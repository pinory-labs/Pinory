import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
const output = 'E:/pinory-next-validation/20261111/container-start-fix';
const root = mkdtempSync(join(output, 'fixture-'));
Object.assign(process.env, { PINORY_HOME: join(root, 'home'), PINORY_RUNTIME_HOME: join(root, 'runtime'), PINORY_CACHE_DIR: join(root, 'cache'), TEMP: root, TMP: root });
const project = join(root, 'project'); mkdirSync(join(project, '.pi'), { recursive: true });
const { prepareContainerCommand } = await import('file:///F:/Pinory/app/core/security/sandbox/docker.ts');
const { projectContainerName, projectExtensionDataVolumeName, ProjectContainerPool } = await import('file:///F:/Pinory/app/core/security/sandbox/project-containers.ts');
const { runContainerCommand } = await import('file:///F:/Pinory/app/core/security/sandbox/container-command.ts');
const engine = { name: 'docker', executable: 'C:/Program Files/WSL/wsl.exe', distribution: 'Ubuntu' };
const request = { executable: 'node', arguments: ['-e', '0'], projectDir: project, cwd: project, env: {}, requestId: 'startup-proof', constraints: { network: 'deny', containerImage: 'pinory-security-runner:supervisor-v5' } };
const command = prepareContainerCommand(request, project, request.constraints, engine);
const name = projectContainerName(project), volume = projectExtensionDataVolumeName(project);
const result = { checkedAt: new Date().toISOString(), command: command.specification, operations: [] };
const run = async args => { const value = await runContainerCommand(engine, args, 30000); result.operations.push({ args, ...value }); return value; };
let pool;
try {
 const seed = await run(['run', '--rm', '--user', '0:0', '--mount', `type=volume,source=${volume},target=/data`, '--entrypoint', '/bin/sh', 'pinory-security-runner:supervisor-v5', '-ec', 'mkdir /data/retained; echo preserved > /data/retained/proof.txt; chown 65532:65532 /data/retained; chown 65532:65532 /data; chmod 755 /data']); assert.equal(seed.code, 0, seed.stderr);
 assert.equal((await run(['create', '--name', name, ...command.specification])).code, 0);
 assert.equal((await run(['start', name])).code, 0);
 await new Promise(resolve => setTimeout(resolve, 500));
 const state = await run(['inspect', '--format', '{{json .State}}', name]);
 const logs = await run(['logs', '--tail', '20', name]);
 result.state = JSON.parse(state.stdout); result.logs = logs;
 if (process.argv.includes('--expect-failure')) {
   assert.equal(result.state.Running, false); assert.equal(result.state.ExitCode, 1);
   assert.match(logs.stderr, /chmod.*Operation not permitted/);
 } else {
   assert.equal(result.state.Running, true, logs.stderr);
   const proof = await run(['exec', name, '/bin/sh', '-ec', 'stat -c "%u:%g %a" /pinory/extension-data /pinory/extension-data/retained; cat /pinory/extension-data/retained/proof.txt']);
   assert.equal(proof.code, 0, proof.stderr); assert.match(proof.stdout, /0:0 1777\n65532:65532 755\npreserved/);
 }
 result.passed = true;
} finally {
 await pool?.close();
 const removed = await run(['rm', '-f', name]);
 const released = await run(['volume', 'rm', volume]);
 result.cleaned = removed.code === 0 && released.code === 0;
 writeFileSync(join(output, process.argv.includes('--expect-failure') ? 'before.json' : 'after.json'), JSON.stringify(result, null, 2));
 if (result.cleaned) rmSync(root, { recursive: true, force: true });
 console.log(JSON.stringify({ state: result.state, logs: result.logs, passed: result.passed, cleaned: result.cleaned }, null, 2));
}
