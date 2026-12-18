import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [destination, check] = process.argv.slice(2);
if (!destination || check && check !== "--check") throw new Error("Expected account service root [--check]");
const directory = resolve(destination, "src/contracts");
const runtime = fileURLToPath(new URL("../resources/extension-runtime/", import.meta.url));
if (!check) await mkdir(directory, { recursive: true });
for (const name of ["download-sources.mjs", "download-sources.json", "download-sources.d.mts"]) {
  const expected = await readFile(join(runtime, name));
  const target = join(directory, name);
  if (check) {
    if (!(await readFile(target)).equals(expected)) throw new Error(`Account service contract differs: ${name}`);
  } else await writeFile(target, expected);
}
