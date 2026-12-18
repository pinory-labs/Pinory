// Run inside a network-disabled test runner with a read-only SDK, runtime and app.
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { strict as assert } from "node:assert";
import { prepareExtensionEnvironment, executeProcess } from "/pinory/sdk/runtime-manager.mjs";
import { resolveRuntimeLayout } from "/pinory/sdk/runtime-environment.mjs";

const packageRoot = "/package";
const manifest = JSON.parse(await readFile(join(packageRoot, "app.json"),"utf8"));
const service = Object.values(manifest.serverApis).find(api => api.process?.environment?.dependencies);
assert.ok(service, "Expected a process with locked dependencies");
const {command, environment} = service.process;
const dependencyRoot = "/pinory/dependencies/" + "1".repeat(32);
const layout = resolveRuntimeLayout("/pinory",{PINORY_HOME:"/tmp/project"});
const options = {command, environment, packageRoot, dependencyRoot, layout, isolated:true,
  offline:true, policy:null, env:{...process.env, HOME:"/tmp", PINORY_PACKAGE_DIR:packageRoot,
    PINORY_DATA_DIRS:JSON.stringify({default:"/tmp/project/data"}),PYTHONDONTWRITEBYTECODE:"1"}};
const started = performance.now();
const first = await prepareExtensionEnvironment({...options,allowDependencyInstall:true});
const cold = performance.now() - started;
const warm = await prepareExtensionEnvironment({...options,allowDependencyMutation:false});
assert.equal(first.executable,warm.executable);
assert.ok(!(await readdir(join(dependencyRoot,`linux-${process.arch}`,command))).includes(".install"));
console.log({coldMs:Math.round(cold),warmMs:Math.round(performance.now()-started-cold),executable:warm.executable});
if (process.argv.length>2) {
  const result = await executeProcess(warm.executable,process.argv.slice(2),{cwd:packageRoot,env:warm.env,timeoutMs:60000});
  assert.equal(result.code,0,result.stderr);
  console.log(result.stdout.slice(-500));
}
