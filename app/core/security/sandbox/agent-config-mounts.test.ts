import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { agentDir, resourcesDir } from "../../paths.ts";
import { projectRoot } from "../../paths.ts";
import { planAgentConfigMounts } from "./agent-config-mounts.ts";
import { assertProjectDirectory } from "./project-directory.ts";
import { DEFAULT_CONTAINER_SHARED_MEMORY_BYTES, isAllowedContainerMountTarget, prepareContainerCommand } from "./docker.ts";
import { buildMacSandboxProfile } from "./macos.ts";
import { sandboxRuntimeMounts } from "./runtime-mounts.ts";

test("strict sandbox keeps system resources read-only while unrestricted scope can write global config", () => {
  const projectScope = planAgentConfigMounts("container", { globalAccess: "read" });
  assert.ok(projectScope.readOnlyMounts.some(item => item.source === agentDir && item.target === "/pinory/global-agent"));
  assert.ok(projectScope.readOnlyMounts.some(item => item.source === resourcesDir && item.target === "/pinory/system"));
  assert.deepEqual(projectScope.writableMounts, []);

  const unrestricted = planAgentConfigMounts("container", { globalAccess: "write" });
  assert.ok(unrestricted.writableMounts.some(item => item.source === agentDir));
  assert.ok(!unrestricted.writableMounts.some(item => item.source === resourcesDir));
  assert.ok(unrestricted.readOnlyMounts.some(item => item.source === resourcesDir && item.target === "/pinory/system"));
  assert.ok(unrestricted.readOnlyMounts.some(item => item.target === "/pinory/system/apps"));
  assert.ok(unrestricted.readOnlyMounts.some(item => item.target === "/pinory/system/extensions"));
  if (existsSync(join(agentDir, "apps"))) assert.ok(unrestricted.readOnlyMounts.some(item => item.target === "/pinory/global-agent/apps"));
  if (existsSync(join(agentDir, "extensions"))) assert.ok(unrestricted.readOnlyMounts.some(item => item.target === "/pinory/global-agent/extensions"));

  const sourceTreeScope = planAgentConfigMounts("container", { globalAccess: "read" }, projectRoot);
  assert.ok(sourceTreeScope.readOnlyMounts.some(item => item.source === resourcesDir && item.target === "/workspace/resources"));
  assert.ok(sourceTreeScope.readOnlyMounts.every(item => isAllowedContainerMountTarget(item.target, item.source, projectRoot)));
  assert.equal(isAllowedContainerMountTarget("/workspace/other", join(projectRoot, "resources"), projectRoot), false);
  assert.equal(isAllowedContainerMountTarget("/workspace/userdata/.pi", join(projectRoot, "resources"), projectRoot), false);

  assert.deepEqual(planAgentConfigMounts("container", { globalAccess: "deny" }), {
    readOnlyMounts: [], writableMounts: []
  });
});

test("project .pi is validated without introducing an inner mount boundary", t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-project-directory-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, ".pi"));
  assert.doesNotThrow(() => assertProjectDirectory(project));
});

test("container overlay targets remain below sandbox directories", () => {
  for (const target of ["/workspace/resources", "/workspace/resources/models.json", "/workspace/.pi", "/workspace/.pi/userdata", "/pinory/system"]) {
    assert.equal(isAllowedContainerMountTarget(target), true, target);
  }
  for (const target of ["/workspace", "/workspace/../etc", "/workspace/./resources", "/workspace-other/resources", "/workspace/documents", "/etc", "/pinory/../etc"]) {
    assert.equal(isAllowedContainerMountTarget(target), false, target);
  }
});

test("project containers and macOS allow all project files without private overlays", t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-docker-policy-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, ".pi", "apps"), { recursive: true });
  mkdirSync(join(project, ".pi", "extensions"), { recursive: true });
  assertProjectDirectory(project);
  const mounts = { readOnlyMounts: [] as Array<{ source: string; target: string }>, writableMounts: [] as Array<{ source: string; target: string }> };
  const args = prepareContainerCommand({
    executable: "node", arguments: ["-e", "0"], cwd: project, env: {}, requestId: "test-request",
    constraints: { globalAccess: "read" }, readOnlyMounts: mounts.readOnlyMounts,
    writableMounts: mounts.writableMounts
  }, project, { globalAccess: "read", containerImage: "pinory-security-runner:local" }).specification;
  const dockerMounts = args.flatMap((value, index) => value === "--mount" ? [args[index + 1]] : []);
  const imageIndex = args.indexOf("pinory-security-runner:local");
  assert.equal(args[args.indexOf("--entrypoint") + 1], "/bin/sh");
  assert.equal(args[imageIndex + 1], "-c");
  const exactTarget = (mount: string, target: string) => new RegExp(`(?:^|,)target=${target.replaceAll(".", "\\.")}(?:,|$)`).test(mount);
  const appsReadonly = dockerMounts.findIndex(value => exactTarget(value, "/workspace/.pi/apps") && value.endsWith(",readonly"));
  const extensionsReadonly = dockerMounts.findIndex(value => exactTarget(value, "/workspace/.pi/extensions") && value.endsWith(",readonly"));
  const projectPrivateWritable = dockerMounts.findIndex(value => exactTarget(value, "/workspace/.pi") && !value.endsWith(",readonly"));
  assert.equal(projectPrivateWritable, -1, "the project root already exposes .pi without a special mount");
  assert.equal(appsReadonly, -1);
  assert.equal(extensionsReadonly, -1);
  assert.equal(args.some(value => value.includes(".pi:ro,noexec")), false);
  const shellArgs = prepareContainerCommand({ executable: "printf", arguments: ["hello world"], cwd: project, env: {}, requestId: "test-shell", shell: true,
    constraints: { globalAccess: "read" } },
    project, { containerImage: "pinory-security-runner:local" }).specification;
  const shellImageIndex = shellArgs.indexOf("pinory-security-runner:local");
  assert.equal(shellArgs[shellArgs.indexOf("--entrypoint") + 1], "/bin/sh");
  assert.equal(shellArgs[shellImageIndex + 1], "-c");
  const profile = buildMacSandboxProfile(project, { globalAccess: "read" }, mounts.readOnlyMounts, mounts.writableMounts);
  assert.equal(profile.includes('(deny file-write*'), false);
  assert.ok(!profile.includes(`(deny file-read* (subpath "${join(project, ".pi", "data")}")`));
});

