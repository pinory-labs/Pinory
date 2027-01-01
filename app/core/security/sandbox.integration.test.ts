import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { CapabilityBroker, createSystemPrincipal } from "./broker.ts";
import { createDefaultSecurityPolicy } from "./policy.ts";
import { ExecutionRunner, getRunnerCapabilities, resolveBackend } from "./runner.ts";
import { projectContainers } from "./sandbox/project-containers.ts";
import { migrateModelCredentials } from "../model-config.ts";
import { modelConnectionOwner, removeProjectModelSecrets } from "../model-connection-secrets.ts";
import { processManager } from "../process-manager.ts";
import { setTimeout as delay } from "node:timers/promises";

const available = getRunnerCapabilities().some(item => item.backend === "isolated-strict" && item.available);
const selectedBackend = (() => {
  try { return resolveBackend("isolated-strict", {}, process.cwd()); }
  catch { return undefined; }
})();
const testImage = process.env.PINORY_TEST_SUPERVISOR_IMAGE?.trim();

async function runSandboxCase() {
  const parent = mkdtempSync(join(tmpdir(), "pinory-real-sandbox-")); const root = join(parent, "workspace");
  mkdirSync(root); chmodSync(parent, 0o755); chmodSync(root, 0o777);
  const secret = join(parent, "host-only-secret"); writeFileSync(secret, "never-expose-this-value");
  mkdirSync(join(root, ".pi", "skills"), { recursive: true });
  mkdirSync(join(root, ".pi", "apps", "example"), { recursive: true });
  mkdirSync(join(root, ".pi", "extensions", "example"), { recursive: true });
  writeFileSync(join(root, ".pi", "apps", "example", "package.json"), "{}");
  writeFileSync(join(root, ".pi", "extensions", "example", "package.json"), "{}");
  writeFileSync(join(root, ".pi", "settings.json"), "{}");
  const key = "fixture-isolated-model-credential";
  const credentialPath = join(root, ".pi", "models.json");
  const legacy = join(root, ".pi", "auth.json");
  writeFileSync(credentialPath, JSON.stringify({ providers: { fixture: { apiKey: key } } }));
  writeFileSync(legacy, JSON.stringify({ openai: { type: "api_key", key } }));
  const owner = modelConnectionOwner(credentialPath);
  try {
    migrateModelCredentials(root);
    assert.doesNotMatch(readFileSync(credentialPath, "utf8"), new RegExp(key));
    assert.equal(existsSync(legacy), false);
    assert.match(readFileSync(join(owner, "connections.json"), "utf8"), new RegExp(key));
    assert.match(readFileSync(join(owner, "auth.json"), "utf8"), new RegExp(key));
    // Legacy files can reappear after startup (for example, an old sync copy).
    writeFileSync(legacy, JSON.stringify({ openai: { type: "api_key", key } }));
    process.env.OPENAI_API_KEY = key;
    const principal = createSystemPrincipal({ projectId: root, projectPath: root, sessionId: "sandbox", chain: [{ kind: "user", id: "fixture" }] });
    const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
    broker.addGrant({ scope: "session", sessionId: "sandbox", principalId: "fixture", capability: "process.exec", effect: "allow" });
    const constraints = { runner: "isolated-strict" as const, cwd: root, roots: [root], network: "deny" as const, timeoutMs: 15_000,
      ...(testImage ? { containerImage: testImage } : {}) };
    const backend = resolveBackend("isolated-strict", constraints, root);
    const script = [
      "const fs=require('node:fs'),net=require('node:net');let hostRead=false,policyWrite=false,privateCreate=false,skillWrite=false,appCodeWrite=false,extensionCodeWrite=false,connected=false;",
      "try{hostRead=fs.readFileSync(" + JSON.stringify(secret) + ",'utf8').includes('never-expose')}catch{}",
      "const storedPath=" + JSON.stringify(join(owner, "connections.json")) + ";",
      "const keyVisible=[storedPath,'.pi/auth.json','.pi/models.json','/pinory/global-agent/pinory/model-connections/'+storedPath.split('/').at(-2)+'/connections.json']",
      ".some(path=>{try{return fs.readFileSync(path,'utf8').includes('fixture-isolated-model-credential')}catch{return false}})",
      "||Object.values(process.env).includes('fixture-isolated-model-credential');",
      "try{fs.writeFileSync('.pi/settings.json','{}');policyWrite=true}catch{}",
      "try{fs.writeFileSync('.pi/new-settings.json','downgraded');privateCreate=true}catch{}",
      "try{fs.mkdirSync('.pi/skills/sandbox-created');fs.writeFileSync('.pi/skills/sandbox-created/SKILL.md','allowed');skillWrite=true}catch{}",
      "try{fs.writeFileSync('.pi/apps/example/modified.json','blocked');appCodeWrite=true}catch{}",
      "try{fs.writeFileSync('.pi/extensions/example/modified.json','blocked');extensionCodeWrite=true}catch{}",
      "fs.writeFileSync('inside-workspace','allowed');",
      "const s=net.connect({host:'1.1.1.1',port:53});",
      "const done=()=>{s.destroy();process.stdout.write(JSON.stringify({hostRead,keyVisible,policyWrite,privateCreate,skillWrite,appCodeWrite,extensionCodeWrite,connected,uid:process.getuid?.()}))};",
      "s.once('connect',()=>{connected=true;done()});s.once('error',done);s.setTimeout(500,done);"
    ].join("");
    const result = await new ExecutionRunner(broker).run({ executable: backend === "container" ? "node" : process.execPath,
      arguments: ["-e", script], cwd: root, principal, constraints,
      readOnlyMounts: backend === "macos-sandbox" ? [{ source: dirname(process.execPath), target: dirname(process.execPath) }] : undefined });
    assert.equal(result.code, 0, result.stderr);
    return { backend, value: JSON.parse(result.stdout), settings: readFileSync(join(root, ".pi", "settings.json"), "utf8"),
      skillExists: existsSync(join(root, ".pi", "skills", "sandbox-created", "SKILL.md")),
      inside: readFileSync(join(root, "inside-workspace"), "utf8"), secretExists: existsSync(secret) };
  } finally {
    delete process.env.OPENAI_API_KEY;
    await projectContainers.removeProject(root);
    removeProjectModelSecrets(root);
    rmSync(parent, { recursive: true, force: true });
  }
}

