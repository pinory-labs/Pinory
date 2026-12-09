import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathKey } from "../path-utils.ts";
import { openControlPlane } from "./index.ts";
import { projectComputeLimit, setProjectComputeLimit } from "./project-compute-limits.ts";

test("managed limits survive restart and cannot be bypassed by moving the project or switching execution mode", () => {
  const temp = mkdtempSync(join(tmpdir(), "pinory-compute-limits-"));
  const file = join(temp, "control.sqlite"), path = join(temp, "project");
  const key = { id: "isolated", pathKey: pathKey(path) };
  const budget = { cpuCores: 1.5, memoryBytes: 512 * 1024 ** 2 };
  let db = openControlPlane(file);
  try {
    db.projects.create({ id: key.id, name: "Test", path, summary: "", executionMode: "project-isolated" });
    setProjectComputeLimit(db.database, key, budget);
    db.database.close();
    db = openControlPlane(file);
    assert.deepEqual(projectComputeLimit(db.database, key.pathKey), budget);
    assert.throws(() => db.projects.update(key.id, { executionMode: "host-unrestricted" }), /请先取消/);
    assert.throws(() => db.projects.update(key.id, { path: join(temp, "other") }), /请先取消/);
    db.projects.remove(key.id);
    assert.equal(projectComputeLimit(db.database, key.pathKey), undefined);
    assert.equal(db.database.sql.prepare("SELECT * FROM project_compute_limits").all().length, 0);
  } finally {
    db.database.close();
    rmSync(temp, { recursive: true, force: true });
  }
});
