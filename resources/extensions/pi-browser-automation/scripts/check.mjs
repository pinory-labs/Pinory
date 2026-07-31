import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";

const root = new URL("..", import.meta.url).pathname.replace(/^\/(?:([A-Za-z]):)/, "$1:");
const files = collect(root).filter((file) => file.endsWith(".mjs") && !file.includes(`${join(root, ".tmp-tests")}`));
const failures = [];
for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (result.status !== 0) failures.push({ file: relative(root, file), error: (result.stderr || result.stdout).trim() });
}
if (failures.length) {
  for (const failure of failures) console.error(`${failure.file}: ${failure.error}`);
  process.exitCode = 1;
} else {
  console.log(`syntax check passed: ${files.length} modules`);
}

function collect(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", ".git", ".tmp-tests"].includes(entry.name)) return [];
    const path = join(directory, entry.name);
    return entry.isDirectory() ? collect(path) : [path];
  });
}
