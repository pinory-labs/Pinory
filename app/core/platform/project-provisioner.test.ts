import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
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
    const {exportExpiredWorkspace}=await import("./hosting-export.ts");
    const {syncHosting}=await import("./hosting.ts");
    const {assertProjectRunnable}=await import("../project-execution-gate.ts");
    const original=plane.projects.find(job.projectId)!;
    const expired=new Date(Date.now()-10000).toISOString();
    syncHosting([{projectId:job.projectId,until:expired}]);
    assertProjectRunnable(original.path);
    assert.equal(plane.database.sql.prepare("SELECT 1 FROM project_hosting").get(),undefined);
    const metered={...job,id:randomUUID(),projectId:randomUUID(),metered:true as const};
    await provisioner.provision(metered);
    const directory=plane.projects.find(metered.projectId)!.path;
    await writeFile(join(directory,"report.txt"),"retained content");
    await writeFile(join(directory,".secret"),"hidden value");
    await writeFile(join(outside,"external.txt"),"other project");
    await symlink(outside,join(directory,"external"),process.platform==="win32"?"junction":"dir");
    syncHosting([{projectId:metered.projectId,until:expired}]);
    assert.throws(()=>assertProjectRunnable(directory),/使用期/);
    const server=createServer((_,res)=>{
      void exportExpiredWorkspace(metered.projectId,res).catch(()=>{
        if(res.headersSent)res.destroy();
        else res.writeHead(403).end();
      });
    });
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    try {
      const address=server.address();
      assert.ok(address && typeof address==="object");
      const url=`http://127.0.0.1:${address.port}/`;
      const response=await fetch(url);
      assert.equal(response.status,200);
      const zip=Buffer.from(await response.arrayBuffer());
      assert.equal(zip.subarray(0,2).toString(),"PK");
      assert.ok(zip.includes("report.txt") && zip.includes("retained content"));
      assert.ok(!zip.includes(".secret") && !zip.includes(".pi/") && !zip.includes("external.txt"));
      syncHosting([{projectId:metered.projectId,until:new Date(Date.now()+60000).toISOString()}]);
      assertProjectRunnable(directory);
      assert.equal((await fetch(url)).status,403);
    }finally{server.closeAllConnections();server.close();}
  },
);
