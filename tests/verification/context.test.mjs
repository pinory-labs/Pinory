import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { isolatedEnvironment, verificationTemp } from "./context.mjs";

for (const exitCode of [0, 1]) {
  test(`verification reports are removed on exit, including failed checks (exit ${exitCode})`, t => {
    const root = mkdtempSync(join(verificationTemp(), "verification-cleanup-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const env = isolatedEnvironment(root);
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", `
      import { writeFileSync } from 'node:fs';
      import { verificationReport } from ${JSON.stringify(new URL("./context.mjs", import.meta.url).href)};
      const path = verificationReport('result.json');
      writeFileSync(path, 'temporary diagnostic');
      console.log(path);
      if (${exitCode}) throw new Error('simulated failed check');
    `], { env, encoding: "utf8", windowsHide: true, timeout: 15000 });
    assert.equal(result.status, exitCode, result.stderr);
    const path = result.stdout.trim();
    assert.ok(path.startsWith(join(env.PINORY_RUNTIME_HOME, "Temp", "pinory-verification-")), path);
    assert.equal(existsSync(path), false);
    assert.deepEqual(readdirSync(join(env.PINORY_RUNTIME_HOME, "Temp")), []);
    assert.equal(existsSync(join(env.PINORY_HOME, "reports")), false);
  });
}
