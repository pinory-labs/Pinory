import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unavailablePreparedArtifact } from "./task-supervisor.ts";

test("prepared artifact preflight catches missing, changed and incomplete generations", () => {
  const root = mkdtempSync(join(tmpdir(), "pinory-artifact-")), token = randomUUID(), fingerprint = "a".repeat(64);
  const source = join(root, "package"), dependencies = join(root, "node_modules");
  const mounts = [{ source, preparedArtifact: { token, fingerprint } }, { source: dependencies, preparedArtifact: { token } }];
  const filesystem = { statSync, readFileSync };
  try {
    assert.equal(unavailablePreparedArtifact(mounts, filesystem), token);
    mkdirSync(source); mkdirSync(dependencies);
    writeFileSync(join(source, ".pinory-package-ready"), fingerprint);
    assert.equal(unavailablePreparedArtifact(mounts, filesystem), undefined);
    writeFileSync(join(source, ".pinory-package-ready"), "b".repeat(64));
    assert.equal(unavailablePreparedArtifact(mounts, filesystem), token);
    writeFileSync(join(source, ".pinory-package-ready"), fingerprint);
    rmSync(dependencies, { recursive: true });
    assert.equal(unavailablePreparedArtifact(mounts, filesystem), token);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("unreceipted mounts do not acquire an installation requirement", () => {
  assert.equal(unavailablePreparedArtifact([{ source: "/ordinary-project" }], {
    statSync() { throw new Error("must not probe"); }, readFileSync() { throw new Error("must not read"); }
  }), undefined);
});

test("artifact preflight rejects invalid host receipts", () => {
  const filesystem = { statSync, readFileSync };
  assert.throws(() => unavailablePreparedArtifact([{ source: "/package", preparedArtifact: { token: "invalid" } }], filesystem), /Invalid prepared artifact/);
  assert.throws(() => unavailablePreparedArtifact([{ source: "/package", preparedArtifact: { token: randomUUID(), fingerprint: "not-a-hash" } }], filesystem), /Invalid prepared artifact/);
});
