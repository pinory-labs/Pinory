import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { createHash } from "node:crypto";
import { botPoolRetirementPathSchema, botPoolRetirementSchema } from "./schema.ts";
import { BotPoolRetirement } from "./pool-retirement.ts";

function poolDatabase() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE projects(id TEXT PRIMARY KEY,path TEXT NOT NULL) STRICT;
    CREATE TABLE bots(id TEXT PRIMARY KEY,project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE) STRICT;
  `);
  sql.exec(botPoolRetirementSchema);
  return sql;
}

test("migration 47 retains the path and revision of a queued migration 46 cleanup", t => {
  const sql = poolDatabase();
  t.after(() => sql.close());
  assert.equal(createHash("sha256").update(botPoolRetirementSchema).digest("hex"),
    "d3ab519116604d025844df26da817bceaf8f0018d4032933cd4a194248cfe853");
  sql.exec(`INSERT INTO projects VALUES('p','/projects/p');
    INSERT INTO bot_pool_retirements VALUES('p','pending');`);
  sql.exec(botPoolRetirementPathSchema);
  sql.exec("DELETE FROM projects");
  assert.deepEqual({ ...sql.prepare("SELECT * FROM bot_pool_retirements").get() },
    { project_id: "p", project_path: "/projects/p", revision: "pending" });
  assert.deepEqual(sql.prepare("PRAGMA foreign_key_check").all(), []);
});

test("project deletion records the pool before cascading to its Bots", t => {
  const sql = poolDatabase();
  t.after(() => sql.close());
  sql.exec(botPoolRetirementPathSchema);
  sql.exec(`INSERT INTO projects VALUES('p','/projects/p'),('empty','/projects/empty');
    INSERT INTO bots VALUES('one','p'),('two','p');
    DELETE FROM projects;`);
  assert.deepEqual(sql.prepare("SELECT project_path FROM bot_pool_retirements").all().map(row => row.project_path), ["/projects/p"]);
});

test("a removed project's Bot pool remains discoverable until retirement finishes", async () => {
  const sql = poolDatabase();
  sql.exec(botPoolRetirementPathSchema);
  const project = "/projects/removed";
  sql.prepare("INSERT INTO projects VALUES(?,?)").run("project-id", project);
  sql.prepare("INSERT INTO bots VALUES(?,?)").run("bot-id", "project-id");

  const removed: string[] = [];
  const retirement = new BotPoolRetirement(() => sql, async path => { removed.push(path); });
  try {
    sql.prepare("DELETE FROM bots WHERE id=?").run("bot-id");
    sql.prepare("DELETE FROM projects WHERE id=?").run("project-id");

    await retirement.request();

    assert.deepEqual(removed, [project]);
    assert.equal(sql.prepare("SELECT count(*) AS count FROM bot_pool_retirements").get()?.count, 0);
  } finally {
    await retirement.stop();
    sql.close();
  }
});
