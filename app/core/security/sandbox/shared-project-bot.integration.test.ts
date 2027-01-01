import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import { botRetainedFilesTarget } from "../../bots/storage-paths.ts";
import { botRuntimeDataRoot } from "../../bots/workspace-contract.ts";
import { appFileStagingLocation } from "../../project-storage-location.ts";
import { WorkspaceBinaryFiles } from "../../workspace-binary-files.ts";
import { createSystemPrincipal } from "../broker.ts";
import { containerInvocation, resolveContainerEngineAsync } from "./container-engine.ts";
import { runContainerCommand } from "./container-command.ts";
import { containerNodeRuntime, prepareContainerCommand } from "./docker.ts";
import { inspectContainerNamespace } from "./namespace-state.ts";
import { PROJECT_CONTAINER_READY_FILE } from "./project-containers.ts";
import { createSupervisorPolicy, encodeSupervisorInput, type SupervisorPolicy } from "./supervisor-policy.ts";
import { botTemporaryDirectories, botWorkspaceStagingTarget } from "./task-workspace.ts";
import { containerTaskCleanup, containerTaskSupervisor } from "./task-supervisor.ts";
import type { SandboxStartContext } from "./types.ts";

test("one Docker can run author and caller tasks concurrently with private files in both directions", {
  skip: !process.env.PINORY_TEST_SUPERVISOR_IMAGE && "Requires a test runner image", timeout: 60_000
}, async ({ signal }) => {
  const engine = await resolveContainerEngineAsync();
  assert.ok(engine);
  const fixture = mkdtempSync(join(tmpdir(), "pinory-shared-project-"));
  const project = join(fixture, "author"), stage = join(fixture, "stage"), retained = join(fixture, ".bot-files");
  const container = `pinory-shared-project-test-${randomUUID()}`;
  const callers = ["a", "b"].map(name => {
    const storageKey = () => { const id = randomUUID(); return `${id.slice(0, 2)}/${id}`; };
    return { name, id: randomUUID(), key: storageKey(), runtime: storageKey(), delivery: storageKey() };
  });
  const node = containerNodeRuntime().target;
  const payload = deflateRawSync(containerTaskSupervisor).toString("base64");
  const bootstrap = "eval(require('node:zlib').inflateRawSync(Buffer.from(process.argv.splice(1,1)[0],'base64')).toString('utf8'))";
  const nested = join(project, "allowed", "nested-project"), home = join(fixture, "home");
  const appStage = join(home, ...appFileStagingLocation(nested, home).parts);
  try {
    mkdirSync(join(project, ".pi", "data", "private"), { recursive: true });
    mkdirSync(join(project, ".pi", "data", "shared"), { recursive: true });
    mkdirSync(join(project, "allowed"), { recursive: true });
    mkdirSync(nested);
    mkdirSync(home);
    writeFileSync(join(project, "allowed", "public.txt"), "approved");
    writeFileSync(join(project, "private.txt"), "author secret");
    writeFileSync(join(project, ".pi", "data", "private", "secret.txt"), "private extension data");
    writeFileSync(join(project, ".pi", "data", "shared", "rule.txt"), "shared extension data");
    for (const caller of callers) {
      const staged = join(stage, caller.id);
      for (const dir of ["source/folder-1", "extension-data/shared", "input", "node_modules", ".baseline/tree", ".baseline/runtime/tree",
        ...botTemporaryDirectories.flatMap(item => item.path.startsWith("/workspace/") ? [item.path.slice("/workspace/".length)] : [])])
        mkdirSync(join(staged, dir), { recursive: true });
      const original = `retained ${caller.name}`;
      mkdirSync(join(retained, caller.key), { recursive: true });
      writeFileSync(join(retained, caller.key, `initial-${caller.name}.txt`), original);
      mkdirSync(join(retained, caller.runtime), { recursive: true });
      const state = `private state ${caller.name}`;
      writeFileSync(join(retained, caller.runtime, `runtime-${caller.name}.txt`), state);
      writeFileSync(join(staged, ".baseline", "runtime", "index.json"),
        JSON.stringify([{ name: `runtime-${caller.name}.txt`, sha: "fixture", size: Buffer.byteLength(state), executable: false }]));
      mkdirSync(join(retained, caller.delivery), { recursive: true });
      writeFileSync(join(retained, caller.delivery, `old-delivery-${caller.name}.txt`), `previous ${caller.name}`);
      writeFileSync(join(staged, ".baseline", "index.json"),
        JSON.stringify([{ name: `initial-${caller.name}.txt`, sha: "fixture", size: Buffer.byteLength(original), executable: false }]));
      writeFileSync(join(staged, "input", `attachment-${caller.name}.txt`), `attachment ${caller.name}`);
    }
    const request: SandboxStartContext = { projectDir: project, cwd: project, executable: "/bin/sh", env: {}, requestId: randomUUID(),
      constraints: { containerImage: process.env.PINORY_TEST_SUPERVISOR_IMAGE, network: "deny" } };
    const command = prepareContainerCommand(request, project, request.constraints, engine);
    const spec = [...command.specification];
    // Only the trusted outer Supervisor receives both backing stores. The
    // task policies below use the actual production mount and mask planner.
    const caps = ["SETUID", "SETGID", "SETPCAP", "NET_ADMIN", "FOWNER", "DAC_OVERRIDE"]
      .filter(cap => !spec.includes(`--cap-add=${cap}`));
    spec.splice(spec.indexOf("--entrypoint"), 0, ...caps.map(cap => `--cap-add=${cap}`),
      "--mount", `type=bind,source=${stage},target=${botWorkspaceStagingTarget},readonly`,
      "--mount", `type=bind,source=${retained},target=${botRetainedFilesTarget},readonly`);
    const launched = await runContainerCommand(engine, ["run", "-d", "--name", container, ...spec], 15_000);
    assert.equal(launched.code, 0, launched.stderr);
    const initialized = await runContainerCommand(engine, ["exec", container, "/bin/sh", "-ec",
      `until test -f ${PROJECT_CONTAINER_READY_FILE}; do sleep 0.05; done`], 10_000);
    assert.equal(initialized.code, 0, initialized.stderr);
    const execute = async (policy: SupervisorPolicy) => {
      const executionId = randomUUID();
      const invocation = await containerInvocation(engine, ["exec", "-i", "--user", policy.taskUser ? "0:0" : command.supervisorUser, container,
        node, "-e", bootstrap, payload, executionId]);
      const process = spawn(invocation.executable, invocation.arguments, { stdio: "pipe", windowsHide: true, signal });
      let markReady!: () => void, rejectReady!: (error: unknown) => void;
      const ready = new Promise<void>((resolve, reject) => { markReady = resolve; rejectReady = reject; });
      let stdout = "", stderr = "";
      process.stdout.setEncoding("utf8").on("data", text => {
        stdout += text;
        if (stdout.includes("ready\n")) markReady();
      });
      process.stderr.setEncoding("utf8").on("data", text => { stderr += text; });
      process.once("error", rejectReady);
      process.stdin.on("error", rejectReady);
      const finished = new Promise<{ code: number | null; stdout: string; stderr: string }>(resolve => {
        process.once("close", code => {
          rejectReady(new Error(`Task exited before the barrier: ${code}; ${stdout}; ${stderr}`));
          resolve({ code, stdout, stderr });
        });
      });
      // There is always a finish result, including when spawn or cancellation fails.
      void ready.catch(() => {});
      process.stdin.write(encodeSupervisorInput(policy));
      return { executionId, ready, finished, continue: () => process.stdin.end("continue\n") };
    };
    const extensionData = botRuntimeDataRoot;
    const reverseChecks = callers.flatMap(({ id, key, runtime, delivery, name }) => [
      `test ! -e ${botWorkspaceStagingTarget}/${id}/input/attachment-${name}.txt`,
      `test ! -e ${botRetainedFilesTarget}/${key}/initial-${name}.txt`,
      `test ! -e ${botRetainedFilesTarget}/${delivery}/old-delivery-${name}.txt`,
      `test ! -e ${botRetainedFilesTarget}/${runtime}/runtime-${name}.txt`,
      `test ! -e /proc/1/root${botRetainedFilesTarget}/${key}/initial-${name}.txt`,
      `test ! -e /workspace/output/delivery-${name}.txt`,
      `test ! -e ${extensionData}/state-${name}.txt`,
    ]);
    const shell = (before: string[], after: string[]) => ["-ec",
      [...before, "echo ready", "read -r next", 'test "$next" = continue', ...after, "echo done"].join("\n")];
    const principal = (extension = false) => createSystemPrincipal({
      projectId: project, projectPath: project,
      chain: [{ kind: "user", id: "owner" }, ...(extension ? [{ kind: "app" as const, id: "fixture" }] : [])],
    });
    const ownerPolicy = (extension = false) => createSupervisorPolicy({ ...request, requestId: randomUUID(),
      projectTarget: "/workspace", cwd: "/workspace", principal: principal(extension),
      arguments: shell(extension ? ["test ! -e .pi/data/private/secret.txt"] : [
        'test "$(cat private.txt)" = "author secret"', "echo unchanged > author-proof",
      ], reverseChecks),
    });
    const botPolicy = (caller: typeof callers[number], other: typeof callers[number], uploadPending = false) => {
      const sourceMounts = [
        { source: join(project, "allowed"), target: "/workspace/source/folder-1" },
        { source: join(project, ".pi", "data", "shared"), target: "/workspace/extension-data/shared" },
      ];
      const own = caller.name;
      const policy = createSupervisorPolicy({ ...request, requestId: caller.id,
        projectTarget: "/workspace", cwd: "/workspace",
        workspace: { kind: "bot", taskId: caller.id, poolRoot: project, sourceProject: project,
          sourceMounts, retainedStorage: { root: retained, keys: { work: caller.key, runtime: caller.runtime } } },
        readOnlyMounts: sourceMounts,
        arguments: shell([
          'test "$(cat /workspace/source/folder-1/public.txt)" = approved',
          'test "$(cat /workspace/extension-data/shared/rule.txt)" = "shared extension data"',
          `test "$(cat /workspace/input/attachment-${own}.txt)" = "attachment ${own}"`,
          `test "$(cat /workspace/.baseline/tree/initial-${own}.txt)" = "retained ${own}"`,
          `test "$(cat ${extensionData}/runtime-${own}.txt)" = "private state ${own}"`,
          "if (echo changed > /workspace/source/folder-1/public.txt) 2>/dev/null; then exit 42; fi",
          "if (echo changed > /workspace/extension-data/shared/rule.txt) 2>/dev/null; then exit 43; fi",
          `test ! -e ${extensionData}/state-${own}.txt`,
          `mkdir -p ${extensionData}; echo "state ${own}" > ${extensionData}/state-${own}.txt`,
          `echo editable > /workspace/work/work-${own}.txt`,
          `echo delivery > /workspace/output/delivery-${own}.txt`,
        ], [
          ...reverseChecks.filter(line => !line.endsWith(`/delivery-${own}.txt`) && !line.endsWith(`/state-${own}.txt`)),
          "test ! -e /workspace/private.txt",
          "test ! -e /workspace/.pi/data/private/secret.txt",
          "test -d /workspace/source/folder-1/nested-project",
          ...(uploadPending ? ["test -z \"$(ls -A /workspace/source/folder-1/nested-project)\""] : []),
          "test ! -e /proc/1/root/workspace/private.txt",
          "test ! -e /workspace/author-proof",
          `test ! -e /workspace/input/attachment-${other.name}.txt`,
          `test ! -e /workspace/.baseline/tree/initial-${other.name}.txt`,
          `test ! -e /workspace/work/work-${other.name}.txt`,
          `test ! -e ${extensionData}/runtime-${other.name}.txt`,
          `test "$(cat /workspace/work/work-${own}.txt)" = editable`,
          `test "$(cat ${extensionData}/state-${own}.txt)" = "state ${own}"`,
        ]),
      }, { mountSource: mount => "/workspace/" + mount.source.slice(project.length + 1).replaceAll("\\", "/") });
      policy.taskUser = "65532:65532";
      return policy;
    };
    const [a, b] = callers as [typeof callers[number], typeof callers[number]];
    const tasks = await Promise.all([ownerPolicy(), ownerPolicy(true), botPolicy(a, b, true), botPolicy(b, a, true)].map(execute));
    await Promise.all(tasks.map(task => task.ready)); // All views are live at the same time.
    let continueUpload!: () => void, uploadEntered!: () => void;
    const begun = new Promise<void>(resolve => { uploadEntered = resolve; });
    const proceed = new Promise<void>(resolve => { continueUpload = resolve; });
    const body = (async function* () { uploadEntered(); await proceed; yield Buffer.from("App document"); })();
    const destination = join(nested, "app-document.txt");
    const upload = new WorkspaceBinaryFiles(home).save({
      projectDir: nested, path: destination, signal, authorize: async () => () => {},
    }, { body });
    let results: Awaited<(typeof tasks)[number]["finished"]>[];
    try {
      await Promise.race([begun, upload]);
      assert.equal(readdirSync(appStage).length, 1);
      for (const task of tasks) task.continue();
      results = await Promise.all(tasks.map(task => task.finished));
    } finally { continueUpload(); await upload; }
    assert.deepEqual(results.map(result => [result.code, result.stdout]), Array.from({ length: 4 }, () => [0, "ready\ndone\n"]), JSON.stringify(results));
    assert.equal(readFileSync(join(project, "allowed", "public.txt"), "utf8"), "approved");
    assert.equal(readFileSync(join(project, ".pi", "data", "shared", "rule.txt"), "utf8"), "shared extension data");
    assert.equal(readFileSync(destination, "utf8"), "App document");
    assert.deepEqual(readdirSync(appStage), []);
    assert.equal(readFileSync(join(retained, a.key, "initial-a.txt"), "utf8"), "retained a");
    assert.equal(readFileSync(join(retained, a.runtime, "runtime-a.txt"), "utf8"), "private state a");

    const [cancelled, concurrent] = await Promise.all([execute(botPolicy(a, b)), execute(botPolicy(b, a))]);
    await Promise.all([cancelled.ready, concurrent.ready]);
    const cancel = await runContainerCommand(engine, ["exec", "--user", "0:0", container, node, "-e", containerTaskCleanup, cancelled.executionId], 10_000);
    assert.equal(cancel.code, 0, cancel.stderr);
    assert.equal((await cancelled.finished).code, 143);
    const containerId = launched.stdout!.trim().slice(0, 12);
    const namespace = (id: string) => inspectContainerNamespace(engine, `${containerId}-${id}`,
      (runtime, args) => runContainerCommand(runtime, args, 10_000), node);
    assert.equal(await namespace(cancelled.executionId), "absent");
    assert.equal(await namespace(concurrent.executionId), "present");
    concurrent.continue();
    assert.equal((await concurrent.finished).code, 0);
  } finally {
    await runContainerCommand(engine, ["rm", "-f", container], 15_000);
    rmSync(fixture, { recursive: true, force: true, maxRetries: 2 });
  }
});
