import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createSystemPrincipal } from "../broker.ts";
import { packageMountTarget } from "./mount-identity.ts";
import type { SandboxStartContext } from "./types.ts";
import { createSupervisorPolicy, encodeSupervisorInput, validateSupervisorPolicy } from "./supervisor-policy.ts";
import { createSupervisorSeccompProgram } from "./supervisor-seccomp.ts";

const hostProject = "/host/userdata/project-a";
const base = (): SandboxStartContext => ({
  executable: "node", arguments: ["-e", "0"], cwd: "/workspace", projectDir: hostProject, projectTarget: "/workspace",
  env: { PATH: "/host/path", PINORY_PROJECT_DIR: "/workspace" }, requestId: "request-1",
  constraints: { network: "deny", globalAccess: "deny", maxMemoryBytes: 256 * 1024 * 1024, maxProcesses: 32 },
  principal: createSystemPrincipal({ projectId: hostProject, projectPath: hostProject, chain: [{ kind: "user", id: "owner" }] }),
  writableMounts: [{ source: hostProject, target: "/workspace" }]
});

test("Supervisor hides ungranted global user data and only exposes the approved task view", () => {
  const policy = createSupervisorPolicy(base(), { mountSource: mount => mount.source === hostProject ? "/workspace" : mount.source });
  assert.deepEqual(policy.hiddenPaths, ["/pinory/userdata", "/pinory/host-roots", "/pinory/global-agent"]);
  assert.equal(policy.mounts.find(mount => mount.target === "/workspace")?.access, "write");
  assert.equal(policy.network, "deny");
  assert.equal(policy.maxProcesses, 32);
  assert.equal("projectPath" in policy.principal, false, "host project paths do not cross the Supervisor contract");
});

test("extension policies hide project and global state while preserving the extension's allocated data mount", () => {
  const context = base();
  const dataSource = `${hostProject}/.pi/data/app.fixture`;
  context.principal = createSystemPrincipal({ projectId: hostProject, projectPath: hostProject,
    chain: [{ kind: "user", id: "owner" }, { kind: "app", id: "fixture" }] });
  context.constraints.extensionStorage = { id: "fixture", kind: "app", packagePath: "/host/extensions/fixture",
    data: { project: `${hostProject}/.pi/data/app.fixture` } };
  context.writableMounts = [
    { source: hostProject, target: "/workspace" },
    { source: dataSource, target: "/pinory/data/project/fixture" }
  ];
  const policy = createSupervisorPolicy(context, { mountSource: mount => mount.source === hostProject ? "/workspace" : "/workspace/.pi/data/app.fixture" });
  assert.ok(policy.hiddenPaths.includes("/workspace/.pi"));
  assert.ok(policy.hiddenPaths.includes("/pinory/global-agent"));
  assert.ok(policy.hiddenPaths.includes("/pinory/resources"));
  assert.equal(policy.mounts.find(mount => mount.target === "/pinory/data/project/fixture")?.access, "write");
});

test("an extension's project data keeps its project-relative mapped target", () => {
  const context = base();
  const dataRoot = `${hostProject}/.pi/data/skill.fixture`;
  context.principal = createSystemPrincipal({ projectId: hostProject, projectPath: hostProject,
    chain: [{ kind: "user", id: "owner" }, { kind: "skill", id: "fixture" }] });
  context.constraints.extensionStorage = { id: "fixture", kind: "skill", packagePath: "/host/skills/fixture", data: { project: dataRoot } };
  context.writableMounts = [{ source: hostProject, target: "/workspace" },
    { source: dataRoot, target: "/workspace/.pi/data/skill.fixture" }];
  const policy = createSupervisorPolicy(context, { mountSource: mount => mount.source === hostProject ? "/workspace" : "/workspace/.pi/data/skill.fixture" });
  assert.equal(policy.mounts.find(mount => mount.target === "/workspace/.pi/data/skill.fixture")?.access, "write");
});

