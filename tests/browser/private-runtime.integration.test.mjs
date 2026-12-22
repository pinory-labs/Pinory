import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveRuntimeInstallation, resolveRuntimeLayout } from "../../resources/extension-runtime/runtime-environment.mjs";

test("isolated browsers can discover private programs but cannot install or update through management tools", {
  timeout: 120000, skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE
    ? "Set PINORY_TEST_SUPERVISOR_IMAGE to verify private browser program mounts" : false
}, async () => {
  const installation = resolveRuntimeLayout(join(import.meta.dirname, "../.."));
  const node = resolveRuntimeInstallation(installation.runtime, "node", "linux", process.arch);
  assert.ok(node);
  const root = mkdtempSync(join(tmpdir(), "pinory-browser-private-"));
  const runtime = join(root, "runtime"), project = join(root, "project");
  const nodeTarget = join(runtime, "node", node.version, `linux-${process.arch}`);
  mkdirSync(join(nodeTarget, "bin"), { recursive: true }); mkdirSync(project);
  copyFileSync(node.executable, join(nodeTarget, "bin/node"));
  copyFileSync(join(node.directory, ".pinory-runtime.json"), join(nodeTarget, ".pinory-runtime.json"));
  const previousRuntime = process.env.PINORY_RUNTIME_DIR, previousImage = process.env.PINORY_CONTAINER_IMAGE;
  process.env.PINORY_RUNTIME_DIR = runtime;
  process.env.PINORY_CONTAINER_IMAGE = process.env.PINORY_TEST_SUPERVISOR_IMAGE;
  const { browserCall, stopBrowserServices } = await import("../../app/builtin-apps/browser/service.ts");
  const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
  const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
  const { dependencyStorage } = await import("../../app/core/security/sandbox/dependency-storage.ts");
  const { resolveContainerRuntime, resolveContainerUser } = await import("../../app/core/security/sandbox/docker.ts");
  const { runContainerCommand } = await import("../../app/core/security/sandbox/container-command.ts");
  const { flushSecurityAuditLogs } = await import("../../app/core/security/audit.ts");
  try {
    writeProjectRuntimeSettings(project, { executionMode: "project-isolated", approvalMode: "trusted" });
    const environment = await browserCall(project, "browser_environment");
    assert.equal(environment.isError, false);
    const container = projectContainers.status().find(entry => entry.project === project);
    assert.ok(container);
    const version = "150.0.7871.186";
    const storage = dependencyStorage(project, "container");
    const store = storage.extension("pinory-browser", "app");
    store.ensure(true);
    const target = "/workspace/.pi/dependencies/" + store.mount.target.split("/").at(-1);
    const seed = storage.images ? "/tmp/browser-private-fixture" : target;
    const privateDirectory = seed + "/runtimes/browsers/chromium/" + version + "/linux-" + process.arch;
    const script = `const fs=require('node:fs'),cp=require('node:child_process');const dir=${JSON.stringify(privateDirectory)};
      fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(dir+'/chrome','fixture',{mode:0o755});
      fs.writeFileSync(dir+'/.pinory-runtime.json',JSON.stringify({language:'chromium',version:${JSON.stringify(version)},platform:'linux',arch:${JSON.stringify(process.arch)},executable:'chrome'}));
      if(${storage.images})cp.execFileSync('mksquashfs',[${JSON.stringify(seed)},${JSON.stringify(target + '/linux.squashfs')},'-noappend','-quiet','-no-progress','-processors','1'])`;
    const seeded = await runContainerCommand(resolveContainerRuntime(), ["exec", "--user", resolveContainerUser({}, project), container.name,
      `/pinory/runtime/node/${node.version}/linux-${process.arch}/bin/node`, "-e", script], 15000);
    assert.equal(seeded.code, 0, seeded.stderr);
    await stopBrowserServices(project);
    const found = await browserCall(project, "browser_environment");
    assert.equal(found.isError, false);
    assert.equal(found.structuredContent.managedChromium.path, `${store.mount.target}/runtimes/browsers/chromium/${version}/linux-${process.arch}/chrome`);
    assert.equal(found.structuredContent.runtimeCapabilities.canInstall, false);
    for (const name of ["browser_install", "fingerprint_install"]) {
      await assert.rejects(browserCall(project, name, { confirm: true }), { code: "BROWSER_RUNTIME_READ_ONLY" });
    }
    assert.equal(existsSync(join(runtime, "browsers")), false);
    assert.equal(projectContainers.status().find(entry => entry.project === project)?.name, container.name);
  } finally {
    await stopBrowserServices(project);
    await projectContainers.removeProject(project);
    await flushSecurityAuditLogs();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (previousRuntime === undefined) delete process.env.PINORY_RUNTIME_DIR; else process.env.PINORY_RUNTIME_DIR = previousRuntime;
    if (previousImage === undefined) delete process.env.PINORY_CONTAINER_IMAGE; else process.env.PINORY_CONTAINER_IMAGE = previousImage;
  }
});
