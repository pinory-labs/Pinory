import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { randomUUID } from "node:crypto";

test(
  "host provisions an isolated project and default agent exactly once after retries",
  { timeout: 20000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "pinory-opening-"));
    process.env.PINORY_HOME = home;
    const { controlPlane, closeControlPlane } =
      await import("../control-plane/index.ts");
    const { ManagedProjectProvisioner } =
      await import("./project-provisioner.ts");
    t.after(async () => {
      closeControlPlane();
      assert.equal(dirname(home), tmpdir());
      await rm(home, { recursive: true, force: true });
    });
    const job = {
        id: randomUUID(),
        projectId: randomUUID(),
        name: "Alice",
        template: "default-v1" as const,
        claimToken: randomUUID(),
      },
      provisioner = new ManagedProjectProvisioner();
    await provisioner.provision(job);
    await provisioner.provision({ ...job, claimToken: randomUUID() });
    const plane = controlPlane();
    assert.equal(plane.projects.list().length, 1);
    assert.equal(
      plane.projects.find(job.projectId)?.executionMode,
      "project-isolated",
    );
    assert.equal(plane.agents.list(job.projectId).length, 1);
    await assert.rejects(
      provisioner.provision({ ...job, projectId: randomUUID() }),
      /身份不一致/,
    );
    await assert.rejects(
      provisioner.provision({ ...job, template: "external-script" as any }),
      /Invalid/,
    );
    const outside = join(home, "outside");
    await mkdir(outside);
    const escaped = { ...job, id: randomUUID(), projectId: randomUUID() };
    await symlink(
      outside,
      join(home, "systems", escaped.projectId),
      process.platform === "win32" ? "junction" : "dir",
    );
    await assert.rejects(provisioner.provision(escaped), /目录不能链接/);
    assert.equal(plane.projects.find(escaped.projectId), undefined);
  },
);
