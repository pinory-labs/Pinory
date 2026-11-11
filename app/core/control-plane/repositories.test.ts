import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openControlPlane } from "./index.ts";

// Fixture assembly only. Production uses a single indexed mutation per share.
function updateFixture(shares: import('./shares.ts').ShareRepository, path: string, update: (items: import('../../shared/workspace-access.ts').SharedWorkspaceResource[]) => unknown) {
  const items = shares.owned(path), previous = new Set(items.map(item => item.id));
  update(items);
  for (const item of items) { shares.mutate(path, item.id, () => item); previous.delete(item.id); }
  for (const id of previous) shares.mutate(path, id, () => undefined);
}

test("control repositories preserve identities, enforce unique paths and roll back complete changes", t => {
  const plane = openControlPlane(":memory:"); t.after(() => plane.database.close());
  const { database, projects, policies, shares } = plane;
  const a = projects.create({ id: "a", name: "A", path: join(tmpdir(), "control-a"), summary: "" });
  const b = projects.create({ id: "b", name: "B", path: join(tmpdir(), "control-b"), summary: "" });
  assert.throws(() => projects.create({ id: "duplicate", name: "Copy", path: a.path, summary: "" }), /UNIQUE/);
  assert.equal(projects.list().length, 2);
  assert.throws(() => database.transaction(() => {
    projects.update(a.id, { name: "Should roll back" });
    policies.replace(b.id, { "app.test": { network: "deny" } });
    throw new Error("abort");
  }), /abort/);
  assert.equal(projects.find(a.id)!.name, "A");
  assert.deepEqual(policies.read(b.id), {});
  updateFixture(shares, a.path, items => items.push({ id: "share-a", name: "Shared", path: join(a.path, "public"), type: "folder",
    rootIdentity: "fixture", revision: 1, updatedAt: Date.now(), participants: [{ projectId: b.id, projectPath: b.path, access: "read", state: "accepted" as const }] }));
  const moved = projects.update(b.id, { path: join(tmpdir(), "control-b-moved"), name: "Moved" });
  assert.equal(moved.assistantId, b.assistantId);
  assert.equal(moved.ownerId, a.ownerId);
  assert.equal(shares.find("share-a")!.resource.participants[0]!.projectPath, moved.path);
  assert.equal(shares.list(b.path).length, 0);
  assert.equal(shares.list(moved.path).length, 1);
  projects.remove(moved.id);
  assert.deepEqual(shares.find("share-a")!.resource.participants, []);
  projects.remove(a.id);
  assert.equal(shares.find("share-a"), undefined);
  database.checkIntegrity();
});

test("share indexing isolates sources, paginates and never rewrites unchanged rows", t => {
  const plane = openControlPlane(":memory:"); t.after(() => plane.database.close());
  const { database, projects, shares } = plane;
  const records = ["a", "b", "c", "outsider"].map(id => projects.create({ id, name: id, path: join(tmpdir(), "shares-" + id), summary: "" }));
  for (const owner of records.slice(0, 2)) updateFixture(shares, owner.path, items => {
    for (let i = 0; i < 3; i++) items.push({ id: `${owner.id}-${i}`, name: `${owner.id} ${i}`, path: join(owner.path, String(i)), type: "folder",
      rootIdentity: "fixture", revision: 1, updatedAt: 1, participants: [{ projectId: "c", projectPath: records[2]!.path, access: "edit", state: "accepted" as const }] });
  });
  assert.equal(shares.list(records[3]!.path).length, 0);
  assert.deepEqual(shares.list(records[2]!.path, { offset: 2, limit: 2 }).map(item => item.id), ["a-2", "b-0"]);
  database.sql.exec(`CREATE TRIGGER protect_unchanged BEFORE UPDATE ON shares WHEN OLD.id='a-1' BEGIN SELECT RAISE(ABORT,'rewritten'); END`);
  updateFixture(shares, records[0]!.path, items => { items[0]!.name = "Updated"; });
  assert.equal(shares.find("a-0")!.resource.name, "Updated");
  assert.throws(() => updateFixture(shares, records[1]!.path, items => { items[0]!.id = "a-0"; }), /来源项目/);
  assert.equal(shares.owned(records[1]!.path).length, 3);
  updateFixture(shares, records[0]!.path, items => { items.splice(0, 1); });
  assert.equal(shares.list(records[2]!.path).length, 5);
});

