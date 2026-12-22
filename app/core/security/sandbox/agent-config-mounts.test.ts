import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { agentDir, resourcesDir } from "../../paths.ts";
import { projectRoot } from "../../paths.ts";
import { planAgentConfigMounts } from "./agent-config-mounts.ts";
import { assertProjectDirectory } from "./project-directory.ts";
import { containerSourcePath, containerTaskEnvironment, DEFAULT_CONTAINER_SHARED_MEMORY_BYTES, dockerAdapter, isAllowedContainerMountTarget, prepareContainerCommand, resolveContainerUser } from "./docker.ts";
import { DEFAULT_SUPERVISOR_IMAGE } from "../runner-config.ts";
import { buildMacSandboxProfile } from "./macos.ts";
import { sandboxRuntimeMounts } from "./runtime-mounts.ts";
import { dependencyStorage } from "./dependency-storage.ts";

test("strict sandbox keeps system resources read-only while unrestricted scope can write global config", () => {
  mkdirSync(agentDir, { recursive: true }); writeFileSync(join(agentDir, "AGENTS.md"), "test rules");
  const projectScope = planAgentConfigMounts("container", { globalAccess: "read" });
  assert.ok(!projectScope.readOnlyMounts.some(item => item.source === agentDir));
  assert.ok(projectScope.readOnlyMounts.some(item => item.target === "/pinory/global-agent/AGENTS.md"));
  assert.ok(!projectScope.readOnlyMounts.some(item => /(?:auth\.json|control\.sqlite|models\.json|settings\.json)$/.test(item.source)));
  assert.ok(projectScope.readOnlyMounts.some(item => item.source === resourcesDir && item.target === "/pinory/system"));
  assert.deepEqual(projectScope.writableMounts, []);

  const unrestricted = planAgentConfigMounts("container", { globalAccess: "write" });
  assert.ok(!unrestricted.writableMounts.some(item => item.source === agentDir));
  assert.ok(unrestricted.writableMounts.some(item => item.target === "/pinory/global-agent/AGENTS.md"));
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
  }, project, { globalAccess: "read", containerImage: DEFAULT_SUPERVISOR_IMAGE }).specification;
  const dockerMounts = args.flatMap((value, index) => value === "--mount" ? [args[index + 1]] : []);
  const imageIndex = args.indexOf(DEFAULT_SUPERVISOR_IMAGE);
  assert.equal(args[args.indexOf("--entrypoint") + 1], "/bin/bash");
  assert.equal(args[imageIndex + 1], "-ec");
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
    project, { containerImage: DEFAULT_SUPERVISOR_IMAGE }).specification;
  const shellImageIndex = shellArgs.indexOf(DEFAULT_SUPERVISOR_IMAGE);
  assert.equal(shellArgs[shellArgs.indexOf("--entrypoint") + 1], "/bin/bash");
  assert.equal(shellArgs[shellImageIndex + 1], "-ec");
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

