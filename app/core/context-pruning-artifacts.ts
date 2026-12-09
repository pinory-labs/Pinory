import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openResultDirectory } from "./project-temp-results.ts";
import { resultDay, resultDirectory, resultRetention } from "./project-temp-layout.ts";

/** Content-addressed copies of text omitted from model requests, regenerated as needed. */
export async function archiveHistoricalToolText(cwd: string, text: string): Promise<string> {
  const hash = createHash("sha256").update(text).digest("hex");
  const name = `tool-result-${hash}.txt`, artifactPath = `${resultDirectory("tool-results")}/${name}`;
  const directory = openResultDirectory(cwd, "tool-results", true);
  try {
    const file = join(directory.path, name);
    let handle;
    try {
      // A nearly expired copy is published afresh rather than handing the next turn a stale path.
      const st = await lstat(file);
      if (st.isFile() && st.nlink === 1 && st.size === Buffer.byteLength(text) && st.mtimeMs > Date.now() - (resultRetention - resultDay)) {
        handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        const opened = await handle.stat();
        if (opened.ino === st.ino && opened.dev === st.dev && opened.size === st.size && await handle.readFile("utf8") === text) return artifactPath;
      }
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    finally { await handle?.close(); }
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      directory.verify();
      await writeFile(temporary, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
      directory.verify();
      await rename(temporary, file);
    } finally { directory.verify(); await unlink(temporary).catch(() => {}); }
    return artifactPath;
  } finally { directory.close(); }
}