test("hundreds of share sources use project indexes and hydrate only the requested page", t => {
  const plane = openControlPlane(":memory:"); t.after(() => plane.database.close());
  const { database, projects, shares } = plane;
  const recipient = projects.create({ id: "recipient", name: "Recipient", path: join(tmpdir(), "scale-recipient"), summary: "" });
  const expected: string[] = [];
  database.transaction(() => {
    for (let source = 0; source < 300; source++) {
      const owner = projects.create({ id: `source-${source}`, name: `Source ${source}`, path: join(tmpdir(), `scale-source-${source}`), summary: "" });
      updateFixture(shares, owner.path, items => {
        for (let index = 0; index < 10; index++) {
          const id = `${owner.id}-${index}`;
          if (source % 3 === 0) expected.push(id);
          items.push({ id, name: id, path: join(owner.path, String(index)), type: "folder", rootIdentity: "fixture",
            revision: 1, updatedAt: 1, participants: source % 3 === 0 ? [{ projectId: recipient.id, projectPath: recipient.path, access: "read", state: "accepted" as const }] : [] });
        }
      });
    }
  });
  const prepare = database.sql.prepare.bind(database.sql);
  const queries: string[] = [];
  const observer = t.mock.method(database.sql, "prepare", (query: string) => { queries.push(query); return prepare(query); });
  const page = shares.list(recipient.path, { offset: 400, limit: 25 });
  observer.mock.restore();
  assert.deepEqual(page.map(item => item.id), expected.sort().slice(400, 425));
  assert.ok(page.every(item => item.participants.length === 1 && item.participants[0]!.projectId === recipient.id));
  const query = queries.find(item => item.startsWith("SELECT s.*"))!;
  const plan = prepare("EXPLAIN QUERY PLAN " + query).all(recipient.id, recipient.id, 25, 400).map(row => String(row.detail)).join("\n");
  assert.match(plan, /shares_owner/);
  assert.match(plan, /shares_recipient/);
  assert.doesNotMatch(plan, /SCAN s\b/);
  assert.equal(shares.list(recipient.path).length, 1000);
  database.checkIntegrity();
});

test("schema mismatches fail closed and durable databases reopen with the same identity", t => {
  const root = mkdtempSync(join(tmpdir(), "pinory-control-schema-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, "control.sqlite");
  const first = openControlPlane(file), id = first.identity.instanceId;
  first.database.close();
  const second = openControlPlane(file);
  assert.equal(second.identity.instanceId, id); second.database.close();
  const raw = new DatabaseSync(file);
  raw.exec("UPDATE schema_migrations SET checksum='tampered'"); raw.close();
  assert.throws(() => openControlPlane(file), /checksum/);
});

test("audit failure reports diagnostics without undoing an allowed metadata operation", t => {
  const plane = openControlPlane(":memory:"); t.after(() => plane.database.close());
  const diagnostic = t.mock.method(console, "error", () => {});
  plane.database.sql.exec("CREATE TRIGGER break_audit BEFORE INSERT ON control_audit BEGIN SELECT RAISE(ABORT,'audit unavailable'); END");
  const project = plane.projects.create({ id: "allowed", name: "Allowed", path: join(tmpdir(), "audit-allowed"), summary: "" });
  assert.equal(plane.projects.find(project.id)!.name, "Allowed");
  assert.equal(diagnostic.mock.callCount(), 1);
});
