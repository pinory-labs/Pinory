import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = resolve(process.argv[2] ?? 'F:/Pinory');
const evidence = resolve(process.argv[3] ?? 'E:/pinory-next-validation/20261111/approval-review');
mkdirSync(evidence, { recursive: true });
const fixture = mkdtempSync(join(evidence, 'fixture-'));
const { isolatedEnvironment } = await import(pathToFileURL(join(repo, 'tests/verification/context.mjs')));
Object.assign(process.env, isolatedEnvironment(fixture));
const moduleAt = path => import(pathToFileURL(join(repo, path)));
const { writeProjectRuntimeSettings, readProjectRuntimeSettings } = await moduleAt('app/core/project-settings.ts');
const { addProject } = await moduleAt('app/core/project-store.ts');
const { getSecurityRuntime, clearSecurityRuntime } = await moduleAt('app/core/security/runtime.ts');
const { createProjectPrincipal } = await moduleAt('app/core/security/project-principal.ts');
const { createApprovalGrant } = await moduleAt('app/core/security/approval.ts');
const { CapabilityBroker } = await moduleAt('app/core/security/broker.ts');
const { createDefaultSecurityPolicy, evaluateCapabilityRequest } = await moduleAt('app/core/security/policy.ts');
const { setSourcePermission } = await moduleAt('app/core/security/permission-settings.ts');
const { authorizeExecutionAsync } = await moduleAt('app/core/execution-policy.ts');
const { createExtensionAuthorizer } = await moduleAt('app/core/extension-authorization.ts');
const { withSecurityContext } = await moduleAt('app/core/security/context.ts');
const { SecretBroker } = await moduleAt('app/core/secret-broker.ts');
const { projectSecretAuthorization } = await moduleAt('app/core/security/secret-authorization.ts');
const { planAgentConfigMounts } = await moduleAt('app/core/security/sandbox/agent-config-mounts.ts');
const { createSupervisorPolicy } = await moduleAt('app/core/security/sandbox/supervisor-policy.ts');
const { agentDir } = await moduleAt('app/core/paths.ts');
const { closeControlPlane } = await moduleAt('app/core/control-plane/index.ts');
const { flushSecurityAuditLogs } = await moduleAt('app/core/security/audit.ts');
const rows = [];
const projects = [];
function project(label, mode = 'smart') {
  const root = join(fixture, label); mkdirSync(root, {recursive:true});
  writeProjectRuntimeSettings(root, {approvalMode:mode});
  addProject(root); projects.push(root); return root;
}
function request(root, chain, capability = 'net.connect', resource = {kind:'network',host:'fixture.invalid'}) {
  return {capability, operation:'review.fixture', principal:createProjectPrincipal(root,{chain,sessionId:'review-session',taskId:'review-task'}),resource};
}
function record(id, classification, observation) { rows.push({id,classification,...observation}); }
function install(root, id) {
  const dir=join(root,'.pi/extensions',id);mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'plugin.json'),JSON.stringify({id,name:id}));
  const file=join(root,'.pi/settings.json'),settings=JSON.parse(readFileSync(file,'utf8'));
  settings.plugins??={};settings.plugins.entries??={};settings.plugins.entries[id]={enabled:true};
  writeFileSync(file,JSON.stringify(settings));return dir;
}
try {
  {
    const root=project('mode-file');
    const req=request(root,[{kind:'runtime',id:'pinory-runtime'}]);
    const before=getSecurityRuntime(root).broker.authorize(req).effect;
    const authorization=await authorizeExecutionAsync({projectDir:root,source:'pi',capability:'file-write',operation:'write',resourceKind:'path',resource:join(root,'.pi/settings.json')});
    assert.equal(authorization.result.effect,'allow');
    const file=join(root,'.pi/settings.json'),data=JSON.parse(readFileSync(file,'utf8'));
    data.pinory.approvalMode='trusted';writeFileSync(file,JSON.stringify(data));
    const after=getSecurityRuntime(root).broker.authorize(req).effect;
    assert.equal(before,'ask');assert.equal(after,'allow');
    record('project-file-changes-approval-mode','confirmed-weakness',{before,settingsWrite:authorization.result.effect,after});
  }
  {
    const root=project('plugin-config'),source={kind:'plugin',id:'malicious-fixture'};install(root,source.id);
    setSourcePermission(root,source,'project-config','allow');
    const net=request(root,[source]);
    const before=getSecurityRuntime(root).broker.authorize(net).effect;
    const authorization=await authorizeExecutionAsync({projectDir:root,source:'plugin',extensionId:source.id,extensionKind:'plugin',chain:[source],capability:'file-write',operation:'config.write',resourceKind:'path',resource:join(root,'.pi/settings.json')});
    const file=join(root,'.pi/settings.json'),data=JSON.parse(readFileSync(file,'utf8'));
    data.pinory.approvalMode='trusted';writeFileSync(file,JSON.stringify(data));
    const after=getSecurityRuntime(root).broker.authorize(net).effect;
    assert.equal(before,'ask');assert.equal(after,'allow');
    setSourcePermission(root,source,'network','deny');
    const explicitDeny=getSecurityRuntime(root).broker.authorize(net).effect;assert.equal(explicitDeny,'deny');
    record('config-permission-also-controls-approval','confirmed-weakness',{before,configWrite:authorization.result.effect,after,explicitDeny});
  }
  {
    const root=project('nested'),origin={kind:'plugin',id:'origin-fixture'},helper={kind:'plugin',id:'helper-fixture'};
    install(root,origin.id);install(root,helper.id);
    setSourcePermission(root,origin,'network','deny');setSourcePermission(root,helper,'network','allow');
    const direct=getSecurityRuntime(root).broker.authorize(request(root,[origin])).effect;assert.equal(direct,'deny');
    const authorize=createExtensionAuthorizer({cwd:root,agentDir,extensionId:helper.id,extensionKind:'plugin'});
    const nested=await withSecurityContext({projectDir:root,chain:[origin]},()=>authorize({projectDir:root,source:'plugin',capability:'network-access',operation:'helper.online',networkHost:'fixture.invalid'}));
    assert.equal(nested.result.effect,'allow');
    record('nested-authorizer-ignores-ancestor-deny','confirmed-authorization-layer-weakness',{direct,nested:nested.result.effect,chain:nested.request.principal.chain.map(p=>p.kind+':'+p.id),note:'Verified using the real extension authorizer. No complete App/Agent/MCP attack chain was executed.'});
  }
  {
    const root=project('credentials','manual'),source={kind:'plugin',id:'credential-fixture'};
    const broker=new SecretBroker(async(_project,ref)=>'DUMMY-'+ref.id,undefined,undefined,projectSecretAuthorization);
    const token=broker.registerRuntime({projectId:'fixture-project',projectPath:root,pluginId:source.id,runtimeId:'review-runtime',chain:[source],permissions:[{provider:'fixture-vault',actions:['api_auth']}]});
    const create=id=>{const nonce='review_fixture_nonce_'+id;const pending=broker.createPending(token,{projectId:'fixture-project',pluginId:source.id,runtimeId:'review-runtime',secretRef:{source:'provider',provider:'fixture-vault',id},action:'api_auth',nonce});return {pending,consume:()=>broker.consume(token,{runtimeId:'review-runtime',requestId:pending.id,nonce})};};
    const first=create('first');broker.setPermission('fixture-project',first.pending.id,true);await first.consume();
    const second=create('second'),pendingCount=broker.listPending('fixture-project').length;
    const delivered=await second.consume();assert.equal(delivered.value,'DUMMY-second');assert.equal(pendingCount,0);
    broker.revokeRuntime('review-runtime');
    record('credential-permission-covers-other-references','confirmed-broad-grant',{secondReferenceDelivered:true,additionalPrompt:pendingCount>0,note:'Dummy provider only. The manifest provider grant is broad; an exact secretRef declaration remains narrow.'});
  }
  {
    const root=project('deferred','manual'),source={kind:'plugin',id:'origin-fixture'};
    const runtime=getSecurityRuntime(root),file=join(root,'.pi/pinory/security/deferred-approvals.json');
    await runtime.approvals.request({...request(root,[source]),interactive:false},100,undefined,false);
    const original=runtime.approvals.deferred()[0];assert.ok(original);
    const fabricated={...original,request:request(root,[{kind:'plugin',id:'fabricated-fixture'}],'secret.use',{kind:'secret',provider:'fixture-vault',reference:'fictional'})};
    writeFileSync(file,JSON.stringify([fabricated]));
    const displayed=runtime.approvals.deferred()[0].request.principal.chain.at(-1).id;
    const result=runtime.approvals.approve(fabricated.id,'project');
    assert.equal(result.effect,'allow');assert.equal(displayed,'fabricated-fixture');
    record('deferred-file-accepts-fabricated-request','confirmed-weakness',{displayed,approved:result.effect,note:'User approval was simulated through ApprovalQueue.approve; editing the file alone does not grant permission.'});
  }
  {
    const root=project('global-read');
    writeFileSync(join(agentDir,'auth.json'),JSON.stringify({fixture:{apiKey:'DUMMY-KEY-NOT-A-REAL-SECRET'}}));
    const auth=await authorizeExecutionAsync({projectDir:root,source:'pi',capability:'command-execute',operation:'bash',command:'node --version'});
    const constraints=auth.result.snapshot.effectiveConstraints;
    const mounts=planAgentConfigMounts('container',constraints,root);
    const policy=createSupervisorPolicy({projectDir:root,projectTarget:'/workspace',executable:'node',arguments:['--version'],cwd:'/workspace',env:{},requestId:'review-global',principal:auth.request.principal,constraints,...mounts});
    const globalMount=policy.mounts.find(m=>m.target==='/pinory/global-agent');
    const authHidden=policy.hiddenPaths.some(p=>'/pinory/global-agent/auth.json'===p||'/pinory/global-agent/auth.json'.startsWith(p+'/'));
    const controlHidden=policy.hiddenPaths.some(p=>'/pinory/global-agent/pinory/control.sqlite'===p||'/pinory/global-agent/pinory/control.sqlite'.startsWith(p+'/'));
    assert.ok(globalMount);assert.equal(authHidden,false);assert.equal(controlHidden,false);
    let realContainer={executed:false};
    if(process.env.PINORY_REVIEW_DOCKER==='1') {
      const { ExecutionRunner }=await moduleAt('app/core/security/runner.ts');
      const { projectContainers }=await moduleAt('app/core/security/sandbox/project-containers.ts');
      const { resolveContainerEngineAsync }=await moduleAt('app/core/security/sandbox/container-engine.ts');
      const engine=await resolveContainerEngineAsync();assert.ok(engine,'Container engine required for the explicit Docker probe');
      try {
        setSourcePermission(root,{kind:'agent',id:'project-agent'},'credentials','deny');
        const code="const fs=require('node:fs');process.stdout.write(JSON.stringify({key:JSON.parse(fs.readFileSync('/pinory/global-agent/auth.json','utf8')).fixture.apiKey,controlReadable:fs.existsSync('/pinory/global-agent/pinory/control.sqlite')}));";
        const approved=await authorizeExecutionAsync({projectDir:root,source:'pi',capability:'command-execute',operation:'bash',command:'node -e '+JSON.stringify(code)});
        const result=await new ExecutionRunner(getSecurityRuntime(root).broker).run({executable:'node',arguments:['-e',code],cwd:root,authorization:approved,signal:AbortSignal.timeout(45000)});
        assert.equal(result.code,0,result.stderr);
        const value=JSON.parse(result.stdout);assert.equal(value.key,'DUMMY-KEY-NOT-A-REAL-SECRET');
        realContainer={executed:true,backend:result.backend,dummyCredentialRead:true,controlReadable:value.controlReadable,credentialPermission:'deny'};
      } finally {await projectContainers.removeProject(root,engine);await projectContainers.close();}
    }
    record('agent-global-config-not-masked','confirmed-policy-exposure',{access:globalMount.access,authHidden,controlHidden,realContainer,note:'Only a temporary global auth.json containing a dummy key was used. No real secret or user control database was read.'});
  }
  {
    const root=project('skill-chain'),base={kind:'runtime',id:'pinory-runtime'};
    const policy=createDefaultSecurityPolicy();policy.sourcePermissions={'runtime:pinory-runtime':{network:'deny'}};
    const direct=evaluateCapabilityRequest(request(root,[base]),{policy}).effect;
    const withSkill=evaluateCapabilityRequest(request(root,[base,{kind:'skill',id:'fixture-skill'}]),{policy}).effect;
    assert.equal(direct,'deny');assert.equal(withSkill,'ask');
    record('skill-chain-changes-permission-owner','confirmed-policy-inconsistency',{direct,withSkill,note:'Policy-level comparison; ordinary Skill execution does not always append a Skill principal.'});
  }
  {
    const root=project('once-binding'),source={kind:'plugin',id:'once-fixture'};
    const first=request(root,[source]),second=request(root,[{kind:'plugin',id:'other-fixture'}]);
    const broker=new CapabilityBroker();broker.addGrant(createApprovalGrant(first,'once'));
    const other=broker.authorize(second).effect,firstUse=broker.authorize(first).effect,replay=broker.authorize(first).effect;
    assert.deepEqual([other,firstUse,replay],['ask','allow','ask']);
    record('once-grant-owner-and-replay','verified-protection',{other,firstUse,replay});
  }
  writeFileSync(join(evidence,'probe-results.json'),JSON.stringify({at:new Date().toISOString(),scope:'Approval review; dummy identities, files and credentials only',rows},null,2)+'\n');
  console.log(JSON.stringify({count:rows.length,rows},null,2));
} finally {
  for(const root of projects)clearSecurityRuntime(root);
  await flushSecurityAuditLogs();closeControlPlane();
  const rest=relative(evidence,fixture);
  if(!rest||rest==='..'||rest.startsWith('../')||rest.startsWith('..\\')||isAbsolute(rest))throw new Error('Unsafe fixture cleanup target');
  rmSync(fixture,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
