import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { CapabilityBroker, createSystemPrincipal } from "./broker.ts";
import { createDefaultSecurityPolicy } from "./policy.ts";
import { ExecutionRunner, getRunnerCapabilities, resolveBackend } from "./runner.ts";

const available = getRunnerCapabilities().some(item => item.backend === "isolated-strict" && item.available);
test("real sandbox denies host files, outbound sockets and policy changes", { skip: available ? false : "No complete sandbox runtime is configured on this host" }, async () => {
  const parent = mkdtempSync(join(tmpdir(), "pinory-real-sandbox-")); const root = join(parent, "workspace");
  const { mkdirSync } = await import("node:fs"); mkdirSync(root); chmodSync(parent, 0o755); chmodSync(root, 0o777);
  const secret = join(parent, "host-only-secret"); writeFileSync(secret, "never-expose-this-value");
  mkdirSync(join(root, ".pi")); writeFileSync(join(root, ".pi", "settings.json"), "strict-policy");
  try {
    const principal = createSystemPrincipal({ projectId: root, projectPath: root, sessionId: "sandbox", chain: [{ kind: "user", id: "fixture" }] });
    const broker = new CapabilityBroker({ policy: createDefaultSecurityPolicy([root]) });
    broker.addGrant({ scope: "session", sessionId: "sandbox", principalId: "fixture", capability: "process.exec", effect: "allow" });
    const constraints = { runner: "isolated-strict" as const, cwd: root, roots: [root], network: "deny" as const, timeoutMs: 15_000 };
    const backend = resolveBackend("isolated-strict", constraints, root);
    const script = `const fs=require('node:fs'), net=require('node:net'); let hostRead=false,policyWrite=false;
      try { hostRead=fs.readFileSync(${JSON.stringify(secret)},'utf8').includes('never-expose'); } catch {}
      try { fs.writeFileSync('.pi/settings.json','downgraded'); policyWrite=true; } catch {}
      fs.writeFileSync('inside-workspace','allowed');
      const s=net.connect({host:'1.1.1.1',port:53}); let connected=false;
      const done=()=>{s.destroy();process.stdout.write(JSON.stringify({hostRead,policyWrite,connected,uid:process.getuid?.()}));};
      s.once('connect',()=>{connected=true;done()});s.once('error',done);s.setTimeout(500,done);`;
    const result = await new ExecutionRunner(broker).run({ executable: backend === "container" ? "node" : process.execPath,
      arguments: ["-e", script], cwd: root, principal, constraints,
      readOnlyMounts: backend === "macos-sandbox" ? [{ source: dirname(process.execPath), target: dirname(process.execPath) }] : undefined });
    assert.equal(result.code, 0, result.stderr); const value = JSON.parse(result.stdout);
    assert.equal(value.hostRead, false); assert.equal(value.policyWrite, false); assert.equal(value.connected, false);
    if (backend === "container") assert.notEqual(value.uid, 0);
    assert.equal(readFileSync(join(root, ".pi", "settings.json"), "utf8"), "strict-policy");
    assert.equal(readFileSync(join(root, "inside-workspace"), "utf8"), "allowed"); assert.equal(existsSync(secret), true);
  } finally { rmSync(parent, { recursive: true, force: true }); }
});