test("extension shared project roots mask the other project's .pi directory", t => {
  const sharedRoot = mkdtempSync(join(tmpdir(), "pinory-supervisor-share-"));
  mkdirSync(join(sharedRoot, ".pi"), { recursive: true });
  t.after(() => rmSync(sharedRoot, { recursive: true, force: true }));
  const context = base();
  context.principal = createSystemPrincipal({ projectId: hostProject, projectPath: hostProject,
    chain: [{ kind: "user", id: "owner" }, { kind: "plugin", id: "fixture" }] });
  context.readOnlyMounts = [{ source: sharedRoot, target: "/pinory/shared/fixture" }];
  const policy = createSupervisorPolicy(context, { mountSource: () => "/pinory/userdata/shared-project" });
  assert.ok(policy.hiddenPaths.includes("/pinory/shared/fixture/.pi"));
  assert.ok(policy.hiddenPaths.includes("/pinory/userdata"));
});

test("an extension only receives its own package and allocated data mounts", () => {
  const context = base();
  const ownPackage = "/host/extensions/owner", otherPackage = "/host/extensions/other";
  const ownData = "/host/userdata/.pi/data/owner", otherData = "/host/userdata/.pi/data/other";
  context.principal = createSystemPrincipal({ projectId: hostProject, projectPath: hostProject,
    chain: [{ kind: "user", id: "owner" }, { kind: "app", id: "owner" }] });
  context.constraints.extensionStorage = { id: "owner", kind: "app", packagePath: ownPackage,
    data: { project: ownData } };
  context.readOnlyMounts = [
    { source: ownPackage, target: packageMountTarget(ownPackage) },
    { source: otherPackage, target: packageMountTarget(otherPackage) },
    { source: ownData, target: "/pinory/data/project/owner" },
    { source: otherData, target: "/pinory/data/project/other" }
  ];
  const policy = createSupervisorPolicy(context, { mountSource: mount => "/pinory/userdata/" + mount.source.split("/").at(-1) });
  assert.equal(policy.mounts.some(mount => mount.target === packageMountTarget(ownPackage)), true);
  assert.equal(policy.mounts.some(mount => mount.target === packageMountTarget(otherPackage)), false);
  assert.equal(policy.mounts.some(mount => mount.target === "/pinory/data/project/owner"), true);
  assert.equal(policy.mounts.some(mount => mount.target === "/pinory/data/project/other"), false);
});

test("an unrestricted agent can use the explicit global mount without changing the container boundary", () => {
  const context = base();
  context.constraints.globalAccess = "write";
  context.writableMounts = [{ source: hostProject, target: "/workspace" }, { source: "/host/userdata/.pi", target: "/pinory/global-agent" }];
  const policy = createSupervisorPolicy(context, { mountSource: mount => mount.source === hostProject ? "/workspace" : "/pinory/global-agent" });
  assert.equal(policy.hiddenPaths.includes("/pinory/global-agent"), false);
  assert.equal(policy.mounts.find(mount => mount.target === "/pinory/global-agent")?.access, "write");
});

test("extension policies reject direct aliases to private project and userdata roots", () => {
  const context = base();
  context.principal = createSystemPrincipal({ projectId: hostProject, projectPath: hostProject,
    chain: [{ kind: "user", id: "owner" }, { kind: "app", id: "fixture" }] });
  context.readOnlyMounts = [
    { source: `${hostProject}/.pi`, target: "/workspace/.pi" },
    { source: "/host/userdata", target: "/pinory/userdata" },
    { source: "/host/drive/share", target: "/pinory/host-roots/share" },
    { source: "/host/userdata/.pi/data/other", target: "/pinory/data/project/other" }
  ];
  const policy = createSupervisorPolicy(context, { mountSource: mount => mount.source });
  assert.equal(policy.mounts.some(mount => mount.target === "/workspace/.pi"), false);
  assert.equal(policy.mounts.some(mount => mount.target === "/pinory/userdata"), false);
  assert.equal(policy.mounts.some(mount => mount.target === "/pinory/host-roots/share"), false);
  assert.equal(policy.mounts.some(mount => mount.target === "/pinory/data/project/other"), false);
});

