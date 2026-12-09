import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import type { BotDiskFiles } from "./disk-files.ts";
import { botWorkSegments } from "./workspace-contract.ts";

function bytes(content: SQLOutputValue) {
  if (!(content instanceof Uint8Array)) throw new Error("Bot legacy payload is missing");
  return content;
}

/** Convert old BLOBs before publishing the new schema version. An interrupted upgrade is retriable. */
export function migrateBotPayloads(db: DatabaseSync, disk: BotDiskFiles) {
  const runs = db.prepare("SELECT DISTINCT run_id,direction FROM bot_run_files_legacy");
  const files = db.prepare("SELECT position,name,content FROM bot_run_files_legacy WHERE run_id=? AND direction=? ORDER BY position");
  const insert = db.prepare("INSERT INTO bot_run_files VALUES(?,?,?,?,?,?)");
  for (const { run_id, direction } of runs.iterate()) {
    const rows = files.all(run_id, direction);
    const key = disk.write(direction === "input" ? "input" : "output", rows.map(row => ({
      name: String(row.position), content: bytes(row.content),
    })));
    for (const row of rows) insert.run(run_id, direction, row.position, row.name, bytes(row.content).length, key);
  }
  const refs = db.prepare("INSERT INTO bot_reference_files VALUES(?,?,?,?)");
  for (const row of db.prepare("SELECT * FROM bot_reference_files_legacy").iterate()) {
    const content = bytes(row.content);
    refs.run(row.bot_id, row.digest, content.length, disk.write("reference", [{ name: "data", content }]));
  }
  const store = db.prepare("UPDATE bot_retained_groups SET storage_key=? WHERE kind=? AND id=?");
  const items = db.prepare("SELECT name,sha,content,executable FROM bot_retained_items_legacy WHERE kind=? AND group_id=? ORDER BY name");
  for (const { kind, id } of db.prepare("SELECT kind,id FROM bot_retained_groups").all()) {
    const group = String(kind) === "history" ? "history" : "workspace";
    const key = disk.write(group, (function* () {
      for (const row of items.iterate(kind, id)) {
        if (group === "history") yield { name: "data", content: bytes(row.content) };
        else {
          const name = botWorkSegments(String(row.name)).join("/");
          yield row.sha === null ? { name, directory: true as const } : { name, content: bytes(row.content), executable: row.executable === 1 };
        }
      }
    })());
    store.run(key, kind, id);
  }
  db.exec(`INSERT INTO bot_retained_items SELECT kind,group_id,name,sha,size,executable
    FROM bot_retained_items_legacy WHERE kind='workspace';
    DROP TABLE bot_run_files_legacy;
    DROP TABLE bot_retained_items_legacy;
    DROP TABLE bot_reference_files_legacy;`);
}
