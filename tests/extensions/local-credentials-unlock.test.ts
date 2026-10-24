import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("native credential tools wait for the generic Provider dialog and unlock only the required data layer", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-native-unlock-"));
  const project = join(root, "project");
  mkdirSync(join(project, ".pi"), { recursive: true });
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "pi-secrets-local": { enabled: true } } } }));
  try {
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import assert from 'node:assert/strict';
      import { SecretProviderRegistry } from ${JSON.stringify(new URL("../../app/core/secret-provider-registry.ts", import.meta.url).href)};
      import { SecretUnlockRequests, configureSecretUnlocks } from ${JSON.stringify(new URL("../../app/core/secret-unlock.ts", import.meta.url).href)};
      import { installExtensionHostApi } from ${JSON.stringify(new URL("../../app/core/extension-host-api.ts", import.meta.url).href)};
      import { addProject } from ${JSON.stringify(new URL("../../app/core/project-store.ts", import.meta.url).href)};
      import { DefaultResourceLoader } from ${JSON.stringify(import.meta.resolve("@earendil-works/pi-coding-agent"))};
      const invalidations=[];
      const registry = new SecretProviderRegistry(provider=>invalidations.push(provider));
      const unlocks = new SecretUnlockRequests(registry);
      configureSecretUnlocks(unlocks);
      installExtensionHostApi();
      const projectPath = ${JSON.stringify(project)};
      const project = addProject(projectPath, 'Fixture');
      const passwords = { project:'project fixture password', global:'global fixture password' };
      async function manage(method, payload={}) { return registry.manage(projectPath,'local',method,payload); }
      async function dialog() {
        const deadline = Date.now()+5000;
        while(Date.now()<deadline) {
          const request=unlocks.listPending(project.id)[0];
          if(request) return request;
          await new Promise(resolve=>setImmediate(resolve));
        }
        throw new Error('Missing Provider unlock dialog');
      }
      try {
        const refs={};
        for(const scope of ['project','global']) {
          assert.equal((await manage('create',{scope,password:passwords[scope]})).ok,true);
          const added=await manage('add',{scope,label:'same name',username:scope+'-account',secret:scope+'-private-value'});
          refs[scope]=added.entry.secretRef;
        }
        const globalOnly=await manage('add',{scope:'global',label:'global only',secret:'global-only-value'});
        for(const scope of ['project','global']) await manage('lock',{scope});
        assert.deepEqual(invalidations,['local','local']);
        const entry=${JSON.stringify(fileURLToPath(new URL("../../resources/extensions/pi-secrets-local/index.ts", import.meta.url)))};
        const loader=new DefaultResourceLoader({cwd:projectPath,agentDir:${JSON.stringify(join(root,"home",".pi"))},additionalExtensionPaths:[entry],builtinExtensions:[],noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});
        await loader.reload();
        assert.deepEqual(loader.getExtensions().errors,[]);
        const extension=loader.getExtensions().extensions.find(value=>value.path===entry);
        const get=extension.tools.get('local_credentials_get').definition;
        const find=extension.tools.get('local_credentials_find').definition;
        const waiting=get.execute('lookup',{label:'same name'},undefined,undefined,{cwd:projectPath});
        const projectDialog=await dialog();
        assert.equal(projectDialog.kind,'unlock');
        assert.equal(projectDialog.scope,'project');
        await assert.rejects(unlocks.confirm(project.id,projectDialog.id,passwords.global),/解锁失败/);
        assert.equal(unlocks.listPending(project.id)[0].id,projectDialog.id);
        await unlocks.confirm(project.id,projectDialog.id,passwords.project);
        assert.deepEqual(invalidations,['local','local']);
        const result=await waiting;
        assert.deepEqual(JSON.parse(result.content[0].text).entry,{label:'same name',secretRef:refs.project,scope:'project'});
        for(const value of ['project-private-value','project-account',passwords.project]) assert.equal(result.content[0].text.includes(value),false);
        assert.equal((await manage('status',{scope:'global'})).unlocked,false);
        const found=JSON.parse((await find.execute('find',{query:'same name'},undefined,undefined,{cwd:projectPath})).content[0].text);
        assert.deepEqual(found.entries,[{label:'same name',secretRef:refs.project,scope:'project'}]);
        assert.deepEqual(found.lockedScopes,['global']);
        assert.deepEqual(unlocks.listPending(project.id),[]);
        const globalWaiting=get.execute('fallback',{label:'global only'},undefined,undefined,{cwd:projectPath});
        const globalDialog=await dialog();
        assert.equal(globalDialog.scope,'global');
        await unlocks.confirm(project.id,globalDialog.id,passwords.global);
        assert.deepEqual(JSON.parse((await globalWaiting).content[0].text).entry,{label:'global only',secretRef:globalOnly.entry.secretRef,scope:'global'});
        assert.deepEqual(unlocks.listPending(project.id),[]);
        await manage('lock',{scope:'project'});
        const controller=new AbortController();
        const cancelled=get.execute('cancel',{label:'same name'},controller.signal,undefined,{cwd:projectPath});
        const rejected=assert.rejects(cancelled,/解锁已取消/);
        await dialog();
        controller.abort();
        await rejected;
        assert.deepEqual(unlocks.listPending(project.id),[]);
      } finally { unlocks.cancelProvider(); await registry.invalidate(); }
    `], { encoding: "utf8", cwd: project, timeout: 30_000, env: { ...process.env, PINORY_HOME: join(root, "home"), PINORY_RUNTIME_HOME: join(root, "runtime"), PINORY_CACHE_DIR: join(root, "cache") } });
    assert.equal(child.status, 0, JSON.stringify({ error: child.error?.message, signal: child.signal, stdout: child.stdout, stderr: child.stderr }));
  } finally { rmSync(root, { recursive: true, force: true }); }
});