test("denied global access cannot reintroduce the global-agent mount", () => {
  const context = base();
  context.readOnlyMounts = [{ source: "/host/userdata/.pi", target: "/pinory/global-agent" }];
  const policy = createSupervisorPolicy(context, { mountSource: mount => mount.source });
  assert.equal(policy.mounts.some(mount => mount.target === "/pinory/global-agent"), false);
});

test("host-root pool stays hidden unless the host explicitly grants full local access", () => {
  for (const globalAccess of ["deny", "read", "write"] as const) {
    const context = base();
    context.constraints.globalAccess = globalAccess;
    const policy = createSupervisorPolicy(context);
    assert.ok(policy.hiddenPaths.includes("/pinory/host-roots"), `${globalAccess} global access must not expose host roots`);
  }
  const unrestricted = base();
  unrestricted.constraints.unrestrictedLocalAgent = true;
  const policy = createSupervisorPolicy(unrestricted);
  assert.equal(policy.hiddenPaths.includes("/pinory/host-roots"), false);
});

test("Supervisor rejects invalid mount paths and resource limits", () => {
  const policy = createSupervisorPolicy(base(), { mountSource: mount => mount.source === hostProject ? "/workspace" : mount.source });
  assert.throws(() => validateSupervisorPolicy({ ...policy, maxProcesses: 0 }), /resource limit/);
  assert.throws(() => validateSupervisorPolicy({ ...policy, mounts: [{ source: "/pinory/userdata/../secret", target: "/pinory/shared/x", access: "read" }] }), /Supervisor mount/);
  assert.equal(validateSupervisorPolicy(policy).requestId, "request-1");
});

test("Supervisor stdin framing keeps Unicode policy and task input separate", () => {
  const policy = createSupervisorPolicy(base());
  const taskInput = "订单\nPO002610180505\n";
  const framed = Buffer.from(encodeSupervisorInput(policy, taskInput), "utf8");
  const split = framed.indexOf(10);
  const size = Number(framed.subarray(0, split).toString("ascii"));
  const start = split + 1;
  assert.deepEqual(JSON.parse(framed.subarray(start, start + size).toString("utf8")), JSON.parse(JSON.stringify(policy)));
  assert.equal(framed.subarray(start + size).toString("utf8"), taskInput);
  assert.equal("stdin" in policy, false, "task stdin is transported separately from policy metadata");
});

test("Supervisor seccomp blocks every Linux namespace flag on clone", () => {
  const instructions = createSupervisorSeccompProgram("x64");
  const namespaceMask = 0x00000080 | 0x00020000 | 0x02000000 | 0x04000000 | 0x08000000 | 0x10000000 | 0x20000000 | 0x40000000;
  const values = Array.from({ length: instructions.length / 8 }, (_, index) => instructions.readUInt32LE(index * 8 + 4));
  assert.ok(values.includes(namespaceMask));
  assert.ok(values.includes(0x00050000 | 38), "clone3 reports ENOSYS so runtimes can fall back to clone");
  const arm64 = createSupervisorSeccompProgram("arm64");
  const arm64Values = Array.from({ length: arm64.length / 8 }, (_, index) => arm64.readUInt32LE(index * 8 + 4));
  assert.ok(arm64Values.includes(97), "arm64 unshare is denied");
  for (const syscall of [428, 429, 430, 431, 432, 433, 442]) {
    assert.ok(values.includes(syscall), `x64 mount syscall ${syscall} is denied`);
    assert.ok(arm64Values.includes(syscall), `arm64 mount syscall ${syscall} is denied`);
  }
  assert.doesNotThrow(() => createSupervisorSeccompProgram("x64"));
});
