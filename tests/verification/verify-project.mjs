import { verificationReport } from "./context.mjs";
import { spawn } from "node:child_process";
import { mkdirSync, createWriteStream, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";

const root = fileURLToPath(new URL("../../", import.meta.url));
const reportDir = resolve(process.argv[2] ?? verificationReport('project-verification'));
mkdirSync(reportDir, { recursive: true });
const summary = { completedAt: "", passed: false, checks: [], tests: {} };
for (const [name, args] of [
  ["typecheck", ["node_modules/typescript/bin/tsc", "--noEmit"]],
  ["build-web", ["node_modules/vite/bin/vite.js", "build"]],
  ["build-server", ["esbuild.server.mjs"]],
  ["tests", ["tests/run.mjs"]]
]) {
  const logFile = join(reportDir, `${name}.log`), log = createWriteStream(logFile);
  const started = Date.now();
  console.log(`Running ${name}`);
  const child = spawn(process.execPath, args, { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false });
  const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
  await new Promise(resolve => log.end(resolve));
  summary.checks.push({ name, code, durationMs: Date.now() - started, logFile });
  if (name === "tests") {
    for (const match of readFileSync(logFile, "utf8").matchAll(/^# (tests|pass|fail|cancelled|skipped) (\d+)/gm)) summary.tests[match[1]] = Number(match[2]);
  }
  console.log(`${name}: ${code === 0 ? "passed" : "failed"}`);
  if (code !== 0) { process.exitCode = code ?? 1; break; }
}
summary.completedAt = new Date().toISOString();
summary.passed = summary.checks.length === 4 && summary.checks.every(check => check.code === 0);
writeFileSync(join(reportDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
