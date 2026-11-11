// Explicit current-code Docker + policy-cost verification. Dummy credentials only.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve, dirname, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isolatedEnvironment } from './context.mjs';
import { transform } from 'esbuild';

const repo = resolve('.'), evidence = resolve(process.argv[2]);
mkdirSync(evidence, { recursive: true });
const root = mkdtempSync(join(evidence, 'fixture-'));
Object.assign(process.env, isolatedEnvironment(root));
const load = path => import(pathToFileURL(join(repo, path)));
const { addProject, deleteProject } = await load('app/core/project-store.ts');
const { writeProjectRuntimeSettings } = await load('app/core/project-settings.ts');
const { getSecurityRuntime, clearSecurityRuntime } = await load('app/core/security/runtime.ts');
const { authorizeExecutionAsync } = await load('app/core/execution-policy.ts');
const { ExecutionRunner } = await load('app/core/security/runner.ts');
const { projectContainers } = await load('app/core/security/sandbox/project-containers.ts');
const { resolveContainerEngineAsync } = await load('app/core/security/sandbox/container-engine.ts');
const { setSourcePermission } = await load('app/core/security/permission-settings.ts');
const { agentDir } = await load('app/core/paths.ts');
const { controlPlane, closeControlPlane } = await load('app/core/control-plane/index.ts');
const { flushSecurityAuditLogs } = await load('app/core/security/audit.ts');
const { createDefaultSecurityPolicy, evaluateCapabilityRequest } = await load('app/core/security/policy.ts');
const { createProjectPrincipal } = await load('app/core/security/project-principal.ts');
let project, aliasProject, engine;
try {
  const projectPath = join(root, 'project'); mkdirSync(projectPath);
  project = addProject(projectPath);
  writeProjectRuntimeSettings(projectPath, { executionMode: 'project-isolated', approvalMode: 'smart' });
  mkdirSync(agentDir, { recursive: true });
  writeFileSync(join(agentDir, 'auth.json'), JSON.stringify({ fixture: { apiKey: 'DUMMY-NOT-A-REAL-SECRET' } }));
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ fixture: 'DUMMY-MODEL-CONFIG' }));
  writeFileSync(join(agentDir, 'AGENTS.md'), 'PUBLIC-RULES-FIXTURE');
  setSourcePermission(projectPath, { kind: 'agent', id: 'project-agent' }, 'credentials', 'deny');
  engine = await resolveContainerEngineAsync(); assert.ok(engine, 'Docker required for this explicit verification');
  const code = `const fs=require('node:fs');const read=p=>{try{return fs.readFileSync(p,'utf8')}catch{return null}};process.stdout.write(JSON.stringify({credentialRead:read('/pinory/global-agent/auth.json')!==null,controlVisible:fs.existsSync('/pinory/global-agent/pinory/control.sqlite'),modelsVisible:fs.existsSync('/pinory/global-agent/models.json'),rulesReadable:read('/pinory/global-agent/AGENTS.md')==='PUBLIC-RULES-FIXTURE',projectWritable:(fs.writeFileSync('output.txt','OK'),fs.readFileSync('output.txt','utf8')==='OK')}));`;
  const authorization = await authorizeExecutionAsync({ projectDir: projectPath, source: 'pi', capability: 'command-execute', operation: 'bash', command: 'node -e '+JSON.stringify(code) });
  const run = await new ExecutionRunner(getSecurityRuntime(projectPath).broker).run({ executable: 'node', arguments: ['-e', code], cwd: projectPath, authorization, signal: AbortSignal.timeout(60000) });
  assert.equal(run.code, 0, run.stderr);
  const docker = JSON.parse(run.stdout);
  assert.deepEqual(docker, { credentialRead: false, controlVisible: false, modelsVisible: false, rulesReadable: true, projectWritable: true });

  // Also cover a selected project containing the global configuration as a descendant.
  aliasProject = addProject(root);
  writeProjectRuntimeSettings(root, { executionMode: 'project-isolated', approvalMode: 'smart' });
  const aliasCode = `const fs=require('node:fs');process.stdout.write(JSON.stringify({credentialVisible:fs.existsSync('home/.pi/auth.json'),controlVisible:fs.existsSync('home/.pi/pinory/control.sqlite'),rulesReadable:fs.readFileSync('home/.pi/AGENTS.md','utf8')==='PUBLIC-RULES-FIXTURE'}));`;
  const aliasAuthorization = await authorizeExecutionAsync({ projectDir: root, source: 'pi', capability: 'command-execute', operation: 'bash', command: 'node -e '+JSON.stringify(aliasCode) });
  const aliasRun = await new ExecutionRunner(getSecurityRuntime(root).broker).run({ executable: 'node', arguments: ['-e', aliasCode], cwd: root, authorization: aliasAuthorization, signal: AbortSignal.timeout(60000) });
  assert.equal(aliasRun.code, 0, aliasRun.stderr);
  const aliasDocker = JSON.parse(aliasRun.stdout);
  assert.deepEqual(aliasDocker, { credentialVisible: false, controlVisible: false, rulesReadable: true });

  // Same dependencies/requests; only the saved baseline policy function differs.
  // No real network, model calls, directory enumerations or secret files in this timing loop.
  const baselinePath = resolve(process.argv[3]);
  const original = readFileSync(baselinePath, 'utf8').replace(/from "(\.[^"]+)"/g, (_all, path) => `from "${pathToFileURL(resolve(repo, 'app/core/security', path)).href}"`);
  const { code: compiled } = await transform(original, { loader: 'ts', format: 'esm' });
  const baselineModule = join(root, 'baseline-policy.mjs'); writeFileSync(baselineModule, compiled);
  const before = (await import(pathToFileURL(baselineModule))).evaluateCapabilityRequest;
  const principal = createProjectPrincipal(projectPath), policy = createDefaultSecurityPolicy([projectPath]);
  const scenarios = [
    { capability: 'net.connect', operation: 'perf', principal, resource: { kind: 'network', host: 'fixture.invalid' } },
    { capability: 'fs.read', operation: 'perf', principal, resource: { kind: 'path', path: join(projectPath, 'output.txt') } }
  ];
  const bench = (fn, req, count) => { const start = performance.now(); for(let i=0;i<count;i++) fn(req,{policy}); return (performance.now()-start)/count; };
  const timings=[];
  for (const req of scenarios) {
    bench(before,req,100); bench(evaluateCapabilityRequest,req,100);
    const old=[], current=[];
    for(let round=0;round<5;round++){old.push(bench(before,req,500));current.push(bench(evaluateCapabilityRequest,req,500));}
    old.sort((a,b)=>a-b);current.sort((a,b)=>a-b);
    timings.push({ capability:req.capability, baselineMedianMs:old[2], currentMedianMs:current[2], addedMs:current[2]-old[2] });
  }
  const policyQueries = controlPlane().database.sql.prepare('SELECT count(*) AS n FROM project_approval_policy').get();
  const result = { at:new Date().toISOString(), docker:{ backend:run.backend, ...docker }, aliasDocker, timings, hostPolicyRows:Number(policyQueries.n), interpretation:'Local policy function timing only; not end-to-end model or cold startup latency.' };
  writeFileSync(join(evidence,'docker-and-cost.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
} finally {
  for (const item of [project, aliasProject]) if (item && engine) await projectContainers.removeProject(item.path,engine);
  await projectContainers.close();
  for (const item of [project, aliasProject]) if (item) { clearSecurityRuntime(item.path); deleteProject(item.id,'keepData'); }
  await flushSecurityAuditLogs(); closeControlPlane();
  assert.equal(dirname(root), evidence); assert.ok(isAbsolute(root));
  rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
