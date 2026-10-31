import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("cached providers preserve declared global data under project restrictions and strict isolation", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-secret-data-"));
  const project = join(root, "project"); mkdirSync(project);
  mkdirSync(join(root, "userdata"));
  mkdirSync(join(project, ".pi"));
  writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ plugins: { entries: { "pi-secrets-local": { enabled: true } } } }));
  try {
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import assert from 'node:assert/strict';
      import { SecretProviderRegistry } from ${JSON.stringify(new URL("../../app/core/secret-provider-registry.ts", import.meta.url).href)};
      import { writeProjectRuntimeSettings } from ${JSON.stringify(new URL("../../app/core/project-settings.ts", import.meta.url).href)};
      import { installExtensionHostApi } from ${JSON.stringify(new URL("../../app/core/extension-host-api.ts", import.meta.url).href)};
      import { DefaultResourceLoader } from ${JSON.stringify(import.meta.resolve("@earendil-works/pi-coding-agent"))};
      const registry = new SecretProviderRegistry();
      const project = ${JSON.stringify(project)};
      installExtensionHostApi();
      try {
        assert.equal((await registry.manage(project, 'local', 'create', {scope:'global',password:'correct horse battery staple'})).ok,true);
        const added = await registry.manage(project, 'local', 'add', {scope:'global',label:'global credential',secret:'global-private-value'});
        const ref = added.entry.secretRef;
        assert.equal(await registry.resolve(project,ref),'global-private-value');
        const entry = ${JSON.stringify(fileURLToPath(new URL("../../resources/extensions/pi-secrets-local/index.ts", import.meta.url)))};
        const loader = new DefaultResourceLoader({cwd:project,agentDir:${JSON.stringify(join(root,"userdata",".pi"))},
          additionalExtensionPaths:[entry],builtinExtensions:[],noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true});
        await loader.reload();
        const loaded = loader.getExtensions();
        assert.deepEqual(loaded.errors,[]);
         const extension = loaded.extensions.find(extension=>extension.path===entry);
         const tool = extension.tools.get('local_credentials_find').definition;
         const namedTool = extension.tools.get('local_credentials_get').definition;
         const named = await namedTool.execute('named',{label:'global credential'},undefined,undefined,{cwd:project});
         assert.deepEqual(JSON.parse(named.content[0].text).entry,{label:'global credential',secretRef:ref,scope:'global'});
         assert.equal(named.content[0].text.includes('global-private-value'),false);
         const discovered = await tool.execute('lookup',{query:'global credential'},undefined,undefined,{cwd:project});
        assert.deepEqual(JSON.parse(discovered.content[0].text).entries,[{label:'global credential',secretRef:ref,scope:'global'}]);
        assert.equal(discovered.content[0].text.includes('global-private-value'),false);
        writeProjectRuntimeSettings(project, {executionMode: 'project-isolated'});
        for (const executionMode of ['host-unrestricted','project-isolated']) {
          writeProjectRuntimeSettings(project, {executionMode});
          assert.deepEqual(JSON.parse((await tool.execute('isolated',{query:'global credential'},undefined,undefined,{cwd:project})).content[0].text).entries,[{label:'global credential',secretRef:ref,scope:'global'}]);
          assert.deepEqual((await registry.manage(project,'local','status',{})).layers.map(value=>value.scope),['project','global']);
          assert.deepEqual((await registry.manage(project,'local','find',{scope:'global'})).entries[0].secretRef,ref);
          assert.equal(await registry.resolve(project,ref),'global-private-value');
        }
        assert.equal((await registry.manage(project,'local','create',{password:'project vault password'})).ok,true);
        const local = await registry.manage(project,'local','add',{label:'project credential',secret:'project-private-value'});
        assert.equal(await registry.resolve(project,local.entry.secretRef),'project-private-value');
      } finally {await registry.invalidate();}
    `], { encoding: "utf8", cwd: project, env: { ...process.env, PINORY_HOME: join(root, "userdata"), PINORY_RUNTIME_HOME: join(root, "runtime"), PINORY_CACHE_DIR: join(root, "cache") } });
    assert.equal(child.status, 0, child.stderr);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
