import { readdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const root = fileURLToPath(new URL("../", import.meta.url));
const files = [];
function collect(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || ["node_modules", "vendor"].includes(entry.name) || entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) collect(path);
    else if (/\.test\.(ts|mjs)$/.test(entry.name)) files.push(path);
  }
}
for (const directory of ["app", "resources"]) collect(resolve(root, directory));
files.sort();
console.log(`Running ${files.length} test files`);
const testData = mkdtempSync(join(tmpdir(), "pinory-test-data-"));
const child = spawn(process.execPath, ["--test", "--test-concurrency=4", ...files], {
  cwd: root, stdio: "inherit",
  env: { ...process.env, PINORY_HOME: join(testData, "home"), PINORY_RUNTIME_HOME: join(testData, "runtime-home"), PINORY_CACHE_DIR: join(testData, "cache") }
});
child.on("error", error => { console.error(error); process.exitCode = 1; });
child.on("close", code => {
  rmSync(testData, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  process.exitCode = code ?? 1;
});