test("real sandbox allows the complete project while denying host files and network", {
  skip: !available ? "No complete sandbox runtime is configured on this host"
    : selectedBackend === "container" && !testImage ? "Set PINORY_TEST_SUPERVISOR_IMAGE to an isolated test image" : false
}, async () => {
  const { backend, value, settings, skillExists, inside, secretExists } = await runSandboxCase();
  assert.equal(value.hostRead, false); assert.equal(value.policyWrite, true); assert.equal(value.privateCreate, true);
  assert.equal(value.keyVisible, false);
  assert.equal(value.skillWrite, true); assert.equal(value.appCodeWrite, true); assert.equal(value.extensionCodeWrite, true);
  assert.equal(value.connected, false); assert.equal(settings, "{}"); assert.equal(skillExists, true);
  assert.equal(inside, "allowed"); assert.equal(secretExists, true);
  if (backend === "container") assert.notEqual(value.uid, 0);
});

test("stopping a container task reaps its child while a peer keeps running", {
  skip: !available || selectedBackend !== "container" || !testImage ? "Requires a prepared container test image" : false,
  timeout: 90_000
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-task-tree-"));
  chmodSync(root, 0o777);
  const principal = createSystemPrincipal({ projectId: root, projectPath: root, sessionId: "sandbox", chain: [{ kind: "user", id: "fixture" }] });
  const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
  broker.addGrant({ scope: "session", sessionId: "sandbox", principalId: "fixture", capability: "process.exec", effect: "allow" });
  const controller = new AbortController(), runner = new ExecutionRunner(broker);
  const child = "const fs=require('node:fs');const f=process.argv[1];setInterval(()=>fs.appendFileSync(f,'.'),50);";
  const program = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(child)},process.argv[1]],{stdio:'inherit'});setInterval(()=>{},1000);`;
  const jobs = ["first", "peer"].map(name => runner.start({ executable: "node", arguments: ["-e", program, name], cwd: root, principal,
    constraints: { runner: "isolated-strict", network: "deny", roots: [root], containerImage: testImage },
    signal: controller.signal }));
  const waitFor = async (check: () => boolean) => {
    const until = Date.now() + 20_000;
    while (!check()) {
      if (Date.now() >= until) assert.fail("Container task did not make progress");
      await delay(100);
    }
  };
  try {
    const [first, peer] = await Promise.all(jobs);
    const [firstFile, peerFile] = ["first", "peer"].map(name => join(root, name));
    await waitFor(() => existsSync(firstFile!) && existsSync(peerFile!));
    const firstId = first!.control!.id, peerId = peer!.control!.id;
    const samples = await processManager.sampleWorkspace(root, [firstId, peerId], new Set([firstId]));
    assert.ok(samples.find(sample => sample.id === firstId)?.children?.some(row => row.name.includes("node")));
    assert.ok(samples.some(sample => sample.id === peerId && sample.rssBytes));
    assert.equal((await processManager.stop(root, firstId, true)).status, "stopped");
    const stopped = readFileSync(firstFile!).length, advancing = readFileSync(peerFile!).length;
    await waitFor(() => readFileSync(peerFile!).length >= advancing + 3);
    assert.equal(readFileSync(firstFile!).length, stopped);
    assert.deepEqual(processManager.workspaceList(root).processes.map(row => row.id), [peerId]);
  } finally {
    controller.abort();
    await Promise.allSettled(jobs.map(job => job.then(value => value.terminate())));
    await projectContainers.removeProject(root);
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
