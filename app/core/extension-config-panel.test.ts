import { flushSecurityAuditLogs } from "./security/audit.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareExtensionConfigPanelInput, runExtensionConfigPanelProcess } from "./extension-config-panel.ts";
import { ExecutionPathMapper } from "../../resources/extension-runtime/execution-paths.mjs";
import { writeProjectRuntimeSettings } from "./project-settings.ts";
import { extensionDataPath } from "../../resources/extension-runtime/extension-data.ts";
import { clearSecurityRuntime, getSecurityRuntime } from "./security/runtime.ts";
import { agentDir, resourcesDir } from "./paths.ts";
import { spawnSync } from "node:child_process";
import { ExecutionRunner, type CommandExecutionRequest } from "./security/runner.ts";
import { createSupervisorPolicy } from "./security/sandbox/supervisor-policy.ts";
import { packageMountTarget } from "./security/sandbox/mount-identity.ts";
import { decideExtensionPermission, setSourcePermission } from "./security/permission-settings.ts";

test("panel network access: ignore once, remember approval, revoke; local status never asks for egress", async t => {
  const root=mkdtempSync(join(tmpdir(),"pinory-panel-consent-")), owner={kind:"plugin" as const,id:"fixture"};
  const dir=join(root,".pi","extensions",owner.id), entered:Array<string|undefined>=[];
  mkdirSync(dir,{recursive:true});writeFileSync(join(dir,"plugin.json"),JSON.stringify({id:owner.id,name:"Fixture"}));
  const invoke=(method:string)=>runExtensionConfigPanelProcess({projectDir:root,entryPath:join(dir,"rpc.ts"),packageDir:dir,kind:owner.kind,id:owner.id,
    installationScope:"project",panel:{entry:"index.html",networkMethods:["connect"]},input:{method}});
  t.mock.method(ExecutionRunner.prototype,"run",async (r:CommandExecutionRequest)=>{
    entered.push(r.authorization!.result.snapshot.effectiveConstraints.network);
    return {code:0,stdout:"{}",stderr:""};
  });
  try {
    writeProjectRuntimeSettings(root,{executionMode:"project-isolated",approvalMode:"smart"});
    setSourcePermission(root,owner,"execution","allow");
    setSourcePermission(root,owner,"network","ask");
    const queue=getSecurityRuntime(root).approvals;
    const first=invoke("connect"); const pending=queue.list()[0]!;
    assert.equal(pending.request.capability,"net.connect"); assert.deepEqual(entered,[]);
    queue.deny(pending.id); await assert.rejects(first);assert.deepEqual(entered,[]);
    const second=invoke("connect");decideExtensionPermission(root,queue.list()[0]!.id,true);await second;
    await invoke("connect"); await invoke("status");
    assert.equal(queue.list().length,0);assert.deepEqual(entered,["allow","allow","deny"]);
    setSourcePermission(root,owner,"network","deny"); await assert.rejects(invoke("connect")); assert.equal(entered.length,3);
  } finally { clearSecurityRuntime(root);await flushSecurityAuditLogs();rmSync(root,{recursive:true,force:true}); }
});

test("isolated panel maps package and project paths without mapping Core settings", () => {
  const root = join(tmpdir(), "pinory-panel-mapped-project");
  const packageDir = join(tmpdir(), "pinory-panel-mapped-package");
  const mapper = new ExecutionPathMapper("mapped", [
    { source: root, target: "/workspace" }, { source: packageDir, target: "/pinory/packages/fixture" }
  ]);
  const dataDir = "/workspace/.pi/data/plugin.fixture";
  const input = prepareExtensionConfigPanelInput(
    { method: "status", scope: "project", config: { enabled: true }, agentDir: "F:\\Pinory\\userdata\\.pi", hostPath: "F:\\private", pluginDir: packageDir },
    root, { project: dataDir, default: dataDir }, mapper
  );
  assert.equal(input.projectDir, "/workspace");
  assert.equal(input.pluginDir, "/pinory/packages/fixture");
  assert.equal(input.dataDir, dataDir);
  assert.deepEqual(input.config, { enabled: true });
  assert.equal(Object.hasOwn(input, "agentDir"), false);
  assert.equal(Object.hasOwn(input, "hostPath"), false);
});

