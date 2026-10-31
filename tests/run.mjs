import { readdirSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { verificationTemp, isolatedEnvironment } from "./verification/context.mjs";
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
for (const directory of ["app", "tests"]) collect(resolve(root, directory));
files.sort();
const concurrency = Number(process.env.PINORY_TEST_CONCURRENCY ?? 4);
if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32)
  throw new Error("PINORY_TEST_CONCURRENCY must be an integer from 1 to 32");
// Real browsers and container engines share finite host resources. Keep their
// integration tests out of the parallel unit-test pool; concurrency inside each
// scenario still verifies independent callers and shared runtime ownership.
const integration = files.filter(file => /\.integration\.test\.(ts|mjs)$/.test(file));
const ordinary = files.filter(file => !integration.includes(file));
for (const [label, group, workers] of [["unit", ordinary, concurrency], ["integration", integration, 1]]) {
  if (!group.length) continue;
  console.log(`Running ${group.length} ${label} test files (concurrency ${workers})`);
  const testData = mkdtempSync(join(verificationTemp(), "pinory-test-data-"));
  try {
    const code = await new Promise((resolveCode, reject) => {
      const child = spawn(process.execPath, ["--test", `--test-concurrency=${workers}`, ...group], {
        cwd: root, stdio: "inherit", env: isolatedEnvironment(testData)
      });
      child.once("error", reject);
      child.once("close", code => resolveCode(code ?? 1));
    });
    if (code !== 0) process.exitCode = 1;
  } catch (error) { console.error(error); process.exitCode = 1; }
  finally {
    try { rmSync(testData, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
    catch (error) { console.error(error); process.exitCode = 1; }
  }
}
