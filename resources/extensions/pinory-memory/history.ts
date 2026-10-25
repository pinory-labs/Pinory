import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, stat, mkdir, open } from "node:fs/promises";
import { join, resolve } from "node:path";
import { locked, projectPathKey } from "./store.ts";

export function terms(input: string, includeCharacters = false): string[] {
  const pieces = input.toLowerCase().match(/[\p{Script=Han}]+|[\p{L}\p{N}_-]+/gu) ?? [];
  return [...new Set(pieces.flatMap(piece => /\p{Script=Han}/u.test(piece)
    ? [...piece].flatMap((c, i, chars) => i + 1 < chars.length ? (includeCharacters ? [c, c + chars[i + 1]] : [c + chars[i + 1]]) : includeCharacters || chars.length === 1 ? [c] : []) : [piece]))];
}
async function* files(dir: string): AsyncGenerator<string> {
  let entries; try { entries = await readdir(dir, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  for (const item of entries) {
    if (item.isSymbolicLink()) continue;
    const file = join(dir, item.name);
    if (item.isDirectory()) yield* files(file); else if (item.name.endsWith(".jsonl")) yield file;
  }
}
const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
function dbAt(dir: string) {
  const db = new DatabaseSync(join(dir, "history.sqlite"));
  try {
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;");
  if ((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version !== 3) {
    db.exec("DROP TABLE IF EXISTS sources; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS search; PRAGMA user_version=3;");
  }
  db.exec(`CREATE TABLE IF NOT EXISTS sources(path TEXT PRIMARY KEY, size INTEGER, offset INTEGER, line INTEGER, identity TEXT, mtime REAL, head TEXT, tail TEXT);
    CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, source TEXT, session TEXT, line INTEGER, role TEXT, content TEXT);
    CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(id UNINDEXED, tokens, tokenize='unicode61');`);
  return db;
  } catch (error) { db.close(); throw error; }
}
type SourceRow = { size: number; offset: number; line: number; identity: string; mtime: number; head: string; tail: string };
async function checkpoint(file: string, offset: number, tail: boolean) {
  const handle = await open(file, "r");
  try { return hash(await readBytes(handle, tail ? Math.max(0, offset - 4096) : 0, Math.min(offset, 4096))); }
  finally { await handle.close(); }
}
async function readBytes(handle: Awaited<ReturnType<typeof open>>, start: number, length: number) {
  const buffer = Buffer.alloc(length); let offset = 0;
  while (offset < length) {
    const { bytesRead } = await handle.read(buffer, offset, length - offset, start + offset);
    if (!bytesRead) break;
    offset += bytesRead;
  }
  return buffer.subarray(0, offset);
}
/** Byte offsets only commit complete lines; interrupted writes are retried next time. */
export async function indexHistory(dir: string, sessions: string, projectDir: string, signal?: AbortSignal) {
  await mkdir(dir, { recursive: true });
  return locked(join(dir, "history"), async () => {
    const db = dbAt(dir); let indexed = 0; const seen = new Set<string>();
    const remove = (file: string) => {
      db.prepare("DELETE FROM search WHERE id IN (SELECT id FROM messages WHERE source=?)").run(file);
      db.prepare("DELETE FROM messages WHERE source=?").run(file);
    };
    try {
      for await (const file of files(sessions)) {
        signal?.throwIfAborted();
        let handle, header: any;
        try { handle = await open(file, "r"); header = JSON.parse((await readBytes(handle, 0, 16_384)).toString("utf8").split("\n")[0]!); } catch (error) {
          if (error instanceof SyntaxError || ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
          throw error;
        } finally { await handle?.close(); }
        if (!header || header.type !== "session" || typeof header.cwd !== "string" || projectPathKey(resolve(header.cwd)) !== projectPathKey(resolve(projectDir))) continue;
        seen.add(file); const info = await stat(file), identity = hash(JSON.stringify(header));
        const old = db.prepare("SELECT * FROM sources WHERE path=?").get(file) as SourceRow | undefined;
        if (old?.size === info.size && old.mtime === info.mtimeMs && old.identity === identity) continue;
        const append = old && info.size > old.size && old.identity === identity
          && old.head === await checkpoint(file, old.offset, false) && old.tail === await checkpoint(file, old.offset, true);
        let offset = append ? old.offset : 0, line = append ? old.line : 0;
        db.exec("BEGIN IMMEDIATE");
        try {
          if (!append) remove(file);
          if (info.size > offset) {
            const input = createReadStream(file, { start: offset, end: info.size - 1 }); let carry = Buffer.alloc(0);
            try { for await (const part of input) {
              signal?.throwIfAborted(); carry = Buffer.concat([carry, part as Buffer]); let end: number;
              while ((end = carry.indexOf(10)) >= 0) {
                const raw = carry.subarray(0, end).toString("utf8"); offset += end + 1; line++; carry = carry.subarray(end + 1);
                let record; try { record = JSON.parse(raw); } catch { continue; }
                const message = record.type === "message" ? record.message : undefined;
                if (!message || !["user", "assistant", "toolResult"].includes(message.role)) continue;
                const content = typeof message.content === "string" ? message.content : Array.isArray(message.content) ? message.content.filter((part: any) => part.type === "text").map((part: any) => part.text).join("\n") : "";
                if (!content.trim()) continue;
                const id = file + ":" + line;
                db.prepare("INSERT INTO messages VALUES(?,?,?,?,?,?)").run(id, file, String(header.id ?? file), line, message.role, content);
                db.prepare("INSERT INTO search VALUES(?,?)").run(id, terms(content, true).join(" ")); indexed++;
              }
              if (carry.length > 16_000_000) throw new Error("单条历史记录过大，无法建立索引");
            } } finally { input.destroy(); }
          }
          db.prepare("INSERT OR REPLACE INTO sources VALUES(?,?,?,?,?,?,?,?)").run(file, info.size, offset, line, identity, info.mtimeMs, await checkpoint(file, offset, false), await checkpoint(file, offset, true));
          db.exec("COMMIT");
        } catch (error) { db.exec("ROLLBACK"); throw error; }
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const item of db.prepare("SELECT path FROM sources").all() as { path: string }[]) if (!seen.has(item.path)) { remove(item.path); db.prepare("DELETE FROM sources WHERE path=?").run(item.path); }
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
      return indexed;
    } finally { db.close(); }
  }, signal);
}
export async function searchHistory(dir: string, query: string, limit = 5) {
  if (query.length > 500) throw new Error("检索词过长");
  const tokens = terms(query).slice(0, 16); if (!tokens.length) return [];
  await mkdir(dir, { recursive: true }); const db = dbAt(dir);
  try {
    const rows = db.prepare(`SELECT m.session,m.source,m.line,m.role,m.content FROM search s JOIN messages m ON m.id=s.id WHERE search MATCH ? ORDER BY rank LIMIT ?`)
      .all(tokens.map(word => '"' + word.replace(/"/g, '""') + '"').join(" OR "), Number.isFinite(limit) ? Math.max(1, Math.min(10, Math.floor(limit))) : 5) as {session: string; source: string; line: number; role: string; content: string}[];
    return rows.map(row => { const hits = tokens.map(token => row.content.toLowerCase().indexOf(token)).filter(at => at >= 0); const at = hits.length ? Math.min(...hits) : 0; const start = Math.max(0, at - 160); return { ...row, content: row.content.slice(start, start + 1200), truncated: row.content.length > 1200 }; });
  } finally { db.close(); }
}
