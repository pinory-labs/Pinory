import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

/** Content-addressed copies of text omitted from model requests, regenerated as needed. */
export async function archiveHistoricalToolText(cwd: string, text: string): Promise<string> {
  const hash = createHash("sha256").update(text).digest("hex");
  const artifactPath = `.pi/tmp/tool-results/tool-result-${hash}.txt`;
  const file = resolve(cwd, artifactPath);
  try {
    if (await readFile(file, "utf8") === text) return artifactPath;
  } catch { /* Missing or unreadable copies are recreated from session history. */ }
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => {});
  }
  return artifactPath;
}
