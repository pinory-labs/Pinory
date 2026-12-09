import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { BotDiskFiles, botFilesRoot } from "./disk-files.ts";
import { migrateBotPayloads } from "./disk-migration.ts";
import {
  botConversationSchema,
  botDirectoryStorageSchema,
  botFilesSchema,
  botFileMaintenanceSchema,
  botHostStorageSchema,
  botOutputRetentionSchema,
  botPromptContextSchema,
  botReferenceSchema,
  botRetainedStorageSchema,
  botRunFileGroupsSchema,
  botRuntimeRetentionSchema,
  botSchema,
  botWorkspaceSchema,
} from "./schema.ts";

test("merging previous Bot storage preserves the engineering tree, attachment data and opt-out", t => {
  const db = new DatabaseSync(":memory:");
  const disk = new BotDiskFiles(botFilesRoot(":memory:"));
  t.after(() => { db.close(); disk.closeMemory(); });
  db.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE projects(id TEXT PRIMARY KEY);
    CREATE TABLE project_agents(id TEXT PRIMARY KEY);
    INSERT INTO projects VALUES('project');
    INSERT INTO project_agents VALUES('agent');
    ${botSchema}
    CREATE TABLE bot_deleted_conversations (bot_id TEXT,caller_id TEXT,conversation_id TEXT);
    ALTER TABLE bot_runs ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE bot_runs ADD COLUMN usage_pending INTEGER NOT NULL DEFAULT 0;
    ${botFilesSchema}
    ${botReferenceSchema}
    ${botConversationSchema}
    ${botOutputRetentionSchema}
    ${botFileMaintenanceSchema}
    ${botPromptContextSchema}
    ${botHostStorageSchema}
    ${botWorkspaceSchema}
    INSERT INTO bots(id,project_id,agent_id,owner_id,name,description,created_at,prompt_attachment_mib,workspace_mib)
      VALUES('bot','project','agent','owner','Bot','',0,0,24);
    INSERT INTO bot_versions(bot_id,digest,manifest,created_at) VALUES('bot','version','{}',0);
    INSERT INTO bot_runs(id,bot_id,digest,caller_id,conversation_id,request_id,request_hash,status,created_at,updated_at)
      VALUES('run','bot','version','caller','conversation','request','hash','completed',0,0);
    INSERT INTO bot_workspaces VALUES('run','bot','caller','conversation','run',40,520);
    INSERT INTO bot_workspace_entries VALUES('run','file.txt','sha',8,0,X'6162636465666768');
    INSERT INTO bot_run_files VALUES('run','output',0,'delivery.zip',X'1234');
    INSERT INTO bot_run_files VALUES('run','input',0,'input.txt',X'5678');
    INSERT INTO bot_reference_files VALUES('bot','reference',X'9876');
    INSERT INTO bot_host_storage VALUES(1,12,64);
  `);
  const attachment = JSON.stringify([{ type: "text", text: "附件" }]);
  const bytes = Buffer.byteLength(attachment);
  db.prepare("INSERT INTO bot_prompt_attachments(run_id,expires_at,bytes,blocks,bot_id) VALUES('run',30,?,?,'bot')")
    .run(bytes, attachment);

  db.exec(botRetainedStorageSchema);
  assert.deepEqual(db.prepare(`SELECT content FROM bot_retained_items
    WHERE kind='workspace' AND group_id='run' AND name='file.txt'`).get()?.content, new Uint8Array(Buffer.from("abcdefgh")));
  assert.equal(db.prepare(`SELECT CAST(content AS TEXT) AS payload FROM bot_retained_items
    WHERE kind='history' AND group_id='run'`).get()?.payload, attachment);
  const bot = db.prepare("SELECT retained_mib,retain_history,retained_bytes FROM bots").get()!;
  assert.deepEqual({ ...bot }, { retained_mib: 24, retain_history: 0, retained_bytes: 520 + bytes });
  assert.equal(db.prepare("SELECT bytes FROM bot_file_usage").get()?.bytes, 524 + bytes);
  assert.equal(db.prepare("SELECT retention_days FROM bot_host_storage").get()?.retention_days, 12);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  db.prepare("UPDATE bot_retained_items SET sha=? WHERE kind='workspace'")
    .run(createHash("sha256").update("abcdefgh").digest("hex"));
  disk.transaction(() => {
    db.exec("BEGIN IMMEDIATE");
    db.exec(botDirectoryStorageSchema);
    migrateBotPayloads(db, disk);
    db.exec("COMMIT");
  });
  const priorKeys = db.prepare("SELECT direction,storage_key FROM bot_run_files ORDER BY direction").all();
  db.exec(botRunFileGroupsSchema);
  const retainedKeys = db.prepare("SELECT kind,storage_key FROM bot_retained_groups ORDER BY kind").all();
  db.exec(botRuntimeRetentionSchema);
  assert.deepEqual(db.prepare("SELECT kind,storage_key FROM bot_retained_groups ORDER BY kind").all(), retainedKeys);
  assert.equal(db.prepare("SELECT workspace_tree FROM bot_retained_groups WHERE kind='workspace'").get()?.workspace_tree, "work");
  assert.deepEqual(db.prepare("SELECT direction,storage_key FROM bot_run_file_groups ORDER BY direction").all(), priorKeys);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='bot_run_files'").get(), undefined);
  assert.deepEqual(JSON.parse(String(db.prepare("SELECT result FROM bot_runs WHERE id='run'").get()?.result)).files,
    [{ index: 0, name: "delivery.zip", size: 2 }]);
  const read = (table: string, condition: string, name: string, length: number) =>
    disk.read(String(db.prepare(`SELECT storage_key FROM ${table} WHERE ${condition}`).get()?.storage_key), name, length);
  assert.equal(read("bot_retained_groups", "kind='workspace'", "file.txt", 8).toString(), "abcdefgh");
  assert.equal(read("bot_retained_groups", "kind='history'", "data", bytes).toString(), attachment);
  assert.equal(read("bot_run_file_groups", "direction='input'", "0", 2).toString("hex"), "5678");
  assert.equal(read("bot_run_file_groups", "direction='output'", "0", 2).toString("hex"), "1234");
  assert.equal(read("bot_reference_files", "bot_id='bot'", "data", 2).toString("hex"), "9876");
  for (const table of ["bot_retained_items", "bot_run_file_groups", "bot_reference_files"]) {
    assert.ok(!db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.type === "BLOB"));
    assert.equal(db.prepare("SELECT 1 FROM sqlite_schema WHERE name=?").get(table + "_legacy"), undefined);
  }
  assert.equal(db.prepare("SELECT bytes FROM bot_file_usage").get()?.bytes, 524 + bytes);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});