test("macOS uses the project root when an extension runs from a subdirectory", () => {
  const project = join(tmpdir(), "pinory-macos-project"), cwd = join(project, "src");
  const packagePath = join(project, ".pi", "apps", "example");
  const profile = buildMacSandboxProfile(cwd, { roots: [project], extensionStorage: { id: "example", kind: "app", packagePath, data: {} } }, [], [], project);
  assert.equal(profile.includes("(deny file-write*"), false);
  const outside = join(tmpdir(), "pinory-global-app");
  const outsideProfile = buildMacSandboxProfile(cwd, { roots: [project], extensionStorage: { id: "example", kind: "app", packagePath: outside, data: {} } }, [], [], project);
  assert.ok(outsideProfile.includes("(deny file-write*"));
});

test("container runner maps project root, workdir, network and DNS from the common execution config", t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-docker-network-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, "nested"), { recursive: true });
  const keys = ["PINORY_CONTAINER_NETWORK", "PINORY_CONTAINER_DNS"];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.PINORY_CONTAINER_NETWORK = "pinory-agent-net";
  process.env.PINORY_CONTAINER_DNS = "100.64.0.1,fd00::1";
  try {
    assert.ok(sandboxRuntimeMounts("container").some(mount => mount.source.endsWith("runtime\\commands") && mount.target === "/pinory/runtime/commands"));
    const request = { executable: "node", arguments: ["-e", "0"], cwd: join(project, "nested"), projectDir: project, projectTarget: "/workspace",
      env: { PINORY_PROJECT_DIR: "/workspace" }, requestId: "test-network", constraints: { network: "allow" as const } };
    const plan = prepareContainerCommand(request, request.cwd, { network: "allow", containerImage: "pinory-security-runner:local" });
    const allowed = plan.specification;
    const valueAfter = (flag: string, args: string[]) => args[args.indexOf(flag) + 1];
    const mounts = allowed.flatMap((value, index) => value === "--mount" ? [allowed[index + 1]] : []);
    assert.ok(mounts.some(value => value.includes("source=" + project) && value.includes("target=/workspace")));
    assert.equal(plan.workdir, "/workspace/nested");
    assert.equal(valueAfter("--network", allowed), "pinory-agent-net");
    assert.match(plan.environment.find(value => value.startsWith("PATH="))!, /^PATH=\/pinory\/runtime\/node\/.*\/bin:\/pinory\/runtime\/python\/.*\/bin:\/pinory\/runtime\/commands:/);
    assert.ok(sandboxRuntimeMounts("container").some(mount => mount.target.startsWith("/pinory/runtime/python/") && mount.source.includes("runtime\\python\\")));
    assert.deepEqual(allowed.flatMap((value, index) => value === "--dns" ? [allowed[index + 1]] : []), ["100.64.0.1", "fd00::1"]);
    assert.ok(plan.environment.includes("PINORY_PROJECT_DIR=/workspace"));

    const denied = prepareContainerCommand(request, request.cwd, { network: "deny", containerImage: "pinory-security-runner:local" }).specification;
    assert.equal(valueAfter("--network", denied), "none");
    assert.equal(denied.includes("--dns"), false, "DNS overrides must not open a network for denied projects");
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key]!;
    }
  }
});

test("container runner gives every project environment a usable shared-memory mount", () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-docker-shm-"));
  try {
    const args = prepareContainerCommand({ executable: "node", arguments: ["-e", "0"], cwd: project, env: {}, requestId: "test-shm",
      constraints: {} }, project, { containerImage: "pinory-security-runner:local" }).specification;
    assert.equal(args[args.indexOf("--shm-size") + 1], String(DEFAULT_CONTAINER_SHARED_MEMORY_BYTES));
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test("task cwd and package ownership cannot redefine the shared project workspace", t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-docker-cwd-"));
  const outside = mkdtempSync(join(tmpdir(), "pinory-docker-package-"));
  t.after(() => { rmSync(project, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
  const constraints = { containerImage: "pinory-security-runner:local" };
  const request = { executable: "node", cwd: project, projectDir: project, env: {}, requestId: "cwd", constraints,
    readOnlyMounts: [{ source: outside, target: "/pinory/packages/fixture" }] };
  const first = prepareContainerCommand(request, project, constraints);
  const external = prepareContainerCommand({ ...request, env: { TASK: "different" }, arguments: ["other.js"] }, outside, constraints);
  assert.deepEqual(external.specification, first.specification);
  assert.equal(external.workdir, "/pinory/packages/fixture");
  assert.equal(isAllowedContainerMountTarget("/workspace", project, project), true);
  assert.equal(isAllowedContainerMountTarget("/workspace", outside, project), false);
  const ownsRoot = prepareContainerCommand(request, project, { ...constraints, extensionStorage: { id: "fixture", kind: "app", packagePath: project, data: {} } });
  assert.deepEqual(ownsRoot.specification, first.specification);
  assert.throws(() => prepareContainerCommand({ ...request, readOnlyMounts: [] }, outside, constraints), /执行目录不在项目或已授权挂载内/);
});
