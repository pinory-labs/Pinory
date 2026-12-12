import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { HostControlAgent } from "./host-control.ts";
import { storagePoolActivation } from "./project-provisioner.ts";

test("host control serializes jobs and aborts pending requests on shutdown", async (t) => {
  const keepAlive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keepAlive));
  let calls = 0,
    active = 0,
    maximum = 0,
    complete = false;
  const job = {
    id: randomUUID(),
    projectId: randomUUID(),
    claimToken: randomUUID(),
    name: "System",
    template: "default-v1",
  };
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const agent = new HostControlAgent(
    {
      connected: () => true,
      async request(action, payload) {
        calls++;
        active++;
        maximum = Math.max(maximum, active);
        if (action === "control") await gate;
        else if (payload.phase !== "begin") complete = true;
        active--;
        return action === "control" ? { release: false, job } : { ok: true };
      },
      async release() {},
    },
    { async provision() {} },
  );
  const first = agent.tick();
  await agent.tick();
  assert.equal(calls, 1);
  release();
  await first;
  assert.equal(maximum, 1);
  assert.ok(complete);
  await agent.close();

  let received!: () => void;
  const started = new Promise<void>((resolve) => {
    received = resolve;
  });
  let aborted = false;
  const pending = new HostControlAgent(
    {
      connected: () => true,
      request(_action, _payload, signal) {
        received();
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              reject(signal.reason);
            },
            { once: true },
          ),
        );
      },
      async release() {},
    },
    { async provision() {} },
  );
  pending.start();
  await started;
  await pending.close();
  assert.ok(aborted);
});

test("host never creates a project until the account service accepts the reservation", async () => {
  const job = {
    id: randomUUID(), projectId: randomUUID(), claimToken: randomUUID(),
    name: "System", template: "default-v1",
  };
  const actions: string[] = [];
  let accepted = false;
  const agent = new HostControlAgent({
    connected: () => true,
    async request(action, payload) {
      if (action === "control") return { release: false, job };
      assert.equal(payload.claimToken, job.claimToken);
      actions.push(payload.phase === "begin" ? "begin" : "complete");
      return { ok: accepted };
    },
    async release() {},
  }, { async provision() { actions.push("disk"); } });
  await agent.tick();
  assert.deepEqual(actions, ["begin"]);
  accepted = true;
  await agent.tick();
  assert.deepEqual(actions, ["begin", "begin", "disk", "complete"]);
});

test("host control reports projects beyond the first batch without reverting an applied mode", async () => {
  const projects = Array.from({ length: 1001 }, (_, index) => ({
    id: `project-${index}`, mode: "project-isolated" as const,
  }));
  const last = projects.at(-1)!;
  const reports: unknown[] = [];
  const agent = new HostControlAgent({
    connected: () => true,
    async request(action, payload) {
      if (action === "complete") return {};
      reports.push(payload.projectModes);
      return { release: false, job: null, executionChange: reports.length === 1
        ? { projectId: last.id, mode: "host-unrestricted", revision: randomUUID() } : null };
    },
    async release() {},
  }, { async provision() {} }, {
    list: () => projects,
    apply: async (_id, mode) => mode,
  });
  for (let i = 0; i < 3; i++) await agent.tick();
  assert.deepEqual(reports, [projects.slice(0, -1), [{ id: last.id, mode: "host-unrestricted" }], undefined]);
});

test("compute changes share the control request and batch independent acknowledgements", async () => {
  const revisions = [randomUUID(), randomUUID()];
  const calls: unknown[] = [];
  const agent = new HostControlAgent({
    connected: () => true,
    async request(action, payload) {
      calls.push([action, payload]);
      return action === "control" ? { release: false, job: null, computeChanges: revisions.map((revision, index) => ({
        revision, projectId: `project-${index}`, cpuCores: 2, memoryBytes: null,
      })) } : { ok: true };
    },
    async release() {},
  }, undefined, undefined, async (change) => {
    assert.equal(change.cpuCores, 2);
    if (change.revision === revisions[0]) throw new Error("资源不足");
  });
  await agent.tick();
  assert.deepEqual(calls, [
    ["control", { openingProtocol: "reserve-begin", acceptHosting:true, acceptProjectCompute: true, acceptRetirements:true,
      storagePool:await storagePoolActivation.status(), ...((await storagePoolActivation.status()).state==="enabled" &&
        {projectStoragePoolBytes:(await storagePoolActivation.status()).bytes}) }],
    ["complete", { projectComputeResults: [{ revision: revisions[0], error: "资源不足" }, { revision: revisions[1] }] }],
  ]);
});