test("container runner keeps its configured outer network and applies task DNS separately", t => {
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
    const plan = prepareContainerCommand(request, request.cwd, { network: "allow", containerImage: DEFAULT_SUPERVISOR_IMAGE });
    const allowed = plan.specification;
    const valueAfter = (flag: string, args: string[]) => args[args.indexOf(flag) + 1];
    const mounts = allowed.flatMap((value, index) => value === "--mount" ? [allowed[index + 1]] : []);
    assert.ok(mounts.some(value => value.includes("source=" + project) && value.includes("target=/workspace")));
    assert.equal(plan.workdir, "/workspace/nested");
    assert.equal(valueAfter("--network", allowed), "pinory-agent-net");
    assert.ok(sandboxRuntimeMounts("container").some(mount => mount.target.startsWith("/pinory/runtime/python/") && mount.source.includes("runtime\\python\\")));
    assert.equal(allowed.includes("--dns"), false, "task network changes do not alter project container DNS");

    const denied = prepareContainerCommand(request, request.cwd, { network: "deny", containerImage: DEFAULT_SUPERVISOR_IMAGE }).specification;
    assert.equal(valueAfter("--network", denied), "pinory-agent-net");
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
      constraints: {} }, project, { containerImage: DEFAULT_SUPERVISOR_IMAGE }).specification;
    assert.equal(args[args.indexOf("--shm-size") + 1], String(DEFAULT_CONTAINER_SHARED_MEMORY_BYTES));
    assert.equal(args.includes("--cap-add=CHOWN"), true, "only the trusted outer supervisor gets cache ownership initialization capability");
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test("root socket deployments grant namespace capabilities only to the Supervisor container", () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-docker-root-supervisor-"));
  try {
    const constraints = { containerImage: DEFAULT_SUPERVISOR_IMAGE, containerUser: "0:0" };
    const args = prepareContainerCommand({ executable: "node", cwd: project, env: {}, requestId: "root-supervisor",
      constraints }, project, constraints).specification;
    assert.deepEqual(args.filter(value => value.startsWith("--cap-add=")).sort(), [
      "--cap-add=CHOWN", "--cap-add=NET_ADMIN", "--cap-add=SETPCAP", "--cap-add=SYS_ADMIN"
    ]);
    assert.equal(args.includes("--cap-drop=ALL"), true);
    assert.equal(args.includes("--security-opt=no-new-privileges"), true);
    assert.equal(args.includes("--security-opt=apparmor=unconfined"), true,
      "the trusted supervisor must be able to create task mount namespaces on AppArmor hosts");

    const previous = process.env.PINORY_CONTAINER_USER;
    process.env.PINORY_CONTAINER_USER = "0:0";
    try { assert.equal(dockerAdapter.features().processes, false, "UID 0 cannot enforce RLIMIT_NPROC per task"); }
    finally {
      if (previous === undefined) delete process.env.PINORY_CONTAINER_USER;
      else process.env.PINORY_CONTAINER_USER = previous;
    }

    const unprivileged = prepareContainerCommand({ executable: "node", cwd: project, env: {}, requestId: "unprivileged-supervisor",
      constraints: {} }, project, { containerImage: DEFAULT_SUPERVISOR_IMAGE }).specification;
    const expectedUnprivileged = ["CHOWN", "SYS_ADMIN", ...(dependencyStorage(project, "container").images ? ["DAC_OVERRIDE", "SETPCAP"] : [])]
      .map(capability => `--cap-add=${capability}`).sort();
    assert.deepEqual(unprivileged.filter(value => value.startsWith("--cap-add=")).sort(), expectedUnprivileged);
    assert.equal(unprivileged.includes("--cap-add=NET_ADMIN"), false, "only the root Supervisor receives task network namespace capability");
    assert.equal(unprivileged.includes('--device=/dev/fuse'), true, 'Only the trusted outer manager sees FUSE; task /dev is replaced by bwrap');
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test("Docker task identity follows native project filesystem ownership but preserves Windows mapping", () => {
  const ownerStat = (path: string) => {
    assert.equal(path, "/project");
    return { uid: 1001, gid: 1002 };
  };
  assert.equal(resolveContainerUser({}, "/project", "linux", ownerStat), "1001:1002");
  assert.equal(resolveContainerUser({}, "/project", "darwin", ownerStat), "1001:1002");
  assert.equal(resolveContainerUser({}, "/project", "win32", ownerStat), "65532:65532");
  assert.equal(resolveContainerUser({ containerUser: "2345:3456" }, "/project", "linux", ownerStat), "2345:3456");
});

test("task cwd and package ownership cannot redefine the shared project workspace", t => {
  const project = mkdtempSync(join(tmpdir(), "pinory-docker-cwd-"));
  const outside = join(project, ".pi", "apps", "fixture");
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(outside, { recursive: true });
  const constraints = { containerImage: DEFAULT_SUPERVISOR_IMAGE };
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
  assert.throws(() => prepareContainerCommand({ ...request, readOnlyMounts: [] }, join(tmpdir(), "unpooled-cwd"), constraints), /执行目录不在项目或已授权挂载内/);
});

test("container source paths only resolve project and explicitly mounted system resources", () => {
  const project = mkdtempSync(join(tmpdir(), "pinory-container-source-"));
  try {
    assert.equal(containerSourcePath(join(project, ".pi", "data"), project), "/workspace/.pi/data");
    assert.equal(containerSourcePath(join(resourcesDir, "apps", "fixture"), project), "/pinory/resources/apps/fixture");
    assert.throws(() => containerSourcePath(join(tmpdir(), "unpooled-share"), project), /共享文件请通过 Pinory 文件接口访问/);
  } finally { rmSync(project, { recursive: true, force: true }); }
});

test("container bind mounts reject project paths Docker cannot represent", t => {
  const parent = mkdtempSync(join(tmpdir(), "pinory-docker-comma-"));
  const project = join(parent, "project,with-comma");
  mkdirSync(project);
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  assert.throws(() => prepareContainerCommand({ executable: "node", cwd: project, env: {}, requestId: "comma-path",
    constraints: {} }, project, { containerImage: DEFAULT_SUPERVISOR_IMAGE }), /逗号/);
});

test("container task environment drops Windows paths and keeps versioned Pinory runtimes", () => {
  const env = containerTaskEnvironment({ PATH: "C:\\Windows;D:\\tools", HOME: "F:\\Pinory\\userdata", TEMP: "C:\\Temp",
    PINORY_RUNTIME_DIR: "F:\\Pinory\\runtime", PINORY_PROJECT_DIR: "/workspace", APPROVED_SECRET: "ok" });
  assert.match(env.PATH ?? "", /^\/pinory\/runtime\/node\/.*\/bin:/);
  assert.equal(env.HOME, "/tmp");
  assert.equal(env.TEMP, "/tmp");
  assert.equal(env.PINORY_RUNTIME_DIR, "/pinory/runtime");
  assert.equal(env.PINORY_PROJECT_DIR, "/workspace");
  assert.equal(env.APPROVED_SECRET, "ok");
});
