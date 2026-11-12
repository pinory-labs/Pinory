import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

for (const target of ["native", "linux-container"]) test(`idle browser closes and preserves login cookies (${target})`, {
  skip: process.env.PINORY_BROWSER_E2E !== "1" || target === "linux-container" && !process.env.PINORY_TEST_SUPERVISOR_IMAGE,
  timeout: 90000
}, async () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-idle-"));
  const project = join(root, "project"), fixture = join(root, "browser-idle-process.mjs");
  const source = resolve("resources/apps/pinory-browser"), runtime = resolve("runtime");
  mkdirSync(project); copyFileSync(new URL("../fixtures/browser-idle-process.mjs", import.meta.url), fixture);
  try {
    let output;
    if (target === "native") {
      output = await new Promise((resolveOutput, reject) => {
        const child = spawn(process.execPath, [fixture], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, PINORY_PROJECT_DIR: project, PINORY_AGENT_DIR: join(root, "agent"),
            PINORY_RUNTIME_DIR: runtime, PINORY_BROWSER_TEST_SOURCE: source, PINORY_REQUIRE_RUNNER: "0" } });
        let text = ""; child.stdout.on("data", data => { text += data; }); child.stderr.on("data", data => { text += data; });
        child.once("error", reject); child.once("close", code => code === 0 ? resolveOutput(text) : reject(new Error(text)));
      });
    } else {
      const { resolveContainerEngine } = await import("../../app/core/security/sandbox/container-engine.ts");
      const { runContainerCommand } = await import("../../app/core/security/sandbox/container-command.ts");
      const { resolveRuntimeInstallation } = await import("../../resources/extension-runtime/runtime-environment.mjs");
      const node = resolveRuntimeInstallation(runtime, "node", "linux", process.arch);
      assert.ok(node);
      const engine = resolveContainerEngine(), name = `pinory-idle-test-${randomUUID().slice(0, 12)}`;
      try {
        const result = await runContainerCommand(engine, ["run", "--rm", "--init", "--name", name, "--network", "none", "--shm-size", "256m",
          "--mount", `type=bind,source=${root},target=/fixture`,
          "--mount", `type=bind,source=${source},target=/resources/apps/pinory-browser,readonly`,
          "--mount", `type=bind,source=${resolve("resources/extension-runtime")},target=/resources/extension-runtime,readonly`,
          "--mount", `type=bind,source=${runtime},target=/runtime,readonly`,
          "--env", "PINORY_PROJECT_DIR=/fixture/project", "--env", "PINORY_AGENT_DIR=/fixture/agent",
          "--env", "PINORY_RUNTIME_DIR=/runtime", "--env", "PINORY_BROWSER_TEST_SOURCE=/resources/apps/pinory-browser",
          "--env", "PINORY_RUNNER_MANAGED=1",
          process.env.PINORY_TEST_SUPERVISOR_IMAGE, `/runtime/node/${node.version}/linux-${process.arch}/bin/node`, "/fixture/browser-idle-process.mjs"], 80000);
        assert.equal(result.code, 0, result.stderr + result.stdout); output = result.stdout;
      } finally { await runContainerCommand(engine, ["rm", "-f", name], 10000); }
    }
    assert.match(output, /"cookiePreserved":true/); console.log(output.trim());
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
