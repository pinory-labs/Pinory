import { readdirSync, mkdtempSync, rmSync } from "node:fs";
import { relative, resolve, join } from "node:path";
import { verificationTemp, isolatedEnvironment } from "./verification/context.mjs";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const root = fileURLToPath(new URL("../", import.meta.url));
const files = [];
const arguments_ = process.argv.slice(2);
if (arguments_.some(argument => argument === "--help" || argument === "-h")) {
  console.log("Usage: pnpm test [test-file-substring ...] [--test-name-pattern=pattern]");
  console.log("With no arguments, all unit and integration test files run.");
  process.exit(0);
}

const optionValues = new Set(["--test-name-pattern", "--test-reporter", "--test-timeout"]);
const testOptions = [];
const selectors = [];
for (let index = 0; index < arguments_.length; index++) {
  const argument = arguments_[index];
  if (optionValues.has(argument)) {
    const value = arguments_[++index];
    if (!value || value.startsWith("-")) throw new Error(`Missing value for ${argument}`);
    testOptions.push(argument, value);
  } else if (argument.startsWith("-")) testOptions.push(argument);
  else selectors.push(argument.replaceAll("\\", "/").replace(/^\.\//, ""));
}
function collect(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || ["node_modules", "vendor"].includes(entry.name) || entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) collect(path);
    else if (/\.test\.(ts|mjs)$/.test(entry.name)) files.push(path);
  }
}
for (const directory of ["app", "resources", "tests"]) collect(resolve(root, directory));
files.sort();
if (selectors.length) {
  const selected = files.filter(file => {
    const relativePath = relative(root, file).replaceAll("\\", "/");
    return selectors.some(selector => relativePath === selector || relativePath.endsWith("/" + selector) || relativePath.includes(selector));
  });
  if (!selected.length) throw new Error(`No test files matched: ${selectors.join(", ")}`);
  files.splice(0, files.length, ...selected);
}
const concurrency = Number(process.env.PINORY_TEST_CONCURRENCY ?? 4);
if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32)
  throw new Error("PINORY_TEST_CONCURRENCY must be an integer from 1 to 32");
// Real browsers and container engines share finite host resources. Keep their
// integration tests out of the parallel unit-test pool; concurrency inside each
// scenario still verifies independent callers and shared runtime ownership.
const integration = files.filter(file => /\.integration\.test\.(ts|mjs)$/.test(file));
const ordinary = files.filter(file => !integration.includes(file));
let activeChild;
let requestedSignal;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    requestedSignal ??= signal;
    try { activeChild?.kill(signal); } catch { /* The test runner may have exited already. */ }
  });
}
for (const [label, group, workers] of [["unit", ordinary, concurrency], ["integration", integration, 1]]) {
  if (!group.length || requestedSignal) continue;
  console.log(`Running ${group.length} ${label} test files (concurrency ${workers})`);
  const testData = mkdtempSync(join(verificationTemp(), "pinory-test-data-"));
  try {
    const code = await new Promise((resolveCode, reject) => {
      const child = spawn(process.execPath, ["--import", new URL("./fixtures/control-plane-cleanup.mjs", import.meta.url).href, ...testOptions, "--test", `--test-concurrency=${workers}`, ...group], {
        cwd: root, stdio: "inherit", env: { ...isolatedEnvironment(testData), PINORY_TEST_ROOT: testData }
      });
      activeChild = child;
      child.once("error", reject);
      child.once("close", code => {
        if (activeChild === child) activeChild = undefined;
        resolveCode(code ?? 1);
      });
    });
    if (code !== 0) process.exitCode = 1;
  } catch (error) { console.error(error); process.exitCode = 1; }
  finally {
    try { rmSync(testData, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
    catch (error) { console.error(error); process.exitCode = 1; }
  }
}
if (requestedSignal) process.exitCode = requestedSignal === "SIGINT" ? 130 : 143;