test("isolated App and plugin panels authorize their own package mount before execution", async t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-config-package-"));
  let packageDir = "";
  let executions = 0;
  t.mock.method(ExecutionRunner.prototype, "run", async (request: CommandExecutionRequest) => {
    const authorization = request.authorization!;
    const constraints = authorization.result.snapshot.effectiveConstraints;
    assert.equal(constraints.extensionStorage?.packagePath, packageDir);
    assert.equal(constraints.extensionStorage?.id, "fixture");
    const target = packageMountTarget(packageDir);
    assert.equal(request.arguments?.[1], `${target}/panel/rpc.ts`);
    const policy = createSupervisorPolicy({ executable: request.executable, arguments: request.arguments, cwd: "/workspace",
      projectDir: root, projectTarget: "/workspace", env: request.env ?? {}, constraints, requestId: "config-panel-test",
      principal: authorization.request.principal, readOnlyMounts: request.readOnlyMounts, writableMounts: request.writableMounts });
    assert.ok(policy.mounts.some(mount => mount.target === target && mount.access === "read"),
      "the executable path must also be visible in the Supervisor task");
    executions++;
    return { requestId: "config-panel-test", code: 0, signal: null, stdout: "{}", stderr: "",
      timedOut: false, truncated: false, backend: "container", durationMs: 0 };
  });
  try {
    writeProjectRuntimeSettings(root, { executionMode: "project-isolated", approvalMode: "off" });
    for (const kind of ["app", "plugin"] as const) {
      packageDir = join(root, ".pi", kind === "app" ? "apps" : "extensions", "fixture");
      const panelDir = join(packageDir, "panel");
      mkdirSync(panelDir, { recursive: true });
      writeFileSync(join(packageDir, `${kind}.json`), JSON.stringify({ id: "fixture", name: "Fixture" }));
      writeFileSync(join(panelDir, "rpc.ts"), "console.log('{}')");
      assert.equal(await runExtensionConfigPanelProcess({ projectDir: root, entryPath: join(panelDir, "rpc.ts"),
        packageDir, kind, id: "fixture", installationScope: "project",
        panel: { entry: "panel/index.html", rpcEntry: "panel/rpc.ts" }, input: {} }), "{}");
    }
    assert.equal(executions, 2);
  } finally { clearSecurityRuntime(root); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("App and plugin configuration RPC share project cwd, private data and execution boundaries", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-config-rpc-"));
  try {
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "off" });
    const source = join(root, "config.mjs");
    writeFileSync(source, "let input='';for await(const chunk of process.stdin)input+=chunk;const context=JSON.parse(input);console.log(JSON.stringify({cwd:process.cwd(),dataDir:context.dataDir,data:context.data,method:context.method,config:context.config,hasAgentDir:Object.hasOwn(context,'agentDir'),id:process.env.PINORY_EXTENSION_ID,kind:process.env.PINORY_EXTENSION_KIND,dataDirs:JSON.parse(process.env.PINORY_DATA_DIRS)}));");
    for (const kind of ["app", "plugin"] as const) {
      const dataDir = extensionDataPath(root, "fixture", kind);
      const result = JSON.parse(await runExtensionConfigPanelProcess({ projectDir: root, entryPath: source,
        kind, id: "fixture", installationScope: "project", panel: { entry: "index.html", rpcEntry: "config.mjs" },
        input: { method: "settings", config: { enabled: true }, agentDir: "untrusted", dataDir: "untrusted", data: { global: "untrusted" } } }));
      const data = { project: dataDir, default: dataDir, globalDefaults: extensionDataPath(join(agentDir, ".."), "fixture", kind), systemDefaults: extensionDataPath(resourcesDir, "fixture", kind) };
      assert.deepEqual(result, { cwd: root, dataDir, data, method: "settings", config: { enabled: true }, hasAgentDir: false, id: "fixture", kind, dataDirs: data });
    }
    const isolated = join(root, "isolated"); mkdirSync(isolated);
    writeProjectRuntimeSettings(isolated, { approvalMode: "off", executionMode: "project-isolated" });
    await assert.rejects(runExtensionConfigPanelProcess({ projectDir: isolated, entryPath: source,
      kind: "app", id: "outside", installationScope: "project", dataScopes: ["global"], panel: { entry: "index.html", rpcEntry: "config.mjs" }, input: {} }));
    assert.equal(existsSync(extensionDataPath(isolated, "outside", "app")), false);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("configuration RPC authorizes the managed process and keeps App and plugin identities separate", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-config-identity-"));
  try {
    writeProjectRuntimeSettings(root, { executionMode: "host-unrestricted", approvalMode: "manual" });
    const source = join(root, "config.mjs");
    writeFileSync(source, "console.log('{}');");
    const runtime = getSecurityRuntime(root);
    for (const kind of ["app", "plugin"] as const) {
      const pending = runExtensionConfigPanelProcess({ projectDir: root, entryPath: source, kind, id: "fixture",
        panel: { entry: "index.html", rpcEntry: "config.mjs" }, input: {} });
      const approval = runtime.approvals.list()[0];
      assert.ok(approval);
      assert.equal(approval.request.capability, "process.exec");
      assert.equal(approval.request.resource?.kind, "command");
      assert.equal(approval.request.source, kind);
      assert.equal(approval.request.principal.chain.at(-1)?.kind, kind);
      runtime.approvals.approve(approval.id);
      await pending;
    }
  } finally { clearSecurityRuntime(root); await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});

test("global-only configuration panels use project cwd and their assigned global data", async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-config-global-"));
  try {
    const source = join(root, "config.mjs");
    writeFileSync(source, "let input='';for await(const chunk of process.stdin)input+=chunk;const context=JSON.parse(input);console.log(JSON.stringify({cwd:process.cwd(),data:context.data,env:JSON.parse(process.env.PINORY_DATA_DIRS).global}));");
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import assert from 'node:assert/strict';
      import {join} from 'node:path';
      import {mkdirSync} from 'node:fs';
      import {resourcesDir} from ${JSON.stringify(new URL('./paths.ts', import.meta.url).href)};
      import {runExtensionConfigPanelProcess} from ${JSON.stringify(new URL("./extension-config-panel.ts", import.meta.url).href)};
      import {writeProjectRuntimeSettings} from ${JSON.stringify(new URL("./project-settings.ts", import.meta.url).href)};
      const root = ${JSON.stringify(root)};
      mkdirSync(process.env.PINORY_HOME, {recursive:true});
      writeProjectRuntimeSettings(root, {approvalMode:'off',executionMode: 'host-unrestricted'});
      for (const kind of ['app','plugin']) {
        const result = JSON.parse(await runExtensionConfigPanelProcess({projectDir:root,entryPath:${JSON.stringify(source)},kind,id:'fixture',
          installationScope:'global',dataScopes:['global'],panel:{entry:'index.html',rpcEntry:'config.mjs'},input:{}}));
        const directory = join(process.env.PINORY_HOME,'.pi','data',kind+'.fixture');
        assert.deepEqual(result,{cwd:root,data:{global:directory,default:directory,systemDefaults:join(resourcesDir,".pi/data",kind+".fixture")},env:directory});
      }
    `], { encoding: "utf8", timeout: 30_000, env: { ...process.env, PINORY_HOME: join(root, "userdata"),
      PINORY_RUNTIME_HOME: join(root, "runtime-home"), PINORY_CACHE_DIR: join(root, "cache") } });
    assert.equal(child.status, 0, child.stderr);
  } finally { await flushSecurityAuditLogs(); rmSync(root, { recursive: true, force: true }); }
});
